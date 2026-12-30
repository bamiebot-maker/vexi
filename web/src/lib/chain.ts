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

export interface PrivacyBadge {
  id: "phone" | "amount" | "balance";
  label: string;
  verified: boolean;
}

const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const PHONE_LEAK_RE = /\+?[1-9]\d{9,14}/;

/**
 * Computes privacy badges from actual observed on-chain events and ciphertext handles
 * rather than rendering static marketing claims.
 */
export function computePrivacyBadges(
  events: Array<{
    name: string;
    args: Array<{ name: string; value: string }>;
    handles: Array<{ fn: "balanceOf" | "dailyCapOf"; handle: string | null }>;
  }>
): PrivacyBadge[] {
  if (events.length === 0) {
    return [
      { id: "phone", label: "Phone Number: awaiting events", verified: false },
      { id: "amount", label: "Amount: awaiting events", verified: false },
      { id: "balance", label: "Balance: awaiting events", verified: false },
    ];
  }

  const hashArgs = events.flatMap((e) =>
    e.args.filter((a) => a.name === "phoneHash" || a.name === "fromHash" || a.name === "toHash")
  );
  const phoneHidden =
    hashArgs.length > 0 &&
    hashArgs.every((a) => BYTES32_RE.test(a.value)) &&
    events.every((e) => e.args.every((a) => !PHONE_LEAK_RE.test(a.value)));

  const valueEvents = events.filter((e) => e.name === "Transferred" || e.name === "Deposited");
  const amountEncrypted =
    valueEvents.length === 0 ||
    valueEvents.every((e) => e.args.every((a) => !/amount|value/i.test(a.name)));

  const balanceHandles = events.flatMap((e) =>
    e.handles.filter((h) => h.fn === "balanceOf")
  );
  const balanceEncrypted =
    balanceHandles.length > 0 &&
    balanceHandles.every((h) => h.handle !== null && BYTES32_RE.test(h.handle));

  return [
    {
      id: "phone",
      label: phoneHidden ? "Phone Number: HIDDEN (verified)" : "Phone Number: UNVERIFIED",
      verified: phoneHidden,
    },
    {
      id: "amount",
      label: amountEncrypted ? "Amount: ENCRYPTED (verified)" : "Amount: UNVERIFIED",
      verified: amountEncrypted,
    },
    {
      id: "balance",
      label: balanceEncrypted ? "Balance: ENCRYPTED (verified)" : "Balance: HANDLE PENDING",
      verified: balanceEncrypted,
    },
  ];
}
