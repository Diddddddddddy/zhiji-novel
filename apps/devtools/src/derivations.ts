import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { CaseResult, TestPlan, TestRun } from "@narrative-os/contracts/dev-testing";
import type { HostConfig } from "./config.js";
import type { ArtifactRegistry } from "./artifacts.js";
import type { RegistryFile } from "./discovery.js";
import type { RunStore } from "./store.js";
import { runCommand } from "./process.js";
import { readSemanticDirectory, semanticCaseResult, type SemanticCaseData } from "./readers/semantic.js";
import { nowIso, randomId, readJsonFile } from "./util.js";

export class DerivationError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function createRescoreDerivation(
  store: RunStore,
  config: HostConfig,
  artifacts: ArtifactRegistry,
  registry: RegistryFile,
  sourceRun: TestRun,
  body: Record<string, unknown>
): Promise<{ runId: string; idempotent: boolean }> {
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  if (!/^[a-zA-Z0-9:_-]{8,128}$/.test(requestId)) throw new DerivationError(400, "REQUEST_ID_REQUIRED", "A stable requestId is required");
  const existing = store.getRunIdForRequest(requestId);
  if (existing) return { runId: existing, idempotent: true };
  if (sourceRun.mode !== "MODEL_EVALUATION") {
    throw new DerivationError(409, "NOT_A_MODEL_RUN", "Only MODEL_EVALUATION runs can be re-scored from persisted responses");
  }
  const sourcePlan = store.getPlan(sourceRun.planId);
  const datasetId = typeof body.datasetId === "string" ? body.datasetId : sourcePlan?.selection.datasetId ?? "";
  const dataset = resolveDataset(config, datasetId);
  if (!dataset) throw new DerivationError(400, "DATASET_REQUIRED", "A readable dataset JSONL is required for re-scoring");

  const newRunId = randomId("run");
  const runDir = store.runDir(newRunId);
  const outputDir = resolve(runDir, "reports", "semantic");
  mkdirSync(outputDir, { recursive: true });
  const evidenceRefs = new Set<string>();
  const copied = new Set<string>();
  let metricsCopied = false;

  for (const caseId of sourceRun.caseIds) {
    const result = store.getCase(sourceRun.runId, caseId);
    if (!result) continue;
    for (const artifactId of result.evidenceRefs) {
      const resolved = artifacts.resolveArtifact(artifactId);
      if (!resolved || !resolved.absolutePath.endsWith(".json")) continue;
      const label = basename(resolved.absolutePath);
      if (label === "metrics.json") {
        copyFileSync(resolved.absolutePath, resolve(outputDir, "metrics.json"));
        metricsCopied = true;
        continue;
      }
      if (copied.has(label)) continue;
      let targetLabel = label;
      try {
        const parsed = JSON.parse(readFileSync(resolved.absolutePath, "utf8")) as { caseId?: string };
        if (typeof parsed.caseId === "string" && /^[a-zA-Z0-9_-]+$/.test(parsed.caseId)) targetLabel = parsed.caseId + ".json";
      } catch { /* preserve the original name if it is not JSON */ }
      if (copied.has(targetLabel)) continue;
      copyFileSync(resolved.absolutePath, resolve(outputDir, targetLabel));
      copied.add(targetLabel);
    }
  }
  if (!metricsCopied) throw new DerivationError(409, "METRICS_MISSING", "Source run has no persisted metrics.json evidence");
  if (copied.size === 0) throw new DerivationError(409, "CASE_RESPONSES_MISSING", "Source run has no persisted case response evidence");
  const existingSummary = sourceRun.evidenceRefs
    .map((artifactId) => artifacts.resolveArtifact(artifactId))
    .find((resolved) => resolved?.relativePath.endsWith("summary.md"));
  if (existingSummary) copyFileSync(existingSummary.absolutePath, resolve(outputDir, "summary.md"));
  else writeFileSync(resolve(outputDir, "summary.md"), "# Re-score derivation\n\n限制：\n- Derived from persisted responses; no model calls.\n");

  const scoreResult = await runCommand({
    executable: process.execPath,
    args: ["scripts/score-semantic-quality-results.mjs", dataset, outputDir],
    cwd: config.repoRoot,
    timeoutMs: 180_000,
    maxCapturedBytes: 4 * 1024 * 1024
  });
  if (scoreResult.exitCode !== 0) {
    throw new DerivationError(502, "RESCORE_FAILED", "Re-score failed: " + (scoreResult.stderr || scoreResult.stdout).slice(-2000));
  }
  const semantic = readSemanticDirectory(outputDir);
  if (!semantic) throw new DerivationError(502, "RESCORE_OUTPUT_MISSING", "Re-score produced no metrics.json");
  const metricsRef = addArtifact(artifacts, evidenceRefs, semantic.metricsPath, "metrics.json");
  const results: CaseResult[] = [];
  for (const casePath of semantic.casePaths) {
    const data = readJsonFile<SemanticCaseData>(casePath);
    const caseRef = addArtifact(artifacts, evidenceRefs, casePath, basename(casePath));
    const built = semanticCaseResult({
      data,
      casePath,
      runId: newRunId,
      suiteId: "suite.semantic.evaluate",
      testId: "semantic|rescore|" + (data.caseId ?? basename(casePath)),
      evidenceRefs: [metricsRef, caseRef].filter((value): value is string => Boolean(value))
    });
    results.push(built.result);
    store.saveCase(newRunId, built.result);
    store.saveCaseDetail(newRunId, built.result.caseId, {
      ...built.detail,
      sourceExtraction: {
        mode: "MODEL",
        goldArtifactId: null,
        candidateArtifactId: caseRef,
        metrics: (built.detail.metrics as Record<string, number | null> | undefined) ?? {},
        notes: ["Re-scored from persisted responses; no model call was made.", "Old source results were not overwritten."]
      }
    });
  }
  const failures = Array.isArray((JSON.parse(readFileSync(semantic.metricsPath, "utf8")) as { failures?: unknown[] }).failures)
    ? ((JSON.parse(readFileSync(semantic.metricsPath, "utf8")) as { failures?: unknown[] }).failures?.length ?? 0)
    : 0;
  const unsafe = (JSON.parse(readFileSync(semantic.metricsPath, "utf8")) as { unsafeCanonAcceptance?: number }).unsafeCanonAcceptance ?? 0;
  const verdict = unsafe > 0 ? "FAIL" : failures > 0 ? "PARTIAL" : "INCONCLUSIVE";
  const plan: TestPlan = {
    schemaVersion: "dev-testing-v1",
    planId: "plan-derive-" + newRunId,
    createdAt: nowIso(),
    selection: { suiteIds: ["suite.semantic.evaluate"], caseIds: results.map((item) => item.caseId), mode: "MODEL_EVALUATION", datasetId, maxCases: results.length, maxCalls: 0, retainEvidence: true },
    sourceIdentity: sourceRun.sourceIdentity,
    suiteIds: ["suite.semantic.evaluate"],
    caseIds: results.map((item) => item.caseId),
    steps: [{ stepId: "rescore", title: "Re-score persisted responses", runner: "SEMANTIC", realModel: false, expectedArtifacts: ["metrics.json"], prerequisites: [] }],
    prerequisites: [],
    budget: { maxCases: results.length, maxCalls: 0, estimatedTokens: null, estimatedCost: { status: "UNKNOWN", amount: null, currency: null } },
    expectedEvidence: ["RESULT_JSON", "REQUEST_RESPONSE"],
    warnings: ["RESCORE_DERIVATION_NO_MODEL_CALLS"],
    executable: false,
    blockedReasons: ["DERIVATION_RUN"]
  };
  const run: TestRun = {
    schemaVersion: "dev-testing-v1",
    runId: newRunId,
    title: "Re-score · " + sourceRun.title,
    parentRunId: sourceRun.runId,
    sourceRunId: sourceRun.runId,
    planId: plan.planId,
    origin: "HOST",
    mode: "MODEL_EVALUATION",
    executionState: "FINISHED",
    verdict,
    failureClass: verdict === "FAIL" ? "ASSERTION" : null,
    startedAt: nowIso(),
    finishedAt: nowIso(),
    sourceIdentity: { ...sourceRun.sourceIdentity, scorerVersion: semantic.metrics.scorerVersion ?? sourceRun.sourceIdentity.scorerVersion },
    environmentRefs: (sourceRun.environmentRefs?.[0] ? [sourceRun.environmentRefs[0]] : []),
    provenance: { hostId: config.hostId, requestId, origin: "HOST", importedFrom: null, parserVersion: "rescore-derivation-v1" },
    counts: store.countsForRun(results),
    evidenceRefs: Array.from(evidenceRefs),
    caseIds: results.map((item) => item.caseId),
    warnings: ["RESCORE_DERIVATION_NO_MODEL_CALLS", "OLD_SOURCE_RESULTS_UNCHANGED"]
  };
  store.createRun(run, plan);
  store.bindRequest(requestId, newRunId);
  void registry;
  return { runId: newRunId, idempotent: false };
}

function resolveDataset(config: HostConfig, datasetId: string): string | null {
  if (!datasetId) return null;
  const candidates = [resolve(config.repoRoot, datasetId), resolve(datasetId)];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function addArtifact(artifacts: ArtifactRegistry, refs: Set<string>, path: string, label: string): string | null {
  const ref = artifacts.refForEvidence(path, label);
  if (!ref) return null;
  refs.add(ref.artifactId);
  return ref.artifactId;
}
