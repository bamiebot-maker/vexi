// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {CoprocessorConfig} from "@fhevm/solidity/lib/Impl.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

// Wires Zama's verified BSC Testnet (chain 97) host addresses from zama-ai/protocol-registry,
// and falls back to ZamaConfig on local Hardhat (chain 31337) or Sepolia/Mainnet.
abstract contract VexiZamaConfig {
    address private constant BSC_TESTNET_ACL = 0x9Adac873Ae2f737AF011f0778305Cff0B220ac36;
    address private constant BSC_TESTNET_EXECUTOR = 0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08;
    address private constant BSC_TESTNET_KMS = 0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB;

    constructor() {
        if (block.chainid == 97) {
            FHE.setCoprocessor(
                CoprocessorConfig({
                    ACLAddress: BSC_TESTNET_ACL,
                    CoprocessorAddress: BSC_TESTNET_EXECUTOR,
                    KMSVerifierAddress: BSC_TESTNET_KMS
                })
            );
        } else {
            FHE.setCoprocessor(ZamaConfig.getEthereumCoprocessorConfig());
        }
    }
}
