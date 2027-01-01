# VEXI Web

Landing page (`/`) and dual-pane live demo (`/demo`) for VEXI.

## Run locally

1. From the repository root, start the local demo harness. It runs the real
   backend (`server/`), a real `VexiVault.sol` contract on the local Hardhat
   FHEVM mock, seeds the two test accounts, and exposes a read-only JSON-RPC
   bridge on `127.0.0.1:8545`.

   ```bash
   npx hardhat test scripts/localDemoServer.ts
   ```

   The harness writes `web/.env.local` with the deployed contract address.

2. In a second terminal, start the Vite dev server:

   ```bash
   cd web
   npm install
   npm run dev
   ```

3. Open `http://localhost:5180/` for the landing page and
   `http://localhost:5180/demo` for the interactive demo.

## Configuration

Copy `.env.example` to `.env.local` and change values for your environment.
`VITE_CHAIN_MODE` is `local` (chain 31337) or `bscTestnet` (chain 97).
`VITE_RPC_URL` and `VITE_VAULT_ADDRESS` must point at the chain you want the
observer pane to read. The observer shows "Contract not deployed yet" when
`VITE_VAULT_ADDRESS` is empty.

`VEXI_BACKEND_URL` and `VEXI_WEBHOOK_SECRET` are read only by the Vite proxy,
the Vercel Edge proxy (`api/[...path].ts`) and server-side tests. Never expose
them with a `VITE_` prefix. In Vercel, set both as server-side environment
variables; the proxy allowlists the five `/api` endpoints, injects
`x-vexi-webhook-secret` for protected calls, preserves USSD form encoding and
SMS JSON encoding, caps request bodies at 16 KiB, applies a 15 s timeout and
never logs request bodies or secrets.

See the **Frontend** section in the repository root `README.md` for the guided
SIM-swap assumptions, local vs BSC Testnet differences and abuse/rate-limiting
notes.

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
```

Playwright uses installed Google Chrome by default. To use Playwright's
bundled Chromium, run `npx playwright install chromium` and set
`PLAYWRIGHT_CHANNEL=chromium`.
