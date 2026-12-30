# VEXI Frontend — Verified Backend Issues

Date: 2026-12-29

Environment tested: real `server/` Express app, real `VexiVault.sol` deployed on the local Hardhat FHEVM mock (chain 31337), SQLite store, and the `web/` Vite dev proxy injecting `x-vexi-webhook-secret` server-side. No backend core files or contracts were changed.

## Confirmed working

- `GET /api/health`, `GET /api/ready`, `GET /api/metrics` through the proxy. Direct calls without the secret return `401` on `/api/ussd` and `/api/sms`.
- `POST /api/ussd`: main menu, cumulative send flow, balance check, back (`0`), cancel (`00`), and the async `END Processing...` reply.
- `POST /api/sms`: 2-step balance challenge and PIN reply.
- Unregistered number: `END No Vexi account found for this number.`
- Observer RPC reads: `eth_getLogs`, block timestamps, and historical `balanceOf` reads return real `bytes32` ciphertext handles.
- Queue confirmation: `/api/ready` and `/api/metrics` show the queued transfer confirmed after the local FHEVM mock settles it.

## Issues

### 1. No HTTP path to create accounts, set aliases, or deposit funds

- **Severity:** High for demos and integration.
- **Observed:** On a fresh database, every USSD or SMS request for a new phone returns `No Vexi account found for this number`. Registration only exists in-process through `VexiVaultService.registerUser`, `setAlias`, and `deposit`.
- **Frontend impact:** The demo cannot run without in-process seeding. Added `scripts/localDemoServer.ts` which seeds Ada and Mama through the service directly. No backend core changes.
- **Suggested fix:** Add a protected dev-only provisioning endpoint, or a documented seed script that uses the same DB and pepper. Also check the error text `Register via USSD first`: the USSD menu has no registration option.

### 2. Async USSD settlement has no per-request status and no readable outbound SMS in dev

- **Severity:** Medium.
- **Observed:** The final USSD PIN hop for send, cap, lock, and unlock returns `END Processing ... You will receive an SMS confirmation shortly.` and enqueues the job. `/api/ready` shows only aggregate queue counts. With `AT_*` unset, `AfricasTalkingSmsNotifier` logs and returns without storing the message. No endpoint exposes outbound SMS or the queue job tied to a USSD session.
- **Frontend impact:** The simulator shows the real `Processing...` reply and a note. The final confirmation is visible only as the on-chain event in the observer, not as an SMS in the phone thread.
- **Suggested fix:** Return a safe job reference in the USSD `END` reply and add a protected status lookup, or add a dev-only outbox endpoint when SMS credentials are absent. Keep PII out of any status payload.

### 3. `429` response shape differs between USSD and SMS

- **Severity:** Low; documentation only.
- **Observed (code):** USSD `429` is `text/plain` with body `END Too many requests. Please wait a minute.`; SMS `429` is JSON `{ "reply": "Too many SMS requests. Please wait a minute.", "duplicate": false }`. The frontend handles both shapes. The live rate limit was not triggered during frontend testing.

### 4. BSC Testnet contract deployment is still pending

- **Severity:** Blocker for the live testnet demo (already tracked in `BLOCKERS.md`).
- **Observed:** The local chain (31337) works end to end. BSC Testnet mode cannot show events until the deployer wallet is funded and `VEXI_VAULT_ADDRESS` is set. The observer shows an honest `Contract not deployed yet` state when the address is empty or has no bytecode.

### 5. No CORS headers on the backend API

- **Severity:** Expected; not a bug.
- The Vite dev/preview proxy avoids CORS and injects the webhook secret on the server side. Production needs a server-side proxy in the same way. Documented in `web/README.md`.

## Integration notes

- `/api/ussd` expects cumulative `*`-chained `text` and a `sessionId`. The frontend creates one UUID per dial and sends `serviceCode=*384*8394#`.
- `/api/sms` deduplicates by `id` for 24 hours. The frontend generates a unique id per message in memory.
- `/api/metrics` transaction counters only increment when the same `VexiMetrics` instance is passed to both `TxQueueWorker` and `createVexiApp`. `server/index.ts` already does this; the local harness was updated to do the same.
