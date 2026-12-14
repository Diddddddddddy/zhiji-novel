import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { toPosix } from "../util.js";

export interface VitestAssertionResult {
  readonly ancestorTitles?: readonly string[];
  readonly fullName?: string;
  readonly title?: string;
  readonly status?: string;
  readonly duration?: number;
  readonly failureMessages?: readonly string[];
  readonly meta?: unknown;
}

export interface VitestFileResult {
  readonly name?: string;
  readonly status?: string;
  readonly startTime?: number;
  readonly endTime?: number;
  readonly message?: string;
  readonly assertionResults?: readonly VitestAssertionResult[];
}

export interface VitestReport {
  readonly numTotalTests?: number;
  readonly numPassedTests?: number;
  readonly numFailedTests?: number;
  readonly numPendingTests?: number;
  readonly numTodoTests?: number;
  readonly numTotalTestSuites?: number;
  readonly success?: boolean;
  readonly startTime?: number;
  readonly testResults?: readonly VitestFileResult[];
}

export interface VitestObservation {
  readonly file: string;
  readonly name: string;
  readonly status: string;
  readonly durationMs: number | null;
  readonly failureMessages: readonly string[];
}

export function parseVitestReportFile(path: string): VitestReport {
  return JSON.parse(readFileSync(path, "utf8")) as VitestReport;
}

export function readVitestObservations(report: VitestReport, repoRoot: string): VitestObservation[] {
  const observations: VitestObservation[] = [];
  for (const fileResult of report.testResults ?? []) {
    const file = normalizeFile(repoRoot, fileResult.name ?? "");
    for (const assertion of fileResult.assertionResults ?? []) {
      const structuralName = [...(assertion.ancestorTitles ?? []), assertion.title ?? ""].filter(Boolean).join(" > ");
      const name = structuralName || assertion.fullName?.trim() || "";
      if (!name) continue;
      observations.push({
        file,
        name,
        status: assertion.status ?? "unknown",
        durationMs: typeof assertion.duration === "number" ? assertion.duration : null,
        failureMessages: assertion.failureMessages ?? []
      });
    }
  }
  return observations;
}

function normalizeFile(repoRoot: string, file: string): string {
  if (!file) return "";
  const normalizedRoot = toPosix(repoRoot);
  const normalizedFile = toPosix(file);
  if (normalizedFile.startsWith(normalizedRoot + "/")) return normalizedFile.slice(normalizedRoot.length + 1);
  return normalizedFile;
}

export function vitestVerdict(status: string): "PASS" | "FAIL" | "NOT_TESTED" | "INCONCLUSIVE" {
  if (status === "passed") return "PASS";
  if (status === "failed") return "FAIL";
  if (status === "pending" || status === "skipped" || status === "todo" || status === "disabled") return "NOT_TESTED";
  return "INCONCLUSIVE";
}
