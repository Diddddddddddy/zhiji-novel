import { defineConfig } from "@playwright/test";

const uiPort = Number.parseInt(process.env.DEV_TESTING_UI_PORT ?? "6796", 10);
const token = process.env.DEV_TESTING_TOKEN ?? "devtools-ui-token";
const uiOrigin = `http://localhost:${uiPort}`;

export default defineConfig({
  testDir: "./tests/browser/devtools",
  timeout: 240_000,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "test-results/dev-testing-ui",
  use: {
    baseURL: `http://localhost:${uiPort}`,
    browserName: "chromium",
    channel: "msedge",
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  webServer: {
    command: "node scripts/dev-testing.mjs",
    url: `${uiOrigin}/devtools.html`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      DEV_TESTING_NO_OPEN: "1",
      DEV_TESTING_PORT: process.env.DEV_TESTING_PORT ?? "8791",
      DEV_TESTING_UI_PORT: String(uiPort),
      DEV_TESTING_TOKEN: token,
      DEV_TESTING_UI_ORIGIN: uiOrigin,
      CI: "true"
    }
  }
});
