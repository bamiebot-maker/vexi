# Merge Gatekeeper Review — `origin/feature/frontend` (No Open PR Yet)

**Branch Reviewed:** `origin/feature/frontend` (`bc0ba17`) vs. Base `master` (`d2094ab`)  
**PR Number:** None — `gh pr list --repo bamiebot-maker/vexi --state all` returned `[]` (branch pushed directly without opening a PR).  
**Linked Issues in Scope:** `#1`, `#2`, `#3` (partial/unsplit; `#4` and `#5` not yet started).  
**Review Date:** 2026-12-30

---

## 1. MERGE VERDICT

- **MERGE VERDICT:** **DO NOT MERGE**
- **DEPLOY READY:** **NO**

**Justification:** The core integration genuinely works against the real backend and local FHEVM mock — `VEXI_WEBHOOK_SECRET` is properly kept out of `web/dist/`, `contracts/` and `server/` are untouched, and live USSD/SMS/cap/lock + RPC event reads all executed cleanly during verification. However, the branch fails two explicit acceptance/hard-gate requirements in Issue `#3`: `Observer.tsx` renders static hardcoded privacy badges instead of computing them from observed chain data, and never fetches transaction receipts or displays `SUCCESS (1)` status (breaking the core silent zero-transfer proof). It also lacks a `lint` script and `api.ts` unit tests required by Issue `#1`, has an unbounded `eth_getLogs` query that will break on public BSC Testnet RPC, contains 2 critical devDependency vulnerabilities (`vitest@3.2.4` / `tinypool`), and bundles Issues `#1`–`#3` plus an unrequested ~1,300-line landing page into a single commit without an open PR.

---

## 2. REQUIREMENTS TRACEABILITY TABLE

| Requirement (Source) | Status | Evidence | How Verified |
| :--- | :---: | :--- | :--- |
| **#1** Vite + React + TS scaffold, typecheck, test runner, `.env.example` | **DONE** | `web/package.json`, `web/tsconfig.json`, `web/.env.example` | Ran `npm ci`, `npm run typecheck`, `npm test` (8/8) |
| **#1** Lint script configured | **MISSING** | `web/package.json:6-12` (no `lint` script, no ESLint) | Read `web/package.json` |
| **#1** Dev proxy injects `VEXI_WEBHOOK_SECRET` server-side; absent from bundle | **DONE** | `web/vite.config.ts:12-20`; bundle grep: `local-dev-secret => False` | Built `web/dist/` + grepped JS + verified direct `401` on `:4300` vs `200` via `:5180` |
| **#1** Typed API client for `/api/ussd`, `/api/sms`, `/api/health`, `/api/ready`, `/api/metrics` + unit tests | **PARTIAL** | Client exists (`web/src/lib/api.ts:106-199`), but **0 unit tests for `api.ts`** | Read `web/src/lib/*.test.ts` + ran `vitest run` |
| **#1** Top bar: network pill, live `/api/ready` dot, link to `VexiVault` contract (or "not deployed yet") | **PARTIAL** | `web/src/pages/Demo.tsx:96-123` has mode + `/api/ready`, but **missing `VexiVault` contract link / "not deployed yet" in top bar** | Read `Demo.tsx` and `SiteHeader.tsx` |
| **#2** USSD dialer (`*384*8394#`, `CON`/`END`, `sessionId`, `*`-chaining, `0` back, `00` cancel) | **DONE** | `web/src/components/Simulator.tsx:100-198`, `web/src/lib/ussd.ts` | Live proxy test: dial, send, balance check all succeeded |
| **#2** SMS inbox (`POST /api/sms`, 2-step PIN flow, async USSD note) | **DONE** | `web/src/components/Simulator.tsx:200-260, 495-501` | Live proxy test: 2-step send, cap, lock all succeeded |
| **#2** Phone switcher (Ada, Mama, SIM-Swapper) + masked PIN cleared on submit + zero hardcoded balances | **PARTIAL** | `Simulator.tsx:25-46` (Ada/Mama work; PIN masked & cleared). **SIM-Swapper only uses unregistered `+2348099998888`, cannot hijack Ada's number.** | Read `Simulator.tsx:41-46` |
| **#3** Observer reads directly from chain RPC, independent of left pane | **DONE** | `web/src/components/Observer.tsx:136-277`, `web/src/lib/chain.ts` | Live test against `127.0.0.1:8545`: `eth_getLogs` returned 5 real logs |
| **#3** Feed rows: tx hash (BscScan link in testnet), `fromHash`/`toHash`, **`tx status (SUCCESS)`**, ciphertext handles, timestamps | **PARTIAL** | `Observer.tsx:415-469` shows tx hash, args, timestamps, and `balanceOf`/`dailyCapOf` handles, but **never fetches tx receipt or displays `SUCCESS (1)` status** | Read `Observer.tsx:180-277` |
| **#3** Privacy badges computed from observed data (not static labels) | **MISSING** | `Observer.tsx:388-394` renders a **static hardcoded `<ul>`** | Read `Observer.tsx:388-394` |
| **#3** Empty, loading, RPC error, no-contract, reconnect states | **DONE** | `Observer.tsx:309-386` | Read `Observer.tsx` |
| **#4** SIM-swap guided scenario, Playwright E2E tests, root `README.md` frontend section | **MISSING** | Not present on branch (expected if PR only targets `#1`–`#3`) | Checked `git diff --stat` |
| **#5** `docs/FRONTEND_ASSESSMENT.md` | **MISSING** | Not present on branch (depends on `#1`–`#4` merged) | Checked `git diff --stat` |

**Scope Creep Identified:**
- `web/src/pages/Landing.tsx` (394 lines), `web/src/components/HeroPhone.tsx` (140 lines), `web/src/styles/landing.css` (722 lines) — a full marketing landing page with an illustrative timed USSD preview was built even though Issues `#1`–`#4` only scoped the Dual-Screen Live Demo.
- `scripts/localDemoServer.ts` (212 lines) — reasonable local dev harness (documented in `docs/FRONTEND_BACKEND_ISSUES.md`), though it sits outside `web/`.

---

## 3. CHANGE SUMMARY

- **Branch Sync:** `0` commits behind `master`, `1` commit ahead (`bc0ba17`). Clean merge tree (`git merge-tree` succeeded with `0` conflicts).
- **Protected Directories:** `contracts/` (0 files touched), `server/` (0 files touched).
- **Files Added/Modified (33 files, +7,997 lines):**
  - **Root / Harness:** `.gitignore` (+`data/`, `web/dist/`), `scripts/localDemoServer.ts` (Hardhat FHEVM mock + Express + read-only RPC bridge on `:8545`), `docs/FRONTEND_BACKEND_ISSUES.md` (5 verified backend integration notes).
  - **Web Config & Docs:** `web/package.json`, `web/package-lock.json`, `web/tsconfig.json`, `web/vite.config.ts`, `web/.env.example`, `web/README.md`, `web/index.html`.
  - **Web Lib & Tests:** `web/src/lib/api.ts`, `chain.ts`, `config.ts`, `format.ts`, `hooks.ts`, `ussd.ts`, `format.test.ts`, `ussd.test.ts`.
  - **Web UI & Styles:** `web/src/App.tsx`, `main.tsx`, `pages/Landing.tsx`, `pages/Demo.tsx`, `components/{HeroPhone,Logo,Observer,Phone,Simulator,SiteHeader}.tsx`, `styles/{base,demo,landing,phone,tokens}.css`.
- **Committed Junk Check:** Clean — no `.env`, `node_modules`, `web/dist`, logs, or binaries committed.

---

## 4. COMMAND RESULTS

| Command | Result | Key Output |
| :--- | :---: | :--- |
| `cd web && npm ci` | **PASS** | `added 114 packages in 34s` |
| `cd web && npm run typecheck` | **PASS** | `tsc --noEmit` — 0 errors |
| `cd web && npm test` | **PASS** | `2 test files, 8 passed (8)` (`ussd.test.ts`: 4, `format.test.ts`: 4) |
| `cd web && npm run build` | **PASS** | `dist/index.html 0.95 kB`, `index.css 35.83 kB`, `index.js 529.33 kB` (chunk >500 kB warning) |
| `cd web && npm audit --omit=dev` | **PASS** | `found 0 vulnerabilities` |
| `cd web && npm audit` | **FAIL** | `3 vulnerabilities (1 moderate @vitest/mocker, 2 critical tinypool via vitest@3.2.4)` |
| `npm run lint` (root) | **PASS** | `tsc --noEmit` — 0 errors (no backend regressions) |
| Live E2E (`localDemoServer` + `vite dev`) | **PASS** | Direct `:4300/api/ussd` -> `401`; via `:5180` proxy: `/api/health`, `/api/ready`, `/api/metrics`, USSD dial/send/balance (`175.00 cUSDT`), SMS send (`15.00 cUSDT`), cap (`50.00`), lock -> all `200`; `:8545` `eth_getLogs` returned `5` real logs. |

---

## 5. HARD GATES

| # | Hard Gate | Verdict | Evidence |
| :-: | :--- | :---: | :--- |
| **1** | **No demo/mock/fake data in any real path** | **PASS** *(with note)* | Zero hardcoded balances, fake tx hashes, or simulated API responses in `/demo`. `HeroPhone.tsx:45-61` uses `setTimeout` for an illustrative `/` landing animation explicitly labelled *"Illustrative USSD preview. No transaction is sent."* |
| **2** | **No secrets in bundle, source maps, git history, or logs** | **PASS** | Built `web/dist/assets/*.js`: `local-dev-secret => False`, `BSC_TESTNET_PRIVATE_KEY => False`, `VEXI_PHONE_PEPPER => False`, `x-vexi-webhook-secret => False`. (Only the error-hint string `"Check VEXI_WEBHOOK_SECRET."` appears in `api.ts:95`.) Proxy injects secret server-side (`vite.config.ts:16`). |
| **3** | **No PINs, phone numbers, or amounts in console, logs, or browser storage** | **FAIL (BLOCKER)** | Browser code is clean (zero `console.*`, zero `localStorage`/`sessionStorage`), **BUT `scripts/localDemoServer.ts:35` logs plaintext phone numbers and transfer amounts to stdout (`console.log(\`[local demo] outbound SMS -> \${to}: \${message}\`)`)**. |
| **4** | **Contract address and RPC URL come from env, not hardcoded** | **PASS** | `web/src/lib/config.ts:15-18` reads `VITE_CHAIN_MODE`, `VITE_RPC_URL`, `VITE_VAULT_ADDRESS`, `VITE_DEPLOYMENT_BLOCK` strictly from `import.meta.env`. |
| **5** | **Every on-screen claim matches what is enforced** | **FAIL (BLOCKER)** | `web/src/components/Observer.tsx:388-394` renders static hardcoded privacy badges (`Amounts · encrypted`, `Balances · encrypted`, etc.) instead of computing them from actual inspected logs/handles as required by Issue `#3`. |

---

## 6. FINDINGS TABLE

| ID | Severity | File:Line | What Is Wrong | Why It Matters | Suggested Fix | Effort |
| :--- | :---: | :--- | :--- | :--- | :--- | :---: |
| **F-01** | **BLOCKER** | `web/src/components/Observer.tsx:388-394` | Privacy badges are a static hardcoded `<ul>` instead of computed from observed receipts/logs/handles. | Directly fails Issue `#3` acceptance criteria and Hard Gate `#5`. | Compute badge states from decoded event args (verify `bytes32` hashes, no plaintext amount arg) and `balanceOf` handle format (`0x` 32-byte non-zero opaque handle). | S |
| **F-02** | **BLOCKER** | `web/src/components/Observer.tsx:206-277, 415-469` | Observer never calls `provider.getTransactionReceipt(txHash)` and never displays on-chain tx status (`SUCCESS (1)`). | Fails Issue `#3`; hides the core Zama FHE proof that over-cap/underfunded silent zero-transfers settle as `SUCCESS (1)`. | Fetch `provider.getTransactionReceipt(txHash)` (cached by `txHash`) and render `Status: SUCCESS (1)` / `REVERTED (0)` on every feed row. | S |
| **F-03** | **BLOCKER** | `scripts/localDemoServer.ts:35` | `ConsoleNotifier` logs plaintext phone numbers and transfer amounts (`outbound SMS -> ${to}: ${message}`). | Violates Hard Gate `#3` (no phone numbers or amounts in logs). | Redact phone and amount (e.g. log only `txRef` or `"outbound SMS dispatched"`). | S |
| **F-04** | **HIGH** | `web/src/components/Observer.tsx:207` | Calls `provider.getLogs({ address, fromBlock: chainConfig.deploymentBlock, toBlock: "latest" })` with no block-range window cap. | Public BSC Testnet RPC rejects `eth_getLogs` ranges >5,000 blocks, breaking BSC Testnet mode immediately if `deploymentBlock` is `0` or >5,000 blocks behind tip. | Clamp `fromBlock` to `Math.max(chainConfig.deploymentBlock, blockNumber - 4000)` on BSC Testnet (or paginate in 4,000-block chunks). | S |
| **F-05** | **HIGH** | `web/src/pages/Demo.tsx:96-123` | Top status bar omits the `VexiVault` contract link / `"Contract not deployed yet"` state required by Issue `#1`. | Fails Issue `#1` top-bar spec; judges don't immediately see the contract link at the top of the page. | Add contract address pill (BscScan link in testnet mode, truncated in local mode, `"Not deployed yet"` when empty) to `BackendStatusBar`. | S |
| **F-06** | **HIGH** | `web/package.json:6-12`, `web/src/lib/` | Missing `lint` script in `web/package.json` and zero unit tests for `web/src/lib/api.ts`. | Fails Issue `#1` acceptance criteria (`lint`, typed API client tests). | Add ESLint + `"lint"` script and unit tests for `api.ts` (`health`, `ready`, `ussd`, `sms`, `401`, `429`, `503`, timeout). | M |
| **F-07** | **HIGH** | `web/package.json:23` | `vitest@3.2.4` pulls in `tinypool <=2.1.1` (2 critical RCE advisories) and `@vitest/mocker` (1 moderate). | Fails `npm audit` in `web/` (0 prod vulnerabilities, but critical dev advisories). | Upgrade `vitest` to patched `^4.1.12` / `^5.x` and regenerate `web/package-lock.json`. | S |
| **F-08** | **HIGH** | `web/src/components/Simulator.tsx:41-46` | `SIM-Swapper` persona is locked to unregistered `+2348099998888`, so it cannot simulate hijacking Ada's SIM (`+2348011112222`). | Blocks realistic SIM-swap testing (and Issue `#4` guided scenario). | Allow `SIM-Swapper` to act on Ada's hijacked number (`+2348011112222`, without knowing Ada's PIN) to attempt draining to `+2348099998888`. | S |
| **F-09** | **MEDIUM** | `web/src/App.tsx:4-7` | Uses `window.location.pathname === "/demo"` with no SPA rewrite config (`vercel.json` / `_redirects`). | Visiting `/demo` directly on a static host will 404. | Add SPA fallback rewrite config (`vercel.json` or host rewrite instructions) and document production proxy setup. | S |
| **F-10** | **MEDIUM** | Git workflow / PR | No GitHub PR opened; Issues `#1`, `#2`, `#3` + unrequested `Landing.tsx`/`HeroPhone.tsx` bundled into one 7,997-line commit `bc0ba17`. | Violates `docs/FRONTEND_BRIEF.md` rule ("one PR per issue"). | Open a PR referencing `#1`, `#2`, `#3` (or split if preferred) after fixing blockers. | S |
| **F-11** | **LOW** | `web/vite.config.ts`, `web/src/lib/api.ts:95` | Built JS chunk is `529.33 kB` (>500 kB Vite warning due to `ethers`), and `api.ts:95` mentions `"VEXI_WEBHOOK_SECRET"` in user-facing 401 text. | Minor bundle bloat & leaks internal env var name in error copy. | Code-split `/demo` (`React.lazy`) and change 401 copy to `"Proxy authentication failed (401)."` | S |

---

## 7. REGRESSION RISK MAP

| Existing Area | Risk Level | Notes & How to Re-Test |
| :--- | :---: | :--- |
| `contracts/VexiVault.sol` | **None** | Zero files modified in `contracts/`. |
| `server/` backend & DB | **None** | Zero files modified in `server/`. Root `npm run lint` passed. |
| Root `.gitignore` | **Low** | Added `data/` and `web/dist/` (safe). Run root `npm test` after merge. |
| CI workflow (`.github/workflows/ci.yml`) | **Low** | CI currently only tests root repo, not `web/`. Follow up by adding `web/` `npm ci && npm run typecheck && npm test && npm run build` to CI. |

---

## 8. UNVERIFIED ITEMS

1. **BSC Testnet (Chain 97) Live Mode:** **UNVERIFIED** — Deployer wallet `0x5E110b5B8a2f4ae0490755Ba95054A2c6c23208b` still has `0.0 tBNB` and `VEXI_VAULT_ADDRESS` is not deployed on Chain 97. Needs `~0.05 tBNB` faucet funding + `npm run deploy:bscTestnet` to test testnet mode end-to-end.
2. **Real Browser Rendering / Accessibility / Responsive Check (`1440x900` & `390x844`):** **UNVERIFIED** — No Playwright E2E suite exists yet (Issue `#4`). Live HTTP proxy & RPC flows were verified programmatically, not in a headless Chrome viewport.
3. **Production Static Host + Server-Side Proxy Deployment:** **UNVERIFIED** — Only Vite dev proxy (`5180 -> 4300`) was tested; no production proxy handler exists in the branch yet.

---

## 9. FIX LIST (Ordered by Dependency)

### Must-Fix Before Merge
1. **F-03 (`scripts/localDemoServer.ts:35`):** Remove plaintext phone & amount from `ConsoleNotifier` `console.log`.
2. **F-02 (`web/src/components/Observer.tsx`):** Fetch `provider.getTransactionReceipt(txHash)` and render `SUCCESS (1)` / `REVERTED (0)` on every event row.
3. **F-01 (`web/src/components/Observer.tsx:388-394`):** Compute `Phone Number: HIDDEN`, `Amount: ENCRYPTED`, `Balance: ENCRYPTED` badges from actual inspected logs and `balanceOf` handles.
4. **F-04 (`web/src/components/Observer.tsx:207`):** Bound `eth_getLogs` block range (`Math.max(deploymentBlock, blockNumber - 4000)`) so BSC Testnet RPC does not reject queries.
5. **F-05 (`web/src/pages/Demo.tsx`):** Add `VexiVault` contract link / `"Contract not deployed yet"` indicator to `BackendStatusBar`.
6. **F-06 (`web/package.json`, `web/src/lib/api.test.ts`):** Add `lint` script and typed unit tests for `web/src/lib/api.ts`.
7. **F-07 (`web/package.json`):** Upgrade `vitest` to resolve the 2 critical `tinypool` advisories.
8. **F-08 (`web/src/components/Simulator.tsx`):** Make `SIM-Swapper` persona able to act on Ada's hijacked number (`+2348011112222`).
9. **F-10:** Open the GitHub PR from `feature/frontend` -> `master` referencing Issues `#1`, `#2`, `#3`.

### Can Follow Up (Issues #4 & #5)
1. **F-09:** Add SPA rewrite config (`vercel.json`) and production proxy template (Issue `#4`).
2. **F-11:** Lazy-load `/demo` chunk and clean up 401 error copy (Issue `#4`).
3. Add Playwright E2E suite, SIM-swap guided walkthrough, and `web/` job in `.github/workflows/ci.yml` (Issue `#4`).
4. Run Issue `#5` pre-launch assessment (`docs/FRONTEND_ASSESSMENT.md`) after `#1`–`#4` are merged.

---

## 10. PRE-DEPLOY SMOKE TEST (Run After Fixes, Merge & Deploy)

1. **Start Local Harness:** Run `npx hardhat test scripts/localDemoServer.ts` -> expect `Backend API : http://127.0.0.1:4300`, `Read-only RPC: http://127.0.0.1:8545`, and a valid `0x...` `VexiVault` address written to `web/.env.local`.
2. **Start Web App:** Run `cd web && npm run dev` and open `http://localhost:5180/demo` -> expect top bar showing **`Backend connected`**, **`chain: Local FHEVM mock`**, and the live contract address.
3. **Verify Secret Isolation:** Run `cd web && npm run build` and verify `local-dev-secret` does NOT appear in `web/dist/assets/*.js`; confirm direct `POST http://127.0.0.1:4300/api/ussd` without header returns `401`.
4. **USSD Send Flow:** Select **Ada**, dial `*384*8394#` -> `1` -> `Mama` -> `25` -> `1` -> PIN `4821` (confirm PIN is masked as `••••`) -> expect `END Processing transfer of 25.00 cUSDT to Mama (+2348033334444)...`. Within ~4 seconds, expect a new `Transferred` row in the Public Observer showing `Status: SUCCESS (1)`, salted `fromHash`/`toHash`, and `0x...` `balanceOf` ciphertext handles (no `25`, no `+234`).
5. **SMS Cap & Silent Zero-Transfer:** Switch to **Messages**, send `CAP 50` -> reply `4821` -> expect `Daily cap set to 50.00 cUSDT.`. Send `SEND 40 TO MAMA` -> reply `4821` (exceeds `25 + 40 > 50`) -> expect a new `Transferred` row in the Public Observer with `Status: SUCCESS (1)`, while `BALANCE` confirms Ada's balance did not drop by 40.
6. **Backend-Down Check:** Stop `localDemoServer.ts` -> within 8 seconds, expect top bar to show a clear offline/disconnected error without crashing or displaying fake balances.
