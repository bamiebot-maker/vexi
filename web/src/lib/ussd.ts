export const SERVICE_CODE = "*384*8394#";

export function nextUssdText(previous: string, input: string): string {
  return previous ? `${previous}*${input}` : input;
}

export function parseUssdReply(reply: string): { ended: boolean; body: string } {
  if (reply.startsWith("END ")) return { ended: true, body: reply.slice(4) };
  if (reply.startsWith("CON ")) return { ended: false, body: reply.slice(4) };
  return { ended: false, body: reply };
}

export function promptsForPin(text: string): boolean {
  return /4-digit PIN/i.test(text);
}

export function maskInput(value: string): string {
  return "•".repeat(value.length);
}

export function isUsableDialCode(code: string): boolean {
  return code === SERVICE_CODE;
}
