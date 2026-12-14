import type { CaseResult } from "@narrative-os/contracts/dev-testing";
import { readJsonFile, sha256 } from "../util.js";

export interface ContinuityChapter {
  readonly caseId?: string;
  readonly status?: string;
  readonly revisionId?: string;
  readonly knowledgeEvents?: number;
  readonly events?: unknown;
}

export interface ContinuityReport {
  readonly mode?: string;
  readonly dataset?: string;
  readonly scope?: { readonly projectId?: string; readonly branchId?: string };
  readonly simulatedAuthor?: boolean;
  readonly modelResponses?: unknown;
  readonly chapters?: readonly ContinuityChapter[];
  readonly confirmed?: number;
  readonly rejected?: number;
  readonly activated?: number;
  readonly activationCompleteness?: number;
  readonly goldTransitions?: number;
  readonly projectionRecords?: number;
  readonly rebuildEqual?: boolean;
  readonly coldRestartEqual?: boolean;
  readonly independentProcessRestartEqual?: boolean;
  readonly historyFailures?: readonly unknown[];
  readonly leaks?: number;
  readonly labelFailures?: number;
  readonly readerRecords?: number;
  readonly note?: string;
}

export function readContinuityReport(path: string): ContinuityReport {
  return readJsonFile<ContinuityReport>(path);
}

export function continuityCaseResults(options: {
  readonly report: ContinuityReport;
  readonly reportPath: string;
  readonly runId: string;
  readonly suiteId: string;
  readonly evidenceRefs: readonly string[];
}): CaseResult[] {
  const { report, reportPath, suiteId, evidenceRefs } = options;
  const overallVerdict = continuityVerdict(report);
  const chapters = report.chapters ?? [];
  if (chapters.length === 0) {
    return [{
      caseId: `case-${sha256(`${options.runId}|${reportPath}|overall`).slice(0, 16)}`,
      testId: "continuity|overall",
      suiteId,
      title: "Knowledge continuity summary",
      executionState: "FINISHED",
      verdict: overallVerdict,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      assertions: continuityAssertions(report),
      skippedReasons: [],
      failureClass: overallVerdict === "FAIL" ? "ASSERTION" : null,
      requiredEvidenceComplete: true,
      correlations: [],
      rawReportRefs: evidenceRefs,
      evidenceRefs,
      summary: report.note ?? "Continuity replay summary"
    }];
  }
  return chapters.map((chapter, index) => {
    const completed = chapter.status === "COMPLETED" || chapter.status === "ACTIVATED";
    const verdict = completed ? overallVerdict : "FAIL";
    return {
      caseId: `case-${sha256(`${options.runId}|${reportPath}|${index}|${chapter.caseId ?? ""}`).slice(0, 16)}`,
      testId: `continuity|${chapter.caseId ?? index}`,
      suiteId,
      title: chapter.caseId ?? `chapter-${index + 1}`,
      executionState: "FINISHED" as const,
      verdict,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      assertions: continuityAssertions(report),
      skippedReasons: [],
      failureClass: verdict === "FAIL" ? "ASSERTION" as const : null,
      requiredEvidenceComplete: true,
      correlations: [],
      rawReportRefs: evidenceRefs,
      evidenceRefs,
      summary: report.simulatedAuthor
        ? "Gold-simulated author decisions; not evidence of real author review cost."
        : "Continuity replay"
    };
  });
}

export function continuityVerdict(report: ContinuityReport): CaseResult["verdict"] {
  if ((report.leaks ?? 0) > 0 || (report.labelFailures ?? 0) > 0) return "FAIL";
  const complete = report.activationCompleteness === 1 &&
    report.rebuildEqual !== false &&
    report.coldRestartEqual !== false &&
    (report.independentProcessRestartEqual ?? true) !== false &&
    (report.historyFailures?.length ?? 0) === 0;
  if (complete) return "PASS";
  return "PARTIAL";
}

function continuityAssertions(report: ContinuityReport): CaseResult["assertions"] {
  return [
    { assertionId: "activation", title: "Activation completeness", status: report.activationCompleteness === 1 ? "PASS" : "FAIL", message: `${String(report.activated ?? 0)}/${String(report.goldTransitions ?? 0)}` },
    { assertionId: "rebuild", title: "Projection rebuild equality", status: report.rebuildEqual === false ? "FAIL" : "PASS", message: null },
    { assertionId: "cold", title: "Cold restart equality", status: report.coldRestartEqual === false ? "FAIL" : "PASS", message: null },
    { assertionId: "leaks", title: "Reader/character leak check", status: (report.leaks ?? 0) > 0 ? "FAIL" : "PASS", message: `leaks=${String(report.leaks ?? 0)}` }
  ];
}
