import type { RevisionVector } from "./runtime.js";
import type { SemanticInterpretation, SemanticSourceSpan } from "./semantic.js";

export interface ChapterAuditRequest {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly draftSnapshotId: string;
  readonly draftContentHash: string;
  /** Hash of the extracted manuscript text; draftContentHash binds the whole Working Context snapshot. */
  readonly draftTextHash?: string | undefined;
  readonly draftWorkingVersion: number;
  readonly baseRevisions: RevisionVector;
  readonly mode: "FAST" | "FULL";
  readonly includeSoftDiagnostics: boolean;
}

export type AuditDetermination = "PASSED" | "VIOLATED" | "INDETERMINATE" | "NOT_APPLICABLE";
export type AuditSeverity = "INFO" | "SOFT" | "MAJOR" | "BLOCKING";
export type PlanAlignment = "MATCHED" | "PARTIAL" | "EARLY" | "LATE" | "SKIPPED" | "DIVERGED" | "UNPLANNED";

export interface ChapterAuditFinding {
  readonly findingId: string;
  readonly category: "CANON_CONTRADICTION" | "KNOWLEDGE_LEAK" | "DEPENDENCY_VIOLATION" | "REQUIRED_OUTCOME_MISSING" | "FORBIDDEN_OUTCOME_PRESENT" | "PLAN_DRIFT" | "EARLY_REALIZATION" | "LATE_REALIZATION" | "UNPLANNED_EVENT" | "TIMELINE_RISK" | "IDENTITY_AMBIGUITY" | "SEMANTIC_AMBIGUITY" | "SOFT_STYLE_DIAGNOSTIC";
  readonly severity: AuditSeverity;
  readonly determination: AuditDetermination;
  readonly summary: string;
  readonly explanation: string;
  readonly sourceSpans: readonly SemanticSourceSpan[];
  readonly authorityRefs: readonly { readonly kind: string; readonly id: string; readonly revisionId?: string }[];
  readonly affectedPlotNodeIds?: readonly string[];
  readonly confidenceBand: "HIGH" | "MEDIUM" | "LOW";
  readonly requiresAuthorResolution: boolean;
  readonly candidateKind?: "ENTITY" | "CLAIM" | "EVENT" | "KNOWLEDGE";
  readonly candidateId?: string;
  readonly candidateFingerprint?: string;
}

export interface ChapterAuditReport {
  readonly auditId: string;
  readonly request: ChapterAuditRequest;
  readonly interpretation: SemanticInterpretation;
  readonly findings: readonly ChapterAuditFinding[];
  readonly alignment: readonly { readonly plotNodeId: string; readonly status: PlanAlignment; readonly determination: AuditDetermination; readonly explanation: string }[];
  readonly coverage: "FULL" | "PARTIAL";
  /** Hash of the exact plain chapter text, separate from the Working Context state hash. */
  readonly sourceTextHash?: string;
  readonly createdAt: number;
}

export interface ChapterAuditRunRecord {
  readonly auditId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly draftSnapshotId: string;
  readonly draftContentHash: string;
  readonly report: ChapterAuditReport;
  readonly createdAt: number;
}
