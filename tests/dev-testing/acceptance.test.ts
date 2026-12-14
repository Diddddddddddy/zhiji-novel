import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { acceptanceRunFromEvidence, scanAcceptanceEvidence } from "../../apps/devtools/src/readers/acceptance.js";
import type { RegistryFile } from "../../apps/devtools/src/discovery.js";

const registry: RegistryFile = {
  schemaVersion: "dev-testing-registry-v1", registryVersion: "test", runners: [], modules: [], suites: [], presets: []
};

describe("acceptance evidence reader", () => {
  it("reads the nested Playwright .last-run.json instead of inventing a terminal result", () => {
    const root = mkdtempSync(resolve(tmpdir(), "dev-testing-acceptance-"));
    try {
      const runDir = resolve(root, "browser-run-6-final");
      mkdirSync(resolve(runDir, "playwright"), { recursive: true });
      writeFileSync(resolve(runDir, "playwright", "trace.zip"), "trace");
      writeFileSync(resolve(runDir, "playwright", ".last-run.json"), JSON.stringify({ status: "passed" }));
      writeFileSync(resolve(runDir, "startup-log.jsonl"), JSON.stringify({ event: "vite_ready", at: "2026-10-13T10:55:46.406Z" }) + "\n");
      const evidence = scanAcceptanceEvidence(root);
      expect(evidence).toHaveLength(1);
      expect(evidence[0]?.lastRunStatus).toBe("passed");
      const built = acceptanceRunFromEvidence({
        evidence: evidence[0]!,
        sourceId: "source",
        registry,
        artifactRef: () => null
      });
      expect(built?.run.verdict).toBe("PASS");
      expect(built?.run.warnings).toContain("RESULT_DERIVED_FROM_PLAYWRIGHT_LAST_RUN");
      expect(built?.result.verdict).toBe("PASS");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
