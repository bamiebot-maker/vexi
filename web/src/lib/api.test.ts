import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./api";
import { computePrivacyBadges } from "./chain";

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockFetchResponse(status: number, body: string, headers: Record<string, string> = {}) {
  const fn = vi.fn().mockResolvedValue(new Response(body, { status, headers }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("Vexi typed API client", () => {
  it("parses /api/health and /api/ready (including 503 shutting_down)", async () => {
    mockFetchResponse(
      200,
      JSON.stringify({ ok: true, service: "vexi-backend", webhookAuthEnabled: true, timestamp: "2026-12-30T00:00:00Z" })
    );
    const h = await api.health();
    expect(h.ok).toBe(true);
    expect(h.webhookAuthEnabled).toBe(true);

    mockFetchResponse(503, JSON.stringify({ ok: false, reason: "shutting_down" }));
    const r = await api.ready();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("shutting_down");
  });

  it("sends form-urlencoded POST /api/ussd and parses CON / END replies", async () => {
    const fetchMock = mockFetchResponse(200, "CON Vexi Confidential cUSDT\n1. Send cUSDT");
    const res = await api.ussd({
      sessionId: "S-1",
      phoneNumber: "+2348011112222",
      text: "",
      serviceCode: "*384*8394#",
    });
    expect(res.ended).toBe(false);
    expect(res.reply).toContain("Send cUSDT");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ussd",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "Content-Type": "application/x-www-form-urlencoded" }),
      })
    );

    mockFetchResponse(200, "END Balance: 175.00 cUSDT");
    const endRes = await api.ussd({ sessionId: "S-1", phoneNumber: "+2348011112222", text: "2*4821" });
    expect(endRes.ended).toBe(true);
  });

  it("handles /api/sms JSON responses and 401 / 429 errors cleanly", async () => {
    mockFetchResponse(200, JSON.stringify({ reply: "Sent 15.00 cUSDT.", duplicate: false }));
    const smsRes = await api.sms({ id: "M-1", from: "+2348011112222", text: "4821" });
    expect(smsRes.reply).toContain("15.00");
    expect(smsRes.duplicate).toBe(false);

    mockFetchResponse(401, JSON.stringify({ error: "Unauthorized" }));
    await expect(api.sms({ id: "M-2", from: "+2348011112222", text: "Balance" })).rejects.toMatchObject({
      kind: "unauthorized",
      status: 401,
    });

    mockFetchResponse(429, JSON.stringify({ reply: "Too many SMS requests.", duplicate: false }));
    await expect(api.sms({ id: "M-3", from: "+2348011112222", text: "Balance" })).rejects.toBeInstanceOf(ApiError);
  });

  it("computes privacy badges dynamically from observed on-chain events and ciphertext handles", () => {
    const empty = computePrivacyBadges([]);
    expect(empty.every((b) => !b.verified)).toBe(true);

    const verified = computePrivacyBadges([
      {
        name: "Transferred",
        args: [
          { name: "fromHash", value: "0x" + "a".repeat(64) },
          { name: "toHash", value: "0x" + "b".repeat(64) },
          { name: "day", value: "20450" },
        ],
        handles: [
          { fn: "balanceOf", handle: "0x" + "1".repeat(64) },
          { fn: "balanceOf", handle: "0x" + "2".repeat(64) },
        ],
      },
    ]);
    expect(verified.every((b) => b.verified)).toBe(true);
    expect(verified.map((b) => b.label)).toEqual([
      "Phone Number: HIDDEN (verified)",
      "Amount: ENCRYPTED (verified)",
      "Balance: ENCRYPTED (verified)",
    ]);
  });
});
