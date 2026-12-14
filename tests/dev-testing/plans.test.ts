import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { CatalogResponse, TestDefinition } from "@narrative-os/contracts/dev-testing";
import { loadConfig } from "../../apps/devtools/src/config.js";
import { RunStore } from "../../apps/devtools/src/store.js";
import { PlanError, createPlan } from "../../apps/devtools/src/plans.js";
import type { RegistryFile } from "../../apps/devtools/src/discovery.js";

const suite: TestDefinition = {
  suiteId: "suite.test", version: "1", title: "test", purpose: "test", moduleIds: ["m"], flowId: null,
  leafRefs: [], runner: "VITEST", runnerId: "vitest-root", supportedModes: ["FIXTURE", "BROWSER_FIXTURE"],
  selectors: [{ kind: "FILE", value: "tests/dev-testing/registry.test.ts" }], prerequisites: [],
  parameterSchema: { fields: [] }, expectedEvidence: [], coverageSteps: [], command: null, adapterOptions: {}
};
const browserSuite: TestDefinition = {
  ...suite,
  suiteId: "suite.browser",
  supportedModes: ["BROWSER_FIXTURE"],
  prerequisites: [{ kind: "DATA_DIR", description: "isolated acceptance data", required: true }]
};
const registry: RegistryFile = {
  schemaVersion: "dev-testing-registry-v1", registryVersion: "test",
  runners: [{ runnerId: "vitest-root", kind: "VITEST", label: "root", version: "3.2.4", configPath: "vitest.workspace.ts", project: "root" }],
  modules: [{ moduleId: "m", title: "m", leafRefs: [], dimensions: [], flowIds: [], gaps: [] }],
  suites: [suite, browserSuite], presets: []
};
const catalog: CatalogResponse = {
  schemaVersion: "dev-testing-v1", generatedAt: new Date().toISOString(), registryVersion: "test",
  modules: registry.modules, suites: [suite, browserSuite], presets: [], runners: registry.runners,
  discoveredFiles: [], discoveryErrors: [], counts: { suites: 1, discoveredFiles: 1, discoveredCases: 1, registeredFiles: 1, unregisteredFiles: 0, unavailableFiles: 0, ignoredLocalFiles: 0 },
  discoveredCases: [{ testId: "root|tests/a.test.ts|case", caseId: "case-a", suiteId: "suite.test", runnerId: "vitest-root", project: "root", file: "tests/a.test.ts", name: "case" }]
};

describe("plan builder", () => {
  let root: string;
  let store: RunStore;
  beforeEach(() => {
    root = mkdtempSync(resolve(tmpdir(), "dev-testing-plan-"));
    store = new RunStore(loadConfig(["--root", root, "--db", resolve(root, "test.db"), "--token", "t"]));
    store.initialize();
  });
  afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

  it("builds and persists an executable fixture plan", async () => {
    const plan = await createPlan(store, store.config, registry, catalog, { suiteIds: ["suite.test"], mode: "FIXTURE", maxCases: 3 });
    expect(plan.executable).toBe(true);
    expect(plan.caseIds).toEqual(["case-a"]);
    expect(plan.budget.maxCases).toBe(3);
    expect(store.getPlan(plan.planId)?.planId).toBe(plan.planId);
  });

  it("blocks a browser plan without an isolated data source", async () => {
    const plan = await createPlan(store, store.config, registry, catalog, { suiteIds: ["suite.browser"], mode: "BROWSER_FIXTURE" });
    expect(plan.executable).toBe(false);
    expect(plan.blockedReasons).toContain("DATA_SOURCE_REQUIRED");
  });

  it("refuses a mode the suite does not support", async () => {
    await expect(createPlan(store, store.config, registry, catalog, { suiteIds: ["suite.test"], mode: "MODEL_EVALUATION" }))
      .rejects.toMatchObject({ code: "MODE_NOT_SUPPORTED" });
    await expect(createPlan(store, store.config, registry, catalog, { suiteIds: [], mode: "FIXTURE" }))
      .rejects.toBeInstanceOf(PlanError);
  });
});
