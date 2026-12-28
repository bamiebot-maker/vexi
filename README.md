# Vexi — Confidential Digital Dollars Over USSD & Plain SMS

Hundreds of millions of people in emerging markets use USSD (`*code#`) and SMS on basic feature phones with no smartphone, no mobile data, and no seed phrases — while public blockchains expose every sender's balance and payment history to merchants, family members, and SIM-swappers.

**Vexi is a confidential `cUSDT` payment protocol on BNB Smart Chain Testnet (Zama FHEVM) that lets any GSM phone send, receive (even before signup), and cap encrypted stablecoin transfers over USSD and plain SMS without exposing balances or amounts on-chain.**

---

## Architecture

```mermaid
flowchart LR
  Phone["Basic GSM Phone<br/>USSD (*384*8394#) / Plain SMS"] -->|Telco Gateway| AT["Africa's Talking<br/>Webhooks"]
  AT -->|POST /api/ussd & /api/sms<br/>x-vexi-webhook-secret| API["Vexi Express Backend<br/>Identity + scrypt PIN + Parser"]
  API -->|WAL / Postgres| DB["Encrypted SQLite / Postgres<br/>AES-256-GCM phones, tx_queue,<br/>rate_limits, sessions"]
  API -->|Async Enqueue| Q["TxQueueWorker<br/>Monotonic Nonce + Gas Bump<br/>+ Crash Recovery"]
  Q -->|"@zama-fhe/sdk (euint64)"| Zama["Zama FHEVM Coprocessor<br/>BSC Testnet (Chain 97)"]
  Q -->|Gas-Sponsored Tx| Vault["VexiVault.sol (Immutable)<br/>FHE.select Silent-Zero Transfers<br/>Encrypted Daily Cap + LOCK"]
  Q -->|Settlement Receipt| AT
```

---

## Privacy & Trust Model (Honest Boundaries)

| Dimension | Hidden or Public? | Where Enforced |
| :--- | :--- | :--- |
| **Balances & transfer amounts** | **Hidden (Encrypted `euint64`)** | On-chain (`VexiVault.sol` + Zama FHEVM) |
| **Insufficient funds / over-cap failure** | **Hidden (Silent `0`-transfer, identical logs & gas)** | On-chain (`FHE.select` in `VexiVault.sol`) |
| **Daily spending cap & 24h UTC spend** | **Hidden (Encrypted `euint64`)** | On-chain (`VexiVault.sol`) |
| **Phone numbers on-chain** | **Hidden (`keccak256(pepper \|\| E164)`)** | Off-chain server pepper (`VEXI_PHONE_PEPPER`) |
| **Phone numbers in DB at rest** | **Hidden (AES-256-GCM encrypted)** | Off-chain (`VexiStore` field encryption) |
| **Vault freeze (`LOCK`), `hasDailyCap`, tx timing, `phoneHash` graph** | **Public on BSC Testnet** | On-chain metadata (inherent to public EVM) |
| **4-digit PIN & eldercare whitelist** | **Off-chain guardrails** | Backend (`scrypt(N=32768)` + DB whitelist) |

- **Who is trusted:** For feature-phone users who cannot hold an Ethereum private key, Vexi uses **relayer-assisted custody** (`operator` holds Zama ACL decryption rights and sponsors gas). Cold `owner` multisig can `pause()`, rotate `operator`, and cap `maxOperatorTxsPerDay`. Smartphone users can call `linkOwner(phoneHash, eoa)` for self-custodial decryption.
- Full threat analysis (7 threat actors, SIM-swap loss bounds, DB-leak resistance, secret rotation): see [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) and [docs/DESIGN_NOTES.md](docs/DESIGN_NOTES.md).

---

## Quick Start & Testing

```bash
npm ci
cp .env.example .env
# Generate a 32-byte hex pepper and set VEXI_PHONE_PEPPER in .env:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

npm run compile      # Compile VexiVault.sol (Solidity 0.8.24, viaIR)
npm run lint         # TypeScript strict typecheck (tsc --noEmit)
npm test             # Run all 52 contract, backend, invariant, red-team & ops tests
npm run demo:e2e     # Run scripted end-to-end proof (live BSC Testnet if funded, else FHEVM mock)
npm run gas:report   # Regenerate docs/GAS_REPORT.md
npm run load:test    # Run concurrent USSD & SMS load benchmark
```

### Run Backend Locally or with Docker
```bash
# Local (Node 22 + SQLite WAL)
npm run start:server

# Docker Compose (App + Postgres 16)
docker compose up -d --build
curl -fsS http://127.0.0.1:4300/api/health
curl -fsS http://127.0.0.1:4300/api/ready
```

### Deploy & Verify on BSC Testnet (Chain ID 97)
```bash
# Ensure deployer wallet in .env has >= 0.005 tBNB
npm run deploy:bscTestnet   # Idempotent; writes deployments/bscTestnet.json
npm run verify:bscTestnet   # Verifies source on testnet.bscscan.com
```

---

## Connecting Africa's Talking Webhooks
Configure your Africa's Talking sandbox or production dashboard with your `VEXI_WEBHOOK_SECRET`:
- **USSD Callback URL:** `https://<your-host>/api/ussd?token=<VEXI_WEBHOOK_SECRET>`
- **Incoming SMS Callback URL:** `https://<your-host>/api/sms?token=<VEXI_WEBHOOK_SECRET>`
- Set `AT_USERNAME`, `AT_API_KEY`, and optional `AT_SENDER_ID` in `.env` so async USSD transfers deliver outbound SMS confirmations.

---

## Honest Limitations & Roadmap
- **Current limitations:** Plain SMS travels unencrypted over GSM/SS7 (mitigated by 2-step 2-min PIN challenges, `dailyCap`, whitelist, and `LOCK`); on-chain transaction timing and salted `phoneHash` edges remain public; Zama ACL grants on historical handles cannot be retroactively revoked on operator rotation until overwritten; live BSC Testnet deployment is awaiting `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`.
- **Next steps:** Fund deployer with `tBNB` and run `npm run deploy:bscTestnet` + live E2E proof; build the Phase 4 dual-screen demo UI (feature-phone dialer vs. public BscScan snooper view); integrate real telco USSD shortcodes and HSM-backed relayer signing.
