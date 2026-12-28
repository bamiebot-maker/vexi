# Vexi — Red-Team Threat Model, Attack Review & Secret Rotation Runbook

**Scope:** `server/` and relayer (`VexiVault.sol` closed in prior contract audit).  
**Review Date:** 2026-12-28  
**Automated Attack Suite:** `test/redteam.test.ts` (all attack tests verified failing before fixes and passing after).

---

## 1. Protected Assets
1. **User `cUSDT` balances & transfer amounts** (stored as Zama FHEVM `euint64` ciphertexts on BSC Testnet; never persisted in plaintext in SQLite/Postgres).
2. **User identity linkage** (`phoneE164 <-> phoneHash`): `VEXI_PHONE_PEPPER` (256-bit secret) + AES-256-GCM encrypted `phone_e164` / `target_phone_e164` fields in DB.
3. **User 4-digit PINs** (`scrypt(N=32768, r=8, p=1)` with 128-bit per-user salt; never logged, never stored in sessions).
4. **Hot relayer private key (`BSC_TESTNET_PRIVATE_KEY`)** (sponsors gas, submits operator txs, decrypts balances for USSD/SMS users).
5. **Webhook shared secret (`VEXI_WEBHOOK_SECRET`)** (authenticates Africa's Talking callbacks to `/api/ussd` and `/api/sms`).

---

## 2. Threat Actors & Honest Residual Risk

| Threat Actor | What They Can Do Today | What They Cannot Do | Stopping Controls | Honest Residual Risk |
| :--- | :--- | :--- | :--- | :--- |
| **SIM-Swapper** (hijacks victim's SIM/caller ID) | Initiate USSD/SMS sessions as the victim's phone number; if they ALSO shoulder-surfed the 4-digit PIN, drain up to the user's on-chain `dailyCap` per UTC day to whitelisted contacts (or any number if whitelist is off). | Brute-force the 4-digit PIN online (blocked after 3 wrong attempts across USSD+SMS and all phone formats); send to non-trusted numbers when eldercare whitelist is enabled; spend above `dailyCap`; move funds after victim calls `LOCK`. | Per-`phoneHash` 3-strike 15-min PIN lockout across channels/formats; on-chain encrypted `dailyCap`; off-chain eldercare whitelist; on-chain `LOCK` kill-switch. | **Max daily loss** without PIN: `0 cUSDT`. With stolen PIN + whitelist on: `0 cUSDT` to attacker's number. With stolen PIN + whitelist off: strictly bounded to `dailyCap` (e.g. `50 cUSDT/day`) until victim triggers `LOCK` or support calls `emergencyFreezeVault`. |
| **Malicious Insider with DB Access** (SQLite/Postgres dump, no `.env`) | Read `phone_hash`, `pin_salt`, `pin_hash`, `tx_hash`, session metadata, and `enc:...` blobs. Can offline-crack a single user's 4-digit PIN (~133 ms/guess on 1 core -> ~22 min single-core, ~2 min on 16 cores). | Read plaintext phone numbers (`phone_e164` & `target_phone_e164` are AES-256-GCM encrypted with key derived from `VEXI_PHONE_PEPPER`), read plaintext balances or completed transfer amounts (never stored), or submit on-chain txs (no relayer key). | AES-256-GCM DB field encryption (`VexiStore`); zero plaintext balances in DB; `tx_queue.amount_units` nulled on confirm/fail; `scrypt(N=32768, r=8, p=1)`. | Because 4-digit PINs have only `10,000` combinations, an insider with DB access can still crack a PIN offline if they also obtain the victim's SIM. Production deployments must restrict DB backups and run DB + `.env` secrets in separate IAM boundaries. |
| **Compromised Relayer Key (`operator`)** | Submit `transferConfidential`, `depositConfidential`, `setDailyCap`, `clearDailyCap`, `setFrozen` up to `maxOperatorTxsPerDay`; decrypt existing ciphertext handles where the old `operator` already had ACL. | Bypass `frozen` vaults once owner calls `pause()` or `emergencyFreezeVault`; exceed `maxOperatorTxsPerDay`; upgrade the contract (immutable); prevent `owner` (cold multisig) from rotating `operator`. | Cold `owner` multisig separation; `pause()` circuit breaker; `setMaxOperatorTxsPerDay(N)`; `setOperator(newKey)` + `syncOperatorAcl`. | Before `owner` detects compromise and calls `pause()`, a compromised hot key can move funds within `maxOperatorTxsPerDay` and decrypt previously-ACL'd handles (Zama ACL cannot retroactively revoke old handles until overwritten). |
| **Network / On-Chain Observer** (watches BscScan & RPC) | See pseudonymous `bytes32 phoneHash` pairs, tx timing, frequency, `hasDailyCap`, `frozen`, `lastSpendDay`, and relayer address. | See phone numbers (256-bit pepper), balances, transfer amounts, daily cap values, or whether a transfer succeeded vs settled as a silent `0`-transfer (identical logs & constant-path gas). | Zama FHEVM `euint64` encryption; `FHE.select` silent-zero transfers; 256-bit salted `phoneHash`. | Metadata graph analysis (timing/frequency correlation) remains possible on public BSC Testnet. |
| **Phone-Number Enumerator** | If they have access to a valid telco SIM / Africa's Talking sandbox, send `Balance` or dial `*code#` to see `"No Vexi account found"` vs `"Enter PIN"` (throttled by persistent per-phone rate limit). | Probe `/api/ussd` or `/api/sms` directly over the public internet (`401` without `VEXI_WEBHOOK_SECRET`), or enumerate on-chain `phoneHash` values offline without the 256-bit pepper. | Constant-time SHA-256 `VEXI_WEBHOOK_SECRET` verification (fail-closed in prod); persistent multi-instance rate limiting; 256-bit pepper. | Telco-level enumeration via many SIMs is a known UX tradeoff (`MEDIUM`, RT-6) because legitimate unregistered users need onboarding feedback on USSD. |
| **Spammer / DoS Attacker** | Send high-volume HTTP requests (rejected at `401` without secret) or oversized/malformed SMS payloads (rejected at `>500` chars). | Trigger ReDoS on SMS regexes, exhaust single-instance memory maps, or cause duplicate on-chain spends via concurrent webhook floods. | `MAX_SMS_LENGTH = 500`; `express.json({ limit: "64kb" })`; persistent DB-backed sliding-window rate limits; atomic `claimSmsDedup` + `tx_queue` `idempotency_key`. | High-rate HTTP floods at the TLS/TCP edge still require CDN/WAF rate limiting (Cloudflare / Vercel Firewall) in front of Express. |
| **Rogue Merchant** (tricks victim into sending manipulated SMS text) | Give victim a crafted SMS containing hidden BiDi overrides (`\u202E`), zero-width chars, prompt-injection text, or tricky number formats (`1,000`, `1e5`, fullwidth digits). | Bypass `containsPromptInjection` via zero-width obfuscation, spoof the confirmation text with BiDi overrides, or force an LLM to output `pin_reply` or skip the 2-step PIN confirmation. | Rejects BiDi overrides & control chars (`hasUnsafeUnicode`); strips zero-width + NFKC before injection check; strict Zod schema blocks LLM `pin_reply`; 2-step human confirmation displays resolved recipient & formatted `cUSDT` amount. | Social engineering (convincing a user to confirm a genuinely plain `"Send 100 to +234..."` prompt) cannot be solved purely in software; `dailyCap` and eldercare whitelist bound damage. |

---

## 3. Secrets, Supply Chain & Rotation Procedures

### Git History Secret Scan & Supply Chain Audit
- **Git history scan (`git log -p --all`):** **0 real secrets** found in commit history. `.env` is gitignored and never committed.
- **Production dependency audit (`npm audit --omit=dev`):** **0 vulnerabilities** (`package-lock.json` integrity verified).
- **DevDependency audit (`npm audit`):** 21 dev-only advisories (2 high: `serialize-javascript` via `mocha`, `tmp` via `solc`/`hardhat@2.24.0`; 3 moderate: `glob`/`minimatch`; 16 low: `cookie`/`elliptic` in `hardhat`). None are bundled or executed in production (`server/`), and upgrading `hardhat` to v3 is blocked by `@fhevm/hardhat-plugin@0.4.2`.

### Secret Storage & Rotation Procedures
1. **Webhook Secret (`VEXI_WEBHOOK_SECRET`):**
   - Store in platform secret manager (Vercel/Fly/AWS Secrets Manager), never in code/DB.
   - **Rotation:** Generate a new 32-byte random secret, update Africa's Talking callback URL (`?token=...`) and server env during a brief maintenance window (or support dual-secret validation `VEXI_WEBHOOK_SECRET_NEXT` during rollout).
2. **Relayer Key (`BSC_TESTNET_PRIVATE_KEY`):**
   - Store in KMS/HSM in production; keep only small native gas balance in hot wallet.
   - **Rotation:** Cold `owner` calls `pause()` -> `setOperator(newOperator)` -> deploy new key to server -> run `syncOperatorAcl(phoneHash)` for active vaults -> `unpause()`.
3. **Phone Pepper (`VEXI_PHONE_PEPPER`) — The Pepper Rotation Problem:**
   - **Why naive rotation breaks:** `phoneHash = keccak256(pepper || phoneE164)` is the **primary key of on-chain vaults** in `VexiVault.sol`. Changing `VEXI_PHONE_PEPPER` in-place makes every existing user compute a brand-new `phoneHash` with `0` on-chain balance!
   - **Real rotation procedure (versioned pepper + on-chain migration):**
     1. Maintain a versioned pepper map (`VEXI_PHONE_PEPPER_V1`, `VEXI_PHONE_PEPPER_V2`) and store `pepper_version` per user row.
     2. New registrations immediately use `V2`.
     3. For existing `V1` users, either on next authenticated login (or via an admin migration sweep with `V1` + `V2` loaded in memory), compute `oldHash = H(V1, phone)` and `newHash = H(V2, phone)`, execute `transferConfidential(oldHash, newHash, fullBalance)` on-chain, migrate aliases/whitelist to `newHash`, re-encrypt `phone_e164` with the `V2` DB field key, and set `pepper_version = 2`.
     4. Once all `V1` vaults have `0` balance, retire `V1`.

---

## 4. Red-Team Findings Table

| ID | Severity | File:Line | Issue | Status |
| :--- | :---: | :--- | :--- | :---: |
| **RT-1** | **HIGH** | `server/sms.ts:36-41, 246-256` | Zero-width chars (`\u200B`) bypassed `containsPromptInjection`; BiDi overrides (`\u202E`) allowed confirmation spoofing; unbounded 64KB SMS strings risked regex CPU/ReDoS. | **FIXED** (verified by `test/redteam.test.ts`: failed before, passes after) |
| **RT-2** | **HIGH** | `server/app.ts:25-30` | `timingSafeMatch` returned early on `a.length !== b.length`, leaking `VEXI_WEBHOOK_SECRET` length via timing side channel. | **FIXED** (constant-time SHA-256 `timingSafeEqual`) |
| **RT-3** | **HIGH** | `server/sms.ts:183-213`, `server/db.ts` | Non-atomic SMS dedup check-then-write allowed concurrent duplicate webhook deliveries with the same `id` to execute simultaneously. | **FIXED** (atomic `claimSmsDedup` in `BEGIN IMMEDIATE`; verified failed before, passes after) |
| **RT-4** | **HIGH** | `server/pin.ts:41-53` | `scrypt` cost `N=16384` was light for a 4-digit PIN space, and `verifyPinHash` fast-returned (`0.01ms`) on malformed PINs instead of running scrypt. | **FIXED** (`N=32768, r=8, p=1` ~133ms/guess + constant-time dummy scrypt on invalid format; verified failed before, passes after) |
| **RT-5** | **HIGH** | `server/db.ts:199, 238`, `server/index.ts:16` | Plaintext `phone_e164` and `target_phone_e164` were stored alongside `phone_hash` in SQLite/Postgres, allowing a DB-only dump to de-anonymize on-chain `phoneHash`es without the pepper. | **FIXED** (AES-256-GCM at-rest field encryption in `VexiStore` wired in `server/index.ts`; verified raw SQLite bytes contain zero plaintext phone numbers) |
| **RT-6** | **MEDIUM** | `server/ussd.ts:95-99`, `server/sms.ts:231-235` | Unregistered numbers receive `"No Vexi account found"` before PIN entry (user enumeration oracle for authenticated/telco callers). | **OPEN (Accepted UX Tradeoff)** — blocked for external HTTP by `VEXI_WEBHOOK_SECRET`, throttled per-phone via persistent rate limits |
| **RT-7** | **MEDIUM** | `server/sms.ts:127-148` | Plain SMS PIN replies traverse GSM/SS7 in cleartext and remain in handset Sent folder until deleted. | **OPEN (Protocol Constraint)** — mitigated by 2-step 2-min challenge-response, `dailyCap`, whitelist, and `LOCK` |
| **RT-8** | **LOW** | `package.json` (`devDependencies`) | 21 transitive advisories in Hardhat v2 / Mocha / Solc dev tooling (`0` in production runtime `npm audit --omit=dev`). | **OPEN (Upstream Dev-Only)** — awaiting `@fhevm/hardhat-plugin` Hardhat v3 stabilization |
