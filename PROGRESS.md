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
- Added practical `README.md`. Ready for live BSC Testnet deploy once `tBNB` arrives, followed by Phase 4 UI design.
