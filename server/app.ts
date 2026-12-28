import crypto from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { VexiStore } from "./db";
import { normalizePhoneNumber } from "./identity";
import { createLogger, type Logger } from "./logger";
import { VexiMetrics } from "./metrics";
import { VexiVaultService } from "./vaultService";
import { UssdHandler } from "./ussd";
import { SmsAgent, type LlmFallbackParser } from "./sms";
import type { TxQueueWorker } from "./txQueue";

export interface VexiAppOptions {
  store: VexiStore;
  service: VexiVaultService;
  txQueue?: TxQueueWorker;
  logger?: Logger;
  metrics?: VexiMetrics;
  pepper?: string;
  webhookSecret?: string;
  allowUnauthenticatedWebhooks?: boolean;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  now?: () => number;
  llmParser?: LlmFallbackParser;
  isShuttingDown?: () => boolean;
}

function timingSafeMatch(provided: string, expected: string): boolean {
  // Hash both values to 32 bytes so comparison is constant-time regardless of secret length.
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

export function createVexiApp(opts: VexiAppOptions): Express {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json({ limit: "64kb" }));

  const now = opts.now ?? (() => Date.now());
  const logger = opts.logger ?? createLogger(() => {});
  const metrics = opts.metrics ?? new VexiMetrics();
  const isShuttingDown = opts.isShuttingDown ?? (() => false);
  const webhookSecret = (opts.webhookSecret ?? process.env.VEXI_WEBHOOK_SECRET ?? "").trim();

  if (
    process.env.NODE_ENV === "production" &&
    !webhookSecret &&
    !opts.allowUnauthenticatedWebhooks
  ) {
    throw new Error("VEXI_WEBHOOK_SECRET is required when NODE_ENV=production.");
  }

  const rateLimitMax = opts.rateLimitMax ?? 20;
  const rateLimitWindowMs = opts.rateLimitWindowMs ?? 60_000;

  // Attach correlation ID to every request/response for end-to-end log tracing.
  app.use((req, res, next) => {
    const incoming = String(req.headers["x-request-id"] || "").trim();
    const correlationId = incoming && incoming.length <= 64 ? incoming : crypto.randomUUID();
    res.locals.correlationId = correlationId;
    res.setHeader("x-request-id", correlationId);
    next();
  });

  const ussd = new UssdHandler(opts.store, opts.service, {
    pepper: opts.pepper,
    now,
    txQueue: opts.txQueue,
  });
  const sms = new SmsAgent(opts.store, opts.service, {
    pepper: opts.pepper,
    now,
    llmParser: opts.llmParser,
  });

  function verifyWebhookSource(req: Request, res: Response, next: NextFunction): void {
    if (!webhookSecret) return next();
    const headerVal = String(req.headers["x-vexi-webhook-secret"] || "").trim();
    const queryVal = typeof req.query.token === "string" ? req.query.token.trim() : "";
    const provided = headerVal || queryVal;

    if (!provided || !timingSafeMatch(provided, webhookSecret)) {
      logger.warn("webhook_unauthorized", {
        correlationId: res.locals.correlationId,
        path: req.path,
      });
      res.status(401).json({ error: "Unauthorized webhook source" });
      return;
    }
    next();
  }

  function checkPhoneRateLimit(rawPhone: string): boolean {
    let key = (rawPhone || "unknown").trim();
    try {
      key = normalizePhoneNumber(rawPhone);
    } catch {
      // Keep raw key for malformed numbers so floods are still throttled.
    }
    return opts.store.consumeRateLimit(`http:${key}`, rateLimitMax, rateLimitWindowMs, now());
  }

  app.get("/api/health", (_req, res) => {
    metrics.incRequest("health");
    res.json({
      ok: true,
      service: "vexi-backend",
      webhookAuthEnabled: Boolean(webhookSecret),
      timestamp: new Date(now()).toISOString(),
    });
  });

  app.get("/api/ready", (_req, res) => {
    metrics.incRequest("ready");
    if (isShuttingDown()) {
      res.status(503).json({ ok: false, reason: "shutting_down" });
      return;
    }
    const dbOk = opts.store.ping();
    if (!dbOk) {
      res.status(503).json({ ok: false, db: "down" });
      return;
    }
    res.status(200).json({
      ok: true,
      db: "ok",
      migrations: opts.store.getAppliedMigrations().length,
      queue: opts.txQueue ? opts.txQueue.getStats() : null,
      timestamp: new Date(now()).toISOString(),
    });
  });

  app.get("/api/metrics", verifyWebhookSource, (req, res) => {
    metrics.incRequest("metrics");
    const queue = opts.txQueue ? opts.txQueue.getStats() : null;
    if (req.query.format === "prom") {
      res.status(200).type("text/plain; version=0.0.4").send(metrics.toPrometheus(queue));
      return;
    }
    res.status(200).json(metrics.snapshot(queue));
  });

  // Africa's Talking USSD webhook (application/x-www-form-urlencoded -> text/plain CON/END)
  app.post("/api/ussd", verifyWebhookSource, async (req, res) => {
    metrics.incRequest("ussd");
    const correlationId = res.locals.correlationId as string;
    const phoneNumber = String(req.body?.phoneNumber || "");
    if (!checkPhoneRateLimit(phoneNumber)) {
      metrics.incRateLimitHit();
      logger.warn("ussd_rate_limited", { correlationId, path: "/api/ussd" });
      res.status(429).type("text/plain").send("END Too many requests. Please wait a minute.");
      return;
    }

    const reply = await ussd.handle({
      sessionId: String(req.body?.sessionId || ""),
      phoneNumber,
      text: String(req.body?.text ?? ""),
      serviceCode: req.body?.serviceCode ? String(req.body.serviceCode) : undefined,
      networkCode: req.body?.networkCode ? String(req.body.networkCode) : undefined,
    });
    if (/temporarily locked|Too many failed PIN attempts/i.test(reply)) {
      metrics.incPinLockout();
    }
    logger.info("ussd_handled", {
      correlationId,
      sessionId: String(req.body?.sessionId || "").slice(0, 64),
      ended: reply.startsWith("END"),
    });
    res.status(200).type("text/plain").send(reply);
  });

  // Africa's Talking incoming SMS webhook (form-urlencoded or JSON)
  app.post("/api/sms", verifyWebhookSource, async (req, res) => {
    metrics.incRequest("sms");
    const correlationId = res.locals.correlationId as string;
    const from = String(req.body?.from || "");
    if (!checkPhoneRateLimit(from)) {
      metrics.incRateLimitHit();
      logger.warn("sms_rate_limited", { correlationId, path: "/api/sms" });
      res.status(429).json({ reply: "Too many SMS requests. Please wait a minute.", duplicate: false });
      return;
    }

    const text = String(req.body?.text ?? req.body?.message ?? "");
    const id = req.body?.id ? String(req.body.id) : undefined;
    const to = req.body?.to ? String(req.body.to) : req.body?.recipient ? String(req.body.recipient) : undefined;

    const result = await sms.handle({ from, text, id, to });
    if (/temporarily locked|Too many failed PIN attempts/i.test(result.reply)) {
      metrics.incPinLockout();
    }
    logger.info("sms_handled", {
      correlationId,
      duplicate: result.duplicate,
    });
    res.status(200).json(result);
  });

  return app;
}
