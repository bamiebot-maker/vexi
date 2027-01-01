import { test, expect } from "./fixtures";

test.use({ harness: false });

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "mobile", width: 390, height: 844 },
];

test("layout has no horizontal overflow at desktop, tablet and mobile sizes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/demo");
  await expect(page.getByRole("heading", { name: "Feature Phone Simulator" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Public Observer" })).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(150);

    const metrics = await page.evaluate(() => {
      const doc = document.documentElement;
      const body = document.body;
      const phone = document.querySelector(".phone-wrap")?.getBoundingClientRect();
      const guided = document.querySelector(".guided")?.getBoundingClientRect();
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: doc.scrollWidth,
        bodyScrollWidth: body.scrollWidth,
        phoneLeft: phone?.left ?? 0,
        phoneRight: phone?.right ?? 0,
        guidedLeft: guided?.left ?? 0,
        guidedRight: guided?.right ?? 0,
      };
    });

    expect(metrics.docScrollWidth, `${viewport.name} document overflow`).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.bodyScrollWidth, `${viewport.name} body overflow`).toBeLessThanOrEqual(metrics.innerWidth + 1);
    if (viewport.width === 390) {
      expect(metrics.phoneLeft, "mobile phone fits left edge").toBeGreaterThanOrEqual(-1);
      expect(metrics.phoneRight, "mobile phone fits right edge").toBeLessThanOrEqual(viewport.width + 1);
      expect(metrics.guidedLeft, "mobile guided panel fits left edge").toBeGreaterThanOrEqual(-1);
      expect(metrics.guidedRight, "mobile guided panel fits right edge").toBeLessThanOrEqual(viewport.width + 1);
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("heading", { name: "Feature Phone Simulator" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Public Observer" })).toBeVisible();
});

test("tabs, SMS field, keypad, focus indicator and reduced motion are accessible", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/demo");
  await expect(page.getByRole("heading", { name: "Feature Phone Simulator" })).toBeVisible({ timeout: 30_000 });

  const ussdTab = page.getByRole("tab", { name: "USSD" });
  const smsTab = page.getByRole("tab", { name: "Messages" });
  const panel = page.locator("#sim-phone-panel");

  await expect(ussdTab).toHaveAttribute("aria-controls", "sim-phone-panel");
  await expect(smsTab).toHaveAttribute("aria-controls", "sim-phone-panel");
  await expect(panel).toHaveAttribute("role", "tabpanel");
  await expect(panel).toHaveAttribute("aria-labelledby", "sim-tab-ussd");

  await ussdTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(smsTab).toHaveAttribute("aria-selected", "true");
  await expect(smsTab).toBeFocused();
  await expect(panel).toHaveAttribute("aria-labelledby", "sim-tab-sms");

  await expect(page.getByLabel("SMS message")).toBeVisible();
  await expect(page.getByRole("group", { name: "Phone keypad" })).toBeVisible();
  for (const label of ["Key 1", "Key 2", "Key 3", "Key 4", "Key 5", "Star key", "Hash key", "Backspace", "Enter"]) {
    await expect(page.getByRole("button", { name: label, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Call — dial or send" })).toBeVisible();

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press("Tab");
  const focusState = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      focusVisible: el.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
    };
  });
  expect(focusState).not.toBeNull();
  expect(focusState?.focusVisible).toBe(true);
  expect(focusState?.outlineStyle).not.toBe("none");
  expect(focusState?.outlineWidth).toBeGreaterThan(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await page.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    const button = document.querySelector(".button") as HTMLElement | null;
    return {
      scrollBehavior: html.scrollBehavior,
      transitionDuration: button ? getComputedStyle(button).transitionDuration : "",
    };
  });
  expect(reduced.scrollBehavior).toBe("auto");
  if (reduced.transitionDuration) {
    expect(Number.parseFloat(reduced.transitionDuration)).toBeLessThan(0.01);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
});
