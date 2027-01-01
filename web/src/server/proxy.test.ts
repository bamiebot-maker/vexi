import { describe, expect, it } from "vitest";
import { handleProxyRequest, PROXY_ENDPOINTS } from "./proxy";

const BASE = "https://vexi.test";
const BACKEND = "https://backend.vexi.test";
const SECRET = "test-webhook-secret-value";

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, status = 200, contentType = "application/json"): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": contentType },
  });
}

function setup(response: Response | (() => Response | Promise<Response>)) {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return typeof response === "function" ? await response() : response;
  }) as typeof fetch;
  return { calls, fetchImpl };
}

describe("production API proxy", () => {
  it("forwards an allowed GET health request without the webhook secret", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ ok: true, service: "vexi-backend" }));
    const res = await handleProxyRequest(new Request(`${BASE}/api/health`), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "vexi-backend" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BACKEND}/api/health`);
    expect(calls[0].init.method).toBe("GET");
    const headers = calls[0].init.headers as Headers;
    expect(headers.get("x-vexi-webhook-secret")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("injects the server-side secret on protected endpoints and ignores client headers", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ requests: {}, rateLimitHits: 0 }));
    const req = new Request(`${BASE}/api/metrics`, {
      headers: {
        "x-vexi-webhook-secret": "client-supplied-secret",
        cookie: "session=should-not-forward",
      },
    });
    const res = await handleProxyRequest(req, {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl,
    });

    expect(res.status).toBe(200);
    const headers = calls[0].init.headers as Headers;
    expect(headers.get("x-vexi-webhook-secret")).toBe(SECRET);
    expect(headers.get("cookie")).toBeNull();
  });

  it("rejects unknown endpoints and does not call upstream", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ ok: true }));
    const paths = ["/api/admin", "/api/../secret", "/api/health/extra", "/api/proxy?url=https://evil.test"];

    for (const path of paths) {
      const res = await handleProxyRequest(new Request(`${BASE}${path}`), {
        backendUrl: BACKEND,
        webhookSecret: SECRET,
        fetchImpl,
      });
      expect(res.status).toBe(404);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects unsupported methods with 405 and an Allow header", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ ok: true }));
    const cases: Array<[string, string, string]> = [
      ["/api/health", "POST", "GET"],
      ["/api/ready", "DELETE", "GET"],
      ["/api/metrics", "POST", "GET"],
      ["/api/ussd", "GET", "POST"],
      ["/api/sms", "PUT", "POST"],
    ];

    for (const [path, method, allow] of cases) {
      const res = await handleProxyRequest(new Request(`${BASE}${path}`, { method }), {
        backendUrl: BACKEND,
        webhookSecret: SECRET,
        fetchImpl,
      });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe(allow);
    }
    expect(calls).toHaveLength(0);
  });

  it("preserves USSD form encoding and SMS JSON encoding", async () => {
    const { calls, fetchImpl } = setup(() => jsonResponse("CON menu", 200, "text/plain"));

    const ussdBody = new URLSearchParams({
      sessionId: "s-1",
      phoneNumber: "+2348011112222",
      text: "1*Mama",
    }).toString();
    const ussdRes = await handleProxyRequest(
      new Request(`${BASE}/api/ussd`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: ussdBody,
      }),
      { backendUrl: BACKEND, webhookSecret: SECRET, fetchImpl }
    );
    expect(ussdRes.status).toBe(200);
    expect(ussdRes.headers.get("content-type")).toBe("text/plain");
    expect(await ussdRes.text()).toBe("CON menu");
    expect(calls[0].init.body).toBe(ussdBody);
    expect((calls[0].init.headers as Headers).get("content-type")).toBe("application/x-www-form-urlencoded");
    expect((calls[0].init.headers as Headers).get("accept")).toBe("text/plain");

    const smsBody = JSON.stringify({ id: "sms-1", from: "+2348011112222", text: "BALANCE" });
    const smsRes = await handleProxyRequest(
      new Request(`${BASE}/api/sms`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: smsBody,
      }),
      { backendUrl: BACKEND, webhookSecret: SECRET, fetchImpl }
    );
    expect(smsRes.status).toBe(200);
    expect(calls[1].init.body).toBe(smsBody);
    expect((calls[1].init.headers as Headers).get("content-type")).toBe("application/json");
  });

  it("passes through backend error responses without leaking the secret", async () => {
    const upstream = jsonResponse({ reply: "Too many requests. Please wait a minute." }, 429);
    const { fetchImpl } = setup(upstream);
    const res = await handleProxyRequest(new Request(`${BASE}/api/sms`, { method: "POST", body: "{}" }), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl,
    });
    expect(res.status).toBe(429);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
  });

  it("returns generic 502 for network failures and redirects", async () => {
    const failing = setup(() => Promise.reject(new Error(`connect failed ${BACKEND}`)));
    const failRes = await handleProxyRequest(new Request(`${BASE}/api/ready`), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl: failing.fetchImpl,
    });
    expect(failRes.status).toBe(502);
    const failBody = await failRes.text();
    expect(failBody).toBe(JSON.stringify({ error: "Backend is unavailable." }));
    expect(failBody).not.toContain(SECRET);

    const redirecting = setup(new Response(null, { status: 302, headers: { location: "https://evil.test" } }));
    const redirectRes = await handleProxyRequest(new Request(`${BASE}/api/ready`), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl: redirecting.fetchImpl,
    });
    expect(redirectRes.status).toBe(502);
  });

  it("returns 504 when the backend times out", async () => {
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      })) as typeof fetch;

    const res = await handleProxyRequest(new Request(`${BASE}/api/health`), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      timeoutMs: 10,
      fetchImpl,
    });
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: "Backend request timed out." });
  });

  it("blocks oversized request bodies", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ ok: true }));
    const big = "x".repeat(20 * 1024);
    const res = await handleProxyRequest(
      new Request(`${BASE}/api/sms`, { method: "POST", body: JSON.stringify({ text: big }) }),
      { backendUrl: BACKEND, webhookSecret: SECRET, fetchImpl }
    );
    expect(res.status).toBe(413);
    expect(calls).toHaveLength(0);

    const headerRes = await handleProxyRequest(
      new Request(`${BASE}/api/ussd`, {
        method: "POST",
        headers: { "content-length": String(20 * 1024) },
        body: "x",
      }),
      { backendUrl: BACKEND, webhookSecret: SECRET, fetchImpl }
    );
    expect(headerRes.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("requires backend and secret configuration for protected endpoints", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ ok: true }));

    const noBackend = await handleProxyRequest(new Request(`${BASE}/api/health`), {
      backendUrl: "",
      webhookSecret: SECRET,
      fetchImpl,
    });
    expect(noBackend.status).toBe(500);

    const noSecret = await handleProxyRequest(new Request(`${BASE}/api/ussd`, { method: "POST", body: "text=" }), {
      backendUrl: BACKEND,
      webhookSecret: "",
      fetchImpl,
    });
    expect(noSecret.status).toBe(500);
    expect(await noSecret.text()).not.toContain(SECRET);

    const publicNoSecret = await handleProxyRequest(new Request(`${BASE}/api/health`), {
      backendUrl: BACKEND,
      webhookSecret: "",
      fetchImpl,
    });
    expect(publicNoSecret.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("allows only the supported query parameter for metrics", async () => {
    const { calls, fetchImpl } = setup(jsonResponse({ ok: true }));
    await handleProxyRequest(new Request(`${BASE}/api/metrics?format=prom&url=https://evil.test`), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl,
    });
    expect(calls[0].url).toBe(`${BACKEND}/api/metrics?format=prom`);

    await handleProxyRequest(new Request(`${BASE}/api/health?target=https://evil.test`), {
      backendUrl: BACKEND,
      webhookSecret: SECRET,
      fetchImpl,
    });
    expect(calls[1].url).toBe(`${BACKEND}/api/health`);
  });

  it("keeps the endpoint allowlist limited to the required routes", () => {
    expect(Object.keys(PROXY_ENDPOINTS).sort()).toEqual([
      "/api/health",
      "/api/metrics",
      "/api/ready",
      "/api/sms",
      "/api/ussd",
    ]);
  });
});
