import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import type {
  CaseResult,
  CatalogResponse,
  TestDefinition,
  TestPlan,
  TestRun
} from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import type { RunStore } from "./store.js";
import type { ArtifactRegistry } from "./artifacts.js";
import type { RegistryFile } from "./discovery.js";
import type { DiscoveredCase } from "@narrative-os/contracts/dev-testing";
import { spawnCommand, commandSummary, type CommandResult } from "./process.js";
import { readVitestObservations, parseVitestReportFile, vitestVerdict, type VitestReport } from "./readers/vitest.js";
import { readPlaywrightObservations, type PlaywrightReport } from "./readers/playwright.js";
import { readSemanticDirectory, semanticCaseResult, type SemanticCaseData } from "./readers/semantic.js";
import { continuityCaseResults, continuityVerdict, readContinuityReport } from "./readers/continuity.js";
import { allocateDistinctPorts, prepareEnvironment } from "./environment.js";
import { ensureDir, nowIso, readJsonFile, redactSecrets, sha256, toPosix } from "./util.js";

export interface AdapterHooks {
  readonly isCancelled: () => boolean;
  readonly registerCancel: (cancel: () => void) => void;
  readonly emit: (type: "STAGE_STARTED" | "STAGE_FINISHED" | "OUTPUT" | "CASE_RESULT", message: string, payload?: Record<string, unknown>) => void;
  readonly logDir: string;
}

export interface AdapterContext {
  readonly run: TestRun;
  readonly plan: TestPlan;
  readonly suites: readonly TestDefinition[];
  readonly selectedCases: readonly DiscoveredCase[];
  readonly catalog: CatalogResponse;
  readonly registry: RegistryFile;
  readonly store: RunStore;
  readonly config: HostConfig;
  readonly artifacts: ArtifactRegistry;
  readonly dataDir: string | null;
  readonly hooks: AdapterHooks;
}

export interface AdapterResult {
  readonly results: readonly CaseResult[];
  readonly evidenceRefs: readonly string[];
  readonly warnings: readonly string[];
}

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

export async function runVitestAdapter(context: AdapterContext): Promise<AdapterResult> {
  const suites = context.suites.filter((suite) => suite.runnerId === "vitest-root" || suite.runnerId === "vitest-studio");
  const results: CaseResult[] = [];
  const evidenceRefs: string[] = [];
  const warnings: string[] = [];
  const groups = groupBy(suites, (suite) => suite.runnerId);
  for (const [runnerId, group] of groups) {
    const studio = runnerId === "vitest-studio";
    const selected = context.selectedCases.filter((item) => group.some((suite) => suite.suiteId === item.suiteId));
    const files = Array.from(new Set([
      ...selected.map((item) => item.file),
      ...group.flatMap((suite) => suite.selectors.filter((selector) => selector.kind === "FILE").map((selector) => selector.value))
    ])).filter((file) => file.length > 0);
    if (files.length === 0) {
      warnings.push("NO_VITEST_FILES_SELECTED");
      continue;
    }
    const reportPath = resolve(context.hooks.logDir, `${runnerId}.json`);
    const logPath = resolve(context.hooks.logDir, `${runnerId}.log`);
    const args = studio
      ? ["node_modules/vitest/vitest.mjs", "run", "--reporter=json", `--outputFile=${reportPath}`, "--pool=forks", ...files]
      : ["node_modules/vitest/vitest.mjs", "run", "--workspace", "vitest.workspace.ts", "--reporter=json", `--outputFile=${reportPath}`, "--maxWorkers=1", "--no-file-parallelism", ...files];
    const cwd = studio ? resolve(context.config.repoRoot, "apps/studio") : context.config.repoRoot;
    context.hooks.emit("STAGE_STARTED", "Running " + commandSummary(process.execPath, args), { runnerId, files });
    const processResult = await executeCommand({
      context,
      executable: process.execPath,
      args,
      cwd,
      logPath,
      timeoutMs: context.plan.selection.timeoutMs ?? DEFAULT_TIMEOUT_MS
    });
    context.hooks.emit("STAGE_FINISHED", "Vitest exited with code " + String(processResult.exitCode), { runnerId, exitCode: processResult.exitCode, timedOut: processResult.timedOut });
    const reportRef = addEvidence(context, evidenceRefs, reportPath, runnerId + ".json");
    addEvidence(context, evidenceRefs, logPath, runnerId + ".log");
    if (!existsSync(reportPath)) {
      warnings.push("VITEST_REPORT_MISSING:" + runnerId);
      for (const item of selected) results.push(errorCase(context, item, "runner", "Vitest report missing", "ENVIRONMENT"));
      continue;
    }
    let report: VitestReport;
    try { report = parseVitestReportFile(reportPath); }
    catch (error) {
      warnings.push("VITEST_REPORT_PARSE_FAILED:" + (error instanceof Error ? error.message : String(error)));
      for (const item of selected) results.push(errorCase(context, item, "runner", "Vitest report could not be parsed", "PARSER"));
      continue;
    }
    const observations = readVitestObservations(report, context.config.repoRoot);
    const byKey = new Map(observations.map((item) => [item.file + "|" + item.name, item]));
    for (const item of selected) {
      const observation = byKey.get(item.file + "|" + item.name);
      if (!observation) {
        results.push(notRunCase(context, item, processResult.cancelled ? "CANCELLED_BEFORE_RESULT" : "TEST_NOT_FOUND_IN_REPORT"));
        continue;
      }
      const cancelledResult = processResult.cancelled;
      results.push(caseFromObservation({
        context,
        item,
        verdict: cancelledResult && observation.status === "failed" ? "INCONCLUSIVE" : vitestVerdict(observation.status),
        exitCode: processResult.exitCode,
        durationMs: observation.durationMs,
        assertions: [{
          assertionId: "runner",
          title: observation.name,
          status: observation.status === "passed" ? "PASS" : observation.status === "failed" ? "FAIL" : "NOT_RUN",
          message: redactSecrets(observation.failureMessages.join("\n")).slice(0, 8000) || null
        }],
        failureClass: cancelledResult ? "INTERRUPTION" : observation.status === "failed" ? "ASSERTION" : processResult.timedOut ? "TIMEOUT" : null,
        evidenceRefs: reportRef ? [reportRef] : [],
        summary: observation.failureMessages[0]?.slice(0, 500) ?? null,
        requiredEvidenceComplete: true
      }));
    }
    if (selected.length === 0) {
      for (const suite of group) {
        const item = syntheticCase(suite);
        const fileResult = (report.testResults ?? []).find((file) => toPosix(file.name ?? "").endsWith(item.file));
        results.push(caseFromObservation({
          context,
          item,
          verdict: fileResult?.status === "passed" ? "PASS" : fileResult?.status === "failed" ? "FAIL" : "NOT_TESTED",
          exitCode: processResult.exitCode,
          durationMs: typeof fileResult?.endTime === "number" && typeof fileResult?.startTime === "number" ? fileResult.endTime - fileResult.startTime : null,
          assertions: [{ assertionId: "file", title: suite.title, status: fileResult?.status === "passed" ? "PASS" : fileResult?.status === "failed" ? "FAIL" : "NOT_RUN", message: fileResult?.message?.slice(0, 4000) ?? null }],
          failureClass: fileResult?.status === "failed" ? "ASSERTION" : null,
          evidenceRefs: reportRef ? [reportRef] : [],
          summary: fileResult?.message?.slice(0, 500) ?? null,
          requiredEvidenceComplete: true
        }));
      }
    }
  }
  return { results, evidenceRefs, warnings };
}

export async function runPlaywrightAdapter(context: AdapterContext): Promise<AdapterResult> {
  const results: CaseResult[] = [];
  const evidenceRefs: string[] = [];
  const warnings: string[] = [];
  const suites = context.suites.filter((suite) => suite.runner === "PLAYWRIGHT");
  if (suites.length === 0) return { results, evidenceRefs, warnings: ["NO_PLAYWRIGHT_SUITE"] };
  if (!context.dataDir) {
    for (const item of context.selectedCases) results.push(errorCase(context, item, "precondition", "Browser run requires an isolated data source", "PRECONDITION"));
    return { results, evidenceRefs, warnings: ["DATA_SOURCE_REQUIRED"] };
  }
  const selected = context.selectedCases;
  const files = Array.from(new Set([
    ...selected.map((item) => item.file),
    ...suites.flatMap((suite) => suite.selectors.filter((selector) => selector.kind === "FILE").map((selector) => selector.value))
  ])).filter(Boolean);
  const config = pickPlaywrightConfig(files);
  const reportPath = resolve(context.hooks.logDir, "playwright.json");
  const outputDir = resolve(context.hooks.logDir, "playwright-output");
  const logPath = resolve(context.hooks.logDir, "playwright.log");
  const [uiPort, runtimePort] = await allocateDistinctPorts(2);
  const fixedBookEnv = fixedBookEnvironment(context);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...fixedBookEnv,
    NARRATIVE_ACCEPTANCE_DATA_DIR: context.dataDir,
    NARRATIVE_DATA_DIR: context.dataDir,
    NARRATIVE_ACCEPTANCE_RUN_DIR: resolve(context.dataDir, "browser-output"),
    NARRATIVE_BROWSER_MODEL_FIXTURE: context.plan.selection.mode === "BROWSER_MODEL" ? "0" : "1",
    NARRATIVE_ACCEPTANCE_REAL_MODEL: context.plan.selection.mode === "BROWSER_MODEL" ? "1" : "0",
    ...(context.plan.selection.mode === "BROWSER_MODEL"
      ? {
          NARRATIVE_MODEL_CALL_BUDGET: String(Math.max(1, context.plan.budget.maxCalls)),
          NARRATIVE_ACCEPTANCE_SCENARIO: selected.map((item) => item.name.split(" > ").pop() ?? item.name).join(";")
        }
      : {}),
    NARRATIVE_UI_PORT: String(uiPort),
    NARRATIVE_RUNTIME_PORT: String(runtimePort),
    NARRATIVE_UI_ORIGIN: "http://127.0.0.1:" + String(uiPort),
    NARRATIVE_NO_OPEN: "1",
    CI: "true",
    NARRATIVE_REUSABLE_BOOTSTRAP: "1",
    PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
    NARRATIVE_ACCEPTANCE_INCLUDE_MANUAL: files.some((file) => file.includes("/manual/")) ? "1" : "0"
  };
  const args = ["node_modules/@playwright/test/cli.js", "test", "--config", config, "--reporter=json", "--output", outputDir, ...files];
  context.hooks.emit("STAGE_STARTED", "Running " + commandSummary(process.execPath, args), { runnerId: "playwright", files, uiPort, runtimePort });
  const processResult = await executeCommand({
    context,
    executable: process.execPath,
    args,
    cwd: context.config.repoRoot,
    env,
    logPath,
    timeoutMs: context.plan.selection.timeoutMs ?? DEFAULT_TIMEOUT_MS
  });
  context.hooks.emit("STAGE_FINISHED", "Playwright exited with code " + String(processResult.exitCode), { runnerId: "playwright", exitCode: processResult.exitCode, timedOut: processResult.timedOut });
  addEvidence(context, evidenceRefs, logPath, "playwright.log");
  const report = readPlaywrightReport(reportPath, processResult.stdout);
  if (!report) {
    for (const item of selected) results.push(errorCase(context, item, "runner", "Playwright JSON report missing", "PARSER"));
    return { results, evidenceRefs, warnings: ["PLAYWRIGHT_REPORT_MISSING"] };
  }
  const reportRef = addEvidence(context, evidenceRefs, reportPath, "playwright.json");
  const observations = readPlaywrightObservations(report, context.config.repoRoot, outputDir);
  const byKey = new Map(observations.map((item) => [item.file + "|" + item.name, item]));
  for (const item of selected) {
    const observation = byKey.get(item.file + "|" + item.name);
    if (!observation) {
      results.push(notRunCase(context, item, processResult.cancelled ? "CANCELLED_BEFORE_RESULT" : "SPEC_NOT_FOUND_IN_REPORT"));
      continue;
    }
    const attachmentRefs: string[] = [];
    for (const attachment of observation.attachments) {
      if (attachment.path) {
        const ref = addEvidence(context, evidenceRefs, attachment.path, attachment.name);
        if (ref) attachmentRefs.push(ref);
      }
    }
    results.push(caseFromObservation({
      context,
      item,
      verdict: processResult.cancelled && observation.status === "FAIL" ? "INCONCLUSIVE" : observation.status,
      exitCode: processResult.exitCode,
      durationMs: observation.durationMs,
      assertions: [{ assertionId: "playwright", title: observation.name, status: observation.status === "PASS" ? "PASS" : observation.status === "FAIL" ? "FAIL" : "NOT_RUN", message: redactSecrets(observation.failureMessages.join("\n")).slice(0, 8000) || null }],
      failureClass: processResult.cancelled ? "INTERRUPTION" : observation.status === "FAIL" ? "ASSERTION" : processResult.timedOut ? "TIMEOUT" : null,
      evidenceRefs: reportRef ? [reportRef, ...attachmentRefs] : attachmentRefs,
      summary: observation.failureMessages[0]?.slice(0, 500) ?? null,
      requiredEvidenceComplete: Boolean(reportRef)
    }));
  }
  return { results, evidenceRefs, warnings };
}

export async function runStaticAdapter(context: AdapterContext): Promise<AdapterResult> {
  const results: CaseResult[] = [];
  const evidenceRefs: string[] = [];
  const warnings: string[] = [];
  for (const suite of context.suites.filter((item) => item.runner === "COMMAND" || item.runner === "DESKTOP")) {
    const target = String(suite.adapterOptions.staticTarget ?? suite.adapterOptions.desktopTarget ?? "");
    const commands = commandsForTarget(context.config.repoRoot, suite.runner, target, context.dataDir);
    const caseId = syntheticCaseId(suite);
    const assertions: CaseResult["assertions"][number][] = [];
    let exitCode: number | null = null;
    let cancelled = false;
    const desktopEvidence: string[] = [];
    const desktopEnv = suite.runner === "DESKTOP" ? fixedBookEnvironment(context) : {};
    const logPath = resolve(context.hooks.logDir, suite.suiteId.replace(/[^a-zA-Z0-9_-]/g, "-") + ".log");
    for (const command of commands) {
      context.hooks.emit("STAGE_STARTED", commandSummary(command.executable, command.args), { runnerId: suite.runnerId });
      const result = await executeCommand({
        context,
        executable: command.executable,
        args: command.args,
        cwd: command.cwd,
        logPath,
        append: true,
        env: { ...(command.env ?? {}), ...desktopEnv },
        timeoutMs: context.plan.selection.timeoutMs ?? 20 * 60 * 1000
      });
      exitCode = result.exitCode;
      if (suite.runner === "DESKTOP") {
        const match = /Acceptance evidence:\s*(.+)/.exec(result.stdout + "\n" + result.stderr);
        if (match?.[1]) {
          const evidenceRoot = match[1].trim();
          for (const name of ["manifest.json", "stdout.log", "stderr.log", "failure.md"]) {
            const path = resolve(evidenceRoot, name);
            addEvidence(context, desktopEvidence, path, name);
          }
        }
      }
      if (result.cancelled) {
        cancelled = true;
        assertions.push({ assertionId: command.stepId, title: command.stepId, status: "NOT_RUN", message: "CANCELLED_BEFORE_RESULT" });
        break;
      }
      assertions.push({
        assertionId: command.stepId,
        title: command.stepId,
        status: result.timedOut ? "FAIL" : result.exitCode === 0 ? "PASS" : "FAIL",
        message: result.exitCode === 0 ? null : redactSecrets(result.stderr || result.stdout).slice(-4000) || "exit code " + String(result.exitCode)
      });
      if (result.exitCode !== 0 || result.timedOut) break;
    }
    const failed = assertions.some((assertion) => assertion.status === "FAIL");
    const ref = addEvidence(context, evidenceRefs, logPath, suite.title + ".log");
    results.push({
      caseId,
      testId: "command|" + suite.suiteId + "|" + target,
      suiteId: suite.suiteId,
      title: suite.title,
      executionState: "FINISHED",
      verdict: cancelled ? "INCONCLUSIVE" : assertions.length === 0 ? "NOT_TESTED" : failed ? "FAIL" : "PASS",
      exitCode,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      assertions,
      skippedReasons: cancelled ? ["CANCELLED_BEFORE_RESULT"] : [],
      failureClass: cancelled ? "INTERRUPTION" : failed ? "ASSERTION" : null,
      requiredEvidenceComplete: Boolean(ref) || desktopEvidence.length > 0,
      correlations: [],
      rawReportRefs: [...(ref ? [ref] : []), ...desktopEvidence],
      evidenceRefs: [...(ref ? [ref] : []), ...desktopEvidence],
      summary: suite.purpose
    });
  }
  return { results, evidenceRefs, warnings };
}

export async function runSemanticAdapter(context: AdapterContext): Promise<AdapterResult> {
  const results: CaseResult[] = [];
  const evidenceRefs: string[] = [];
  const warnings: string[] = [];
  const suite = context.suites.find((item) => item.runner === "SEMANTIC");
  if (!suite) return { results, evidenceRefs, warnings: ["NO_SEMANTIC_SUITE"] };
  const dataset = resolveDataset(context);
  if (!dataset) {
    return { results: [errorForSuite(context, suite, "DATASET_MISSING", "PRECONDITION")], evidenceRefs, warnings: ["DATASET_MISSING"] };
  }
  if (!context.dataDir) {
    return { results: [errorForSuite(context, suite, "CONFIG_DATA_DIR_REQUIRED", "PRECONDITION")], evidenceRefs, warnings: ["CONFIG_DATA_DIR_REQUIRED"] };
  }
  const output = resolve(context.hooks.logDir, "semantic");
  ensureDir(output);
  const logPath = resolve(context.hooks.logDir, "semantic.log");
  const maxCases = Math.max(1, context.plan.budget.maxCases);
  const maxCalls = Math.max(1, context.plan.budget.maxCalls);
  const args = [
    "scripts/evaluate-semantic-quality.mjs",
    "--mode", "model",
    "--dataset", dataset,
    "--output", output,
    "--config-data-dir", context.dataDir,
    "--max-cases", String(maxCases),
    "--max-model-calls", String(maxCalls),
    ...(context.plan.selection.modelProfileId ? ["--model-profile", context.plan.selection.modelProfileId] : []),
    ...(context.plan.selection.timeoutMs ? ["--timeout-ms", String(context.plan.selection.timeoutMs)] : [])
  ];
  context.hooks.emit("STAGE_STARTED", commandSummary(process.execPath, args), { runnerId: "semantic", maxCases, maxCalls });
  const processResult = await executeCommand({
    context,
    executable: process.execPath,
    args,
    cwd: context.config.repoRoot,
    logPath,
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  context.hooks.emit("STAGE_FINISHED", "Semantic evaluation exited with code " + String(processResult.exitCode), { runnerId: "semantic", exitCode: processResult.exitCode });
  addEvidence(context, evidenceRefs, logPath, "semantic.log");
  const semantic = readSemanticDirectory(output);
  if (!semantic) {
    results.push(errorForSuite(context, suite, "SEMANTIC_OUTPUT_MISSING", "ENVIRONMENT"));
    return { results, evidenceRefs, warnings: ["SEMANTIC_OUTPUT_MISSING"] };
  }
  addEvidence(context, evidenceRefs, semantic.metricsPath, "metrics.json");
  for (const casePath of semantic.casePaths) {
    const data = readJsonFile<SemanticCaseData>(casePath);
    const ref = addEvidence(context, evidenceRefs, casePath, casePath.split(/[\\/]/).pop() ?? "case.json");
    const built = semanticCaseResult({
      data,
      casePath,
      runId: context.run.runId,
      suiteId: suite.suiteId,
      testId: "semantic|" + suite.suiteId + "|" + (data.caseId ?? casePath),
      evidenceRefs: ref ? [ref] : []
    });
    results.push(built.result);
    context.store.saveCaseDetail(context.run.runId, built.result.caseId, {
      ...built.detail,
      sourceExtraction: {
        mode: "MODEL",
        goldArtifactId: null,
        candidateArtifactId: ref ?? null,
        metrics: (built.detail.metrics as Record<string, number | null> | undefined) ?? {},
        notes: [
          "Request/response is a provider call record, not a complete Pi transcript.",
          "No predeclared threshold: quality verdict is INCONCLUSIVE, not PASS."
        ]
      }
    });
  }
  if (processResult.timedOut) warnings.push("MODEL_EVALUATION_TIMEOUT");
  if (processResult.exitCode !== 0) warnings.push("SEMANTIC_EXIT_CODE_" + String(processResult.exitCode));
  return { results, evidenceRefs, warnings };
}

export async function runReplayAdapter(context: AdapterContext): Promise<AdapterResult> {
  const results: CaseResult[] = [];
  const evidenceRefs: string[] = [];
  const warnings: string[] = [];
  const suite = context.suites.find((item) => item.runner === "REPLAY");
  if (!suite) return { results, evidenceRefs, warnings: ["NO_REPLAY_SUITE"] };
  const dataset = resolveDataset(context);
  if (!dataset) return { results: [errorForSuite(context, suite, "DATASET_MISSING", "PRECONDITION")], evidenceRefs, warnings: ["DATASET_MISSING"] };
  const target = String(suite.adapterOptions.replayTarget ?? "continuity");
  const output = resolve(context.hooks.logDir, target === "cold-reader" ? "cold-reader.json" : "continuity.json");
  const logPath = resolve(context.hooks.logDir, target + ".log");
  const args = target === "cold-reader"
    ? ["scripts/probe-knowledge-cold-reader.mjs", dataset, output]
    : ["scripts/probe-knowledge-continuity.mjs", dataset, output];
  context.hooks.emit("STAGE_STARTED", commandSummary(process.execPath, args), { runnerId: "replay", target });
  const processResult = await executeCommand({
    context,
    executable: process.execPath,
    args,
    cwd: context.config.repoRoot,
    logPath,
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  context.hooks.emit("STAGE_FINISHED", "Replay exited with code " + String(processResult.exitCode), { runnerId: "replay", exitCode: processResult.exitCode });
  addEvidence(context, evidenceRefs, logPath, target + ".log");
  if (!existsSync(output)) {
    results.push(errorForSuite(context, suite, "REPLAY_OUTPUT_MISSING", "ENVIRONMENT"));
    return { results, evidenceRefs, warnings: ["REPLAY_OUTPUT_MISSING"] };
  }
  const reportRef = addEvidence(context, evidenceRefs, output, target + ".json");
  try {
    const report = readContinuityReport(output);
    const cases = continuityCaseResults({
      report,
      reportPath: output,
      runId: context.run.runId,
      suiteId: suite.suiteId,
      evidenceRefs: reportRef ? [reportRef] : []
    });
    results.push(...cases);
    for (const result of cases) {
      context.store.saveCaseDetail(context.run.runId, result.caseId, {
        mode: report.mode ?? target,
        simulatedAuthor: report.simulatedAuthor ?? null,
        scope: report.scope ?? null,
        note: report.note ?? null,
        rebuildEqual: report.rebuildEqual ?? null,
        coldRestartEqual: report.coldRestartEqual ?? null,
        independentProcessRestartEqual: report.independentProcessRestartEqual ?? null
      });
    }
    if (continuityVerdict(report) !== "PASS") warnings.push("CONTINUITY_NOT_PASS");
  } catch (error) {
    results.push(errorForSuite(context, suite, "REPLAY_PARSE_FAILED:" + (error instanceof Error ? error.message : String(error)), "PARSER"));
  }
  return { results, evidenceRefs, warnings };
}

export function manualResults(context: AdapterContext): AdapterResult {
  return {
    results: context.suites.map((suite) => ({
      caseId: syntheticCaseId(suite),
      testId: "manual|" + suite.suiteId,
      suiteId: suite.suiteId,
      title: suite.title,
      executionState: "FINISHED",
      verdict: "NOT_TESTED",
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      assertions: [],
      skippedReasons: ["REQUIRES_INTERACTIVE_WORKSPACE"],
      failureClass: null,
      requiredEvidenceComplete: false,
      correlations: [],
      rawReportRefs: [],
      evidenceRefs: [],
      summary: "Manual step must be completed in an isolated interactive workspace."
    })),
    evidenceRefs: [],
    warnings: ["MANUAL_STEP_NOT_EXECUTED"]
  };
}

export function syntheticCaseId(suite: TestDefinition): string {
  return "case-file-" + suite.suiteId.replace(/[^a-zA-Z0-9_-]/g, "-");
}

export function syntheticCase(suite: TestDefinition): DiscoveredCase {
  const file = suite.selectors.find((selector) => selector.kind === "FILE")?.value ?? "";
  return {
    testId: "file|" + suite.suiteId,
    caseId: syntheticCaseId(suite),
    suiteId: suite.suiteId,
    runnerId: suite.runnerId,
    project: suite.runnerId,
    file,
    name: suite.title
  };
}

export function caseFromObservation(options: {
  context: AdapterContext;
  item: DiscoveredCase;
  verdict: CaseResult["verdict"];
  exitCode: number | null;
  durationMs: number | null;
  assertions: CaseResult["assertions"];
  failureClass: CaseResult["failureClass"];
  evidenceRefs: readonly string[];
  summary: string | null;
  requiredEvidenceComplete: boolean;
}): CaseResult {
  return {
    caseId: options.item.caseId,
    testId: options.item.testId,
    suiteId: options.item.suiteId ?? "suite.unregistered",
    title: options.item.name,
    executionState: "FINISHED",
    verdict: options.verdict,
    exitCode: options.exitCode,
    startedAt: null,
    finishedAt: nowIso(),
    durationMs: options.durationMs,
    assertions: options.assertions,
    skippedReasons: options.verdict === "NOT_TESTED" ? ["RUNNER_SKIPPED"] : [],
    failureClass: options.failureClass,
    requiredEvidenceComplete: options.requiredEvidenceComplete,
    correlations: [],
    rawReportRefs: options.evidenceRefs,
    evidenceRefs: options.evidenceRefs,
    summary: options.summary
  };
}

function notRunCase(context: AdapterContext, item: DiscoveredCase, reason: string): CaseResult {
  return {
    caseId: item.caseId,
    testId: item.testId,
    suiteId: item.suiteId ?? "suite.unregistered",
    title: item.name,
    executionState: "FINISHED",
    verdict: "NOT_TESTED",
    exitCode: null,
    startedAt: null,
    finishedAt: nowIso(),
    durationMs: null,
    assertions: [],
    skippedReasons: [reason],
    failureClass: null,
    requiredEvidenceComplete: false,
    correlations: [],
    rawReportRefs: [],
    evidenceRefs: [],
    summary: "The runner did not report this case."
  };
}

function errorCase(context: AdapterContext, item: DiscoveredCase, assertionId: string, message: string, failureClass: CaseResult["failureClass"]): CaseResult {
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
    assertions: [{ assertionId, title: message, status: "FAIL", message }],
    skippedReasons: [],
    failureClass,
    requiredEvidenceComplete: false,
    correlations: [],
    rawReportRefs: [],
    evidenceRefs: [],
    summary: message
  };
}

function errorForSuite(context: AdapterContext, suite: TestDefinition, message: string, failureClass: CaseResult["failureClass"]): CaseResult {
  return errorCase(context, syntheticCase(suite), "precondition", message, failureClass);
}

export function addEvidence(context: AdapterContext, refs: string[], path: string, label: string): string | null {
  if (!existsSync(path)) return null;
  const ref = context.artifacts.refForEvidence(path, label);
  if (!ref) return null;
  if (!refs.includes(ref.artifactId)) refs.push(ref.artifactId);
  return ref.artifactId;
}

export function groupBy<T, K extends string>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const group = map.get(key(item)) ?? [];
    group.push(item);
    map.set(key(item), group);
  }
  return map;
}

export function resolveDataset(context: AdapterContext): string | null {
  const datasetId = context.plan.selection.datasetId;
  if (!datasetId) return null;
  const candidates = [
    resolve(context.config.repoRoot, datasetId),
    resolve(datasetId)
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

function readPlaywrightReport(path: string, stdout: string): PlaywrightReport | null {
  try { if (existsSync(path)) return readJsonFile<PlaywrightReport>(path); }
  catch { /* fall through to stdout */ }
  try {
    const start = stdout.indexOf("{");
    const end = stdout.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(stdout.slice(start, end + 1)) as PlaywrightReport;
  } catch { /* ignore */ }
  return null;
}

function fixedBookEnvironment(context: AdapterContext): NodeJS.ProcessEnv {
  if (!context.dataDir) return {};
  const source = context.run.environmentRefs[0]?.sourceDataDir;
  if (!source) return {};
  const manifestPath = [
    resolve(source, "..", "..", "test-book.json"),
    resolve(source, "test-book.json")
  ].find((candidate) => existsSync(candidate));
  if (!manifestPath) return {};
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { projectId?: string; bibleAttachmentId?: string; fixedDataDir?: string };
    if (manifest.projectId !== "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306" || !manifest.bibleAttachmentId) return {};
    const biblePath = resolve(context.dataDir, "bible.md");
    const db = new DatabaseSync(resolve(context.dataDir, "narrative.db"), { readOnly: true });
    try {
      const row = db.prepare("SELECT normalized_content FROM pi_attachments WHERE attachment_id = ?").get(manifest.bibleAttachmentId) as { normalized_content?: string } | undefined;
      if (row?.normalized_content) writeFileSync(biblePath, row.normalized_content, "utf8");
    } finally { db.close(); }
    if (!existsSync(biblePath)) return {};
    return {
      NARRATIVE_ACCEPTANCE_BOOK_MANIFEST: manifestPath,
      NARRATIVE_ACCEPTANCE_CLONE_OF: source,
      NARRATIVE_ACCEPTANCE_BIBLE_MD: biblePath
    };
  } catch {
    return {};
  }
}

function pickPlaywrightConfig(files: readonly string[]): string {
  if (files.some((file) => file.includes("knowledge-author-decisions"))) return "playwright.knowledge.config.ts";
  if (files.some((file) => file.includes("optimization-audit"))) return "playwright.optimization.config.ts";
  return "playwright.config.ts";
}

interface StaticCommand {
  readonly stepId: string;
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
}

function commandsForTarget(repoRoot: string, runner: string, target: string, dataDir: string | null): StaticCommand[] {
  const node = process.execPath;
  if (runner === "DESKTOP" || target === "dev" || target === "acceptance") {
    if (!dataDir) {
      return [{ stepId: "desktop-precondition", executable: node, args: ["-e", "console.error('DESKTOP_REQUIRES_DATA_DIR');process.exit(2)"], cwd: repoRoot }];
    }
    const childScript = target === "acceptance" ? "scripts/test-desktop-acceptance.mjs" : "scripts/test-desktop-dev.mjs";
    return [{
      stepId: target === "acceptance" ? "desktop-acceptance" : "desktop-dev",
      executable: node,
      args: [
        "scripts/record-acceptance-run.mjs",
        "--case", "desktop_dev_fixed_book",
        "--expected", "Desktop dev opens and reloads the fixed acceptance book without creating a new project",
        "--", node, childScript
      ],
      cwd: repoRoot,
      env: { ...process.env, NARRATIVE_ACCEPTANCE_DATA_DIR: dataDir, NARRATIVE_DATA_DIR: dataDir }
    }];
  }
  if (target === "typecheck") {
    return ["packages/contracts", "packages/storage-sqlite", "packages/kernel", "packages/agent-adapter", "packages/studio", "apps/runtime"].map((packagePath) => ({
      stepId: "typecheck-" + packagePath.split("/").pop(),
      executable: node,
      args: ["node_modules/typescript/bin/tsc", "-p", packagePath + "/tsconfig.json", "--noEmit"],
      cwd: repoRoot
    })).concat([{
      stepId: "typecheck-studio-app",
      executable: node,
      args: ["node_modules/vue-tsc/bin/vue-tsc.js", "--noEmit"],
      cwd: resolve(repoRoot, "apps/studio")
    }]);
  }
  if (target === "build") {
    return [
      {
        stepId: "build-typescript",
        executable: node,
        args: ["node_modules/typescript/bin/tsc", "-b", "packages/contracts/tsconfig.json", "packages/storage-sqlite/tsconfig.json", "packages/kernel/tsconfig.json", "packages/agent-adapter/tsconfig.json", "packages/studio/tsconfig.json", "apps/runtime/tsconfig.json"],
        cwd: repoRoot
      },
      {
        stepId: "build-studio",
        executable: node,
        args: ["node_modules/vite/bin/vite.js", "build"],
        cwd: resolve(repoRoot, "apps/studio")
      }
    ];
  }
  const scripts: Record<string, string[]> = {
    "pi-compatibility": ["scripts/verify-pi-compatibility.mjs", "--check-only"],
    "wave04-specs": ["scripts/verify-wave04-spec-sync.mjs"],
    "wave05-manifest": ["scripts/verify-wave05-frozen-manifest.mjs"],
    cleanliness: ["scripts/verify-product-cleanliness.mjs"]
  };
  const args = scripts[target];
  if (!args) return [{ stepId: "unsupported-" + target, executable: node, args: ["-e", "process.exit(2)"], cwd: repoRoot }];
  return [{ stepId: target, executable: node, args, cwd: repoRoot }];
}

async function executeCommand(options: {
  context: AdapterContext;
  executable: string;
  args: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  logPath: string;
  append?: boolean;
  timeoutMs: number;
}): Promise<CommandResult> {
  ensureDir(resolve(options.logPath, ".."));
  if (!options.append) writeFileSync(options.logPath, "");
  let buffer = "";
  let lastEmit = 0;
  const flush = (): void => {
    if (!buffer) return;
    appendFileSync(options.logPath, buffer);
    options.context.hooks.emit("OUTPUT", redactSecrets(buffer).slice(-4000), { log: options.logPath });
    buffer = "";
    lastEmit = Date.now();
  };
  const onChunk = (chunk: string): void => {
    buffer += chunk;
    if (buffer.length > 16_000 || Date.now() - lastEmit > 500) flush();
    if (buffer.length > 64_000) buffer = buffer.slice(-16_000);
  };
  const supervised = spawnCommand({
    executable: options.executable,
    args: options.args,
    cwd: options.cwd,
    env: {
      ...process.env,
      ...(options.env ?? {}),
      DEV_TESTING_RUN_DIR: options.context.store.runDir(options.context.run.runId),
      DEV_TESTING_RUN_ID: options.context.run.runId
    },
    timeoutMs: options.timeoutMs,
    onStdout: onChunk,
    onStderr: onChunk
  });
  options.context.hooks.registerCancel(() => supervised.cancel());
  const result = await supervised.result;
  flush();
  return result;
}
