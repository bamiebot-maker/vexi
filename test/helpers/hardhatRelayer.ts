import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type {
  ChainTxResult,
  ReceiptStatus,
  TxSubmitOptions,
  VaultRelayer,
} from "../../server/zamaRelayer";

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

  private buildOverrides(opts?: TxSubmitOptions): Record<string, unknown> {
    const overrides: Record<string, unknown> = {};
    if (opts?.nonce !== undefined) overrides.nonce = opts.nonce;
    if (opts?.gasPriceWei !== undefined) overrides.gasPrice = opts.gasPriceWei;
    return overrides;
  }

  async getPendingNonce(): Promise<number> {
    return this.operator.getNonce("pending");
  }

  async estimateGasPriceWei(): Promise<bigint> {
    const feeData = await ethers.provider.getFeeData();
    const base = feeData.gasPrice ?? 1_000_000_000n;
    return (base * 120n) / 100n;
  }

  async getReceiptStatus(txHash: string): Promise<ReceiptStatus> {
    const receipt = await ethers.provider.getTransactionReceipt(txHash);
    if (!receipt) return "pending";
    return receipt.status === 1 ? "confirmed" : "reverted";
  }

  async depositConfidential(
    phoneHash: string,
    amountUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const enc = await this.encrypt64(amountUnits);
    const tx = await this.vault
      .connect(this.operator)
      .depositConfidential(phoneHash, enc.handles[0], enc.inputProof, this.buildOverrides(opts));
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async transferConfidential(
    fromHash: string,
    toHash: string,
    amountUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const enc = await this.encrypt64(amountUnits);
    const tx = await this.vault
      .connect(this.operator)
      .transferConfidential(
        fromHash,
        toHash,
        enc.handles[0],
        enc.inputProof,
        this.buildOverrides(opts)
      );
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async setDailyCap(
    phoneHash: string,
    capUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const enc = await this.encrypt64(capUnits);
    const tx = await this.vault
      .connect(this.operator)
      .setDailyCap(phoneHash, enc.handles[0], enc.inputProof, this.buildOverrides(opts));
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async clearDailyCap(phoneHash: string, opts?: TxSubmitOptions): Promise<ChainTxResult> {
    const tx = await this.vault
      .connect(this.operator)
      .clearDailyCap(phoneHash, this.buildOverrides(opts));
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async setFrozen(
    phoneHash: string,
    frozen: boolean,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const tx = await this.vault
      .connect(this.operator)
      .setFrozen(phoneHash, frozen, this.buildOverrides(opts));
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
