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

`VEXI_BACKEND_URL` and `VEXI_WEBHOOK_SECRET` are read only by the Vite proxy
and are never put into browser code. For production, use a server-side proxy
that injects `x-vexi-webhook-secret`.

## Checks

```bash
npm run typecheck
npm test
npm run build
```
