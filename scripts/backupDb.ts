import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface BackupResult {
  backupPath: string;
  checksumPath: string;
  sha256: string;
  bytes: number;
}

/**
 * Online, WAL-safe SQLite backup using VACUUM INTO + SHA-256 checksum sidecar.
 */
export function backupSqliteDb(sourceDbPath: string, outFilePath: string): BackupResult {
  const absSource = path.resolve(sourceDbPath);
  const absOut = path.resolve(outFilePath);
  if (!fs.existsSync(absSource)) {
    throw new Error(`Source SQLite DB not found: ${absSource}`);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  if (fs.existsSync(absOut)) {
    fs.unlinkSync(absOut);
  }

  const db = new DatabaseSync(absSource);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    // VACUUM INTO creates a clean, consistent, defragmented copy even under active WAL writes.
    const escaped = absOut.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}';`);
  } finally {
    db.close();
  }

  const buf = fs.readFileSync(absOut);
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const checksumPath = `${absOut}.sha256`;
  fs.writeFileSync(checksumPath, `${sha256}  ${path.basename(absOut)}\n`, "utf8");

  return { backupPath: absOut, checksumPath, sha256, bytes: buf.length };
}

/**
 * Verifies the SHA-256 checksum (if present) and restores a SQLite backup cleanly.
 */
export function restoreSqliteDb(backupFilePath: string, targetDbPath: string): {
  restoredPath: string;
  sha256: string;
} {
  const absBackup = path.resolve(backupFilePath);
  const absTarget = path.resolve(targetDbPath);
  if (!fs.existsSync(absBackup)) {
    throw new Error(`Backup file not found: ${absBackup}`);
  }

  const buf = fs.readFileSync(absBackup);
  const actualSha = crypto.createHash("sha256").update(buf).digest("hex");

  const checksumPath = `${absBackup}.sha256`;
  if (fs.existsSync(checksumPath)) {
    const expectedSha = fs.readFileSync(checksumPath, "utf8").trim().split(/\s+/)[0];
    if (expectedSha !== actualSha) {
      throw new Error(`Backup checksum mismatch: expected ${expectedSha}, got ${actualSha}`);
    }
  }

  fs.mkdirSync(path.dirname(absTarget), { recursive: true });
  // Remove stale WAL/SHM sidecars so SQLite never replays old WAL frames onto the restored DB.
  for (const sidecar of [`${absTarget}-wal`, `${absTarget}-shm`]) {
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }
  fs.copyFileSync(absBackup, absTarget);
  return { restoredPath: absTarget, sha256: actualSha };
}

if (require.main === module) {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  if (cmd === "backup") {
    const src = arg1 || process.env.VEXI_DB_PATH || "./data/vexi.sqlite";
    const dst = arg2 || `./backups/vexi-${Date.now()}.sqlite`;
    const res = backupSqliteDb(src, dst);
    console.log(`Backup written: ${res.backupPath} (${res.bytes} bytes, sha256=${res.sha256})`);
  } else if (cmd === "restore" && arg1) {
    const dst = arg2 || process.env.VEXI_DB_PATH || "./data/vexi.sqlite";
    const res = restoreSqliteDb(arg1, dst);
    console.log(`Restored ${res.restoredPath} (sha256=${res.sha256})`);
  } else {
    console.error("Usage: tsx scripts/backupDb.ts <backup|restore> [source] [target]");
    process.exit(1);
  }
}
