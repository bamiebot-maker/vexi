# Vexi — Production Operations Runbook

## 1. Deploy & Rollback

### Deploy (Docker Compose + Postgres)
```bash
cp .env.example .env
# Populate VEXI_PHONE_PEPPER, VEXI_WEBHOOK_SECRET, BSC_TESTNET_PRIVATE_KEY, VEXI_VAULT_ADDRESS, AT_*
docker compose up -d --build
curl -fsS http://127.0.0.1:4300/api/health
curl -fsS http://127.0.0.1:4300/api/ready
```

### Deploy Smart Contract (BSC Testnet)
```bash
npm run deploy:bscTestnet   # idempotent: skips if deployments/bscTestnet.json has live code
npm run verify:bscTestnet   # verifies source on testnet.bscscan.com
```

### Rollback
- **Backend:** Deploy the previous container image tag (`docker compose up -d`). All SQL migrations (`server/migrations.ts`) are strictly additive (`CREATE TABLE IF NOT EXISTS`), so rolling back one release does not break schema compatibility.
- **Smart contract:** `VexiVault.sol` is immutable by design. To stop traffic on a faulty deployment, call `pause()` from `owner`, deploy a new contract, and point `VEXI_VAULT_ADDRESS` to the new address.

---

## 2. Secret Rotation Procedures

| Secret | Rotation Steps |
| :--- | :--- |
| **`VEXI_WEBHOOK_SECRET`** | Generate a 32-byte random secret (`openssl rand -hex 32`), update Africa's Talking callback URLs (`?token=...`) and `.env`, then restart `app`. |
| **`BSC_TESTNET_PRIVATE_KEY`** (Hot Relayer `operator`) | 1. Cold `owner` calls `pause()`. 2. Cold `owner` calls `setOperator(<newOperator>)`. 3. Update `BSC_TESTNET_PRIVATE_KEY` in secret store and restart `app`. 4. Run `syncOperatorAcl(phoneHash)` for active vaults while paused. 5. Cold `owner` calls `unpause()`. |
| **`VEXI_PHONE_PEPPER`** | Because `phoneHash = keccak256(pepper || phone)` is the on-chain vault key, do **not** overwrite in-place. Add `VEXI_PHONE_PEPPER_V2`, register new users on `V2`, migrate `V1` balances via `transferConfidential(oldHash, newHash, bal)`, re-encrypt DB phone fields, then retire `V1`. |

---

## 3. Alert Thresholds (`/api/metrics` & `/api/ready`)

Monitor `GET /api/metrics?format=prom` (authenticated via `x-vexi-webhook-secret`):
- **Readiness down (`GET /api/ready` != `200` for >30s):** Page on-call immediately (DB down or shutting down).
- **Queue backlog (`vexi_tx_queue_depth{status="pending"} > 25` for >2m):** Relayer RPC slow/down or operator wallet out of `tBNB`.
- **Failed transactions (`vexi_tx_failed_total` increases > 0):** Inspect `tx_queue` rows with `status = 'failed'` and `last_error`.
- **Confirmation latency (`vexi_tx_confirm_latency_p95_ms > 30000`):** BSC Testnet congestion or Zama coprocessor slowdown.
- **Abuse spikes (`vexi_pin_lockouts_total > 10/5m` or `vexi_rate_limit_hits_total > 50/5m`):** Possible PIN brute force or webhook flood.

---

## 4. Common Incident Playbooks

### A. Relayer Wallet Low on `tBNB`
1. Check balance:
   ```bash
   node -e "const {ethers}=require('ethers'); new ethers.JsonRpcProvider(process.env.BSC_TESTNET_RPC_URL,97).getBalance('<OPERATOR>').then(b=>console.log(ethers.formatEther(b)))"
   ```
2. Top up `tBNB` from faucet / treasury wallet.
3. Pending jobs in `tx_queue` automatically resume on the next poll (`TX_QUEUE_POLL_MS`) with exponential backoff — no manual replay needed.

### B. Stuck Transactions
- `TxQueueWorker` automatically replaces any `submitted` tx pending longer than `TX_STUCK_TIMEOUT_MS` (default 30s) using the **same nonce** and a **+25% gas price bump**.
- If a tx remains stuck across multiple bumps (e.g., RPC node out of sync), switch `BSC_TESTNET_RPC_URL` to a healthy backup RPC and restart `app` (in-flight `submitted` jobs are recovered automatically on startup).

### C. Suspected Compromised Relayer Key
1. Cold `owner` calls `pause()` immediately.
2. Optionally call `emergencyFreezeVault(phoneHash, true)` on affected vaults.
3. Audit recent `operator` transactions on BscScan.
4. Rotate `operator` key per Section 2, sync ACL, and `unpause()`.

---

## 5. Database Backup & Restore

### Online Backup (SQLite WAL-safe)
```bash
npm run db:backup -- backup ./data/vexi.sqlite ./backups/vexi-$(date +%Y%m%d-%H%M%S).sqlite
```
Creates a consistent `VACUUM INTO` snapshot plus a `.sha256` checksum sidecar.

### Restore (Verified Checksum)
```bash
# 1. Stop the app server so no writes occur during restore
# 2. Restore and verify SHA-256 checksum
npm run db:backup -- restore ./backups/vexi-YYYYMMDD-HHMMSS.sqlite ./data/vexi.sqlite
# 3. Restart the app and verify /api/ready returns 200
```

### Postgres Production Backup
```bash
pg_dump "$DATABASE_URL" --format=custom --file="vexi-$(date +%Y%m%d).dump"
pg_restore --clean --if-exists --dbname="$DATABASE_URL" vexi-YYYYMMDD.dump
```
