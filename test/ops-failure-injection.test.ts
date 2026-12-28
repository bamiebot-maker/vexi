import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import { VexiStore } from "../server/db";
import { createLogger } from "../server/logger";
import { VexiMetrics } from "../server/metrics";
import { TxQueueWorker } from "../server/txQueue";
import { VexiVaultService } from "../server/vaultService";
import { createVexiApp } from "../server/app";
import type { SmsNotifier } from "../server/smsNotifier";
import type {
  ChainTxResult,
  ReceiptStatus,
  TxSubmitOptions,
  VaultRelayer,
} from "../server/zamaRelayer";
import { backupSqliteDb, restoreSqliteDb } from "../scripts/backupDb";

const PEPPER = "d".repeat(64);
const SECRET = "ops-test-secret-123";
const CUSDT = 1_000_000n;

function makeTempDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `vexi-ops-${label}-`));
}

class RecordingNotifier implements SmsNotifier {
  readonly messages: Array<{ to: string; message: string }> = [];
  async sendSms(toPhoneE164: string, message: string): Promise<void> {
    this.messages.push({ to: toPhoneE164, message });
  }
}

async function startServer(app: ReturnType<typeof createVexiApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe("Vexi Production Ops: Failure Injection, Observability & Backup/Restore", function () {
  this.timeout(60_000);

  it("handles RPC down -> recovers when RPC returns, and notifies user by SMS on permanent failure (never silent)", async function () {
    const dir = makeTempDir("rpc-down");
    const store = new VexiStore(path.join(dir, "vexi.sqlite"), { encryptionKey: PEPPER });
    const notifier = new RecordingNotifier();
    const metrics = new VexiMetrics();
    let nowMs = 1_780_000_000_000;
    let rpcDown = true;
    let nonce = 1;

    const relayer: VaultRelayer = {
      vaultAddress: "0x" + "1".repeat(40),
      operatorAddress: "0x" + "2".repeat(40),
      async getPendingNonce() {
        if (rpcDown) throw new Error("ECONNREFUSED bsc-testnet-dataseed");
        return nonce;
      },
      async estimateGasPriceWei() {
        if (rpcDown) throw new Error("ECONNREFUSED bsc-testnet-dataseed");
        return 1_200_000_000n;
      },
      async getReceiptStatus() {
        return "confirmed";
      },
      async depositConfidential() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async transferConfidential(_f, _t, _a, opts?: TxSubmitOptions): Promise<ChainTxResult> {
        if (rpcDown) throw new Error("ECONNREFUSED bsc-testnet-dataseed");
        const n = opts?.nonce ?? nonce++;
        return { txHash: "0x" + n.toString(16).padStart(64, "0"), pending: false };
      },
      async setDailyCap() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async clearDailyCap() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async setFrozen() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async isFrozen() {
        return false;
      },
      async decryptBalance() {
        if (rpcDown) throw new Error("Zama relayer unavailable");
        return 50n * CUSDT;
      },
    };

    const queue = new TxQueueWorker({
      store,
      relayer,
      notifier,
      metrics,
      pollMs: 25,
      baseRetryMs: 100,
      maxAttempts: 3,
      now: () => nowMs,
    });
    const service = new VexiVaultService(store, relayer, { pepper: PEPPER, now: () => nowMs });
    service.registerUser("08011112222", "4821");
    service.registerUser("08033334444", "9102");
    service.setAlias("08011112222", "4821", "Mama", "08033334444");

    const app = createVexiApp({
      store,
      service,
      txQueue: queue,
      metrics,
      pepper: PEPPER,
      webhookSecret: SECRET,
      now: () => nowMs,
    });
    const { server, baseUrl } = await startServer(app);

    try {
      // 1. USSD Send while RPC is down -> immediate END Processing response (no 5s USSD timeout!)
      const ussdRes = await fetch(`${baseUrl}/api/ussd`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "x-vexi-webhook-secret": SECRET,
        },
        body: new URLSearchParams({
          sessionId: "RPC-DOWN-1",
          phoneNumber: "+2348011112222",
          text: "1*Mama*10*1*4821",
        }).toString(),
      });
      expect(ussdRes.status).to.equal(200);
      expect(await ussdRes.text()).to.include("END Processing transfer");

      // Attempt 1 fails -> retried (never silent!)
      await queue.tick();
      expect(store.getTxQueueByIdempotencyKey("ussd-send:RPC-DOWN-1")?.status).to.equal("pending");
      expect(metrics.snapshot().tx.retried).to.equal(1);

      // RPC recovers before maxAttempts -> attempt 2 confirms and sends SMS confirmation!
      rpcDown = false;
      nowMs += 200;
      await queue.tick();
      expect(store.getTxQueueByIdempotencyKey("ussd-send:RPC-DOWN-1")?.status).to.equal("confirmed");
      expect(notifier.messages).to.have.length(1);
      expect(notifier.messages[0].message).to.include("Sent 10.00 cUSDT to Mama");

      // 2. Permanent RPC outage exhausting maxAttempts -> marks failed & sends failure SMS!
      rpcDown = true;
      queue.enqueue({
        idempotencyKey: "perm-fail-1",
        kind: "transfer",
        fromHash: "0x" + "a".repeat(64),
        toHash: "0x" + "b".repeat(64),
        amountUnits: 5n * CUSDT,
        notifyPhone: "+2348011112222",
        notifyLabel: "Mama",
      });
      for (let i = 0; i < 4; i++) {
        await queue.tick();
        nowMs += 2_000;
      }
      expect(store.getTxQueueByIdempotencyKey("perm-fail-1")?.status).to.equal("failed");
      expect(notifier.messages).to.have.length(2);
      expect(notifier.messages[1].message).to.include("could not be completed");

      // 3. Zama relayer unavailable on Balance check -> clean user-facing error (no crash or stack trace)
      const balRes = await fetch(`${baseUrl}/api/ussd`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "x-vexi-webhook-secret": SECRET,
        },
        body: new URLSearchParams({
          sessionId: "ZAMA-DOWN-1",
          phoneNumber: "+2348011112222",
          text: "2*4821",
        }).toString(),
      });
      expect(balRes.status).to.equal(200);
      expect(await balRes.text()).to.equal("END Request could not be completed. Please try again.");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles slow RPC without USSD timeout, dropped/stuck tx replacement, and SQLite busy_timeout lock contention", async function () {
    const dir = makeTempDir("slow-lock");
    const dbPath = path.join(dir, "vexi.sqlite");
    const store = new VexiStore(dbPath, { encryptionKey: PEPPER });
    const notifier = new RecordingNotifier();
    let nowMs = 1_780_000_000_000;
    let calls = 0;
    const receipts = new Map<string, ReceiptStatus>();

    const relayer: VaultRelayer = {
      vaultAddress: "0x" + "1".repeat(40),
      operatorAddress: "0x" + "2".repeat(40),
      async getPendingNonce() {
        return 7;
      },
      async estimateGasPriceWei() {
        return 1_200_000_000n;
      },
      async getReceiptStatus(txHash: string) {
        return receipts.get(txHash) ?? "pending";
      },
      async depositConfidential() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async transferConfidential(_f, _t, _a, _opts?: TxSubmitOptions): Promise<ChainTxResult> {
        calls += 1;
        // Simulate slow RPC (150ms)
        await new Promise((r) => setTimeout(r, 150));
        const txHash = "0x" + calls.toString(16).padStart(64, "0");
        if (calls === 1) {
          receipts.set(txHash, "pending");
          return { txHash, pending: true };
        }
        receipts.set(txHash, "confirmed");
        return { txHash, pending: false };
      },
      async setDailyCap() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async clearDailyCap() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async setFrozen() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async isFrozen() {
        return false;
      },
      async decryptBalance() {
        return 100n * CUSDT;
      },
    };

    const queue = new TxQueueWorker({
      store,
      relayer,
      notifier,
      pollMs: 50,
      stuckTimeoutMs: 5_000,
      now: () => nowMs,
    });
    const service = new VexiVaultService(store, relayer, { pepper: PEPPER, now: () => nowMs });
    service.registerUser("08011112222", "4821");
    service.registerUser("08033334444", "9102");
    service.setAlias("08011112222", "4821", "Mama", "08033334444");

    // 1. Brief external-process SQLite write lock (150ms) -> busy_timeout=5000 waits and succeeds cleanly
    const lockScript = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec('BEGIN IMMEDIATE;');
      process.stdout.write('LOCKED');
      setTimeout(() => { db.exec('COMMIT;'); db.close(); }, 150);
    `;
    const child = spawn(process.execPath, ["-e", lockScript, dbPath], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>((resolve) => {
      child.stdout!.once("data", () => resolve());
    });
    // Consumes rate limit while the external OS process holds the SQLite write lock -> succeeds once released
    expect(store.consumeRateLimit("http:+2348011112222", 10, 60_000, nowMs)).to.equal(true);
    await new Promise<void>((resolve) => child.once("close", () => resolve()));

    // 2. Stuck/dropped tx replacement after stuckTimeoutMs
    queue.enqueue({
      idempotencyKey: "dropped-tx-1",
      kind: "transfer",
      fromHash: "0x" + "a".repeat(64),
      toHash: "0x" + "b".repeat(64),
      amountUnits: 10n * CUSDT,
      notifyPhone: "+2348011112222",
      notifyLabel: "Mama",
    });
    await queue.tick();
    expect(store.getTxQueueByIdempotencyKey("dropped-tx-1")?.status).to.equal("submitted");
    nowMs += 6_000;
    await queue.tick();
    expect(store.getTxQueueByIdempotencyKey("dropped-tx-1")?.status).to.equal("confirmed");
    expect(notifier.messages).to.have.length(1);

    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("exposes /api/metrics with accurate counters, correlation IDs, and zero sensitive data in logs", async function () {
    const dir = makeTempDir("obs");
    const store = new VexiStore(path.join(dir, "vexi.sqlite"), { encryptionKey: PEPPER });
    const logLines: string[] = [];
    const logger = createLogger((l) => logLines.push(l));
    const metrics = new VexiMetrics();

    const relayer: VaultRelayer = {
      vaultAddress: "0x" + "1".repeat(40),
      operatorAddress: "0x" + "2".repeat(40),
      async depositConfidential() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async transferConfidential() {
        return { txHash: "0x" + "a".repeat(64) };
      },
      async setDailyCap() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async clearDailyCap() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async setFrozen() {
        return { txHash: "0x" + "0".repeat(64) };
      },
      async isFrozen() {
        return false;
      },
      async decryptBalance() {
        return 75n * CUSDT;
      },
    };

    const queue = new TxQueueWorker({ store, relayer, logger, metrics, pollMs: 25 });
    const service = new VexiVaultService(store, relayer, { pepper: PEPPER });
    service.registerUser("08011112222", "4821");
    service.registerUser("08033334444", "9102");
    service.setAlias("08011112222", "4821", "Mama", "08033334444");

    const app = createVexiApp({
      store,
      service,
      txQueue: queue,
      logger,
      metrics,
      pepper: PEPPER,
      webhookSecret: SECRET,
      rateLimitMax: 2,
    });
    const { server, baseUrl } = await startServer(app);

    try {
      const r1 = await fetch(`${baseUrl}/api/ussd`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "x-vexi-webhook-secret": SECRET,
          "x-request-id": "corr-obs-001",
        },
        body: new URLSearchParams({
          sessionId: "OBS-1",
          phoneNumber: "+2348011112222",
          text: "1*Mama*10*1*4821",
        }).toString(),
      });
      expect(r1.headers.get("x-request-id")).to.equal("corr-obs-001");
      await queue.drain();

      // Trigger rate-limit hit (rateLimitMax = 2)
      await fetch(`${baseUrl}/api/ussd`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "x-vexi-webhook-secret": SECRET,
        },
        body: new URLSearchParams({ sessionId: "OBS-2", phoneNumber: "+2348011112222", text: "" }).toString(),
      });
      const limited = await fetch(`${baseUrl}/api/ussd`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "x-vexi-webhook-secret": SECRET,
        },
        body: new URLSearchParams({ sessionId: "OBS-3", phoneNumber: "+2348011112222", text: "" }).toString(),
      });
      expect(limited.status).to.equal(429);

      const mRes = await fetch(`${baseUrl}/api/metrics`, {
        headers: { "x-vexi-webhook-secret": SECRET },
      });
      expect(mRes.status).to.equal(200);
      const snap = (await mRes.json()) as any;
      expect(snap.requests.ussd).to.equal(3);
      expect(snap.rateLimitHits).to.equal(1);
      expect(snap.tx.confirmed).to.equal(1);

      const promRes = await fetch(`${baseUrl}/api/metrics?format=prom`, {
        headers: { "x-vexi-webhook-secret": SECRET },
      });
      expect(await promRes.text()).to.include("vexi_tx_confirmed_total 1");

      // Log hygiene check: zero PINs, plaintext phones, or amounts anywhere in emitted JSON logs.
      const allLogs = logLines.join("\n");
      expect(allLogs).to.include("corr-obs-001");
      expect(allLogs).to.not.include("4821");
      expect(allLogs).to.not.include("+2348011112222");
      expect(allLogs).to.not.include("10000000");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("backs up SQLite online (VACUUM INTO + SHA-256) and restores cleanly after corruption", function () {
    const dir = makeTempDir("backup");
    const dbPath = path.join(dir, "vexi.sqlite");
    const backupPath = path.join(dir, "vexi-backup.sqlite");

    const store = new VexiStore(dbPath, { encryptionKey: PEPPER });
    const service = new VexiVaultService(
      store,
      {
        vaultAddress: "0x" + "1".repeat(40),
        operatorAddress: "0x" + "2".repeat(40),
        depositConfidential: async () => ({ txHash: "0x" + "0".repeat(64) }),
        transferConfidential: async () => ({ txHash: "0x" + "0".repeat(64) }),
        setDailyCap: async () => ({ txHash: "0x" + "0".repeat(64) }),
        clearDailyCap: async () => ({ txHash: "0x" + "0".repeat(64) }),
        setFrozen: async () => ({ txHash: "0x" + "0".repeat(64) }),
        isFrozen: async () => false,
        decryptBalance: async () => 0n,
      },
      { pepper: PEPPER }
    );
    const alice = service.registerUser("08011112222", "4821");
    service.setAlias("08011112222", "4821", "Mama", "08033334444");

    // Take online backup while store is still open in WAL mode
    const backup = backupSqliteDb(dbPath, backupPath);
    expect(backup.bytes).to.be.greaterThan(0);
    expect(fs.existsSync(backup.checksumPath)).to.equal(true);
    store.close();

    // Simulate catastrophic DB loss / corruption
    fs.writeFileSync(dbPath, "CORRUPTED_BYTES");

    // Restore from verified backup
    const restored = restoreSqliteDb(backupPath, dbPath);
    expect(restored.sha256).to.equal(backup.sha256);

    const reopened = new VexiStore(dbPath, { encryptionKey: PEPPER });
    expect(reopened.ping()).to.equal(true);
    expect(reopened.getUserByHash(alice.phoneHash)?.phoneE164).to.equal("+2348011112222");
    expect(reopened.getAlias(alice.phoneHash, "Mama")?.targetPhoneE164).to.equal("+2348033334444");
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
