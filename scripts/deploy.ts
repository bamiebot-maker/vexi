import { ethers, network } from "hardhat";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log(`Deploying VexiVault to ${network.name} (chainId=${network.config.chainId})`);
  console.log(`Deployer / initial operator: ${deployer.address}`);

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Deployer balance: ${ethers.formatEther(balance)} tBNB`);

  const VexiVault = await ethers.getContractFactory("VexiVault");
  const vault = await VexiVault.deploy(deployer.address);
  await vault.waitForDeployment();

  const address = await vault.getAddress();
  console.log(`VexiVault deployed to: ${address}`);
  if (network.name === "bscTestnet") {
    console.log(`Explorer: https://testnet.bscscan.com/address/${address}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
