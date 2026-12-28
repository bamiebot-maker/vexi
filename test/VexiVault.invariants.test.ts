import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

const PEPPER = "0x223344556677889900aabbccddeeff11223344556677889900aabbccddeeff11";
const phoneHash = (phone: string) =>
  ethers.keccak256(ethers.solidityPacked(["bytes32", "string"], [PEPPER, phone]));

const MAX_UINT64 = (1n << 64n) - 1n;
const CUSDT = 1_000_000n;

// Deterministic PRNG (mulberry32) so randomized fuzz sequences are 100% reproducible.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("VexiVault Invariants, Boundary Windows, Observable Leaks & Emergency Controls", function () {
  this.timeout(90_000);

  let owner: HardhatEthersSigner;
  let operator: HardhatEthersSigner;
  let newOperator: HardhatEthersSigner;
  let newOwner: HardhatEthersSigner;
  let outsider: HardhatEthersSigner;
  let vault: any;
  let vaultAddr: string;

  const USERS = [
    phoneHash("+2348010000001"),
    phoneHash("+2348010000002"),
    phoneHash("+2348010000003"),
    phoneHash("+2348010000004"),
  ];

  async function enc64(value: bigint, signer: HardhatEthersSigner = operator) {
    const input = fhevm.createEncryptedInput(vaultAddr, signer.address);
    input.add64(value);
    return input.encrypt();
  }

  async function decryptBalance(hash: string, signer: HardhatEthersSigner = operator): Promise<bigint> {
    const handle = await vault.balanceOf(hash);
    if (!handle || handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, vaultAddr, signer);
  }

  async function decryptSpent(hash: string, signer: HardhatEthersSigner = operator): Promise<bigint> {
    const handle = await vault.dailySpentOf(hash);
    if (!handle || handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, vaultAddr, signer);
  }

  async function deposit(hash: string, amount: bigint) {
    const e = await enc64(amount);
    const tx = await vault.connect(operator).depositConfidential(hash, e.handles[0], e.inputProof);
    return tx.wait();
  }

  async function transfer(from: string, to: string, amount: bigint) {
    const e = await enc64(amount);
    const tx = await vault.connect(operator).transferConfidential(from, to, e.handles[0], e.inputProof);
    return tx.wait();
  }

  async function setCap(hash: string, cap: bigint) {
    const e = await enc64(cap);
    const tx = await vault.connect(operator).setDailyCap(hash, e.handles[0], e.inputProof);
    return tx.wait();
  }

  async function currentDay(): Promise<bigint> {
    const block = await ethers.provider.getBlock("latest");
    return BigInt(block!.timestamp) / 86400n;
  }

  beforeEach(async function () {
    if (!fhevm.isMock) {
      this.skip();
    }
    [owner, operator, newOperator, newOwner, outsider] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("VexiVault", owner);
    vault = await Factory.deploy(operator.address);
    await vault.waitForDeployment();
    vaultAddr = await vault.getAddress();
  });

  it("fuzz invariant: conserves total supply and exact shadow state across 50 randomized operations", async function () {
    const rng = mulberry32(20261228);

    const shadowBal = new Map<string, bigint>(USERS.map((u) => [u, 0n]));
    const shadowCap = new Map<string, bigint>(USERS.map((u) => [u, 0n]));
    const shadowHasCap = new Map<string, boolean>(USERS.map((u) => [u, false]));
    const shadowSpent = new Map<string, bigint>(USERS.map((u) => [u, 0n]));
    const shadowLastDay = new Map<string, bigint>(USERS.map((u) => [u, -1n]));
    const shadowFrozen = new Map<string, boolean>(USERS.map((u) => [u, false]));
    let expectedTotalSupply = 0n;

    // Seed initial balances so transfers hit both success and failure branches.
    for (const u of USERS) {
      const initAmt = 100n * CUSDT;
      await deposit(u, initAmt);
      shadowBal.set(u, initAmt);
      expectedTotalSupply += initAmt;
    }

    for (let step = 0; step < 50; step++) {
      const op = rng();
      const idxA = Math.floor(rng() * USERS.length);
      const userA = USERS[idxA];

      if (op < 0.2) {
        // Deposit
        const amt = BigInt(Math.floor(rng() * 80) + 1) * CUSDT;
        if (shadowFrozen.get(userA)) {
          const e = await enc64(amt);
          await expect(
            vault.connect(operator).depositConfidential.staticCall(userA, e.handles[0], e.inputProof)
          ).to.be.revertedWithCustomError(vault, "VaultFrozen");
        } else {
          await deposit(userA, amt);
          shadowBal.set(userA, shadowBal.get(userA)! + amt);
          expectedTotalSupply += amt;
        }
      } else if (op < 0.65) {
        // Transfer (mix of small valid, insufficient-funds, and over-cap amounts)
        const idxB = (idxA + 1 + Math.floor(rng() * (USERS.length - 1))) % USERS.length;
        const userB = USERS[idxB];
        const amt = BigInt(Math.floor(rng() * 180) + 1) * CUSDT;

        if (shadowFrozen.get(userA) || shadowFrozen.get(userB)) {
          const e = await enc64(amt);
          await expect(
            vault.connect(operator).transferConfidential.staticCall(userA, userB, e.handles[0], e.inputProof)
          ).to.be.revertedWithCustomError(vault, "VaultFrozen");
        } else {
          await transfer(userA, userB, amt);
          const today = await currentDay();
          const spent = shadowLastDay.get(userA) === today ? shadowSpent.get(userA)! : 0n;
          const balA = shadowBal.get(userA)!;
          const balB = shadowBal.get(userB)!;
          const withinBal = balA >= amt;
          const withinCap = !shadowHasCap.get(userA) || spent + amt <= shadowCap.get(userA)!;
          const ok = withinBal && withinCap;

          const actual = ok ? amt : 0n;
          shadowBal.set(userA, balA - actual);
          shadowBal.set(userB, balB + actual);
          shadowSpent.set(userA, spent + actual);
          shadowLastDay.set(userA, today);
        }
      } else if (op < 0.78) {
        // Set or lower daily cap mid-window
        const cap = BigInt(Math.floor(rng() * 120) + 10) * CUSDT;
        await setCap(userA, cap);
        shadowCap.set(userA, cap);
        shadowHasCap.set(userA, true);
      } else if (op < 0.85) {
        // Clear daily cap
        await (await vault.connect(operator).clearDailyCap(userA)).wait();
        shadowHasCap.set(userA, false);
      } else if (op < 0.93) {
        // Toggle freeze
        const nextFrozen = !shadowFrozen.get(userA);
        await (await vault.connect(operator).setFrozen(userA, nextFrozen)).wait();
        shadowFrozen.set(userA, nextFrozen);
      } else {
        // Advance UTC day
        await ethers.provider.send("evm_increaseTime", [86400]);
        await ethers.provider.send("evm_mine", []);
      }
    }

    // Verify exact total supply conservation and per-vault balance match.
    let actualTotalSupply = 0n;
    for (const u of USERS) {
      const onChainBal = await decryptBalance(u);
      expect(onChainBal).to.equal(shadowBal.get(u));
      actualTotalSupply += onChainBal;
    }
    expect(actualTotalSupply).to.equal(expectedTotalSupply);
  });

  it("prevents uint64 overflow on deposit and transfer without reverting or corrupting supply", async function () {
    const [A, B] = USERS;
    await deposit(A, MAX_UINT64);
    expect(await decryptBalance(A)).to.equal(MAX_UINT64);

    // Deposit +1 onto MAX_UINT64 -> silent no-op, stays MAX_UINT64 (no wraparound to 0).
    await deposit(A, 1n);
    expect(await decryptBalance(A)).to.equal(MAX_UINT64);

    // Seed B with MAX_UINT64 - 5, then transfer 10 from A to B -> would overflow B, so silent 0.
    await deposit(B, MAX_UINT64 - 5n);
    await transfer(A, B, 10n);
    expect(await decryptBalance(A)).to.equal(MAX_UINT64);
    expect(await decryptBalance(B)).to.equal(MAX_UINT64 - 5n);

    // Transfer 5 from A to B -> exact fit to MAX_UINT64, succeeds.
    await transfer(A, B, 5n);
    expect(await decryptBalance(A)).to.equal(MAX_UINT64 - 5n);
    expect(await decryptBalance(B)).to.equal(MAX_UINT64);
  });

  it("daily-cap boundaries: exact UTC rollover, multiple transfers in one window, and cap lowered mid-window", async function () {
    const [A, B] = USERS;
    await deposit(A, 500n * CUSDT);
    await setCap(A, 100n * CUSDT);

    // Move to 10 seconds before next UTC midnight.
    const latest = await ethers.provider.getBlock("latest");
    const nextMidnight = (Math.floor(latest!.timestamp / 86400) + 1) * 86400;
    await ethers.provider.send("evm_setNextBlockTimestamp", [nextMidnight - 10]);

    // Multiple transfers in same UTC day summing to exact cap (30 + 40 + 30 = 100)
    await transfer(A, B, 30n * CUSDT);
    await transfer(A, B, 40n * CUSDT);
    await transfer(A, B, 30n * CUSDT);
    expect(await decryptSpent(A)).to.equal(100n * CUSDT);
    expect(await decryptBalance(B)).to.equal(100n * CUSDT);

    // +1 micro-unit in same window -> silent 0
    await transfer(A, B, 1n);
    expect(await decryptBalance(B)).to.equal(100n * CUSDT);

    // Exact rollover at nextMidnight (first second of new UTC day) -> resets spentToday to 0
    await ethers.provider.send("evm_setNextBlockTimestamp", [nextMidnight]);
    await transfer(A, B, 60n * CUSDT);
    expect(await decryptSpent(A)).to.equal(60n * CUSDT);
    expect(await decryptBalance(B)).to.equal(160n * CUSDT);

    // Lower cap mid-window from 100 to 50 (already spent 60 today) -> any further transfer silently moves 0
    await setCap(A, 50n * CUSDT);
    await transfer(A, B, 1n * CUSDT);
    expect(await decryptSpent(A)).to.equal(60n * CUSDT);
    expect(await decryptBalance(B)).to.equal(160n * CUSDT);

    // Next UTC day: lowered 50 cap applies cleanly
    await ethers.provider.send("evm_setNextBlockTimestamp", [nextMidnight + 86400]);
    await transfer(A, B, 50n * CUSDT);
    expect(await decryptSpent(A)).to.equal(50n * CUSDT);
    expect(await decryptBalance(B)).to.equal(210n * CUSDT);
  });

  it("observable-leak check: failed transfer (insufficient funds or over-cap) has identical logs, state, and gas parity", async function () {
    const [A, B] = USERS;
    await deposit(A, 100n * CUSDT);
    await deposit(B, 10n * CUSDT);
    await setCap(A, 40n * CUSDT);

    // Warm up slots with a small initial transfer
    await transfer(A, B, 1n * CUSDT);

    // 1. Valid transfer (10 cUSDT, within balance and cap)
    const okReceipt = await transfer(A, B, 10n * CUSDT);
    // 2. Over-cap silent-zero transfer (35 cUSDT -> 11 + 35 > 40)
    const overCapReceipt = await transfer(A, B, 35n * CUSDT);
    // 3. Insufficient-funds silent-zero transfer (500 cUSDT)
    const lowBalReceipt = await transfer(A, B, 500n * CUSDT);

    expect(okReceipt.status).to.equal(1);
    expect(overCapReceipt.status).to.equal(1);
    expect(lowBalReceipt.status).to.equal(1);

    // Identical total log count (proving identical FHE coprocessor op sequence)
    expect(okReceipt.logs.length).to.equal(overCapReceipt.logs.length);
    expect(okReceipt.logs.length).to.equal(lowBalReceipt.logs.length);

    // Filter to VexiVault's own Transferred event and assert identical topics & day data
    const vaultLogs = (r: any) =>
      r.logs.filter((l: any) => l.address.toLowerCase() === vaultAddr.toLowerCase());
    const okVaultLogs = vaultLogs(okReceipt);
    const capVaultLogs = vaultLogs(overCapReceipt);
    const balVaultLogs = vaultLogs(lowBalReceipt);

    expect(okVaultLogs).to.have.length(1);
    expect(capVaultLogs).to.have.length(1);
    expect(balVaultLogs).to.have.length(1);
    expect(okVaultLogs[0].topics).to.deep.equal(capVaultLogs[0].topics);
    expect(okVaultLogs[0].topics).to.deep.equal(balVaultLogs[0].topics);
    expect(okVaultLogs[0].data).to.equal(capVaultLogs[0].data);
    expect(okVaultLogs[0].data).to.equal(balVaultLogs[0].data);

    // Execution gas parity on warm slots: allow tiny EIP-2028 calldata zero-byte variance
    // (12 gas per random 0x00 byte in inputProof), while any FHE branch difference is >10,000 gas.
    const diffCap = Math.abs(Number(overCapReceipt.gasUsed - okReceipt.gasUsed));
    const diffBal = Math.abs(Number(lowBalReceipt.gasUsed - okReceipt.gasUsed));
    expect(diffCap).to.be.lessThanOrEqual(200);
    expect(diffBal).to.be.lessThanOrEqual(200);

    // Verify only the 1 + 10 = 11 cUSDT actually moved
    expect(await decryptBalance(A)).to.equal(89n * CUSDT);
    expect(await decryptBalance(B)).to.equal(21n * CUSDT);
  });

  it("emergency recovery: pause, operator rotation, ACL sync while paused, operator daily tx cap, and 2-step ownership", async function () {
    const [A, B] = USERS;
    await deposit(A, 100n * CUSDT);

    // 1. Owner pauses on suspected hot relayer compromise -> all operator writes blocked
    await (await vault.connect(owner).pause()).wait();
    expect(await vault.paused()).to.equal(true);

    const e1 = await enc64(10n * CUSDT);
    await expect(
      vault.connect(operator).transferConfidential.staticCall(A, B, e1.handles[0], e1.inputProof)
    ).to.be.revertedWithCustomError(vault, "ContractPaused");

    await expect(
      vault.connect(operator).setFrozen.staticCall(A, false)
    ).to.be.revertedWithCustomError(vault, "ContractPaused");

    // 2. Owner can still emergency-freeze a specific vault and rotate operator while paused
    await (await vault.connect(owner).emergencyFreezeVault(B, true)).wait();
    expect(await vault.frozen(B)).to.equal(true);
    await (await vault.connect(owner).setOperator(newOperator.address)).wait();

    // 3. New operator syncs ACL while paused so decryption works before resuming
    await (await vault.connect(newOperator).syncOperatorAcl(A)).wait();
    expect(await decryptBalance(A, newOperator)).to.equal(100n * CUSDT);

    // 4. Unpause and unfreeze B; enforce on-chain operator daily tx circuit breaker = 2
    await (await vault.connect(owner).emergencyFreezeVault(B, false)).wait();
    await (await vault.connect(owner).setMaxOperatorTxsPerDay(2)).wait();
    await (await vault.connect(owner).unpause()).wait();

    const e2 = await enc64(10n * CUSDT, newOperator);
    await (await vault.connect(newOperator).transferConfidential(A, B, e2.handles[0], e2.inputProof)).wait();
    const e3 = await enc64(10n * CUSDT, newOperator);
    await (await vault.connect(newOperator).transferConfidential(A, B, e3.handles[0], e3.inputProof)).wait();

    // 3rd tx same day reverts with OperatorDailyLimitExceeded
    const e4 = await enc64(10n * CUSDT, newOperator);
    await expect(
      vault.connect(newOperator).transferConfidential.staticCall(A, B, e4.handles[0], e4.inputProof)
    ).to.be.revertedWithCustomError(vault, "OperatorDailyLimitExceeded");

    // Next UTC day resets operator tx quota automatically
    await ethers.provider.send("evm_increaseTime", [86400]);
    await ethers.provider.send("evm_mine", []);
    const e5 = await enc64(10n * CUSDT, newOperator);
    await (await vault.connect(newOperator).transferConfidential(A, B, e5.handles[0], e5.inputProof)).wait();
    expect(await decryptBalance(B, newOperator)).to.equal(30n * CUSDT);

    // 5. 2-step ownership rejects unauthorized acceptance
    await (await vault.connect(owner).transferOwnership(newOwner.address)).wait();
    await expect(vault.connect(outsider).acceptOwnership.staticCall()).to.be.revertedWithCustomError(
      vault,
      "Unauthorized"
    );
    await (await vault.connect(newOwner).acceptOwnership()).wait();
    expect(await vault.owner()).to.equal(newOwner.address);
  });
});
