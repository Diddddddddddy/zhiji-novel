import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { TestPlan, TestRun } from "@narrative-os/contracts/dev-testing";
import { loadConfig } from "../../apps/devtools/src/config.js";
import { RunStore } from "../../apps/devtools/src/store.js";

function plan(): TestPlan {
  return {
    schemaVersion: "dev-testing-v1",
    planId: "plan-test",
    createdAt: new Date().toISOString(),
    selection: { suiteIds: ["suite.test"], caseIds: ["case-test"], mode: "FIXTURE" },
    sourceIdentity: {
      gitHead: "test", dirty: false, sourceFingerprint: "fp", registryVersion: "test",
      runnerVersions: {}, piVersion: null, recipeVersion: null, scorerVersion: null,
      datasetIdentity: null, unknown: []
    },
    suiteIds: ["suite.test"], caseIds: ["case-test"], steps: [], prerequisites: [],
    budget: { maxCases: 1, maxCalls: 0, estimatedTokens: null, estimatedCost: { status: "UNKNOWN", amount: null, currency: null } },
    expectedEvidence: [], warnings: [], executable: true, blockedReasons: []
  };
}
function run(): TestRun {
  return {
    schemaVersion: "dev-testing-v1", runId: "run-test", title: "test", parentRunId: null,
    sourceRunId: null, planId: "plan-test", origin: "HOST", mode: "FIXTURE",
    executionState: "QUEUED", verdict: null, failureClass: null, startedAt: new Date().toISOString(),
    finishedAt: null, sourceIdentity: plan().sourceIdentity, environmentRefs: [],
    provenance: { hostId: "host", requestId: "req-test", origin: "HOST", importedFrom: null, parserVersion: null },
    counts: { total: 0, passed: 0, failed: 0, skipped: 0, notRun: 0, inconclusive: 0, environmentErrors: 0, denominator: 0 },
    evidenceRefs: [], caseIds: ["case-test"], warnings: []
  };
}

describe("RunStore", () => {
  let root: string;
  let store: RunStore;
  beforeEach(() => {
    root = mkdtempSync(resolve(tmpdir(), "dev-testing-store-"));
    store = new RunStore(loadConfig(["--root", root, "--db", resolve(root, "test.db"), "--token", "test-token"]));
    store.initialize();
  });
  afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

  it("assigns monotonic event sequence numbers persisted to the event log", () => {
    store.createRun(run(), plan());
    const first = store.appendEvent("run-test", { type: "STAGE_STARTED", stage: "RUNNING", message: "start" });
    const second = store.appendEvent("run-test", { type: "CASE_RESULT", caseId: "case-test", message: "case" });
    expect(first.seq).toBe(2);
    expect(second.seq).toBe(3);
    expect(store.readEvents("run-test", 1).map((event) => event.seq)).toEqual([2, 3]);
  });

  it("persists requestId idempotency across a fresh store instance", () => {
    store.createRun(run(), plan());
    store.bindRequest("req-test", "run-test");
    const reopened = new RunStore(loadConfig(["--root", root, "--db", resolve(root, "test.db"), "--token", "test-token"]));
    reopened.initialize();
    expect(reopened.getRunIdForRequest("req-test")).toBe("run-test");
    reopened.close();
  });

  it("marks an owned in-flight run INTERRUPTED on host restart without re-executing it", () => {
    store.createRun({ ...run(), executionState: "RUNNING" }, plan());
    const reopened = new RunStore(loadConfig(["--root", root, "--db", resolve(root, "test.db"), "--token", "test-token"]));
    reopened.initialize();
    const recovered = reopened.getRun("run-test");
    expect(recovered?.executionState).toBe("INTERRUPTED");
    expect(recovered?.failureClass).toBe("INTERRUPTION");
    expect(recovered?.warnings).toContain("HOST_RESTART_INTERRUPTED");
    reopened.close();
  });
});
