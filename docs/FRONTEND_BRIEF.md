# Vexi — Phase 4 Frontend Brief (Dual-Screen Live Demo UI)

## 1. Product Summary
Vexi is a confidential `cUSDT` payment protocol on BNB Smart Chain Testnet (Zama FHEVM) for basic GSM feature phones.
Users send, receive (even before signing up), check balances, set encrypted daily caps, and lock vaults via USSD (`*384*8394#`) and plain SMS — zero app install, zero seed phrase, zero gas management.
Balances, transfer amounts, and daily caps stay encrypted on-chain as Zama `euint64` ciphertexts, and failed transfers (insufficient balance or over-cap) settle as silent `0`-transfers (`FHE.select`) with identical logs and constant-path gas.
The Phase 4 frontend is a **Dual-Screen Live Demo**: Left pane = Feature-Phone Simulator (USSD Dialer + Plain SMS Inbox); Right pane = Public Observer View ("What an attacker sees on-chain") reading directly from chain RPC.
No UI exists yet; the backend (`server/`) and smart contract (`contracts/VexiVault.sol`) are frozen at tag `v1.0.0-backend` (52/52 tests passing).

---

## 2. Teammate Setup Steps (Clean Clone to Running Backend)

```bash
# 1. Clone and install
git clone https://github.com/bamiebot-maker/vexi.git
cd vexi
npm ci

# 2. Create feature branch for frontend work (one PR per issue)
git checkout -b feature/frontend

# 3. Configure local .env (copy from .env.example)
cp .env.example .env
# Generate a 32-byte hex pepper and paste into VEXI_PHONE_PEPPER in .env:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# Set VEXI_WEBHOOK_SECRET=local-dev-secret (any strong string)

# 4. Verify backend & contract tests pass on your machine
npm run compile
npm run lint
npm test

# 5. Run the scripted E2E proof (shows the exact flow the UI should drive)
npm run demo:e2e

# 6. Run the backend HTTP server (requires VEXI_VAULT_ADDRESS + BSC_TESTNET_PRIVATE_KEY
#    for live BSC Testnet, OR a local Hardhat node via `npx hardhat node` + `npx hardhat run scripts/deploy.ts --network localhost`)
npm run start:server
# Health check:
curl -fsS http://127.0.0.1:4300/api/health
curl -fsS http://127.0.0.1:4300/api/ready
```

---

## 3. Existing Backend Endpoints (Exact Shapes — Do Not Invent Endpoints)

All endpoints live on the Express server in `server/app.ts` (default `http://127.0.0.1:4300`).
Protected endpoints require `x-vexi-webhook-secret: <VEXI_WEBHOOK_SECRET>` (or `?token=<VEXI_WEBHOOK_SECRET>`) whenever `VEXI_WEBHOOK_SECRET` is set. Every response includes an `x-request-id` correlation header.

### `GET /api/health` (public)
```json
{
  "ok": true,
  "service": "vexi-backend",
  "webhookAuthEnabled": true,
  "timestamp": "2026-12-28T21:00:00.000Z"
}
```

### `GET /api/ready` (public)
Returns `200` when healthy, `503` if DB is down or server is shutting down:
```json
{
  "ok": true,
  "db": "ok",
  "migrations": 2,
  "queue": { "pending": 0, "submitted": 0, "confirmed": 0, "failed": 0, "running": true },
  "timestamp": "2026-12-28T21:00:00.000Z"
}
```

### `GET /api/metrics` (protected; optional `?format=prom`)
```json
{
  "requests": { "ussd": 5, "sms": 3, "health": 1, "ready": 1 },
  "rateLimitHits": 0,
  "pinLockouts": 0,
  "tx": {
    "submitted": 2, "confirmed": 2, "failed": 0, "retried": 0, "replaced": 0,
    "confirmLatencyMs": { "count": 2, "p50": 1200, "p95": 1800, "avg": 1500 }
  },
  "queue": { "pending": 0, "submitted": 0, "confirmed": 2, "failed": 0 }
}
```

### `POST /api/ussd` (protected)
- **Request:** `Content-Type: application/x-www-form-urlencoded`
  - Fields: `sessionId` (string), `phoneNumber` (string, e.g. `+2348011112222`), `text` (`*`-chained cumulative inputs: `""`, `"1"`, `"1*Mama"`, `"1*Mama*25"`, `"1*Mama*25*1"`, `"1*Mama*25*1*4821"`), optional `serviceCode` (`*384*8394#`).
  - Navigation: `"0"` pops back one step; `"00"` cancels immediately. Session TTL = 3 minutes (`USSD_SESSION_TTL_MS`).
- **Response (`200 text/plain`):** Starts with `CON ` (keep open) or `END ` (close session).
  - Dial (`text=""`):
    ```text
    CON Vexi Confidential cUSDT
    1. Send cUSDT
    2. Check Balance
    3. Set Daily Cap
    4. Lock / Unlock Vault
    00. Cancel
    ```
  - Send final PIN hop (async queue mode in `server/index.ts`):
    ```text
    END Processing transfer of 25.00 cUSDT to Mama (+2348033334444). You will receive an SMS confirmation shortly.
    ```
  - Balance check (`text="2*4821"`):
    ```text
    END Balance: 175.00 cUSDT
    Vault status: Active
    ```
  - Rate limited (`429 text/plain`): `END Too many requests. Please wait a minute.`

### `POST /api/sms` (protected)
- **Request:** `Content-Type: application/json` (or `application/x-www-form-urlencoded`)
  - Fields: `id` (unique string per SMS for dedup), `from` (E.164 or Nigerian `080...`), `text` (plain command or 4-digit PIN reply).
- **2-Step Challenge-Response Flow:**
  1. Send command: `{"id":"SMS-1","from":"+2348011112222","text":"Send 15 to Mama for groceries"}`
     - Response (`200 application/json`):
       `{"reply":"Confirm: Send 15.00 cUSDT to Mama (+2348033334444)? Reply with your 4-digit PIN within 2 min, or CANCEL.","duplicate":false}`
  2. Reply with 4-digit PIN: `{"id":"SMS-2","from":"+2348011112222","text":"4821"}`
     - Response (`200 application/json`):
       `{"reply":"Sent 15.00 cUSDT to Mama (+2348033334444). Ref: 0xf31f2c49","duplicate":false}`
- Supported deterministic SMS commands: `Send <amt> to <alias|phone> [for <memo>]`, `Balance`, `Cap <amt>`, `Lock`, `Unlock`, `Cancel`, `<4-digit PIN>`.

### On-Chain Read Interface (`contracts/VexiVault.sol` — for Right Pane Observer)
Read directly from chain RPC (`eth_getLogs` + read-only `eth_call`), never from left-pane UI state:
- **Events:**
  - `event Deposited(bytes32 indexed phoneHash)`
  - `event Transferred(bytes32 indexed fromHash, bytes32 indexed toHash, uint64 day)`
  - `event DailyCapUpdated(bytes32 indexed phoneHash, bool active)`
  - `event VaultFreezeChanged(bytes32 indexed phoneHash, bool frozen)`
- **View functions:**
  - `balanceOf(bytes32 phoneHash) view returns (bytes32)` (opaque `euint64` ciphertext handle)
  - `dailyCapOf(bytes32 phoneHash) view returns (bytes32)`
  - `dailySpentOf(bytes32 phoneHash) view returns (bytes32)`
  - `hasDailyCap(bytes32 phoneHash) view returns (bool)`
  - `frozen(bytes32 phoneHash) view returns (bool)`
  - `lastSpendDay(bytes32 phoneHash) view returns (uint64)`
  - `paused() view returns (bool)`

---

## 4. Standard Test Accounts (From `test/demo-e2e.runner.ts`)

| Persona | Phone Number (E.164) | Local Format | 4-Digit PIN | Saved Alias |
| :--- | :--- | :--- | :---: | :--- |
| **Ada** (Sender / Victim) | `+2348011112222` | `08011112222` | `4821` | `Mama` -> `+2348033334444` |
| **Mama** (Recipient) | `+2348033334444` | `08033334444` | `9102` | — |
| **SIM-Swapper** (Attacker) | `+2348099998888` | `08099998888` | *(no PIN / hijacks Ada's number)* | — |

---

## 5. Two Data Modes (Must Be Labelled Explicitly in the UI)

| Mode | Label in UI | Chain ID | RPC / Explorer | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **Local FHEVM Mock** | `Local FHEVM mock` | `31337` | `http://127.0.0.1:8545` (no BscScan link; show local tx hash) | Instant local settlement via Hardhat FHEVM mock; used for dev & Playwright E2E tests. |
| **BSC Testnet** | `BSC Testnet (Chain 97)` | `97` | `https://bsc-testnet-dataseed.bnbchain.org` / `https://testnet.bscscan.com/tx/<hash>` | Live Zama FHEVM host contracts (`contracts/VexiZamaConfig.sol`); async USSD settlement takes ~4–15s. |

Both mode, contract address, and RPC URL must come from env config (never hardcoded). If `VEXI_VAULT_ADDRESS` is empty, show a clear `"Contract not deployed yet"` state.

---

## 6. Non-Negotiable Frontend Rules
1. **Zero mock data.** Every balance, tx hash, status, and ciphertext handle comes from the real backend or chain RPC. If a source is unreachable, show a clear `"Not connected"` / error state — never fake values or `setTimeout` simulated responses.
2. **Never expose `VEXI_WEBHOOK_SECRET` in the browser bundle.** Route `/api/*` through a Vite dev proxy (`server.proxy` injecting `x-vexi-webhook-secret` from server-side `process.env`) in dev, and a tiny server-side proxy (e.g., Vercel serverless function / reverse proxy) in production. Document your choice.
3. **Do not edit `contracts/` or backend core.** Note: `server/app.ts` currently has no CORS headers (the dev proxy avoids needing CORS) and local dev without Africa's Talking credentials logs outbound async SMSes rather than storing an inbox. If the frontend genuinely needs a tiny backend addition (e.g. a dev-only outbound SMS log endpoint or read-only config endpoint), file a separate issue or clearly labelled minimal PR.
4. **Human-style code:** Simple, flat structure, consistent naming, few comments (only for "why"), no over-engineering. Work on branch `feature/frontend` with **one PR per issue**. Max 2 fix attempts per problem, then log it in the PR and move on.
5. **Privacy in browser:** Never log PINs, phone numbers, or amounts to `console.*` or browser storage. Mask PIN inputs and clear PIN state immediately after submission.
