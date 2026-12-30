import { Interface } from "ethers";

export const VAULT_ABI = [
  "event OperatorUpdated(address indexed previousOperator, address indexed newOperator)",
  "event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "event Paused(address indexed account)",
  "event Unpaused(address indexed account)",
  "event MaxOperatorTxsPerDayUpdated(uint32 previousMax, uint32 newMax)",
  "event Deposited(bytes32 indexed phoneHash)",
  "event Transferred(bytes32 indexed fromHash, bytes32 indexed toHash, uint64 day)",
  "event DailyCapUpdated(bytes32 indexed phoneHash, bool active)",
  "event VaultFreezeChanged(bytes32 indexed phoneHash, bool frozen)",
  "event VaultOwnerLinked(bytes32 indexed phoneHash, address indexed vaultOwner)",
  "function balanceOf(bytes32 phoneHash) view returns (bytes32)",
  "function dailyCapOf(bytes32 phoneHash) view returns (bytes32)",
  "function dailySpentOf(bytes32 phoneHash) view returns (bytes32)",
  "function hasDailyCap(bytes32 phoneHash) view returns (bool)",
  "function frozen(bytes32 phoneHash) view returns (bool)",
  "function paused() view returns (bool)",
  "function operator() view returns (address)",
];

export const vaultInterface = new Interface(VAULT_ABI);

export type EventCategory = "deposit" | "transfer" | "cap" | "freeze" | "admin";

const CATEGORY_BY_EVENT: Record<string, EventCategory> = {
  Deposited: "deposit",
  Transferred: "transfer",
  DailyCapUpdated: "cap",
  VaultFreezeChanged: "freeze",
};

export function categoryForEvent(name: string): EventCategory {
  return CATEGORY_BY_EVENT[name] ?? "admin";
}

export interface HandleRead {
  label: string;
  fn: "balanceOf" | "dailyCapOf";
  hash: string;
}

export function handleReadsForEvent(name: string, phoneHashes: { from?: string; to?: string; phone?: string }): HandleRead[] {
  const reads: HandleRead[] = [];
  if (name === "Transferred") {
    if (phoneHashes.from) reads.push({ label: "from.balanceOf", fn: "balanceOf", hash: phoneHashes.from });
    if (phoneHashes.to) reads.push({ label: "to.balanceOf", fn: "balanceOf", hash: phoneHashes.to });
    return reads;
  }
  if (!phoneHashes.phone) return reads;
  if (name === "Deposited" || name === "VaultFreezeChanged" || name === "VaultOwnerLinked") {
    reads.push({ label: "balanceOf", fn: "balanceOf", hash: phoneHashes.phone });
  } else if (name === "DailyCapUpdated") {
    reads.push({ label: "dailyCapOf", fn: "dailyCapOf", hash: phoneHashes.phone });
  }
  return reads;
}

export function stringifyArg(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}
