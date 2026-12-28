import crypto from "node:crypto";

export const PIN_MAX_ATTEMPTS = 3;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

export class InvalidPinFormatError extends Error {
  constructor(message = "PIN must be exactly 4 numeric digits.") {
    super(message);
    this.name = "InvalidPinFormatError";
  }
}

export class PinLockedError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(`Too many failed PIN attempts. Try again in ${Math.ceil(retryAfterMs / 60000)} minute(s).`);
    this.name = "PinLockedError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class PinMismatchError extends Error {
  readonly attemptsRemaining: number;
  constructor(attemptsRemaining: number) {
    super(
      attemptsRemaining > 0
        ? `Incorrect PIN. ${attemptsRemaining} attempt(s) remaining.`
        : "Incorrect PIN. Vault PIN access is temporarily locked."
    );
    this.name = "PinMismatchError";
    this.attemptsRemaining = attemptsRemaining;
  }
}

export function assertValidPinFormat(pin: string): void {
  if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) {
    throw new InvalidPinFormatError();
  }
}

export function hashPin(pin: string): { salt: string; hash: string } {
  assertValidPinFormat(pin);
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  return { salt, hash: derived.toString("hex") };
}

export function verifyPinHash(pin: string, salt: string, expectedHashHex: string): boolean {
  if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) return false;
  const derived = crypto.scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(expectedHashHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}
