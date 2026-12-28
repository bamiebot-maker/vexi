import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { VexiStore } from "../server/db";
import { VexiMetrics } from "../server/metrics";
import { TxQueueWorker } from "../server/txQueue";
import { VexiVaultService } from "../server/vaultService";
import { createVexiApp } from "../server/app";
import type { ChainTxResult, VaultRelayer } from "../server/zamaRelayer";

const PEPPER = "a".repeat(64);
const SECRET = "load-test-secret";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(1));
}

async function runBenchmark(
  name: string,
  total: number,
  concurrency: number,
  fn: (i: number) => Promise<boolean>
) {
  const latencies: number[] = [];
  let ok = 0;
  let err = 0;
  let cursor = 0;
  const tStart = performance.now();

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= total) break;
      const t0 = performance.now();
      try {
        const success = await fn(idx);
        if (success) ok++;
        else err++;
      } catch {
        err++;
      }
      latencies.push(performance.now() - t0);
    }
  });
  await Promise.all(workers);

  const elapsedSec = (performance.now() - tStart) / 1000;
  latencies.sort((a, b) => a - b);
  return {
    name,
    total,
    concurrency,
    ok,
    err,
    rps: Number((total / elapsedSec).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    maxMs: percentile(latencies, 100),
  };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vexi-load-"));
  const dbPath = path.join(dir, "vexi.sqlite");
  const store = new VexiStore(dbPath, { encryptionKey: PEPPER });
  const metrics = new VexiMetrics();

  let nonce = 1;
  const relayer: VaultRelayer = {
    vaultAddress: "0x" + "1".repeat(40),
    operatorAddress: "0x" + "2".repeat(40),
    async getPendingNonce() {
      return nonce;
    },
    async estimateGasPriceWei() {
      return 1_200_000_000n;
    },
    async getReceiptStatus() {
      return "confirmed";
    },
    async depositConfidential(): Promise<ChainTxResult> {
      return { txHash: "0x" + (nonce++).toString(16).padStart(64, "0") };
    },
    async transferConfidential(): Promise<ChainTxResult> {
      await new Promise((r) => setTimeout(r, 15));
      return { txHash: "0x" + (nonce++).toString(16).padStart(64, "0") };
    },
    async setDailyCap(): Promise<ChainTxResult> {
      return { txHash: "0x" + (nonce++).toString(16).padStart(64, "0") };
    },
    async clearDailyCap(): Promise<ChainTxResult> {
      return { txHash: "0x" + (nonce++).toString(16).padStart(64, "0") };
    },
    async setFrozen(): Promise<ChainTxResult> {
      return { txHash: "0x" + (nonce++).toString(16).padStart(64, "0") };
    },
    async isFrozen() {
      return false;
    },
    async decryptBalance() {
      return 100_000_000n;
    },
  };

  const txQueue = new TxQueueWorker({ store, relayer, metrics, pollMs: 25 });
  const service = new VexiVaultService(store, relayer, { pepper: PEPPER, rateLimitMax: 10_000 });
  const app = createVexiApp({
    store,
    service,
    txQueue,
    metrics,
    pepper: PEPPER,
    webhookSecret: SECRET,
    rateLimitMax: 10_000,
  });

  // Register 10 users + Mama recipient
  const users = Array.from({ length: 10 }, (_, i) => `+23480110000${String(i).padStart(2, "0")}`);
  const mama = "+2348099000000";
  service.registerUser(mama, "9102");
  for (const u of users) {
    service.registerUser(u, "4821");
    service.setAlias(u, "4821", "Mama", mama);
  }

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  txQueue.start();

  // 1. Concurrent USSD Menu Navigation (non-PIN hops)
  const menuRes = await runBenchmark("USSD menu navigation (no PIN)", 200, 20, async (i) => {
    const u = users[i % users.length];
    const r = await fetch(`${baseUrl}/api/ussd`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "x-vexi-webhook-secret": SECRET,
      },
      body: new URLSearchParams({ sessionId: `M-${i}`, phoneNumber: u, text: "1*Mama*10" }).toString(),
    });
    return r.status === 200;
  });

  // 2. Concurrent SMS Command Burst (deterministic parser -> 2-step challenge)
  const smsRes = await runBenchmark("SMS command burst (parser + DB)", 200, 20, async (i) => {
    const u = users[i % users.length];
    const r = await fetch(`${baseUrl}/api/sms`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-vexi-webhook-secret": SECRET,
      },
      body: JSON.stringify({ id: `LOAD-SMS-${i}`, from: u, text: "Send 5 to Mama" }),
    });
    return r.status === 200;
  });

  // 3. Concurrent USSD Final PIN Confirmations (scrypt N=32768 + async txQueue enqueue)
  const pinRes = await runBenchmark("USSD PIN confirm + async enqueue", 30, 10, async (i) => {
    const u = users[i % users.length];
    const r = await fetch(`${baseUrl}/api/ussd`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "x-vexi-webhook-secret": SECRET,
      },
      body: new URLSearchParams({
        sessionId: `PIN-${i}`,
        phoneNumber: u,
        text: "1*Mama*5*1*4821",
      }).toString(),
    });
    const txt = await r.text();
    return r.status === 200 && txt.startsWith("END Processing");
  });

  await txQueue.drain();
  await txQueue.stop();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });

  console.log(JSON.stringify({ results: [menuRes, smsRes, pinRes], metrics: metrics.snapshot() }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
