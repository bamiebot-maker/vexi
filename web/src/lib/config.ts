export type ChainMode = "local" | "bscTestnet";

export interface ChainConfig {
  configured: boolean;
  mode: ChainMode | null;
  label: string;
  chainId: number | null;
  rpcUrl: string;
  vaultAddress: string;
  deploymentBlock: number;
  explorerBase: string | null;
  issues: string[];
}

const rawMode = String(import.meta.env.VITE_CHAIN_MODE ?? "").trim();
const rawRpcUrl = String(import.meta.env.VITE_RPC_URL ?? "").trim();
const rawVaultAddress = String(import.meta.env.VITE_VAULT_ADDRESS ?? "").trim();
const rawDeploymentBlock = Number(import.meta.env.VITE_DEPLOYMENT_BLOCK ?? "0");

function buildConfig(): ChainConfig {
  const issues: string[] = [];
  const mode: ChainMode | null = rawMode === "local" || rawMode === "bscTestnet" ? rawMode : null;

  if (!mode) {
    issues.push("VITE_CHAIN_MODE must be set to local or bscTestnet.");
  }
  if (!rawRpcUrl) {
    issues.push("VITE_RPC_URL is not set.");
  }

  if (!mode) {
    return {
      configured: false,
      mode: null,
      label: "Chain not configured",
      chainId: null,
      rpcUrl: rawRpcUrl,
      vaultAddress: rawVaultAddress,
      deploymentBlock: 0,
      explorerBase: null,
      issues,
    };
  }

  const isTestnet = mode === "bscTestnet";
  return {
    configured: issues.length === 0,
    mode,
    label: isTestnet ? "BSC Testnet (Chain 97)" : "Local FHEVM mock",
    chainId: isTestnet ? 97 : 31337,
    rpcUrl: rawRpcUrl,
    vaultAddress: rawVaultAddress,
    deploymentBlock: Number.isFinite(rawDeploymentBlock) && rawDeploymentBlock > 0 ? Math.floor(rawDeploymentBlock) : 0,
    explorerBase: isTestnet ? "https://testnet.bscscan.com" : null,
    issues,
  };
}

export const chainConfig = buildConfig();
