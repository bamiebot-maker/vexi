import { test as base, expect } from "@playwright/test";
import { startHarness, stopHarness } from "./harness";

export const test = base.extend<{ harness: boolean; _harnessLifecycle: void }>({
  harness: [true, { option: true }],
  _harnessLifecycle: [
    async ({ harness }, use) => {
      if (harness) {
        await startHarness();
      } else {
        await stopHarness();
      }
      try {
        await use(undefined);
      } finally {
        await stopHarness();
      }
    },
    { auto: true },
  ],
});

export { expect };
