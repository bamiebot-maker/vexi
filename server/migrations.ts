export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Versioned, idempotent SQL migrations compatible with both SQLite and Postgres.
 * Deliberately never stores plaintext balances, PINs, or unencrypted transfer amounts in DB tables.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        phone_hash TEXT PRIMARY KEY,
        phone_e164 TEXT UNIQUE NOT NULL,
        pin_salt TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until_ms BIGINT NOT NULL DEFAULT 0,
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
        expires_at_ms BIGINT NOT NULL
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
    `,
  },
  {
    version: 2,
    name: "002_rate_limits_and_tx_queue",
    sql: `
      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket_key TEXT NOT NULL,
        ts_ms BIGINT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rate_limits_bucket_ts
        ON rate_limits (bucket_key, ts_ms);

      CREATE TABLE IF NOT EXISTS tx_queue (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE NOT NULL,
        kind TEXT NOT NULL,
        from_hash TEXT NOT NULL,
        to_hash TEXT,
        amount_units TEXT,
        notify_phone TEXT,
        notify_label TEXT,
        status TEXT NOT NULL,
        nonce INTEGER,
        gas_price_wei TEXT,
        tx_hash TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_retry_at_ms BIGINT NOT NULL DEFAULT 0,
        submitted_at_ms BIGINT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tx_queue_status_retry
        ON tx_queue (status, next_retry_at_ms);
    `,
  },
];
