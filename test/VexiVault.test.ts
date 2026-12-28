import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

const PEPPER = "0x11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff";
const phoneHash = (phone: string) =>
  ethers.keccak256(ethers.solidityPacked(["bytes32", "string"], [PEPPER, phone]));

const ALICE = phoneHash("+2348011111111");
const BOB = phoneHash("+2348022222222");
const CAROL = phoneHash("+2348033333333");

describe("VexiVault (Zama FHEVM Mock)", function () {
  let owner: HardhatEthersSigner;
  let operator: HardhatEthersSigner;
  let linkedUser: HardhatEthersSigner;
  let outsider: HardhatEthersSigner;
  let vault: any;
  let vaultAddr: string;

  async function encrypt64(value: bigint, signer: HardhatEthersSigner = operator) {
    const input = fhevm.createEncryptedInput(vaultAddr, signer.address);
    input.add64(value);
    return input.encrypt();
  }

  async function decryptBalance(hash: string, signer: HardhatEthersSigner = operator): Promise<bigint> {
    const handle = await vault.balanceOf(hash);
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, vaultAddr, signer);
  }

  async function decryptSpent(hash: string, signer: HardhatEthersSigner = operator): Promise<bigint> {
    const handle = await vault.dailySpentOf(hash);
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, vaultAddr, signer);
  }

  async function deposit(hash: string, amount: bigint) {
    const enc = await encrypt64(amount);
    await (await vault.connect(operator).depositConfidential(hash, enc.handles[0], enc.inputProof)).wait();
  }

  async function transfer(from: string, to: string, amount: bigint) {
    const enc = await encrypt64(amount);
    await (
      await vault.connect(operator).transferConfidential(from, to, enc.handles[0], enc.inputProof)
    ).wait();
  }

  async function setCap(hash: string, cap: bigint) {
    const enc = await encrypt64(cap);
    await (await vault.connect(operator).setDailyCap(hash, enc.handles[0], enc.inputProof)).wait();
  }

  beforeEach(async function () {
    if (!fhevm.isMock) {
      this.skip();
    }
    [owner, operator, linkedUser, outsider] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("VexiVault", owner);
    vault = await Factory.deploy(operator.address);
    await vault.waitForDeployment();
    vaultAddr = await vault.getAddress();
  });

  it("deposits encrypted cUSDT and accumulates across multiple deposits", async function () {
    await deposit(ALICE, 100_000_000n); // 100.00 cUSDT (6 decimals)
    await deposit(ALICE, 45_500_000n);

    expect(await decryptBalance(ALICE)).to.equal(145_500_000n);
  });

  it("transfers confidentially to an uninitialized pre-creation recipient vault", async function () {
    await deposit(ALICE, 200_000_000n);
    await transfer(ALICE, BOB, 75_000_000n);

    expect(await decryptBalance(ALICE)).to.equal(125_000_000n);
    expect(await decryptBalance(BOB)).to.equal(75_000_000n);
    expect(await decryptSpent(ALICE)).to.equal(75_000_000n);
  });

  it("performs a silent zero-transfer on insufficient funds without reverting", async function () {
    await deposit(ALICE, 50_000_000n);
    await deposit(BOB, 10_000_000n);

    // Request 80 cUSDT when Alice only has 50 cUSDT -> must NOT revert, must move 0.
    await transfer(ALICE, BOB, 80_000_000n);

    expect(await decryptBalance(ALICE)).to.equal(50_000_000n);
    expect(await decryptBalance(BOB)).to.equal(10_000_000n);
    expect(await decryptSpent(ALICE)).to.equal(0n);
  });

  it("enforces encrypted daily spending cap with silent zero-transfer and resets next UTC day", async function () {
    await deposit(ALICE, 500_000_000n);
    await setCap(ALICE, 100_000_000n); // 100 cUSDT/day cap

    expect(await vault.hasDailyCap(ALICE)).to.equal(true);

    // 1st transfer: 60 cUSDT (within 100 cap) -> succeeds
    await transfer(ALICE, BOB, 60_000_000n);
    expect(await decryptBalance(ALICE)).to.equal(440_000_000n);
    expect(await decryptBalance(BOB)).to.equal(60_000_000n);
    expect(await decryptSpent(ALICE)).to.equal(60_000_000n);

    // 2nd transfer same day: 50 cUSDT (60 + 50 > 100 cap) -> silent 0 transfer
    await transfer(ALICE, BOB, 50_000_000n);
    expect(await decryptBalance(ALICE)).to.equal(440_000_000n);
    expect(await decryptBalance(BOB)).to.equal(60_000_000n);
    expect(await decryptSpent(ALICE)).to.equal(60_000_000n);

    // Advance chain time by 1 day -> daily window resets
    await ethers.provider.send("evm_increaseTime", [86400]);
    await ethers.provider.send("evm_mine", []);

    // 3rd transfer next day: 90 cUSDT (within fresh 100 cap) -> succeeds
    await transfer(ALICE, BOB, 90_000_000n);
    expect(await decryptBalance(ALICE)).to.equal(350_000_000n);
    expect(await decryptBalance(BOB)).to.equal(150_000_000n);
    expect(await decryptSpent(ALICE)).to.equal(90_000_000n);
  });

  it("allows clearing the daily cap to restore uncapped transfers", async function () {
    await deposit(ALICE, 300_000_000n);
    await setCap(ALICE, 50_000_000n);
    await transfer(ALICE, BOB, 100_000_000n);
    expect(await decryptBalance(BOB)).to.equal(0n);

    await (await vault.connect(operator).clearDailyCap(ALICE)).wait();
    expect(await vault.hasDailyCap(ALICE)).to.equal(false);

    await transfer(ALICE, BOB, 100_000_000n);
    expect(await decryptBalance(ALICE)).to.equal(200_000_000n);
    expect(await decryptBalance(BOB)).to.equal(100_000_000n);
  });

  it("freezes and unfreezes vaults (LOCK kill-switch blocks transfers & deposits)", async function () {
    await deposit(ALICE, 100_000_000n);
    await (await vault.connect(operator).setFrozen(ALICE, true)).wait();
    expect(await vault.frozen(ALICE)).to.equal(true);

    const enc = await encrypt64(20_000_000n);
    await expect(
      vault.connect(operator).transferConfidential(ALICE, BOB, enc.handles[0], enc.inputProof)
    ).to.be.revertedWithCustomError(vault, "VaultFrozen");

    await expect(
      vault.connect(operator).depositConfidential(ALICE, enc.handles[0], enc.inputProof)
    ).to.be.revertedWithCustomError(vault, "VaultFrozen");

    // Frozen recipient is also blocked
    await deposit(BOB, 50_000_000n);
    await expect(
      vault.connect(operator).transferConfidential(BOB, ALICE, enc.handles[0], enc.inputProof)
    ).to.be.revertedWithCustomError(vault, "VaultFrozen");

    // Unfreeze restores normal transfers
    await (await vault.connect(operator).setFrozen(ALICE, false)).wait();
    await transfer(ALICE, CAROL, 25_000_000n);
    expect(await decryptBalance(ALICE)).to.equal(75_000_000n);
    expect(await decryptBalance(CAROL)).to.equal(25_000_000n);
  });

  it("enforces ACL permissions and grants self-custodial decryption via linkOwner", async function () {
    await deposit(ALICE, 120_000_000n);

    // Unauthorized outsider must fail to decrypt Alice's handle
    let outsiderFailed = false;
    try {
      await decryptBalance(ALICE, outsider);
    } catch {
      outsiderFailed = true;
    }
    expect(outsiderFailed).to.equal(true);

    // Linking a user EOA grants immediate ACL decryption rights on existing & future handles
    await (await vault.connect(operator).linkOwner(ALICE, linkedUser.address)).wait();
    expect(await decryptBalance(ALICE, linkedUser)).to.equal(120_000_000n);

    await transfer(ALICE, BOB, 20_000_000n);
    expect(await decryptBalance(ALICE, linkedUser)).to.equal(100_000_000n);
  });

  it("enforces owner/operator access control and rejects invalid edge cases", async function () {
    const enc = await encrypt64(10_000_000n, outsider);

    await expect(
      vault.connect(outsider).depositConfidential.staticCall(ALICE, enc.handles[0], enc.inputProof)
    ).to.be.revertedWithCustomError(vault, "Unauthorized");

    await expect(
      vault.connect(outsider).setFrozen.staticCall(ALICE, true)
    ).to.be.revertedWithCustomError(vault, "Unauthorized");

    await expect(
      vault.connect(operator).setOperator.staticCall(outsider.address)
    ).to.be.revertedWithCustomError(vault, "Unauthorized");

    await expect(
      vault.connect(owner).setOperator.staticCall(ethers.ZeroAddress)
    ).to.be.revertedWithCustomError(vault, "ZeroAddress");

    // Self-transfer & zero phoneHash rejected (fresh proof per tx)
    const selfEnc = await encrypt64(10_000_000n);
    await expect(
      vault.connect(operator).transferConfidential.staticCall(ALICE, ALICE, selfEnc.handles[0], selfEnc.inputProof)
    ).to.be.revertedWithCustomError(vault, "SelfTransfer");

    const zeroHashEnc = await encrypt64(10_000_000n);
    await expect(
      vault.connect(operator).depositConfidential.staticCall(ethers.ZeroHash, zeroHashEnc.handles[0], zeroHashEnc.inputProof)
    ).to.be.revertedWithCustomError(vault, "InvalidPhoneHash");

    // Uninitialized sender silently transfers 0 without reverting
    await transfer(CAROL, BOB, 5_000_000n);
    expect(await decryptBalance(CAROL)).to.equal(0n);
    expect(await decryptBalance(BOB)).to.equal(0n);

    // Owner can rotate operator cleanly and new operator can re-sync ACL to decrypt existing vaults
    await deposit(ALICE, 42_000_000n);
    await (await vault.connect(owner).setOperator(outsider.address)).wait();
    expect(await vault.operator()).to.equal(outsider.address);
    await (await vault.connect(outsider).syncOperatorAcl(ALICE)).wait();
    expect(await decryptBalance(ALICE, outsider)).to.equal(42_000_000n);

    await (await vault.connect(owner).transferOwnership(linkedUser.address)).wait();
    expect(await vault.pendingOwner()).to.equal(linkedUser.address);
    expect(await vault.owner()).to.equal(owner.address);
    await (await vault.connect(linkedUser).acceptOwnership()).wait();
    expect(await vault.owner()).to.equal(linkedUser.address);
    expect(await vault.pendingOwner()).to.equal(ethers.ZeroAddress);
  });
});
