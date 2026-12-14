import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import type {
  Actor,
  BookContract,
  ChapterContract,
  PlotNode,
  ProjectBranch,
  StoryArc,
  VolumeContract,
  AuthorReviewItem,
  RealizationReport,
  PlanDriftReport
} from "@narrative-os/contracts";

const authorActor: Actor = { kind: "user", id: "author-kelvin" };
const agentActor: Actor = { kind: "agent", id: "agent-planner" };

const defaultBook: BookContract = {
  id: "book-1",
  title: "Chronicles of Trisolaris",
  premise: "Humanity responds to the first sophon broadcast",
  theme: "Cosmic Sociology",
  targetVolumes: 1,
  hardConstraints: [],
  softPreferences: []
};

const defaultVolume: VolumeContract = {
  id: "vol-1",
  bookId: "book-1",
  volumeNumber: 1,
  title: "The Crisis Era",
  theme: "Initial realization",
  entryCondition: "Sophon arrival",
  exitCondition: "Wallfacer project established",
  milestones: ["First meeting"],
  targetChapterRange: { start: 1, end: 5 },
  hardConstraints: []
};

const defaultArc: StoryArc = {
  id: "arc-1",
  arcType: "MAIN_PLOT",
  title: "Wallfacer Succession",
  goal: "Find the 5th wallfacer",
  entryConditions: [],
  exitConditions: [],
  entityIds: ["char-lin-sen"],
  plotNodeIds: ["node-1", "node-2"],
  status: "ACTIVE"
};

describe("Phase P7.2: Drift Detection & Replan End-to-End Workflow", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("P7.2: Realization drift triggers replan proposal alternative, author review, and seamless plan elevation", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p7-replan-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({
      runtime,
      host: "127.0.0.1",
      port: 0,
      allowUnauthenticatedRequests: true
    });
    const baseUrl = await server.start();
    const transport = new HttpStudioTransport({ baseUrl });

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope: ProjectBranch = {
      projectId: "proj-drift-replan",
      branchId: "main"
    };

    // Step 1: Establish Initial Accepted Plan (v1)
    const initialNode1: PlotNode = {
      id: "node-1",
      arcId: "arc-1",
      title: "Lin Sen arrives at UN",
      intent: "Lin Sen attends the planetary summit",
      preconditions: [],
      expectedEffects: ["Arrived"],
      requiredOutcomes: ["Lin Sen present"],
      forbiddenOutcomes: [],
      dependencies: [],
      unlocks: ["node-2"],
      chapterPlacement: { exactChapterNumber: 1 }
    };

    const initialNode2: PlotNode = {
      id: "node-2",
      arcId: "arc-1",
      title: "Public announcement of candidate",
      intent: "The council votes on the successor",
      preconditions: ["Arrived"],
      expectedEffects: ["Nominated"],
      requiredOutcomes: ["Vote concluded"],
      forbiddenOutcomes: [],
      dependencies: ["node-1"],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 2 }
    };

    const chapterContract1: ChapterContract = {
      id: "ch-1",
      chapterNumber: 1,
      title: "The Summit",
      primaryArcId: "arc-1",
      supportingArcIds: [],
      plotNodeIds: ["node-1"],
      povCharacterEntityId: "char-lin-sen",
      chapterGoal: "Present credentials to PDC",
      progressionAmount: 0.5,
      stoppingPoint: "Lin Sen enters the assembly hall"
    };

    const chapterContract2: ChapterContract = {
      id: "ch-2",
      chapterNumber: 2,
      title: "The Vote",
      primaryArcId: "arc-1",
      supportingArcIds: [],
      plotNodeIds: ["node-2"],
      povCharacterEntityId: "char-lin-sen",
      chapterGoal: "Win confirmation",
      progressionAmount: 1.0,
      stoppingPoint: "The gavel falls"
    };

    const { proposal: initialProp } = runtime.kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedVolumes: [defaultVolume],
        addedArcs: [defaultArc],
        addedPlotNodes: [initialNode1, initialNode2],
        addedChapterContracts: [chapterContract1, chapterContract2],
        maturity: "STRUCTURAL"
      },
      actor: authorActor,
      operationId: "op-init-plan"
    });

    const v1 = runtime.kernel.plan.acceptPlanProposal({
      proposalId: initialProp.id,
      actor: authorActor,
      operationId: "op-acc-plan-v1",
      expectedCurrentRevisionId: null
    });
    expect(v1.revisionNumber).toBe(1);

    // Step 2: Simulate Manuscript Writing Divergence & Drift Detection
    const realizationReport: RealizationReport = {
      id: "realize-rep-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: v1.id,
      canonRevisionId: "crev-simulated-1",
      chapterId: "ch-1",
      chapterNumber: 1,
      chapterRealizations: [
        {
          targetLevel: "CHAPTER",
          targetId: "ch-1",
          chapterNumber: 1,
          progress: "COMPLETED",
          relation: "DIVERGED",
          explanation: "Lin Sen was abducted outside summit",
          evidenceEventIds: ["ev-abduct-1"]
        }
      ],
      plotRealizations: [
        {
          targetLevel: "PLOT",
          targetId: "node-1",
          progress: "COMPLETED",
          relation: "DIVERGED",
          explanation: "Lin Sen was abducted by an unknown faction outside summit",
          evidenceEventIds: ["ev-abduct-1"]
        }
      ],
      arcRealizations: [
        {
          targetLevel: "ARC",
          targetId: "arc-1",
          progress: "IN_PROGRESS",
          relation: "DIVERGED",
          explanation: "Arc diverged due to node-1 divergence",
          evidenceEventIds: ["ev-abduct-1"]
        }
      ],
      volumeRealizations: [
        {
          targetLevel: "VOLUME",
          targetId: "vol-1",
          volumeNumber: 1,
          progress: "IN_PROGRESS",
          relation: "MATCHED",
          explanation: "Volume 1 progress",
          evidenceEventIds: []
        }
      ],
      bookRealization: {
        targetLevel: "BOOK",
        targetId: defaultBook.id,
        progress: "IN_PROGRESS",
        relation: "DIVERGED",
        explanation: "Book overall status",
        evidenceEventIds: []
      },
      computedAt: Date.now()
    };
    runtime.kernel.saveRealizationReport(realizationReport);

    // Save plan drift report indicating Chapter 2 preconditions are now broken
    const driftReport: PlanDriftReport = {
      id: "drift-rep-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: v1.id,
      canonRevisionId: "crev-simulated-1",
      chapterNumber: 1,
      driftStatus: "DIVERGED",
      divergedPlotNodeIds: ["node-1"],
      unplannedPlotNodeIds: [],
      invalidatedFuturePlotNodeIds: ["node-2"],
      affectedNarrativeRegion: {
        startChapter: 2,
        endChapter: 2,
        affectedPlotNodeIds: ["node-2"],
        affectedArcIds: ["arc-1"]
      },
      recommendedDisposition: "REVISE_MANUSCRIPT",
      explanation: "Lin Sen never reached the summit; Chapter 2 voting premise invalid",
      createdAt: Date.now()
    };
    runtime.kernel.savePlanDriftReport(driftReport);
    expect(driftReport.driftStatus).toBe("DIVERGED");

    // Step 3: Planner Agent creates a Plan Alternative for the Replan
    const revisedNode2: PlotNode = {
      id: "node-2-revised",
      arcId: "arc-1",
      title: "The Search and Infiltration",
      intent: "Special ops teams infiltrate the orbital hideout to locate Lin Sen",
      preconditions: [],
      expectedEffects: ["Located"],
      requiredOutcomes: ["Hideout discovered"],
      forbiddenOutcomes: [],
      dependencies: [],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 2 }
    };

    const revisedChapterContract2: ChapterContract = {
      id: "ch-2",
      chapterNumber: 2,
      title: "Operation Dark Shadow",
      primaryArcId: "arc-1",
      supportingArcIds: [],
      plotNodeIds: ["node-2-revised"],
      povCharacterEntityId: "char-lin-sen",
      chapterGoal: "Survive detention until rescue arrives",
      progressionAmount: 0.8,
      stoppingPoint: "Breach charges detonate on the hangar door"
    };

    const alternative = runtime.kernel.plan.createAlternative({
      projectId: scope.projectId,
      branchId: scope.branchId,
      basePlanRevisionId: v1.id,
      title: "Replan Option B: Abduction Survival",
      description: "Pivots Chapter 2 into an infiltration & rescue mission after the abduction drift",
      overlayChangeSet: {
        baseRevisionId: v1.id,
        addedPlotNodes: [revisedNode2],
        removedPlotNodeIds: ["node-2"],
        updatedChapterContracts: [revisedChapterContract2]
      },
      actor: agentActor,
      operationId: "op-create-alt-b"
    });
    expect(alternative.id).toBeDefined();
    expect(alternative.status).toBe("DRAFT");

    // Step 4: Register Review Item (PLAN_ALTERNATIVE_PROMOTION)
    runtime.reviewService.registerReviewItem({
      id: "rev-replan-alt-b",
      type: "PLAN_ALTERNATIVE_PROMOTION",
      targetId: alternative.id,
      scope,
      baseRevisionId: v1.id,
      operationId: "op-create-alt-b",
      sourceActor: agentActor,
      sourceRole: "PLANNER",
      title: "Review Replan Alternative: Abduction Survival",
      semanticSummary: "Pivots Chapter 2 following realization drift in Chapter 1",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {
        alternativeId: alternative.id,
        proposalId: alternative.id,
        basePlanRevisionId: v1.id
      },
      status: "PENDING",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // Step 5: Author inspects Review Inbox over HTTP transport
    const pendingReviews = await transport.invoke<AuthorReviewItem[]>("listReviewItems", scope);
    const replanReview = pendingReviews.find((r) => r.id === "rev-replan-alt-b");
    expect(replanReview).toBeDefined();
    expect(replanReview?.type).toBe("PLAN_ALTERNATIVE_PROMOTION");

    // Step 6: Author accepts the replan alternative
    await transport.invoke("acceptReviewItem", {
      itemId: "rev-replan-alt-b",
      actor: authorActor,
      operationId: "dec-accept-replan"
    });

    // Step 7: Verify Plan Elevation in Kernel
    const activePlan = runtime.kernel.plan.getCurrentAcceptedPlanRevision(scope);
    expect(activePlan).toBeDefined();
    expect(activePlan?.revisionNumber).toBe(2);
    expect(activePlan?.parentRevisionId).toBe(v1.id);

    // Verify Chapter 2 was updated in the active plan
    const ch2Contract = activePlan?.chapterContracts.find((c) => c.id === "ch-2");
    expect(ch2Contract?.title).toBe("Operation Dark Shadow");
    expect(ch2Contract?.chapterGoal).toBe("Survive detention until rescue arrives");

    // Step 8: Verify revision history reflects the new plan revision
    const history = await transport.invoke<any[]>("getRevisionHistory", scope);
    const planHistory = history.filter((h) => h.revisionType === "PLAN");
    expect(planHistory.length).toBeGreaterThanOrEqual(1);
    expect(planHistory[0].revisionNumber).toBe(2);
  });
});
