import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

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

export interface TxRecord {
  id: string;
  idempotencyKey: string;
  kind: "deposit" | "transfer" | "set_cap" | "clear_cap" | "lock" | "unlock";
  fromHash: string;
  toHash: string | null;
  txHash: string;
  status: "confirmed" | "failed";
  createdAt: string;
}

/**
 * SQLite persistence using Node's built-in node:sqlite (Postgres-compatible schema).
 * Deliberately never stores plaintext balances or transfer amounts.
 */
export class VexiStore {
  private readonly db: DatabaseSync;

  constructor(dbPath = process.env.VEXI_DB_PATH || "./data/vexi.sqlite") {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        phone_hash TEXT PRIMARY KEY,
        phone_e164 TEXT UNIQUE NOT NULL,
        pin_salt TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until_ms INTEGER NOT NULL DEFAULT 0,
        whitelist_enabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS aliases (
        owner_hash TEXT NOT NULL,
        alias_lower TEXT NOT NULL,
        display_alias TEXT NOT NULL,
        target_phone_e164 TEXT NOT NULL,
        target_hash TEXT NOT NULL,
        PRIMARY KEY (owner_hash, alias_lower)
      );

      CREATE TABLE IF NOT EXISTS whitelist (
        owner_hash TEXT NOT NULL,
        target_hash TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (owner_hash, target_hash)
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        phone_hash TEXT NOT NULL,
        state TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL,
        from_hash TEXT NOT NULL,
        to_hash TEXT,
        tx_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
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
      .run(user.phoneHash, user.phoneE164, user.pinSalt, user.pinHash, now);
    return this.getUserByHash(user.phoneHash)!;
  }

  getUserByHash(phoneHash: string): UserRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM users WHERE phone_hash = ?`)
      .get(phoneHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      phoneHash: String(row.phone_hash),
      phoneE164: String(row.phone_e164),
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
        record.targetPhoneE164,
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
      targetPhoneE164: String(row.target_phone_e164),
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
      targetPhoneE164: String(row.target_phone_e164),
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
        `INSERT INTO transactions (id, idempotency_key, kind, from_hash, to_hash, tx_hash, status, created_at)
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

  private mapTx(row: Record<string, unknown>): TxRecord {
    return {
      id: String(row.id),
      idempotencyKey: String(row.idempotency_key),
      kind: row.kind as TxRecord["kind"],
      fromHash: String(row.from_hash),
      toHash: row.to_hash ? String(row.to_hash) : null,
      txHash: String(row.tx_hash),
      status: row.status as TxRecord["status"],
      createdAt: String(row.created_at),
    };
  }
}
