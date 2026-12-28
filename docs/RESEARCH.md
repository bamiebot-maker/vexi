# Vexi — Zama FHEVM & BNB Smart Chain Testnet Research

**Verified Date:** 2026-12-28  
**Sources Verified Live:**
- `zama-ai/protocol-registry` (`https://raw.githubusercontent.com/zama-ai/protocol-registry/main/testnet.md`)
- npm registry (`@fhevm/solidity`, `@fhevm/hardhat-plugin`, `@fhevm/hardhat-plugin-v3`, `@zama-fhe/sdk`, `hardhat`)
- Installed headers: `node_modules/@fhevm/solidity/config/ZamaConfig.sol`, `node_modules/@fhevm/solidity/lib/FHE.sol`, `node_modules/@zama-fhe/sdk/package.json`

---

## 1. Confirmed: BNB Smart Chain Testnet (Chain ID 97) Is Live on Zama Protocol

BSC Testnet (`bsc_testnet`, Chain ID `97`) is officially live in `zama-ai/protocol-registry/main/testnet.md` with full FHEVM host contracts deployed:

| Registry Key | Role | Verified BSC Testnet Address |
| :--- | :--- | :--- |
| `BNB_ACL_HOST` | FHEVM ACL (`ACLAddress`) | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` |
| `BNB_FHEVM_EXECUTOR` | FHEVM Coprocessor (`CoprocessorAddress`) | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` |
| `BNB_KMS_VERIFIER` | KMS Verifier (`KMSVerifierAddress`) | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` |
| `BNB_INPUT_VERIFIER` | Input Proof Verifier | `0xDd378841F0125656b97818d9d371e1027Df4c424` |
| `BNB_HCU_LIMIT` | Homomorphic Computation Unit Limit | `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E` |
| `BNB_PROTOCOL_CONFIG` | Protocol Config | `0xC320dd3d4e15D8E4c20dff42fE09Aa936A88b3ED` |
| `BNB_CONFIDENTIAL_USDC_MOCK` | Zama cUSDCMock Wrapper | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| `BNB_TOKEN_WRAPPER_REGISTRY` | Confidential Token Wrappers Registry | `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43` |

- **Shared Testnet Relayer:** Requires **no API key** for BSC Testnet presets in `@zama-fhe/sdk`.

---

## 2. Exact Current Package Versions & Tooling Findings

| Package | Latest on npm (Dec 2026) | Version Used in Vexi | Notes |
| :--- | :--- | :--- | :--- |
| `@fhevm/solidity` | `0.14.9` (`0.13.4` on `latest` dist-tag) | `0.11.1` | Required exact peer (`^0.11.1`) for `@fhevm/hardhat-plugin@0.4.2` (Hardhat v2). |
| `@fhevm/hardhat-plugin` | `0.4.2` | `0.4.2` | Hardhat v2 plugin + `@fhevm/mock-utils@0.4.2` + `ethers@^6.16.0` for local FHEVM mock testing. |
| `@fhevm/hardhat-plugin-v3` | `0.14.2` | Not used | Hardhat v3 + `viem` ecosystem; we chose Hardhat v2 + `ethers v6` for stable Windows/Node 24 mock execution. |
| `@zama-fhe/sdk` | `3.10.0` | `3.10.0` | Replaces deprecated `@zama-fhe/relayer-sdk` (npm prints deprecation warning pointing to `@zama-fhe/sdk`). Exposes `./node`, `./web`, `./chains`, `./ethers`, `./viem`. |

### Critical Spec Correction Caught During Verification
- **What the initial spec assumed:** Inheriting `ZamaEthereumConfig` from `@fhevm/solidity/config/ZamaConfig.sol` works out-of-the-box on BSC Testnet.
- **What the actual source code (`ZamaConfig.sol:16-25`) does:** In `@fhevm/solidity@0.11.1`, `ZamaEthereumConfig` only handles `block.chainid == 1`, `11155111` (Sepolia), and `31337` (Hardhat local) — deploying to `chainid == 97` reverts with `ZamaProtocolUnsupported()`.
- **What we changed:** Built `contracts/VexiZamaConfig.sol`, which calls `FHE.setCoprocessor(...)` with the verified `zama-ai/protocol-registry` BSC Testnet addresses on `chainid == 97` and delegates to `ZamaConfig.getEthereumCoprocessorConfig()` on `chainid == 31337` so both local mock tests and live BSC Testnet deployments work cleanly.

---

## 3. Verified Solidity FHE API (`@fhevm/solidity/lib/FHE.sol`)

- **Encrypted inputs:** `externalEuint64` + `bytes calldata inputProof` → unwrapped via `FHE.fromExternal(encryptedAmount, inputProof)`. Proofs are bound to `(contractAddress, msg.sender)`.
- **Arithmetic & comparisons:** `FHE.add`, `FHE.sub`, `FHE.ge`, `FHE.le`, `FHE.and`, `FHE.select(ebool cond, euint64 a, euint64 b)`, `FHE.asEuint64(uint64)`.
- **Initialization check:** `FHE.isInitialized(euint64)` checks whether a storage slot has ever been written (avoids redundant ops or distinguishes unset daily cap = unlimited vs explicit cap).
- **ACL permissions (mandatory on every new handle):**
  - `FHE.allowThis(handle)` — lets the contract read/compute on the stored handle in future transactions.
  - `FHE.allow(handle, address)` — grants user-decryption permission to `address` (our `operator` relayer, and optionally a linked `vaultOwner`).
  - **Pitfall:** Every FHE operation (`FHE.add`, `FHE.sub`, `FHE.select`) produces a **brand-new ciphertext handle**. You MUST re-apply `FHE.allowThis` and `FHE.allow` on every updated storage variable (`_balances`, `_dailySpent`, `_dailyCap`) after every write, or the next tx / decryption call will fail with an ACL error.

---

## 4. Known Pitfalls & How Vexi Handles Them

1. **Gas & HCU (Homomorphic Computation Unit) Costs:**
   - Every FHE op (`ge`, `le`, `add`, `sub`, `select`) consumes both EVM gas and Zama HCU budget (`BNB_HCU_LIMIT`).
   - Keeping values in `euint64` (instead of `euint256`) dramatically reduces HCU and gas cost while supporting up to `18,446,744,073,709.551615 cUSDT` (at 6 decimals — over \$18 trillion).
   - BSC Testnet requires an explicit minimum gas price floor (e.g. `1 gwei` / `>= 0.1 gwei`) in `hardhat.config.ts`.
2. **Overflow & Underflow Protection with Encrypted State:**
   - In `transferConfidential`, we check `FHE.ge(fromBal, amount)` before subtracting, and check `newSpent = FHE.add(spentToday, amount)` against `FHE.ge(newSpent, spentToday)` (guards against `uint64` wraparound on `spentToday + amount`) and `FHE.le(newSpent, cap)` when a daily cap is set.
   - Using `FHE.select(ok, amount, zero)` ensures **neither balance insufficiency nor cap exceedance reverts** — preventing side-channel balance probing.
3. **Daily-Cap Window Reset:**
   - Track plaintext `uint64 currentDay = uint64(block.timestamp / 1 days)`.
   - If `lastSpendDay[fromHash] < currentDay`, treat `spentToday` as `FHE.asEuint64(0)` and update `lastSpendDay[fromHash] = currentDay`.
   - Trade-off documented in `DESIGN_NOTES.md`: the UTC day index of the last transfer is public (already inferable from block timestamps anyway), while the spent amount and cap remain fully encrypted.

---

## 5. Africa's Talking USSD & SMS Webhook Specifications (Verified 2026-12-28)

### USSD Callback (`POST /api/ussd`)
- **Encoding:** `application/x-www-form-urlencoded` (Express `express.urlencoded({ extended: false })`).
- **Fields:** `sessionId`, `serviceCode`, `phoneNumber` (E.164), `text` (`*`-delimited cumulative input history: `""` on initial dial, then `"1"`, `"1*Mama"`, `"1*Mama*25"`, etc.), optional `networkCode`.
- **Response:** `Content-Type: text/plain`, body MUST start with `CON ` (keep session open) or `END ` (close session).
- **Timeouts & Limits:** Telco gateways abort individual USSD hops after ~5–10s (often 5s on MTN/Airtel Nigeria via Africa's Talking) and expire idle sessions after ~60–180s. Because BSC Testnet FHE transactions + Zama coprocessor encryption can exceed 5–10s under load, Vexi validates PIN/guardrails synchronously (<50ms), enqueues the transaction into persistent `tx_queue`, responds immediately with `END Processing... You will receive an SMS confirmation shortly.`, and delivers the confirmed tx reference via outbound SMS.

### Incoming SMS Callback (`POST /api/sms`)
- **Encoding:** `application/x-www-form-urlencoded` (we also accept `application/json` for direct API callers/tests).
- **Fields:** `from` (sender E.164), `to` (or `recipient`), `text` (or `message`), `id` (unique gateway message ID — used for duplicate-delivery deduplication), `date`, optional `linkId`.
- **Webhook Authenticity (Important Gap):** Africa's Talking does **not** attach an HMAC signature header on standard USSD/SMS webhooks. Standard mitigation is configuring an unguessable callback token (`?token=<VEXI_WEBHOOK_SECRET>` or `x-vexi-webhook-secret` header) validated in constant time, combined with strict payload validation and per-phone rate limiting.
