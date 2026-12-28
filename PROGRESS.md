# Vexi — Build Progress

## Status Overview
- [x] **Step 1 — Research (`docs/RESEARCH.md`):** Verified Zama FHEVM live on **BNB Smart Chain Testnet (Chain ID 97)** via `zama-ai/protocol-registry/main/testnet.md`. Confirmed shared testnet relayer (`https://relayer.testnet.zama.org`) requires no API key, `@zama-fhe/sdk@3.10.0` exports `bscTestnet`, and fixed the `ZamaEthereumConfig` Chain ID 97 gap via `contracts/VexiZamaConfig.sol`.
- [x] **Step 2 — Critical Design Review (`docs/DESIGN_NOTES.md`):** Documented 256-bit pepper secrecy, on-chain vs off-chain guarantees, public on-chain metadata visibility, relayer-assisted decryption custody vs optional `linkOwner` self-custody, and `owner`/`operator` separation.
- [x] **Phase 1 — Smart Contract (`contracts/`):** Implemented `VexiZamaConfig.sol`, `VexiVault.sol`, `scripts/deploy.ts`, and `test/VexiVault.test.ts` (**8/8 passing** in local FHEVM mock).
- [x] **Phase 2 — Core Backend & Zama Relayer (`server/`):**
  - `server/identity.ts`: Nigerian (`080`/`081`/`070`/`090`/`091`, `234...`, `+234...`) & E.164 normalization with `InvalidPhoneError` and salted `keccak256(pepper || phone)` using `VEXI_PHONE_PEPPER`.
  - `server/pin.ts`: `scrypt` per-user random salt PIN hashing, `crypto.timingSafeEqual` verification, 3-strike 15-minute lockout.
  - `server/db.ts`: SQLite persistence (`node:sqlite`, Postgres-compatible schema) for users, per-user aliases, eldercare whitelist, USSD sessions, and tx-hash audit log (**zero plaintext balances or amounts persisted**).
  - `server/zamaRelayer.ts`: Production `ZamaBscRelayer` wired to `@zama-fhe/sdk@3.10.0` (`bscTestnet`, `node()`, `createConfig({ chains: [bscTestnet], signer, relayers })`, `sdk.encrypt`, `sdk.decryption.decryptValues`) + clean `VaultRelayer` interface.
  - `server/vaultService.ts`: Full `registerUser`, `deposit`, `send`, `checkBalance`, `setDailyCap`, `lockVault`, `unlockVault`, `setAlias`, `resolveRecipient`, and eldercare whitelist (`setWhitelistMode`, `addTrustedContact`, `removeTrustedContact`) with PIN auth, freeze guard, rate limiter, idempotency replay guard, and per-vault async concurrency mutex.
- [ ] **BSC Testnet Live Deployment:** **Pending** — checked `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` live on `bsc-testnet-dataseed.bnbchain.org` (`0.0 tBNB`). See `BLOCKERS.md`.

## Test Results (Phase 1 + Phase 2)
- `npx tsc --noEmit`: **0 errors** across `hardhat.config.ts`, `scripts/`, `server/`, `test/`.
- `npm test` (`hardhat test`): **18 passing, 0 failing (`13s`)**:
  - `test/VexiVault.test.ts` — **8/8 passing** (deposits, pre-creation transfer, silent-zero insufficient balance, encrypted daily cap + UTC-day reset, clear cap, freeze/unfreeze, ACL + `linkOwner`, access control & edge cases).
  - `test/identity-pin.test.ts` — **5/5 passing** (Nigerian & E.164 normalization, malformed phone rejection, salted `phoneHash` & pepper validation, `scrypt` PIN hashing & constant-time verify, SQLite case-insensitive alias resolution).
  - `test/vaultService.integration.test.ts` — **5/5 passing** against real `VexiVault.sol` in local FHEVM mock (full register→deposit→alias→send→decrypt→zero-plaintext-DB flow, 3-strike PIN lockout & recovery, locked vault + silent over-cap, eldercare whitelist + unknown alias + malformed phone, idempotency replay + concurrent same-vault send serialization).

## Deployed Addresses & Live Testnet Tx Hashes
- **BSC Testnet (`chainId: 97`):** _Pending `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`._

## Deviations / Engineering Notes
- Used Node's built-in `node:sqlite` (`DatabaseSync`) instead of `better-sqlite3` to avoid native C++ build friction on Windows while keeping standard SQL tables ready for Postgres.
- In `@zama-fhe/sdk@3.10.0`, `createConfig` from `@zama-fhe/sdk/ethers` takes `{ chains, signer, relayers }` directly (passing both `provider` and `signer` is disallowed by `ZamaConfigEthers`).

## What Prompt 3 Should Start With
1. Re-check `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` on BSC Testnet — if funded with `tBNB`, run `npm run deploy:bscTestnet`, record `VEXI_VAULT_ADDRESS`, verify on `testnet.bscscan.com`, and run one live end-to-end encrypted transfer confirming zero plaintext phone/amount on BscScan.
2. Build **Phase 3 (USSD + Plain-SMS AI Agent & HTTP API in `server/`)**:
   - `server/ussd.ts`: Real Africa's Talking `POST /api/ussd` `CON`/`END` multi-step session state machine (`*384*8394#`: Send cUSDT, Check Balance, Set Daily Cap, Lock/Unlock Vault, Save Alias).
   - `server/sms.ts`: Plain-language SMS intent parser (`"Send 25 to Mama"`, `"Balance"`, `"Cap 50"`, `"LOCK"`) with strict Zod schema validation, deterministic offline parser, and optional LLM mode.
   - `server/app.ts` / `server/index.ts`: Express HTTP server wiring `/api/ussd`, `/api/sms`, `/api/health`, `/api/vault/*` (still NO UI!) + full HTTP integration & negative security tests.
