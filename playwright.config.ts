import fs from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

const fallbackExecutable = [
  chromium.executablePath(),
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].find((candidate) => Boolean(candidate && fs.existsSync(candidate)));

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:4173",
    headless: true,
    trace: "retain-on-failure",
    ...(fallbackExecutable ? { launchOptions: { executablePath: fallbackExecutable } } : {}),
  },
  webServer: {
    command: "npm run preview --workspace=@tessivra/web -- --port 4173 --host 127.0.0.1",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
