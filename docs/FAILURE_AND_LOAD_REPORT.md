# Vexi — Failure Injection & Load Test Report

**Measured Date:** 2026-12-28  
**Automated Failure Suite:** `test/ops-failure-injection.test.ts` (plus `test/production-architecture.test.ts`)  
**Load Test Script:** `npm run load:test` (`scripts/loadTest.ts`)

---

## 1. Failure Injection Matrix (Verified by Automated Tests)

| Failure Scenario | User-Facing Behavior (USSD / SMS) | Recovery Path & Fund Safety | Test Verification |
| :--- | :--- | :--- | :--- |
| **Relayer RPC down (transient)** | USSD responds immediately: `END Processing transfer of X cUSDT to Y. You will receive an SMS confirmation shortly.` | `TxQueueWorker` retries with exponential backoff; confirms automatically once RPC recovers and sends SMS receipt. Zero funds lost. | `test/ops-failure-injection.test.ts` |
| **Relayer RPC down (permanent > `maxAttempts`)** | USSD initially acknowledges processing; once retries exhaust, user receives explicit failure SMS (`Your transfer request could not be completed. Please try again.`). Never fails silently. | Job marked `failed`, transient `amount_units` & `notify_phone` cleared. | `test/ops-failure-injection.test.ts` |
| **RPC slow (150ms–10s)** | USSD responds in `<50ms` (never hits Africa's Talking 5s USSD hop timeout). | Background queue executes and notifies via SMS. | `test/ops-failure-injection.test.ts` |
| **Transaction stuck or dropped** | User receives SMS receipt once replacement confirms. | Past `TX_STUCK_TIMEOUT_MS`, `TxQueueWorker` re-submits on the **exact same nonce** with a **+25% gas price bump**. | `test/ops-failure-injection.test.ts`, `test/production-architecture.test.ts` |
| **Zama relayer unavailable (`encrypt`/`decrypt` error)** | USSD/SMS returns clean error: `END Request could not be completed. Please try again.` (zero stack traces or secrets leaked). | Server remains healthy (`/api/ready` = `200`); next request succeeds once Zama relayer recovers. | `test/ops-failure-injection.test.ts` |
| **DB write lock contention (`SQLITE_BUSY`)** | Transparent to user (no 500 error). | `PRAGMA journal_mode = WAL` + `PRAGMA busy_timeout = 5000` waits cleanly for brief concurrent write locks. | `test/ops-failure-injection.test.ts` |
| **Africa's Talking duplicate/concurrent webhook retries** | SMS returns `{ duplicate: true, reply: <cached> }`; USSD returns cached `END` reply. | Atomic `claimSmsDedup` (`BEGIN IMMEDIATE`) + `tx_queue.idempotency_key` `UNIQUE` constraint guarantee at-most-once execution. | `test/production-architecture.test.ts`, `test/redteam.test.ts` |
| **Process killed mid-transaction** | User still receives SMS confirmation after restart. | On restart, `TxQueueWorker` checks `getReceiptStatus(txHash)` on `submitted` rows; confirms without double-submitting if mined. | `test/production-architecture.test.ts` |
| **Catastrophic DB corruption** | Restored cleanly from verified snapshot. | Online `VACUUM INTO` backup + SHA-256 checksum verification (`scripts/backupDb.ts`). | `test/ops-failure-injection.test.ts` |

---

## 2. Live Load Test Results (`npm run load:test`)

Measured locally on a single Node.js 22 process (`SQLite WAL` + AES-256-GCM phone encryption + `scrypt(N=32768, r=8, p=1)` + `TxQueueWorker`):

| Workload | Total Reqs | Concurrency | Success / Error | Throughput | p50 | p95 | p99 | Max |
| :--- | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: |
| **USSD menu navigation (no PIN)** | 200 | 20 | `200 / 0` | `40.3 req/s` | `344.3 ms` | `941.6 ms` | `1133.1 ms` | `1133.3 ms` |
| **SMS command burst (parser + DB)** | 200 | 20 | `200 / 0` | `60.2 req/s` | `259.7 ms` | `901.9 ms` | `907.9 ms` | `908.0 ms` |
| **USSD PIN confirm + async enqueue** | 30 | 10 | `30 / 0` | `4.7 req/s` | `2213.9 ms` | `2235.0 ms` | `2237.0 ms` | `2237.0 ms` |

- **Background queue settlement:** `30 / 30` confirmed (`0` failed), `p50 = 3166 ms`, `p95 = 5384 ms`.

### First Bottleneck & Honest Capacity Limit
1. **First bottleneck:** Synchronous `crypto.scryptSync(N=32768, r=8, p=1)` (~133 ms per PIN verification) blocks the single Node.js event loop, capping one Node process at **`~4.7–7.5` PIN-authenticated requests/sec** (`p95 = 2.2s` at 10 concurrent PIN requests — still safely below Africa's Talking's 5s USSD hop timeout).
2. **Second bottleneck (on-chain):** Single hot `operator` EOA nonce serialization caps on-chain throughput to BSC Testnet's block time + Zama coprocessor latency (`~1–3 txs/sec` sustained per operator wallet).
3. **Scaling path:** Run multiple stateless Express instances behind Postgres (`DATABASE_URL`) to scale PIN verification linearly across CPU cores, and add a small pool of `operator` hot wallets if sustained on-chain volume exceeds ~2 txs/sec.
