# Vexi

Confidential `cUSDT` vaults over USSD (`*code#`) and plain SMS on **BNB Smart Chain Testnet (Chain ID 97)** powered by **Zama FHEVM**.

## Setup

Requires **Node.js 22+** (uses built-in `node:sqlite`).

```bash
npm install
cp .env.example .env
```

Fill in `.env`:
- `BSC_TESTNET_PRIVATE_KEY`: funded BSC Testnet operator/deployer key (`tBNB` for gas)
- `VEXI_PHONE_PEPPER`: 32-byte random hex (`node -e "console.log('0x'+require('crypto').randomBytes(32).toString('hex'))"`)
- `VEXI_WEBHOOK_SECRET`: shared secret required in production for `/api/ussd` and `/api/sms`
- `VEXI_VAULT_ADDRESS`: deployed `VexiVault` contract address on BSC Testnet
- `AI_API_KEY` *(optional)*: enables LLM fallback for non-standard SMS phrasings (deterministic parser works without any key)

## Commands

```bash
npm run compile            # Compile Solidity contracts (viaIR + cancun)
npm run typecheck          # TypeScript check across contracts/scripts/server/test
npm test                   # Run all 24 unit, FHEVM mock, and HTTP E2E tests
npm run deploy:bscTestnet  # Deploy VexiVault to BSC Testnet (Chain ID 97)
npm run start:server       # Start Express backend on PORT (default 4300)
```

## Pointing Africa's Talking at Vexi Webhooks

Africa's Talking does not sign standard USSD/SMS webhooks with HMAC headers, so pass `VEXI_WEBHOOK_SECRET` as `?token=` on your callback URLs:

- **USSD Callback URL:** `https://<your-host>/api/ussd?token=<VEXI_WEBHOOK_SECRET>`
- **Incoming SMS Callback URL:** `https://<your-host>/api/sms?token=<VEXI_WEBHOOK_SECRET>`

## Architecture & Docs
- [docs/RESEARCH.md](docs/RESEARCH.md) — Verified Zama BSC Testnet registry addresses, SDK APIs, and Africa's Talking webhook specs
- [docs/DESIGN_NOTES.md](docs/DESIGN_NOTES.md) — Honest threat model, pepper security, on-chain vs off-chain guarantees, and 2-step SMS PIN design
- [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md) — Backend security audit, test results, and UI phase handoff
- [BLOCKERS.md](BLOCKERS.md) — Pending testnet `tBNB` faucet funding
