import { defineConfig, devices } from "@playwright/test";
import { E2E_AUTH_SECRET } from "./e2e/fixtures/auth-env";
import { TEST_DATABASE_URL } from "./e2e/fixtures/db";


const VIEWPORT = process.env.PW_VIEWPORT ?? "tablet";
const VIEWPORT_DEVICE: Record<string, Record<string, unknown>> = {
  tablet: devices["iPad (gen 7) landscape"],
  phone: devices["iPhone 13"],
  desktop: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
};
const ACTIVE_DEVICE = VIEWPORT_DEVICE[VIEWPORT] ?? VIEWPORT_DEVICE.tablet;

const HOST = "127.0.0.1";
const PORT = 3100;
const BASE_URL = `http://${HOST}:${PORT}`;
const AUTH_STATE = "e2e/.auth/user.json";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: [
    ["html", { open: "never" }],
    ["list"],
    ["json", { outputFile: "playwright-report/results.json" }],
  ],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "setup",
      testMatch: "**/auth.setup.ts",
    },
    {
      name: VIEWPORT,
      testIgnore: "**/auth.setup.ts",
      use: { ...ACTIVE_DEVICE, storageState: AUTH_STATE },
      dependencies: ["setup"],
    },
  ],
  webServer: {
    command: `npm run build && npx next start --hostname ${HOST} --port ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 180_000,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      AUTH_URL: BASE_URL,
      AUTH_SECRET: E2E_AUTH_SECRET,
      VERCEL: "",
    },
  },
});
