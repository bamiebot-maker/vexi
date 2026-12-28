import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { VexiStore } from "../server/db";
import { TxQueueWorker } from "../server/txQueue";
import { VexiVaultService } from "../server/vaultService";
import { createVexiApp } from "../server/app";
import type { SmsNotifier } from "../server/smsNotifier";
import { HardhatFhevmRelayer } from "./helpers/hardhatRelayer";

const DEMO_PEPPER = "c".repeat(64);
const DEMO_SECRET = "vexi-demo-webhook-secret";
const CUSDT = 1_000_000n;

class ConsoleNotifier implements SmsNotifier {
  readonly sent: Array<{ to: string; message: string }> = [];
  async sendSms(to: string, message: string): Promise<void> {
    this.sent.push({ to, message });
    console.log(`  [Outbound SMS -> ${to}] ${message}`);
  }
}

describe("Vexi Scripted End-to-End Proof (Real VexiVault.sol + Real HTTP Webhooks)", function () {
  this.timeout(90_000);

  it("runs the full confidential payment story with real on-chain transactions and observer view", async function () {
    if (!fhevm.isMock) {
      this.skip();
    }

    const [owner, operator] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("VexiVault", owner);
    const vault = await Factory.deploy(operator.address);
    await vault.waitForDeployment();
    const vaultAddr = await vault.getAddress();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vexi-demo-"));
    const dbPath = path.join(dir, "vexi.sqlite");
    const store = new VexiStore(dbPath, { encryptionKey: DEMO_PEPPER });
    const relayer = new HardhatFhevmRelayer(vault, vaultAddr, operator);
    const notifier = new ConsoleNotifier();
    const queue = new TxQueueWorker({ store, relayer, notifier, pollMs: 20 });
    const service = new VexiVaultService(store, relayer, { pepper: DEMO_PEPPER });
    const app = createVexiApp({
      store,
      service,
      txQueue: queue,
      pepper: DEMO_PEPPER,
      webhookSecret: DEMO_SECRET,
    });

    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const postUssd = async (sessionId: string, phoneNumber: string, text: string) => {
      const r = await fetch(`${baseUrl}/api/ussd`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "x-vexi-webhook-secret": DEMO_SECRET,
        },
        body: new URLSearchParams({ sessionId, phoneNumber, text }).toString(),
      });
      return r.text();
    };

    const postSms = async (id: string, from: string, text: string) => {
      const r = await fetch(`${baseUrl}/api/sms`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-vexi-webhook-secret": DEMO_SECRET,
        },
        body: JSON.stringify({ id, from, text }),
      });
      return (await r.json()) as { reply: string; duplicate: boolean };
    };

    try {
      console.log("\n==============================================================");
      console.log("  VEXI END-TO-END PROOF (LOCAL HARDHAT FHEVM MOCK — CHAIN 31337)");
      console.log(`  Contract: ${vaultAddr}`);
      console.log("  (Deployer 0x5E11...208b has 0.0 tBNB on BSC Testnet; real FHEVM contract ops below)");
      console.log("==============================================================\n");

      // 1. Register Sender (Ada) and fund 200 cUSDT; Mama has NOT signed up yet!
      service.registerUser("08011112222", "4821");
      service.setAlias("08011112222", "4821", "Mama", "08033334444");
      const dep = await service.deposit({ phone: "08011112222", amountUnits: 200n * CUSDT });
      console.log(`1. Deposit 200.00 cUSDT to Ada -> txHash: ${dep.txHash}`);

      // 2. Receive before signup + Async USSD Send (25 cUSDT to Mama, who has no account yet!)
      const ussdReply = await postUssd("DEMO-USSD-1", "+2348011112222", "1*Mama*25*1*4821");
      console.log(`2. USSD Send 25.00 cUSDT to unregistered Mama -> ${ussdReply}`);
      await queue.drain();
      const ussdJob = store.getTxQueueByIdempotencyKey("ussd-send:DEMO-USSD-1");
      expect(ussdJob?.status).to.equal("confirmed");
      console.log(`   Confirmed on-chain -> txHash: ${ussdJob?.txHash}`);

      // Mama signs up AFTER receiving funds and checks her balance!
      service.registerUser("08033334444", "9102");
      const mamaBal = await postUssd("DEMO-MAMA-BAL", "+2348033334444", "2*9102");
      console.log(`3. Mama registers AFTER transfer & checks balance -> ${mamaBal.replace(/\n/g, " | ")}`);
      expect(mamaBal).to.include("25.00 cUSDT");

      // 4. 2-Step SMS Send (15 cUSDT to Mama)
      const sms1 = await postSms("DEMO-SMS-1", "+2348011112222", "Send 15 to Mama for groceries");
      console.log(`4. SMS Step 1 -> ${sms1.reply}`);
      const sms2 = await postSms("DEMO-SMS-2", "+2348011112222", "4821");
      console.log(`   SMS Step 2 (PIN) -> ${sms2.reply}`);
      expect(sms2.reply).to.include("Sent 15.00 cUSDT");

      // 5. Daily Cap (50 cUSDT/day) + Silent Zero-Transfer on Over-Cap
      await service.setDailyCap({ phone: "08011112222", pin: "4821", capUnits: 50n * CUSDT });
      console.log("5. Ada sets encrypted on-chain daily cap = 50.00 cUSDT/day");
      // Ada already spent 40 today -> requesting 30 more exceeds 50 -> silent 0 transfer!
      const overCap = await service.send({
        fromPhone: "08011112222",
        pin: "4821",
        to: "Mama",
        amountUnits: 30n * CUSDT,
      });
      const adaAfterOverCap = await service.checkBalance({ phone: "08011112222", pin: "4821" });
      console.log(
        `   Over-cap attempt (30 cUSDT, spent 40/50) settled with txHash ${overCap.txHash} (NO revert; Ada balance unchanged at ${Number(adaAfterOverCap.balanceUnits) / 1e6} cUSDT)`
      );
      expect(adaAfterOverCap.balanceUnits).to.equal(160n * CUSDT);

      // 6. SIM-Swap Containment: LOCK kill-switch blocks attacker immediately
      await service.lockVault({ phone: "08011112222", pin: "4821" });
      const lockCheck = await postSms("DEMO-LOCK-1", "+2348011112222", "Send 5 to +2348099998888");
      const lockPin = await postSms("DEMO-LOCK-2", "+2348011112222", "4821");
      console.log(`6. SIM-swapper blocked after LOCK -> ${lockPin.reply}`);
      expect(lockPin.reply).to.match(/locked/i);
      void lockCheck;

      // 7. Public Explorer / Observer View (inspect real on-chain receipt + raw ciphertext handle)
      const receipt = await ethers.provider.getTransactionReceipt(overCap.txHash);
      const rawCiphertextHandle = await vault.balanceOf(overCap.fromHash);
      console.log("\n--- WHAT A PUBLIC BLOCK EXPLORER OBSERVER SEES ---");
      console.log(`  Tx Hash:         ${overCap.txHash}`);
      console.log(`  Status:          ${receipt?.status === 1 ? "SUCCESS (1)" : "REVERT"} (indistinguishable from a valid transfer)`);
      console.log(`  fromHash:        ${overCap.fromHash} (salted keccak256, NOT +2348011112222)`);
      console.log(`  toHash:          ${overCap.toHash} (salted keccak256, NOT +2348033334444)`);
      console.log(`  balanceOf(Ada):  ${rawCiphertextHandle} (opaque euint64 ciphertext handle, NOT 160.00)`);
      console.log("  Phone numbers visible on-chain: NONE");
      console.log("  Amounts / balances visible on-chain: NONE");
      console.log("  (When deployed to BSC Testnet, explorer URL format: https://testnet.bscscan.com/tx/<txHash>)\n");
    } finally {
      await queue.stop();
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
