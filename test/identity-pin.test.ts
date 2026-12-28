import { expect } from "chai";
import { computePhoneHash, InvalidPhoneError, normalizePhoneNumber } from "../server/identity";
import { hashPin, InvalidPinFormatError, verifyPinHash } from "../server/pin";
import { VexiStore } from "../server/db";

const TEST_PEPPER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ALT_PEPPER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("Identity, Phone Normalization, PIN & Alias Unit Tests", function () {
  it("normalizes Nigerian local (080/081/070/090/091), 234, and +234 formats identically", function () {
    expect(normalizePhoneNumber("08031234567")).to.equal("+2348031234567");
    expect(normalizePhoneNumber("2348031234567")).to.equal("+2348031234567");
    expect(normalizePhoneNumber("+234 803-123-4567")).to.equal("+2348031234567");
    expect(normalizePhoneNumber("0916 000 1122")).to.equal("+2349160001122");
    expect(normalizePhoneNumber("+447911123456")).to.equal("+447911123456");
  });

  it("throws InvalidPhoneError on malformed numbers", function () {
    for (const bad of ["", "   ", "080123", "05012345678", "+23412345", "abc12345678", "12345"]) {
      expect(() => normalizePhoneNumber(bad)).to.throw(InvalidPhoneError);
    }
  });

  it("computes deterministic salted phoneHash and changes output when pepper changes", function () {
    const a = computePhoneHash("08031234567", TEST_PEPPER);
    const b = computePhoneHash("+234 803 123 4567", TEST_PEPPER);
    const c = computePhoneHash("08031234567", ALT_PEPPER);

    expect(a.phoneE164).to.equal("+2348031234567");
    expect(a.phoneHash).to.equal(b.phoneHash);
    expect(a.phoneHash).to.not.equal(c.phoneHash);
    expect(() => computePhoneHash("08031234567", "short-pepper")).to.throw();
  });

  it("hashes 4-digit PINs with unique per-user scrypt salts and verifies in constant time", function () {
    const p1 = hashPin("2580");
    const p2 = hashPin("2580");

    expect(p1.salt).to.not.equal(p2.salt);
    expect(p1.hash).to.not.equal(p2.hash);
    expect(verifyPinHash("2580", p1.salt, p1.hash)).to.equal(true);
    expect(verifyPinHash("2581", p1.salt, p1.hash)).to.equal(false);

    expect(() => hashPin("123")).to.throw(InvalidPinFormatError);
    expect(() => hashPin("12ab")).to.throw(InvalidPinFormatError);
  });

  it("stores and resolves per-user contact aliases case-insensitively in SQLite", function () {
    const store = new VexiStore(":memory:");
    try {
      const owner = computePhoneHash("08031111111", TEST_PEPPER);
      const mama = computePhoneHash("08092222222", TEST_PEPPER);
      store.upsertAlias({
        ownerHash: owner.phoneHash,
        aliasLower: "mama",
        displayAlias: "Mama",
        targetPhoneE164: mama.phoneE164,
        targetHash: mama.phoneHash,
      });

      const found = store.getAlias(owner.phoneHash, "  MAMA ");
      expect(found?.targetPhoneE164).to.equal("+2348092222222");
      expect(found?.targetHash).to.equal(mama.phoneHash);
      expect(store.getAlias(owner.phoneHash, "unknown")).to.equal(null);
    } finally {
      store.close();
    }
  });
});
