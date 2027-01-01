import { defineConfig } from "@playwright/test";

// Tests run against the real local backend, local FHEVM chain and the built
// production app served by Vite preview (with the same /api proxy as dev).
// web/e2e/serve-vite.mjs prepares web/.env.local from the harness, builds the
// app and starts preview; each functional test restarts the harness itself.
const requestedChannel = process.env.PLAYWRIGHT_CHANNEL ?? "chrome";
const channel = requestedChannel === "chromium" ? undefined : requestedChannel;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4180",
    ...(channel ? { channel } : {}),
    headless: true,
    launchOptions: { args: ["--disable-gpu"] },
    // Keep artifacts small: this environment has very little free disk space.
    trace: "off",
    screenshot: "off",
  },
  webServer: {
    command: "node e2e/serve-vite.mjs",
    cwd: ".",
    url: "http://127.0.0.1:4180/",
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
