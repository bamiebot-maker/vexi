import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { ChainTxResult, VaultRelayer } from "../../server/zamaRelayer";

/**
 * Test-only VaultRelayer backed by Hardhat's local FHEVM mock so integration tests
 * exercise the real VexiVault.sol contract, FHE encryption, and ACL decryption.
 */
export class HardhatFhevmRelayer implements VaultRelayer {
  readonly vaultAddress: string;
  readonly operatorAddress: string;
  private readonly vault: any;
  private readonly operator: HardhatEthersSigner;

  constructor(vault: any, vaultAddress: string, operator: HardhatEthersSigner) {
    this.vault = vault;
    this.vaultAddress = vaultAddress;
    this.operator = operator;
    this.operatorAddress = operator.address;
  }

  private async encrypt64(value: bigint) {
    const input = fhevm.createEncryptedInput(this.vaultAddress, this.operator.address);
    input.add64(value);
    return input.encrypt();
  }

  async depositConfidential(phoneHash: string, amountUnits: bigint): Promise<ChainTxResult> {
    const enc = await this.encrypt64(amountUnits);
    const tx = await this.vault
      .connect(this.operator)
      .depositConfidential(phoneHash, enc.handles[0], enc.inputProof);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async transferConfidential(
    fromHash: string,
    toHash: string,
    amountUnits: bigint
  ): Promise<ChainTxResult> {
    const enc = await this.encrypt64(amountUnits);
    const tx = await this.vault
      .connect(this.operator)
      .transferConfidential(fromHash, toHash, enc.handles[0], enc.inputProof);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async setDailyCap(phoneHash: string, capUnits: bigint): Promise<ChainTxResult> {
    const enc = await this.encrypt64(capUnits);
    const tx = await this.vault
      .connect(this.operator)
      .setDailyCap(phoneHash, enc.handles[0], enc.inputProof);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async clearDailyCap(phoneHash: string): Promise<ChainTxResult> {
    const tx = await this.vault.connect(this.operator).clearDailyCap(phoneHash);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async setFrozen(phoneHash: string, frozen: boolean): Promise<ChainTxResult> {
    const tx = await this.vault.connect(this.operator).setFrozen(phoneHash, frozen);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async isFrozen(phoneHash: string): Promise<boolean> {
    return Boolean(await this.vault.frozen(phoneHash));
  }

  async decryptBalance(phoneHash: string): Promise<bigint> {
    const handle: string = await this.vault.balanceOf(phoneHash);
    if (!handle || handle === ethers.ZeroHash) return 0n;
    return fhevm.userDecryptEuint(FhevmType.euint64, handle, this.vaultAddress, this.operator);
  }
}
