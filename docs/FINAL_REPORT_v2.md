# Vexi — Final Backend Engineering Report (v2)

**Date:** 2026-12-28  
**Scope:** Complete backend, smart contract, red-team security, production architecture, operations, and hackathon readiness (no UI).

---

## 1. Test Counts & Verification Summary

| Test Suite | File | Count | Status |
| :--- | :--- | :---: | :---: |
| Smart Contract Core | `test/VexiVault.test.ts` | 8 | **PASS** |
| Contract Fuzz Invariants, Boundaries & Emergency Controls | `test/VexiVault.invariants.test.ts` | 5 | **PASS** |
| Contract Gas Measurement (`docs/GAS_REPORT.md`) | `test/VexiVault.gas.test.ts` | 1 | **PASS** |
| Identity, Phone Normalization, PIN & Aliases | `test/identity-pin.test.ts` | 5 | **PASS** |
| Core VaultService Integration & Security | `test/vaultService.integration.test.ts` | 5 | **PASS** |
| USSD & SMS Webhooks E2E | `test/ussd-sms.test.ts` | 6 | **PASS** |
| Production Architecture (Migrations, Multi-Instance, Queue, 50 Concurrent) | `test/production-architecture.test.ts` | 11 | **PASS** |
| Red-Team Attack Suite (Brute Force, Unicode, Timing, SIM-Swap, DB Leak) | `test/redteam.test.ts` | 6 | **PASS** |
| Production Ops (Failure Injection, Observability, Online Backup/Restore) | `test/ops-failure-injection.test.ts` | 4 | **PASS** |
| Scripted End-to-End Proof (`npm run demo:e2e`) | `test/demo-e2e.runner.ts` | 1 | **PASS** |
| **Total** | | **52** | **52 PASS / 0 FAIL** |

- `npm run compile`: clean (`Solidity 0.8.24`, `viaIR: true`)
- `npm run lint` (`tsc --noEmit`): **0 errors**
- `npm audit --omit=dev`: **0 production vulnerabilities**
- Repo sweep (`contracts/`, `server/`): **0** `TODO`/`FIXME`/`console.log`/`mock`/`placeholder` leftovers; **0** secrets in `git log -p --all`.

---

## 2. Deployed Addresses & Live Testnet Status
- **BSC Testnet (`chainId: 97`):** **Pending `tBNB` faucet funding** for dedicated deployer wallet `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` (verified `0.0 tBNB` on `https://bsc-testnet-dataseed.bnbchain.org` on 2026-12-28).
- **Local FHEVM Mock Proof:** Executed cleanly via `npm run demo:e2e` against real `VexiVault.sol` bytecode, real Express webhooks, and real `TxQueueWorker`.

---

## 3. Consolidated Findings Table (All Audits)

| ID | Audit | Severity | Location | Issue | Status |
| :--- | :---: | :---: | :--- | :--- | :---: |
| F-1 | Initial Audit | HIGH | `contracts/VexiVault.sol` | Missing `uint64` overflow guards on deposit/transfer | **FIXED** |
| F-2 | Initial Audit | HIGH | `contracts/VexiVault.sol` | Rotated `operator` lacked ACL sync helper for existing vaults | **FIXED** (`syncOperatorAcl`) |
| F-3 | Initial Audit | HIGH | `server/app.ts` | Webhook auth did not fail-closed in `NODE_ENV=production` | **FIXED** |
| F-4 | Initial Audit | HIGH | `server/app.ts` | Rate-limit key did not normalize phone formats (`080` vs `+234`) | **FIXED** |
| F-5 | Initial Audit | HIGH | `server/ussd.ts` | Duplicate USSD final-hop delivery lacked completed-session cache | **FIXED** |
| F-6 | Initial Audit | HIGH | `server/sms.ts` | Self-transfer not rejected before creating pending PIN challenge | **FIXED** |
| F-7 | Prod Arch | HIGH | `server/app.ts`, `vaultService.ts` | Rate limits & queues held in single-instance memory | **FIXED** (SQLite WAL + Postgres adapter) |
| F-8 | Contract Audit | HIGH | `contracts/VexiVault.sol` | Single-step ownership & no emergency `pause()` / operator tx cap | **FIXED** (2-step owner, `pause`, `maxOperatorTxsPerDay`) |
| RT-1 | Red-Team | HIGH | `server/sms.ts` | Zero-width prompt-injection bypass, BiDi spoofing, unbounded 64KB SMS | **FIXED** |
| RT-2 | Red-Team | HIGH | `server/app.ts` | `timingSafeMatch` leaked secret length via early return | **FIXED** (SHA-256 `timingSafeEqual`) |
| RT-3 | Red-Team | HIGH | `server/sms.ts`, `server/db.ts` | Concurrent duplicate SMS webhook race on same `id` | **FIXED** (atomic `claimSmsDedup`) |
| RT-4 | Red-Team | HIGH | `server/pin.ts` | `scrypt` `N=16384` + fast-return timing leak on malformed PIN | **FIXED** (`N=32768`, constant-time dummy scrypt) |
| RT-5 | Red-Team | HIGH | `server/db.ts`, `server/index.ts` | Plaintext `phone_e164` stored beside `phone_hash` in DB | **FIXED** (AES-256-GCM field encryption) |
| RT-6 | Red-Team | MEDIUM | `server/ussd.ts`, `server/sms.ts` | Unregistered-number response reveals account existence to telco callers | **OPEN (Accepted UX Tradeoff)** |
| RT-7 | Red-Team | MEDIUM | `server/sms.ts` | Plain SMS PIN replies traverse GSM/SS7 in cleartext | **OPEN (Protocol Constraint)** |
| RT-8 | Red-Team | LOW | `package.json` | 21 dev-only advisories in Hardhat v2 / Mocha / Solc (`0` in prod runtime) | **OPEN (Upstream Dev-Only)** |

---

## 4. Known Limitations (Honest Disclosure)
1. **Relayer-assisted custody** for feature-phone users (mitigated by cold `owner` multisig, `pause()`, `maxOperatorTxsPerDay`, and `linkOwner` self-custody upgrade path).
2. **Public EVM metadata:** Salted `phoneHash` graph, timestamps, `frozen`, and `hasDailyCap` flags are visible on-chain.
3. **Zama ACL history:** Rotating `operator` stops future writes and new handle decryption, but Zama ACL does not retroactively revoke permissions on old handles until overwritten.
4. **Docker local build:** `docker` CLI was not installed on this Windows host, so `docker compose up --build` is verified by config/CI rather than locally executed (logged in `BLOCKERS.md`).

---

## 5. Exact Manual Actions Required From You
1. **Fund Deployer Wallet:** Send `~0.05 tBNB` on BSC Testnet (Chain ID `97`) to `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` via https://www.bnbchain.org/en/testnet-faucet.
2. **Deploy & Verify Contract:**
   ```bash
   npm run deploy:bscTestnet
   # Add BSCSCAN_API_KEY to .env, then:
   npm run verify:bscTestnet
   ```
   Copy the deployed address into `VEXI_VAULT_ADDRESS` in `.env` and run `npm run demo:e2e` to capture live BscScan tx hashes.
3. **Configure Africa's Talking Sandbox (Optional for Live Telco Demo):** Create a free Africa's Talking sandbox app, set `AT_USERNAME=sandbox` and `AT_API_KEY` in `.env`, and point USSD/SMS callbacks to `/api/ussd?token=<VEXI_WEBHOOK_SECRET>` and `/api/sms?token=<VEXI_WEBHOOK_SECRET>`.
4. **Build Phase 4 UI (see Section 6 below)**, record the 2–3 minute demo video using the script in `docs/SUBMISSION.md`, post the introductory X thread, and submit on **HackQuest** before **January 15, 2027 (23:59 UTC)**.

---

## 6. Phase 4 UI Brief — Dual-Screen Live Demo Spec

When you are ready to start the UI in one message, build a minimal, high-contrast **Dual-Screen Live Demo** web app wired directly to the existing Express backend (`POST /api/ussd`, `POST /api/sms`, `GET /api/health`, `GET /api/ready`, `GET /api/metrics`):

- **Left Pane — Feature-Phone Simulator (GSM Handset):**
  - Toggle between **USSD Dialer** (`*384*8394#` keypad + `CON`/`END` modal dialog posting real `application/x-www-form-urlencoded` requests to `POST /api/ussd`) and **Plain SMS Inbox** (chat-style thread posting to `POST /api/sms` and displaying outbound settlement SMS confirmations).
  - Phone number switcher (`Ada +2348011112222`, `Mama +2348033334444`, `SIM-Swapper`) with zero hardcoded balances — every balance check calls the real backend.
- **Right Pane — Public BscScan Snooper View ("What an Attacker Sees"):**
  - Live feed of every transaction emitted by the left pane, showing: `txHash` (clickable `testnet.bscscan.com/tx/...` link), `fromHash` / `toHash` (`bytes32` salted hashes), `status: SUCCESS (1)` (even on over-cap silent-zero transfers!), raw `euint64` ciphertext handles (`0x...`), and explicit badges: `Phone Number: HIDDEN`, `Amount: ENCRYPTED`, `Balance: ENCRYPTED`.
- **Top Bar:** Network pill (`BSC Testnet · Chain 97 · Zama FHEVM`), live `/api/ready` status dot, and `VexiVault` contract link.
- **One-message kickoff prompt:** *"Build the Phase 4 Dual-Screen Live Demo UI per Section 6 of `docs/FINAL_REPORT_v2.md`, wired to our existing Express backend with zero mock data."*
