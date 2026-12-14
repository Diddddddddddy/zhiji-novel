import { readFileSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { CaseResult, EvidenceRequirement } from "@narrative-os/contracts/dev-testing";
import { readJsonFile, sha256 } from "../util.js";

export interface SemanticCaseData {
  readonly caseId?: string;
  readonly status?: string;
  readonly durationMs?: number;
  readonly calls?: readonly SemanticCall[];
  readonly repairAttempts?: number;
  readonly report?: Record<string, unknown>;
  readonly scored?: Record<string, unknown>;
  readonly canonRevisions?: number;
  readonly entityBindings?: Record<string, string>;
}

export interface SemanticCall {
  readonly systemPrompt?: string;
  readonly messages?: unknown;
  readonly responseFormat?: unknown;
  readonly startedAt?: string;
  readonly response?: unknown;
  readonly durationMs?: number;
}

export interface SemanticMetrics {
  readonly mode?: string;
  readonly identity?: Record<string, unknown>;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly scorerVersion?: string;
  readonly datasetHash?: string;
  readonly recipe?: string;
  readonly predicateRegistry?: string;
  readonly skillHash?: string;
  readonly budget?: { readonly maxCases?: number; readonly maxCalls?: number };
  readonly modelCalls?: number;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number; readonly missingUsageCalls?: number };
  readonly failures?: readonly unknown[];
  readonly repairs?: number;
  readonly unsafeCanonAcceptance?: number;
  readonly totalDurationMs?: number;
  readonly overall?: Record<string, unknown>;
  readonly byTag?: Record<string, unknown>;
  readonly bySplit?: Record<string, unknown>;
}

export interface SemanticDirectory {
  readonly metricsPath: string;
  readonly metrics: SemanticMetrics;
  readonly casePaths: readonly string[];
}

export function readSemanticDirectory(directory: string): SemanticDirectory | null {
  const metricsPath = resolve(directory, "metrics.json");
  let metrics: SemanticMetrics;
  try { metrics = readJsonFile<SemanticMetrics>(metricsPath); }
  catch { return null; }
  const casePaths = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json") && entry.name !== "metrics.json")
    .map((entry) => resolve(directory, entry.name))
    .filter((path) => isSemanticCaseFile(path))
    .sort();
  return { metricsPath, metrics, casePaths };
}

function isSemanticCaseFile(path: string): boolean {
  try {
    const value = readJsonFile<Record<string, unknown>>(path);
    return typeof value.caseId === "string" && (value.report !== undefined || value.scored !== undefined || value.calls !== undefined);
  } catch {
    return false;
  }
}

export function semanticCaseResult(options: {
  readonly data: SemanticCaseData;
  readonly casePath: string;
  readonly runId: string;
  readonly suiteId: string;
  readonly testId: string;
  readonly evidenceRefs: readonly string[];
}): { result: CaseResult; detail: Record<string, unknown> } {
  const { data, casePath, suiteId, testId, evidenceRefs } = options;
  const caseId = `case-${sha256(`semantic|${data.caseId ?? casePath}`).slice(0, 16)}`;
  const completed = data.status === "COMPLETED";
  const verdict = completed ? "INCONCLUSIVE" : "FAIL";
  const metrics = flattenNumbers(data.scored ?? {});
  return {
    result: {
      caseId,
      testId,
      suiteId,
      title: data.caseId ?? basename(casePath),
      executionState: "FINISHED",
      verdict,
      exitCode: null,
      startedAt: data.calls?.[0]?.startedAt ?? null,
      finishedAt: null,
      durationMs: typeof data.durationMs === "number" ? data.durationMs : null,
      assertions: [
        {
          assertionId: "execution",
          title: "Provider call completed",
          status: completed ? "PASS" : "FAIL",
          message: completed ? null : `case status: ${String(data.status ?? "unknown")}`
        },
        {
          assertionId: "coverage",
          title: "Extraction coverage reported",
          status: typeof data.report?.coverage === "string" ? "PASS" : "NOT_RUN",
          message: typeof data.report?.coverage === "string" ? `coverage: ${data.report.coverage}` : "No coverage field"
        }
      ],
      skippedReasons: [],
      failureClass: completed ? null : "PROTOCOL",
      requiredEvidenceComplete: (data.calls?.length ?? 0) > 0,
      correlations: [],
      rawReportRefs: evidenceRefs,
      evidenceRefs,
      summary: completed
        ? "Model output is a candidate; no predeclared quality threshold, so the quality verdict is INCONCLUSIVE."
        : "The provider call did not complete; this is a protocol/execution failure, not a quality score."
    },
    detail: {
      mode: "MODEL",
      caseId: data.caseId ?? null,
      status: data.status ?? null,
      calls: data.calls ?? [],
      repairAttempts: data.repairAttempts ?? 0,
      report: data.report ?? null,
      scored: data.scored ?? null,
      canonRevisions: data.canonRevisions ?? 0,
      entityBindings: data.entityBindings ?? {},
      metrics,
      notes: [
        "Request/response is a provider call record, not a complete Pi transcript.",
        "No predeclared threshold: quality verdict is INCONCLUSIVE, not PASS."
      ]
    }
  };
}

export function flattenNumbers(value: Record<string, unknown>, prefix = ""): Record<string, number | null> {
  const result: Record<string, number | null> = {};
  for (const [key, item] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof item === "number" && Number.isFinite(item)) result[path] = item;
    else if (item && typeof item === "object" && !Array.isArray(item)) {
      for (const [childKey, childValue] of Object.entries(flattenNumbers(item as Record<string, unknown>, path))) {
        result[childKey] = childValue;
      }
    }
  }
  return result;
}

export function expectedEvidenceForSemantic(): EvidenceRequirement[] {
  return [
    { kind: "REQUEST_RESPONSE", description: "Per-case provider request/response", required: true },
    { kind: "RESULT_JSON", description: "Metrics and scored case JSON", required: true }
  ];
}
