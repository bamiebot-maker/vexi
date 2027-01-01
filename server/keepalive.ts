import type { Logger } from "./logger";

export interface KeepaliveHandle {
  stop: () => void;
}

export interface KeepaliveOptions {
  baseUrl: string;
  intervalMs: number;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

// Render free web services sleep after 15 minutes without an inbound HTTP request.
// Hitting the public /api/health URL routes through Render's edge proxy and resets the timer.
export function startKeepalive(options: KeepaliveOptions): KeepaliveHandle | null {
  const trimmed = options.baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return null;

  const targetUrl = `${trimmed}/api/health`;
  const fetchFn = options.fetchImpl ?? fetch;

  const ping = async () => {
    try {
      const res = await fetchFn(targetUrl, {
        method: "GET",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        options.logger.warn("keepalive_ping_non_ok", { status: res.status });
      }
    } catch (err) {
      options.logger.warn("keepalive_ping_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const timer = setInterval(() => {
    void ping();
  }, options.intervalMs);
  timer.unref();

  options.logger.info("keepalive_started", { intervalMs: options.intervalMs });

  return {
    stop: () => clearInterval(timer),
  };
}
