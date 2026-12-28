export interface MetricsSnapshot {
  requests: Record<string, number>;
  rateLimitHits: number;
  pinLockouts: number;
  tx: {
    submitted: number;
    confirmed: number;
    failed: number;
    retried: number;
    replaced: number;
    confirmLatencyMs: { count: number; p50: number; p95: number; avg: number };
  };
  queue: { pending: number; submitted: number; confirmed: number; failed: number } | null;
}

const MAX_LATENCY_SAMPLES = 500;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

export class VexiMetrics {
  private readonly requests: Record<string, number> = {};
  private rateLimitHits = 0;
  private pinLockouts = 0;
  private txSubmitted = 0;
  private txConfirmed = 0;
  private txFailed = 0;
  private txRetried = 0;
  private txReplaced = 0;
  private readonly confirmLatencies: number[] = [];

  incRequest(route: string): void {
    this.requests[route] = (this.requests[route] ?? 0) + 1;
  }

  incRateLimitHit(): void {
    this.rateLimitHits += 1;
  }

  incPinLockout(): void {
    this.pinLockouts += 1;
  }

  incTxSubmitted(): void {
    this.txSubmitted += 1;
  }

  incTxConfirmed(latencyMs?: number): void {
    this.txConfirmed += 1;
    if (latencyMs !== undefined && latencyMs >= 0) {
      this.confirmLatencies.push(latencyMs);
      if (this.confirmLatencies.length > MAX_LATENCY_SAMPLES) {
        this.confirmLatencies.shift();
      }
    }
  }

  incTxFailed(): void {
    this.txFailed += 1;
  }

  incTxRetried(): void {
    this.txRetried += 1;
  }

  incTxReplaced(): void {
    this.txReplaced += 1;
  }

  snapshot(
    queue: { pending: number; submitted: number; confirmed: number; failed: number } | null = null
  ): MetricsSnapshot {
    const sorted = [...this.confirmLatencies].sort((a, b) => a - b);
    const avg =
      sorted.length > 0
        ? Math.round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length)
        : 0;

    return {
      requests: { ...this.requests },
      rateLimitHits: this.rateLimitHits,
      pinLockouts: this.pinLockouts,
      tx: {
        submitted: this.txSubmitted,
        confirmed: this.txConfirmed,
        failed: this.txFailed,
        retried: this.txRetried,
        replaced: this.txReplaced,
        confirmLatencyMs: {
          count: sorted.length,
          p50: percentile(sorted, 50),
          p95: percentile(sorted, 95),
          avg,
        },
      },
      queue,
    };
  }

  toPrometheus(
    queue: { pending: number; submitted: number; confirmed: number; failed: number } | null = null
  ): string {
    const snap = this.snapshot(queue);
    const lines: string[] = [
      `# TYPE vexi_requests_total counter`,
      ...Object.entries(snap.requests).map(
        ([route, count]) => `vexi_requests_total{route="${route}"} ${count}`
      ),
      `# TYPE vexi_rate_limit_hits_total counter`,
      `vexi_rate_limit_hits_total ${snap.rateLimitHits}`,
      `# TYPE vexi_pin_lockouts_total counter`,
      `vexi_pin_lockouts_total ${snap.pinLockouts}`,
      `# TYPE vexi_tx_submitted_total counter`,
      `vexi_tx_submitted_total ${snap.tx.submitted}`,
      `# TYPE vexi_tx_confirmed_total counter`,
      `vexi_tx_confirmed_total ${snap.tx.confirmed}`,
      `# TYPE vexi_tx_failed_total counter`,
      `vexi_tx_failed_total ${snap.tx.failed}`,
      `# TYPE vexi_tx_retried_total counter`,
      `vexi_tx_retried_total ${snap.tx.retried}`,
      `# TYPE vexi_tx_replaced_total counter`,
      `vexi_tx_replaced_total ${snap.tx.replaced}`,
      `# TYPE vexi_tx_confirm_latency_p95_ms gauge`,
      `vexi_tx_confirm_latency_p95_ms ${snap.tx.confirmLatencyMs.p95}`,
    ];
    if (snap.queue) {
      lines.push(
        `# TYPE vexi_tx_queue_depth gauge`,
        `vexi_tx_queue_depth{status="pending"} ${snap.queue.pending}`,
        `vexi_tx_queue_depth{status="submitted"} ${snap.queue.submitted}`,
        `vexi_tx_queue_depth{status="failed"} ${snap.queue.failed}`
      );
    }
    return `${lines.join("\n")}\n`;
  }
}
