import { expect } from "chai";
import { createLogger } from "../server/logger";
import { startKeepalive } from "../server/keepalive";

describe("Keepalive pinger", function () {
  it("returns null when no base URL is configured", function () {
    const logger = createLogger(() => {});
    const handle = startKeepalive({
      baseUrl: "",
      intervalMs: 10_000,
      logger,
    });
    expect(handle).to.equal(null);
  });

  it("pings /api/health on the configured interval and stops cleanly", async function () {
    const hits: string[] = [];
    const logs: string[] = [];
    const logger = createLogger((line) => logs.push(line));

    const fakeFetch = (async (input: string | URL | Request) => {
      hits.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const handle = startKeepalive({
      baseUrl: "https://vexi-api.onrender.com/",
      intervalMs: 25,
      logger,
      fetchImpl: fakeFetch,
    });

    expect(handle).to.not.equal(null);
    await new Promise((r) => setTimeout(r, 70));
    handle!.stop();

    const countAtStop = hits.length;
    expect(countAtStop).to.be.greaterThanOrEqual(2);
    expect(hits[0]).to.equal("https://vexi-api.onrender.com/api/health");

    await new Promise((r) => setTimeout(r, 60));
    expect(hits.length).to.equal(countAtStop);
  });

  it("logs a warning instead of throwing when the ping fails", async function () {
    const logs: string[] = [];
    const logger = createLogger((line) => logs.push(line));

    const failingFetch = (async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof fetch;

    const handle = startKeepalive({
      baseUrl: "https://vexi-api.onrender.com",
      intervalMs: 20,
      logger,
      fetchImpl: failingFetch,
    });

    await new Promise((r) => setTimeout(r, 55));
    handle!.stop();

    expect(logs.some((l) => l.includes("keepalive_ping_failed"))).to.equal(true);
  });
});
