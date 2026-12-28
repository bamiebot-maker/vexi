# Vexi — Blockers

## 1. Needs `tBNB` from Faucet (BSC Testnet Deployment)
- **What is needed:** Send ~`0.05–0.1 tBNB` on **BNB Smart Chain Testnet (Chain ID 97)** to the dedicated deployer/relayer wallet generated in `.env`:
  - **Address:** `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`
  - **Faucet:** https://www.bnbchain.org/en/testnet-faucet (or https://testnet.bnbchain.org/faucet-smart)
- **Why:** Deploying `contracts/VexiVault.sol` and sponsoring gas for live BSC Testnet transactions requires `tBNB`.
- **Command to run once funded:**
  ```bash
  npm run deploy:bscTestnet
  ```
- **Private key safety:** The private key and `VEXI_PHONE_PEPPER` are stored exclusively in the gitignored `.env` file.

## 2. Optional: BscScan API Key (Contract Source Verification)
- **What is needed:** Optional `BSCSCAN_API_KEY` in `.env` if you want automated source verification on `testnet.bscscan.com` via `npm run verify:bscTestnet` (reads `deployments/bscTestnet.json`).

## 3. Docker CLI Not Installed on Local Windows Host
- **What is needed:** Docker Desktop / `docker` CLI on the host machine (or run in CI / Linux host) to execute `docker compose up -d --build`.
- **Status:** `Dockerfile`, `.dockerignore`, and `docker-compose.yml` are written and ready, and the app's `/api/health`, `/api/ready`, and `/api/metrics` endpoints are verified locally via Node 22.
