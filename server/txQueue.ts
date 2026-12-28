import { VexiStore, type TxKind, type TxQueueRecord } from "./db";
import type { Logger } from "./logger";
import type { VexiMetrics } from "./metrics";
import type { SmsNotifier } from "./smsNotifier";
import type { ChainTxResult, TxSubmitOptions, VaultRelayer } from "./zamaRelayer";

export interface TxQueueOptions {
  store: VexiStore;
  relayer: VaultRelayer;
  notifier?: SmsNotifier;
  logger?: Logger;
  metrics?: VexiMetrics;
  pollMs?: number;
  stuckTimeoutMs?: number;
  baseRetryMs?: number;
  maxAttempts?: number;
  now?: () => number;
}

export interface EnqueueTxInput {
  idempotencyKey: string;
  kind: TxKind;
  fromHash: string;
  toHash?: string | null;
  amountUnits?: bigint | null;
  notifyPhone?: string | null;
  notifyLabel?: string | null;
}

function formatUsdtShort(unitsStr: string | null): string {
  if (!unitsStr) return "0.00";
  const units = BigInt(unitsStr);
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").slice(0, 2);
  return `${whole.toString()}.${frac}`;
}

/**
 * Persistent relayer transaction queue with monotonic nonce management,
 * +20% gas margin, exponential backoff retry, +25% stuck-tx replacement,
 * crash/restart recovery, and SMS settlement notifications.
 */
export class TxQueueWorker {
  private readonly store: VexiStore;
  private readonly relayer: VaultRelayer;
  private readonly notifier?: SmsNotifier;
  private readonly logger?: Logger;
  private readonly metrics?: VexiMetrics;
  private readonly pollMs: number;
  private readonly stuckTimeoutMs: number;
  private readonly baseRetryMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => number;

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private activeTick: Promise<void> | null = null;
  private nextNonce: number | null = null;

  constructor(opts: TxQueueOptions) {
    this.store = opts.store;
    this.relayer = opts.relayer;
    this.notifier = opts.notifier;
    this.logger = opts.logger;
    this.metrics = opts.metrics;
    this.pollMs = opts.pollMs ?? 500;
    this.stuckTimeoutMs = opts.stuckTimeoutMs ?? 30_000;
    this.baseRetryMs = opts.baseRetryMs ?? 1_000;
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.now = opts.now ?? (() => Date.now());
  }

  enqueue(input: EnqueueTxInput): { job: TxQueueRecord; created: boolean } {
    const result = this.store.enqueueTx({
      ...input,
      maxAttempts: this.maxAttempts,
      nowMs: this.now(),
    });
    if (this.running && !this.activeTick) {
      void this.tick();
    }
    return result;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger?.info("tx_queue_started", { pollMs: this.pollMs, stuckTimeoutMs: this.stuckTimeoutMs });
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollMs);
    // Avoid blocking process exit in tests if stop() isn't called.
    this.timer.unref?.();
    void this.tick();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeTick) {
      await this.activeTick;
    }
    this.logger?.info("tx_queue_stopped");
  }

  getStats(): { pending: number; submitted: number; confirmed: number; failed: number; running: boolean } {
    return {
      pending: this.store.listTxQueueByStatus("pending", 1000).length,
      submitted: this.store.listTxQueueByStatus("submitted", 1000).length,
      confirmed: this.store.listTxQueueByStatus("confirmed", 1000).length,
      failed: this.store.listTxQueueByStatus("failed", 1000).length,
      running: this.running,
    };
  }

  /**
   * Processes all currently due jobs sequentially (serializing operator nonce allocation).
   */
  async tick(): Promise<void> {
    if (this.activeTick) {
      return this.activeTick;
    }
    this.activeTick = this.runBatch().finally(() => {
      this.activeTick = null;
    });
    return this.activeTick;
  }

  /**
   * Drains all pending/submitted jobs until none remain (used in tests and graceful shutdown).
   */
  async drain(timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await this.tick();
      const pending = this.store.listTxQueueByStatus("pending", 1).length;
      const submitted = this.store.listTxQueueByStatus("submitted", 1).length;
      if (pending === 0 && submitted === 0) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("TxQueueWorker.drain() timed out with remaining jobs.");
  }

  private async runBatch(): Promise<void> {
    while (true) {
      const nowMs = this.now();
      const job = this.store.claimNextDueTx(nowMs, Math.max(15_000, this.pollMs * 2));
      if (!job) break;
      await this.processJob(job);
    }
  }

  private async processJob(job: TxQueueRecord): Promise<void> {
    const nowMs = this.now();

    // 1. Recover or monitor an already-submitted transaction (crash-safe & stuck-tx replacement).
    if (job.status === "submitted" && job.txHash) {
      await this.handleSubmittedJob(job, nowMs);
      return;
    }

    // 2. Submit a pending transaction with monotonic nonce and +20% gas margin.
    try {
      const nonce = await this.allocateNonce();
      const gasPriceWei = this.relayer.estimateGasPriceWei
        ? await this.relayer.estimateGasPriceWei()
        : 1_200_000_000n;

      const res = await this.submitToRelayer(job, { nonce, gasPriceWei });
      this.nextNonce = nonce + 1;

      this.store.markTxSubmitted(job.id, nonce, gasPriceWei.toString(), res.txHash, nowMs, this.pollMs);
      this.metrics?.incTxSubmitted();
      this.logger?.info("tx_submitted", { jobId: job.id, kind: job.kind, nonce, txHash: res.txHash });

      if (!res.pending) {
        const confirmedAt = this.now();
        this.store.markTxConfirmed(job.id, res.txHash, confirmedAt);
        const createdMs = Date.parse(job.createdAt);
        this.metrics?.incTxConfirmed(Number.isFinite(createdMs) ? Math.max(0, confirmedAt - createdMs) : 0);
        this.logger?.info("tx_confirmed", { jobId: job.id, kind: job.kind, txHash: res.txHash });
        await this.notifySuccess(job, res.txHash);
      }
    } catch (err) {
      // Re-sync nonce from chain on next attempt after any submission error.
      this.nextNonce = null;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (job.attempts >= job.maxAttempts) {
        this.store.markTxFailed(job.id, errMsg, this.now());
        this.metrics?.incTxFailed();
        this.logger?.error("tx_failed", { jobId: job.id, kind: job.kind, attempts: job.attempts });
        await this.notifyFailure(job);
      } else {
        const delayMs = this.baseRetryMs * Math.pow(2, Math.max(0, job.attempts - 1));
        this.store.markTxRetry(job.id, this.now() + delayMs, errMsg, this.now(), true);
        this.metrics?.incTxRetried();
        this.logger?.warn("tx_retry_scheduled", {
          jobId: job.id,
          kind: job.kind,
          attempt: job.attempts,
          delayMs,
        });
      }
    }
  }

  private async handleSubmittedJob(job: TxQueueRecord, nowMs: number): Promise<void> {
    const status = this.relayer.getReceiptStatus
      ? await this.relayer.getReceiptStatus(job.txHash!)
      : "confirmed";

    if (status === "confirmed") {
      this.store.markTxConfirmed(job.id, job.txHash!, nowMs);
      const createdMs = Date.parse(job.createdAt);
      this.metrics?.incTxConfirmed(Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0);
      this.logger?.info("tx_recovered_confirmed", { jobId: job.id, txHash: job.txHash });
      await this.notifySuccess(job, job.txHash!);
      return;
    }

    if (status === "reverted") {
      this.store.markTxFailed(job.id, "Transaction reverted on-chain", nowMs);
      this.metrics?.incTxFailed();
      this.logger?.error("tx_reverted", { jobId: job.id, txHash: job.txHash });
      await this.notifyFailure(job);
      return;
    }

    // Still pending on-chain: if past stuckTimeoutMs, replace with same nonce and +25% gas bump.
    const elapsed = job.submittedAtMs !== null ? nowMs - job.submittedAtMs : 0;
    if (elapsed >= this.stuckTimeoutMs && job.nonce !== null) {
      try {
        const prevGas = job.gasPriceWei ? BigInt(job.gasPriceWei) : 1_200_000_000n;
        const bumpedGas = (prevGas * 125n) / 100n + 1n;
        const res = await this.submitToRelayer(job, {
          nonce: job.nonce,
          gasPriceWei: bumpedGas,
        });
        this.store.markTxSubmitted(
          job.id,
          job.nonce,
          bumpedGas.toString(),
          res.txHash,
          nowMs,
          this.pollMs
        );
        this.metrics?.incTxReplaced();
        this.logger?.warn("tx_stuck_replaced", {
          jobId: job.id,
          nonce: job.nonce,
          txHash: res.txHash,
        });
        if (!res.pending) {
          const confirmedAt = this.now();
          this.store.markTxConfirmed(job.id, res.txHash, confirmedAt);
          const createdMs = Date.parse(job.createdAt);
          this.metrics?.incTxConfirmed(Number.isFinite(createdMs) ? Math.max(0, confirmedAt - createdMs) : 0);
          await this.notifySuccess(job, res.txHash);
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.store.markTxRetry(job.id, nowMs + this.baseRetryMs, errMsg, nowMs, false);
      }
      return;
    }

    // Not stuck yet: re-check on next poll.
    this.store.markTxRetry(job.id, nowMs + this.pollMs, "", nowMs, false);
  }

  private async allocateNonce(): Promise<number> {
    if (this.nextNonce !== null) {
      return this.nextNonce;
    }
    const chainNonce = this.relayer.getPendingNonce ? await this.relayer.getPendingNonce() : 0;
    const dbMax = this.store.getMaxAssignedNonce();
    const candidate = dbMax !== null ? Math.max(chainNonce, dbMax + 1) : chainNonce;
    this.nextNonce = candidate;
    return candidate;
  }

  private async submitToRelayer(job: TxQueueRecord, opts: TxSubmitOptions): Promise<ChainTxResult> {
    if (job.kind === "transfer") {
      if (!job.toHash || !job.amountUnits) {
        throw new Error("Queued transfer missing toHash or amountUnits.");
      }
      return this.relayer.transferConfidential(
        job.fromHash,
        job.toHash,
        BigInt(job.amountUnits),
        opts
      );
    }
    if (job.kind === "deposit") {
      if (!job.amountUnits) throw new Error("Queued deposit missing amountUnits.");
      return this.relayer.depositConfidential(job.fromHash, BigInt(job.amountUnits), opts);
    }
    if (job.kind === "set_cap") {
      if (!job.amountUnits) throw new Error("Queued set_cap missing amountUnits.");
      return this.relayer.setDailyCap(job.fromHash, BigInt(job.amountUnits), opts);
    }
    if (job.kind === "clear_cap") {
      return this.relayer.clearDailyCap(job.fromHash, opts);
    }
    if (job.kind === "lock") {
      return this.relayer.setFrozen(job.fromHash, true, opts);
    }
    return this.relayer.setFrozen(job.fromHash, false, opts);
  }

  private async notifySuccess(job: TxQueueRecord, txHash: string): Promise<void> {
    if (!this.notifier || !job.notifyPhone) return;
    const ref = txHash.slice(0, 10);
    let msg: string;
    if (job.kind === "transfer") {
      const amt = formatUsdtShort(job.amountUnits);
      const label = job.notifyLabel || "recipient";
      msg = `Vexi: Sent ${amt} cUSDT to ${label}. Ref: ${ref}`;
    } else if (job.kind === "set_cap") {
      msg = `Vexi: Daily cap updated to ${formatUsdtShort(job.amountUnits)} cUSDT. Ref: ${ref}`;
    } else if (job.kind === "lock") {
      msg = `Vexi: Vault locked. Outbound transfers are blocked. Ref: ${ref}`;
    } else if (job.kind === "unlock") {
      msg = `Vexi: Vault unlocked. Transfers are active again. Ref: ${ref}`;
    } else {
      msg = `Vexi: Transaction confirmed. Ref: ${ref}`;
    }
    try {
      await this.notifier.sendSms(job.notifyPhone, msg);
    } catch (err) {
      this.logger?.warn("sms_notify_failed", {
        jobId: job.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async notifyFailure(job: TxQueueRecord): Promise<void> {
    if (!this.notifier || !job.notifyPhone) return;
    const msg = `Vexi: Your ${job.kind.replace("_", " ")} request could not be completed. Please try again.`;
    try {
      await this.notifier.sendSms(job.notifyPhone, msg);
    } catch {
      // Best-effort notification.
    }
  }
}
