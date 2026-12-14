import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const baseURL = process.env.DAY20_WEB_URL;
const privateDir = process.env.DAY20_PRIVATE_DIR;
if (!baseURL || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL) || !privateDir) {
  throw new Error(
    "Run scripts/verify_day20_e2e.py to prepare isolated local servers.",
  );
}

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  globalTimeout: 300_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  outputDir: resolve(privateDir, "playwright-output"),
  reporter: [["./e2e/reporter.ts"]],
  use: {
    baseURL,
    browserName: "chromium",
    channel: "chrome",
    headless: true,
    acceptDownloads: true,
    trace: "off",
    screenshot: "off",
    video: "off",
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1365, height: 900 } } },
    { name: "mobile", use: { viewport: { width: 390, height: 844 } } },
  ],
});
