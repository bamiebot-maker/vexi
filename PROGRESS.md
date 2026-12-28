# Vexi — Build Progress

## Status Overview
- [x] **Step 1 — Research (`docs/RESEARCH.md`):** Verified Zama FHEVM live on **BNB Smart Chain Testnet (Chain ID 97)** via `zama-ai/protocol-registry/main/testnet.md` (ACL, Executor, KMS Verifier, Input Verifier, HCU Limit, cUSDCMock). Confirmed shared testnet relayer requires no API key, `@zama-fhe/sdk@3.10.0` exports `bscTestnet`, and caught the `ZamaEthereumConfig` Chain ID 97 revert gap in `@fhevm/solidity@0.11.1`.
- [x] **Step 2 — Critical Design Review (`docs/DESIGN_NOTES.md`):** Documented 256-bit pepper storage & rainbow-table trade-offs, explicit on-chain vs off-chain security matrix (PIN is off-chain), on-chain metadata visibility, relayer-assisted decryption custody vs optional `linkOwner` self-custody, and `owner`/`operator` key separation.
- [x] **Step 3 — Phase 1 Smart Contract & Tests:**
  - Scaffolded Hardhat v2 + `@fhevm/hardhat-plugin@0.4.2` + `@fhevm/solidity@0.11.1` (`viaIR: true`, `evmVersion: cancun`, `bscTestnet` Chain ID 97).
  - Implemented `contracts/VexiZamaConfig.sol` (official BSC Testnet host addresses on Chain ID 97 + local mock on 31337).
  - Implemented `contracts/VexiVault.sol` (confidential `depositConfidential`, `transferConfidential` with `FHE.select` silent-zero on insufficient balance or over-daily-cap, UTC-day daily window reset, `setDailyCap`/`clearDailyCap`, `setFrozen` kill-switch, `linkOwner` self-custody ACL grant, `owner`/`operator` role separation).
  - Implemented and passed `test/VexiVault.test.ts` (**8/8 passing** in local FHEVM mock).
  - Generated dedicated testnet keypair in gitignored `.env` (`0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`) and recorded faucet request in `BLOCKERS.md`.
- [ ] **BSC Testnet Live Deployment:** **Pending** `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` (see `BLOCKERS.md`).

## Test Results (Phase 1)
- `npm run compile` (`hardhat compile`): **0 errors** (8 Solidity files compiled cleanly, `evm target: cancun`, `viaIR: true`).
- `npm test` (`hardhat test`, local FHEVM mock): **8 passing, 0 failing** (`2s`):
  1. `deposits encrypted cUSDT and accumulates across multiple deposits`
  2. `transfers confidentially to an uninitialized pre-creation recipient vault`
  3. `performs a silent zero-transfer on insufficient funds without reverting`
  4. `enforces encrypted daily spending cap with silent zero-transfer and resets next UTC day`
  5. `allows clearing the daily cap to restore uncapped transfers`
  6. `freezes and unfreezes vaults (LOCK kill-switch blocks transfers & deposits)`
  7. `enforces ACL permissions and grants self-custodial decryption via linkOwner`
  8. `enforces owner/operator access control and rejects invalid edge cases` (including uninitialized sender silent-zero)

## Deployed Addresses
- **BSC Testnet (`chainId: 97`):** _Pending `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`._

## What Prompt 2 Should Start With
1. If `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` has been funded with `tBNB`, run `npm run deploy:bscTestnet`, record `VEXI_VAULT_ADDRESS` in `.env` and `PROGRESS.md`, and verify on `testnet.bscscan.com`.
2. Build **Phase 2 (Relayer Backend + USSD/SMS Engine)**:
   - Wire `@zama-fhe/sdk/node` with `bscTestnet` for server-side encrypted input creation (`externalEuint64` + `inputProof`) and authorized `operator` balance decryption.
   - Implement salted `phoneHash` derivation (`VEXI_PHONE_PEPPER`), `scrypt` 4-digit PIN hashing with 3-attempt lockout, contact alias & eldercare whitelist storage (SQLite/Postgres), and tx-hash audit log (zero plaintext balances persisted).
   - Build `POST /api/ussd` (Africa's Talking `CON`/`END` session state machine) and `POST /api/sms` (plain-language SMS intent parser + deterministic fallback + `LOCK` kill-switch) with full integration & security tests.
