import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type {
  CaseResult,
  CatalogResponse,
  DiscoveredCase,
  ExecutionState,
  FailureClass,
  TestDefinition,
  TestPlan,
  TestRun,
  Verdict
} from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import type { RunStore } from "./store.js";
import { combineVerdicts } from "./store.js";
import type { ArtifactRegistry } from "./artifacts.js";
import type { RegistryFile } from "./discovery.js";
import { buildCatalog } from "./discovery.js";
import { prepareEnvironment, EnvironmentError } from "./environment.js";
import { readSourceIdentity, sameSourceIdentity } from "./identity.js";
import {
  manualResults,
  runPlaywrightAdapter,
  runReplayAdapter,
  runSemanticAdapter,
  runStaticAdapter,
  runVitestAdapter,
  syntheticCase,
  syntheticCaseId,
  type AdapterContext,
  type AdapterResult
} from "./adapters.js";
import { nowIso } from "./util.js";

interface ActiveRun {
  cancelled: boolean;
  cancel: (() => void) | null;
}

export class RunExecutor {
  readonly #store: RunStore;
  readonly #config: HostConfig;
  readonly #registry: RegistryFile;
  readonly #artifacts: ArtifactRegistry;
  readonly #queue: string[] = [];
  readonly #active = new Map<string, ActiveRun>();
  #draining = false;

  constructor(store: RunStore, config: HostConfig, registry: RegistryFile, artifacts: ArtifactRegistry) {
    this.#store = store;
    this.#config = config;
    this.#registry = registry;
    this.#artifacts = artifacts;
  }

  start(runId: string): void {
    if (!this.#queue.includes(runId)) this.#queue.push(runId);
    void this.#drain();
  }

  activeCount(): number {
    return this.#active.size + this.#queue.length;
  }

  cancel(runId: string): boolean {
    const run = this.#store.getRun(runId);
    if (!run) return false;
    const queuedIndex = this.#queue.indexOf(runId);
    if (queuedIndex >= 0) {
      this.#queue.splice(queuedIndex, 1);
      this.#store.saveRun({ ...run, executionState: "CANCELLED", verdict: "INCONCLUSIVE", finishedAt: nowIso(), warnings: [...run.warnings, "CANCELLED_BEFORE_START"] });
      this.#store.appendEvent(runId, { type: "CANCEL_REQUESTED", stage: null, message: "Cancelled before start" });
      this.#store.appendEvent(runId, { type: "RUN_FINISHED", stage: null, message: "Run cancelled before start" });
      return true;
    }
    const active = this.#active.get(runId);
    if (!active) return false;
    active.cancelled = true;
    this.#store.saveRun({ ...run, executionState: "CANCELLING" });
    this.#store.appendEvent(runId, { type: "CANCEL_REQUESTED", stage: null, message: "Cancellation requested" });
    active.cancel?.();
    return true;
  }

  async #drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      while (this.#queue.length > 0) {
        const runId = this.#queue.shift();
        if (!runId) continue;
        await this.#execute(runId);
      }
    } finally {
      this.#draining = false;
    }
  }

  async #execute(runId: string): Promise<void> {
    const run = this.#store.getRun(runId);
    if (!run || run.executionState !== "QUEUED") return;
    const plan = this.#store.getPlan(run.planId);
    if (!plan) {
      this.#store.saveRun({ ...run, executionState: "INTERRUPTED", verdict: "ENVIRONMENT_ERROR", failureClass: "PRECONDITION", finishedAt: nowIso(), warnings: [...run.warnings, "PLAN_MISSING"] });
      return;
    }
    const active: ActiveRun = { cancelled: false, cancel: null };
    this.#active.set(runId, active);
    let current: TestRun = { ...run, executionState: "PREPARING", startedAt: run.startedAt ?? nowIso() };
    this.#store.saveRun(current);
    this.#store.appendEvent(runId, { type: "STAGE_STARTED", stage: "PREPARING", message: "Preparing run environment" });
    const evidenceRefs = new Set<string>(run.evidenceRefs);
    const warnings: string[] = [];
    let results: CaseResult[] = [];
    let environmentRefs = run.environmentRefs;
    try {
      const suites = this.#registry.suites.filter((suite) => plan.suiteIds.includes(suite.suiteId));
      const catalog = await buildCatalog(this.#config, this.#registry, false);
      const selected = this.#selectedCases(plan, suites, catalog);
      if (active.cancelled) {
        this.#finish(runId, results, evidenceRefs, warnings, true);
        return;
      }
      let dataDir: string | null = null;
      const needsBrowserEnvironment = suites.some((suite) => suite.runner === "PLAYWRIGHT" || suite.runner === "DESKTOP");
      const needsModelConfig = suites.some((suite) => suite.runner === "SEMANTIC");
      if (needsBrowserEnvironment || needsModelConfig) {
        const source = plan.selection.dataSourceId
          ? this.#store.listSources().find((item) => item.sourceId === plan.selection.dataSourceId)
          : null;
        if (!source || !source.available) throw new EnvironmentError("DATA_SOURCE_REQUIRED", "This mode requires a registered data/config source");
        if (needsBrowserEnvironment) {
          const prepared = prepareEnvironment(this.#store, this.#config, source.path, runId);
          dataDir = prepared.ref.dataDir;
          environmentRefs = [prepared.ref];
          warnings.push(...prepared.warnings);
          this.#store.appendEvent(runId, {
            type: "STAGE_FINISHED",
            stage: "PREPARING",
            message: "Environment prepared at " + prepared.ref.environmentId,
            payload: { dataDir: prepared.ref.dataDir, warnings: prepared.warnings }
          });
        } else {
          // Model evaluation reads settings/credentials in place; the CLI copies them
          // into its own temporary runtime and never writes the source directory.
          dataDir = source.path;
          this.#store.appendEvent(runId, {
            type: "STAGE_FINISHED",
            stage: "PREPARING",
            message: "Model config source selected (read-only)",
            payload: { dataDir: source.path }
          });
        }
      } else {
        this.#store.appendEvent(runId, { type: "STAGE_FINISHED", stage: "PREPARING", message: "No isolated data environment required" });
      }
      current = { ...current, executionState: "RUNNING", environmentRefs };
      this.#store.saveRun(current);
      this.#store.appendEvent(runId, { type: "STAGE_STARTED", stage: "RUNNING", message: "Executing " + String(suites.length) + " suite(s)" });
      const runnerVersions = Object.fromEntries(this.#registry.runners.map((runner) => [runner.runnerId, runner.version]));
      const startIdentity = await readSourceIdentity(this.#config.repoRoot, this.#registry.registryVersion, runnerVersions);
      if (!sameSourceIdentity(plan.sourceIdentity, startIdentity)) {
        warnings.push("SOURCE_CHANGED_AFTER_PLAN");
        this.#store.appendEvent(runId, { type: "SOURCE_CHANGED", stage: "RUNNING", message: "Source changed after the plan was created; results do not claim a single fixed code state.", payload: { sourceFingerprint: startIdentity.sourceFingerprint } });
      }

      const context: AdapterContext = {
        run: current,
        plan,
        suites,
        selectedCases: selected,
        catalog,
        registry: this.#registry,
        store: this.#store,
        config: this.#config,
        artifacts: this.#artifacts,
        dataDir,
        hooks: {
          isCancelled: () => active.cancelled,
          registerCancel: (cancel) => { active.cancel = cancel; },
          emit: (type, message, payload) => {
            this.#store.appendEvent(runId, { type, stage: "RUNNING", message, payload: payload ?? null });
          },
          logDir: resolve(this.#store.runDir(runId), "logs")
        }
      };

      for (const group of this.#runnerGroups(suites)) {
        if (active.cancelled) break;
        const groupContext: AdapterContext = { ...context, suites: group };
        let adapterResult: AdapterResult;
        if (group[0]?.runner === "VITEST") adapterResult = await runVitestAdapter(groupContext);
        else if (group[0]?.runner === "PLAYWRIGHT") adapterResult = await runPlaywrightAdapter(groupContext);
        else if (group[0]?.runner === "COMMAND" || group[0]?.runner === "DESKTOP") adapterResult = await runStaticAdapter(groupContext);
        else if (group[0]?.runner === "SEMANTIC") adapterResult = await runSemanticAdapter(groupContext);
        else if (group[0]?.runner === "REPLAY") adapterResult = await runReplayAdapter(groupContext);
        else adapterResult = manualResults(groupContext);
        results.push(...adapterResult.results);
        for (const ref of adapterResult.evidenceRefs) evidenceRefs.add(ref);
        warnings.push(...adapterResult.warnings);
        for (const result of adapterResult.results) {
          this.#store.saveCase(runId, result);
          this.#store.appendEvent(runId, { type: "CASE_RESULT", stage: "RUNNING", caseId: result.caseId, message: result.title + ": " + result.verdict, payload: { verdict: result.verdict, suiteId: result.suiteId } });
        }
        const partial = this.#store.countsForRun(results);
        current = { ...current, caseIds: results.map((item) => item.caseId), counts: partial, evidenceRefs: Array.from(evidenceRefs), warnings: Array.from(new Set([...run.warnings, ...warnings])) };
        this.#store.saveRun(current);
      }
      const endIdentity = await readSourceIdentity(this.#config.repoRoot, this.#registry.registryVersion, runnerVersions);
      if (startIdentity.sourceFingerprint !== endIdentity.sourceFingerprint) {
        warnings.push("SOURCE_CHANGED_DURING_RUN");
        this.#store.appendEvent(runId, { type: "SOURCE_CHANGED", stage: "RUNNING", message: "Source changed while the run was executing; the result is retained but not attributed to one fixed code state.", payload: { sourceFingerprint: endIdentity.sourceFingerprint } });
      }
      this.#finish(runId, results, evidenceRefs, warnings, active.cancelled);
    } catch (error) {
      const failureClass: FailureClass = error instanceof EnvironmentError ? "PRECONDITION" : "ENVIRONMENT";
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(message);
      const suites = this.#registry.suites.filter((suite) => plan.suiteIds.includes(suite.suiteId));
      const catalog = await buildCatalog(this.#config, this.#registry, false).catch(() => null);
      const selected = catalog ? this.#selectedCases(plan, suites, catalog) : [];
      for (const item of selected) {
        const result = this.#errorResult(item, message, failureClass);
        results.push(result);
        this.#store.saveCase(runId, result);
      }
      this.#finish(runId, results, evidenceRefs, warnings, active.cancelled);
    } finally {
      this.#active.delete(runId);
    }
  }

  #finish(runId: string, results: readonly CaseResult[], evidenceRefs: ReadonlySet<string>, warnings: readonly string[], cancelled: boolean): void {
    const run = this.#store.getRun(runId);
    if (!run) return;
    const counts = this.#store.countsForRun(results);
    const verdict: Verdict = cancelled ? "INCONCLUSIVE" : combineVerdicts(results);
    const failed = results.find((item) => item.verdict === "FAIL");
    const state: ExecutionState = cancelled ? "CANCELLED" : "FINISHED";
    const finished: TestRun = {
      ...run,
      executionState: state,
      verdict,
      failureClass: failed?.failureClass ?? (cancelled ? "INTERRUPTION" : null),
      finishedAt: nowIso(),
      counts,
      caseIds: results.map((item) => item.caseId),
      evidenceRefs: Array.from(evidenceRefs),
      warnings: Array.from(new Set([...run.warnings, ...warnings, ...(cancelled ? ["CANCELLED_RUN_NEVER_PASSES"] : [])]))
    };
    this.#store.saveRun(finished);
    this.#store.appendEvent(runId, {
      type: "RUN_FINISHED",
      stage: state,
      message: "Run " + state + " with verdict " + verdict,
      payload: { counts, verdict }
    });
  }

  #selectedCases(plan: TestPlan, suites: readonly TestDefinition[], catalog: CatalogResponse): DiscoveredCase[] {
    const selected: DiscoveredCase[] = [];
    const seen = new Set<string>();
    for (const suite of suites) {
      const discovered = catalog.discoveredCases.filter((item) => item.suiteId === suite.suiteId);
      let candidates = discovered;
      if (plan.caseIds.length > 0) {
        const exact = discovered.filter((item) => plan.caseIds.includes(item.caseId));
        const requestedSynthetic = plan.caseIds.includes(syntheticCaseId(suite));
        candidates = exact.length > 0 ? exact : requestedSynthetic ? [syntheticCase(suite)] : [];
      }
      if (suite.runnerId === "vitest-studio" && plan.caseIds.length === 0) candidates = [syntheticCase(suite)];
      for (const item of candidates) {
        if (seen.has(item.caseId)) continue;
        seen.add(item.caseId);
        selected.push(item);
      }
    }
    return selected;
  }

  #runnerGroups(suites: readonly TestDefinition[]): TestDefinition[][] {
    const order: string[] = ["VITEST", "PLAYWRIGHT", "COMMAND", "DESKTOP", "SEMANTIC", "REPLAY", "MANUAL"];
    const groups: TestDefinition[][] = [];
    for (const runner of order) {
      const group = suites.filter((suite) => suite.runner === runner);
      if (group.length > 0) groups.push(group);
    }
    return groups;
  }

  #errorResult(item: DiscoveredCase, message: string, failureClass: FailureClass): CaseResult {
    return {
      caseId: item.caseId,
      testId: item.testId,
      suiteId: item.suiteId ?? "suite.unregistered",
      title: item.name,
      executionState: "FINISHED",
      verdict: "ENVIRONMENT_ERROR",
      exitCode: null,
      startedAt: null,
      finishedAt: nowIso(),
      durationMs: null,
      assertions: [{ assertionId: "precondition", title: "Run could not start", status: "FAIL", message }],
      skippedReasons: [],
      failureClass,
      requiredEvidenceComplete: false,
      correlations: [],
      rawReportRefs: [],
      evidenceRefs: [],
      summary: message
    };
  }
}
