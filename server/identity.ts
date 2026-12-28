import { ethers } from "ethers";

export class InvalidPhoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPhoneError";
  }
}

/**
 * Normalizes Nigerian local formats (080..., 070..., 081..., 090..., 091..., 234..., +234...)
 * and standard E.164 international numbers into strict +<country><subscriber> format.
 */
export function normalizePhoneNumber(raw: string): string {
  if (!raw || typeof raw !== "string") {
    throw new InvalidPhoneError("Phone number is required.");
  }

  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  if (!cleaned) {
    throw new InvalidPhoneError("Phone number is required.");
  }

  // Nigerian 11-digit local format: 070 / 080 / 081 / 090 / 091 + 8 digits
  if (/^0[789][01]\d{8}$/.test(cleaned)) {
    return `+234${cleaned.slice(1)}`;
  }

  // Nigerian 13-digit without leading plus: 234 + [789][01] + 8 digits
  if (/^234[789][01]\d{8}$/.test(cleaned)) {
    return `+${cleaned}`;
  }

  // Nigerian E.164 with leading plus: +234 + [789][01] + 8 digits
  if (/^\+234[789][01]\d{8}$/.test(cleaned)) {
    return cleaned;
  }

  // Reject malformed Nigerian numbers explicitly so typos aren't accepted as generic E.164
  if (cleaned.startsWith("0") || cleaned.startsWith("234") || cleaned.startsWith("+234")) {
    throw new InvalidPhoneError(
      `Invalid Nigerian phone number "${raw}". Expected 080/081/070/090/091 (11 digits) or +234 format.`
    );
  }

  // Generic E.164 for non-Nigerian international numbers (+ followed by 8–15 digits)
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }

  throw new InvalidPhoneError(
    `Invalid phone number "${raw}". Use Nigerian format (080..., +234...) or E.164 (+...).`
  );
}

export function getPhonePepper(explicitPepper?: string): string {
  const pepper = (explicitPepper ?? process.env.VEXI_PHONE_PEPPER ?? "").trim();
  if (!pepper) {
    throw new Error("VEXI_PHONE_PEPPER is required and must be a 32-byte hex string.");
  }
  const normalized = pepper.startsWith("0x") ? pepper : `0x${pepper}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error("VEXI_PHONE_PEPPER must be exactly 32 bytes (64 hex characters).");
  }
  return normalized.toLowerCase();
}

export function computePhoneHash(rawPhone: string, explicitPepper?: string): {
  phoneE164: string;
  phoneHash: string;
} {
  const phoneE164 = normalizePhoneNumber(rawPhone);
  const pepper = getPhonePepper(explicitPepper);
  const phoneHash = ethers.keccak256(
    ethers.solidityPacked(["bytes32", "string"], [pepper, phoneE164])
  );
  return { phoneE164, phoneHash };
}
