import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const registry = JSON.parse(readFileSync(resolve("tests/dev-testing/catalog.json"), "utf8")) as {
  schemaVersion: string;
  registryVersion: string;
  runners: { runnerId: string; version: string }[];
  modules: { moduleId: string }[];
  suites: {
    suiteId: string;
    moduleIds: string[];
    runnerId: string;
    supportedModes: string[];
    selectors: { kind: string; value: string }[];
    coverageSteps: unknown[];
  }[];
  presets: { presetId: string; suiteIds: string[] }[];
};

describe("dev-testing registry", () => {
  it("registers every current repository test file exactly once", () => {
    const files = new Set<string>();
    for (const suite of registry.suites) {
      for (const selector of suite.selectors) if (selector.kind === "FILE") files.add(selector.value);
    }
    expect(files.size).toBe(94);
    for (const file of files) expect(existsSync(resolve(file))).toBe(true);
  });

  it("has stable unique suite IDs and valid module references", () => {
    const ids = new Set<string>();
    const modules = new Set(registry.modules.map((module) => module.moduleId));
    for (const suite of registry.suites) {
      expect(ids.has(suite.suiteId)).toBe(false);
      ids.add(suite.suiteId);
      expect(suite.supportedModes.length).toBeGreaterThan(0);
      for (const moduleId of suite.moduleIds) expect(modules.has(moduleId)).toBe(true);
    }
  });

  it("keeps preset references valid", () => {
    const ids = new Set(registry.suites.map((suite) => suite.suiteId));
    for (const preset of registry.presets) {
      for (const suiteId of preset.suiteIds) expect(ids.has(suiteId)).toBe(true);
    }
  });

  it("declares runner versions instead of assuming one runner version", () => {
    expect(registry.runners.find((runner) => runner.runnerId === "vitest-root")?.version).toBe("3.2.4");
    expect(registry.runners.find((runner) => runner.runnerId === "vitest-studio")?.version).toBe("1.6.1");
    expect(registry.runners.find((runner) => runner.runnerId === "playwright")?.version).toBe("1.63.0");
  });
});
