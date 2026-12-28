import crypto from "node:crypto";
import { Pool } from "pg";
import { MIGRATIONS } from "./migrations";
import type { AppliedMigration, TxKind, TxQueueRecord, TxQueueStatus } from "./db";

/**
 * Production Postgres adapter using the exact same versioned SQL migrations as VexiStore.
 * Intended for multi-instance deployments when DATABASE_URL is configured.
 */
export class PostgresStore {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  async runMigrations(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);

      const { rows } = await client.query<{ version: number }>(
        `SELECT version FROM schema_migrations`
      );
      const applied = new Set(rows.map((r) => Number(r.version)));

      for (const migration of MIGRATIONS) {
        if (applied.has(migration.version)) continue;
        await client.query("BEGIN");
        try {
          await client.query("SELECT pg_advisory_xact_lock(7281941)");
          const check = await client.query(
            `SELECT 1 FROM schema_migrations WHERE version = $1`,
            [migration.version]
          );
          if (check.rowCount === 0) {
            await client.query(migration.sql);
            await client.query(
              `INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)`,
              [migration.version, migration.name, new Date().toISOString()]
            );
          }
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        }
      }
    } finally {
      client.release();
    }
  }

  async getAppliedMigrations(): Promise<AppliedMigration[]> {
    const { rows } = await this.pool.query(
      `SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC`
    );
    return rows.map((r) => ({
      version: Number(r.version),
      name: String(r.name),
      appliedAt: String(r.applied_at),
    }));
  }

  async ping(): Promise<boolean> {
    try {
      const { rows } = await this.pool.query(`SELECT 1 AS ok`);
      return Number(rows[0]?.ok) === 1;
    } catch {
      return false;
    }
  }

  async consumeRateLimit(
    bucketKey: string,
    max: number,
    windowMs: number,
    nowMs: number
  ): Promise<boolean> {
    const cutoff = nowMs - windowMs;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM rate_limits WHERE bucket_key = $1 AND ts_ms <= $2`, [
        bucketKey,
        cutoff,
      ]);
      const { rows } = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM rate_limits WHERE bucket_key = $1`,
        [bucketKey]
      );
      if (Number(rows[0]?.cnt ?? 0) >= max) {
        await client.query("COMMIT");
        return false;
      }
      await client.query(`INSERT INTO rate_limits (bucket_key, ts_ms) VALUES ($1, $2)`, [
        bucketKey,
        nowMs,
      ]);
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async enqueueTx(input: {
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
  }): Promise<{ job: TxQueueRecord; created: boolean }> {
    const id = input.id || crypto.randomUUID();
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const res = await this.pool.query(
      `INSERT INTO tx_queue (
         id, idempotency_key, kind, from_hash, to_hash, amount_units,
         notify_phone, notify_label, status, attempts, max_attempts,
         next_retry_at_ms, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9,0,$10,$11)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [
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
        nowIso,
      ]
    );
    const { rows } = await this.pool.query(
      `SELECT * FROM tx_queue WHERE idempotency_key = $1`,
      [input.idempotencyKey]
    );
    return { job: this.mapTxQueue(rows[0]), created: (res.rowCount ?? 0) > 0 };
  }

  async close(): Promise<void> {
    await this.pool.end();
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
