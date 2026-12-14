import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeWorkingTextHash, type Actor, type ChapterAuditRequest, type ProjectBranch, type SemanticInterpretationOverride } from "@narrative-os/contracts";
import { NarrativeKernel } from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

describe("Phase C chapter semantic audit", () => {
  const cleanups: Array<() => Promise<void>> = [];
  const actor: Actor = { kind: "user", id: "author-c-audit" };

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "narrative-phase-c-audit-"));
    const store = new SqliteNarrativeStore(join(dir, "narrative.db"));
    const kernel = new NarrativeKernel(store);
    cleanups.push(async () => {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    });
    return { dir, store, kernel };
  }

  const request = (scope: ProjectBranch, content: string, planRevisionId: string | null, chapterId = "chapter-1"): ChapterAuditRequest => ({
    projectId: scope.projectId,
    branchId: scope.branchId,
    chapterId,
    draftSnapshotId: `snapshot-${chapterId}`,
    draftContentHash: computeWorkingTextHash(content),
    draftWorkingVersion: 1,
    baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId, sourceRevisionId: null },
    mode: "FULL",
    includeSoftDiagnostics: true
  });

  it("keeps negation, condition, quote, memory and rumor out of asserted state", async () => {
    const { kernel } = await setup();
    const scope: ProjectBranch = { projectId: "phase-c-project", branchId: "main" };
    const content = "萧炎来到了黑风寨。萧炎没有来到了白虎城。如果萧炎来到了青云宗，便会获得居所。萧炎说道：萧炎来到了天门。萧炎回忆自己来到了旧城。萧炎听说林动身亡。";
    const interpretation = kernel.semantic.interpret({
      scope,
      sourceId: "snapshot-semantic",
      content,
      contentHash: computeWorkingTextHash(content),
      chapterId: "chapter-1"
    });

    expect(interpretation.events.length).toBeGreaterThan(0);
    const asserted = interpretation.events.filter((event) => event.assertion.modality === "ASSERTED" && event.assertion.polarity === "POSITIVE");
    expect(asserted.some((event) => event.eventType === "CharacterLocationChanged")).toBe(true);
    expect(interpretation.events.some((event) => event.assertion.polarity === "NEGATED" && event.stateChanges.length === 0)).toBe(true);
    expect(interpretation.events.some((event) => event.assertion.modality === "CONDITIONAL" && event.stateChanges.length === 0)).toBe(true);
    expect(interpretation.events.some((event) => event.assertion.modality === "QUOTED" && event.assertion.speakerEntityId === undefined)).toBe(true);
    expect(interpretation.events.some((event) => event.assertion.modality === "REMEMBERED" && event.stateChanges.length === 0)).toBe(true);
    expect(interpretation.events.some((event) => event.assertion.modality === "RUMORED" && event.stateChanges.length === 0)).toBe(true);
    expect(interpretation.coverage).toBe("FULL");
    expect(interpretation.knowledgeChanges.every((item) => !item.characterEntityId.startsWith("entity-candidate-"))).toBe(true);
  });

  it("rejects an audit when the supplied draft text differs from its bound hash", async () => {
    const { kernel } = await setup();
    const scope: ProjectBranch = { projectId: "audit-hash", branchId: "main" };
    expect(() => kernel.semantic.auditChapter({ ...request(scope, "原文", null), draftTextHash: computeWorkingTextHash("原文") }, "替换后的正文"))
      .toThrow(/STALE_REVISION/);
  });

  it("aligns typed outcomes and persists an INDETERMINATE report when evidence is insufficient", async () => {
    const { kernel, store } = await setup();
    const scope: ProjectBranch = { projectId: "phase-c-plan", branchId: "main" };
    const entity = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "萧炎", actor, operationId: "op-entity" });
    const arc = {
      id: "arc-1", arcType: "CHARACTER" as const, title: "成长", goal: "进入宗门", entryConditions: [], exitConditions: [],
      entityIds: [entity.id], plotNodeIds: ["plot-1"], status: "ACTIVE" as const
    };
    const plot = {
      id: "plot-1", arcId: arc.id, title: "进入宗门", intent: "获得居所", preconditions: [], expectedEffects: [],
      requiredOutcomes: ["获得居所"], forbiddenOutcomes: ["被驱逐"], dependencies: [], unlocks: [], chapterPlacement: { exactChapterNumber: 1 }
      , outcomes: [{ predicateId: "event.NarrativeOutcomeAsserted" }]
      , forbiddenOutcomeAtoms: [{ predicateId: "event.CharacterExpelled" }]
    };
    const chapter = {
      id: "chapter-1", chapterNumber: 1, primaryArcId: arc.id, supportingArcIds: [], plotNodeIds: [plot.id],
      povCharacterEntityId: entity.id, chapterGoal: "进入宗门", progressionAmount: 0.1, stoppingPoint: "获得居所"
    };
    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId, branchId: scope.branchId, baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: { id: "book-1", title: "测试", premise: "测试", theme: "测试", targetVolumes: 1, hardConstraints: [], softPreferences: [] },
        addedArcs: [arc], addedPlotNodes: [plot], addedChapterContracts: [chapter]
      }, actor, operationId: "op-plan"
    });
    const planRevision = kernel.plan.acceptPlanProposal({ proposalId: proposal.id, actor, operationId: "op-plan-accept", expectedCurrentRevisionId: null });

    const matchedContent = "萧炎获得居所。";
    const matched = kernel.chapterAudit.auditChapter(request(scope, matchedContent, planRevision.id), matchedContent);
    expect(matched.alignment.find((item) => item.plotNodeId === plot.id)?.status).toBe("MATCHED");
    expect(store.getChapterAuditRun?.(matched.auditId)?.report.auditId).toBe(matched.auditId);

    const uncertainContent = "萧炎没有获得居所。";
    const uncertain = kernel.chapterAudit.auditChapter(request(scope, uncertainContent, planRevision.id), uncertainContent);
    expect(uncertain.coverage).toBe("PARTIAL");
    expect(uncertain.alignment.find((item) => item.plotNodeId === plot.id)?.status).toBe("SKIPPED");
    expect(uncertain.findings.some((finding) => finding.category === "REQUIRED_OUTCOME_MISSING" && finding.determination === "INDETERMINATE")).toBe(true);

    const forbiddenContent = "萧炎被驱逐。";
    const forbidden = kernel.chapterAudit.auditChapter(request(scope, forbiddenContent, planRevision.id), forbiddenContent);
    expect(forbidden.alignment.find((item) => item.plotNodeId === plot.id)?.status).toBe("DIVERGED");
    expect(forbidden.findings.some((finding) => finding.category === "FORBIDDEN_OUTCOME_PRESENT" && finding.determination === "VIOLATED")).toBe(true);

    const semanticContent = "萧炎来到了黑风寨。";
    const initial = kernel.semantic.interpret({ scope, sourceId: "snapshot-correction", content: semanticContent, contentHash: computeWorkingTextHash(semanticContent), chapterId: "chapter-1" });
    const candidate = initial.entities[0];
    expect(candidate).toBeDefined();
    const semanticAudit = kernel.chapterAudit.auditChapter(request(scope, semanticContent, planRevision.id), semanticContent);
    const override: SemanticInterpretationOverride = {
      overrideId: "override-correction-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceContentHash: computeWorkingTextHash(semanticContent),
      sourceSpan: candidate!.sourceSpan,
      candidateKind: "ENTITY",
      candidateFingerprint: kernel.semantic.candidateFingerprint("ENTITY", candidate!.sourceSpan),
      analysisRunId: semanticAudit.auditId,
      candidateId: candidate!.candidateId,
      interpretationVersion: `${semanticAudit.interpretation.schemaVersion}:${semanticAudit.interpretation.recipeVersion}`,
      correction: { resolution: { status: "EXISTING", entityId: entity.id } },
      createdAt: Date.now()
    };
    kernel.semantic.setOverride(override);
    const corrected = kernel.semantic.interpret({ scope, sourceId: "snapshot-correction", content: semanticContent, contentHash: override.sourceContentHash, chapterId: "chapter-1" });
    expect(corrected.entities.some((item) => item.resolution.status === "EXISTING" && item.resolution.entityId === entity.id)).toBe(true);
    expect(store.listSemanticInterpretationOverrides?.(scope, override.sourceContentHash)).toHaveLength(1);

    kernel.createWorkingDraft({
      projectId: scope.projectId, branchId: scope.branchId, chapterId: "chapter-1", title: "第一章",
      content: semanticContent, authoringState: "COMPLETED", origin: "user", actor, operationId: "op-draft-c" 
    });
    const sourceRevision = kernel.submitSourceRevision({ projectId: scope.projectId, branchId: scope.branchId, chapterId: "chapter-1", actor, operationId: "op-source-submit-c" });
    kernel.acceptSourceRevision({ sourceRevisionId: sourceRevision.id, actor, operationId: "op-source-accept-c" });
    const compiled = await kernel.compileFormal({
      sourceRevisionId: sourceRevision.id,
      operationId: "op-compile-c",
      actor,
      semanticAnalysisRunId: semanticAudit.auditId,
      semanticInterpretationVersion: `${semanticAudit.interpretation.schemaVersion}:${semanticAudit.interpretation.recipeVersion}`
    });
    expect(compiled.provenance.semanticSourceContentHash).toBe(sourceRevision.contentHash);
    expect(compiled.provenance.semanticOverrideIds?.length).toBeGreaterThan(0);
    expect(store.listSemanticInterpretationOverrides?.(scope, sourceRevision.contentHash).some((item) => item.sourceRevisionId === sourceRevision.id)).toBe(true);
    await expect(kernel.compileFormal({
      sourceRevisionId: sourceRevision.id,
      operationId: "op-compile-c-stale-semantic",
      actor,
      semanticAnalysisRunId: semanticAudit.auditId,
      semanticInterpretationVersion: "semantic-ir-v0:old-recipe"
    })).rejects.toThrow(/STALE_REVISION/);
  });

  it("detects a future KNOWS outcome realized early without treating SUSPECTS as KNOWS", async () => {
    const { kernel } = await setup();
    const scope: ProjectBranch = { projectId: "knowledge-timing", branchId: "main" };
    const character = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "萧炎", actor, operationId: "op-knowledge-character" });
    const knownText = "萧炎确认天门已开启。";
    const initial = kernel.semantic.interpret({ scope, sourceId: "snapshot-ch-20", content: knownText, contentHash: computeWorkingTextHash(knownText), chapterId: "ch-20" });
    expect(initial.knowledgeChanges[0]?.toState).toBe("KNOWS");
    const propositionId = initial.knowledgeChanges[0]!.propositionId;
    const arc = { id: "arc-knowledge", arcType: "CHARACTER" as const, title: "知晓真相", goal: "获悉天门", entryConditions: [], exitConditions: [], entityIds: [character.id], plotNodeIds: ["plot-20", "plot-30"], status: "ACTIVE" as const };
    const baseNode = { arcId: arc.id, intent: "", preconditions: [], expectedEffects: [], requiredOutcomes: [], forbiddenOutcomes: [], dependencies: [], unlocks: [] };
    const plot20 = { ...baseNode, id: "plot-20", title: "第二十章", chapterPlacement: { exactChapterNumber: 20 } };
    const plot30 = { ...baseNode, id: "plot-30", title: "第三十章确知", outcomes: [{ predicateId: "knowledge.KNOWS", subjectEntityId: character.id, objectValue: propositionId }], chapterPlacement: { exactChapterNumber: 30 } };
    const baseChapter = { primaryArcId: arc.id, supportingArcIds: [], povCharacterEntityId: character.id, chapterGoal: "推进", progressionAmount: 0.1, stoppingPoint: "结束" };
    const chapter20 = { ...baseChapter, id: "ch-20", chapterNumber: 20, plotNodeIds: [plot20.id] };
    const chapter30 = { ...baseChapter, id: "ch-30", chapterNumber: 30, plotNodeIds: [plot30.id] };
    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId, branchId: scope.branchId, baseRevisionId: null,
      changeSet: { baseRevisionId: null, bookContract: { id: "book-knowledge", title: "测试", premise: "测试", theme: "测试", targetVolumes: 1, hardConstraints: [], softPreferences: [] }, addedArcs: [arc], addedPlotNodes: [plot20, plot30], addedChapterContracts: [chapter20, chapter30] },
      actor, operationId: "op-knowledge-plan"
    });
    const plan = kernel.plan.acceptPlanProposal({ proposalId: proposal.id, actor, operationId: "op-knowledge-plan-accept", expectedCurrentRevisionId: null });
    const early = kernel.chapterAudit.auditChapter(request(scope, knownText, plan.id, chapter20.id), knownText);
    expect(early.alignment.find((item) => item.plotNodeId === plot30.id)?.status).toBe("EARLY");
    expect(early.findings.some((item) => item.category === "EARLY_REALIZATION" && item.affectedPlotNodeIds.includes(plot30.id))).toBe(true);

    const suspectedText = "萧炎怀疑天门已开启。";
    const suspected = kernel.chapterAudit.auditChapter(request(scope, suspectedText, plan.id, chapter20.id), suspectedText);
    expect(suspected.interpretation.knowledgeChanges[0]?.toState).toBe("SUSPECTS");
    expect(suspected.alignment.some((item) => item.plotNodeId === plot30.id && item.status === "EARLY")).toBe(false);
  });
});
