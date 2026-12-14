import { computeWorkingTextHash, type ChapterAuditRunRecord, type NarrativeScope, type WorkingContextSnapshot } from "@narrative-os/contracts";

/** Bind the exact submitted text, independently of save-only editor metadata. */
export function bindChapterAuditForSourceSubmission(
  latest: ChapterAuditRunRecord | null,
  snapshot: WorkingContextSnapshot | null,
  scope: NarrativeScope,
  text: string
): { analysisRunId: string; interpretationVersion: string } | null {
  if (!latest || !snapshot) return null;
  const request = latest.report.request;
  const draft = snapshot.structuredState.chapterDraft;
  const captured = draft && typeof draft === "object" ? (draft as Record<string, unknown>).content : snapshot.structuredState.content;
  const revisions = ["sourceRevisionId", "canonRevisionId", "designRevisionId", "planRevisionId"] as const;
  if (latest.projectId !== scope.projectId || latest.branchId !== scope.branchId || latest.chapterId !== scope.chapterId ||
    snapshot.projectId !== scope.projectId || snapshot.branchId !== scope.branchId || snapshot.focusedObjectId !== scope.chapterId ||
    snapshot.surface !== "MANUSCRIPT" || captured !== text || request.draftTextHash !== computeWorkingTextHash(text) ||
    latest.report.sourceTextHash !== computeWorkingTextHash(text) ||
    !revisions.every(key => (request.baseRevisions[key] ?? null) === (snapshot.baseRevisions[key] ?? null))) return null;
  return { analysisRunId: latest.auditId, interpretationVersion: `${latest.report.interpretation.schemaVersion}:${latest.report.interpretation.recipeVersion}` };
}
