# Vexi — BNB Chain Privacy Hackathon Mapping

**Verified Date:** 2026-12-28  
**Platform:** HackQuest (`BNB Chain Privacy Hackathon`, Dec 15, 2026 – Jan 15, 2027, 23:59 UTC)  
**Total Base Prize Pool:** \$65,000 across 9 partner tracks

---

## 1. Mandatory Submission Deliverables
1. **Public GitHub Repository:** Clean, well-documented smart contract + backend codebase (and frontend once Phase 4 UI is built).
2. **Live App / Interactive Demo Website:** Deployed accessible demo (Phase 4 dual-screen feature-phone dialer + public BscScan snooper view).
3. **Introductory X (Twitter) Post:** Public post introducing Vexi and its alignment with the chosen track(s).
4. **Demo / Pitch Video (~2–3 minutes):** Problem, solution, and live walkthrough.

---

## 2. Primary Track: Zama — *Confidential Onchain Finance* (\$10,000 cUSDT, up to 5 winners)

| Zama Track Requirement | Vexi's Honest Status | Evidence |
| :--- | :---: | :--- |
| **Confidentiality is essential (not cosmetic)** | **Strong Fit** | Everyday retail/remittance users on feature phones cannot expose their entire salary or savings balance to every merchant, family member, or SIM-swapper who sees their address. |
| **Built on BSC Testnet (Chain ID 97) with Zama Protocol** | **Ready (Pending tBNB)** | `contracts/VexiZamaConfig.sol` wires Zama's verified BSC Testnet host contracts (`ACL`, `Executor`, `KMSVerifier`) from `zama-ai/protocol-registry`; `server/zamaRelayer.ts` uses `@zama-fhe/sdk@3.10.0` (`bscTestnet`). Needs `tBNB` faucet funding for `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` to deploy live. |
| **Computes directly on encrypted state (`euint64`, `FHE.select`)** | **Verified** | `VexiVault.sol` computes encrypted balances, encrypted transfers, encrypted daily spending caps, and silent zero-transfers (`FHE.select`) with identical logs and constant-path gas between success and failure. |
| **Smart contract + working backend + frontend** | **Backend Complete / UI Next** | Smart contract + hardened backend + 51 automated tests complete; Phase 4 UI brief ready in `docs/FINAL_REPORT_v2.md`. |

---

## 3. Secondary Track: AnomaPay — *Onchain Privacy Made Easy* (\$10,000)

| AnomaPay Track Criterion | Vexi's Honest Status | Notes |
| :--- | :---: | :--- |
| **Zero-app, zero-seed-phrase everyday privacy UX** | **Strong Fit** | Works over plain GSM USSD (`*384*8394#`) and SMS (`"Send 25 to Mama"`) on a \$10 feature phone — zero app install, zero seed phrase, zero gas management, receive-before-signup. |
| **Clear visualization of public leakage vs protected state** | **Planned in Phase 4 UI** | Dual-screen demo (feature-phone dialer vs. public BscScan observer view showing salted `phoneHash` + opaque `euint64` ciphertext handles). |
| **Direct AnomaPay SDK integration (`@anomaorg/anoma-app-sdk`)** | **Not Integrated (Honest Gap)** | Vexi's on-chain settlement uses Zama FHEVM on BSC Testnet, not AnomaPay's shielded pool. Submit primarily to the **Zama track**; only include AnomaPay if the track accepts UX/privacy-accessibility submissions without requiring `@anomaorg/anoma-app-sdk` (confirm on HackQuest submission form before checking the box). |

---

## 4. Judging Criteria Alignment
1. **Innovation & Originality:** First confidential `cUSDT` USSD/SMS vault combining Zama FHEVM silent-zero transfers, encrypted daily caps, and receive-before-signup pre-created vaults for feature phones.
2. **Technical Implementation:** Immutable `VexiVault.sol` (50-op fuzz invariants, constant-path gas parity, pause + operator daily tx circuit breaker), persistent multi-instance backend (SQLite WAL / Postgres, monotonic-nonce relayer queue, AES-256-GCM DB field encryption, `scrypt` PIN auth, 51 passing tests).
3. **Design & Usability:** Plain USSD menu + natural-language SMS with 2-step PIN confirmation, contact aliases (`Mama`), and async USSD-to-SMS settlement so telco hops never time out.
4. **Completeness & Viability:** Production runbook, failure-injection tests, live load test report, Dockerfile/Compose, CI workflow, and honest threat model.
