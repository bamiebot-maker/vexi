import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadConfig } from "../server/config";
import { createLogger } from "../server/logger";
import { VexiStore } from "../server/db";
import { VexiVaultService } from "../server/vaultService";
import { TxQueueWorker } from "../server/txQueue";
import { createVexiApp } from "../server/app";
import type { SmsNotifier } from "../server/smsNotifier";
import type {
  ChainTxResult,
  ReceiptStatus,
  TxSubmitOptions,
  VaultRelayer,
} from "../server/zamaRelayer";
import { HardhatFhevmRelayer } from "./helpers/hardhatRelayer";

const TEST_PEPPER = "e".repeat(64);
const CUSDT = 1_000_000n;

function makeTempDbPath(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vexi-${label}-`));
  return path.join(dir, "vexi.sqlite");
}

async function startServer(app: ReturnType<typeof createVexiApp>): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function postJson(baseUrl: string, pathname: string, body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function postForm(baseUrl: string, pathname: string, fields: Record<string, string>) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: res.status, text: await res.text() };
}

class RecordingNotifier implements SmsNotifier {
  readonly messages: Array<{ to: string; message: string }> = [];
  async sendSms(toPhoneE164: string, message: string): Promise<void> {
    this.messages.push({ to: toPhoneE164, message });
  }
}

describe("Vexi Production Architecture (Migrations, Multi-Instance, Async Queue, Recovery)", function () {
  this.timeout(60_000);

  describe("Config validation & structured logging", function () {
    it("fails fast on missing pepper, missing prod webhook secret, or invalid DATABASE_URL", function () {
      expect(() => loadConfig({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).to.throw(
        /VEXI_PHONE_PEPPER/
      );

      expect(() =>
        loadConfig({
          NODE_ENV: "production",
          VEXI_PHONE_PEPPER: TEST_PEPPER,
        } as NodeJS.ProcessEnv)
      ).to.throw(/VEXI_WEBHOOK_SECRET/);

      expect(() =>
        loadConfig({
          NODE_ENV: "development",
          VEXI_PHONE_PEPPER: TEST_PEPPER,
          DATABASE_URL: "mysql://invalid",
        } as NodeJS.ProcessEnv)
      ).to.throw(/DATABASE_URL/);

      const ok = loadConfig({
        NODE_ENV: "production",
        VEXI_PHONE_PEPPER: TEST_PEPPER,
        VEXI_WEBHOOK_SECRET: "prod-secret-xyz",
        DATABASE_URL: "postgresql://user:pass@localhost:5432/vexi",
        PORT: "4500",
      } as NodeJS.ProcessEnv);
      expect(ok.PORT).to.equal(4500);
      expect(ok.TX_QUEUE_POLL_MS).to.equal(500);
    });

    it("redacts PINs, phone numbers, secrets, and amounts from structured JSON logs", function () {
      const lines: string[] = [];
      const logger = createLogger((l) => lines.push(l));

      logger.info("test_event", {
        pin: "4821",
        phoneNumber: "+2348011112222",
        amount: 25_000_000n,
        privateKey: "0x" + "a".repeat(64),
        note: "Transfer from +2348099998888",
        txHash: "0x" + "b".repeat(64),
      });

      expect(lines).to.have.length(1);
      const raw = lines[0];
      expect(raw).to.not.include("4821");
      expect(raw).to.not.include("+2348011112222");
      expect(raw).to.not.include("+2348099998888");
      expect(raw).to.not.include("25000000");
      expect(raw).to.not.include("a".repeat(64));

      const parsed = JSON.parse(raw);
      expect(parsed.pin).to.equal("[REDACTED]");
      expect(parsed.phoneNumber).to.equal("[REDACTED]");
      expect(parsed.amount).to.equal("[REDACTED]");
      expect(parsed.note).to.include("[REDACTED_PHONE]");
      expect(parsed.txHash).to.equal("0x" + "b".repeat(64));
    });
  });

  describe("Versioned repeatable DB migrations", function () {
    it("applies migrations cleanly on a fresh DB and is idempotent on reopen", function () {
      const dbPath = makeTempDbPath("fresh");
      const store1 = new VexiStore(dbPath);
      expect(store1.ping()).to.equal(true);
      expect(store1.getAppliedMigrations().map((m) => m.version)).to.deep.equal([1, 2]);
      store1.close();

      // Reopen same file: migrations must not fail or duplicate.
      const store2 = new VexiStore(dbPath);
      expect(store2.getAppliedMigrations().map((m) => m.version)).to.deep.equal([1, 2]);
      store2.close();
    });

    it("upgrades an existing legacy Phase-3 DB without losing user rows", function () {
      const dbPath = makeTempDbPath("legacy");
      // Simulate pre-migration DB (only the original users table, no schema_migrations, no tx_queue/rate_limits).
      const raw = new DatabaseSync(dbPath);
      raw.exec(`
        CREATE TABLE users (
          phone_hash TEXT PRIMARY KEY,
          phone_e164 TEXT UNIQUE NOT NULL,
          pin_salt TEXT NOT NULL,
          pin_hash TEXT NOT NULL,
          failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
          locked_until_ms INTEGER NOT NULL DEFAULT 0,
          whitelist_enabled INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO users VALUES (
          '0x1111', '+2348010000001', 'salt', 'hash', 0, 0, 0, '2026-12-28T00:00:00.000Z'
        );
      `);
      raw.close();

      const upgraded = new VexiStore(dbPath);
      expect(upgraded.getAppliedMigrations().map((m) => m.version)).to.deep.equal([1, 2]);
      const preserved = upgraded.getUserByHash("0x1111");
      expect(preserved?.phoneE164).to.equal("+2348010000001");
      expect(upgraded.consumeRateLimit("http:+2348010000001", 2, 60_000, 1000)).to.equal(true);
      upgraded.close();
    });
  });

  describe("Multi-instance shared DB, readiness, and async USSD-to-SMS flow", function () {
    let dbPath: string;
    let storeA: VexiStore;
    let storeB: VexiStore;
    let relayer: HardhatFhevmRelayer;
    let notifier: RecordingNotifier;
    let queueA: TxQueueWorker;
    let serverA: http.Server;
    let serverB: http.Server;
    let urlA: string;
    let urlB: string;
    let serviceA: VexiVaultService;
    let shuttingDownA = false;
    let nowMs = 1_770_000_000_000;

    beforeEach(async function () {
      const [operator] = await ethers.getSigners();
      const factory = await ethers.getContractFactory("VexiVault");
      const vault = await factory.deploy(operator.address);
      await vault.waitForDeployment();
      const vaultAddress = await vault.getAddress();

      dbPath = makeTempDbPath("multi");
      storeA = new VexiStore(dbPath);
      storeB = new VexiStore(dbPath);
      relayer = new HardhatFhevmRelayer(vault, vaultAddress, operator);
      notifier = new RecordingNotifier();
      nowMs = 1_770_000_000_000;
      shuttingDownA = false;

      queueA = new TxQueueWorker({
        store: storeA,
        relayer,
        notifier,
        pollMs: 25,
        stuckTimeoutMs: 5_000,
        baseRetryMs: 25,
        now: () => nowMs,
      });

      serviceA = new VexiVaultService(storeA, relayer, {
        pepper: TEST_PEPPER,
        now: () => nowMs,
        rateLimitMax: 50,
      });
      const serviceB = new VexiVaultService(storeB, relayer, {
        pepper: TEST_PEPPER,
        now: () => nowMs,
        rateLimitMax: 50,
      });

      const appA = createVexiApp({
        store: storeA,
        service: serviceA,
        txQueue: queueA,
        pepper: TEST_PEPPER,
        rateLimitMax: 6,
        rateLimitWindowMs: 60_000,
        now: () => nowMs,
        isShuttingDown: () => shuttingDownA,
      });

      const appB = createVexiApp({
        store: storeB,
        service: serviceB,
        txQueue: queueA,
        pepper: TEST_PEPPER,
        rateLimitMax: 6,
        rateLimitWindowMs: 60_000,
        now: () => nowMs,
      });

      const startedA = await startServer(appA);
      const startedB = await startServer(appB);
      serverA = startedA.server;
      urlA = startedA.baseUrl;
      serverB = startedB.server;
      urlB = startedB.baseUrl;

      serviceA.registerUser("08011112222", "4821");
      serviceA.registerUser("08033334444", "9102");
      serviceA.setAlias("08011112222", "4821", "Mama", "08033334444");
      await serviceA.deposit({ phone: "08011112222", amountUnits: 100n * CUSDT });
    });

    afterEach(async function () {
      await queueA.stop();
      await new Promise<void>((r) => serverA.close(() => r()));
      await new Promise<void>((r) => serverB.close(() => r()));
      storeA.close();
      storeB.close();
    });

    it("serves /api/ready with 200 when healthy and 503 when shutting down", async function () {
      const okRes = await fetch(`${urlA}/api/ready`);
      expect(okRes.status).to.equal(200);
      const okBody = (await okRes.json()) as any;
      expect(okBody.ok).to.equal(true);
      expect(okBody.db).to.equal("ok");
      expect(okBody.migrations).to.equal(2);

      shuttingDownA = true;
      const downRes = await fetch(`${urlA}/api/ready`);
      expect(downRes.status).to.equal(503);
      const downBody = (await downRes.json()) as any;
      expect(downBody.reason).to.equal("shutting_down");
    });

    it("deduplicates duplicate SMS webhooks across two server instances sharing one DB", async function () {
      // Step 1 lands on Instance A -> creates persistent pending SMS challenge.
      const step1 = await postJson(urlA, "/api/sms", {
        id: "AT-MULTI-STEP1",
        from: "+2348011112222",
        text: "Send 20 to Mama",
      });
      expect(step1.status).to.equal(200);
      expect(step1.body.reply).to.include("Reply with your 4-digit PIN");

      // Step 2 (PIN confirmation) lands on Instance B -> executes transfer via shared DB session.
      const step2B = await postJson(urlB, "/api/sms", {
        id: "AT-MULTI-STEP2",
        from: "+2348011112222",
        text: "4821",
      });
      expect(step2B.status).to.equal(200);
      expect(step2B.body.duplicate).to.equal(false);
      expect(step2B.body.reply).to.include("Sent 20.00 cUSDT");

      // Duplicate webhook delivery of Step 2 lands on Instance A -> must return duplicate: true!
      const dupA = await postJson(urlA, "/api/sms", {
        id: "AT-MULTI-STEP2",
        from: "+2348011112222",
        text: "4821",
      });
      expect(dupA.status).to.equal(200);
      expect(dupA.body.duplicate).to.equal(true);
      expect(dupA.body.reply).to.equal(step2B.body.reply);

      const senderBal = await serviceA.checkBalance({ phone: "08011112222", pin: "4821" });
      const mamaBal = await serviceA.checkBalance({ phone: "08033334444", pin: "9102" });
      expect(senderBal.balanceUnits).to.equal(80n * CUSDT);
      expect(mamaBal.balanceUnits).to.equal(20n * CUSDT);
    });

    it("shares rate limits and PIN lockout counters across two server instances", async function () {
      // Request 1 on Instance A: initiate Balance challenge
      await postJson(urlA, "/api/sms", { id: "L1", from: "+2348011112222", text: "Balance" });
      // Requests 2 & 3 on Instance A: 2 wrong PIN attempts
      await postJson(urlA, "/api/sms", { id: "L2", from: "+2348011112222", text: "0000" });
      await postJson(urlA, "/api/sms", { id: "L3", from: "+2348011112222", text: "0000" });
      // Request 4 on Instance B: 3rd wrong PIN triggers shared lockout in DB
      await postJson(urlB, "/api/sms", { id: "L4", from: "+2348011112222", text: "0000" });

      // Request 5 on Instance A: even with the CORRECT PIN, account is locked across instances
      await postJson(urlA, "/api/sms", { id: "L5", from: "+2348011112222", text: "Balance" });
      const lockedRes = await postJson(urlA, "/api/sms", {
        id: "L6",
        from: "+2348011112222",
        text: "4821",
      });
      expect(lockedRes.status).to.equal(200);
      expect(lockedRes.body.reply).to.match(/Too many failed PIN attempts/i);

      // Request 7 on Instance B exceeds shared rateLimitMax=6 -> 429 Too Many Requests
      const limitedRes = await postJson(urlB, "/api/sms", {
        id: "L7",
        from: "+2348011112222",
        text: "Balance",
      });
      expect(limitedRes.status).to.equal(429);
    });

    it("executes async USSD-to-SMS transfer, clears plaintext amount on confirm, and notifies via SMS", async function () {
      const ussdRes = await postForm(urlA, "/api/ussd", {
        sessionId: "AT-ASYNC-001",
        phoneNumber: "+2348011112222",
        text: "1*Mama*15*1*4821",
      });

      expect(ussdRes.status).to.equal(200);
      expect(ussdRes.text).to.match(/^END Processing transfer of 15\.00 cUSDT to Mama/);
      expect(ussdRes.text).to.include("SMS confirmation shortly");

      // Duplicate delivery of the exact same USSD hop to Instance B returns cached reply without double-queueing.
      const dupRes = await postForm(urlB, "/api/ussd", {
        sessionId: "AT-ASYNC-001",
        phoneNumber: "+2348011112222",
        text: "1*Mama*15*1*4821",
      });
      expect(dupRes.text).to.equal(ussdRes.text);

      // Drain background queue -> executes on real FHEVM mock contract.
      await queueA.drain();

      const job = storeA.getTxQueueByIdempotencyKey("ussd-send:AT-ASYNC-001");
      expect(job?.status).to.equal("confirmed");
      expect(job?.txHash).to.match(/^0x[0-9a-f]{64}$/i);
      // Privacy check: completed row must NOT retain plaintext amount or notify phone.
      expect(job?.amountUnits).to.equal(null);
      expect(job?.notifyPhone).to.equal(null);

      // Outbound SMS confirmation delivered.
      expect(notifier.messages).to.have.length(1);
      expect(notifier.messages[0].to).to.equal("+2348011112222");
      expect(notifier.messages[0].message).to.include("Sent 15.00 cUSDT to Mama");

      // On-chain balances updated exactly once.
      const senderBal = await serviceA.checkBalance({ phone: "08011112222", pin: "4821" });
      const mamaBal = await serviceA.checkBalance({ phone: "08033334444", pin: "9102" });
      expect(senderBal.balanceUnits).to.equal(85n * CUSDT);
      expect(mamaBal.balanceUnits).to.equal(15n * CUSDT);
    });
  });

  describe("Relayer queue: crash recovery, stuck-tx replacement, and 50 concurrent sends", function () {
    it("recovers a mid-flight submitted tx after crash/restart without double-submitting", async function () {
      const dbPath = makeTempDbPath("crash");
      let nowMs = 1_770_000_000_000;
      const submittedTxs: Array<{ nonce?: number; gasPriceWei?: bigint; txHash: string }> = [];
      const receipts = new Map<string, ReceiptStatus>();
      let txCounter = 0;

      const makeSimulatedRelayer = (): VaultRelayer => ({
        vaultAddress: "0x" + "1".repeat(40),
        operatorAddress: "0x" + "2".repeat(40),
        async getPendingNonce() {
          return 10;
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
        async transferConfidential(_from, _to, _amt, opts?: TxSubmitOptions): Promise<ChainTxResult> {
          txCounter += 1;
          const txHash = "0x" + txCounter.toString(16).padStart(64, "0");
          submittedTxs.push({ nonce: opts?.nonce, gasPriceWei: opts?.gasPriceWei, txHash });
          receipts.set(txHash, "pending");
          return { txHash, pending: true };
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
          return 0n;
        },
      });

      // Process 1 submits tx, gets txHash, persists 'submitted', then "crashes" (store closed).
      const store1 = new VexiStore(dbPath);
      const notifier1 = new RecordingNotifier();
      const worker1 = new TxQueueWorker({
        store: store1,
        relayer: makeSimulatedRelayer(),
        notifier: notifier1,
        pollMs: 100,
        stuckTimeoutMs: 10_000,
        now: () => nowMs,
      });

      worker1.enqueue({
        idempotencyKey: "crash-tx-1",
        kind: "transfer",
        fromHash: "0x" + "a".repeat(64),
        toHash: "0x" + "b".repeat(64),
        amountUnits: 5n * CUSDT,
        notifyPhone: "+2348011112222",
        notifyLabel: "Mama",
      });
      await worker1.tick();
      expect(submittedTxs).to.have.length(1);
      const firstTxHash = submittedTxs[0].txHash;
      expect(store1.getTxQueueByIdempotencyKey("crash-tx-1")?.status).to.equal("submitted");
      store1.close(); // Simulated sudden crash

      // While server was down, the tx confirmed on-chain.
      receipts.set(firstTxHash, "confirmed");
      nowMs += 500;

      // Process 2 starts fresh against the same SQLite DB.
      const store2 = new VexiStore(dbPath);
      const notifier2 = new RecordingNotifier();
      const worker2 = new TxQueueWorker({
        store: store2,
        relayer: makeSimulatedRelayer(),
        notifier: notifier2,
        pollMs: 100,
        stuckTimeoutMs: 10_000,
        now: () => nowMs,
      });

      await worker2.tick();

      // Must NOT have re-submitted a second transaction!
      expect(submittedTxs).to.have.length(1);
      const recovered = store2.getTxQueueByIdempotencyKey("crash-tx-1");
      expect(recovered?.status).to.equal("confirmed");
      expect(recovered?.txHash).to.equal(firstTxHash);
      expect(recovered?.amountUnits).to.equal(null);
      expect(notifier2.messages).to.have.length(1);
      expect(notifier2.messages[0].message).to.include("Sent 5.00 cUSDT to Mama");
      store2.close();
    });

    it("replaces a stuck pending transaction with the same nonce and +25% bumped gas price", async function () {
      const dbPath = makeTempDbPath("stuck");
      let nowMs = 1_770_000_000_000;
      const submissions: Array<{ nonce?: number; gasPriceWei?: bigint; txHash: string }> = [];
      const receipts = new Map<string, ReceiptStatus>();
      let seq = 0;

      const relayer: VaultRelayer = {
        vaultAddress: "0x" + "1".repeat(40),
        operatorAddress: "0x" + "2".repeat(40),
        async getPendingNonce() {
          return 42;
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
        async transferConfidential(_f, _t, _a, opts?: TxSubmitOptions): Promise<ChainTxResult> {
          seq += 1;
          const txHash = "0x" + seq.toString(16).padStart(64, "0");
          submissions.push({ nonce: opts?.nonce, gasPriceWei: opts?.gasPriceWei, txHash });
          if (seq === 1) {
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
          return 0n;
        },
      };

      const store = new VexiStore(dbPath);
      const worker = new TxQueueWorker({
        store,
        relayer,
        pollMs: 100,
        stuckTimeoutMs: 5_000,
        now: () => nowMs,
      });

      worker.enqueue({
        idempotencyKey: "stuck-1",
        kind: "transfer",
        fromHash: "0x" + "a".repeat(64),
        toHash: "0x" + "b".repeat(64),
        amountUnits: 10n * CUSDT,
      });

      await worker.tick();
      expect(submissions).to.have.length(1);
      expect(submissions[0].nonce).to.equal(42);
      expect(submissions[0].gasPriceWei).to.equal(1_200_000_000n);

      // Advance time past stuckTimeoutMs -> worker replaces tx with SAME nonce & >= +25% gas price.
      nowMs += 6_000;
      await worker.tick();

      expect(submissions).to.have.length(2);
      expect(submissions[1].nonce).to.equal(42);
      expect(submissions[1].gasPriceWei!).to.be.greaterThanOrEqual(1_500_000_000n);
      expect(store.getTxQueueByIdempotencyKey("stuck-1")?.status).to.equal("confirmed");
      store.close();
    });

    it("processes 50 concurrent sends with monotonic nonces and retries transient RPC errors", async function () {
      const dbPath = makeTempDbPath("concurrent50");
      let nowMs = 1_770_000_000_000;
      let chainNonce = 100;
      let callCount = 0;
      const confirmedNonces: number[] = [];

      const relayer: VaultRelayer = {
        vaultAddress: "0x" + "1".repeat(40),
        operatorAddress: "0x" + "2".repeat(40),
        async getPendingNonce() {
          return chainNonce;
        },
        async estimateGasPriceWei() {
          return 1_200_000_000n;
        },
        async getReceiptStatus() {
          return "confirmed";
        },
        async depositConfidential() {
          return { txHash: "0x" + "0".repeat(64) };
        },
        async transferConfidential(_f, _t, _a, opts?: TxSubmitOptions): Promise<ChainTxResult> {
          callCount += 1;
          // Inject transient RPC errors on every 10th call to test backoff & nonce resync.
          if (callCount % 10 === 0) {
            throw new Error("RPC temporary timeout");
          }
          const nonce = opts?.nonce ?? chainNonce;
          confirmedNonces.push(nonce);
          chainNonce = Math.max(chainNonce, nonce + 1);
          const txHash = "0x" + (nonce + 1000).toString(16).padStart(64, "0");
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
          return 0n;
        },
      };

      const store = new VexiStore(dbPath);
      const worker = new TxQueueWorker({
        store,
        relayer,
        pollMs: 10,
        baseRetryMs: 10,
        maxAttempts: 5,
        now: () => nowMs,
      });

      // Fire 50 concurrent enqueues from 50 different senders simultaneously.
      await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          Promise.resolve().then(() =>
            worker.enqueue({
              idempotencyKey: `burst-${i}`,
              kind: "transfer",
              fromHash: "0x" + (i + 1).toString(16).padStart(64, "0"),
              toHash: "0x" + (i + 101).toString(16).padStart(64, "0"),
              amountUnits: 1n * CUSDT,
            })
          )
        )
      );

      // Advance logical clock between ticks so exponential backoff retries become due.
      for (let round = 0; round < 10; round++) {
        await worker.tick();
        if (store.listTxQueueByStatus("confirmed", 100).length === 50) break;
        nowMs += 500;
      }

      const confirmed = store.listTxQueueByStatus("confirmed", 100);
      expect(confirmed).to.have.length(50);
      expect(store.listTxQueueByStatus("failed", 100)).to.have.length(0);

      // Every single one of the 50 confirmed sends must have a unique, strictly monotonic nonce 100..149.
      expect(confirmedNonces).to.have.length(50);
      expect(new Set(confirmedNonces).size).to.equal(50);
      expect(confirmedNonces[0]).to.equal(100);
      expect(confirmedNonces[49]).to.equal(149);

      // Privacy invariant: zero completed rows retain plaintext amounts.
      for (const row of confirmed) {
        expect(row.amountUnits).to.equal(null);
      }
      store.close();
    });
  });
});
