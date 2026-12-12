import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const e2eDbPath = path.resolve(process.cwd(), ".data", "e2e-playwright.sqlite");
const e2eStorageDir = path.resolve(process.cwd(), ".data", "e2e-playwright-storage");

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: {
    timeout: 12_000,
  },
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "on-first-retry",
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: "npm run dev -- --webpack --port 3100 --hostname 127.0.0.1",
    url: "http://127.0.0.1:3100/api/health",
    reuseExistingServer: false,
    timeout: 90_000,
    env: {
      PORT: "3100",
      PROOFLEDGER_DB_PATH: e2eDbPath,
      PROOFLEDGER_STORAGE_DIR: e2eStorageDir,
      ALLOW_DEMO_MODE: "true",
      ENABLE_LOCAL_PAYMENT_SIMULATOR: "true",
      STRIPE_SECRET_KEY: "",
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "",
      STRIPE_WEBHOOK_SECRET: "",
      NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3100",
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
