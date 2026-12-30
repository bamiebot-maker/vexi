import { describe, expect, it } from "vitest";
import { categoryForEvent, handleReadsForEvent, stringifyArg } from "./chain";
import { formatBlockTime, shortenHex } from "./format";

describe("display helpers", () => {
  it("shortens long hashes and leaves short values alone", () => {
    expect(shortenHex("0x1234567890abcdef1234567890abcdef")).toBe("0x12345678…abcdef");
    expect(shortenHex("0x1234")).toBe("0x1234");
  });

  it("formats block timestamps in UTC", () => {
    expect(formatBlockTime(1_700_000_000)).toBe("14 Nov 2023 · 22:13:20 UTC");
  });

  it("maps events and their ciphertext handle reads", () => {
    expect(categoryForEvent("Transferred")).toBe("transfer");
    expect(categoryForEvent("Deposited")).toBe("deposit");
    expect(categoryForEvent("Paused")).toBe("admin");
    expect(
      handleReadsForEvent("DailyCapUpdated", { phone: "0xabc" }).map((read) => `${read.fn}:${read.hash}`)
    ).toEqual(["dailyCapOf:0xabc"]);
    expect(
      handleReadsForEvent("Transferred", { from: "0xaaa", to: "0xbbb" }).map((read) => read.label)
    ).toEqual(["from.balanceOf", "to.balanceOf"]);
    expect(handleReadsForEvent("VaultFreezeChanged", { phone: "0xabc" })[0].fn).toBe("balanceOf");
  });

  it("stringifies event args without inventing values", () => {
    expect(stringifyArg(25n)).toBe("25");
    expect(stringifyArg(true)).toBe("true");
    expect(stringifyArg("0xabc")).toBe("0xabc");
  });
});
