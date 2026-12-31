# Vexi — Blockers

## 1. ~~Needs `tBNB` from Faucet~~ — RESOLVED (2026-12-31)
- Funded `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` with `0.3 tBNB` on BSC Testnet (Chain ID 97).
- Deployed `VexiVault.sol` live to **`0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394`** (`deployments/bscTestnet.json`) and executed all 5 live Zama FHEVM transactions on-chain.

## 2. ~~Optional: BscScan API Key (Contract Source Verification)~~ — RESOLVED (2027-01-01)
- Verified `contracts/VexiVault.sol:VexiVault` on BscScan Testnet: `https://testnet.bscscan.com/address/0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394#code`.

## 3. Docker CLI Not Installed on Local Windows Host
- **What is needed:** Docker Desktop / `docker` CLI on the host machine (or run in CI / Linux host) to execute `docker compose up -d --build`.
- **Status:** `Dockerfile`, `.dockerignore`, and `docker-compose.yml` are written and ready, and the app's `/api/health`, `/api/ready`, and `/api/metrics` endpoints are verified locally via Node 22.
