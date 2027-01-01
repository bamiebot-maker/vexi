import * as dotenv from "dotenv";
import { loadConfig } from "./config";
import { createLogger } from "./logger";
import { VexiMetrics } from "./metrics";
import { VexiStore } from "./db";
import { ZamaBscRelayer } from "./zamaRelayer";
import { AfricasTalkingSmsNotifier } from "./smsNotifier";
import { TxQueueWorker } from "./txQueue";
import { VexiVaultService } from "./vaultService";
import { createVexiApp } from "./app";
import { startKeepalive } from "./keepalive";

dotenv.config();

const logger = createLogger();
const metrics = new VexiMetrics();
const config = loadConfig(process.env);

const store = new VexiStore(config.VEXI_DB_PATH, {
  encryptionKey: config.VEXI_PHONE_PEPPER,
});
const relayer = new ZamaBscRelayer({
  rpcUrl: config.BSC_TESTNET_RPC_URL,
  privateKey: config.BSC_TESTNET_PRIVATE_KEY,
  vaultAddress: config.VEXI_VAULT_ADDRESS,
});
const notifier = new AfricasTalkingSmsNotifier({
  username: config.AT_USERNAME,
  apiKey: config.AT_API_KEY,
  senderId: config.AT_SENDER_ID,
  logger,
});
const txQueue = new TxQueueWorker({
  store,
  relayer,
  notifier,
  logger,
  metrics,
  pollMs: config.TX_QUEUE_POLL_MS,
  stuckTimeoutMs: config.TX_STUCK_TIMEOUT_MS,
});
const service = new VexiVaultService(store, relayer, { pepper: config.VEXI_PHONE_PEPPER });

let shuttingDown = false;
const app = createVexiApp({
  store,
  service,
  txQueue,
  logger,
  metrics,
  pepper: config.VEXI_PHONE_PEPPER,
  webhookSecret: config.VEXI_WEBHOOK_SECRET,
  isShuttingDown: () => shuttingDown,
});

txQueue.start();

const server = app.listen(config.PORT, config.HOST, () => {
  logger.info("server_started", {
    host: config.HOST,
    port: config.PORT,
    env: config.NODE_ENV,
    migrations: store.getAppliedMigrations().length,
  });
});

const keepalive = startKeepalive({
  baseUrl: config.VEXI_KEEPALIVE_URL || config.RENDER_EXTERNAL_URL,
  intervalMs: config.VEXI_KEEPALIVE_INTERVAL_MS,
  logger,
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("shutdown_started", { signal });

  keepalive?.stop();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await txQueue.stop();
  store.close();
  logger.info("shutdown_complete", { signal });
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
