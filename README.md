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

### Live BSC Testnet Deployment (Chain ID 97 · Zama FHEVM)
- **VexiVault Contract:** [`0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394`](https://testnet.bscscan.com/address/0x8B5C9CA475C5b25C5E4e7152D2C48D611b043394)
- **Verified On-Chain Proof Transactions (Zero Plaintext Phones / Amounts / Balances):**
  - Deploy: [`0x6ad3de24...b08bf31`](https://testnet.bscscan.com/tx/0x6ad3de24cbaf58430c4c11dde2f2de1a43dd4412b47c8e1dd7b3e2c60b08bf31)
  - Encrypted Deposit (`100 cUSDT`): [`0x0f85bab1...3e96085`](https://testnet.bscscan.com/tx/0x0f85bab14bd4f6d181dd8b15cb0fdf4fcd7e57023bf0033df8527cd3c3e96085)
  - Confidential Transfer (`25 cUSDT`, pre-creation): [`0x8fd28c41...95bce49`](https://testnet.bscscan.com/tx/0x8fd28c417f0a10a9f333637a4f5fb904fcfed220c077a81a247749cce95bce49)
  - Encrypted Daily Cap (`50 cUSDT/day`): [`0x9a0cbbf9...f7e171d`](https://testnet.bscscan.com/tx/0x9a0cbbf92b599caff155f19c6465a66adf6e0f111003892b5577b4ea2f7e171d)
  - Over-Cap Silent Zero-Transfer (`status=1`, 0 moved): [`0x57b6d80e...d8d564a`](https://testnet.bscscan.com/tx/0x57b6d80ec7bd56c6fb74189f0c550ff01eb8b6c86dfddf20e988e7f0fd8d564a)
  - Vault `LOCK` Kill-Switch (`frozen=true`): [`0x243ea516...1e36e38`](https://testnet.bscscan.com/tx/0x243ea5168e5df673326046726d875e1b7a17e0d3cd7ad6fd77ae289f81e36e38)

### Deploy & Verify on BSC Testnet (Chain ID 97)
```bash
# Ensure deployer wallet in .env has >= 0.005 tBNB
npm run deploy:bscTestnet   # Idempotent; writes deployments/bscTestnet.json
npm run verify:bscTestnet   # Verifies source on testnet.bscscan.com
```

---

## Frontend (Web App & Live Demo)

The Phase 4 frontend lives in [`web/`](web/). It is a Vite + React + TypeScript single-page app with two routes:

- `/` — the VEXI landing page.
- `/demo` — the dual-pane demo: a feature-phone USSD/SMS simulator and an independent Public Observer that reads chain RPC directly.

### 1. Install

Use Node.js 22 and npm.

```bash
npm ci                 # root dependencies (local demo harness)
cd web && npm ci       # frontend dependencies
```

### 2. Environment configuration

Copy `web/.env.example` to `web/.env.local`. `.env.local` is gitignored.

| Variable | Where it runs | Purpose |
| :--- | :--- | :--- |
| `VITE_CHAIN_MODE` | Browser bundle | `local` (chain 31337) or `bscTestnet` (chain 97). |
| `VITE_RPC_URL` | Browser bundle | RPC URL the Public Observer reads independently. |
| `VITE_VAULT_ADDRESS` | Browser bundle | `VexiVault` contract address. Empty shows "Contract not deployed yet". |
| `VITE_DEPLOYMENT_BLOCK` | Browser bundle | First block the observer scans for events. |
| `VEXI_BACKEND_URL` | Server-side only | Backend origin used by the Vite dev/preview proxy and the Vercel proxy. |
| `VEXI_WEBHOOK_SECRET` | Server-side only | Secret sent to the backend as `x-vexi-webhook-secret`. |

**Never add the `VITE_` prefix to `VEXI_WEBHOOK_SECRET` or `VEXI_BACKEND_URL`.** `VITE_` values are embedded in the client bundle. The webhook secret must stay in server-side environment variables, in Vercel project settings for production, or in the ignored `.env.local` for local development.

### 3. Start the local harness

The harness runs the real Express backend (`server/`), a real `VexiVault.sol` on the local Hardhat FHEVM mock, seeds Ada (`+2348011112222`, PIN `4821`, 200 cUSDT) and Mama (`+2348033334444`, PIN `9102`), and exposes a read-only JSON-RPC bridge (`127.0.0.1:8545`).

```bash
npx hardhat test scripts/localDemoServer.ts
```

It resets `data/vexi-demo.sqlite`, binds API `127.0.0.1:4300` and RPC `127.0.0.1:8545`, and writes `web/.env.local` with the local contract address. Restart the harness to return to the seeded state.

### 4. Run the frontend

In a second terminal:

```bash
cd web
npm run dev
```

- Landing page: `http://localhost:5180/`
- Demo: `http://localhost:5180/demo`

Vite proxies `/api` to `VEXI_BACKEND_URL` and injects `x-vexi-webhook-secret` on the server side. Preview (`npm run preview`) uses the same proxy on port `4180`.

### 5. Unit, type and build checks

```bash
cd web
npm run lint       # tsc --noEmit
npm run typecheck  # tsc --noEmit
npm test           # Vitest: USSD parser, API client, formatting, production proxy
npm run build      # typecheck + production bundle in web/dist
```

### 6. Playwright end-to-end tests

```bash
cd web
npm run test:e2e
```

- Playwright is configured in `web/playwright.config.ts`. By default it uses the installed Google Chrome (`channel: "chrome"`). If your machine has Playwright's bundled Chromium instead, run `npx playwright install chromium` and set `PLAYWRIGHT_CHANNEL=chromium`.
- `web/e2e/serve-vite.mjs` starts the real harness once to write `web/.env.local`, stops it, builds the production app and serves it with `vite preview` on `http://127.0.0.1:4180` (the preview proxy still injects the server-side secret). Each functional test starts a fresh harness and stops it afterwards, so state from one test cannot affect another. The backend-unavailable test and layout checks run with the harness stopped.
- Coverage: USSD send, SMS two-step send, USSD balance, SMS lock/unlock, guided SIM-swap containment, backend/RPC unavailable state, plus responsive/accessibility checks at 1440×900, 768×1024 and 390×844.
- Tests use only real HTTP calls to the local backend, the local chain and independent observer polling. No successful response is mocked. Assertions wait for observable UI state instead of fixed delays.
- The suite does not touch BSC Testnet and sends no live transactions.

### 7. Production build and Vercel deployment

Build from `web/`:

```bash
cd web
npm run build
```

Deploy the `web/` directory as the Vercel project. Vercel uses `npm run build` and publishes `dist/`. `web/vercel.json` keeps the SPA fallback to `/index.html`. The catch-all Edge Function at `web/api/[...path].ts` handles `/api/*` on the same origin.

Set these Vercel environment variables for Production/Preview (server-side only, no `VITE_` prefix for the first two):

- `VEXI_BACKEND_URL` — public HTTPS origin of the Vexi backend.
- `VEXI_WEBHOOK_SECRET` — same secret configured on the backend.
- `VITE_CHAIN_MODE=bscTestnet`, `VITE_RPC_URL`, `VITE_VAULT_ADDRESS`, `VITE_DEPLOYMENT_BLOCK` — observer configuration for the browser.

**Production proxy behaviour (`web/src/server/proxy.ts`):**

- Allowlist only: `GET /api/health`, `GET /api/ready`, `GET /api/metrics`, `POST /api/ussd`, `POST /api/sms`. Other paths return `404`; other methods return `405` with `Allow`.
- `VEXI_WEBHOOK_SECRET` is read only from the server environment and added as `x-vexi-webhook-secret` on protected endpoints. Incoming client headers (cookies, supplied secrets) are not forwarded.
- USSD bodies are forwarded as `application/x-www-form-urlencoded`; SMS bodies as `application/json`. Only the `format=prom` query parameter is forwarded for `/api/metrics`; all other query strings are dropped.
- Request bodies over 16 KiB are rejected (`413`). Upstream timeouts return `504`, network failures and redirects return generic `502`, and missing backend/secret configuration returns `500` without exposing values. Responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- The proxy never logs request bodies, PINs, phone numbers, amounts or secrets. It never exposes `VEXI_WEBHOOK_SECRET` to browser code or the client bundle.

**Abuse and rate-limiting assessment:**

A public frontend proxy turns protected backend webhook endpoints into internet-facing endpoints. The webhook secret authenticates the proxy to the backend; it does not authenticate the end user. The backend still applies per-phone HTTP and service rate limits, but an attacker can rotate phone numbers, and Vercel Edge function memory is not a reliable shared rate-limit store.

Before a high-traffic public launch, add platform-level abuse controls at the edge (for example Vercel Firewall rate limits and bot rules), monitor request volume and 429s, and consider keeping production USSD/SMS telco webhooks on a separate non-public origin instead of exposing them through the demo proxy. The demo proxy is intended for the public demo with bounded bodies, strict endpoint/method allowlists and short timeouts.

### 8. Guided SIM-swap containment demonstration

On `/demo`, the guided scenario runs five real SMS steps against the local backend and lets the Public Observer read the chain independently:

1. Ada sets `CAP 50` and reads a starting balance.
2. The SIM-Swapper sends `SEND 60 TO MAMA` from Ada's number (over the cap).
3. Ada reads her balance again; the panel compares the actual replies and reports whether funds moved.
4. Ada sends `LOCK`.
5. The SIM-Swapper sends `SEND 5 TO MAMA`; the panel displays the actual backend rejection (`Your vault is locked. Unlock before sending.`).

**Controlled assumption:** both the SIM and Ada's seeded PIN (`4821`) are compromised in this demo. The SIM-Swapper reuses Ada's number and PIN. SIM possession alone does not bypass PIN verification. The UI states this assumption and masks PIN digits in the phone thread.

The panel does not hardcode transaction results, events, balances or replies. The observer distinguishes transaction receipt status (`SUCCESS (1)`) from fund movement: an over-cap transfer can execute successfully while moving `0` cUSDT. The balance step compares real backend replies to show the actual movement. Restart the local harness to reset backend/chain state after a run.

### 9. Local testing vs live BSC Testnet

| Aspect | Local harness | Live BSC Testnet |
| :--- | :--- | :--- |
| Chain | Hardhat FHEVM mock, chain ID 31337 | BSC Testnet, chain ID 97 |
| Contract | Fresh local deployment each harness start | Configured `VITE_VAULT_ADDRESS` and `VITE_DEPLOYMENT_BLOCK` |
| Data | SQLite reset and seeded accounts each start | Real backend database and relayer |
| Observer RPC | Read-only local bridge on `127.0.0.1:8545` | Configured BSC Testnet RPC; explorer links open BscScan |
| Transactions | Local only; no wallet funding needed | Requires funded relayer/operator and real BSC Testnet gas |
| Telco | Simulated USSD/SMS webhook calls from the UI | Real Africa's Talking webhooks and outbound SMS |

The automated Playwright suite and this implementation were verified only against the local harness, not live BSC Testnet. Do not run live transactions unless the relayer and backend are explicitly funded and configured.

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
