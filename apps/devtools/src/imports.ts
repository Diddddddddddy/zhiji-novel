import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import type {
  CaseResult,
  RegisteredSource,
  TestRun
} from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import type { ArtifactRegistry } from "./artifacts.js";
import type { RegistryFile } from "./discovery.js";
import type { RunStore } from "./store.js";
import { historicalSourceIdentity } from "./identity.js";
import { readVitestObservations, vitestVerdict, type VitestReport } from "./readers/vitest.js";
import { readSemanticDirectory, semanticCaseResult, type SemanticCaseData } from "./readers/semantic.js";
import { continuityCaseResults, continuityVerdict, readContinuityReport, type ContinuityReport } from "./readers/continuity.js";
import { acceptanceRunFromEvidence, scanAcceptanceEvidence, type AcceptanceRunEvidence } from "./readers/acceptance.js";
import { readPlaywrightObservations, type PlaywrightReport } from "./readers/playwright.js";
import { nowIso, readJsonFile, sha256, toPosix } from "./util.js";

export interface ImportSummary {
  readonly sourceId: string;
  readonly importedRuns: readonly string[];
  readonly skippedRuns: readonly string[];
  readonly errors: readonly string[];
}

interface ImportContext {
  readonly store: RunStore;
  readonly config: HostConfig;
  readonly artifacts: ArtifactRegistry;
  readonly registry: RegistryFile;
}

export function defaultSourceDefinitions(config: HostConfig): Omit<RegisteredSource, "runIds" | "available" | "unavailableReason" | "importedAt">[] {
  const defs: Omit<RegisteredSource, "runIds" | "available" | "unavailableReason" | "importedAt">[] = [];
  const add = (sourceId: string, title: string, path: string, format: string): void => {
    defs.push({ sourceId, kind: "HISTORY", title, path: resolve(config.repoRoot, path), readOnly: true, format, parserVersion: "dev-testing-import-v1" });
  };
  add("history.knowledge-closure.2026-10-13", "K01 knowledge closure 2026-10-13", "docs/reviews/knowledge-closure/2026-10-13", "mixed");
  const semanticRoot = resolve(config.repoRoot, "docs/reviews/semantic-quality");
  if (existsSync(semanticRoot)) {
    for (const entry of readdirSync(semanticRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) add(`history.semantic-quality.${entry.name}`, `Semantic quality ${entry.name}`, `docs/reviews/semantic-quality/${entry.name}`, "semantic");
    }
  }
  const piRoot = resolve(config.repoRoot, "docs/reviews/pi-compatibility");
  if (existsSync(piRoot)) {
    for (const entry of readdirSync(piRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) add(`history.pi-compatibility.${entry.name}`, `Pi compatibility ${entry.name}`, `docs/reviews/pi-compatibility/${entry.name}`, "mixed");
    }
  }
  add("history.acceptance.knowledge-closure-20261013", "Browser acceptance knowledge-closure-20261013", "test-results/acceptance-evidence/knowledge-closure-20261013", "acceptance");
  if (config.appDataEvidenceRoot) {
    add("history.appdata.acceptance-evidence", "Desktop acceptance evidence (APPDATA)", config.appDataEvidenceRoot, "acceptance");
  }
  if (config.appDataEvidenceRoot) {
    const fixedBook = resolve(config.appDataEvidenceRoot, "dev-runs", "run-20260926060843620-15948");
    if (existsSync(resolve(fixedBook, "narrative.db"))) {
      defs.push({
        sourceId: "source.fixed-book.acceptance",
        kind: "HISTORY",
        title: "Fixed acceptance book (APPDATA clone)",
        path: fixedBook,
        readOnly: true,
        format: "fixed-book",
        parserVersion: "fixed-book-v1"
      });
    }
  }
  const modelConfig = resolve(config.repoRoot, "data");
  if (existsSync(modelConfig)) {
    defs.push({
      sourceId: "model-config.local",
      kind: "MODEL_PROFILE",
      title: "Local model configuration (read-only)",
      path: modelConfig,
      readOnly: true,
      format: "model-config",
      parserVersion: "model-config-v1"
    });
  }
  return defs;
}

export function registerDefaultSources(store: RunStore, config: HostConfig): readonly RegisteredSource[] {
  const existing = new Map(store.listSources().map((source) => [source.sourceId, source]));
  for (const definition of defaultSourceDefinitions(config)) {
    const previous = existing.get(definition.sourceId);
    const available = existsSync(definition.path);
    store.upsertSource({
      ...definition,
      runIds: previous?.runIds ?? [],
      available,
      unavailableReason: available ? null : "SOURCE_PATH_MISSING",
      importedAt: previous?.importedAt ?? null
    });
  }
  return store.listSources();
}

export async function importAllSources(context: ImportContext): Promise<ImportSummary[]> {
  const sources = registerDefaultSources(context.store, context.config);
  const summaries: ImportSummary[] = [];
  for (const source of sources) {
    if (!source.available) {
      summaries.push({ sourceId: source.sourceId, importedRuns: [], skippedRuns: [], errors: ["SOURCE_PATH_MISSING"] });
      continue;
    }
    summaries.push(await importSource(context, source));
  }
  return summaries;
}

export async function importSourceById(context: ImportContext, sourceId: string): Promise<ImportSummary> {
  registerDefaultSources(context.store, context.config);
  const source = context.store.listSources().find((item) => item.sourceId === sourceId);
  if (!source) return { sourceId, importedRuns: [], skippedRuns: [], errors: ["SOURCE_NOT_REGISTERED"] };
  if (!source.available) return { sourceId, importedRuns: [], skippedRuns: [], errors: ["SOURCE_PATH_MISSING"] };
  return importSource(context, source);
}

async function importSource(context: ImportContext, source: RegisteredSource): Promise<ImportSummary> {
  const importedRuns: string[] = [];
  const skippedRuns: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const record = (runId: string): void => {
    if (seen.has(runId)) return;
    seen.add(runId);
    importedRuns.push(runId);
  };

  if (source.format === "acceptance") {
    const evidence = scanAcceptanceEvidence(source.path);
    for (const item of evidence) {
      const built = acceptanceRunFromEvidence({
        evidence: item,
        sourceId: source.sourceId,
        registry: context.registry,
        artifactRef: (path, label) => context.artifacts.refForEvidence(path, label)?.artifactId ?? null
      });
      if (!built) continue;
      if (context.store.getRun(built.run.runId)) { skippedRuns.push(built.run.runId); continue; }
      context.store.createRun(built.run, syntheticPlan(source, built.run));
      context.store.saveCase(built.run.runId, built.result);
      context.store.saveCaseDetail(built.run.runId, built.result.caseId, {
        mode: "BROWSER_FIXTURE",
        evidenceDirectory: item.directory,
        manifest: item.manifest,
        lastRunStatus: item.lastRunStatus,
        notes: ["Imported browser acceptance evidence; runtime DB is available only if the source directory retains one."]
      });
      record(built.run.runId);
    }
  } else {
    for (const file of collectJsonFiles(source.path, 3)) {
      try {
        const size = statSync(file).size;
        if (size > 50 * 1024 * 1024) { errors.push("FILE_TOO_LARGE:" + toPosix(relative(context.config.repoRoot, file))); continue; }
        const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        const summary = importJsonValue(context, source, file, value);
        if (summary) {
          for (const runId of summary.runs) record(runId);
          errors.push(...summary.errors);
        }
      } catch (error) {
        errors.push("PARSE_FAILED:" + toPosix(relative(context.config.repoRoot, file)) + ":" + (error instanceof Error ? error.message : String(error)));
      }
    }
  }

  const previous = context.store.listSources().find((item) => item.sourceId === source.sourceId);
  context.store.upsertSource({
    ...source,
    runIds: Array.from(new Set([...(previous?.runIds ?? []), ...importedRuns, ...skippedRuns])),
    importedAt: nowIso()
  });
  return { sourceId: source.sourceId, importedRuns, skippedRuns, errors };
}

function importJsonValue(context: ImportContext, source: RegisteredSource, file: string, value: Record<string, unknown>): { runs: string[]; errors: string[] } | null {
  const relativeFile = toPosix(relative(source.path, file));
  if (typeof value.numTotalTests === "number" && Array.isArray(value.testResults)) {
    const runId = importVitestReport(context, source, file, relativeFile, value as unknown as VitestReport);
    return { runs: runId ? [runId] : [], errors: [] };
  }
  if (Array.isArray(value.suites) && value.config && typeof value.config === "object") {
    const runId = importPlaywrightReport(context, source, file, relativeFile, value as unknown as PlaywrightReport);
    return { runs: runId ? [runId] : [], errors: [] };
  }
  if (typeof value.mode === "string" && Array.isArray(value.chapters)) {
    const runId = importContinuity(context, source, file, relativeFile, value as unknown as ContinuityReport);
    return { runs: runId ? [runId] : [], errors: [] };
  }
  if (basename(file) === "metrics.json") {
    const runIds = importSemantic(context, source, resolve(file, ".."));
    return { runs: runIds, errors: [] };
  }
  return null;
}

function importVitestReport(context: ImportContext, source: RegisteredSource, file: string, relativeFile: string, report: VitestReport): string | null {
  const runId = `import-${sha256(`${source.sourceId}|${relativeFile}`).slice(0, 16)}`;
  if (context.store.getRun(runId)) return null;
  const observations = readVitestObservations(report, context.config.repoRoot);
  const artifact = context.artifacts.refForEvidence(file, basename(file));
  const evidenceRefs = artifact ? [artifact.artifactId] : [];
  const cases: CaseResult[] = observations.map((observation) => {
    const testId = `vitest-root|${observation.file}|${observation.name}`;
    return {
      caseId: `case-${sha256(testId).slice(0, 16)}`,
      testId,
      suiteId: "suite.imported.vitest",
      title: observation.name,
      executionState: "FINISHED",
      verdict: vitestVerdict(observation.status),
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      durationMs: observation.durationMs,
      assertions: [{
        assertionId: "runner",
        title: observation.name,
        status: observation.status === "passed" ? "PASS" : observation.status === "failed" ? "FAIL" : "NOT_RUN",
        message: observation.failureMessages.join("\n").slice(0, 4000) || null
      }],
      skippedReasons: observation.status === "pending" ? ["RUNNER_PENDING"] : [],
      failureClass: observation.status === "failed" ? "ASSERTION" : null,
      requiredEvidenceComplete: true,
      correlations: [],
      rawReportRefs: evidenceRefs,
      evidenceRefs,
      summary: observation.failureMessages[0]?.slice(0, 500) ?? null
    };
  });
  const failures = cases.filter((item) => item.verdict === "FAIL").length;
  const skipped = cases.filter((item) => item.verdict === "NOT_TESTED").length;
  const verdict = failures > 0 ? "FAIL" : skipped > 0 ? "PARTIAL" : cases.length > 0 ? "PASS" : "INCONCLUSIVE";
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId,
    title: `Vitest · ${source.title} · ${relativeFile}`,
    parentRunId: null,
    sourceRunId: null,
    planId: "imported",
    origin: "IMPORTED",
    mode: "FIXTURE",
    executionState: "FINISHED",
    verdict,
    failureClass: failures > 0 ? "ASSERTION" : null,
    startedAt: typeof report.startTime === "number" ? new Date(report.startTime).toISOString() : null,
    finishedAt: null,
    sourceIdentity: historicalSourceIdentity(context.registry.registryVersion, { "vitest-root": String(context.registry.runners.find((runner) => runner.runnerId === "vitest-root")?.version ?? "unknown") }),
    environmentRefs: [],
    provenance: { hostId: "import", requestId: null, origin: "IMPORTED", importedFrom: file, parserVersion: "vitest-json-v1" },
    counts: {
      total: cases.length,
      passed: cases.filter((item) => item.verdict === "PASS").length,
      failed: failures,
      skipped,
      notRun: skipped,
      inconclusive: 0,
      environmentErrors: 0,
      denominator: cases.length
    },
    evidenceRefs,
    caseIds: cases.map((item) => item.caseId),
    warnings: ["HISTORICAL_REPORT_NO_LIVE_PROCESS", "COUNTS_ARE_FROM_THIS_REPORT_ONLY_DO_NOT_SUM_WITH_OTHER_RUNS"]
  };
  const suiteIds = Array.from(new Set(observations.map((observation) =>
    context.registry.suites.find((suite) => suite.selectors.some((selector) => selector.kind === "FILE" && selector.value === observation.file))?.suiteId
  ).filter((value): value is string => Boolean(value))));
  context.store.createRun(run, syntheticPlan(source, run, suiteIds));
  for (const result of cases) context.store.saveCase(runId, result);
  return runId;
}

function importPlaywrightReport(context: ImportContext, source: RegisteredSource, file: string, relativeFile: string, report: PlaywrightReport): string | null {
  const runId = `import-${sha256(`${source.sourceId}|${relativeFile}`).slice(0, 16)}`;
  if (context.store.getRun(runId)) return null;
  const observations = readPlaywrightObservations(report, context.config.repoRoot, resolve(file, ".."));
  const artifact = context.artifacts.refForEvidence(file, basename(file));
  const evidenceRefs = artifact ? [artifact.artifactId] : [];
  const cases: CaseResult[] = observations.map((observation) => {
    const testId = `browser|${observation.file}|${observation.name}`;
    return {
      caseId: `case-${sha256(testId).slice(0, 16)}`,
      testId,
      suiteId: "suite.imported.playwright",
      title: observation.name,
      executionState: "FINISHED",
      verdict: observation.status,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      durationMs: observation.durationMs,
      assertions: [{ assertionId: "playwright", title: observation.name, status: observation.status === "PASS" ? "PASS" : observation.status === "FAIL" ? "FAIL" : "NOT_RUN", message: observation.failureMessages.join("\n").slice(0, 4000) || null }],
      skippedReasons: observation.status === "NOT_TESTED" ? ["PLAYWRIGHT_SKIPPED"] : [],
      failureClass: observation.status === "FAIL" ? "ASSERTION" : null,
      requiredEvidenceComplete: true,
      correlations: [],
      rawReportRefs: evidenceRefs,
      evidenceRefs,
      summary: observation.failureMessages[0]?.slice(0, 500) ?? null
    };
  });
  const failures = cases.filter((item) => item.verdict === "FAIL").length;
  const skipped = cases.filter((item) => item.verdict === "NOT_TESTED").length;
  const verdict = failures > 0 ? "FAIL" : skipped > 0 ? "PARTIAL" : cases.length > 0 ? "PASS" : "INCONCLUSIVE";
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId,
    title: `Playwright · ${source.title} · ${relativeFile}`,
    parentRunId: null,
    sourceRunId: null,
    planId: "imported",
    origin: "IMPORTED",
    mode: "BROWSER_FIXTURE",
    executionState: "FINISHED",
    verdict,
    failureClass: failures > 0 ? "ASSERTION" : null,
    startedAt: null,
    finishedAt: null,
    sourceIdentity: historicalSourceIdentity(context.registry.registryVersion, { playwright: String(context.registry.runners.find((runner) => runner.runnerId === "playwright")?.version ?? "unknown") }),
    environmentRefs: [],
    provenance: { hostId: "import", requestId: null, origin: "IMPORTED", importedFrom: file, parserVersion: "playwright-json-v1" },
    counts: { total: cases.length, passed: cases.filter((item) => item.verdict === "PASS").length, failed: failures, skipped, notRun: skipped, inconclusive: 0, environmentErrors: 0, denominator: cases.length },
    evidenceRefs,
    caseIds: cases.map((item) => item.caseId),
    warnings: ["HISTORICAL_REPORT_NO_LIVE_PROCESS"]
  };
  const suiteIds = Array.from(new Set(observations.map((observation) =>
    context.registry.suites.find((suite) => suite.selectors.some((selector) => selector.kind === "FILE" && selector.value === observation.file))?.suiteId
  ).filter((value): value is string => Boolean(value))));
  context.store.createRun(run, syntheticPlan(source, run, suiteIds));
  for (const result of cases) context.store.saveCase(runId, result);
  return runId;
}

function importSemantic(context: ImportContext, source: RegisteredSource, directory: string): string[] {
  const semantic = readSemanticDirectory(directory);
  if (!semantic) return [];
  const relativeDir = toPosix(relative(source.path, directory));
  const runId = `import-${sha256(`${source.sourceId}|${relativeDir}`).slice(0, 16)}`;
  if (context.store.getRun(runId)) return [];
  const metricsRef = context.artifacts.refForEvidence(semantic.metricsPath, "metrics.json");
  const evidenceRefs = metricsRef ? [metricsRef.artifactId] : [];
  const cases: CaseResult[] = [];
  for (const casePath of semantic.casePaths) {
    const data = readJsonFile<SemanticCaseData>(casePath);
    const caseRef = context.artifacts.refForEvidence(casePath, basename(casePath));
    const built = semanticCaseResult({
      data,
      casePath,
      runId,
      suiteId: "suite.semantic.evaluate",
      testId: `semantic|${relativeDir}|${data.caseId ?? basename(casePath)}`,
      evidenceRefs: caseRef ? [...evidenceRefs, caseRef.artifactId] : evidenceRefs
    });
    cases.push(built.result);
    context.store.saveCase(runId, built.result);
    context.store.saveCaseDetail(runId, built.result.caseId, {
      ...built.detail,
      scope: scopeFromSemantic(data),
      sourceExtraction: {
        mode: "MODEL",
        goldArtifactId: null,
        candidateArtifactId: caseRef?.artifactId ?? null,
        metrics: built.result.verdict === "INCONCLUSIVE" ? (built.detail.metrics as Record<string, number | null> ?? {}) : {},
        notes: [
          "Request/response is a provider call record, not a complete Pi transcript.",
          "No predeclared threshold: quality verdict is INCONCLUSIVE, not PASS."
        ]
      }
    });
  }
  const failures = typeof semantic.metrics.failures === "object" && Array.isArray(semantic.metrics.failures) ? semantic.metrics.failures.length : 0;
  const unsafe = semantic.metrics.unsafeCanonAcceptance ?? 0;
  const verdict = unsafe > 0 ? "FAIL" : failures > 0 ? "PARTIAL" : cases.length > 0 ? "INCONCLUSIVE" : "NOT_TESTED";
  const identity = semantic.metrics.identity ?? {};
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId,
    title: `Semantic · ${source.title} · ${relativeDir || "."}`,
    parentRunId: null,
    sourceRunId: null,
    planId: "imported",
    origin: "IMPORTED",
    mode: "MODEL_EVALUATION",
    executionState: "FINISHED",
    verdict,
    failureClass: unsafe > 0 ? "ASSERTION" : null,
    startedAt: semantic.metrics.startedAt ?? null,
    finishedAt: semantic.metrics.finishedAt ?? null,
    sourceIdentity: {
      ...historicalSourceIdentity(context.registry.registryVersion, {}),
      gitHead: null,
      recipeVersion: semantic.metrics.recipe ?? null,
      scorerVersion: semantic.metrics.scorerVersion ?? null,
      datasetIdentity: semantic.metrics.datasetHash ?? null,
      unknown: ["gitHead", "dirty", "sourceFingerprint", "piVersion", "runnerVersions"]
    },
    environmentRefs: [],
    provenance: { hostId: "import", requestId: null, origin: "IMPORTED", importedFrom: directory, parserVersion: "semantic-metrics-v1" },
    counts: {
      total: cases.length,
      passed: 0,
      failed: cases.filter((item) => item.verdict === "FAIL").length,
      skipped: 0,
      notRun: 0,
      inconclusive: cases.filter((item) => item.verdict === "INCONCLUSIVE").length,
      environmentErrors: 0,
      denominator: cases.length
    },
    evidenceRefs,
    caseIds: cases.map((item) => item.caseId),
    warnings: [
      "MODEL_QUALITY_WITHOUT_PREDECLARED_THRESHOLD_IS_INCONCLUSIVE",
      "FIXTURE_GOLD_IS_PROTOCOL_CONTROL_NOT_MODEL_QUALITY",
      ...(typeof identity.model === "string" ? [`MODEL:${String(identity.provider ?? "unknown")}/${identity.model}`] : [])
    ]
  };
  context.store.createRun(run, syntheticPlan(source, run, ["suite.semantic.evaluate"]));
  return [runId];
}

function importContinuity(context: ImportContext, source: RegisteredSource, file: string, relativeFile: string, report: ContinuityReport): string | null {
  const runId = `import-${sha256(`${source.sourceId}|${relativeFile}`).slice(0, 16)}`;
  if (context.store.getRun(runId)) return null;
  const artifact = context.artifacts.refForEvidence(file, basename(file));
  const evidenceRefs = artifact ? [artifact.artifactId] : [];
  const cases = continuityCaseResults({ report, reportPath: file, runId, suiteId: "suite.knowledge.continuity-probe", evidenceRefs });
  const verdict = continuityVerdict(report);
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId,
    title: `Knowledge continuity · ${source.title} · ${relativeFile}`,
    parentRunId: null,
    sourceRunId: null,
    planId: "imported",
    origin: "IMPORTED",
    mode: "COMPONENT_REPLAY",
    executionState: "FINISHED",
    verdict,
    failureClass: verdict === "FAIL" ? "ASSERTION" : null,
    startedAt: null,
    finishedAt: null,
    sourceIdentity: historicalSourceIdentity(context.registry.registryVersion, {}),
    environmentRefs: [],
    provenance: { hostId: "import", requestId: null, origin: "IMPORTED", importedFrom: file, parserVersion: "continuity-v1" },
    counts: {
      total: cases.length,
      passed: cases.filter((item) => item.verdict === "PASS").length,
      failed: cases.filter((item) => item.verdict === "FAIL").length,
      skipped: 0,
      notRun: 0,
      inconclusive: cases.filter((item) => item.verdict === "PARTIAL").length,
      environmentErrors: 0,
      denominator: cases.length
    },
    evidenceRefs,
    caseIds: cases.map((item) => item.caseId),
    warnings: [
      ...(report.simulatedAuthor ? ["GOLD_SIMULATED_AUTHOR_NOT_REAL_AUTHOR"] : []),
      "COMPONENT_REPLAY_DOES_NOT_PROVE_MODEL_QUALITY"
    ]
  };
  context.store.createRun(run, syntheticPlan(source, run, ["suite.knowledge.continuity-probe"]));
  for (const result of cases) {
    context.store.saveCase(runId, result);
    context.store.saveCaseDetail(runId, result.caseId, {
      mode: report.mode ?? "COMPONENT_REPLAY",
      simulatedAuthor: report.simulatedAuthor ?? null,
      scope: report.scope ?? null,
      note: report.note ?? null,
      chapters: report.chapters ?? [],
      rebuildEqual: report.rebuildEqual ?? null,
      coldRestartEqual: report.coldRestartEqual ?? null,
      independentProcessRestartEqual: report.independentProcessRestartEqual ?? null
    });
  }
  return runId;
}

function scopeFromSemantic(data: SemanticCaseData): { projectId: string | null; branchId: string | null; chapterId: string | null } {
  const request = (data.report?.request ?? {}) as Record<string, unknown>;
  return {
    projectId: typeof request.projectId === "string" ? request.projectId : null,
    branchId: typeof request.branchId === "string" ? request.branchId : null,
    chapterId: typeof request.chapterId === "string" ? request.chapterId : null
  };
}

function syntheticPlan(source: RegisteredSource, run: TestRun, suiteIds: readonly string[] = []): import("@narrative-os/contracts/dev-testing").TestPlan {
  return {
    schemaVersion: "dev-testing-v1",
    planId: "plan-import-" + run.runId,
    createdAt: run.startedAt ?? nowIso(),
    selection: { suiteIds: [], caseIds: [], mode: run.mode },
    sourceIdentity: run.sourceIdentity,
    suiteIds,
    caseIds: run.caseIds,
    steps: [],
    prerequisites: [],
    budget: { maxCases: run.counts.total, maxCalls: 0, estimatedTokens: null, estimatedCost: { status: "UNKNOWN", amount: null, currency: null } },
    expectedEvidence: [],
    warnings: ["IMPORTED_HISTORICAL_RUN"],
    executable: false,
    blockedReasons: ["IMPORTED_READ_ONLY"]
  };
}

function collectJsonFiles(directory: string, maxDepth: number): string[] {
  const results: string[] = [];
  const visit = (current: string, depth: number): void => {
    if (depth < 0) return;
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory()) visit(path, depth - 1);
      else if (entry.name.endsWith(".json")) results.push(path);
    }
  };
  visit(directory, maxDepth);
  return results.sort();
}
