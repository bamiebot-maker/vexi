import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { createVexiApp } from "../server/app";
import { VexiStore } from "../server/db";
import { VexiMetrics } from "../server/metrics";
import type { SmsNotifier } from "../server/smsNotifier";
import { TxQueueWorker } from "../server/txQueue";
import { VexiVaultService } from "../server/vaultService";
import { HardhatFhevmRelayer } from "../test/helpers/hardhatRelayer";

// Local-only dev harness. It starts the real backend and a real VexiVault on the
// Hardhat FHEVM mock, seeds the two documented test accounts, and exposes a
// read-only JSON-RPC bridge so the observer pane reads the same chain independently.

const PEPPER = "d".repeat(64);
const WEBHOOK_SECRET = "local-dev-secret";
const CUSDT = 1_000_000n;
const API_PORT = 4300;
const RPC_PORT = 8545;

const READ_ONLY_RPC_METHODS = new Set([
  "eth_chainId",
  "net_version",
  "eth_blockNumber",
  "eth_getCode",
  "eth_call",
  "eth_getLogs",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionReceipt",
]);

class ConsoleNotifier implements SmsNotifier {
  async sendSms(_to: string, _message: string): Promise<void> {
    // Redact recipient phone and message body so no PII or amounts appear in logs.
    console.log("[local demo] outbound SMS dispatched (recipient and body redacted)");
  }
}

describe("VEXI local demo harness", function () {
  this.timeout(0);

  it("runs the real backend, local FHEVM chain, and read-only RPC bridge", async function () {
    if (!fhevm.isMock) this.skip();

    const [owner, operator] = await ethers.getSigners();
    const VexiVault = await ethers.getContractFactory("VexiVault", owner);
    const vault = await VexiVault.deploy(operator.address);
    await vault.waitForDeployment();
    const vaultAddress = await vault.getAddress();

    const dataDir = path.resolve(__dirname, "../data");
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, "vexi-demo.sqlite");
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }

    const store = new VexiStore(dbPath, { encryptionKey: PEPPER });
    const relayer = new HardhatFhevmRelayer(vault, vaultAddress, operator);
    const notifier = new ConsoleNotifier();
    const metrics = new VexiMetrics();
    const queue = new TxQueueWorker({ store, relayer, notifier, metrics, pollMs: 250 });
    const service = new VexiVaultService(store, relayer, { pepper: PEPPER });
    const app = createVexiApp({
      store,
      service,
      txQueue: queue,
      metrics,
      pepper: PEPPER,
      webhookSecret: WEBHOOK_SECRET,
    });

    // Test identities from docs/FRONTEND_BRIEF.md.
    service.registerUser("08011112222", "4821");
    service.setAlias("08011112222", "4821", "Mama", "08033334444");
    await service.deposit({
      phone: "08011112222",
      amountUnits: 200n * CUSDT,
      idempotencyKey: "local-demo-seed-deposit",
    });
    service.registerUser("08033334444", "9102");

    queue.start();

    const apiServer = await new Promise<http.Server>((resolve, reject) => {
      const server = app.listen(API_PORT, "127.0.0.1", () => resolve(server));
      server.on("error", reject);
    });

    const hardhatProvider = ethers.provider as unknown as {
      send: (method: string, params?: unknown[]) => Promise<unknown>;
    };

    const rpcServer = http.createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405);
        res.end();
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        void (async () => {
          let payload: unknown;
          try {
            payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
            return;
          }

          const handleOne = async (call: { id?: unknown; method?: unknown; params?: unknown }) => {
            if (!call || typeof call.method !== "string") {
              return { jsonrpc: "2.0", id: call?.id ?? null, error: { code: -32600, message: "Invalid request" } };
            }
            if (!READ_ONLY_RPC_METHODS.has(call.method)) {
              return {
                jsonrpc: "2.0",
                id: call.id ?? null,
                error: { code: -32601, message: "The local observer RPC bridge is read-only." },
              };
            }
            try {
              const result = await hardhatProvider.send(
                call.method,
                Array.isArray(call.params) ? call.params : []
              );
              return { jsonrpc: "2.0", id: call.id ?? null, result };
            } catch (err) {
              return {
                jsonrpc: "2.0",
                id: call.id ?? null,
                error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
              };
            }
          };

          const output = Array.isArray(payload)
            ? await Promise.all(payload.map((call) => handleOne(call as { id?: unknown; method?: unknown; params?: unknown })))
            : await handleOne(payload as { id?: unknown; method?: unknown; params?: unknown });

          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(output));
        })();
      });
    });

    await new Promise<void>((resolve, reject) => {
      rpcServer.once("error", reject);
      rpcServer.listen(RPC_PORT, "127.0.0.1", () => resolve());
    });

    const envPath = path.resolve(__dirname, "../web/.env.local");
    const envContent = [
      "VITE_CHAIN_MODE=local",
      `VITE_RPC_URL=http://127.0.0.1:${RPC_PORT}`,
      `VITE_VAULT_ADDRESS=${vaultAddress}`,
      "VITE_DEPLOYMENT_BLOCK=0",
      `VEXI_BACKEND_URL=http://127.0.0.1:${API_PORT}`,
      `VEXI_WEBHOOK_SECRET=${WEBHOOK_SECRET}`,
      "",
    ].join("\n");
    // Avoid rewriting an unchanged file so a running Vite dev server does not restart during tests.
    if (!fs.existsSync(envPath) || fs.readFileSync(envPath, "utf8") !== envContent) {
      fs.writeFileSync(envPath, envContent, "utf8");
    }

    console.log("\n=== VEXI local demo is running ===");
    console.log(`Backend API : http://127.0.0.1:${API_PORT}`);
    console.log(`Read-only RPC: http://127.0.0.1:${RPC_PORT}`);
    console.log(`VexiVault   : ${vaultAddress}`);
    console.log("Wrote web/.env.local");
    console.log("Start the web app: cd web && npm run dev");
    console.log("Landing: http://localhost:5180/  Demo: http://localhost:5180/demo");
    console.log("Press Ctrl+C to stop.\n");

    let resolveStop: () => void = () => {};
    const stopped = new Promise<void>((resolve) => {
      resolveStop = resolve;
    });
    let stopping = false;

    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await queue.stop();
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
      await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
      store.close();
      resolveStop();
    };

    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());

    await stopped;
    expect(vaultAddress).to.match(/^0x[0-9a-fA-F]{40}$/);
  });
});
