# Vexi — Final Backend Audit & Delivery Report

**Date:** 2026-12-28  
**Scope:** Smart contracts (`contracts/`), Zama relayer & core service (`server/`), USSD/SMS webhooks, SQLite persistence, and automated test suite (`test/`). No UI built yet.

---

## 1. Phase-by-Phase Build Status

| Phase | Deliverables | Status |
| :--- | :--- | :--- |
| **Step 1: Research** | `docs/RESEARCH.md` — Verified live Zama BSC Testnet (`chainId: 97`) registry addresses, `@zama-fhe/sdk@3.10.0`, `@fhevm/solidity@0.11.1` gap, Africa's Talking USSD/SMS specs | **Done** |
| **Step 2: Design Review** | `docs/DESIGN_NOTES.md` — Pepper entropy/storage, on-chain vs off-chain matrix, public metadata leaks, relayer-assisted custody vs `linkOwner`, 2-step SMS PIN tradeoff | **Done** |
| **Phase 1: Smart Contract** | `contracts/VexiZamaConfig.sol`, `contracts/VexiVault.sol`, `hardhat.config.ts`, `scripts/deploy.ts`, `test/VexiVault.test.ts` | **Done** *(testnet deploy pending `tBNB`)* |
| **Phase 2: Core Backend** | `server/identity.ts`, `server/pin.ts`, `server/db.ts`, `server/zamaRelayer.ts`, `server/vaultService.ts`, unit + FHEVM integration tests | **Done** |
| **Phase 3: USSD & SMS** | `server/ussd.ts`, `server/sms.ts`, `server/app.ts`, `server/index.ts`, HTTP E2E + security tests | **Done** |
| **Final Audit & Hardening** | Security audit, demo/mock sweep, `npm audit`, 8 findings fixed, `README.md`, `docs/FINAL_REPORT.md` | **Done** |

---

## 2. Test Counts & Verification Results

- `npm run compile`: **PASS** (`evm target: cancun`, `viaIR: true`)
- `npm run typecheck` (`tsc --noEmit`): **PASS** (`0` errors)
- `npm audit --omit=dev`: **0 production vulnerabilities** (21 transitive dev-only in Hardhat v2 toolchain, 0 critical)
- `npm test` (`hardhat test`): **24 passing, 0 failing (`7s`)**

| Test Type | File | Count | Coverage |
| :--- | :--- | :---: | :--- |
| Smart Contract (FHEVM Mock) | `test/VexiVault.test.ts` | **8/8** | Deposits, pre-creation transfers, silent-zero insufficient funds, encrypted daily cap + UTC-day rollover, clear cap, freeze/unfreeze, ACL isolation + `linkOwner`, `syncOperatorAcl` rotation, access control & edge cases |
| Unit (Identity, PIN, Aliases) | `test/identity-pin.test.ts` | **5/5** | Nigerian/E.164 normalization, invalid phone errors, salted `phoneHash` + pepper validation, `scrypt` PIN hashing + constant-time verify, SQLite case-insensitive aliases |
| Unit (USSD & SMS Parsers) | `test/ussd-sms.test.ts` | **2/2** | Africa's Talking `*`-chains with `0` Back / `00` Cancel; deterministic SMS phrasings across casing/currency/memo |
| Service Integration & Security | `test/vaultService.integration.test.ts` | **5/5** | End-to-end FHE mock flows, zero plaintext balances in SQLite, 3-strike PIN lockout + recovery, locked vault + silent over-cap, eldercare whitelist + unknown alias + malformed phone, idempotency replay + concurrent same-vault sends |
| HTTP Webhook E2E & Security | `test/ussd-sms.test.ts` | **4/4** | Full USSD send/confirm/balance/cap/lock/unlock/cancel/expiry/dedup; 2-step SMS send, wrong-PIN retry, duplicate webhook dedup, prompt-injection & LLM pin-forgery defense, self-transfer block, webhook `401` auth + production fail-closed check |

---

## 3. Deployed Contract & Live Testnet Status

- **Dedicated Testnet Deployer/Operator Address:** `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` (private key & `VEXI_PHONE_PEPPER` stored only in gitignored `.env`).
- **Live Balance Checked (`bsc-testnet-dataseed.bnbchain.org`):** `0.0 tBNB`.
- **Deployment & Explorer Privacy Verification:** **Pending** faucet `tBNB` (see `BLOCKERS.md`).

---

## 4. Security Audit Findings Table

| ID | Severity | File:Line | Issue | Status |
| :--- | :--- | :--- | :--- | :--- |
| **AUD-01** | **HIGH** | `contracts/VexiVault.sol:158` | `transferConfidential` did not check recipient `uint64` balance overflow (`FHE.add(toBal, amount)` could wrap modulo `2^64`). | **Fixed** — added `noToOverflow = FHE.ge(FHE.add(toBal, amount), toBal)` to `ok` before `FHE.select`. |
| **AUD-02** | **HIGH** | `contracts/VexiVault.sol:92` | `depositConfidential` did not guard against `uint64` balance wraparound on large deposits. | **Fixed** — guarded with `FHE.select(FHE.ge(sum, current), sum, current)`. |
| **AUD-03** | **HIGH** | `contracts/VexiVault.sol:49` | Rotating `operator` via `setOperator()` left existing encrypted handles without ACL permission for the new operator. | **Fixed** — added `syncOperatorAcl(bytes32 phoneHash)` and verified rotation + decryption in `test/VexiVault.test.ts`. |
| **AUD-04** | **HIGH** | `server/app.ts:44` | Missing `VEXI_WEBHOOK_SECRET` silently allowed unauthenticated webhook POSTs even when `NODE_ENV=production`. | **Fixed** — `createVexiApp` now fails closed (throws) when `NODE_ENV=production` and `VEXI_WEBHOOK_SECRET` is unset. |
| **AUD-05** | **HIGH** | `server/ussd.ts:201` | Deleting completed USSD sessions immediately allowed replayed final USSD hops to re-trigger balance decryption or PIN checks. | **Fixed** — completed USSD sessions now cache their final `END` reply for 5 minutes (`state: "completed"`). |
| **AUD-06** | **HIGH** | `server/sms.ts:276` | SMS self-transfer (`Send 25 to <own number>`) created a pending PIN challenge instead of rejecting immediately. | **Fixed** — rejected immediately before creating a pending challenge. |
| **AUD-07** | **MEDIUM** | `server/app.ts:57` | Per-phone rate limiter keyed on raw unnormalized strings (`080...` vs `+234...` vs `234...`). | **Fixed** — rate limiter now normalizes to E.164 before bucketing. |
| **AUD-08** | **LOW** | `server/index.ts:16` | Hardcoded `127.0.0.1` bind prevented container/cloud ingress. | **Fixed** — binds to `process.env.HOST || "0.0.0.0"`. |

---

## 5. Honest Limitations (What Vexi Does NOT Protect Against)

1. **On-chain metadata:** BscScan observers still see `bytes32 phoneHash` pseudonyms, transaction frequency/timing, `frozen` boolean state, `lastSpendDay` UTC day index, and the relayer EOA address.
2. **Relayer custody for feature phones:** Because a basic USSD/SMS phone cannot hold an Ethereum private key, the `operator` key holds ACL decryption rights and submits transactions after off-chain PIN verification. Compromising both the server's `VEXI_PHONE_PEPPER` and `BSC_TESTNET_PRIVATE_KEY` would expose user mappings and balances.
3. **SS7 / cleartext SMS radio:** Plain SMS is not encrypted by GSM/telecom carriers and remains in the handset's Sent folder unless deleted.
4. **In-memory rate limiter & vault lock:** `rateBuckets` and `vaultLocks` live in Node process memory (single-instance safe; multi-replica production deployments should move them to Redis/Postgres advisory locks).

---

## 6. Unverified Items & Spec Deviations

- **Unverified:** Live BSC Testnet contract deployment, BscScan verification, and live `@zama-fhe/sdk` BSC Testnet relayer round-trip (blocked solely by `0.0 tBNB` on `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`).
- **Deviations from initial spec:**
  - Built `contracts/VexiZamaConfig.sol` instead of inheriting `ZamaEthereumConfig` directly, because `@fhevm/solidity@0.11.1` reverts with `ZamaProtocolUnsupported()` on Chain ID `97`.
  - Used Node's built-in `node:sqlite` (`DatabaseSync`) instead of `better-sqlite3` to avoid native C++ build friction on Windows while preserving a Postgres-compatible SQL schema.
  - Implemented 2-step SMS PIN challenge-response instead of inline PINs to eliminate prompt-injection bypasses and prevent PINs from sitting alongside payment commands.

---

## 7. How to Test Locally Yourself

```bash
cd c:\Users\HP\hack\vexi
npm run compile
npm run typecheck
npm test
```

Once `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` is funded with `tBNB`:
```bash
npm run deploy:bscTestnet
# Paste deployed address into VEXI_VAULT_ADDRESS in .env, then start server:
npm run start:server
```

Sample webhook commands (with `VEXI_WEBHOOK_SECRET=mysecret`):
```bash
# USSD initial dial
curl -X POST "http://localhost:4300/api/ussd?token=mysecret" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "sessionId=AT-1&phoneNumber=+2348031112222&text="

# SMS send (step 1: challenge)
curl -X POST "http://localhost:4300/api/sms?token=mysecret" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "id=MSG-1&from=+2348031112222&text=Send+25+to+Mama+for+rent"

# SMS confirm (step 2: 4-digit PIN)
curl -X POST "http://localhost:4300/api/sms?token=mysecret" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "id=MSG-2&from=+2348031112222&text=4321"
```

---

## 8. What You Still Need to Provide

1. **~0.05–0.1 `tBNB`** on BSC Testnet (Chain ID 97) sent to `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` (faucet: https://www.bnbchain.org/en/testnet-faucet).
2. *(Optional)* `BSCSCAN_API_KEY` for automated source verification on `testnet.bscscan.com`.
3. *(Optional)* `AI_API_KEY` if you want LLM fallback enabled for unconventional SMS phrasings.
4. *(Optional)* Africa's Talking sandbox account if you want to route real sandbox USSD/SMS callbacks to a public tunnel/host.

---

## 9. Recommendation for the UI Phase (Phase 4)

Build a **dual-screen Judge Demo & Privacy Proof web app** backed directly by `POST /api/ussd` and `POST /api/sms`:
- **Left Panel — Interactive Feature Phone:** Switch between a tactile **USSD Dialer (`*384*8394#`)** and **Plain SMS Inbox** so any judge can register, deposit, send to `"Mama"`, hit a daily cap, or text `LOCK` in 30 seconds.
- **Right Panel — Live Public BscScan Snooper View:** Displays the exact live BSC Testnet transaction hash, calldata, and `balanceOf(phoneHash)` ciphertext handle side-by-side — visually proving that **zero phone numbers, zero amounts, and zero balances** ever appear on BNB Smart Chain.
