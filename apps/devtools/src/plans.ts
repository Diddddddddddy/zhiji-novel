import type {
  CatalogResponse,
  PlanBudget,
  PlanSelection,
  Prerequisite,
  RunnerKind,
  SourceIdentity,
  TestDefinition,
  TestMode,
  TestPlan
} from "@narrative-os/contracts/dev-testing";
import { TEST_MODES } from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import { readSourceIdentity, sameSourceIdentity } from "./identity.js";
import type { RegistryFile } from "./discovery.js";
import type { RunStore } from "./store.js";
import { nowIso, randomId } from "./util.js";

export class PlanError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PlanRequest {
  readonly suiteIds?: readonly string[];
  readonly presetId?: string;
  readonly caseIds?: readonly string[];
  readonly mode?: string;
  readonly sourceId?: string;
  readonly dataSourceId?: string;
  readonly modelProfileId?: string;
  readonly datasetId?: string;
  readonly maxCases?: number;
  readonly maxCalls?: number;
  readonly timeoutMs?: number;
  readonly retainEvidence?: boolean;
}

export async function createPlan(
  store: RunStore,
  config: HostConfig,
  registry: RegistryFile,
  catalog: CatalogResponse,
  request: PlanRequest,
  options: { readonly desktopAvailable?: boolean } = {}
): Promise<TestPlan> {
  const mode = parseMode(request.mode);
  let suiteIds = request.suiteIds ? [...request.suiteIds] : [];
  if (request.presetId) {
    const preset = catalog.presets.find((item) => item.presetId === request.presetId);
    if (!preset) throw new PlanError("PRESET_NOT_FOUND", `Unknown preset: ${request.presetId}`);
    suiteIds = [...preset.suiteIds];
  }
  if (suiteIds.length === 0) throw new PlanError("EMPTY_SELECTION", "Select at least one suite or preset");
  const suites = resolveSuites(registry, suiteIds);
  for (const suite of suites) {
    if (!suite.supportedModes.includes(mode)) {
      throw new PlanError("MODE_NOT_SUPPORTED", `Suite ${suite.suiteId} does not support mode ${mode}`);
    }
  }

  const discoveredCases = catalog.discoveredCases.filter((item) => suiteIds.includes(item.suiteId ?? ""));
  const requestedCaseIds = request.caseIds ? [...request.caseIds] : [];
  let caseIds: string[];
  if (requestedCaseIds.length > 0) {
    const allowed = new Set(discoveredCases.map((item) => item.caseId));
    for (const caseId of requestedCaseIds) {
      if (!allowed.has(caseId)) throw new PlanError("CASE_NOT_IN_SELECTION", `Case is not part of the selected suites: ${caseId}`);
    }
    caseIds = requestedCaseIds;
  } else {
    caseIds = discoveredCases.map((item) => item.caseId);
    for (const suite of suites) {
      if (suite.selectors.length > 0 && !caseIds.some((caseId) => discoveredCases.some((item) => item.caseId === caseId && item.suiteId === suite.suiteId))) {
        caseIds.push(`case-file-${suite.suiteId.replace(/[^a-zA-Z0-9_-]/g, "-")}`);
      }
    }
  }

  const prerequisites = dedupePrerequisites(suites.flatMap((suite) => suite.prerequisites));
  const blockedReasons: string[] = [];
  const warnings: string[] = [];
  const source = request.dataSourceId ? store.listSources().find((item) => item.sourceId === request.dataSourceId) : null;
  if (request.dataSourceId && !source) blockedReasons.push(`DATA_SOURCE_NOT_REGISTERED: ${request.dataSourceId}`);
  if (source && !source.available) blockedReasons.push(`DATA_SOURCE_UNAVAILABLE: ${source.sourceId}`);
  for (const prerequisite of prerequisites) {
    if (!prerequisite.required) continue;
    if (prerequisite.kind === "MODEL_PROFILE" && !request.modelProfileId) blockedReasons.push("MODEL_PROFILE_REQUIRED");
    if (prerequisite.kind === "DATASET" && !request.datasetId) blockedReasons.push("DATASET_REQUIRED");
    if (prerequisite.kind === "CREDENTIAL" && !request.modelProfileId) blockedReasons.push("CREDENTIAL_BACKED_PROFILE_REQUIRED");
    if (prerequisite.kind === "DATA_DIR" && !request.dataSourceId) blockedReasons.push("DATA_SOURCE_REQUIRED");
    if (prerequisite.kind === "PORT" || prerequisite.kind === "EXECUTABLE" || prerequisite.kind === "ENVIRONMENT") continue;
    if (prerequisite.kind === "MANUAL") blockedReasons.push("MANUAL_STEP_REQUIRES_INTERACTIVE_WORKSPACE");
    if (prerequisite.kind === "DESKTOP" && !options.desktopAvailable) blockedReasons.push("DESKTOP_CAPABILITY_NOT_DETECTED_IN_HOST");
  }
  if (mode === "MODEL_EVALUATION") {
    if (!request.datasetId) blockedReasons.push("DATASET_REQUIRED");
  }
  if (mode === "MODEL_EVALUATION" || mode === "BROWSER_MODEL") {
    warnings.push("REAL_MODEL_CALLS_WILL_BE_BILLED");
  }
  if (suiteIds.some((suiteId) => catalog.suites.find((suite) => suite.suiteId === suiteId)?.flowId === "F04")) {
    warnings.push("KNOWLEDGE_CLOSURE_MAY_USE_GOLD_SIMULATED_AUTHOR");
  }
  if (prerequisites.some((item) => item.kind === "DATA_DIR")) {
    warnings.push("DATA_WILL_BE_CLONED_TO_AN_ISOLATED_ENVIRONMENT");
  }

  const runnerVersions = Object.fromEntries(registry.runners.map((runner) => [runner.runnerId, runner.version]));
  const sourceIdentity = await readSourceIdentity(config.repoRoot, registry.registryVersion, runnerVersions);
  const maxCases = clampInt(request.maxCases ?? Math.max(caseIds.length, suites.length), 1, 500);
  const realModel = mode === "MODEL_EVALUATION" || mode === "BROWSER_MODEL";
  const maxCalls = clampInt(request.maxCalls ?? (realModel ? Math.max(1, caseIds.length) : 0), 0, 2000);
  const budget: PlanBudget = {
    maxCases,
    maxCalls,
    estimatedTokens: null,
    estimatedCost: { status: "UNKNOWN", amount: null, currency: null }
  };
  const plan: TestPlan = {
    schemaVersion: "dev-testing-v1",
    planId: randomId("plan"),
    createdAt: nowIso(),
    selection: {
      suiteIds,
      caseIds,
      mode,
      ...(request.sourceId ? { sourceId: request.sourceId } : {}),
      ...(request.dataSourceId ? { dataSourceId: request.dataSourceId } : {}),
      ...(request.modelProfileId ? { modelProfileId: request.modelProfileId } : {}),
      ...(request.datasetId ? { datasetId: request.datasetId } : {}),
      maxCases,
      maxCalls,
      ...(request.timeoutMs ? { timeoutMs: request.timeoutMs } : {}),
      retainEvidence: request.retainEvidence ?? true
    },
    sourceIdentity,
    suiteIds,
    caseIds,
    steps: buildSteps(suites, realModel, prerequisites),
    prerequisites,
    budget,
    expectedEvidence: Array.from(new Set(suites.flatMap((suite) => suite.expectedEvidence.map((item) => item.kind)))),
    warnings,
    executable: blockedReasons.length === 0,
    blockedReasons: Array.from(new Set(blockedReasons))
  };
  store.savePlan(plan);
  return plan;
}

export async function ensurePlanFresh(plan: TestPlan, config: HostConfig, registry: RegistryFile): Promise<{ fresh: boolean; current: SourceIdentity; reasons: string[] }> {
  const runnerVersions = Object.fromEntries(registry.runners.map((runner) => [runner.runnerId, runner.version]));
  const current = await readSourceIdentity(config.repoRoot, registry.registryVersion, runnerVersions);
  const reasons: string[] = [];
  if (!sameSourceIdentity(plan.sourceIdentity, current)) reasons.push("SOURCE_IDENTITY_CHANGED");
  return { fresh: reasons.length === 0, current, reasons };
}

export function parseMode(value: unknown): TestMode {
  if (typeof value !== "string" || !TEST_MODES.includes(value as TestMode)) {
    throw new PlanError("INVALID_MODE", `Unsupported test mode: ${String(value)}`);
  }
  return value as TestMode;
}

function resolveSuites(registry: RegistryFile, suiteIds: readonly string[]): TestDefinition[] {
  const map = new Map(registry.suites.map((suite) => [suite.suiteId, suite]));
  const result: TestDefinition[] = [];
  for (const suiteId of suiteIds) {
    const suite = map.get(suiteId);
    if (!suite) throw new PlanError("SUITE_NOT_FOUND", `Unknown suite: ${suiteId}`);
    result.push(suite);
  }
  return result;
}

function buildSteps(suites: readonly TestDefinition[], realModel: boolean, prerequisites: readonly Prerequisite[]): TestPlan["steps"] {
  const groups = new Map<RunnerKind, TestDefinition[]>();
  for (const suite of suites) {
    const group = groups.get(suite.runner) ?? [];
    group.push(suite);
    groups.set(suite.runner, group);
  }
  return Array.from(groups.entries()).map(([runner, group], index) => ({
    stepId: `step-${index + 1}-${runner.toLowerCase()}`,
    title: `${runner}: ${group.length} suite(s)`,
    runner,
    realModel,
    expectedArtifacts: Array.from(new Set(group.flatMap((suite) => suite.expectedEvidence.map((item) => item.kind)))),
    prerequisites
  }));
}

function dedupePrerequisites(items: readonly Prerequisite[]): Prerequisite[] {
  const seen = new Set<string>();
  const result: Prerequisite[] = [];
  for (const item of items) {
    const key = `${item.kind}|${item.description}|${String(item.required)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(Math.floor(value), max));
}
