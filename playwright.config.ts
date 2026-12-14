import { defineConfig } from "@playwright/test";
import { createHash } from "node:crypto";
import path from "node:path";

const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
if (!dataDir) throw new Error("NARRATIVE_ACCEPTANCE_DATA_DIR must point to a retained acceptance clone, never the formal bookshelf");
if (!dataDir.includes("acceptance-evidence")) throw new Error("UI tests require an acceptance-evidence clone");

// The config is evaluated in both the runner and worker processes.
const bootstrap = `ui-acceptance-${createHash("sha256").update(dataDir).digest("hex")}`;
const uiPort = Number.parseInt(process.env.NARRATIVE_UI_PORT ?? "6789", 10);
const runtimePort = Number.parseInt(process.env.NARRATIVE_RUNTIME_PORT ?? "8787", 10);
const uiOrigin = process.env.NARRATIVE_UI_ORIGIN ?? `http://localhost:${uiPort}`;
const runtimeUrl = `http://127.0.0.1:${runtimePort}`;

// T0 固定书安全门：默认只收集不付费、不新建作品的固定书用例。
// tests/browser/manual/ 下的用例必须在完全独立的一次性隔离库上手动运行
// （NARRATIVE_ACCEPTANCE_INCLUDE_MANUAL=1 且 NARRATIVE_ACCEPTANCE_DATA_DIR 指向隔离克隆）。
const includeManual = process.env.NARRATIVE_ACCEPTANCE_INCLUDE_MANUAL === "1";

export default defineConfig({
  testDir: "./tests/browser",
  testIgnore: includeManual ? [] : ["**/manual/**"],
  timeout: 60_000,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: process.env.NARRATIVE_ACCEPTANCE_RUN_DIR
    ? path.join(process.env.NARRATIVE_ACCEPTANCE_RUN_DIR, "playwright")
    : "test-results/ui",
  globalSetup: "scripts/ui-acceptance-global-setup.mjs",
  globalTeardown: "scripts/ui-acceptance-global-teardown.mjs",
  use: {
    baseURL: `http://localhost:${uiPort}/?runtime=${encodeURIComponent(runtimeUrl)}&bootstrap=${bootstrap}`,
    browserName: "chromium",
    channel: "msedge",
    trace: "on",
    screenshot: "on",
    video: "retain-on-failure"
  },
  webServer: {
    command: "node scripts/dev.mjs",
    url: `http://localhost:${uiPort}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NARRATIVE_DATA_DIR: dataDir,
      NARRATIVE_ACCEPTANCE_DATA_DIR: dataDir,
      NARRATIVE_BROWSER_MODEL_FIXTURE: process.env.NARRATIVE_ACCEPTANCE_REAL_MODEL === "1" ? "0" : "1",
      NARRATIVE_BOOTSTRAP_CAPABILITY: bootstrap,
      NARRATIVE_NO_OPEN: "1",
      CI: "true",
      NARRATIVE_REUSABLE_BOOTSTRAP: "1",
      NARRATIVE_UI_PORT: String(uiPort),
      NARRATIVE_RUNTIME_PORT: String(runtimePort),
      NARRATIVE_UI_ORIGIN: uiOrigin,
      NARRATIVE_ALLOWED_ORIGINS: uiOrigin,
      ...(process.env.NARRATIVE_MODEL_CALL_BUDGET
        ? { NARRATIVE_MODEL_CALL_BUDGET: process.env.NARRATIVE_MODEL_CALL_BUDGET }
        : {}),
      ...(process.env.NARRATIVE_ACCEPTANCE_BOOK_MANIFEST
        ? { NARRATIVE_ACCEPTANCE_BOOK_MANIFEST: process.env.NARRATIVE_ACCEPTANCE_BOOK_MANIFEST }
        : {}),
      ...(process.env.NARRATIVE_ACCEPTANCE_CLONE_OF
        ? { NARRATIVE_ACCEPTANCE_CLONE_OF: process.env.NARRATIVE_ACCEPTANCE_CLONE_OF }
        : {}),
      ...(process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD
        ? { NARRATIVE_ACCEPTANCE_BIBLE_MD: process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD }
        : {})
    }
  }
});
