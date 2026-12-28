import { spawnSync } from "node:child_process";
import * as dotenv from "dotenv";
import { ethers } from "ethers";

dotenv.config();

async function main() {
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org";
  const vaultAddress = (process.env.VEXI_VAULT_ADDRESS || "").trim();
  const privateKey = (process.env.BSC_TESTNET_PRIVATE_KEY || "").trim();

  let hasFundedLive = false;
  if (vaultAddress && ethers.isAddress(vaultAddress) && privateKey) {
    try {
      const provider = new ethers.JsonRpcProvider(rpcUrl, 97);
      const wallet = new ethers.Wallet(privateKey, provider);
      const bal = await provider.getBalance(wallet.address);
      if (bal > 0n) {
        hasFundedLive = true;
      } else {
        console.log(
          `[Vexi E2E Demo] BSC Testnet wallet ${wallet.address} has 0.0 tBNB; falling back to local FHEVM mock.`
        );
      }
    } catch (err) {
      console.log(
        `[Vexi E2E Demo] Could not reach BSC Testnet RPC (${err instanceof Error ? err.message : String(err)}); falling back to local FHEVM mock.`
      );
    }
  } else {
    console.log(
      "[Vexi E2E Demo] VEXI_VAULT_ADDRESS not deployed yet (deployer wallet unfunded). Running full real-contract E2E story on local Hardhat FHEVM mock."
    );
  }

  if (hasFundedLive) {
    console.log(`[Vexi E2E Demo] Live BSC Testnet vault detected at ${vaultAddress}.`);
    console.log(
      "[Vexi E2E Demo] Run: npx hardhat test test/demo-e2e.runner.ts --network bscTestnet"
    );
    return;
  }

  const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
  const res = spawnSync(npxCmd, ["hardhat", "test", "test/demo-e2e.runner.ts"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  process.exit(res.status ?? 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
