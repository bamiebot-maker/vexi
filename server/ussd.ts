import { computePhoneHash, InvalidPhoneError } from "./identity";
import { PinLockedError, PinMismatchError } from "./pin";
import { VexiStore } from "./db";
import { VexiServiceError, VexiVaultService } from "./vaultService";
import type { TxQueueWorker } from "./txQueue";

export const CUSDT_DECIMALS = 6;
export const USSD_SESSION_TTL_MS = 3 * 60 * 1000; // 3 minutes

export interface UssdRequest {
  sessionId: string;
  phoneNumber: string;
  text: string;
  serviceCode?: string;
  networkCode?: string;
}

export function formatUsdt(units: bigint): string {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  return `${whole.toString()}.${frac}`;
}

export function parseUsdtAmount(raw: string): bigint | null {
  const clean = raw.trim().replace(/^\$/, "");
  if (!/^\d+(?:\.\d{1,6})?$/.test(clean)) return null;
  const [wholeStr, fracStr = ""] = clean.split(".");
  const units = BigInt(wholeStr) * 1_000_000n + BigInt(fracStr.padEnd(6, "0"));
  return units > 0n ? units : null;
}

/**
 * Resolves Africa's Talking "*"-chained input history with Back ("0") and Cancel ("00").
 */
export function resolveUssdInputs(rawText: string): { cancelled: boolean; steps: string[] } {
  if (!rawText || !rawText.trim()) {
    return { cancelled: false, steps: [] };
  }
  const parts = rawText.split("*").map((p) => p.trim());
  const stack: string[] = [];

  for (const part of parts) {
    if (part === "00") {
      return { cancelled: true, steps: [] };
    }
    if (part === "0") {
      stack.pop();
      continue;
    }
    if (part.length > 0) {
      stack.push(part);
    }
  }
  return { cancelled: false, steps: stack };
}

const MAIN_MENU =
  "CON Vexi Confidential cUSDT\n" +
  "1. Send cUSDT\n" +
  "2. Check Balance\n" +
  "3. Set Daily Cap\n" +
  "4. Lock / Unlock Vault\n" +
  "00. Cancel";

export class UssdHandler {
  private readonly store: VexiStore;
  private readonly service: VexiVaultService;
  private readonly txQueue?: TxQueueWorker;
  private readonly pepper?: string;
  private readonly now: () => number;

  constructor(
    store: VexiStore,
    service: VexiVaultService,
    opts: { pepper?: string; now?: () => number; txQueue?: TxQueueWorker } = {}
  ) {
    this.store = store;
    this.service = service;
    this.txQueue = opts.txQueue;
    this.pepper = opts.pepper;
    this.now = opts.now ?? (() => Date.now());
  }

  async handle(req: UssdRequest): Promise<string> {
    const sessionId = (req.sessionId || "").trim();
    if (!sessionId) {
      return "END Invalid USSD session.";
    }

    let phoneHash: string;
    try {
      phoneHash = computePhoneHash(req.phoneNumber, this.pepper).phoneHash;
    } catch {
      return "END Invalid phone number.";
    }

    const user = this.store.getUserByHash(phoneHash);
    if (!user) {
      return "END No Vexi account found for this number.";
    }

    const nowMs = this.now();
    const sessionKey = `ussd:${sessionId}`;
    const existing = this.store.getSession(sessionKey);

    if (existing && existing.state === "completed" && existing.expiresAtMs >= nowMs) {
      const cached = JSON.parse(existing.payloadJson) as { reply: string };
      return cached.reply;
    }

    if (existing && existing.expiresAtMs < nowMs) {
      this.store.deleteSession(sessionKey);
      return "END Session expired. Please dial again.";
    }

    // Never store raw text or PIN in session state; only track session liveness and menu step.
    this.store.saveSession({
      sessionId: sessionKey,
      phoneHash,
      state: "active",
      payloadJson: "{}",
      expiresAtMs: nowMs + USSD_SESSION_TTL_MS,
    });

    const { cancelled, steps } = resolveUssdInputs(req.text || "");
    if (cancelled) {
      this.store.deleteSession(sessionKey);
      return "END Cancelled. Goodbye.";
    }

    if (steps.length === 0) {
      return MAIN_MENU;
    }

    const choice = steps[0];
    try {
      if (choice === "1") {
        return await this.handleSend(sessionId, req.phoneNumber, phoneHash, steps);
      }
      if (choice === "2") {
        return await this.handleBalance(sessionId, req.phoneNumber, steps);
      }
      if (choice === "3") {
        return await this.handleSetCap(sessionId, req.phoneNumber, steps);
      }
      if (choice === "4") {
        return await this.handleLockMenu(sessionId, req.phoneNumber, steps);
      }
      return "CON Invalid option.\n1. Send cUSDT\n2. Check Balance\n3. Set Daily Cap\n4. Lock / Unlock Vault\n00. Cancel";
    } catch (err) {
      this.store.deleteSession(sessionKey);
      return `END ${this.formatUserError(err)}`;
    }
  }

  private async handleSend(
    sessionId: string,
    phoneNumber: string,
    phoneHash: string,
    steps: string[]
  ): Promise<string> {
    if (steps.length === 1) {
      return "CON Enter recipient phone or alias:\n0. Back\n00. Cancel";
    }

    const recipientRaw = steps[1];
    let recipient: { phoneE164: string; phoneHash: string; resolvedViaAlias: string | null };
    try {
      recipient = this.service.resolveRecipient(phoneHash, recipientRaw);
    } catch (err) {
      return `CON ${this.formatUserError(err)}\n0. Back\n00. Cancel`;
    }

    if (steps.length === 2) {
      const label = recipient.resolvedViaAlias
        ? `${recipient.resolvedViaAlias} (${recipient.phoneE164})`
        : recipient.phoneE164;
      return `CON Send cUSDT to ${label}\nEnter amount (e.g. 25):\n0. Back\n00. Cancel`;
    }

    const amountUnits = parseUsdtAmount(steps[2]);
    if (!amountUnits) {
      return "CON Invalid amount. Enter a positive number (e.g. 25):\n0. Back\n00. Cancel";
    }

    const label = recipient.resolvedViaAlias
      ? `${recipient.resolvedViaAlias} (${recipient.phoneE164})`
      : recipient.phoneE164;

    if (steps.length === 3) {
      return (
        `CON Confirm transfer:\n` +
        `Send ${formatUsdt(amountUnits)} cUSDT to ${label}?\n` +
        `1. Confirm\n0. Back\n00. Cancel`
      );
    }

    if (steps[3] !== "1") {
      return "CON Enter 1 to confirm, 0 to go back, or 00 to cancel:";
    }

    if (steps.length === 4) {
      return "CON Enter your 4-digit PIN:\n00. Cancel";
    }

    const pin = steps[4];
    if (this.txQueue) {
      const { user, recipient: validatedRecipient } = await this.service.validateSendForQueue({
        fromPhone: phoneNumber,
        pin,
        to: recipientRaw,
        amountUnits,
      });
      this.txQueue.enqueue({
        idempotencyKey: `ussd-send:${sessionId}`,
        kind: "transfer",
        fromHash: user.phoneHash,
        toHash: validatedRecipient.phoneHash,
        amountUnits,
        notifyPhone: user.phoneE164,
        notifyLabel: label,
      });
      const reply = `END Processing transfer of ${formatUsdt(amountUnits)} cUSDT to ${label}. You will receive an SMS confirmation shortly.`;
      this.completeSession(sessionId, phoneHash, reply);
      return reply;
    }

    const res = await this.service.send({
      fromPhone: phoneNumber,
      pin,
      to: recipientRaw,
      amountUnits,
      idempotencyKey: `ussd-send:${sessionId}`,
    });

    const reply = `END Sent ${formatUsdt(amountUnits)} cUSDT to ${label}.\nRef: ${res.txHash.slice(0, 10)}`;
    this.completeSession(sessionId, phoneHash, reply);
    return reply;
  }

  private async handleBalance(
    sessionId: string,
    phoneNumber: string,
    steps: string[]
  ): Promise<string> {
    if (steps.length === 1) {
      return "CON Enter your 4-digit PIN to view balance:\n0. Back\n00. Cancel";
    }
    const pin = steps[1];
    const bal = await this.service.checkBalance({ phone: phoneNumber, pin });
    const status = bal.frozen ? "LOCKED" : "Active";
    const reply = `END Balance: ${formatUsdt(bal.balanceUnits)} cUSDT\nVault status: ${status}`;
    this.completeSession(sessionId, computePhoneHash(phoneNumber, this.pepper).phoneHash, reply);
    return reply;
  }

  private completeSession(sessionId: string, phoneHash: string, reply: string): void {
    this.store.saveSession({
      sessionId: `ussd:${sessionId}`,
      phoneHash,
      state: "completed",
      payloadJson: JSON.stringify({ reply }),
      expiresAtMs: this.now() + 5 * 60 * 1000,
    });
  }

  private async handleSetCap(
    sessionId: string,
    phoneNumber: string,
    steps: string[]
  ): Promise<string> {
    if (steps.length === 1) {
      return "CON Enter new daily cap in cUSDT (e.g. 100):\n0. Back\n00. Cancel";
    }
    const capUnits = parseUsdtAmount(steps[1]);
    if (!capUnits) {
      return "CON Invalid cap amount. Enter a positive number:\n0. Back\n00. Cancel";
    }
    if (steps.length === 2) {
      return `CON Set daily cap to ${formatUsdt(capUnits)} cUSDT.\nEnter your 4-digit PIN:\n0. Back\n00. Cancel`;
    }
    const pin = steps[2];
    if (this.txQueue) {
      const user = this.service.validateAccountActionForQueue(phoneNumber, pin);
      this.txQueue.enqueue({
        idempotencyKey: `ussd-cap:${sessionId}`,
        kind: "set_cap",
        fromHash: user.phoneHash,
        amountUnits: capUnits,
        notifyPhone: user.phoneE164,
      });
      const reply = `END Processing daily cap update to ${formatUsdt(capUnits)} cUSDT. You will receive an SMS confirmation shortly.`;
      this.completeSession(sessionId, user.phoneHash, reply);
      return reply;
    }
    await this.service.setDailyCap({
      phone: phoneNumber,
      pin,
      capUnits,
      idempotencyKey: `ussd-cap:${sessionId}`,
    });
    this.store.deleteSession(`ussd:${sessionId}`);
    return `END Daily cap updated to ${formatUsdt(capUnits)} cUSDT.`;
  }

  private async handleLockMenu(
    sessionId: string,
    phoneNumber: string,
    steps: string[]
  ): Promise<string> {
    if (steps.length === 1) {
      return "CON Vault Security:\n1. Lock Vault\n2. Unlock Vault\n0. Back\n00. Cancel";
    }
    if (steps[1] !== "1" && steps[1] !== "2") {
      return "CON Choose 1 to Lock or 2 to Unlock:\n0. Back\n00. Cancel";
    }
    const locking = steps[1] === "1";
    if (steps.length === 2) {
      return `CON Enter your 4-digit PIN to ${locking ? "LOCK" : "UNLOCK"} vault:\n0. Back\n00. Cancel`;
    }
    const pin = steps[2];
    if (this.txQueue) {
      const user = this.service.validateAccountActionForQueue(phoneNumber, pin);
      this.txQueue.enqueue({
        idempotencyKey: `ussd-${locking ? "lock" : "unlock"}:${sessionId}`,
        kind: locking ? "lock" : "unlock",
        fromHash: user.phoneHash,
        notifyPhone: user.phoneE164,
      });
      const reply = `END Processing vault ${locking ? "lock" : "unlock"}. You will receive an SMS confirmation shortly.`;
      this.completeSession(sessionId, user.phoneHash, reply);
      return reply;
    }
    if (locking) {
      await this.service.lockVault({
        phone: phoneNumber,
        pin,
        idempotencyKey: `ussd-lock:${sessionId}`,
      });
      this.store.deleteSession(`ussd:${sessionId}`);
      return "END Vault locked. Outbound transfers are blocked.";
    }
    await this.service.unlockVault({
      phone: phoneNumber,
      pin,
      idempotencyKey: `ussd-unlock:${sessionId}`,
    });
    this.store.deleteSession(`ussd:${sessionId}`);
    return "END Vault unlocked. Transfers are active again.";
  }

  private formatUserError(err: unknown): string {
    if (
      err instanceof PinMismatchError ||
      err instanceof PinLockedError ||
      err instanceof InvalidPhoneError ||
      err instanceof VexiServiceError
    ) {
      return err.message;
    }
    return "Request could not be completed. Please try again.";
  }
}
