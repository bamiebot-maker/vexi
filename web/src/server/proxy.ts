export type ProxyMethod = "GET" | "POST";

export interface ProxyEndpoint {
  method: ProxyMethod;
  protected: boolean;
  contentType?: string;
  accept: string;
}

export const PROXY_ENDPOINTS: Record<string, ProxyEndpoint> = {
  "/api/health": { method: "GET", protected: false, accept: "application/json" },
  "/api/ready": { method: "GET", protected: false, accept: "application/json" },
  "/api/metrics": { method: "GET", protected: true, accept: "application/json" },
  "/api/ussd": {
    method: "POST",
    protected: true,
    contentType: "application/x-www-form-urlencoded",
    accept: "text/plain",
  },
  "/api/sms": {
    method: "POST",
    protected: true,
    contentType: "application/json",
    accept: "application/json",
  },
};

const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface ProxyConfig {
  backendUrl: string;
  webhookSecret?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function errorResponse(status: number, message: string, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

function buildTargetUrl(backendUrl: string, pathname: string, requestUrl: URL): URL | null {
  if (!backendUrl) return null;
  let base: URL;
  try {
    base = new URL(backendUrl);
  } catch {
    return null;
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") return null;

  const target = new URL(base.toString());
  target.pathname = pathname;
  target.search = "";
  target.hash = "";
  if (pathname === "/api/metrics" && requestUrl.searchParams.get("format") === "prom") {
    target.search = "?format=prom";
  }
  return target;
}

function isBodyTooLarge(body: string): boolean {
  return new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES;
}

/**
 * Server-side proxy for the VEXI web frontend. It accepts a small allowlist of
 * backend paths and methods, injects the webhook secret on the server, and never
 * exposes the secret or arbitrary upstream URLs to the browser.
 */
export async function handleProxyRequest(request: Request, config: ProxyConfig): Promise<Response> {
  const requestUrl = new URL(request.url);
  const endpoint = PROXY_ENDPOINTS[requestUrl.pathname];

  if (!endpoint) {
    return errorResponse(404, "Unknown API endpoint.");
  }

  if (request.method !== endpoint.method) {
    return errorResponse(405, "Method not allowed for this endpoint.", { allow: endpoint.method });
  }

  if (!config.backendUrl) {
    return errorResponse(500, "Backend proxy is not configured.");
  }

  if (endpoint.protected && !config.webhookSecret) {
    return errorResponse(500, "Backend proxy credentials are not configured.");
  }

  const target = buildTargetUrl(config.backendUrl, requestUrl.pathname, requestUrl);
  if (!target) {
    return errorResponse(500, "Backend proxy is not configured.");
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
    return errorResponse(413, "Request body is too large.");
  }

  let body: string | undefined;
  if (endpoint.method === "POST") {
    body = await request.text();
    if (isBodyTooLarge(body)) {
      return errorResponse(413, "Request body is too large.");
    }
  }

  const headers = new Headers();
  headers.set("accept", endpoint.accept);
  if (endpoint.contentType) headers.set("content-type", endpoint.contentType);
  if (endpoint.protected && config.webhookSecret) {
    headers.set("x-vexi-webhook-secret", config.webhookSecret);
  }

  const controller = new AbortController();
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchImpl = config.fetchImpl ?? fetch;

  try {
    const upstream = await fetchImpl(target.toString(), {
      method: endpoint.method,
      headers,
      body,
      redirect: "manual",
      signal: controller.signal,
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      return errorResponse(502, "Backend returned an unexpected redirect.");
    }

    const responseBody = await upstream.text();
    const responseHeaders = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    responseHeaders.set("cache-control", "no-store");
    responseHeaders.set("x-content-type-options", "nosniff");
    return new Response(responseBody, { status: upstream.status, headers: responseHeaders });
  } catch {
    if (controller.signal.aborted) {
      return errorResponse(504, "Backend request timed out.");
    }
    return errorResponse(502, "Backend is unavailable.");
  } finally {
    clearTimeout(timer);
  }
}
