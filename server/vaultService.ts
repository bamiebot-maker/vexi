import crypto from "node:crypto";
import { computePhoneHash, InvalidPhoneError, normalizePhoneNumber } from "./identity";
import {
  assertValidPinFormat,
  hashPin,
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  PinLockedError,
  PinMismatchError,
  verifyPinHash,
} from "./pin";
import { VexiStore, type TxRecord, type UserRecord } from "./db";
import type { VaultRelayer } from "./zamaRelayer";

const MAX_UINT64 = (1n << 64n) - 1n;

export class VexiServiceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "VexiServiceError";
    this.code = code;
  }
}

export interface VexiServiceOptions {
  pepper?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  now?: () => number;
}

export class VexiVaultService {
  private readonly store: VexiStore;
  private readonly relayer: VaultRelayer;
  private readonly pepper?: string;
  private readonly rateLimitMax: number;
  private readonly rateLimitWindowMs: number;
  private readonly now: () => number;

  // Per-vault async lock prevents concurrent sends from racing on cap checks within one instance.
  private readonly vaultLocks = new Map<string, Promise<void>>();

  constructor(store: VexiStore, relayer: VaultRelayer, opts: VexiServiceOptions = {}) {
    this.store = store;
    this.relayer = relayer;
    this.pepper = opts.pepper;
    this.rateLimitMax = opts.rateLimitMax ?? 10;
    this.rateLimitWindowMs = opts.rateLimitWindowMs ?? 60_000;
    this.now = opts.now ?? (() => Date.now());
  }

  registerUser(rawPhone: string, pin: string): UserRecord {
    assertValidPinFormat(pin);
    const { phoneE164, phoneHash } = computePhoneHash(rawPhone, this.pepper);
    const existing = this.store.getUserByHash(phoneHash);
    if (existing) {
      throw new VexiServiceError("USER_EXISTS", `Account already registered for ${phoneE164}.`);
    }
    const { salt, hash } = hashPin(pin);
    return this.store.createUser({ phoneHash, phoneE164, pinSalt: salt, pinHash: hash });
  }

  setAlias(rawPhone: string, pin: string, alias: string, targetRawPhone: string) {
    const user = this.authenticateUser(rawPhone, pin);
    const cleanAlias = alias.trim();
    if (!cleanAlias || cleanAlias.length > 32) {
      throw new VexiServiceError("INVALID_ALIAS", "Alias must be 1 to 32 characters.");
    }
    const target = computePhoneHash(targetRawPhone, this.pepper);
    this.store.upsertAlias({
      ownerHash: user.phoneHash,
      aliasLower: cleanAlias.toLowerCase(),
      displayAlias: cleanAlias,
      targetPhoneE164: target.phoneE164,
      targetHash: target.phoneHash,
    });
    return { alias: cleanAlias, targetPhoneE164: target.phoneE164, targetHash: target.phoneHash };
  }

  resolveRecipient(ownerHash: string, targetInput: string): {
    phoneE164: string;
    phoneHash: string;
    resolvedViaAlias: string | null;
  } {
    const trimmed = targetInput.trim();
    if (!trimmed) {
      throw new VexiServiceError("UNKNOWN_RECIPIENT", "Recipient phone number or alias is required.");
    }

    const aliasRec = this.store.getAlias(ownerHash, trimmed);
    if (aliasRec) {
      return {
        phoneE164: aliasRec.targetPhoneE164,
        phoneHash: aliasRec.targetHash,
        resolvedViaAlias: aliasRec.displayAlias,
      };
    }

    // If it contains letters and wasn't found in aliases, give a clear unknown-recipient error.
    if (/[a-zA-Z]/.test(trimmed)) {
      throw new VexiServiceError(
        "UNKNOWN_RECIPIENT",
        `Unknown contact alias "${trimmed}". Save it first or enter a phone number.`
      );
    }

    const normalized = computePhoneHash(trimmed, this.pepper);
    return { ...normalized, resolvedViaAlias: null };
  }

  setWhitelistMode(rawPhone: string, pin: string, enabled: boolean): void {
    const user = this.authenticateUser(rawPhone, pin);
    this.store.setWhitelistEnabled(user.phoneHash, enabled);
  }

  addTrustedContact(rawPhone: string, pin: string, targetInput: string, label?: string) {
    const user = this.authenticateUser(rawPhone, pin);
    const target = this.resolveRecipient(user.phoneHash, targetInput);
    if (target.phoneHash === user.phoneHash) {
      throw new VexiServiceError("INVALID_WHITELIST", "Cannot add your own number to whitelist.");
    }
    this.store.addWhitelistTarget(
      user.phoneHash,
      target.phoneHash,
      label?.trim() || target.resolvedViaAlias || target.phoneE164
    );
    return target;
  }

  removeTrustedContact(rawPhone: string, pin: string, targetInput: string): void {
    const user = this.authenticateUser(rawPhone, pin);
    const target = this.resolveRecipient(user.phoneHash, targetInput);
    this.store.removeWhitelistTarget(user.phoneHash, target.phoneHash);
  }

  async deposit(params: {
    phone: string;
    amountUnits: bigint;
    idempotencyKey?: string;
  }): Promise<{ txHash: string; replayed: boolean; phoneHash: string }> {
    this.assertValidAmount(params.amountUnits);
    const { phoneHash } = computePhoneHash(params.phone, this.pepper);
    const key = params.idempotencyKey?.trim() || `dep-${crypto.randomUUID()}`;

    return this.withVaultLock(phoneHash, async () => {
      const existing = this.store.getTxByIdempotencyKey(key);
      if (existing) {
        return { txHash: existing.txHash, replayed: true, phoneHash };
      }
      if (await this.relayer.isFrozen(phoneHash)) {
        throw new VexiServiceError("VAULT_FROZEN", "Target vault is currently locked.");
      }
      const { txHash } = await this.relayer.depositConfidential(phoneHash, params.amountUnits);
      this.store.recordTransaction({
        id: crypto.randomUUID(),
        idempotencyKey: key,
        kind: "deposit",
        fromHash: phoneHash,
        toHash: phoneHash,
        txHash,
        status: "confirmed",
        createdAt: new Date(this.now()).toISOString(),
      });
      return { txHash, replayed: false, phoneHash };
    });
  }

  async send(params: {
    fromPhone: string;
    pin: string;
    to: string;
    amountUnits: bigint;
    idempotencyKey?: string;
  }): Promise<{
    txHash: string;
    replayed: boolean;
    fromHash: string;
    toHash: string;
    toPhoneE164: string;
  }> {
    this.assertValidAmount(params.amountUnits);
    const sender = computePhoneHash(params.fromPhone, this.pepper);
    const key = params.idempotencyKey?.trim() || `tx-${crypto.randomUUID()}`;

    return this.withVaultLock(sender.phoneHash, async () => {
      const user = this.authenticateUser(params.fromPhone, params.pin);
      this.enforceRateLimit(user.phoneHash);

      const existing = this.store.getTxByIdempotencyKey(key);
      if (existing) {
        return {
          txHash: existing.txHash,
          replayed: true,
          fromHash: existing.fromHash,
          toHash: existing.toHash || "",
          toPhoneE164: "",
        };
      }

      const recipient = this.resolveRecipient(user.phoneHash, params.to);
      if (recipient.phoneHash === user.phoneHash) {
        throw new VexiServiceError("SELF_TRANSFER", "Cannot send funds to your own phone number.");
      }

      if (user.whitelistEnabled && !this.store.isWhitelisted(user.phoneHash, recipient.phoneHash)) {
        throw new VexiServiceError(
          "NOT_WHITELISTED",
          "Eldercare whitelist is active. Recipient is not in your trusted contacts."
        );
      }

      if (await this.relayer.isFrozen(user.phoneHash)) {
        throw new VexiServiceError("VAULT_FROZEN", "Your vault is locked. Unlock before sending.");
      }
      if (await this.relayer.isFrozen(recipient.phoneHash)) {
        throw new VexiServiceError("RECIPIENT_FROZEN", "Recipient vault is currently locked.");
      }

      const { txHash } = await this.relayer.transferConfidential(
        user.phoneHash,
        recipient.phoneHash,
        params.amountUnits
      );

      this.store.recordTransaction({
        id: crypto.randomUUID(),
        idempotencyKey: key,
        kind: "transfer",
        fromHash: user.phoneHash,
        toHash: recipient.phoneHash,
        txHash,
        status: "confirmed",
        createdAt: new Date(this.now()).toISOString(),
      });

      return {
        txHash,
        replayed: false,
        fromHash: user.phoneHash,
        toHash: recipient.phoneHash,
        toPhoneE164: recipient.phoneE164,
      };
    });
  }

  async checkBalance(params: { phone: string; pin: string }): Promise<{
    balanceUnits: bigint;
    frozen: boolean;
    whitelistEnabled: boolean;
  }> {
    const user = this.authenticateUser(params.phone, params.pin);
    this.enforceRateLimit(user.phoneHash);
    const [balanceUnits, frozen] = await Promise.all([
      this.relayer.decryptBalance(user.phoneHash),
      this.relayer.isFrozen(user.phoneHash),
    ]);
    return { balanceUnits, frozen, whitelistEnabled: user.whitelistEnabled };
  }

  async setDailyCap(params: {
    phone: string;
    pin: string;
    capUnits: bigint;
    idempotencyKey?: string;
  }): Promise<{ txHash: string; replayed: boolean }> {
    this.assertValidAmount(params.capUnits);
    const sender = computePhoneHash(params.phone, this.pepper);
    const key = params.idempotencyKey?.trim() || `cap-${crypto.randomUUID()}`;

    return this.withVaultLock(sender.phoneHash, async () => {
      const user = this.authenticateUser(params.phone, params.pin);
      this.enforceRateLimit(user.phoneHash);

      const existing = this.store.getTxByIdempotencyKey(key);
      if (existing) return { txHash: existing.txHash, replayed: true };

      const { txHash } = await this.relayer.setDailyCap(user.phoneHash, params.capUnits);
      this.store.recordTransaction({
        id: crypto.randomUUID(),
        idempotencyKey: key,
        kind: "set_cap",
        fromHash: user.phoneHash,
        toHash: null,
        txHash,
        status: "confirmed",
        createdAt: new Date(this.now()).toISOString(),
      });
      return { txHash, replayed: false };
    });
  }

  async lockVault(params: {
    phone: string;
    pin: string;
    idempotencyKey?: string;
  }): Promise<{ txHash: string; replayed: boolean }> {
    return this.setFreezeState(params, true);
  }

  async unlockVault(params: {
    phone: string;
    pin: string;
    idempotencyKey?: string;
  }): Promise<{ txHash: string; replayed: boolean }> {
    return this.setFreezeState(params, false);
  }

  private async setFreezeState(
    params: { phone: string; pin: string; idempotencyKey?: string },
    freeze: boolean
  ): Promise<{ txHash: string; replayed: boolean }> {
    const sender = computePhoneHash(params.phone, this.pepper);
    const key = params.idempotencyKey?.trim() || `${freeze ? "lock" : "unlock"}-${crypto.randomUUID()}`;

    return this.withVaultLock(sender.phoneHash, async () => {
      const user = this.authenticateUser(params.phone, params.pin);
      this.enforceRateLimit(user.phoneHash);

      const existing = this.store.getTxByIdempotencyKey(key);
      if (existing) return { txHash: existing.txHash, replayed: true };

      const { txHash } = await this.relayer.setFrozen(user.phoneHash, freeze);
      this.store.recordTransaction({
        id: crypto.randomUUID(),
        idempotencyKey: key,
        kind: freeze ? "lock" : "unlock",
        fromHash: user.phoneHash,
        toHash: null,
        txHash,
        status: "confirmed",
        createdAt: new Date(this.now()).toISOString(),
      });
      return { txHash, replayed: false };
    });
  }

  /**
   * Synchronous guardrail validation for async USSD-to-SMS queued transfers.
   * Verifies PIN, lockout, persistent rate limit, recipient, whitelist, and on-chain freeze state.
   */
  async validateSendForQueue(params: {
    fromPhone: string;
    pin: string;
    to: string;
    amountUnits: bigint;
  }): Promise<{
    user: UserRecord;
    recipient: { phoneE164: string; phoneHash: string; resolvedViaAlias: string | null };
  }> {
    this.assertValidAmount(params.amountUnits);
    const user = this.authenticateUser(params.fromPhone, params.pin);
    this.enforceRateLimit(user.phoneHash);

    const recipient = this.resolveRecipient(user.phoneHash, params.to);
    if (recipient.phoneHash === user.phoneHash) {
      throw new VexiServiceError("SELF_TRANSFER", "Cannot send funds to your own phone number.");
    }
    if (user.whitelistEnabled && !this.store.isWhitelisted(user.phoneHash, recipient.phoneHash)) {
      throw new VexiServiceError(
        "NOT_WHITELISTED",
        "Eldercare whitelist is active. Recipient is not in your trusted contacts."
      );
    }
    if (await this.relayer.isFrozen(user.phoneHash)) {
      throw new VexiServiceError("VAULT_FROZEN", "Your vault is locked. Unlock before sending.");
    }
    if (await this.relayer.isFrozen(recipient.phoneHash)) {
      throw new VexiServiceError("RECIPIENT_FROZEN", "Recipient vault is currently locked.");
    }
    return { user, recipient };
  }

  validateAccountActionForQueue(rawPhone: string, pin: string): UserRecord {
    const user = this.authenticateUser(rawPhone, pin);
    this.enforceRateLimit(user.phoneHash);
    return user;
  }

  listHistory(rawPhone: string, pin: string): TxRecord[] {
    const user = this.authenticateUser(rawPhone, pin);
    return this.store.listTransactions(user.phoneHash);
  }

  private authenticateUser(rawPhone: string, pin: string): UserRecord {
    const { phoneE164, phoneHash } = computePhoneHash(rawPhone, this.pepper);
    const user = this.store.getUserByHash(phoneHash);
    if (!user) {
      throw new VexiServiceError("USER_NOT_FOUND", `No Vexi account registered for ${phoneE164}.`);
    }

    const nowMs = this.now();
    if (user.lockedUntilMs > nowMs) {
      throw new PinLockedError(user.lockedUntilMs - nowMs);
    }

    const ok = verifyPinHash(pin, user.pinSalt, user.pinHash);
    if (!ok) {
      const nextAttempts = user.failedPinAttempts + 1;
      const lockedUntil = nextAttempts >= PIN_MAX_ATTEMPTS ? nowMs + PIN_LOCKOUT_MS : 0;
      this.store.updatePinFailureState(user.phoneHash, nextAttempts, lockedUntil);
      throw new PinMismatchError(Math.max(0, PIN_MAX_ATTEMPTS - nextAttempts));
    }

    if (user.failedPinAttempts > 0 || user.lockedUntilMs > 0) {
      this.store.updatePinFailureState(user.phoneHash, 0, 0);
    }
    return this.store.getUserByHash(phoneHash)!;
  }

  private enforceRateLimit(phoneHash: string): void {
    const allowed = this.store.consumeRateLimit(
      `svc:${phoneHash}`,
      this.rateLimitMax,
      this.rateLimitWindowMs,
      this.now()
    );
    if (!allowed) {
      throw new VexiServiceError("RATE_LIMITED", "Too many requests. Please wait a minute.");
    }
  }

  private assertValidAmount(amountUnits: bigint): void {
    if (amountUnits <= 0n || amountUnits > MAX_UINT64) {
      throw new VexiServiceError("INVALID_AMOUNT", "Amount must be greater than 0 and fit in uint64.");
    }
  }

  private async withVaultLock<T>(phoneHash: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.vaultLocks.get(phoneHash) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    const tail = prev.then(() => next);
    this.vaultLocks.set(phoneHash, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.vaultLocks.get(phoneHash) === tail) {
        this.vaultLocks.delete(phoneHash);
      }
    }
  }
}

export { InvalidPhoneError, normalizePhoneNumber };
