import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRuntime } from "../apps/runtime/dist/index.js";
import { computeWorkingTextHash } from "../packages/contracts/dist/index.js";

const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
const evidenceDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const branchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const chapterId = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
if (!dataDir || !evidenceDir || !resolve(dataDir).includes("acceptance-evidence")) throw new Error("FIXED_BOOK_EVIDENCE_DIR_REQUIRED");
const dbPath = join(dataDir, "narrative.db");
const journal = { fixedBookProjectId: projectId, steps: [], status: "ACTIVE" };
async function record() { await writeFile(join(evidenceDir, "fixed-book-authority-chain.json"), JSON.stringify(journal, null, 2)); }
const readDb = new DatabaseSync(dbPath, { readOnly: true });
try {
  if (!readDb.prepare("SELECT 1 FROM narrative_projects WHERE project_id=?").get(projectId)) throw new Error("FIXED_BOOK_MISSING");
  const safeBackup = join(evidenceDir, "fixed-book-before.db").replaceAll("\\", "/").replaceAll("'", "''");
  readDb.exec(`VACUUM INTO '${safeBackup}'`);
  journal.steps.push({ name: "backup", path: "fixed-book-before.db" });
} finally { readDb.close(); }
await record();

const runtime = await createRuntime({ dataDir });
const actor = { kind: "user", id: "fixed-book-acceptance-author" };
const scope = { projectId, branchId };
const chapterScope = { ...scope, chapterId };
async function command(payload) {
  const result = await runtime.dispatcher.executeCommand({ commandId: randomUUID(), payload }, actor);
  if (!result.success) throw new Error(`${payload.command}: ${JSON.stringify(result.error)}`);
  return result.data;
}
function artifact(id) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT payload_json FROM narrative_artifacts WHERE artifact_id=?").get(id);
    if (!row) throw new Error(`FIXED_ARTIFACT_MISSING: ${id}`);
    return JSON.parse(row.payload_json);
  } finally { db.close(); }
}
async function step(name, fn) {
  const startedAt = Date.now();
  try {
    const result = await fn();
    journal.steps.push({ name, status: "通过", durationMs: Date.now() - startedAt, result });
    await record();
    return result;
  } catch (error) {
    journal.steps.push({ name, status: "失败", durationMs: Date.now() - startedAt,
      error: error instanceof Error ? { message: error.message, stack: error.stack } : String(error) });
    journal.status = "失败";
    await record();
    throw error;
  }
}
try {
  const design = runtime.kernel.design.getCurrentAcceptedDesignRevision(scope) ?? await step("design-author-propose-accept", async () => {
    const original = artifact("249ec7b2-24bb-456c-8fc4-33609be0639a");
    const proposal = await command({ command: "DESIGN_PROPOSE", scope, changeSet: original.changeSet });
    const accepted = await command({ command: "DESIGN_ACCEPT", proposalId: proposal.id, expectedCurrentRevisionId: null });
    return { proposalId: proposal.id, revisionId: accepted.id };
  });
  const plan = runtime.kernel.plan.getCurrentAcceptedPlanRevision(scope) ?? await step("plan-author-propose-accept", async () => {
    const original = artifact("56c4b3ec-1ba7-42e5-9c01-510c1713ffbf");
    const proposal = await command({ command: "PLAN_PROPOSE", scope, changeSet: original.changeSet });
    const accepted = await command({ command: "PLAN_ACCEPT", proposalId: proposal.id, expectedCurrentRevisionId: null });
    return { proposalId: proposal.id, revisionId: accepted.id, chapters: accepted.chapterContracts?.length };
  });
  journal.steps.push({ name: "authority-baseline", status: "通过", designRevisionId: design.id ?? design.revisionId,
    planRevisionId: plan.id ?? plan.revisionId });
  await record();
  if (process.argv.includes("--through-plan")) { journal.status = "通过"; await record(); process.exitCode = 0; }
  else if (process.argv.includes("--resolve-identity")) {
    const auditId = "a4bc4919-ca85-464e-8c58-469112d2e8dd";
    const sourceRevisionId = "288e032a-c427-4041-96d2-0219e627313f";
    const audit = runtime.kernel.getChapterAuditRun(auditId);
    if (!audit || audit.projectId !== projectId || audit.chapterId !== chapterId) throw new Error("FIXED_AUDIT_NOT_FOUND");
    await step("author-confirm-identity", async () => {
      const accepted = [];
      for (const item of [
        { id: "acceptance-city-gate", name: "城门", type: "Location" },
        { id: "acceptance-unlit-lamp", name: "一盏没有点亮的灯", type: "Item" }
      ]) {
        const entity = runtime.kernel.getEntity(item.id) ?? runtime.kernel.createEntity({ ...scope, id: item.id,
          type: item.type, displayName: item.name, actor, operationId: `acceptance-identity-${item.id}`,
          origin: { source: "author-review-fixed-book" } });
        accepted.push({ id: entity.id, type: entity.type });
      }
      return accepted;
    });
    const result = await step("recompile-and-activate", async () => {
      const proposal = await runtime.kernel.compileFormal({ sourceRevisionId,
        operationId: `fixed-book-recompile-${randomUUID()}`, actor,
        semanticAnalysisRunId: auditId,
        semanticInterpretationVersion: `${audit.report.interpretation.schemaVersion}:${audit.report.interpretation.recipeVersion}` });
      if (!proposal.isEligibleForCommit || proposal.unresolvedFindings.length) {
        throw new Error(`REVIEW_STILL_REQUIRED: ${JSON.stringify(proposal.unresolvedFindings.map((finding) => ({ code: finding.code, message: finding.message })))}`);
      }
      const revision = runtime.kernel.activateProposal({ proposalId: proposal.id,
        expectedCurrentRevisionId: null, operationId: `fixed-book-activate-${randomUUID()}`, actor });
      await runtime.derivedWorker.drainPending(scope);
      return { proposalId: proposal.id, canonRevisionId: revision.id,
        canonEventCount: runtime.kernel.getReadBoundary().listEffectiveCanonEvents(scope, revision.id).length };
    });
    journal.status = result.canonRevisionId ? "通过" : "失败";
    await record();
  }
  else {
    const draft = runtime.kernel.getWorkingDraft(chapterScope);
    if (!draft?.content) throw new Error("FIXED_BOOK_CHAPTER_DRAFT_MISSING");
    const profileId = "studio-1789024494971";
    const profile = await runtime.settings.getProfile(profileId);
    if (!profile || profile.providerId !== "deepseek" || profile.modelId !== "deepseek-flash" || !profile.hasCredential) {
      throw new Error("FIXED_DEEPSEEK_PROFILE_NOT_READY");
    }
    const audit = await step("full-chapter-audit-deepseek", async () => {
      const baseRevisions = { canonRevisionId: runtime.kernel.getActiveNarrativeRevision(scope)?.activeRevisionId ?? null,
        designRevisionId: design.id ?? design.revisionId, planRevisionId: plan.id ?? plan.revisionId,
        sourceRevisionId: runtime.kernel.getCurrentAcceptedSourceRevision(chapterScope)?.id ?? null };
      const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER", focusedObjectId: chapterId, baseRevisions,
        structuredState: { content: draft.content }, summary: "固定书正式写作链 FULL 审计" });
      const report = await command({ command: "CHAPTER_AUDIT_RUN", modelProfileId: profileId,
        request: { ...chapterScope, draftSnapshotId: snapshot.snapshotId, draftContentHash: snapshot.contentHash,
          draftTextHash: computeWorkingTextHash(draft.content), draftWorkingVersion: snapshot.workingVersion,
          baseRevisions: snapshot.baseRevisions, mode: "FULL", includeSoftDiagnostics: true } });
      await writeFile(join(evidenceDir, "fixed-book-full-audit.json"), JSON.stringify(report, null, 2), { flag: "wx" });
      return { auditId: report.auditId, snapshotId: snapshot.snapshotId,
        coverage: report.coverage, findings: report.findings?.length,
        interpretationVersion: `${report.interpretation.schemaVersion}:${report.interpretation.recipeVersion}` };
    });
    const source = await step("source-submit", async () => {
      const revision = await command({ command: "SOURCE_SUBMIT", scope: chapterScope,
        expectedDraftVersion: draft.draftVersion, semanticAnalysisRunId: audit.auditId,
        semanticInterpretationVersion: audit.interpretationVersion });
      return { sourceRevisionId: revision.id, draftVersion: draft.draftVersion };
    });
    const compiled = await step("source-accept-compile-canon", async () => {
      const result = await command({ command: "SOURCE_ACCEPT_COMPILE", scope: chapterScope,
        sourceRevisionId: source.sourceRevisionId, autoActivate: true,
        semanticAnalysisRunId: audit.auditId, semanticInterpretationVersion: audit.interpretationVersion });
      if (result.stage !== "ACTIVATED") throw new Error(`CANON_NOT_ACTIVATED: ${result.stage} ${result.failureReason ?? ""}`);
      return { stage: result.stage, sourceRevisionId: result.acceptedSourceRevision?.id,
        compileProposalId: result.compileResult?.id, canonRevisionId: result.activatedRevision?.id };
    });
    journal.status = compiled.stage === "ACTIVATED" ? "通过" : "失败";
    await record();
  }
} catch (error) {
  journal.status = "失败";
  await record();
  console.error("FIXED_BOOK_AUTHORITY_CHAIN_FAILED", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await runtime.close();
}
