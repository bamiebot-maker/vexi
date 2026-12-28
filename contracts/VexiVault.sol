// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {VexiZamaConfig} from "./VexiZamaConfig.sol";

// Immutable confidential vault for USSD/SMS cUSDT on Zama FHEVM.
// Admin control is separated: `owner` (cold multisig) can pause, rotate `operator`,
// set an on-chain operator daily tx circuit breaker, and emergency-freeze vaults.
contract VexiVault is VexiZamaConfig {
    error Unauthorized();
    error ZeroAddress();
    error InvalidPhoneHash();
    error SelfTransfer();
    error VaultFrozen(bytes32 phoneHash);
    error ContractPaused();
    error OperatorDailyLimitExceeded();

    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event Paused(address indexed account);
    event Unpaused(address indexed account);
    event MaxOperatorTxsPerDayUpdated(uint32 previousMax, uint32 newMax);
    event Deposited(bytes32 indexed phoneHash);
    event Transferred(bytes32 indexed fromHash, bytes32 indexed toHash, uint64 day);
    event DailyCapUpdated(bytes32 indexed phoneHash, bool active);
    event VaultFreezeChanged(bytes32 indexed phoneHash, bool frozen);
    event VaultOwnerLinked(bytes32 indexed phoneHash, address indexed vaultOwner);

    address public owner;

    // Packed slot: pendingOwner (20B) + operatorTxDay (8B)
    address public pendingOwner;
    uint64 public operatorTxDay;

    // Packed slot: operator (20B) + paused (1B) + maxOperatorTxsPerDay (4B) + operatorTxCountToday (4B)
    address public operator;
    bool public paused;
    uint32 public maxOperatorTxsPerDay;
    uint32 public operatorTxCountToday;

    mapping(bytes32 => euint64) private _balances;
    mapping(bytes32 => euint64) private _dailyCap;
    mapping(bytes32 => euint64) private _dailySpent;
    mapping(bytes32 => bool) public hasDailyCap;
    mapping(bytes32 => uint64) public lastSpendDay;
    mapping(bytes32 => bool) public frozen;
    mapping(bytes32 => address) public vaultOwners;

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert Unauthorized();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    constructor(address initialOperator) {
        if (initialOperator == address(0)) revert ZeroAddress();
        owner = msg.sender;
        operator = initialOperator;
    }

    function setOperator(address newOperator) external onlyOwner {
        if (newOperator == address(0)) revert ZeroAddress();
        address prev = operator;
        operator = newOperator;
        emit OperatorUpdated(prev, newOperator);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert Unauthorized();
        address prev = owner;
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnershipTransferred(prev, owner);
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    // Circuit breaker: bounds total value-moving txs a compromised hot operator can submit per UTC day.
    // Set to 0 to disable the limit.
    function setMaxOperatorTxsPerDay(uint32 newMax) external onlyOwner {
        uint32 prev = maxOperatorTxsPerDay;
        maxOperatorTxsPerDay = newMax;
        emit MaxOperatorTxsPerDayUpdated(prev, newMax);
    }

    // Allows cold owner to freeze a vault even while the contract is paused.
    function emergencyFreezeVault(bytes32 phoneHash, bool isFrozen) external onlyOwner {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        frozen[phoneHash] = isFrozen;
        emit VaultFreezeChanged(phoneHash, isFrozen);
    }

    function linkOwner(bytes32 phoneHash, address vaultOwner) external onlyOperator whenNotPaused {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        if (vaultOwner == address(0)) revert ZeroAddress();
        vaultOwners[phoneHash] = vaultOwner;

        // Re-grant ACL on existing handles so the linked owner can decrypt immediately.
        if (FHE.isInitialized(_balances[phoneHash])) {
            FHE.allow(_balances[phoneHash], vaultOwner);
        }
        if (FHE.isInitialized(_dailyCap[phoneHash])) {
            FHE.allow(_dailyCap[phoneHash], vaultOwner);
        }
        if (FHE.isInitialized(_dailySpent[phoneHash])) {
            FHE.allow(_dailySpent[phoneHash], vaultOwner);
        }
        emit VaultOwnerLinked(phoneHash, vaultOwner);
    }

    // Re-grants ACL to the current operator after an operator key rotation (callable while paused).
    function syncOperatorAcl(bytes32 phoneHash) external onlyOperator {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        if (FHE.isInitialized(_balances[phoneHash])) {
            _grantAcl(phoneHash, _balances[phoneHash]);
        }
        if (FHE.isInitialized(_dailyCap[phoneHash])) {
            _grantAcl(phoneHash, _dailyCap[phoneHash]);
        }
        if (FHE.isInitialized(_dailySpent[phoneHash])) {
            _grantAcl(phoneHash, _dailySpent[phoneHash]);
        }
    }

    function depositConfidential(
        bytes32 phoneHash,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external onlyOperator whenNotPaused {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        if (frozen[phoneHash]) revert VaultFrozen(phoneHash);
        _consumeOperatorTxQuota(uint64(block.timestamp / 1 days));

        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        euint64 current = _balances[phoneHash];
        euint64 next;
        if (FHE.isInitialized(current)) {
            euint64 sum = FHE.add(current, amount);
            ebool noOverflow = FHE.ge(sum, current);
            next = FHE.select(noOverflow, sum, current);
        } else {
            next = amount;
        }

        _balances[phoneHash] = next;
        _grantAcl(phoneHash, next);

        emit Deposited(phoneHash);
    }

    function setDailyCap(
        bytes32 phoneHash,
        externalEuint64 encCap,
        bytes calldata inputProof
    ) external onlyOperator whenNotPaused {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();

        euint64 cap = FHE.fromExternal(encCap, inputProof);
        _dailyCap[phoneHash] = cap;
        hasDailyCap[phoneHash] = true;
        _grantAcl(phoneHash, cap);

        emit DailyCapUpdated(phoneHash, true);
    }

    function clearDailyCap(bytes32 phoneHash) external onlyOperator whenNotPaused {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        hasDailyCap[phoneHash] = false;
        emit DailyCapUpdated(phoneHash, false);
    }

    function setFrozen(bytes32 phoneHash, bool isFrozen) external onlyOperator whenNotPaused {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        frozen[phoneHash] = isFrozen;
        emit VaultFreezeChanged(phoneHash, isFrozen);
    }

    function transferConfidential(
        bytes32 fromHash,
        bytes32 toHash,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external onlyOperator whenNotPaused {
        if (fromHash == bytes32(0) || toHash == bytes32(0)) revert InvalidPhoneHash();
        if (fromHash == toHash) revert SelfTransfer();
        if (frozen[fromHash]) revert VaultFrozen(fromHash);
        if (frozen[toHash]) revert VaultFrozen(toHash);

        uint64 today = uint64(block.timestamp / 1 days);
        _consumeOperatorTxQuota(today);

        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        euint64 zero = FHE.asEuint64(0);
        euint64 fromBal = FHE.isInitialized(_balances[fromHash]) ? _balances[fromHash] : zero;
        euint64 spentToday = (lastSpendDay[fromHash] == today && FHE.isInitialized(_dailySpent[fromHash]))
            ? _dailySpent[fromHash]
            : zero;

        // Guard balance, daily cap, and recipient uint64 overflow without reverting
        // so failed transfers settle as silent 0-transfers with identical observable state.
        ebool ok = FHE.ge(fromBal, amount);
        bool capped = hasDailyCap[fromHash];
        euint64 candidateSpent;

        if (capped) {
            candidateSpent = FHE.add(spentToday, amount);
            ebool noSpentOverflow = FHE.ge(candidateSpent, spentToday);
            ebool withinCap = FHE.le(candidateSpent, _dailyCap[fromHash]);
            ok = FHE.and(ok, FHE.and(noSpentOverflow, withinCap));
        }

        euint64 toBal = FHE.isInitialized(_balances[toHash]) ? _balances[toHash] : zero;
        euint64 candidateToBal = FHE.add(toBal, amount);
        ebool noToOverflow = FHE.ge(candidateToBal, toBal);
        ok = FHE.and(ok, noToOverflow);

        // Reuse candidateToBal / candidateSpent via FHE.select to avoid redundant FHE.add ops.
        euint64 actual = FHE.select(ok, amount, zero);
        euint64 nextFromBal = FHE.sub(fromBal, actual);
        euint64 nextToBal = FHE.select(ok, candidateToBal, toBal);
        euint64 nextSpent = capped ? FHE.select(ok, candidateSpent, spentToday) : FHE.add(spentToday, actual);

        _balances[fromHash] = nextFromBal;
        _balances[toHash] = nextToBal;
        _dailySpent[fromHash] = nextSpent;
        lastSpendDay[fromHash] = today;

        _grantAcl(fromHash, nextFromBal);
        _grantAcl(toHash, nextToBal);
        _grantAcl(fromHash, nextSpent);

        emit Transferred(fromHash, toHash, today);
    }

    function balanceOf(bytes32 phoneHash) external view returns (euint64) {
        return _balances[phoneHash];
    }

    function dailyCapOf(bytes32 phoneHash) external view returns (euint64) {
        return _dailyCap[phoneHash];
    }

    function dailySpentOf(bytes32 phoneHash) external view returns (euint64) {
        return _dailySpent[phoneHash];
    }

    function _consumeOperatorTxQuota(uint64 today) private {
        uint32 limit = maxOperatorTxsPerDay;
        if (limit == 0) return;
        if (operatorTxDay != today) {
            operatorTxDay = today;
            operatorTxCountToday = 0;
        }
        if (operatorTxCountToday >= limit) revert OperatorDailyLimitExceeded();
        unchecked {
            operatorTxCountToday += 1;
        }
    }

    // Re-authorize the contract, active relayer operator, and any linked self-custody owner.
    function _grantAcl(bytes32 phoneHash, euint64 handle) private {
        FHE.allowThis(handle);
        FHE.allow(handle, operator);
        address linked = vaultOwners[phoneHash];
        if (linked != address(0)) {
            FHE.allow(handle, linked);
        }
    }
}
