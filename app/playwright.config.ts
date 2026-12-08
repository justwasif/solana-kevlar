import { defineConfig, devices } from "@playwright/test";
import { homedir } from "node:os";
import { chromeLibraryPath } from "./e2e/chrome-libs.ts";

const chrome = `${homedir()}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`;
const libraryPath = chromeLibraryPath(chrome);

export default defineConfig({
  testDir: "./e2e",
  timeout: 360_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm start",
    cwd: ".",
    url: "http://127.0.0.1:3000",
    reuseExistingServer: false,
    timeout: 90_000,
    env: {
      ...process.env,
      NODE_OPTIONS: "--max-old-space-size=2048",
    },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          executablePath: chrome,
          env: {
            ...process.env,
            ...(libraryPath ? { LD_LIBRARY_PATH: libraryPath } : {}),
          },
        },
      },
    },
  ],
});
