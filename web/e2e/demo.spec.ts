import { test, expect } from "./fixtures";

async function dialVexi(page: import("@playwright/test").Page): Promise<void> {
  await page.keyboard.type("*384*8394#");
  await page.keyboard.press("Enter");
  await expect(page.locator(".phone-screen")).toContainText("Vexi Confidential cUSDT");
}

async function ussdInput(page: import("@playwright/test").Page, text: string): Promise<void> {
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

async function gotoDemo(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/demo");
  await expect(page.getByText("Backend connected")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".observer .conn-live")).toBeVisible({ timeout: 30_000 });
}

async function openMessages(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("tab", { name: "Messages" }).click();
  await expect(page.getByRole("tab", { name: "Messages" })).toHaveAttribute("aria-selected", "true");
}

async function sendSms(page: import("@playwright/test").Page, text: string): Promise<void> {
  const input = page.getByLabel("SMS message");
  await input.fill(text);
  await input.press("Enter");
}

test.describe("VEXI demo end-to-end against the real local backend", () => {
  test("USSD send moves funds and the observer reads the confirmed transfer", async ({ page }) => {
    await gotoDemo(page);
    await dialVexi(page);

    await ussdInput(page, "1");
    await expect(page.locator(".phone-screen")).toContainText("Enter recipient phone or alias");

    await ussdInput(page, "mama");
    await expect(page.locator(".phone-screen")).toContainText("Send cUSDT to Mama");
    await expect(page.locator(".phone-screen")).toContainText("Enter amount");

    await ussdInput(page, "15");
    await expect(page.locator(".phone-screen")).toContainText("Confirm transfer");
    await expect(page.locator(".phone-screen")).toContainText("Send 15.00 cUSDT to Mama");

    await ussdInput(page, "1");
    await expect(page.locator(".phone-screen")).toContainText("Enter your 4-digit PIN");

    await ussdInput(page, "4821");
    await expect(page.locator(".phone-screen")).toContainText("Processing transfer of 15.00 cUSDT to Mama");

    const transferEvent = page
      .locator(".event-item")
      .filter({ hasText: "Transferred" })
      .filter({ hasText: "SUCCESS (1)" });
    await expect(transferEvent).toHaveCount(1, { timeout: 25_000 });
    await expect(transferEvent.first()).toContainText("Transferred");
    await expect(transferEvent.first()).not.toContainText("REVERTED");
  });

  test("SMS two-step send confirms with a masked PIN and the observer reads the transfer", async ({ page }) => {
    await gotoDemo(page);
    await openMessages(page);

    await sendSms(page, "SEND 15 TO MAMA");
    await expect(page.locator(".scr-sms-thread")).toContainText("Confirm: Send 15.00 cUSDT to Mama");
    await expect(page.getByLabel("SMS message")).toHaveAttribute("type", "password");

    await sendSms(page, "4821");
    await expect(page.locator(".scr-sms-thread")).toContainText("Sent 15.00 cUSDT to Mama");
    await expect(page.locator(".scr-sms-thread")).toContainText("Ref: 0x");

    const threadText = await page.locator(".scr-sms-thread").innerText();
    expect(threadText).not.toContain("4821");
    await expect(page.locator(".scr-sms-thread .sms-user").last()).toContainText("••••");

    const transferEvent = page
      .locator(".event-item")
      .filter({ hasText: "Transferred" })
      .filter({ hasText: "SUCCESS (1)" });
    await expect(transferEvent).toHaveCount(1, { timeout: 25_000 });
  });

  test("USSD balance check returns the real seeded balance and active vault status", async ({ page }) => {
    await gotoDemo(page);
    await dialVexi(page);

    await ussdInput(page, "2");
    await expect(page.locator(".phone-screen")).toContainText("Enter your 4-digit PIN to view balance");

    await ussdInput(page, "4821");
    await expect(page.locator(".phone-screen")).toContainText("Balance: 200.00 cUSDT");
    await expect(page.locator(".phone-screen")).toContainText("Vault status: Active");
  });

  test("SMS lock and unlock both appear as confirmed freeze events in the observer", async ({ page }) => {
    await gotoDemo(page);
    await openMessages(page);

    await sendSms(page, "LOCK");
    await expect(page.locator(".scr-sms-thread")).toContainText("Confirm: LOCK your Vexi vault?");
    await sendSms(page, "4821");
    await expect(page.locator(".scr-sms-thread")).toContainText("Vault locked. Outbound transfers are blocked.");

    const freezeEvents = page
      .locator(".event-item")
      .filter({ hasText: "VaultFreezeChanged" })
      .filter({ hasText: "SUCCESS (1)" });
    await expect(freezeEvents).toHaveCount(1, { timeout: 25_000 });

    await sendSms(page, "UNLOCK");
    await expect(page.locator(".scr-sms-thread")).toContainText("Confirm: UNLOCK your Vexi vault?");
    await sendSms(page, "4821");
    await expect(page.locator(".scr-sms-thread")).toContainText("Vault unlocked.");
    await expect(freezeEvents).toHaveCount(2, { timeout: 25_000 });
  });

  test("guided SIM-swap containment runs all real steps and proves execution without fund movement", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));

    await gotoDemo(page);

    await expect(page.getByTestId("guided-scenario")).toContainText("SIM possession alone does not bypass PIN verification");
    await expect(page.getByTestId("guided-run-overcap")).toBeDisabled();

    await page.getByTestId("guided-run-cap").click();
    await expect(page.getByTestId("guided-step-cap")).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(page.getByTestId("guided-step-cap")).toContainText("Starting balance: 200.00 cUSDT");
    await expect(page.getByTestId("guided-step-cap")).toContainText("Daily cap set to 50.00 cUSDT.");

    await page.getByTestId("guided-run-overcap").click();
    await expect(page.getByTestId("guided-step-overcap")).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(page.getByTestId("guided-step-overcap")).toContainText("Sent 60.00 cUSDT to Mama");
    await expect(page.getByTestId("guided-step-overcap")).toContainText("Ref: 0x");

    const transferEvent = page
      .locator(".event-item")
      .filter({ hasText: "Transferred" })
      .filter({ hasText: "SUCCESS (1)" });
    await expect(transferEvent).toHaveCount(1, { timeout: 25_000 });
    await expect(transferEvent.first()).not.toContainText("REVERTED");
    await transferEvent.first().locator("summary").click();
    await expect(transferEvent.first()).toContainText("On-chain status");
    await expect(transferEvent.first()).toContainText("silent 0-transfers on over-cap / low balance also return SUCCESS");

    await page.getByTestId("guided-run-balance").click();
    await expect(page.getByTestId("guided-step-balance")).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(page.getByTestId("guided-step-balance")).toContainText("Balance unchanged at 200.00 cUSDT. 0 cUSDT moved.");

    await page.getByTestId("guided-run-lock").click();
    await expect(page.getByTestId("guided-step-lock")).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(page.getByTestId("guided-step-lock")).toContainText("Vault locked. Outbound transfers are blocked.");

    await page.getByTestId("guided-run-blocked").click();
    await expect(page.getByTestId("guided-step-blocked")).toHaveAttribute("data-status", "done", { timeout: 30_000 });
    await expect(page.getByTestId("guided-step-blocked")).toContainText("Your vault is locked. Unlock before sending.");
    await expect(page.getByTestId("guided-step-blocked")).toContainText(
      "Backend rejection: Your vault is locked. Unlock before sending."
    );

    await expect(page.getByRole("tab", { name: "Messages" })).toHaveAttribute("aria-selected", "true");
    const threadText = await page.locator(".scr-sms-thread").innerText();
    expect(threadText).toContain("Your vault is locked.");
    expect(threadText).not.toContain("4821");
    await expect(page.locator(".scr-sms-thread .sms-user").filter({ hasText: "••••" }).first()).toBeVisible();

    await expect(page.locator(".event-item").filter({ hasText: "DailyCapUpdated" })).toHaveCount(1, { timeout: 25_000 });
    await expect(page.locator(".event-item").filter({ hasText: "VaultFreezeChanged" })).toHaveCount(1, {
      timeout: 25_000,
    });
    expect(consoleErrors).toEqual([]);
  });
});

test.describe("backend unavailable", () => {
  test.use({ harness: false });

  test("shows honest offline, disconnected and SMS error states when the backend and chain are down", async ({ page }) => {
    await page.goto("/demo");

    const offlineChip = page.locator(".api-chip.api-offline");
    await expect(offlineChip).toBeVisible({ timeout: 20_000 });
    await expect(offlineChip).toContainText(/backend|unavailable|reach|error/i);

    await expect(page.locator(".observer .conn-disconnected")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Chain connection failed")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry connection" })).toBeVisible();

    await openMessages(page);
    await sendSms(page, "BALANCE");
    const systemError = page.locator(".scr-sms-thread .sms-system");
    await expect(systemError).toBeVisible({ timeout: 20_000 });
    await expect(systemError).toContainText(/backend|unavailable|reach|error/i);
  });
});
