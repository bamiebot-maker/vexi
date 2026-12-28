import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations";

export interface UserRecord {
  phoneHash: string;
  phoneE164: string;
  pinSalt: string;
  pinHash: string;
  failedPinAttempts: number;
  lockedUntilMs: number;
  whitelistEnabled: boolean;
  createdAt: string;
}

export interface AliasRecord {
  ownerHash: string;
  aliasLower: string;
  displayAlias: string;
  targetPhoneE164: string;
  targetHash: string;
}

export interface WhitelistRecord {
  ownerHash: string;
  targetHash: string;
  label: string;
  createdAt: string;
}

export interface SessionRecord {
  sessionId: string;
  phoneHash: string;
  state: string;
  payloadJson: string;
  expiresAtMs: number;
}

export type TxKind = "deposit" | "transfer" | "set_cap" | "clear_cap" | "lock" | "unlock";
export type TxQueueStatus = "pending" | "submitted" | "confirmed" | "failed";

export interface TxRecord {
  id: string;
  idempotencyKey: string;
  kind: TxKind;
  fromHash: string;
  toHash: string | null;
  txHash: string;
  status: "confirmed" | "failed";
  createdAt: string;
}

export interface TxQueueRecord {
  id: string;
  idempotencyKey: string;
  kind: TxKind;
  fromHash: string;
  toHash: string | null;
  amountUnits: string | null;
  notifyPhone: string | null;
  notifyLabel: string | null;
  status: TxQueueStatus;
  nonce: number | null;
  gasPriceWei: string | null;
  txHash: string | null;
  attempts: number;
  maxAttempts: number;
  nextRetryAtMs: number;
  submittedAtMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  appliedAt: string;
}

export interface VexiStoreOptions {
  /** Optional 32-byte hex secret used to derive an AES-256-GCM key for encrypting phone fields at rest. */
  encryptionKey?: string;
}

/**
 * SQLite persistence using Node's built-in node:sqlite (Postgres-compatible schema).
 * Uses WAL mode + busy_timeout so multiple server instances can safely share one DB file.
 * Deliberately never stores plaintext balances or PINs; encrypts phone fields at rest when
 * encryptionKey is provided, and clears transient tx_queue amounts upon completion.
 */
export class VexiStore {
  private readonly db: DatabaseSync;
  private readonly fieldKey: Buffer | null;

  constructor(dbPath = process.env.VEXI_DB_PATH || "./data/vexi.sqlite", opts: VexiStoreOptions = {}) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.fieldKey = opts.encryptionKey
      ? crypto.createHash("sha256").update(`vexi-db-field-key:${opts.encryptionKey}`).digest()
      : null;
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA busy_timeout = 5000;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.runMigrations();
  }

  private encryptField(plain: string): string {
    if (!this.fieldKey) return plain;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.fieldKey, iv);
    const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("hex")}`;
  }

  private decryptField(stored: string): string {
    if (!stored.startsWith("enc:")) return stored;
    if (!this.fieldKey) {
      throw new Error("Encrypted DB field encountered without encryptionKey.");
    }
    const parts = stored.split(":");
    if (parts.length !== 4) throw new Error("Malformed encrypted DB field.");
    const [, ivHex, tagHex, ctHex] = parts;
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.fieldKey, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const plain = Buffer.concat([decipher.update(Buffer.from(ctHex, "hex")), decipher.final()]);
    return plain.toString("utf8");
  }

  runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = this.db
      .prepare(`SELECT version FROM schema_migrations`)
      .all() as Array<{ version: number }>;
    const applied = new Set(appliedRows.map((r) => Number(r.version)));

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        // Re-check inside transaction in case another instance migrated concurrently.
        const exists = this.db
          .prepare(`SELECT 1 AS ok FROM schema_migrations WHERE version = ?`)
          .get(migration.version) as { ok?: number } | undefined;
        if (!exists?.ok) {
          this.db.exec(migration.sql);
          this.db
            .prepare(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`)
            .run(migration.version, migration.name, new Date().toISOString());
        }
        this.db.exec("COMMIT;");
      } catch (err) {
        this.db.exec("ROLLBACK;");
        throw err;
      }
    }
  }

  getAppliedMigrations(): AppliedMigration[] {
    const rows = this.db
      .prepare(`SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      version: Number(r.version),
      name: String(r.name),
      appliedAt: String(r.applied_at),
    }));
  }

  ping(): boolean {
    try {
      const row = this.db.prepare(`SELECT 1 AS ok`).get() as { ok?: number } | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  close(): void {
    this.db.close();
  }

  consumeRateLimit(bucketKey: string, max: number, windowMs: number, nowMs: number): boolean {
    const cutoff = nowMs - windowMs;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(`DELETE FROM rate_limits WHERE bucket_key = ? AND ts_ms <= ?`)
        .run(bucketKey, cutoff);
      const countRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM rate_limits WHERE bucket_key = ?`)
        .get(bucketKey) as { cnt: number };
      if (Number(countRow.cnt) >= max) {
        this.db.exec("COMMIT;");
        return false;
      }
      this.db
        .prepare(`INSERT INTO rate_limits (bucket_key, ts_ms) VALUES (?, ?)`)
        .run(bucketKey, nowMs);
      this.db.exec("COMMIT;");
      return true;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  createUser(user: {
    phoneHash: string;
    phoneE164: string;
    pinSalt: string;
    pinHash: string;
  }): UserRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (phone_hash, phone_e164, pin_salt, pin_hash, failed_pin_attempts, locked_until_ms, whitelist_enabled, created_at)
         VALUES (?, ?, ?, ?, 0, 0, 0, ?)`
      )
      .run(user.phoneHash, this.encryptField(user.phoneE164), user.pinSalt, user.pinHash, now);
    return this.getUserByHash(user.phoneHash)!;
  }

  getUserByHash(phoneHash: string): UserRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM users WHERE phone_hash = ?`)
      .get(phoneHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      phoneHash: String(row.phone_hash),
      phoneE164: this.decryptField(String(row.phone_e164)),
      pinSalt: String(row.pin_salt),
      pinHash: String(row.pin_hash),
      failedPinAttempts: Number(row.failed_pin_attempts),
      lockedUntilMs: Number(row.locked_until_ms),
      whitelistEnabled: Number(row.whitelist_enabled) === 1,
      createdAt: String(row.created_at),
    };
  }

  updatePinFailureState(phoneHash: string, attempts: number, lockedUntilMs: number): void {
    this.db
      .prepare(`UPDATE users SET failed_pin_attempts = ?, locked_until_ms = ? WHERE phone_hash = ?`)
      .run(attempts, lockedUntilMs, phoneHash);
  }

  setWhitelistEnabled(phoneHash: string, enabled: boolean): void {
    this.db
      .prepare(`UPDATE users SET whitelist_enabled = ? WHERE phone_hash = ?`)
      .run(enabled ? 1 : 0, phoneHash);
  }

  upsertAlias(record: AliasRecord): void {
    this.db
      .prepare(
        `INSERT INTO aliases (owner_hash, alias_lower, display_alias, target_phone_e164, target_hash)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(owner_hash, alias_lower) DO UPDATE SET
           display_alias = excluded.display_alias,
           target_phone_e164 = excluded.target_phone_e164,
           target_hash = excluded.target_hash`
      )
      .run(
        record.ownerHash,
        record.aliasLower,
        record.displayAlias,
        this.encryptField(record.targetPhoneE164),
        record.targetHash
      );
  }

  getAlias(ownerHash: string, alias: string): AliasRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM aliases WHERE owner_hash = ? AND alias_lower = ?`)
      .get(ownerHash, alias.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      ownerHash: String(row.owner_hash),
      aliasLower: String(row.alias_lower),
      displayAlias: String(row.display_alias),
      targetPhoneE164: this.decryptField(String(row.target_phone_e164)),
      targetHash: String(row.target_hash),
    };
  }

  listAliases(ownerHash: string): AliasRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM aliases WHERE owner_hash = ? ORDER BY alias_lower ASC`)
      .all(ownerHash) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      ownerHash: String(row.owner_hash),
      aliasLower: String(row.alias_lower),
      displayAlias: String(row.display_alias),
      targetPhoneE164: this.decryptField(String(row.target_phone_e164)),
      targetHash: String(row.target_hash),
    }));
  }

  addWhitelistTarget(ownerHash: string, targetHash: string, label: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO whitelist (owner_hash, target_hash, label, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_hash, target_hash) DO UPDATE SET label = excluded.label`
      )
      .run(ownerHash, targetHash, label, now);
  }

  removeWhitelistTarget(ownerHash: string, targetHash: string): void {
    this.db
      .prepare(`DELETE FROM whitelist WHERE owner_hash = ? AND target_hash = ?`)
      .run(ownerHash, targetHash);
  }

  isWhitelisted(ownerHash: string, targetHash: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 AS ok FROM whitelist WHERE owner_hash = ? AND target_hash = ?`)
      .get(ownerHash, targetHash) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  }

  listWhitelist(ownerHash: string): WhitelistRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM whitelist WHERE owner_hash = ? ORDER BY created_at ASC`)
      .all(ownerHash) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      ownerHash: String(row.owner_hash),
      targetHash: String(row.target_hash),
      label: String(row.label),
      createdAt: String(row.created_at),
    }));
  }

  saveSession(session: SessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO sessions (session_id, phone_hash, state, payload_json, expires_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           state = excluded.state,
           payload_json = excluded.payload_json,
           expires_at_ms = excluded.expires_at_ms`
      )
      .run(
        session.sessionId,
        session.phoneHash,
        session.state,
        session.payloadJson,
        session.expiresAtMs
      );
  }

  getSession(sessionId: string): SessionRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM sessions WHERE session_id = ?`)
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sessionId: String(row.session_id),
      phoneHash: String(row.phone_hash),
      state: String(row.state),
      payloadJson: String(row.payload_json),
      expiresAtMs: Number(row.expires_at_ms),
    };
  }

  deleteSession(sessionId: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE session_id = ?`).run(sessionId);
  }

  /**
   * Atomically claims an SMS message ID for deduplication across concurrent deliveries/instances.
   */
  claimSmsDedup(
    msgId: string,
    phoneHash: string,
    expiresAtMs: number,
    nowMs: number
  ): { claimed: boolean; existingReply: string | null } {
    const key = `sms-msg:${msgId}`;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.db
        .prepare(`SELECT state, payload_json, expires_at_ms FROM sessions WHERE session_id = ?`)
        .get(key) as { state?: string; payload_json?: string; expires_at_ms?: number } | undefined;

      if (existing && Number(existing.expires_at_ms) > nowMs) {
        this.db.exec("COMMIT;");
        if (existing.state === "processed" && existing.payload_json) {
          const parsed = JSON.parse(existing.payload_json) as { reply?: string };
          return { claimed: false, existingReply: parsed.reply ?? null };
        }
        return { claimed: false, existingReply: null };
      }

      this.db
        .prepare(
          `INSERT INTO sessions (session_id, phone_hash, state, payload_json, expires_at_ms)
           VALUES (?, ?, 'processing', '{}', ?)
           ON CONFLICT(session_id) DO UPDATE SET
             phone_hash = excluded.phone_hash,
             state = 'processing',
             payload_json = '{}',
             expires_at_ms = excluded.expires_at_ms`
        )
        .run(key, phoneHash, expiresAtMs);
      this.db.exec("COMMIT;");
      return { claimed: true, existingReply: null };
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  getTxByIdempotencyKey(idempotencyKey: string): TxRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM transactions WHERE idempotency_key = ?`)
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapTx(row);
  }

  recordTransaction(tx: TxRecord): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO transactions (id, idempotency_key, kind, from_hash, to_hash, tx_hash, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tx.id,
        tx.idempotencyKey,
        tx.kind,
        tx.fromHash,
        tx.toHash,
        tx.txHash,
        tx.status,
        tx.createdAt
      );
  }

  listTransactions(phoneHash: string, limit = 20): TxRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM transactions WHERE from_hash = ? OR to_hash = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(phoneHash, phoneHash, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTx(r));
  }

  enqueueTx(input: {
    id?: string;
    idempotencyKey: string;
    kind: TxKind;
    fromHash: string;
    toHash?: string | null;
    amountUnits?: bigint | null;
    notifyPhone?: string | null;
    notifyLabel?: string | null;
    maxAttempts?: number;
    nowMs?: number;
  }): { job: TxQueueRecord; created: boolean } {
    const id = input.id || crypto.randomUUID();
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO tx_queue (
           id, idempotency_key, kind, from_hash, to_hash, amount_units,
           notify_phone, notify_label, status, attempts, max_attempts,
           next_retry_at_ms, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, 0, ?, ?)`
      )
      .run(
        id,
        input.idempotencyKey,
        input.kind,
        input.fromHash,
        input.toHash ?? null,
        input.amountUnits !== undefined && input.amountUnits !== null
          ? input.amountUnits.toString()
          : null,
        input.notifyPhone ?? null,
        input.notifyLabel ?? null,
        input.maxAttempts ?? 5,
        nowIso,
        nowIso
      );

    const job = this.getTxQueueByIdempotencyKey(input.idempotencyKey)!;
    return { job, created: Number(res.changes) > 0 };
  }

  getTxQueueById(id: string): TxQueueRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM tx_queue WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapTxQueue(row) : null;
  }

  getTxQueueByIdempotencyKey(idempotencyKey: string): TxQueueRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM tx_queue WHERE idempotency_key = ?`)
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    return row ? this.mapTxQueue(row) : null;
  }

  listTxQueueByStatus(status: TxQueueStatus, limit = 100): TxQueueRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM tx_queue WHERE status = ? ORDER BY created_at ASC LIMIT ?`)
      .all(status, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTxQueue(r));
  }

  /**
   * Atomically claims the next due pending job or submitted job for status check / replacement.
   * Sets a short lease via next_retry_at_ms so concurrent instances do not double-submit.
   */
  claimNextDueTx(nowMs: number, leaseMs = 15_000): TxQueueRecord | null {
    const nowIso = new Date(nowMs).toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.db
        .prepare(
          `SELECT * FROM tx_queue
           WHERE (status = 'pending' AND next_retry_at_ms <= ?)
              OR (status = 'submitted' AND next_retry_at_ms <= ?)
           ORDER BY
             CASE WHEN status = 'submitted' THEN 0 ELSE 1 END,
             created_at ASC
           LIMIT 1`
        )
        .get(nowMs, nowMs) as Record<string, unknown> | undefined;

      if (!row) {
        this.db.exec("COMMIT;");
        return null;
      }

      const id = String(row.id);
      const isPending = String(row.status) === "pending";
      const nextAttempts = isPending ? Number(row.attempts) + 1 : Number(row.attempts);

      this.db
        .prepare(
          `UPDATE tx_queue
           SET attempts = ?, next_retry_at_ms = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(nextAttempts, nowMs + leaseMs, nowIso, id);

      const claimed = this.db
        .prepare(`SELECT * FROM tx_queue WHERE id = ?`)
        .get(id) as Record<string, unknown>;
      this.db.exec("COMMIT;");
      return this.mapTxQueue(claimed);
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  markTxSubmitted(
    id: string,
    nonce: number,
    gasPriceWei: string,
    txHash: string,
    nowMs: number,
    recheckDelayMs = 500
  ): void {
    const nowIso = new Date(nowMs).toISOString();
    this.db
      .prepare(
        `UPDATE tx_queue
         SET status = 'submitted',
             nonce = ?,
             gas_price_wei = ?,
             tx_hash = ?,
             submitted_at_ms = ?,
             next_retry_at_ms = ?,
             last_error = NULL,
             updated_at = ?
         WHERE id = ?`
      )
      .run(nonce, gasPriceWei, txHash, nowMs, nowMs + recheckDelayMs, nowIso, id);
  }

  markTxConfirmed(id: string, txHash: string, nowMs: number): void {
    const nowIso = new Date(nowMs).toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.db
        .prepare(`SELECT * FROM tx_queue WHERE id = ?`)
        .get(id) as Record<string, unknown> | undefined;

      // Clear transient amount and notify_phone so completed rows never retain plaintext amounts.
      this.db
        .prepare(
          `UPDATE tx_queue
           SET status = 'confirmed',
               tx_hash = ?,
               amount_units = NULL,
               notify_phone = NULL,
               last_error = NULL,
               updated_at = ?
           WHERE id = ?`
        )
        .run(txHash, nowIso, id);

      if (row) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO transactions (id, idempotency_key, kind, from_hash, to_hash, tx_hash, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?)`
          )
          .run(
            String(row.id),
            String(row.idempotency_key),
            String(row.kind),
            String(row.from_hash),
            row.to_hash ? String(row.to_hash) : null,
            txHash,
            nowIso
          );
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  markTxRetry(
    id: string,
    nextRetryAtMs: number,
    lastError: string,
    nowMs: number,
    resetToPending = true
  ): void {
    const nowIso = new Date(nowMs).toISOString();
    if (resetToPending) {
      this.db
        .prepare(
          `UPDATE tx_queue
           SET status = 'pending',
               next_retry_at_ms = ?,
               last_error = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(nextRetryAtMs, lastError, nowIso, id);
    } else {
      this.db
        .prepare(
          `UPDATE tx_queue
           SET next_retry_at_ms = ?,
               last_error = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(nextRetryAtMs, lastError, nowIso, id);
    }
  }

  markTxFailed(id: string, lastError: string, nowMs: number): void {
    const nowIso = new Date(nowMs).toISOString();
    this.db
      .prepare(
        `UPDATE tx_queue
         SET status = 'failed',
             amount_units = NULL,
             notify_phone = NULL,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(lastError, nowIso, id);
  }

  getMaxAssignedNonce(): number | null {
    const row = this.db
      .prepare(
        `SELECT MAX(nonce) AS max_nonce FROM tx_queue WHERE nonce IS NOT NULL AND status IN ('submitted', 'confirmed')`
      )
      .get() as { max_nonce: number | null } | undefined;
    return row && row.max_nonce !== null ? Number(row.max_nonce) : null;
  }

  private mapTx(row: Record<string, unknown>): TxRecord {
    return {
      id: String(row.id),
      idempotencyKey: String(row.idempotency_key),
      kind: row.kind as TxKind,
      fromHash: String(row.from_hash),
      toHash: row.to_hash ? String(row.to_hash) : null,
      txHash: String(row.tx_hash),
      status: row.status as TxRecord["status"],
      createdAt: String(row.created_at),
    };
  }

  private mapTxQueue(row: Record<string, unknown>): TxQueueRecord {
    return {
      id: String(row.id),
      idempotencyKey: String(row.idempotency_key),
      kind: row.kind as TxKind,
      fromHash: String(row.from_hash),
      toHash: row.to_hash ? String(row.to_hash) : null,
      amountUnits: row.amount_units !== null && row.amount_units !== undefined ? String(row.amount_units) : null,
      notifyPhone: row.notify_phone !== null && row.notify_phone !== undefined ? String(row.notify_phone) : null,
      notifyLabel: row.notify_label !== null && row.notify_label !== undefined ? String(row.notify_label) : null,
      status: row.status as TxQueueStatus,
      nonce: row.nonce !== null && row.nonce !== undefined ? Number(row.nonce) : null,
      gasPriceWei: row.gas_price_wei !== null && row.gas_price_wei !== undefined ? String(row.gas_price_wei) : null,
      txHash: row.tx_hash !== null && row.tx_hash !== undefined ? String(row.tx_hash) : null,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
      nextRetryAtMs: Number(row.next_retry_at_ms),
      submittedAtMs: row.submitted_at_ms !== null && row.submitted_at_ms !== undefined ? Number(row.submitted_at_ms) : null,
      lastError: row.last_error !== null && row.last_error !== undefined ? String(row.last_error) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}
