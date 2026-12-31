import * as dotenv from "dotenv";
import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-verify";

// @fhevm/hardhat-plugin@0.4.2 only registers on local/Sepolia/Mainnet networks;
// skip loading it when deploying or verifying on BSC Testnet (Chain ID 97).
const isBscTestnet =
  process.env.HARDHAT_NETWORK === "bscTestnet" || process.argv.includes("bscTestnet");
if (!isBscTestnet) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("@fhevm/hardhat-plugin");
}

dotenv.config();

const bscAccounts = process.env.BSC_TESTNET_PRIVATE_KEY
  ? [process.env.BSC_TESTNET_PRIVATE_KEY]
  : [];

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
      viaIR: true,
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
    },
    bscTestnet: {
      url: process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org",
      chainId: 97,
      accounts: bscAccounts,
      gasPrice: Number(process.env.BSC_TESTNET_GAS_PRICE_WEI || 1_000_000_000),
    },
  },
  etherscan: {
    apiKey: process.env.BSCSCAN_API_KEY || "",
  },
};

export default config;
