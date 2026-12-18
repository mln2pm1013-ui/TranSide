import fs from "node:fs";
import { defineConfig } from "@playwright/test";

const envChromePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
const localLinuxChrome = "/usr/bin/google-chrome";

// Auto-detect preinstalled Linux Chrome locally when present; otherwise use Playwright's
// cross-platform bundled Chromium on macOS, Windows, and GitHub Actions CI.
const resolvedExecutablePath =
  envChromePath ||
  (process.platform === "linux" &&
  !process.env.CI &&
  fs.existsSync(localLinuxChrome)
    ? localLinuxChrome
    : undefined);

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 45_000,
  expect: {
    timeout: 8_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:3100",
    headless: true,
    viewport: { width: 1280, height: 860 },
    launchOptions: {
      ...(resolvedExecutablePath
        ? { executablePath: resolvedExecutablePath }
        : {}),
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
      ],
    },
  },
  webServer: {
    command: "npm run start -- -p 3100 -H 127.0.0.1",
    url: "http://127.0.0.1:3100",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
