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

export interface ChainTxResult {
  txHash: string;
}

export interface VaultRelayer {
  readonly vaultAddress: string;
  readonly operatorAddress: string;
  depositConfidential(phoneHash: string, amountUnits: bigint): Promise<ChainTxResult>;
  transferConfidential(fromHash: string, toHash: string, amountUnits: bigint): Promise<ChainTxResult>;
  setDailyCap(phoneHash: string, capUnits: bigint): Promise<ChainTxResult>;
  clearDailyCap(phoneHash: string): Promise<ChainTxResult>;
  setFrozen(phoneHash: string, frozen: boolean): Promise<ChainTxResult>;
  isFrozen(phoneHash: string): Promise<boolean>;
  decryptBalance(phoneHash: string): Promise<bigint>;
}

/**
 * Production relayer for BNB Smart Chain Testnet (Chain ID 97) powered by @zama-fhe/sdk.
 * Encrypts uint64 amounts with Zama's Node transport, submits gas-sponsored txs as operator,
 * and decrypts balances via authorized operator EIP-712 permits.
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

  async depositConfidential(phoneHash: string, amountUnits: bigint): Promise<ChainTxResult> {
    const { handle, inputProof } = await this.encryptAmount(amountUnits);
    const tx = await this.contract.depositConfidential(phoneHash, handle, inputProof);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async transferConfidential(
    fromHash: string,
    toHash: string,
    amountUnits: bigint
  ): Promise<ChainTxResult> {
    const { handle, inputProof } = await this.encryptAmount(amountUnits);
    const tx = await this.contract.transferConfidential(fromHash, toHash, handle, inputProof);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async setDailyCap(phoneHash: string, capUnits: bigint): Promise<ChainTxResult> {
    const { handle, inputProof } = await this.encryptAmount(capUnits);
    const tx = await this.contract.setDailyCap(phoneHash, handle, inputProof);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async clearDailyCap(phoneHash: string): Promise<ChainTxResult> {
    const tx = await this.contract.clearDailyCap(phoneHash);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
  }

  async setFrozen(phoneHash: string, frozen: boolean): Promise<ChainTxResult> {
    const tx = await this.contract.setFrozen(phoneHash, frozen);
    const receipt = await tx.wait();
    return { txHash: receipt.hash };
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
