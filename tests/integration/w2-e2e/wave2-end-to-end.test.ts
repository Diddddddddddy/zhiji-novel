import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type BookContract,
  type ChapterContract,
  type PlotNode,
  type ProjectBranch,
  type StoryArc,
  type VolumeContract
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-master" };
const agent: Actor = { kind: "agent", id: "assistant-bot" };
const scope: ProjectBranch = { projectId: "saga-omega", branchId: "main" };

const sagaBook: BookContract = {
  id: "book-omega",
  title: "Saga of Omega",
  premise: "An epic struggle for the fate of an interstellar empire",
  theme: "Destiny vs Free Will",
  targetVolumes: 3,
  hardConstraints: [],
  softPreferences: []
};

describe("Wave 02 End-to-End Lifecycle Test", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupKernel = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-e2e-"));
    const dbPath = join(dir, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);

    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
    `).run("canon-v1", scope.projectId, scope.branchId, 1, "src-1", "prop-1", "[]", Date.now(), "{}", "{}");
    rawDb.close();

    cleanups.push(async () => {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    });
    return { kernel, store, dbPath };
  };

  afterEach(async () => {
    while (cleanups.length > 0) {
      const clean = cleanups.pop();
      if (clean) await clean();
    }
  });

  it("Executes the complete Wave 02 closed-loop narrative lifecycle", async () => {
    const { kernel, dbPath } = await setupKernel();

    // =========================================================================
    // STEP 1: Creative Workspace Exploration (M01 / W2-L01)
    // =========================================================================
    const brainStormIdea = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "Ancient Hyperlane Network",
      content: "A hidden precursor transit network connects forbidden sectors.",
      actor: user,
      operationId: "op-ws-hyperlane"
    });
    expect(brainStormIdea.state).toBe("DRAFT");

    const researchDoc = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "RESEARCH",
      title: "Relativity of Subspace",
      content: "Subspace anomalies cause time dilation.",
      researchSource: {
        source: "Imperial Physics Archives",
        claim: "Subspace transit distorts local epoch",
        reliabilityNote: "VERIFIED"
      },
      actor: user,
      operationId: "op-ws-subspace"
    });

    // Contradictory idea in workspace is completely legal
    const rivalIdea = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "HYPOTHESIS",
      title: "No Hyperlanes Exist",
      content: "Hyperlanes are an ancient myth; only sublight drives work.",
      actor: user,
      operationId: "op-ws-myth"
    });
    expect(kernel.workspace.listArtifacts(scope)).toHaveLength(3);

    // Design authority remains completely empty at this stage
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();

    // =========================================================================
    // STEP 2: Promotion Proposal -> Accepted Design Authority (M02 / W2-L01)
    // =========================================================================
    const promo = kernel.promotion.proposePromotion({
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceArtifactIds: [brainStormIdea.id, researchDoc.id],
      targetDomain: "DESIGN",
      proposedPayload: { hyperlanes: true, timeDilation: true },
      actor: user,
      operationId: "op-promo-hyperlanes"
    });
    expect(promo.sourceArtifactIds).toEqual([brainStormIdea.id, researchDoc.id]);

    // Agent attempts to accept design -> MUST BE REJECTED
    const { proposal: designProp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "char-kaelen",
            domain: "CHARACTER",
            name: "Commander Kaelen",
            naturalLanguageDesc: "Vanguard pilot harboring a cosmic secret",
            structuredPayload: { rank: "Commander", ship: "Aegis" },
            constraints: [
              {
                id: "c-kaelen-survival",
                type: "HARD_CONSTRAINT",
                description: "Kaelen must survive the sector breach",
                targetDomain: "CHARACTER"
              }
            ],
            secretMetadata: {
              secretId: "prop-kaelen-cyborg",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          },
          {
            id: "rule-hyperlanes",
            domain: "WORLD_RULE",
            name: "Hyperlane Physics",
            naturalLanguageDesc: "Hyperlanes collapse if gravitationally disrupted",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-design-prop-1"
    });

    expect(() =>
      kernel.design.acceptDesignProposal({
        proposalId: designProp.id,
        actor: agent, // Agent cannot accept!
        operationId: "op-bad-agent-acc",
        expectedCurrentRevisionId: null
      })
    ).toThrowError(/human author|Agent cannot accept/);

    // Human Author accepts design -> creates DesignRevision v1
    const designRev1 = kernel.design.acceptDesignProposal({
      proposalId: designProp.id,
      actor: user,
      operationId: "op-design-acc-1",
      expectedCurrentRevisionId: null
    });
    expect(designRev1.revisionNumber).toBe(1);
    expect(designRev1.isCurrentAccepted).toBe(true);
    expect(designRev1.artifacts).toHaveLength(2);

    // =========================================================================
    // STEP 3: Formal Planning Graph & Plan Authority (M03 / W2-L02)
    // =========================================================================
    const vol1: VolumeContract = {
      id: "vol-1",
      bookId: sagaBook.id,
      volumeNumber: 1,
      title: "The Breach",
      theme: "First Contact",
      entryCondition: "Station patrol routine",
      exitCondition: "Hyperlane collapses",
      milestones: ["Discover anomaly", "Breach perimeter"],
      targetChapterRange: { start: 1, end: 10 },
      hardConstraints: []
    };

    const arcAnomaly: StoryArc = {
      id: "arc-anomaly",
      arcType: "MYSTERY",
      title: "Subspace Anomaly Arc",
      goal: "Investigate spatial rift",
      entryConditions: [],
      exitConditions: [],
      entityIds: ["char-kaelen"],
      plotNodeIds: ["plot-detect-rift", "plot-cross-rift"],
      status: "ACTIVE"
    };

    const plotDetect: PlotNode = {
      id: "plot-detect-rift",
      arcId: arcAnomaly.id,
      title: "Detect Subspace Rift",
      intent: "Sensors pick up impossible gravity signature",
      preconditions: ["Patrol at border"],
      expectedEffects: ["Alert high command"],
      requiredOutcomes: ["Coordinates logged"],
      forbiddenOutcomes: ["Sensors destroyed"],
      dependencies: [],
      unlocks: ["plot-cross-rift"],
      chapterPlacement: { exactChapterNumber: 1 }
    };

    const plotCross: PlotNode = {
      id: "plot-cross-rift",
      arcId: arcAnomaly.id,
      title: "Cross the Rift",
      intent: "Kaelen navigates the Aegis through the rift",
      preconditions: ["Coordinates logged"],
      expectedEffects: ["Enters unknown sector"],
      requiredOutcomes: ["Aegis survives transit"],
      forbiddenOutcomes: ["Ship obliterated"],
      dependencies: ["plot-detect-rift"],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 5 }
    };

    const chapter1Contract: ChapterContract = {
      id: "chapter-1",
      chapterNumber: 1,
      primaryArcId: arcAnomaly.id,
      supportingArcIds: [],
      plotNodeIds: [plotDetect.id],
      povCharacterEntityId: "char-kaelen",
      chapterGoal: "Detect rift while on mundane patrol",
      progressionAmount: 0.1,
      stoppingPoint: "Alarm klaxons sound across the bridge"
    };

    const { proposal: planProp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: sagaBook,
        addedVolumes: [vol1],
        addedArcs: [arcAnomaly],
        addedPlotNodes: [plotDetect, plotCross],
        addedChapterContracts: [chapter1Contract]
      },
      actor: user,
      operationId: "op-plan-prop-1"
    });

    const planRev1 = kernel.plan.acceptPlanProposal({
      proposalId: planProp.id,
      actor: user,
      operationId: "op-plan-acc-1",
      expectedCurrentRevisionId: null
    });
    expect(planRev1.revisionNumber).toBe(1);
    expect(planRev1.isCurrentAccepted).toBe(true);

    // Authority invariant check: Plan acceptance does NOT create Canon!
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);

    // =========================================================================
    // STEP 4: Temporal & Epistemic Projection (M08 / W2-L03)
    // =========================================================================
    // Record Story Time for detection event
    kernel.storyTime.recordEventTime({
      eventId: "ev-detect-rift-time",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      storyTime: {
        precision: "EXACT",
        timeValue: 3000,
        label: "Galactic Standard Cycle 3000.12"
      },
      disclosureChapterId: "chapter-1",
      disclosureOffset: 50
    });

    // A historical revision query replays Canon, so seed its immutable legacy
    // event as well as the derived projection used by this older fixture.
    const ledgerDb = new DatabaseSync(dbPath);
    ledgerDb.exec("PRAGMA foreign_keys = OFF");
    ledgerDb.prepare(`INSERT INTO canon_events (id,project_id,branch_id,narrative_revision_id,sequence,event_type,payload_json,boundary_chapter_id,boundary_order_key,source_revision_id,evidence_anchor_ids_json,changeset_proposal_id,authority_basis,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run("ev-detect-rift-time",scope.projectId,scope.branchId,"canon-v1",1,"CharacterKnowledgeChanged",JSON.stringify({characterEntityId:"char-kaelen",propositionId:"prop-rift-detected",epistemicState:"KNOWS"}),"chapter-1",0,"src-1","[]","prop-1","EXPLICIT_TEXT",Date.now());
    ledgerDb.close();

    // Kaelen learns of the anomaly: state = KNOWS
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-kaelen-rift",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      characterEntityId: "char-kaelen",
      propositionId: "prop-rift-detected",
      state: "KNOWS",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-detect-rift-time"
    });

    // Leak evaluation: rift is VISIBLE for Kaelen
    const leakRift = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-kaelen",
      propositionId: "prop-rift-detected"
    });
    expect(leakRift.visibility).toBe("VISIBLE");

    // Leak evaluation: Cyborg secret is FORBIDDEN for Writer POV
    const leakSecret = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-kaelen",
      propositionId: "prop-kaelen-cyborg"
    });
    expect(leakSecret.visibility).toBe("FORBIDDEN");

    // =========================================================================
    // STEP 5: Context Compiler Pipeline & Narrative Explore (M11 / W2-L04)
    // =========================================================================
    // 5.1 Compile WRITER Context
    const writerContext = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: designRev1.id,
      planRevisionId: planRev1.id,
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "char-kaelen"
    });

    // Verification: Writer context must NOT leak the secret or future Ch5 plot
    expect(writerContext.items.some((i) => i.id.includes("char-kaelen") && i.isSecretConstraint)).toBe(false);
    expect(writerContext.items.some((i) => i.id.includes("plot-cross-rift"))).toBe(false); // Chapter 5 future plot excluded
    expect(writerContext.spine.activePlotNodeIds).toContain("plot-detect-rift");
    expect(writerContext.auditTrail.withheldCount).toBeGreaterThan(0);

    // 5.2 Compile PLANNER Context
    const plannerContext = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: designRev1.id,
      planRevisionId: planRev1.id,
      boundaryChapterId: "chapter-1",
      profile: "PLANNER"
    });
    expect(plannerContext.items.some((i) => i.id.includes("plot-cross-rift"))).toBe(true);

    // 5.3 High-level Narrative Explore interface
    const exploreResult = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "rift",
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "char-kaelen"
    });
    expect(exploreResult.matchingItems.length).toBeGreaterThan(0);
    expect(exploreResult.drilldownPointers.length).toBeGreaterThan(0);

    // =========================================================================
    // STEP 6: Realization & Plan Drift Detection (M10 / W2-L02)
    // =========================================================================
    const initialRealization = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev1.id,
      canonRevisionId: "canon-v1",
      chapterId: "chapter-1"
    });
    expect(initialRealization.chapterRealizations[0]!.progress).toBe("IN_PROGRESS"); // the fixture now has a real knowledge event

    // Simulate unexpected canon divergence: Anomaly destroyed sensor array (divergence from required outcome)
    const simulatedDivergedReport = {
      ...initialRealization,
      plotRealizations: [
        {
          targetLevel: "PLOT" as const,
          targetId: "plot-detect-rift",
          progress: "COMPLETED" as const,
          relation: "DIVERGED" as const,
          explanation: "Sensors were fried by pulse; coordinates lost",
          evidenceEventIds: ["ev-pulse-fried-sensor"]
        }
      ]
    };

    const driftReport = kernel.driftDetector.detectDrift(simulatedDivergedReport);
    expect(driftReport.driftStatus).toBe("INVALIDATED_FUTURE");
    expect(driftReport.invalidatedFuturePlotNodeIds).toContain("plot-cross-rift");

    // ACCEPT_DRIFT workflow: Creates a replan proposal scoped to affected region
    const replanProp = kernel.driftDetector.proposeReplanForDrift(driftReport.id, user, "op-replan-drift-e2e");
    expect(replanProp.id).toBeDefined();

    // Authority invariant: Plan is NOT mutated until explicit author acceptance
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)?.revisionNumber).toBe(1);

    // Author accepts replan -> creates PlanRevision v2
    const planRev2 = kernel.plan.acceptPlanProposal({
      proposalId: replanProp.id,
      actor: user,
      operationId: "op-accept-replan-e2e",
      expectedCurrentRevisionId: planRev1.id
    });
    expect(planRev2.revisionNumber).toBe(2);

    // =========================================================================
    // STEP 7: Cache Invalidation & Recompilation
    // =========================================================================
    // Verify that compiling with planRevisionId: planRev2.id produces updated context
    const updatedWriterContext = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: designRev1.id,
      planRevisionId: planRev2.id,
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "char-kaelen"
    });

    expect(updatedWriterContext.revisionsUsed.planRevisionId).toBe(planRev2.id);

    // Clear and rebuild knowledge projections
    const rebuildResult = kernel.knowledgeProjector.rebuildProjections(scope);
    expect(rebuildResult).toBeDefined();
  });
});
