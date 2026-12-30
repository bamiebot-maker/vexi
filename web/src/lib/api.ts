export type ApiErrorKind = "unauthorized" | "rate_limited" | "unavailable" | "network" | "timeout" | "http";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;

  constructor(kind: ApiErrorKind, message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  webhookAuthEnabled: boolean;
  timestamp: string;
}

export interface QueueStats {
  pending: number;
  submitted: number;
  confirmed: number;
  failed: number;
  running?: boolean;
}

export interface ReadyResponse {
  ok: boolean;
  db?: string;
  migrations?: number;
  queue?: QueueStats | null;
  timestamp?: string;
  reason?: string;
}

export interface MetricsResponse {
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
  queue: QueueStats | null;
}

export interface UssdRequest {
  sessionId: string;
  phoneNumber: string;
  text: string;
  serviceCode?: string;
}

export interface UssdResponse {
  reply: string;
  ended: boolean;
}

export interface SmsRequest {
  id: string;
  from: string;
  text: string;
}

export interface SmsResponse {
  reply: string;
  duplicate: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function stripUssdPrefix(text: string): string {
  return text.replace(/^(CON|END)\s?/, "").trim();
}

async function request(path: string, init: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(path, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new ApiError("timeout", "The Vexi backend did not respond in time.");
    }
    throw new ApiError("network", "Cannot reach the Vexi backend. Check that the local server is running.");
  } finally {
    clearTimeout(timer);
  }
}

function authError(status: number): ApiError {
  if (status === 401) {
    return new ApiError(
      "unauthorized",
      "The proxy could not authenticate to the Vexi backend (401). Check server-side webhook secret config.",
      401
    );
  }
  if (status === 503) {
    return new ApiError("unavailable", "The Vexi backend is not ready (503).", 503);
  }
  return new ApiError("http", `The Vexi backend returned an error (${status}).`, status);
}

export function describeApiError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Unexpected error while contacting the Vexi backend.";
}

export const api = {
  async health(): Promise<HealthResponse> {
    const res = await request("/api/health", { headers: { Accept: "application/json" } }, 6000);
    if (!res.ok) throw authError(res.status);
    return (await res.json()) as HealthResponse;
  },

  async ready(): Promise<ReadyResponse> {
    const res = await request("/api/ready", { headers: { Accept: "application/json" } }, 6000);
    if (res.status === 503) {
      try {
        return (await res.json()) as ReadyResponse;
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    }
    if (!res.ok) throw authError(res.status);
    return (await res.json()) as ReadyResponse;
  },

  async metrics(): Promise<MetricsResponse> {
    const res = await request("/api/metrics", { headers: { Accept: "application/json" } }, 6000);
    if (!res.ok) throw authError(res.status);
    return (await res.json()) as MetricsResponse;
  },

  async ussd(input: UssdRequest): Promise<UssdResponse> {
    const body = new URLSearchParams({
      sessionId: input.sessionId,
      phoneNumber: input.phoneNumber,
      text: input.text,
    });
    if (input.serviceCode) body.set("serviceCode", input.serviceCode);

    const res = await request("/api/ussd", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/plain" },
      body: body.toString(),
    });
    const text = await res.text().catch(() => "");

    if (res.status === 401) throw authError(401);
    if (res.status === 429) {
      throw new ApiError(
        "rate_limited",
        stripUssdPrefix(text) || "Too many requests. Please wait a minute.",
        429
      );
    }
    if (res.status === 503) throw authError(503);
    if (!res.ok) throw authError(res.status);
    if (!text.trim()) {
      throw new ApiError("http", "The Vexi backend returned an empty USSD response.", res.status);
    }
    return { reply: text, ended: text.startsWith("END ") };
  },

  async sms(input: SmsRequest): Promise<SmsResponse> {
    const res = await request("/api/sms", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input),
    });
    const raw = await res.text().catch(() => "");
    let data: { reply?: unknown; duplicate?: unknown } | null = null;
    try {
      data = JSON.parse(raw) as { reply?: unknown; duplicate?: unknown };
    } catch {
      data = null;
    }

    if (res.status === 401) throw authError(401);
    if (res.status === 429) {
      const message = typeof data?.reply === "string" ? data.reply : "Too many requests. Please wait a minute.";
      throw new ApiError("rate_limited", message, 429);
    }
    if (res.status === 503) throw authError(503);
    if (!res.ok) throw authError(res.status);
    if (!data || typeof data.reply !== "string") {
      throw new ApiError("http", "The Vexi backend returned an invalid SMS response.", res.status);
    }
    return { reply: data.reply, duplicate: Boolean(data.duplicate) };
  },
};
