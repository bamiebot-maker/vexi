# Vexi — Critical Design Review & Threat Model

This document gives an honest engineering review of Vexi's privacy, trust, and security boundaries. Nothing here is overclaimed: where a guarantee is only off-chain, it is explicitly labeled off-chain.

---

## 1. `phoneHash = keccak256(pepper || phone)` — Small Search Space Risk

**The problem:** E.164 phone numbers have very low entropy. Nigerian mobile numbers (`+234` + 3-digit operator prefix + 7 digits) have roughly `~10^8` active combinations. An unsalted `keccak256(phone)` can be brute-forced on a single consumer GPU in seconds, de-anonymizing every vault on BscScan.

**Our decision:**
- Compute `phoneHash = keccak256(abi.encodePacked(VEXI_PHONE_PEPPER, normalizedE164Phone))` off-chain using a **256-bit cryptographically random server-side pepper** (`VEXI_PHONE_PEPPER`, 32 bytes hex).
- **Where the pepper lives:** Stored only as a server-side secret environment variable (`VEXI_PHONE_PEPPER` in `.env` locally, encrypted secret manager / Vercel / Fly secret in production). It is **never** committed to Git, never sent to the browser, and never written to the blockchain.
- **Honest trade-off:**
  - If an attacker only watches BSC Testnet, they cannot reverse `phoneHash` to a phone number without the 256-bit pepper.
  - **If the server pepper leaks**, an attacker can build a rainbow table over Nigerian phone numbers and link every historical `phoneHash` on-chain to a real phone number (though balances and transfer amounts still remain FHE-encrypted).
  - Rotating the pepper breaks deterministic pre-creation lookup unless vaults are migrated, so `VEXI_PHONE_PEPPER` must be treated as a Tier-1 secret (same sensitivity as a KMS root key).

---

## 2. On-Chain vs. Off-Chain Guarantees (No Overclaiming)

| Security Control | Enforced On-Chain? | Enforced Off-Chain? | Honest Explanation |
| :--- | :---: | :---: | :--- |
| **Balance & transfer amount confidentiality** | **Yes** | No | Stored as `euint64` ciphertexts under Zama FHEVM; arithmetic runs homomorphically via `FHE.add`, `FHE.sub`, `FHE.ge`, `FHE.le`, `FHE.select`. |
| **No revert-based balance leak** | **Yes** | No | `transferConfidential` never reverts on insufficient funds or daily-cap overflow; it uses `FHE.select(ok, amount, 0)` so failed transfers settle as silent 0-amount transfers. |
| **Encrypted daily spending cap & 24h reset** | **Yes** | Also checked | Enforced inside `VexiVault.sol` using `block.timestamp / 1 days` window + encrypted `_dailySpent` vs `_dailyCap`. |
| **Vault freeze / `LOCK` kill-switch** | **Yes** | Also checked | `frozen[phoneHash] == true` reverts outbound transfers on-chain until explicitly unfrozen. |
| **4-digit user PIN verification** | **No** | **Yes** | Checked off-chain by the Vexi relayer (`scrypt` hash with per-user salt) before signing a transaction. The smart contract cannot verify a user's PIN without exposing it or adding heavy ZK proofs. |
| **Contact whitelist / eldercare rules** | **No** *(Phase 1)* | **Yes** | Enforced off-chain by the SMS/USSD relayer before submission (can optionally be moved on-chain as `mapping(bytes32 => mapping(bytes32 => bool))` in a later phase, at the cost of revealing the social graph on-chain). |
| **Phone ownership / SIM-swap defense** | **No** | **Partial** | Telecom USSD/SMS caller ID proves SIM possession, not human identity. PIN + on-chain daily cap + `LOCK` command mitigate damage from SIM swaps, but cannot prevent a telco insider who also knows the user's PIN. |

---

## 3. What Remains Visible On-Chain (Metadata Leakage)

Even with Zama FHEVM encrypting all amounts and balances, BSC Testnet is a public blockchain. Any observer watching `VexiVault` on BscScan can still see:
1. **Pseudonymous `bytes32 phoneHash` handles** passed as calldata/events for `fromHash` and `toHash`.
2. **Transaction graph & timing:** which `phoneHash` interacts with which `phoneHash`, how often, and at what exact UTC timestamp (e.g. a weekly payroll pattern).
3. **Public boolean state:** whether a `phoneHash` is `frozen` (`LOCK`ed), and the plaintext `lastResetDay` (`block.timestamp / 1 days`) when its daily window last rolled over.
4. **Gas usage and relayer address:** every transaction originates from the Vexi relayer EOA (`operator`), and gas used reveals which function was called (`deposit`, `transfer`, `setDailyCap`, `setFrozen`).

We explicitly document this in our README and pitch so we never falsely claim "total metadata anonymity."

---

## 4. Balance Checking & Decryption Rights (Relayer Custody Reality)

**How Zama user decryption works:** Only an address explicitly granted ACL permission via `FHE.allow(handle, addr)` can sign an EIP-712 re-encryption request to Zama's KMS/relayer and decrypt a ciphertext handle.

**Why a feature phone cannot hold an Ethereum private key:** A \$10 Nokia phone running USSD (`*384*8394#`) or plain SMS has no browser, no WASM, no secp256k1 signer, and no internet.

**Our Phase 1 architectural decision (honest trade-off):**
- `VexiVault.sol` grants ACL decryption rights (`FHE.allow(balanceHandle, operator)`) to the **designated Vexi `operator` (relayer) address** (and optionally to a self-custodial `vaultOwner` EOA if a smartphone user later links a wallet and upgrades out of USSD-only custody).
- When a USSD/SMS user enters their PIN and requests `Check Balance`, the Vexi backend uses the `operator` signer to request user-decryption from Zama's KMS, formats the plaintext balance in the USSD `END` response, and **never stores plaintext balances in the database**.
- **Honest label:** For feature-phone users, Vexi is **publicly confidential (zero on-chain leakage)** with **relayer-assisted custody** — NOT pure trustless self-custody. Users who later get a smartphone can bind an EOA (`linkOwner`) to claim self-custodial decryption rights.

---

## 5. Relayer (`operator`) Key Trust & Risk Model

**What the `operator` key can do:**
- Submit `depositConfidential`, `transferConfidential`, `setDailyCap`, and `setFrozen` calls on behalf of USSD/SMS users (and sponsor tBNB gas).
- Decrypt balances for vaults where `operator` has ACL permission.

**What the `operator` key CANNOT bypass once set:**
- If a vault is `frozen`, `transferConfidential` reverts until explicitly unfrozen.
- `transferConfidential` always enforces the on-chain encrypted `_balances` and `_dailyCap` checks via `FHE.select` (even if the relayer submits an over-balance or over-cap transfer, the contract silently moves `0`).

**Mitigations for production hardening:**
- Separate `owner` (cold multisig admin who can rotate `operator` or pause) from `operator` (hot relayer key that only holds small tBNB gas funds).
- Keep the `operator` private key exclusively in server secrets (`.env` locally, HSM/KMS in production), never in client code or Git.
- Rate-limit USSD/SMS endpoints and require `scrypt` PIN verification + lockout after 3 failed PIN attempts before the relayer signs any transaction.

---

## 6. SMS PIN Authentication Model (2-Step Challenge-Response Tradeoff)

**The dilemma:** Plain SMS is unencrypted over SS7/GSM and stays visible in the user's Sent Messages inbox on the handset. Putting the PIN inline (`"Send 25 to Mama 4321"`) leaks the PIN alongside the command and lets an ambiguous or LLM-parsed intent execute without the user ever verifying the parsed recipient and amount.

**Our decision: 2-Step Ephemeral Challenge-Response**
1. User sends a plain command: `"Send 25 to Mama for rent"` (or `"Balance"`, `"Cap 100"`, `"Lock"`, `"Unlock"`).
2. Vexi parses the intent (deterministic parser first; optional LLM fallback strictly validated by Zod), resolves aliases, stores a **2-minute pending challenge** in SQLite (`sessions` — storing only `{ kind, to, amountUnits }`, **never** a PIN), and replies with a plain confirmation prompt:
   - `"Confirm: Send 25.00 cUSDT to Mama (+234809...)? Reply with your 4-digit PIN within 2 min, or reply CANCEL."`
3. User replies with only their 4-digit PIN (`"4321"`). Vexi validates the PIN against the `scrypt` hash, deletes the pending challenge immediately, executes on-chain, and replies with a short receipt.

**Why this is the safest practical tradeoff for plain SMS:**
- **Prompt-injection immune:** Even if hostile text is injected into an SMS, the LLM can only output a Zod-validated intent (`send | balance | cap | lock | unlock`) which ALWAYS requires a separate human PIN reply after seeing the exact parsed recipient & amount.
- **Zero PIN persistence:** PINs are never stored in `sessions`, never echoed back in SMS/USSD replies, and never written to server logs.
- **Honest limitation:** SMS itself is still cleartext on the telecom radio/SS7 layer and visible in the phone's Sent folder until deleted. Users should delete PIN SMS replies on shared phones, and `VexiVault.sol`'s on-chain daily cap + `LOCK` kill-switch cap worst-case exposure.

---

## 7. Multi-Instance Persistence & Async USSD Settlement (Production Architecture)

### Why SQLite (Local) + Postgres (Production) Without Redis
- Vexi's throughput is telecom-paced (USSD/SMS requests per second, not 100k RPS HFT). Adding Redis introduces a second stateful cluster to operate, back up, and secure with no real benefit at this scale.
- Storing `rate_limits`, `sessions`, `users` (PIN lockout counters), and `tx_queue` inside the same transactional SQL database (SQLite in `WAL` mode locally; Postgres via `DATABASE_URL` in production) gives **atomic multi-instance consistency** (`UNIQUE` constraints on `idempotency_key`, transactional row claiming, shared sliding-window rate limits) with a single operational dependency.

### Why USSD Uses Async Execution + Outbound SMS Confirmation
- Africa's Talking USSD hops time out at ~5–10 seconds, whereas BSC Testnet FHEVM transactions (FHE proof generation + block inclusion + confirmation) can take 4–15 seconds.
- On the final PIN step of a state-changing USSD operation (`Send`, `Set Daily Cap`, `Lock`, `Unlock`), Vexi validates PIN, freeze state, whitelist, and idempotency synchronously (<20ms), persists a `pending` row in `tx_queue`, and immediately returns `END Processing your request... You will receive an SMS confirmation shortly.`
- The background `TxQueueWorker` submits the transaction with monotonic nonce tracking, +20% gas safety margin, exponential backoff retries, and stuck-tx gas bump replacement, then sends the short plain SMS receipt via Africa's Talking once confirmed (or failed).
- **Crash safety:** If the server restarts while a job is `pending` or `submitted`, the queue worker reclaims unfinished jobs on startup using the exact same `idempotency_key`, preventing lost transfers and double-spends.

---

## 8. Smart Contract Semantics, Observable-Leak Audit & Immutability Decision

### Daily-Cap Window Semantics
- Windows align strictly to **UTC midnight** (`uint64 today = uint64(block.timestamp / 1 days)`).
- Multiple transfers within the same UTC day accumulate in `_dailySpent[fromHash]`; a transfer succeeds iff `spentToday + amount <= _dailyCap[fromHash]` (with `uint64` overflow protection) and `fromBal >= amount`.
- On the first transfer at or after `nextMidnight` (`block.timestamp / 1 days > lastSpendDay[fromHash]`), `spentToday` resets to `0` before evaluating the transfer.
- **Lowering a cap mid-window:** `setDailyCap` updates `_dailyCap[fromHash]` immediately without resetting `_dailySpent[fromHash]`. If a user already spent `60 cUSDT` today and lowers their cap to `50 cUSDT`, any further transfer today silently moves `0` (`60 + amount > 50`); at the next UTC midnight, the `50 cUSDT` cap applies cleanly from `0`.

### Observable-Leak Audit (Events, Public State, Reverts & Gas)
| Surface | What an Observer Can Infer | What Remains Hidden |
| :--- | :--- | :--- |
| `Deposited(phoneHash)` | Which `phoneHash` received a deposit and when. | Deposit amount, resulting balance, whether a `uint64` overflow no-op occurred. |
| `Transferred(fromHash, toHash, day)` | Social graph edge `(fromHash -> toHash)`, timing, frequency, and UTC day index. | Transfer amount, balances, and **whether the transfer succeeded or settled as a silent 0-transfer** (insufficient funds or over-cap). |
| `DailyCapUpdated(phoneHash, active)` / `hasDailyCap` | Whether a vault has a daily cap enabled (`true`/`false`). | The cap value itself (`_dailyCap`) and daily spent (`_dailySpent`). |
| `VaultFreezeChanged(phoneHash, frozen)` / `frozen` | Whether a vault is currently frozen (`LOCK`ed). | Reason for freeze or underlying balance. |
| Reverts (`VaultFrozen`, `SelfTransfer`, `ContractPaused`, `OperatorDailyLimitExceeded`) | Public preconditions only (freeze state, pause state, operator quota). | **Never** reverts on encrypted balance or encrypted cap checks. |
| Gas pattern | Distinguishes capped (`hasDailyCap == true`) vs uncapped transfers (already public via `hasDailyCap`), and cold vs warm recipient slots. | **Zero gas leak between success and failure:** warm `transferConfidential` success, insufficient-funds silent-zero, and over-cap silent-zero execute the exact same FHE instruction path and consume **identical gas** (verified in `test/VexiVault.invariants.test.ts` and `docs/GAS_REPORT.md`). |

### Immutability Decision (Why `VexiVault` Is NOT Upgradeable)
- **Decision:** Keep `VexiVault.sol` **immutable** (no UUPS / Transparent proxy) for testnet and v1 production.
- **Reasons:**
  1. An upgradeable proxy lets a compromised upgrade key replace `transferConfidential` with a contract that drains or exposes encrypted handles — turning an operational key compromise into total protocol compromise.
  2. Proxy patterns add storage-layout collision and initializer front-running risks for minimal benefit on a ~270-line vault contract.
  3. Operational flexibility is already covered without proxies via `setOperator` (relayer rotation), `transferOwnership` + `acceptOwnership` (2-step cold-owner handoff), `pause`/`unpause`, `emergencyFreezeVault`, and `setMaxOperatorTxsPerDay`. If a V2 contract is needed later, users can migrate cleanly to a new deployment.

### Emergency Recovery Path for a Compromised Relayer (`operator`) Key
1. **Preventive circuit breaker:** `owner` (cold multisig) configures `setMaxOperatorTxsPerDay(N)` to cap the maximum number of value-moving calls (`depositConfidential` + `transferConfidential`) the hot `operator` key can submit per UTC day.
2. **Immediate halt:** On suspected compromise, `owner` calls `pause()` (`ContractPaused` blocks all `operator` writes immediately) and optionally `emergencyFreezeVault(phoneHash, true)` on targeted accounts.
3. **Key rotation & ACL handoff:** `owner` calls `setOperator(newOperatorAddress)`. While still paused, `newOperator` calls `syncOperatorAcl(phoneHash)` for active vaults so it can decrypt balances immediately upon resume.
4. **Resume:** `owner` calls `unpause()`.
5. **Honest Zama FHEVM ACL limitation:** Zama's ACL contract does not retroactively revoke decryption permissions on *old* ciphertext handles already granted to a previous `operator`. Once rotated, the compromised key cannot submit transactions or decrypt *new* ciphertext handles produced by subsequent deposits/transfers, but any historical handle it previously held ACL on remains decryptable by that old key until overwritten.
