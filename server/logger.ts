export type LogLevel = "info" | "warn" | "error";

const SENSITIVE_KEY_RE =
  /pin|phone|mobile|msisdn|pepper|secret|private|key|token|amount|balance|password/i;

const PHONE_VALUE_RE = /\+?[1-9]\d{9,14}/g;
const HEX_SECRET_RE = /0x[0-9a-fA-F]{64}/g;

function sanitizeValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY_RE.test(key)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    return value
      .replace(PHONE_VALUE_RE, "[REDACTED_PHONE]")
      .replace(HEX_SECRET_RE, (m) => (key.toLowerCase().includes("hash") ? m : "[REDACTED_HEX]"));
  }
  if (typeof value === "bigint") {
    return "[REDACTED_AMOUNT]";
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return sanitizeMeta(value as Record<string, unknown>);
  }
  return value;
}

export function sanitizeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    clean[k] = sanitizeValue(k, v);
  }
  return clean;
}

export interface Logger {
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

export function createLogger(
  sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`)
): Logger {
  function write(level: LogLevel, event: string, meta?: Record<string, unknown>) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      service: "vexi",
      event,
      ...(meta ? sanitizeMeta(meta) : {}),
    };
    sink(JSON.stringify(entry));
  }

  return {
    info: (event, meta) => write("info", event, meta),
    warn: (event, meta) => write("warn", event, meta),
    error: (event, meta) => write("error", event, meta),
  };
}
