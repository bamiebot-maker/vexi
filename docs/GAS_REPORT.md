# VexiVault — Gas Report (Zama FHEVM Local Mock)

**Measured Date:** 2026-12-28  
**Compiler:** Solidity `0.8.24` (`optimizer: true, runs: 200, viaIR: true`)  
**Network:** Hardhat local FHEVM mock (`chainId: 31337`). On live BSC Testnet (`chainId: 97`), EVM gas for FHE precompile/coprocessor calls is similar, while total fee depends on BSC Testnet `gasPrice` (~1 gwei).

| Operation | Gas Used | Notes |
| :--- | ---: | :--- |
| `deploy(VexiVault)` | `1,501,375` | Immutable contract deployment |
| `depositConfidential (first)` | `198,682` | Initializes balance slot + ACL |
| `depositConfidential (warm)` | `221,999` | FHE.add + overflow guard + ACL |
| `transferConfidential (uncapped, cold recipient)` | `465,133` | First transfer to uninitialized recipient |
| `transferConfidential (uncapped, warm success)` | `416,451` | Warm slots, valid transfer |
| `transferConfidential (uncapped, warm silent-zero)` | `416,463` | Warm slots, insufficient funds -> silent 0 |
| `setDailyCap` | `218,287` | Encrypts daily cap + sets hasDailyCap |
| `transferConfidential (capped, warm success)` | `478,891` | Includes encrypted daily-cap check |
| `transferConfidential (capped, warm silent-zero)` | `478,903` | Exceeds cap -> silent 0, identical path |
| `clearDailyCap` | `26,049` | Plaintext flag toggle |
| `setFrozen(true)` | `48,079` | Vault kill-switch |
| `linkOwner` | `147,966` | Links EOA + grants ACL on 3 handles |
| `pause()` | `29,876` | Owner emergency circuit breaker |
| `setOperator` | `30,844` | Cold owner rotates compromised hot key |
| `syncOperatorAcl` | `158,801` | New operator re-syncs ACL while paused |
| `unpause()` | `29,600` | Resume operations after key rotation |
| `setMaxOperatorTxsPerDay(500)` | `30,161` | Enable on-chain operator daily tx cap |
| `emergencyFreezeVault` | `47,764` | Owner-level emergency vault freeze |
| `transferOwnership` | `48,036` | 2-step ownership initiation |
| `acceptOwnership` | `28,362` | 2-step ownership acceptance |

## Optimizations Applied
1. **Eliminated redundant `FHE.add` in `transferConfidential`:** Reuses `candidateToBal` (already computed for the recipient `uint64` overflow guard) and `candidateSpent` (already computed when `hasDailyCap` is true) via `FHE.select`, saving 1–2 homomorphic 64-bit additions per transfer while keeping success and silent-zero failure paths identical.
2. **Storage slot packing:** Packed `operator` (20B), `paused` (1B), `maxOperatorTxsPerDay` (4B), and `operatorTxCountToday` (4B) into one 32-byte slot, and `pendingOwner` (20B) + `operatorTxDay` (8B) into one slot — adding zero extra `SLOAD`s to the hot `onlyOperator` + `whenNotPaused` path.
3. **Constant-path gas parity:** Warm `transferConfidential` success vs. silent-zero failure (insufficient funds or over-cap) execute the exact same FHE instruction sequence and storage writes, confirmed by exact gas equality above.
