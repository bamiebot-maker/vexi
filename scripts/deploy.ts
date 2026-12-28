import fs from "node:fs";
import path from "node:path";
import { ethers, network } from "hardhat";

const MIN_DEPLOY_BALANCE_WEI = ethers.parseEther("0.005");

interface DeploymentRecord {
  network: string;
  chainId: number;
  address: string;
  owner: string;
  operator: string;
  txHash: string;
  deployedAt: string;
}

function deploymentFilePath(netName: string): string {
  return path.join(__dirname, "..", "deployments", `${netName}.json`);
}

async function main() {
  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    throw new Error("No deployer signer configured. Set BSC_TESTNET_PRIVATE_KEY in .env.");
  }

  const net = await ethers.provider.getNetwork();
  const chainId = Number(net.chainId);
  const expectedChainId = network.config.chainId;
  if (expectedChainId && chainId !== expectedChainId) {
    throw new Error(`Chain ID mismatch: expected ${expectedChainId}, RPC returned ${chainId}.`);
  }

  const operatorAddr = process.env.VEXI_OPERATOR_ADDRESS?.trim() || deployer.address;
  if (!ethers.isAddress(operatorAddr)) {
    throw new Error(`Invalid VEXI_OPERATOR_ADDRESS: ${operatorAddr}`);
  }

  const recordPath = deploymentFilePath(network.name);
  const forceRedeploy = process.env.FORCE_REDEPLOY === "1";

  // Idempotency check: if a deployment file already points to live bytecode on this chain, reuse it.
  if (!forceRedeploy && fs.existsSync(recordPath)) {
    const existing = JSON.parse(fs.readFileSync(recordPath, "utf8")) as DeploymentRecord;
    if (existing.chainId === chainId && ethers.isAddress(existing.address)) {
      const code = await ethers.provider.getCode(existing.address);
      if (code && code !== "0x") {
        console.log(
          `Existing VexiVault found on ${network.name} at ${existing.address} (skipping redeploy; set FORCE_REDEPLOY=1 to override).`
        );
        return;
      }
    }
  }

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Network: ${network.name} (chainId=${chainId})`);
  console.log(`Deployer (owner): ${deployer.address}`);
  console.log(`Initial operator: ${operatorAddr}`);
  console.log(`Deployer balance: ${ethers.formatEther(balance)} native`);

  if (network.name !== "hardhat" && network.name !== "localhost" && balance < MIN_DEPLOY_BALANCE_WEI) {
    throw new Error(
      `Insufficient deployer balance (${ethers.formatEther(balance)}). Need at least ${ethers.formatEther(
        MIN_DEPLOY_BALANCE_WEI
      )} tBNB.`
    );
  }

  const VexiVault = await ethers.getContractFactory("VexiVault");
  const vault = await VexiVault.deploy(operatorAddr);
  await vault.waitForDeployment();

  const address = await vault.getAddress();
  const deployTx = vault.deploymentTransaction();
  const txHash = deployTx?.hash ?? "";

  const record: DeploymentRecord = {
    network: network.name,
    chainId,
    address,
    owner: deployer.address,
    operator: ethers.getAddress(operatorAddr),
    txHash,
    deployedAt: new Date().toISOString(),
  };

  if (network.name !== "hardhat") {
    fs.mkdirSync(path.dirname(recordPath), { recursive: true });
    fs.writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    console.log(`Deployment saved to ${recordPath}`);
  }

  console.log(`VexiVault deployed to: ${address}`);
  if (network.name === "bscTestnet") {
    console.log(`Explorer: https://testnet.bscscan.com/address/${address}`);
    console.log(`Verify:   npm run verify:bscTestnet`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
