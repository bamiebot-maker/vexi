import { describe, expect, it } from "vitest";
import {
  SERVICE_CODE,
  isUsableDialCode,
  maskInput,
  nextUssdText,
  parseUssdReply,
  promptsForPin,
} from "./ussd";

describe("USSD helpers", () => {
  it("builds the cumulative '*' chained text field", () => {
    let text = "";
    text = nextUssdText(text, "1");
    expect(text).toBe("1");
    text = nextUssdText(text, "Mama");
    expect(text).toBe("1*Mama");
    text = nextUssdText(text, "0");
    expect(text).toBe("1*Mama*0");
    expect(nextUssdText("", "00")).toBe("00");
  });

  it("splits CON and END replies from the backend", () => {
    expect(parseUssdReply("CON Vexi Confidential cUSDT\n1. Send cUSDT")).toEqual({
      ended: false,
      body: "Vexi Confidential cUSDT\n1. Send cUSDT",
    });
    expect(parseUssdReply("END Balance: 175.00 cUSDT\nVault status: Active")).toEqual({
      ended: true,
      body: "Balance: 175.00 cUSDT\nVault status: Active",
    });
  });

  it("detects PIN prompts and masks input", () => {
    expect(promptsForPin("Enter your 4-digit PIN:\n00. Cancel")).toBe(true);
    expect(promptsForPin("Confirm: Set daily cap? Reply with your 4-digit PIN within 2 min, or CANCEL.")).toBe(true);
    expect(promptsForPin("Balance: 175.00 cUSDT")).toBe(false);
    expect(maskInput("4821")).toBe("••••");
  });

  it("only accepts the real VEXI service code", () => {
    expect(isUsableDialCode(SERVICE_CODE)).toBe(true);
    expect(isUsableDialCode("*384*8394")).toBe(false);
    expect(isUsableDialCode("*123#")).toBe(false);
  });
});
