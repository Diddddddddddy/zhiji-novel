import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { computeWorkingTextHash, type Actor, type ChapterAuditReport, type PlotNode } from "@narrative-os/contracts";

const author: Actor = { kind: "user", id: "replan-author" };

describe("DRAFT_REPLAN_PROPOSE production service", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it("loads persisted audit evidence, bounds the Planner proposal, creates reviewable Artifact state, and is idempotent", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-draft-replan-"));
    const runtime = await createRuntime({ dataDir, defaultActor: author });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "replan-project", branchId: "main" };
    const node: PlotNode = {
      id: "plot-1", arcId: "arc-1", title: "抵达", intent: "抵达城门", preconditions: [],
      expectedEffects: ["抵达"], requiredOutcomes: ["抵达城门"], forbiddenOutcomes: ["迷路"], dependencies: [], unlocks: []
    };
    const planProposal = runtime.kernel.plan.proposePlanChange({
      ...scope,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: { id: "book-1", title: "重规划测试", premise: "测试", theme: "测试", targetVolumes: 1, hardConstraints: [], softPreferences: [] },
        addedArcs: [{ id: "arc-1", arcType: "CHARACTER", title: "主线", goal: "推进", entryConditions: [], exitConditions: [], entityIds: [], plotNodeIds: [node.id], status: "ACTIVE" }],
        addedPlotNodes: [node],
        addedChapterContracts: [{ id: "chapter-1", chapterNumber: 1, primaryArcId: "arc-1", supportingArcIds: [], plotNodeIds: [node.id], povCharacterEntityId: "pov-1", chapterGoal: "抵达城门", progressionAmount: 1, stoppingPoint: "城门" }]
      },
      actor: author,
      operationId: "replan-plan-propose"
    }).proposal;
    const acceptedPlan = runtime.kernel.plan.acceptPlanProposal({ proposalId: planProposal.id, actor: author, operationId: "replan-plan-accept", expectedCurrentRevisionId: null });

    const content = "他没有抵达城门。";
    const snapshot = runtime.workingContextService.putSnapshot({
      projectId: scope.projectId,
      branchId: scope.branchId,
      surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER",
      focusedObjectId: "chapter-1",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: acceptedPlan.id },
      structuredState: { content },
      summary: "replan fixture"
    });
    const report: ChapterAuditReport = {
      auditId: "audit-replan-1",
      request: {
        projectId: scope.projectId,
        branchId: scope.branchId,
        chapterId: "chapter-1",
        draftSnapshotId: snapshot.snapshotId,
        draftContentHash: snapshot.contentHash,
        draftWorkingVersion: snapshot.workingVersion,
        baseRevisions: snapshot.baseRevisions,
        mode: "FULL",
        includeSoftDiagnostics: true
      },
      interpretation: { entities: [], claims: [], events: [], knowledgeChanges: [], coverage: "FULL", schemaVersion: "semantic-ir-v1", recipeVersion: "fixture-v1" },
      findings: [{
        findingId: "finding-drift",
        category: "PLAN_DRIFT",
        severity: "MAJOR",
        determination: "VIOLATED",
        summary: "本章偏离计划",
        explanation: "目标节点未按计划完成",
        sourceSpans: [],
        authorityRefs: [],
        affectedPlotNodeIds: [node.id],
        confidenceBand: "HIGH",
        requiresAuthorResolution: false
      }],
      alignment: [{ plotNodeId: node.id, status: "DIVERGED", determination: "VIOLATED", explanation: "正文与节点偏离" }],
      coverage: "FULL",
      createdAt: Date.now()
    };
    runtime.narrativeStore.saveChapterAuditRun({ auditId: report.auditId, projectId: scope.projectId, branchId: scope.branchId, chapterId: report.request.chapterId, draftSnapshotId: snapshot.snapshotId, draftContentHash: snapshot.contentHash, report, createdAt: report.createdAt });
    const session = runtime.piSessionService.createSession({ projectId: scope.projectId, branchId: scope.branchId, title: "局部重规划测试", defaultRole: "PLANNER" });

    const revisedNode = { ...node, intent: "改为在城外寻找线索", outcomes: ["在城外发现新的隐秘据点"] };
    const proposal = {
      id: "proposal-replan-1", projectId: scope.projectId, branchId: scope.branchId, baseRevisionId: acceptedPlan.id,
      changeSet: { baseRevisionId: acceptedPlan.id, updatedPlotNodes: [revisedNode] }, actor: { kind: "agent", id: "planner" } as Actor,
      operationId: "replan-operation", status: "PROPOSED" as const, createdAt: Date.now()
    };
    vi.spyOn(runtime.providerFactory, "getProvider").mockResolvedValue({ providerId: "fixture", modelId: "fixture" } as any);
    vi.spyOn(runtime.runner, "runAgentOperation").mockResolvedValue({
      operation: { operationId: "replan-operation", status: "WAITING_FOR_REVIEW" } as any,
      output: { kind: "PLAN_PROPOSAL", proposal },
      isReused: false
    });

    const first = await runtime.draftReplanService.propose({ auditId: report.auditId, sessionId: session.sessionId, actor: author, idempotencyKey: "replan-operation" });
    expect(first.artifact.state).toBe("OPEN");
    expect(first.proposal.changeSet.updatedPlotNodes?.[0]?.intent).toContain("城外");
    expect(runtime.kernel.plan.getCurrentAcceptedPlanRevision(scope)?.id).toBe(acceptedPlan.id);
    expect(runtime.reviewService.getReviewItem(first.artifact.artifactId)?.status).toBe("PENDING");

    const retry = await runtime.draftReplanService.propose({ auditId: report.auditId, sessionId: session.sessionId, actor: author, idempotencyKey: "replan-operation" });
    expect(retry.artifact.artifactId).toBe(first.artifact.artifactId);
  });
});
