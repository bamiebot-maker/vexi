# Vexi — Hackathon Submission Package

## 1. Project Description
**Vexi** brings confidential digital dollars (`cUSDT`) to any basic GSM feature phone via USSD (`*384*8394#`) and plain SMS — zero smartphone, zero mobile internet, zero app download, and zero seed phrases.

On public blockchains, paying a merchant or sending money home to family exposes your entire net worth and full transaction history forever. Existing crypto-over-USSD prototypes solve accessibility, but still settle in plaintext on public ledgers. Vexi combines **Zama FHEVM on BNB Smart Chain Testnet** with an async, telco-grade USSD/SMS relayer so that balances, transfer amounts, and daily spending caps remain encrypted end-to-end on-chain — while recipients can receive funds *before they ever sign up*.

---

## 2. How Vexi Uses Zama FHE (Technical Specifics)
- **Chain & Host Contracts:** `contracts/VexiZamaConfig.sol` explicitly wires Zama's verified BSC Testnet (Chain ID `97`) host addresses (`BNB_ACL_HOST`, `BNB_FHEVM_EXECUTOR`, `BNB_KMS_VERIFIER`) from `zama-ai/protocol-registry` (fixing a real gap in `@fhevm/solidity@0.11.1`'s `ZamaEthereumConfig`, which only supported Ethereum/Sepolia/Hardhat).
- **Encrypted State (`euint64`):** Every user vault is keyed by a salted `bytes32 phoneHash = keccak256(pepper || E164)` and stores `_balances[phoneHash]`, `_dailyCap[phoneHash]`, and `_dailySpent[phoneHash]` as Zama `euint64` ciphertexts (6-decimal `cUSDT`).
- **Silent Zero-Transfers (`FHE.select`):** In `transferConfidential`, Vexi evaluates balance sufficiency (`FHE.ge(fromBal, amount)`), encrypted daily spending cap (`FHE.le(spentToday + amount, _dailyCap)`), and `uint64` overflow guards homomorphically. If any check fails, `FHE.select(ok, amount, 0)` silently moves `0` without reverting — emitting the exact same `Transferred(fromHash, toHash, today)` event and consuming constant-path gas (`416,463` uncapped / `478,903` capped) so observers cannot probe balances or detect cap hits.
- **Zama SDK & ACL:** `server/zamaRelayer.ts` uses `@zama-fhe/sdk@3.10.0` (`bscTestnet`) to encrypt `euint64` inputs with ZK input proofs, submit gas-sponsored transactions via a monotonic-nonce persistent queue (`server/txQueue.ts`), and decrypt balances via authorized operator EIP-712 permits (never storing plaintext balances in SQLite/Postgres). Users who upgrade to a smartphone can call `linkOwner(phoneHash, eoa)` for self-custodial decryption.

---

## 3. Alignment with AnomaPay Track (*Onchain Privacy Made Easy*)
Vexi abstracts 100% of cryptographic complexity — FHE proofs, gas, nonces, hex addresses, and seed phrases — behind two interfaces 140M+ Nigerians already use daily:
1. **USSD (`*384*8394#`):** Dial, pick `1. Send`, type `Mama`, enter `25`, confirm, enter 4-digit PIN -> instant `END Processing...` response + SMS settlement receipt.
2. **Natural-Language SMS:** Text `"Send 25 to Mama for rent"` -> deterministic parser (with Zod-guarded optional LLM fallback) replies with a plain 2-step confirmation -> reply with 4-digit PIN.

*(Note: Vexi's settlement layer is Zama FHEVM on BSC Testnet rather than `@anomaorg/anoma-app-sdk`; confirm AnomaPay track eligibility for non-SDK UX entries on HackQuest before selecting it as a secondary track.)*

---

## 4. What Makes Vexi Different from Existing Crypto-over-USSD Prototypes
| Feature | Typical Crypto-over-USSD (e.g. Sauki / Machankura) | Vexi |
| :--- | :--- | :--- |
| **On-chain balance & amount privacy** | Public plaintext on-chain | **Zama FHEVM `euint64` encrypted** |
| **Failed transfer leakage** | Reverts reveal insufficient balance | **Silent `0`-transfer (`FHE.select`), constant-path gas** |
| **SIM-swap financial containment** | Rely on PIN alone | **Encrypted on-chain `dailyCap` + `LOCK` kill-switch + eldercare whitelist** |
| **USSD 5–10s telco timeout handling** | Blocks USSD hop waiting for chain | **Async USSD-to-SMS persistent relayer queue with crash recovery** |
| **DB leak protection** | Plaintext phone directory | **AES-256-GCM encrypted phone fields + zero plaintext balances** |

---

## 5. Real-World Impact & Roadmap
- **Impact:** Enables private remittances, discreet family support, and merchant payments for unbanked feature-phone users without exposing household savings on a public ledger.
- **Roadmap:**
  1. **Now:** Fund BSC Testnet deployer (`0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b`), deploy & verify `VexiVault.sol`, and launch Phase 4 Dual-Screen Live Demo UI.
  2. **Q1 2027:** Africa's Talking Nigeria sandbox -> live shortcode pilot with HSM-backed operator keys and Postgres HA deployment.
  3. **Q2 2027:** Local NGN on/off-ramp anchor integration and multi-operator hot-wallet pooling.

---

## 6. Demo Video Script (2:30 — Problem to Live Proof)

- **[0:00 – 0:25] The Hook & Problem:**
  - *"140 million Nigerians live under mobile coverage without using mobile internet — they move money every day by dialing USSD codes on basic phones. Putting them on public crypto solves access, but creates a nightmare: every merchant and relative who receives $5 can open a block explorer and see your entire life savings."*
- **[0:25 – 0:45] Introducing Vexi:**
  - *"Meet Vexi: confidential digital dollars over USSD and plain SMS, powered by Zama FHEVM on BNB Smart Chain. No app, no internet, no seed phrase, and zero exposed balances."*
- **[0:45 – 1:35] Live Walkthrough (Dual-Screen: Feature Phone + Public BscScan Observer):**
  - Show **Receive Before Signup**: Ada dials `*384*8394#`, sends `25 cUSDT` to `Mama` (who has never signed up). USSD returns `END Processing...` immediately; SMS confirmation arrives seconds later.
  - Flip to the **Public Observer / BscScan panel**: show the real transaction hash — only salted `bytes32 phoneHash`es and opaque `euint64` ciphertext handles. Zero phone numbers, zero amounts.
  - Show **SMS Agent**: Ada texts `"Send 15 to Mama for groceries"` -> receives plain confirmation -> replies with 4-digit PIN -> settled.
  - Show **Encrypted Daily Cap & Silent Zero-Transfer**: Ada tries to exceed her `50 cUSDT/day` cap -> transaction **succeeds on-chain with identical logs and gas**, silently moving `0` so an observer cannot even tell the transfer failed.
  - Show **SIM-Swap Containment**: Ada triggers `LOCK` -> attacker with hijacked SIM is blocked on-chain immediately.
- **[1:35 – 2:10] Under the Hood (Honest Engineering):**
  - Briefly highlight `VexiVault.sol` (`FHE.select`, immutable, 2-step ownership, `pause()`, `maxOperatorTxsPerDay`), persistent multi-instance relayer queue, AES-256-GCM DB encryption, and 52 passing tests (including 50-op fuzz invariants and red-team attack tests).
- **[2:10 – 2:30] Closing:**
  - *"Vexi brings real on-chain financial privacy to the phones people already own. Check out the repo and try the live demo."*

---

## 7. Judge Q&A Sheet (Hardest Questions, Honest Answers)

1. **Q: Isn't the relayer (`operator`) custodial? Can it steal user funds?**
   - **A:** Yes — for feature phones that cannot sign secp256k1 transactions, Vexi is **publicly confidential with relayer-assisted custody**, not trustless self-custody. We bound relayer blast radius with: (1) cold `owner` multisig separation, (2) on-chain `pause()` and `emergencyFreezeVault`, (3) an on-chain `maxOperatorTxsPerDay` circuit breaker, and (4) `linkOwner(phoneHash, eoa)` so smartphone users can claim self-custodial decryption.
2. **Q: What if someone dumps your database?**
   - **A:** They get zero balances (never stored), zero completed transfer amounts (`tx_queue.amount_units` is nulled on confirm/fail), zero plaintext phone numbers (`phone_e164` is AES-256-GCM encrypted using a key derived from the server-only pepper), and no relayer private key. A 4-digit PIN only has 10,000 combinations, so even with `scrypt(N=32768)` (~133 ms/guess), an attacker with a DB dump could crack a single PIN offline in minutes — which is why DB backups and `.env` secrets must live in separate IAM boundaries.
3. **Q: What metadata is still visible on BscScan?**
   - **A:** Public EVM metadata: salted `bytes32 phoneHash` edges, transaction timestamps/frequency, `frozen` and `hasDailyCap` flags, and the relayer EOA address. Phone numbers, balances, transfer amounts, cap values, and whether a transfer succeeded vs. hit a cap/balance limit are all hidden.
4. **Q: How do you survive Africa's Talking's 5–10 second USSD timeout when FHE transactions take longer?**
   - **A:** Menu navigation is pure local state (`<50ms`). On the final PIN hop, we validate PIN/guardrails synchronously, enqueue an idempotent job in persistent `tx_queue`, immediately return `END Processing... You will receive an SMS confirmation shortly.`, and deliver the tx receipt via outbound SMS once confirmed.
5. **Q: Why is `VexiVault.sol` immutable instead of upgradeable?**
   - **A:** An upgradeable proxy turns a compromised upgrade key into total protocol compromise (replacing `transferConfidential` to drain or leak ciphertexts). Keeping the ~270-line vault immutable while supporting `operator` rotation, `pause()`, and 2-step ownership gives stronger security guarantees.
