import type { Logger } from "./logger";

export interface SmsNotifier {
  sendSms(toPhoneE164: string, message: string): Promise<void>;
}

/**
 * Production outbound SMS sender backed by Africa's Talking Messaging API.
 * When AT_API_KEY / AT_USERNAME are unset (e.g. local dev without sandbox creds),
 * logs a redacted delivery notice instead of throwing.
 */
export class AfricasTalkingSmsNotifier implements SmsNotifier {
  private readonly username: string;
  private readonly apiKey: string;
  private readonly senderId: string;
  private readonly logger?: Logger;

  constructor(opts?: {
    username?: string;
    apiKey?: string;
    senderId?: string;
    logger?: Logger;
  }) {
    this.username = (opts?.username ?? process.env.AT_USERNAME ?? "").trim();
    this.apiKey = (opts?.apiKey ?? process.env.AT_API_KEY ?? "").trim();
    this.senderId = (opts?.senderId ?? process.env.AT_SENDER_ID ?? "").trim();
    this.logger = opts?.logger;
  }

  async sendSms(toPhoneE164: string, message: string): Promise<void> {
    if (!this.username || !this.apiKey) {
      this.logger?.warn("sms_outbound_skipped_no_credentials", {
        reason: "AT_USERNAME or AT_API_KEY not configured",
      });
      return;
    }

    const endpoint =
      this.username.toLowerCase() === "sandbox"
        ? "https://api.sandbox.africastalking.com/version1/messaging"
        : "https://api.africastalking.com/version1/messaging";

    const form = new URLSearchParams({
      username: this.username,
      to: toPhoneE164,
      message,
    });
    if (this.senderId) form.set("from", this.senderId);

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        apiKey: this.apiKey,
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Africa's Talking SMS failed (${res.status})`);
    }
  }
}
