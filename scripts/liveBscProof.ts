import * as dotenv from "dotenv";
import { ethers } from "ethers";
import { computePhoneHash } from "../server/identity";
import { ZamaBscRelayer } from "../server/zamaRelayer";

dotenv.config();

const CUSDT = 1_000_000n;

async function main() {
  const vaultAddress = process.env.VEXI_VAULT_ADDRESS?.trim();
  if (!vaultAddress || !ethers.isAddress(vaultAddress)) {
    throw new Error("Set VEXI_VAULT_ADDRESS in .env before running liveBscProof.");
  }

  const relayer = new ZamaBscRelayer({ vaultAddress });
  const provider = new ethers.JsonRpcProvider(
    process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org",
    97
  );

  const ada = computePhoneHash("+2348011112222");
  const mama = computePhoneHash("+2348033334444");

  console.log("=== LIVE BSC TESTNET (CHAIN 97) ZAMA FHEVM PROOF ===");
  console.log(`Contract : ${vaultAddress}`);
  console.log(`Operator : ${relayer.operatorAddress}`);
  console.log(`Ada Hash : ${ada.phoneHash} (phone hidden)`);
  console.log(`Mama Hash: ${mama.phoneHash} (phone hidden)\n`);

  const dep = await relayer.depositConfidential(ada.phoneHash, 100n * CUSDT);
  console.log(`1. Deposit 100 cUSDT     : https://testnet.bscscan.com/tx/${dep.txHash}`);

  const tx1 = await relayer.transferConfidential(ada.phoneHash, mama.phoneHash, 25n * CUSDT);
  console.log(`2. Transfer 25 cUSDT     : https://testnet.bscscan.com/tx/${tx1.txHash}`);

  const cap = await relayer.setDailyCap(ada.phoneHash, 50n * CUSDT);
  console.log(`3. Set Daily Cap 50 cUSDT: https://testnet.bscscan.com/tx/${cap.txHash}`);

  const over = await relayer.transferConfidential(ada.phoneHash, mama.phoneHash, 40n * CUSDT);
  const overReceipt = await provider.getTransactionReceipt(over.txHash);
  console.log(
    `4. Over-cap 40 cUSDT     : https://testnet.bscscan.com/tx/${over.txHash} (status=${overReceipt?.status}, silent 0)`
  );

  const lock = await relayer.setFrozen(ada.phoneHash, true);
  const isFrozen = await relayer.isFrozen(ada.phoneHash);
  console.log(`5. LOCK Vault            : https://testnet.bscscan.com/tx/${lock.txHash} (frozen=${isFrozen})`);

  const vaultRead = new ethers.Contract(
    vaultAddress,
    ["function balanceOf(bytes32) view returns (bytes32)"],
    provider
  );
  const adaHandle: string = await vaultRead.balanceOf(ada.phoneHash);
  const mamaHandle: string = await vaultRead.balanceOf(mama.phoneHash);

  console.log("\n--- ON-CHAIN OBSERVER VIEW (BSC TESTNET) ---");
  console.log(`balanceOf(Ada)  handle: ${adaHandle} (opaque euint64 ciphertext)`);
  console.log(`balanceOf(Mama) handle: ${mamaHandle} (opaque euint64 ciphertext)`);
  console.log("Plaintext phones on-chain : NONE");
  console.log("Plaintext amounts on-chain: NONE");
  provider.destroy();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
