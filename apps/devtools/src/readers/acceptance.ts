import { existsSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { CaseResult, TestRun } from "@narrative-os/contracts/dev-testing";
import { historicalSourceIdentity } from "../identity.js";
import type { RegistryFile } from "../discovery.js";
import { readJsonFile, sha256, toPosix } from "../util.js";

export interface AcceptanceManifest {
  readonly runId?: string;
  readonly caseId?: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly status?: string;
  readonly result?: string;
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly durationMs?: number;
  readonly expected?: string | null;
  readonly reproductionSteps?: string | null;
  readonly gitHead?: string;
  readonly sourceFingerprint?: string;
  readonly stdoutFile?: string;
  readonly stderrFile?: string;
  readonly command?: readonly string[];
}

export interface AcceptanceRunEvidence {
  readonly directory: string;
  readonly relativeDirectory: string;
  readonly manifest: AcceptanceManifest | null;
  readonly lastRunStatus: string | null;
  readonly traceFiles: readonly string[];
  readonly startupLogs: readonly string[];
  readonly isolationFiles: readonly string[];
  readonly stdoutFiles: readonly string[];
  readonly stderrFiles: readonly string[];
}

export function scanAcceptanceEvidence(root: string): AcceptanceRunEvidence[] {
  const runs: AcceptanceRunEvidence[] = [];
  const visit = (directory: string, depth: number): void => {
    if (depth > 4) return;
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(directory, { withFileTypes: true }); }
    catch { return; }
    const names = new Set(entries.map((entry) => entry.name));
    const hasSignal = names.has("manifest.json") || names.has(".last-run.json") ||
      names.has("startup-log.jsonl") || names.has("isolation-before.json");
    if (hasSignal) {
      const manifest = names.has("manifest.json") ? readJsonFile<AcceptanceManifest>(resolve(directory, "manifest.json")) : null;
      const traceFiles = collectByExtension(directory, ".zip", 2);
      const nestedLastRun = resolve(directory, "playwright", ".last-run.json");
      const lastRun = names.has(".last-run.json")
        ? readJsonFile<{ status?: string }>(resolve(directory, ".last-run.json")).status ?? null
        : existsSync(nestedLastRun)
          ? readJsonFile<{ status?: string }>(nestedLastRun).status ?? null
          : null;
      runs.push({
        directory,
        relativeDirectory: toPosix(directory.slice(root.length).replace(/^[\\/]/, "")),
        manifest,
        lastRunStatus: lastRun,
        traceFiles,
        startupLogs: names.has("startup-log.jsonl") ? [resolve(directory, "startup-log.jsonl")] : [],
        isolationFiles: entries.filter((entry) => entry.name.startsWith("isolation-") && entry.name.endsWith(".json")).map((entry) => resolve(directory, entry.name)),
        stdoutFiles: names.has("stdout.log") ? [resolve(directory, "stdout.log")] : [],
        stderrFiles: names.has("stderr.log") ? [resolve(directory, "stderr.log")] : []
      });
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "resources" || entry.name === "screencast" || entry.name === "network") continue;
      visit(resolve(directory, entry.name), depth + 1);
    }
  };
  if (existsSync(root)) visit(root, 0);
  return runs;
}

function collectByExtension(directory: string, extension: string, depth: number): string[] {
  if (depth < 0) return [];
  const results: string[] = [];
  let entries: import("node:fs").Dirent[];
  try { entries = readdirSync(directory, { withFileTypes: true }); }
  catch { return results; }
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) results.push(...collectByExtension(path, extension, depth - 1));
    else if (entry.name.endsWith(extension)) results.push(path);
  }
  return results;
}

export function acceptanceRunFromEvidence(options: {
  readonly evidence: AcceptanceRunEvidence;
  readonly sourceId: string;
  readonly registry: RegistryFile;
  readonly artifactRef: (path: string, label?: string) => string | null;
}): { run: TestRun; result: CaseResult; evidenceRefs: string[] } | null {
  const { evidence, sourceId, registry } = options;
  const manifest = evidence.manifest;
  const status = manifest?.result ?? (evidence.lastRunStatus === "passed" ? "PASS" : evidence.lastRunStatus === "failed" ? "FAIL" : null);
  if (!status && evidence.startupLogs.length === 0 && evidence.traceFiles.length === 0) return null;
  const runId = `import-${sha256(`${sourceId}|${evidence.relativeDirectory}`).slice(0, 16)}`;
  const caseId = `case-${sha256(`${runId}|browser`).slice(0, 16)}`;
  const verdict = status === "PASS" ? "PASS" : status === "FAIL" ? "FAIL" : "INCONCLUSIVE";
  const evidencePaths = [
    ...(manifest ? [resolve(evidence.directory, "manifest.json")] : []),
    ...evidence.lastRunStatus ? [resolve(evidence.directory, "playwright", ".last-run.json")] : [],
    ...evidence.traceFiles,
    ...evidence.startupLogs,
    ...evidence.isolationFiles,
    ...evidence.stdoutFiles,
    ...evidence.stderrFiles
  ].filter((path) => existsSync(path));
  const evidenceRefs = evidencePaths
    .map((path) => options.artifactRef(path, basename(path)))
    .filter((value): value is string => Boolean(value));
  const title = evidence.relativeDirectory || basename(evidence.directory);
  const startedAt = manifest?.startedAt ?? null;
  const finishedAt = manifest?.finishedAt ?? null;
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId,
    title: `Browser acceptance · ${title}`,
    parentRunId: null,
    sourceRunId: manifest?.runId ?? null,
    planId: "imported",
    origin: "IMPORTED",
    mode: "BROWSER_FIXTURE",
    executionState: "FINISHED",
    verdict,
    failureClass: verdict === "FAIL" ? "ASSERTION" : null,
    startedAt,
    finishedAt,
    sourceIdentity: {
      ...historicalSourceIdentity(registry.registryVersion, Object.fromEntries(registry.runners.map((runner) => [runner.runnerId, runner.version]))),
      gitHead: manifest?.gitHead ?? null,
      sourceFingerprint: manifest?.sourceFingerprint ?? null,
      unknown: manifest?.gitHead ? ["piVersion", "recipeVersion", "scorerVersion", "datasetIdentity"] : ["gitHead", "dirty", "sourceFingerprint", "piVersion", "recipeVersion", "scorerVersion", "datasetIdentity"]
    },
    environmentRefs: [],
    provenance: {
      hostId: "import",
      requestId: null,
      origin: "IMPORTED",
      importedFrom: evidence.directory,
      parserVersion: "acceptance-evidence-v1"
    },
    counts: { total: 1, passed: verdict === "PASS" ? 1 : 0, failed: verdict === "FAIL" ? 1 : 0, skipped: 0, notRun: 0, inconclusive: verdict === "INCONCLUSIVE" ? 1 : 0, environmentErrors: 0, denominator: 1 },
    evidenceRefs,
    caseIds: [caseId],
    warnings: [
      ...(manifest?.result ? [] : ["NO_TERMINAL_MANIFEST_RESULT"]),
      ...(evidence.lastRunStatus === "passed" && !manifest ? ["RESULT_DERIVED_FROM_PLAYWRIGHT_LAST_RUN"] : [])
    ]
  };
  const result: CaseResult = {
    caseId,
    testId: `browser-acceptance|${evidence.relativeDirectory}`,
    suiteId: "suite.full-flow.tests-browser-knowledge-author-decisions-spec",
    title,
    executionState: "FINISHED",
    verdict,
    exitCode: manifest?.exitCode ?? null,
    startedAt,
    finishedAt,
    durationMs: manifest?.durationMs ?? null,
    assertions: [
      { assertionId: "terminal", title: "Recorded acceptance result", status: verdict === "PASS" ? "PASS" : verdict === "FAIL" ? "FAIL" : "NOT_RUN", message: manifest?.expected ?? null },
      { assertionId: "trace", title: "Playwright trace captured", status: evidence.traceFiles.length > 0 ? "PASS" : "NOT_RUN", message: `${evidence.traceFiles.length} trace file(s)` }
    ],
    skippedReasons: [],
    failureClass: verdict === "FAIL" ? "ASSERTION" : null,
    requiredEvidenceComplete: evidence.traceFiles.length > 0 || Boolean(manifest),
    correlations: [],
    rawReportRefs: evidenceRefs,
    evidenceRefs,
    summary: manifest?.expected ?? "Imported browser acceptance evidence"
  };
  return { run, result, evidenceRefs };
}
