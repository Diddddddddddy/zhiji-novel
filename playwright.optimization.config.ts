import { defineConfig } from "@playwright/test";
import config from "./playwright.config";
const server = Array.isArray(config.webServer) ? config.webServer[0] : config.webServer;

// These scenarios create their fixture before starting the browser. The fixed
// book guard belongs to a different suite; keep an explicit isolated guard here.
export default defineConfig({
  ...config,
  testMatch: "optimization-audit.spec.ts",
  globalSetup: "scripts/optimization-ui-isolation-guard.mjs",
  globalTeardown: undefined,
  webServer: { ...server, env: { ...server?.env,
    NARRATIVE_OPTIMIZATION_BROWSER: "1",
    NARRATIVE_ACCEPTANCE_RUN_DIR: process.env.NARRATIVE_ACCEPTANCE_RUN_DIR! } }
});
