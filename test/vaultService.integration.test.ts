import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { VexiStore } from "../server/db";
import { InvalidPhoneError } from "../server/identity";
import { PIN_LOCKOUT_MS, PinLockedError, PinMismatchError } from "../server/pin";
import { VexiServiceError, VexiVaultService } from "../server/vaultService";
import { HardhatFhevmRelayer } from "./helpers/hardhatRelayer";

const TEST_PEPPER = "0x99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbbaa";

describe("VexiVaultService Integration & Security Tests (Local FHEVM Mock)", function () {
  let store: VexiStore;
  let service: VexiVaultService;
  let relayer: HardhatFhevmRelayer;
  let clockMs: number;

  beforeEach(async function () {
    if (!fhevm.isMock) {
      this.skip();
    }
    clockMs = 1_767_000_000_000;
    const [owner, operator] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("VexiVault", owner);
    const vault = await Factory.deploy(operator.address);
    await vault.waitForDeployment();

    store = new VexiStore(":memory:");
    relayer = new HardhatFhevmRelayer(vault, await vault.getAddress(), operator);
    service = new VexiVaultService(store, relayer, {
      pepper: TEST_PEPPER,
      rateLimitMax: 25,
      rateLimitWindowMs: 60_000,
      now: () => clockMs,
    });
  });

  afterEach(function () {
    store?.close();
  });

  it("runs full flow: register -> deposit -> alias -> send -> decrypt balance -> audit tx hash", async function () {
    service.registerUser("08030001111", "4321");
    await service.deposit({ phone: "08030001111", amountUnits: 250_000_000n });

    service.setAlias("08030001111", "4321", "Mama", "08090002222");

    const sendRes = await service.send({
      fromPhone: "+2348030001111",
      pin: "4321",
      to: "mama",
      amountUnits: 60_000_000n,
      idempotencyKey: "req-mama-1",
    });

    expect(sendRes.replayed).to.equal(false);
    expect(sendRes.toPhoneE164).to.equal("+2348090002222");
    expect(sendRes.txHash).to.match(/^0x[0-9a-fA-F]{64}$/);

    // Sender balance decrypted on demand (never stored in SQLite)
    const senderBal = await service.checkBalance({ phone: "08030001111", pin: "4321" });
    expect(senderBal.balanceUnits).to.equal(190_000_000n);

    // Pre-creation recipient received funds cleanly before ever registering
    const mamaBal = await relayer.decryptBalance(sendRes.toHash);
    expect(mamaBal).to.equal(60_000_000n);

    // History records tx hash but never stores plaintext balance or amount
    const history = service.listHistory("08030001111", "4321");
    expect(history.length).to.equal(2);
    expect(JSON.stringify(history)).to.not.include("60000000");
    expect(JSON.stringify(history)).to.not.include("190000000");
  });

  it("enforces PIN mismatch tracking, 3-strike lockout, and recovery after lockout window", async function () {
    service.registerUser("08030001111", "1122");

    for (const expectedRemaining of [2, 1, 0]) {
      let caught: unknown;
      try {
        await service.checkBalance({ phone: "08030001111", pin: "9999" });
      } catch (err) {
        caught = err;
      }
      expect(caught).to.be.instanceOf(PinMismatchError);
      expect((caught as PinMismatchError).attemptsRemaining).to.equal(expectedRemaining);
    }

    // Even the correct PIN is blocked while locked out
    let lockedErr: unknown;
    try {
      await service.checkBalance({ phone: "08030001111", pin: "1122" });
    } catch (err) {
      lockedErr = err;
    }
    expect(lockedErr).to.be.instanceOf(PinLockedError);

    // Advance virtual clock past lockout window -> correct PIN succeeds again
    clockMs += PIN_LOCKOUT_MS + 1000;
    const bal = await service.checkBalance({ phone: "08030001111", pin: "1122" });
    expect(bal.balanceUnits).to.equal(0n);
  });

  it("blocks sends on locked vault, restores on unlock, and enforces silent over-cap protection", async function () {
    service.registerUser("08030001111", "5566");
    await service.deposit({ phone: "08030001111", amountUnits: 300_000_000n });
    await service.setDailyCap({ phone: "08030001111", pin: "5566", capUnits: 50_000_000n });

    // Over-cap send executes silently as 0 without reverting
    await service.send({
      fromPhone: "08030001111",
      pin: "5566",
      to: "08090002222",
      amountUnits: 80_000_000n,
    });
    expect((await service.checkBalance({ phone: "08030001111", pin: "5566" })).balanceUnits).to.equal(
      300_000_000n
    );

    // Lock vault -> send must fail before touching chain
    await service.lockVault({ phone: "08030001111", pin: "5566" });
    let frozenErr: unknown;
    try {
      await service.send({
        fromPhone: "08030001111",
        pin: "5566",
        to: "08090002222",
        amountUnits: 20_000_000n,
      });
    } catch (err) {
      frozenErr = err;
    }
    expect(frozenErr).to.be.instanceOf(VexiServiceError);
    expect((frozenErr as VexiServiceError).code).to.equal("VAULT_FROZEN");

    // Unlock -> within-cap send succeeds
    await service.unlockVault({ phone: "08030001111", pin: "5566" });
    await service.send({
      fromPhone: "08030001111",
      pin: "5566",
      to: "08090002222",
      amountUnits: 20_000_000n,
    });
    expect((await service.checkBalance({ phone: "08030001111", pin: "5566" })).balanceUnits).to.equal(
      280_000_000n
    );
  });

  it("enforces eldercare trusted-contact whitelist and rejects unknown alias or malformed phone", async function () {
    service.registerUser("08030001111", "7788");
    await service.deposit({ phone: "08030001111", amountUnits: 100_000_000n });
    service.setWhitelistMode("08030001111", "7788", true);

    // Non-whitelisted phone blocked
    let wlErr: unknown;
    try {
      await service.send({
        fromPhone: "08030001111",
        pin: "7788",
        to: "08090009999",
        amountUnits: 10_000_000n,
      });
    } catch (err) {
      wlErr = err;
    }
    expect((wlErr as VexiServiceError).code).to.equal("NOT_WHITELISTED");

    // Unknown alias rejected
    let aliasErr: unknown;
    try {
      await service.send({
        fromPhone: "08030001111",
        pin: "7788",
        to: "StrangerAlias",
        amountUnits: 10_000_000n,
      });
    } catch (err) {
      aliasErr = err;
    }
    expect((aliasErr as VexiServiceError).code).to.equal("UNKNOWN_RECIPIENT");

    // Malformed phone rejected
    let phoneErr: unknown;
    try {
      await service.send({
        fromPhone: "08030001111",
        pin: "7788",
        to: "08012",
        amountUnits: 10_000_000n,
      });
    } catch (err) {
      phoneErr = err;
    }
    expect(phoneErr).to.be.instanceOf(InvalidPhoneError);

    // Add trusted contact -> send succeeds
    service.addTrustedContact("08030001111", "7788", "08090009999", "Daughter");
    await service.send({
      fromPhone: "08030001111",
      pin: "7788",
      to: "08090009999",
      amountUnits: 10_000_000n,
    });
    expect((await service.checkBalance({ phone: "08030001111", pin: "7788" })).balanceUnits).to.equal(
      90_000_000n
    );
  });

  it("prevents duplicate replay via idempotencyKey and serializes concurrent sends safely", async function () {
    service.registerUser("08030001111", "2468");
    await service.deposit({ phone: "08030001111", amountUnits: 100_000_000n });

    // Duplicate idempotencyKey returns cached receipt without double-sending
    const first = await service.send({
      fromPhone: "08030001111",
      pin: "2468",
      to: "08090002222",
      amountUnits: 30_000_000n,
      idempotencyKey: "dup-key-1",
    });
    const replay = await service.send({
      fromPhone: "08030001111",
      pin: "2468",
      to: "08090002222",
      amountUnits: 30_000_000n,
      idempotencyKey: "dup-key-1",
    });
    expect(replay.replayed).to.equal(true);
    expect(replay.txHash).to.equal(first.txHash);
    expect((await service.checkBalance({ phone: "08030001111", pin: "2468" })).balanceUnits).to.equal(
      70_000_000n
    );

    // Concurrent sends (2 x 40 cUSDT against 70 cUSDT remaining):
    // serialized by per-vault lock -> 1st succeeds (30 left), 2nd silently moves 0!
    const [r1, r2] = await Promise.all([
      service.send({
        fromPhone: "08030001111",
        pin: "2468",
        to: "08090003333",
        amountUnits: 40_000_000n,
        idempotencyKey: "conc-1",
      }),
      service.send({
        fromPhone: "08030001111",
        pin: "2468",
        to: "08090004444",
        amountUnits: 40_000_000n,
        idempotencyKey: "conc-2",
      }),
    ]);

    expect(r1.txHash).to.not.equal(r2.txHash);
    expect((await service.checkBalance({ phone: "08030001111", pin: "2468" })).balanceUnits).to.equal(
      30_000_000n
    );
    expect(await relayer.decryptBalance(r1.toHash)).to.equal(40_000_000n);
    expect(await relayer.decryptBalance(r2.toHash)).to.equal(0n);
  });
});
