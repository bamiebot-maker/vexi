import { ethers } from "ethers";

export const VEXI_VAULT_ABI = [
  "function depositConfidential(bytes32 phoneHash, bytes32 encAmount, bytes inputProof) external",
  "function transferConfidential(bytes32 fromHash, bytes32 toHash, bytes32 encAmount, bytes inputProof) external",
  "function setDailyCap(bytes32 phoneHash, bytes32 encCap, bytes inputProof) external",
  "function clearDailyCap(bytes32 phoneHash) external",
  "function setFrozen(bytes32 phoneHash, bool isFrozen) external",
  "function balanceOf(bytes32 phoneHash) external view returns (bytes32)",
  "function dailySpentOf(bytes32 phoneHash) external view returns (bytes32)",
  "function frozen(bytes32 phoneHash) external view returns (bool)",
  "function hasDailyCap(bytes32 phoneHash) external view returns (bool)",
  "function operator() external view returns (address)",
];

export interface TxSubmitOptions {
  nonce?: number;
  gasPriceWei?: bigint;
  waitForConfirmation?: boolean;
}

export interface ChainTxResult {
  txHash: string;
  pending?: boolean;
}

export type ReceiptStatus = "pending" | "confirmed" | "reverted";

export interface VaultRelayer {
  readonly vaultAddress: string;
  readonly operatorAddress: string;
  depositConfidential(
    phoneHash: string,
    amountUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult>;
  transferConfidential(
    fromHash: string,
    toHash: string,
    amountUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult>;
  setDailyCap(
    phoneHash: string,
    capUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult>;
  clearDailyCap(phoneHash: string, opts?: TxSubmitOptions): Promise<ChainTxResult>;
  setFrozen(phoneHash: string, frozen: boolean, opts?: TxSubmitOptions): Promise<ChainTxResult>;
  isFrozen(phoneHash: string): Promise<boolean>;
  decryptBalance(phoneHash: string): Promise<bigint>;
  getPendingNonce?(): Promise<number>;
  estimateGasPriceWei?(): Promise<bigint>;
  getReceiptStatus?(txHash: string): Promise<ReceiptStatus>;
}

const GAS_MARGIN_NUM = 120n;
const GAS_MARGIN_DEN = 100n;
const DEFAULT_FALLBACK_GAS_PRICE_WEI = 1_000_000_000n; // 1 gwei on BSC Testnet

/**
 * Production relayer for BNB Smart Chain Testnet (Chain ID 97) powered by @zama-fhe/sdk.
 * Encrypts uint64 amounts with Zama's Node transport, submits gas-sponsored txs as operator
 * with a +20% gas safety margin, and decrypts balances via authorized operator EIP-712 permits.
 */
export class ZamaBscRelayer implements VaultRelayer {
  readonly vaultAddress: string;
  readonly operatorAddress: string;

  private readonly provider: ethers.JsonRpcProvider;
  private readonly signer: ethers.Wallet;
  private readonly contract: ethers.Contract;
  private sdkPromise: Promise<any> | null = null;

  constructor(params?: {
    rpcUrl?: string;
    privateKey?: string;
    vaultAddress?: string;
  }) {
    const rpcUrl = params?.rpcUrl || process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org";
    const privateKey = params?.privateKey || process.env.BSC_TESTNET_PRIVATE_KEY || "";
    const vaultAddress = params?.vaultAddress || process.env.VEXI_VAULT_ADDRESS || "";

    if (!privateKey) throw new Error("BSC_TESTNET_PRIVATE_KEY is required for ZamaBscRelayer.");
    if (!ethers.isAddress(vaultAddress)) throw new Error("Valid VEXI_VAULT_ADDRESS is required.");

    this.provider = new ethers.JsonRpcProvider(rpcUrl, 97);
    this.signer = new ethers.Wallet(privateKey, this.provider);
    this.vaultAddress = ethers.getAddress(vaultAddress);
    this.operatorAddress = this.signer.address;
    this.contract = new ethers.Contract(this.vaultAddress, VEXI_VAULT_ABI, this.signer);
  }

  private async getSdk(): Promise<any> {
    if (!this.sdkPromise) {
      this.sdkPromise = (async () => {
        // Dynamic ESM imports keep CommonJS/Hardhat tooling compatible with @zama-fhe/sdk ESM exports.
        const [sdkMod, ethersMod, nodeMod] = await Promise.all([
          import("@zama-fhe/sdk"),
          import("@zama-fhe/sdk/ethers"),
          import("@zama-fhe/sdk/node"),
        ]);

        const config = ethersMod.createConfig({
          chains: [sdkMod.bscTestnet],
          signer: this.signer,
          relayers: { [sdkMod.bscTestnet.id]: nodeMod.node() },
        });
        return new sdkMod.ZamaSDK(config);
      })();
    }
    return this.sdkPromise;
  }

  private async encryptAmount(value: bigint): Promise<{ handle: string; inputProof: string }> {
    const sdk = await this.getSdk();
    const res = await sdk.encrypt({
      values: [{ value, type: "euint64" }],
      contractAddress: this.vaultAddress,
      userAddress: this.operatorAddress,
    });
    return {
      handle: res.encryptedValues[0],
      inputProof: res.inputProof,
    };
  }

  async getPendingNonce(): Promise<number> {
    return this.provider.getTransactionCount(this.operatorAddress, "pending");
  }

  async estimateGasPriceWei(): Promise<bigint> {
    const feeData = await this.provider.getFeeData();
    const base = feeData.gasPrice ?? DEFAULT_FALLBACK_GAS_PRICE_WEI;
    return (base * GAS_MARGIN_NUM) / GAS_MARGIN_DEN;
  }

  async getReceiptStatus(txHash: string): Promise<ReceiptStatus> {
    const receipt = await this.provider.getTransactionReceipt(txHash);
    if (!receipt) return "pending";
    return receipt.status === 1 ? "confirmed" : "reverted";
  }

  private async buildOverrides(
    method: string,
    args: unknown[],
    opts?: TxSubmitOptions
  ): Promise<Record<string, unknown>> {
    const overrides: Record<string, unknown> = {};
    if (opts?.nonce !== undefined) overrides.nonce = opts.nonce;
    overrides.gasPrice = opts?.gasPriceWei ?? (await this.estimateGasPriceWei());

    try {
      const fn = this.contract.getFunction(method);
      const estimated: bigint = await fn.estimateGas(...args);
      overrides.gasLimit = (estimated * GAS_MARGIN_NUM) / GAS_MARGIN_DEN;
    } catch {
      // Let the RPC estimate if dry-run fails (e.g. pending nonce ahead of confirmed state).
    }
    return overrides;
  }

  private async finalizeTx(tx: ethers.TransactionResponse, opts?: TxSubmitOptions): Promise<ChainTxResult> {
    if (opts?.waitForConfirmation === false) {
      return { txHash: tx.hash, pending: true };
    }
    const receipt = await tx.wait();
    return { txHash: receipt?.hash ?? tx.hash, pending: false };
  }

  async depositConfidential(
    phoneHash: string,
    amountUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const { handle, inputProof } = await this.encryptAmount(amountUnits);
    const args = [phoneHash, handle, inputProof];
    const overrides = await this.buildOverrides("depositConfidential", args, opts);
    const tx = await this.contract.depositConfidential(...args, overrides);
    return this.finalizeTx(tx, opts);
  }

  async transferConfidential(
    fromHash: string,
    toHash: string,
    amountUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const { handle, inputProof } = await this.encryptAmount(amountUnits);
    const args = [fromHash, toHash, handle, inputProof];
    const overrides = await this.buildOverrides("transferConfidential", args, opts);
    const tx = await this.contract.transferConfidential(...args, overrides);
    return this.finalizeTx(tx, opts);
  }

  async setDailyCap(
    phoneHash: string,
    capUnits: bigint,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const { handle, inputProof } = await this.encryptAmount(capUnits);
    const args = [phoneHash, handle, inputProof];
    const overrides = await this.buildOverrides("setDailyCap", args, opts);
    const tx = await this.contract.setDailyCap(...args, overrides);
    return this.finalizeTx(tx, opts);
  }

  async clearDailyCap(phoneHash: string, opts?: TxSubmitOptions): Promise<ChainTxResult> {
    const args = [phoneHash];
    const overrides = await this.buildOverrides("clearDailyCap", args, opts);
    const tx = await this.contract.clearDailyCap(...args, overrides);
    return this.finalizeTx(tx, opts);
  }

  async setFrozen(
    phoneHash: string,
    frozen: boolean,
    opts?: TxSubmitOptions
  ): Promise<ChainTxResult> {
    const args = [phoneHash, frozen];
    const overrides = await this.buildOverrides("setFrozen", args, opts);
    const tx = await this.contract.setFrozen(...args, overrides);
    return this.finalizeTx(tx, opts);
  }

  async isFrozen(phoneHash: string): Promise<boolean> {
    return Boolean(await this.contract.frozen(phoneHash));
  }

  async decryptBalance(phoneHash: string): Promise<bigint> {
    const handle: string = await this.contract.balanceOf(phoneHash);
    if (!handle || handle === ethers.ZeroHash) return 0n;
    const sdk = await this.getSdk();
    const values = await sdk.decryption.decryptValues([
      { encryptedValue: handle, contractAddress: this.vaultAddress },
    ]);
    return BigInt(values[handle] ?? 0n);
  }
}
