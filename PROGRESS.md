# Vexi — Build Progress

## Status Overview
- [x] **Step 1 — Research (`docs/RESEARCH.md`):** Verified Zama FHEVM live on **BNB Smart Chain Testnet (Chain ID 97)** (`zama-ai/protocol-registry/main/testnet.md`), `@zama-fhe/sdk@3.10.0`, and Africa's Talking USSD (`CON`/`END`, `*`-chained `text`, 5–10s hop timeout) + SMS webhook specs (no native HMAC header; secret callback token + rate-limiting mitigation).
- [x] **Step 2 — Critical Design Review (`docs/DESIGN_NOTES.md`):** Documented 256-bit pepper secrecy, on-chain vs off-chain guarantees, public on-chain metadata visibility, relayer-assisted decryption custody vs `linkOwner` self-custody, `owner`/`operator` separation, and 2-step SMS PIN challenge-response tradeoff.
- [x] **Phase 1 — Smart Contract (`contracts/`):** `VexiZamaConfig.sol` (Chain ID 97 + local 31337), `VexiVault.sol`, `scripts/deploy.ts`, and `test/VexiVault.test.ts` (**8/8 passing**).
- [x] **Phase 2 — Core Backend & Zama Relayer (`server/`):** `identity.ts`, `pin.ts`, `db.ts` (`node:sqlite`, zero plaintext balances), `zamaRelayer.ts` (`@zama-fhe/sdk@3.10.0`), `vaultService.ts` (PIN, freeze, rate limit, idempotency, per-vault lock, eldercare whitelist), and tests (**10/10 passing**).
- [x] **Phase 3 — USSD, SMS AI Agent & HTTP Webhook API (`server/`):**
  - `server/ussd.ts`: Full Africa's Talking `CON`/`END` state machine (`1. Send`, `2. Check Balance`, `3. Set Daily Cap`, `4. Lock / Unlock`), `*`-chain parser with `0` Back / `00` Cancel, mandatory confirmation screen before send, session TTL expiry, zero PIN echo/storage/logging.
  - `server/sms.ts`: Deterministic-first SMS parser (`Send`, `Balance`, `Cap`, `Lock`, `Unlock`, `Cancel`, 4-digit PIN reply) with strict Zod schema, prompt-injection rejection, optional LLM fallback guarded by the same Zod schema (cannot forge `pin_reply`), 2-step 2-minute PIN challenge-response, and `id`-based duplicate webhook deduplication.
  - `server/app.ts` & `server/index.ts`: Express HTTP API (`GET /api/health`, `POST /api/ussd`, `POST /api/sms`) with constant-time `VEXI_WEBHOOK_SECRET` verification (`?token=` or `x-vexi-webhook-secret`) and per-phone rate limiting.
  - `test/ussd-sms.test.ts`: **6/6 passing** (full HTTP E2E USSD & SMS flows on real Express + `VexiVault.sol` FHEVM mock, Back/Cancel, session expiry, prompt injection, LLM pin-forgery block, duplicate webhook dedup, webhook auth `401`, unknown sender).
- [ ] **BSC Testnet Live Deployment:** **Pending** `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` (`0.0 tBNB` as of last check; see `BLOCKERS.md`).

## Test Results (Phases 1–3)
- `npm run typecheck` (`tsc --noEmit`): **0 errors**
- `npm test` (`hardhat test`): **24 passing, 0 failing (`9s`)**
  - `test/VexiVault.test.ts`: **8/8**
  - `test/identity-pin.test.ts`: **5/5**
  - `test/vaultService.integration.test.ts`: **5/5**
  - `test/ussd-sms.test.ts`: **6/6**

## Deployed Addresses & Live Testnet Tx Hashes
- **BSC Testnet (`chainId: 97`):** _Pending `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`._

## What Prompt 4 Should Start With
1. Once `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` is funded with `tBNB`, run `npm run deploy:bscTestnet`, save `VEXI_VAULT_ADDRESS` in `.env`, verify source on `testnet.bscscan.com`, and execute 1 live USSD send + 1 live SMS send on BSC Testnet (recording tx hashes and confirming zero plaintext phone/amount on BscScan).
2. Run a full backend/contract pre-merge security review and write the practical `README.md`.
3. Coordinate UI design with the user before starting Phase 4 (dual-screen Feature-Phone USSD/SMS Dialer vs Public BscScan Snooper View).

## Final Backend Audit & Hardening (Completed 2026-12-28)
- Completed independent security audit (`docs/FINAL_REPORT.md`) — fixed 6 HIGH and 2 MEDIUM/LOW findings (`VexiVault.sol` uint64 overflow guards + `syncOperatorAcl`, `app.ts` production fail-closed webhook secret + E.164-normalized rate limits, `ussd.ts` completed-session replay cache, `sms.ts` early self-transfer block, `index.ts` `0.0.0.0` host bind).
- Verified `npm run compile`, `npm run typecheck` (`0` errors), `npm test` (**24/24 passing**), and `npm audit --omit=dev` (**0 prod vulnerabilities**).
- Added practical `README.md`.

## Production Architecture Hardening (Completed 2026-12-28)
- [x] **Operating Rules (`docs/OPERATING_RULES.md`):** Established non-looping, max-2-retry, no-mock-in-prod, human-style ruleset.
- [x] **Persistent Multi-Instance State & Versioned Migrations (`server/migrations.ts`, `server/db.ts`, `server/postgresStore.ts`):**
  - Replaced all in-memory rate-limit maps (`app.ts` and `vaultService.ts`) with atomic persistent `rate_limits` table queries (`BEGIN IMMEDIATE` on SQLite WAL + `busy_timeout = 5000`, transactional `pg.Pool` in `PostgresStore`).
  - Added versioned, repeatable `schema_migrations` (`001_initial_schema`, `002_rate_limits_and_tx_queue`), tested on both fresh DBs and legacy Phase-3 DBs.
  - Kept Redis out (documented rationale in `docs/DESIGN_NOTES.md` Section 7).
- [x] **Async USSD-to-SMS Settlement & Relayer Tx Queue (`server/txQueue.ts`, `server/smsNotifier.ts`, `server/ussd.ts`, `server/zamaRelayer.ts`):**
  - USSD `Send`, `Set Daily Cap`, `Lock`, and `Unlock` validate PIN/guardrails synchronously (<50ms), enqueue an idempotent `tx_queue` job, return `END Processing... You will receive an SMS confirmation shortly.` immediately (preventing Africa's Talking 5–10s USSD hop timeouts), execute on-chain in the background, clear `amount_units` and `notify_phone` upon completion, and send confirmation SMS via Africa's Talking Messaging API.
  - `TxQueueWorker` provides monotonic nonce allocation, +20% gas limit & gas price safety margin, exponential backoff retry, +25% gas-bump stuck-transaction replacement on the same nonce, and crash/restart recovery for in-flight `submitted` jobs.
- [x] **Startup Config, Structured Logging, Readiness & Graceful Shutdown (`server/config.ts`, `server/logger.ts`, `server/app.ts`, `server/index.ts`, `.env.example`):**
  - Zod `loadConfig()` fails fast on missing/invalid env vars.
  - JSON `createLogger()` automatically redacts PINs, phone numbers, secrets, and amounts.
  - Added `GET /api/ready` (DB ping, migration count, queue stats, `503` during shutdown) and `SIGINT`/`SIGTERM` graceful shutdown.
- [x] **Test Results:**
  - `npm run typecheck`: **0 errors**
  - `npm test`: **35 passing, 0 failing** (`test/production-architecture.test.ts`: **11/11**, plus all 24 existing tests).
- **Deviations from Spec:**
  - Used SQLite WAL locally + `PostgresStore` (`pg.Pool`) for production rather than adding Redis (justified in `docs/DESIGN_NOTES.md`).
  - Transient `amount_units` is stored in `tx_queue` only while a job is `pending`/`submitted` for retry/replacement safety, and immediately nulled out on `confirmed` or `failed`.

## Smart Contract Hardening, Invariants & Gas Audit (Completed 2026-12-28)
- [x] **Access Control, Immutability & Emergency Recovery (`contracts/VexiVault.sol`, `docs/DESIGN_NOTES.md` Section 8):**
  - Decided and documented **immutable** contract design (no proxy storage-collision or admin upgrade rug-pull risk).
  - Upgraded ownership to **2-step handoff** (`transferOwnership` -> `pendingOwner` -> `acceptOwnership`).
  - Added `owner`-only emergency recovery controls for a compromised hot `operator` key: `pause()` / `unpause()`, `emergencyFreezeVault(phoneHash, bool)`, and an on-chain `setMaxOperatorTxsPerDay(uint32)` daily value-moving tx circuit breaker (packed into existing storage slots with zero extra `SLOAD`s).
  - Kept `syncOperatorAcl` callable while paused so a newly rotated operator can sync ACL before `unpause()`.
- [x] **FHE Gas Optimization & Gas Report (`docs/GAS_REPORT.md`, `test/VexiVault.gas.test.ts`):**
  - Eliminated 1–2 redundant `FHE.add` calls in `transferConfidential` by reusing `candidateToBal` and `candidateSpent` via `FHE.select`.
  - Measured every contract function on the FHEVM mock: warm uncapped transfer = `416,463` gas (success & silent-zero identical); warm capped transfer = `478,903` gas (success & silent-zero identical).
- [x] **Property, Fuzz, Boundary & Observable-Leak Tests (`test/VexiVault.invariants.test.ts`):**
  - 50-op deterministic fuzz sequence proving exact total supply conservation, zero overflow/underflow, and frozen vault enforcement.
  - `uint64` overflow protection on both deposit and transfer.
  - Daily-cap boundaries: exact UTC midnight rollover, multiple transfers summing to exact cap, and mid-window cap lowering.
  - Observable-leak parity: identical event count, identical `Transferred(fromHash, toHash, today)` log topics/data, and exact gas equality between valid transfer, insufficient-funds silent-zero, and over-cap silent-zero.
- [x] **Safe Idempotent Deployment & Verification (`scripts/deploy.ts`, `scripts/verify.ts`):**
  - Checks chainId, minimum native balance (`0.005 tBNB`), and existing `deployments/<network>.json` bytecode before deploying; writes deployment artifacts and provides `npm run verify:bscTestnet`.
- [x] **Test Results:**
  - `npm run compile`: clean (`Solidity 0.8.24`, `viaIR: true`)
  - `npm run typecheck`: **0 errors**
  - `npm test`: **41 passing, 0 failing** (`VexiVault.test.ts`: 8/8, `VexiVault.invariants.test.ts`: 5/5, `VexiVault.gas.test.ts`: 1/1, `identity-pin.test.ts`: 5/5, `vaultService.integration.test.ts`: 5/5, `ussd-sms.test.ts`: 6/6, `production-architecture.test.ts`: 11/11).
- [ ] **BSC Testnet Live Deployment:** Still pending `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` (`0.0 tBNB` verified 2026-12-28; see `BLOCKERS.md`).

## Red-Team Security Audit & Threat Model (Completed 2026-12-28)
- [x] **Threat Model & Secret Rotation Runbook (`docs/THREAT_MODEL.md`):** Documented all 5 protected assets, all 7 threat actors (SIM-swapper, malicious DB insider, compromised relayer key, network observer, phone enumerator, spammer, rogue merchant) with honest residual risk, empirical `scrypt` cost (`132.75 ms/guess`), git-history secret scan (`0` secrets), supply-chain audit (`0` prod vulnerabilities; 21 dev-only Hardhat v2 advisories), and versioned pepper/relayer/webhook rotation procedures.
- [x] **Fixed 5 HIGH Findings (Verified Failing Before -> Passing After in `test/redteam.test.ts`):**
  - **RT-1:** Blocked zero-width prompt-injection bypasses (`\u200B`), BiDi override spoofing (`\u202E`), and oversized SMS payloads (`MAX_SMS_LENGTH = 500`) in `server/sms.ts`.
  - **RT-2:** Fixed `timingSafeMatch` length timing leak in `server/app.ts` using constant-time SHA-256 comparison.
  - **RT-3:** Added atomic `claimSmsDedup` (`BEGIN IMMEDIATE`) in `server/db.ts` & `server/sms.ts` to eliminate concurrent duplicate SMS webhook races.
  - **RT-4:** Hardened PIN hashing in `server/pin.ts` to `scrypt(N=32768, r=8, p=1)` (~133 ms/guess) with constant-time dummy scrypt on malformed PINs.
  - **RT-5:** Added AES-256-GCM at-rest encryption for `phone_e164` and `target_phone_e164` in `server/db.ts` (wired in `server/index.ts`), verified raw SQLite files contain zero plaintext phone numbers.
- [x] **Test Results:**
  - `npm run typecheck`: **0 errors**
  - `npm test`: **47 passing, 0 failing** (including **6/6** in `test/redteam.test.ts`).

## Production Ops, Failure Injection, Load Testing & Runbook (Completed 2026-12-28)
- [x] **Failure Injection & Backup/Restore Tests (`test/ops-failure-injection.test.ts`):** Verified RPC down (transient recovery + permanent failure SMS, never silent), slow RPC (USSD responds `<50ms`), stuck/dropped tx gas-bump replacement, Zama relayer unavailable, SQLite `busy_timeout` lock contention, webhook retries, mid-tx crash recovery, and online `VACUUM INTO` + SHA-256 backup/restore (`scripts/backupDb.ts`).
- [x] **Load Test (`scripts/loadTest.ts`, `docs/FAILURE_AND_LOAD_REPORT.md`):** Measured 200 concurrent USSD menu hops (`40.3 req/s`, `p95 = 941.6 ms`), 200 SMS bursts (`60.2 req/s`, `p95 = 901.9 ms`), and 30 concurrent PIN confirmations + async enqueues (`4.7 req/s`, `p95 = 2235 ms`, `30/30` confirmed). Documented `scryptSync(N=32768)` CPU bound and single-operator nonce bound honestly.
- [x] **Observability (`server/metrics.ts`, `server/app.ts`, `server/txQueue.ts`):** Added `GET /api/metrics` (JSON + `?format=prom`), request/rate-limit/lockout/tx/latency metrics, `x-request-id` correlation IDs across all logs, and automated log-hygiene verification (zero PINs, plaintext phones, or amounts).
- [x] **Operations, CI & Runbook (`Dockerfile`, `.dockerignore`, `docker-compose.yml`, `.github/workflows/ci.yml`, `docs/RUNBOOK.md`):** Added containerized app + Postgres 16 stack, GitHub Actions CI (`compile`, `lint`, `test`, `npm audit --omit=dev`), and full incident/rotation/backup runbook. *(Note: Docker CLI is not installed on this Windows host, so `docker compose up --build` could not be executed locally — logged in `BLOCKERS.md`.)*
- [x] **Test Results:**
  - `npm run lint` (`tsc --noEmit`): **0 errors**
  - `npm test`: **51 passing, 0 failing** (including **4/4** in `test/ops-failure-injection.test.ts`).

## Final Backend Freeze & Hackathon Readiness (Completed 2026-12-28)
- [x] **Hackathon Research & Mapping (`docs/HACKATHON.md`):** Researched BNB Chain Privacy Hackathon (HackQuest, Dec 15, 2026 – Jan 15, 2027, \$65k pool), Zama Track (\$10k cUSDT, Season 6), and AnomaPay Track (\$10k); mapped Vexi honestly against every criterion.
- [x] **Scripted E2E Proof (`scripts/demo-e2e.ts`, `test/demo-e2e.runner.ts`, `npm run demo:e2e`):** Runs real contract + real HTTP webhook proof (receive before signup, async USSD send, SMS send, balance check, over-cap silent zero-transfer, SIM-swap containment via `LOCK`, and public explorer observer view showing zero phone numbers/amounts). Automatically detects funded BSC Testnet vs. local FHEVM mock.
- [x] **Documentation & Submission Package (`README.md`, `docs/SUBMISSION.md`, `docs/FINAL_REPORT_v2.md`):** Spec-vs-reality audited README with Mermaid architecture & honest privacy/trust table, complete HackQuest submission text + 2:30 video script + Judge Q&A sheet, consolidated findings across all audits, and Phase 4 Dual-Screen Live Demo UI brief.
- [x] **Final Verification & Release Tag (`v1.0.0-backend`):** `npm run demo:e2e`, `npm run lint` (`0` errors), `npm test` (**52/52 passing**), `npm audit --omit=dev` (`0` prod vulnerabilities), repo sweep (`0` leftovers/secrets).

## Live BSC Testnet Deployment & Zama FHEVM On-Chain Proof (Completed 2026-12-31)
- [x] **Deployed `VexiVault.sol` to BNB Smart Chain Testnet (Chain ID 97):**
  - **Contract Address:** [`0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394`](https://testnet.bscscan.com/address/0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394) (`deployments/bscTestnet.json`)
  - **Deploy Tx:** [`0x6ad3de24cbaf58430c4c11dde2f2de1a43dd4412b47c8e1dd7b3e2c60b08bf31`](https://testnet.bscscan.com/tx/0x6ad3de24cbaf58430c4c11dde2f2de1a43dd4412b47c8e1dd7b3e2c60b08bf31)
- [x] **Live Zama FHEVM Transactions Verified on BSC Testnet (`scripts/liveBscProof.ts`):**
  1. **Deposit `100 cUSDT` (Ada):** [`0x0f85bab14bd4f6d181dd8b15cb0fdf4fcd7e57023bf0033df8527cd3c3e96085`](https://testnet.bscscan.com/tx/0x0f85bab14bd4f6d181dd8b15cb0fdf4fcd7e57023bf0033df8527cd3c3e96085)
  2. **Confidential Transfer `25 cUSDT` (Ada -> Mama, pre-creation):** [`0x8fd28c417f0a10a9f333637a4f5fb904fcfed220c077a81a247749cce95bce49`](https://testnet.bscscan.com/tx/0x8fd28c417f0a10a9f333637a4f5fb904fcfed220c077a81a247749cce95bce49)
  3. **Set Encrypted Daily Cap `50 cUSDT/day`:** [`0x9a0cbbf92b599caff155f19c6465a66adf6e0f111003892b5577b4ea2f7e171d`](https://testnet.bscscan.com/tx/0x9a0cbbf92b599caff155f19c6465a66adf6e0f111003892b5577b4ea2f7e171d)
  4. **Over-Cap Silent Zero-Transfer `40 cUSDT` (`status=1`, 0 moved):** [`0x57b6d80ec7bd56c6fb74189f0c550ff01eb8b6c86dfddf20e988e7f0fd8d564a`](https://testnet.bscscan.com/tx/0x57b6d80ec7bd56c6fb74189f0c550ff01eb8b6c86dfddf20e988e7f0fd8d564a)
  5. **Vault `LOCK` Kill-Switch (`frozen=true`):** [`0x243ea5168e5df673326046726d875e1b7a17e0d3cd7ad6fd77ae289f81e36e38`](https://testnet.bscscan.com/tx/0x243ea5168e5df673326046726d875e1b7a17e0d3cd7ad6fd77ae289f81e36e38)
  - **Observed on-chain `balanceOf` handles:** `0x86d59a3a45111772551a5cca415d08335e95f74d4bff00000000000000610500` (Ada) and `0x78a1650900286216e9bff43f1d925452f0be56ab4eff00000000000000610500` (Mama) — zero plaintext phones, amounts, or balances visible on BscScan.

## Next Step (User Action / Phase 4 Hosting)
1. Optional: Add `BSCSCAN_API_KEY` to `.env` and run `npm run verify:bscTestnet`.
2. Deploy backend (`Dockerfile` + Neon Postgres) and `web/` (Vercel) pointed at `0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394`, then complete Issues `#4` & `#5`.
