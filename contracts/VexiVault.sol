// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {VexiZamaConfig} from "./VexiZamaConfig.sol";

contract VexiVault is VexiZamaConfig {
    error Unauthorized();
    error ZeroAddress();
    error InvalidPhoneHash();
    error SelfTransfer();
    error VaultFrozen(bytes32 phoneHash);

    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event Deposited(bytes32 indexed phoneHash);
    event Transferred(bytes32 indexed fromHash, bytes32 indexed toHash, uint64 day);
    event DailyCapUpdated(bytes32 indexed phoneHash, bool active);
    event VaultFreezeChanged(bytes32 indexed phoneHash, bool frozen);
    event VaultOwnerLinked(bytes32 indexed phoneHash, address indexed vaultOwner);

    address public owner;
    address public operator;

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
        address prev = owner;
        owner = newOwner;
        emit OwnershipTransferred(prev, newOwner);
    }

    function linkOwner(bytes32 phoneHash, address vaultOwner) external onlyOperator {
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

    // Re-grants ACL to the current operator after an operator key rotation.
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
    ) external onlyOperator {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        if (frozen[phoneHash]) revert VaultFrozen(phoneHash);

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
    ) external onlyOperator {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();

        euint64 cap = FHE.fromExternal(encCap, inputProof);
        _dailyCap[phoneHash] = cap;
        hasDailyCap[phoneHash] = true;
        _grantAcl(phoneHash, cap);

        emit DailyCapUpdated(phoneHash, true);
    }

    function clearDailyCap(bytes32 phoneHash) external onlyOperator {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        hasDailyCap[phoneHash] = false;
        emit DailyCapUpdated(phoneHash, false);
    }

    function setFrozen(bytes32 phoneHash, bool isFrozen) external onlyOperator {
        if (phoneHash == bytes32(0)) revert InvalidPhoneHash();
        frozen[phoneHash] = isFrozen;
        emit VaultFreezeChanged(phoneHash, isFrozen);
    }

    function transferConfidential(
        bytes32 fromHash,
        bytes32 toHash,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external onlyOperator {
        if (fromHash == bytes32(0) || toHash == bytes32(0)) revert InvalidPhoneHash();
        if (fromHash == toHash) revert SelfTransfer();
        if (frozen[fromHash]) revert VaultFrozen(fromHash);
        if (frozen[toHash]) revert VaultFrozen(toHash);

        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        euint64 zero = FHE.asEuint64(0);
        euint64 fromBal = FHE.isInitialized(_balances[fromHash]) ? _balances[fromHash] : zero;

        uint64 today = uint64(block.timestamp / 1 days);
        euint64 spentToday = (lastSpendDay[fromHash] == today && FHE.isInitialized(_dailySpent[fromHash]))
            ? _dailySpent[fromHash]
            : zero;

        // Guard both balance and daily cap without reverting so failed transfers leak zero info.
        ebool ok = FHE.ge(fromBal, amount);
        euint64 candidateSpent = FHE.add(spentToday, amount);

        if (hasDailyCap[fromHash]) {
            ebool noOverflow = FHE.ge(candidateSpent, spentToday);
            ebool withinCap = FHE.le(candidateSpent, _dailyCap[fromHash]);
            ok = FHE.and(ok, FHE.and(noOverflow, withinCap));
        }

        euint64 toBal = FHE.isInitialized(_balances[toHash]) ? _balances[toHash] : zero;
        euint64 candidateToBal = FHE.add(toBal, amount);
        ebool noToOverflow = FHE.ge(candidateToBal, toBal);
        ok = FHE.and(ok, noToOverflow);

        euint64 actual = FHE.select(ok, amount, zero);

        euint64 nextFromBal = FHE.sub(fromBal, actual);
        euint64 nextToBal = FHE.add(toBal, actual);
        euint64 nextSpent = FHE.add(spentToday, actual);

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
