import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "./src/config";

const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: "tests",
  globalSetup: "./src/first-sign-in.ts",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  forbidOnly: ci,
  // No retries: a test that passes on the second try is hiding a race, in the test or in the app.
  retries: 0,
  workers: ci ? 2 : 4,
  timeout: 60_000,
  // The Convex client waits up to 16 s before it tries a lost connection again.
  expect: { timeout: 20_000 },
  reporter: ci ? [["github"], ["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: WEB_URL,
    locale: "en-US",
    actionTimeout: 15_000,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "bun stack.ts",
    url: `${WEB_URL}/auth/login`,
    timeout: 240_000,
    stdout: "pipe",
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    // E2E_REUSE=1 uses a stack started with `bun run stack`, while writing tests.
    reuseExistingServer: process.env.E2E_REUSE === "1",
  },
});
