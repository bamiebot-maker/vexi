import fs from "node:fs";
import path from "node:path";
import { network, run } from "hardhat";

interface DeploymentRecord {
  network: string;
  chainId: number;
  address: string;
  owner: string;
  operator: string;
}

async function main() {
  const recordPath = path.join(__dirname, "..", "deployments", `${network.name}.json`);
  if (!fs.existsSync(recordPath)) {
    throw new Error(`Deployment file not found at ${recordPath}. Run deploy first.`);
  }

  const record = JSON.parse(fs.readFileSync(recordPath, "utf8")) as DeploymentRecord;
  if (!process.env.BSCSCAN_API_KEY) {
    throw new Error("BSCSCAN_API_KEY is required in .env to verify on BscScan.");
  }

  console.log(`Verifying VexiVault at ${record.address} on ${network.name}...`);
  try {
    await run("verify:verify", {
      address: record.address,
      constructorArguments: [record.operator],
    });
    console.log(`Verified: https://testnet.bscscan.com/address/${record.address}#code`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes("already verified")) {
      console.log(`Contract ${record.address} is already verified.`);
      return;
    }
    throw err;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
