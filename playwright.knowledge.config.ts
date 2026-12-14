import { defineConfig } from "@playwright/test";
import config from "./playwright.optimization.config";
export default defineConfig({ ...config, testMatch: "knowledge-author-decisions.spec.ts" });
