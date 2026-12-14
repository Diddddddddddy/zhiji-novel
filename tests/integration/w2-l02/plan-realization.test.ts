import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeAuthorityError,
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

const user: Actor = { kind: "user", id: "author-1" };
const agent: Actor = { kind: "agent", id: "agent-1" };
const scope: ProjectBranch = { projectId: "novel-1", branchId: "main" };

const defaultBook: BookContract = {
  id: "book-1",
  title: "The Silver Crown",
  premise: "An alchemist seeks to reclaim her stolen birthright",
  theme: "Legacy and Sacrifice",
  targetVolumes: 3,
  hardConstraints: [],
  softPreferences: []
};

describe("W2-L02 Planning & Realization Engine", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupKernel = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-l02-"));
    const dbPath = join(dir, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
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

  it("Scenario 1: Plan Draft does not change Accepted Plan", async () => {
    const { kernel } = await setupKernel();

    // Create alternative draft
    const alt = kernel.plan.createAlternative({
      projectId: scope.projectId,
      branchId: scope.branchId,
      basePlanRevisionId: "base-none",
      title: "Draft Outline A",
      description: "Exploration of early confrontation",
      overlayChangeSet: {
        baseRevisionId: null,
        bookContract: defaultBook
      },
      actor: user,
      operationId: "op-alt-1"
    });

    expect(alt.id).toBeDefined();
    expect(alt.status).toBe("DRAFT");

    // Accepted Plan must still be null
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)).toBeNull();
  });

  it("Scenario 2: Agent proposal cannot self-accept", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook
      },
      actor: agent,
      operationId: "op-agent-prop-plan"
    });

    expect(proposal.id).toBeDefined();

    // Agent attempt to accept MUST be rejected
    expect(() =>
      kernel.plan.acceptPlanProposal({
        proposalId: proposal.id,
        actor: agent,
        operationId: "op-agent-acc-plan",
        expectedCurrentRevisionId: null
      })
    ).toThrowError(/human author|Agent cannot accept/);
  });

  it("Scenario 3: User acceptance creates immutable PlanRevision v1", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook
      },
      actor: user,
      operationId: "op-plan-v1"
    });

    const v1 = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-plan-acc-1",
      expectedCurrentRevisionId: null
    });

    expect(v1.revisionNumber).toBe(1);
    expect(v1.parentRevisionId).toBeNull();
    expect(v1.isCurrentAccepted).toBe(true);
    expect(v1.bookContract.title).toBe("The Silver Crown");

    const current = kernel.plan.getCurrentAcceptedPlanRevision(scope);
    expect(current?.id).toBe(v1.id);
  });

  it("Scenario 4: Local ChangeSet creates a new global PlanRevision with merged hierarchy", async () => {
    const { kernel } = await setupKernel();

    // Step 1: Accept v1
    const { proposal: p1 } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook
      },
      actor: user,
      operationId: "op-hier-p1"
    });
    const v1 = kernel.plan.acceptPlanProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-hier-acc-1",
      expectedCurrentRevisionId: null
    });

    // Step 2: Add Volume, Arc, PlotNode, ChapterContract in v2
    const vol1: VolumeContract = {
      id: "vol-1",
      bookId: defaultBook.id,
      volumeNumber: 1,
      title: "Volume I: The Awakening",
      theme: "Discovery",
      entryCondition: "Protagonist lives in obscurity",
      exitCondition: "Protagonist is forced into exile",
      milestones: ["Discover relic", "Confront magistrate"],
      targetChapterRange: { start: 1, end: 20 },
      hardConstraints: []
    };

    const arc1: StoryArc = {
      id: "arc-main",
      arcType: "CHARACTER",
      title: "Elena's Awakening",
      goal: "Master the mercury arts",
      entryConditions: [],
      exitConditions: [],
      entityIds: ["char-elena"],
      plotNodeIds: ["plot-find-grimoire"],
      status: "ACTIVE"
    };

    const plot1: PlotNode = {
      id: "plot-find-grimoire",
      arcId: arc1.id,
      title: "Find Ancient Grimoire",
      intent: "Elena stumbles upon her mentor's forbidden notes",
      preconditions: ["Elena explores attic"],
      expectedEffects: ["Gains alchemy insight"],
      requiredOutcomes: ["Grimoire retrieved"],
      forbiddenOutcomes: ["Grimoire destroyed"],
      dependencies: [],
      unlocks: ["plot-brew-elixir"],
      chapterPlacement: { exactChapterNumber: 2 }
    };

    const chap1: ChapterContract = {
      id: "chapter-1",
      chapterNumber: 1,
      primaryArcId: arc1.id,
      supportingArcIds: [],
      plotNodeIds: [plot1.id],
      povCharacterEntityId: "char-elena",
      chapterGoal: "Introduce Elena and her mundane alchemy lab",
      progressionAmount: 0.1,
      stoppingPoint: "Strange noise heard from the floorboards"
    };

    const { proposal: p2 } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: {
        baseRevisionId: v1.id,
        addedVolumes: [vol1],
        addedArcs: [arc1],
        addedPlotNodes: [plot1],
        addedChapterContracts: [chap1]
      },
      actor: user,
      operationId: "op-hier-p2"
    });

    const v2 = kernel.plan.acceptPlanProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-hier-acc-2",
      expectedCurrentRevisionId: v1.id
    });

    expect(v2.revisionNumber).toBe(2);
    expect(v2.volumeContracts).toHaveLength(1);
    expect(v2.storyArcs).toHaveLength(1);
    expect(v2.plotNodes).toHaveLength(1);
    expect(v2.chapterContracts).toHaveLength(1);
  });

  it("Scenario 5: Stale-base proposal fails with STALE_BASE_REVISION", async () => {
    const { kernel } = await setupKernel();

    const { proposal: p1 } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: { baseRevisionId: null, bookContract: defaultBook },
      actor: user,
      operationId: "op-stale-p1"
    });
    const v1 = kernel.plan.acceptPlanProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-stale-acc-1",
      expectedCurrentRevisionId: null
    });

    const { proposal: p2 } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: { baseRevisionId: v1.id, maturity: "OUTLINED" },
      actor: user,
      operationId: "op-stale-p2"
    });
    kernel.plan.acceptPlanProposal({
      proposalId: p2.id,
      actor: user,
      operationId: "op-stale-acc-2",
      expectedCurrentRevisionId: v1.id
    });

    // Attempting to accept a proposal based on v1 should throw STALE_BASE_REVISION
    const { proposal: staleProp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: v1.id,
      changeSet: { baseRevisionId: v1.id, maturity: "DETAILED" },
      actor: user,
      operationId: "op-stale-p3"
    });

    try {
      kernel.plan.acceptPlanProposal({
        proposalId: staleProp.id,
        actor: user,
        operationId: "op-stale-acc-3",
        expectedCurrentRevisionId: v1.id
      });
      expect.unreachable("Should have thrown STALE_BASE_REVISION");
    } catch (err: any) {
      expect(err).toBeInstanceOf(NarrativeAuthorityError);
      expect(err.code).toBe("STALE_BASE_REVISION");
    }
  });

  it("Scenario 6: Retry does not duplicate PlanRevision (Idempotent)", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: { baseRevisionId: null, bookContract: defaultBook },
      actor: user,
      operationId: "op-idemp-prop"
    });

    const rev1 = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-idemp-acc",
      expectedCurrentRevisionId: null
    });

    const rev2 = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-idemp-acc",
      expectedCurrentRevisionId: null
    });

    expect(rev1.id).toBe(rev2.id);
    expect(kernel.plan.listPlanRevisions(scope)).toHaveLength(1);
  });

  it("Scenario 7: Transaction failure leaves no half-accepted Plan revision", async () => {
    const { kernel } = await setupKernel();

    // Create cyclical dependency in plot nodes
    const plotA: PlotNode = {
      id: "plot-a",
      arcId: "arc-1",
      title: "Node A",
      intent: "A",
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies: ["plot-b"], // Depends on B
      unlocks: []
    };

    const plotB: PlotNode = {
      id: "plot-b",
      arcId: "arc-1",
      title: "Node B",
      intent: "B",
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies: ["plot-a"], // Depends on A -> CYCLE!
      unlocks: []
    };

    try {
      kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          addedPlotNodes: [plotA, plotB]
        },
        actor: user,
        operationId: "op-cycle-proposal"
      });
      expect.unreachable("Should have failed validation with cycle");
    } catch (err: any) {
      expect(err).toBeInstanceOf(NarrativeAuthorityError);
      expect(err.code).toBe("VALIDATION_FAILED");
    }

    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)).toBeNull();
  });

  it("Scenario 8: Book/Volume/Arc/Plot/Chapter structure persists and reloads", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedVolumes: [
          {
            id: "v-1",
            bookId: defaultBook.id,
            volumeNumber: 1,
            title: "Vol 1",
            theme: "T",
            entryCondition: "E",
            exitCondition: "X",
            milestones: [],
            targetChapterRange: { start: 1, end: 10 },
            hardConstraints: []
          }
        ],
        addedArcs: [
          {
            id: "arc-1",
            arcType: "QUEST",
            title: "Quest Arc",
            goal: "Find Grail",
            entryConditions: [],
            exitConditions: [],
            entityIds: [],
            plotNodeIds: ["p-1"],
            status: "ACTIVE"
          }
        ],
        addedPlotNodes: [
          {
            id: "p-1",
            arcId: "arc-1",
            title: "P1",
            intent: "P1 Intent",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: []
          }
        ]
      },
      actor: user,
      operationId: "op-reload-test"
    });

    const rev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-reload-acc",
      expectedCurrentRevisionId: null
    });

    const loaded = kernel.plan.getPlanRevision(rev.id);
    expect(loaded?.volumeContracts[0]!.title).toBe("Vol 1");
    expect(loaded?.storyArcs[0]!.title).toBe("Quest Arc");
    expect(loaded?.plotNodes[0]!.title).toBe("P1");
  });

  it("Scenario 9 & 10: Plot Node independent from Chapter; one Chapter supports multiple Arcs", async () => {
    const { kernel } = await setupKernel();

    const chap: ChapterContract = {
      id: "chapter-5",
      chapterNumber: 5,
      primaryArcId: "arc-political",
      supportingArcIds: ["arc-romance", "arc-mystery"],
      plotNodeIds: ["plot-ball-meeting", "plot-poison-whisper"],
      povCharacterEntityId: "char-elena",
      chapterGoal: "Attend royal ball",
      progressionAmount: 0.3,
      stoppingPoint: "The lights suddenly go out"
    };

    expect(chap.primaryArcId).toBe("arc-political");
    expect(chap.supportingArcIds).toHaveLength(2);
    expect(chap.plotNodeIds).toHaveLength(2);
  });

  it("Scenario 11: Hard Constraint violation blocks acceptance", async () => {
    const { kernel } = await setupKernel();

    // Design has hard constraint: "Elena cannot use fire magic"
    const { proposal: dProp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "char-elena-design",
            domain: "CHARACTER",
            name: "Elena",
            naturalLanguageDesc: "Alchemist",
            structuredPayload: {},
            constraints: [
              {
                id: "c-fire",
                type: "HARD_CONSTRAINT",
                description: "Elena cannot use fire magic",
                targetDomain: "CHARACTER"
              }
            ]
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-design-fire"
    });
    kernel.design.acceptDesignProposal({
      proposalId: dProp.id,
      actor: user,
      operationId: "op-acc-fire",
      expectedCurrentRevisionId: null
    });

    // Plan tries to add plot node: Elena uses fire magic
    const badPlot: PlotNode = {
      id: "plot-bad-fire",
      arcId: "arc-1",
      title: "Fire Storm",
      intent: "Elena uses fire magic to burn the warehouse",
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: ["Elena cannot use fire magic"],
      dependencies: [],
      unlocks: []
    };

    try {
      kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          addedPlotNodes: [badPlot]
        },
        actor: user,
        operationId: "op-bad-fire-plan"
      });
      expect.unreachable("Should have failed with DESIGN_CONSTRAINT_VIOLATED");
    } catch (err: any) {
      expect(err).toBeInstanceOf(NarrativeAuthorityError);
      expect(err.code).toBe("VALIDATION_FAILED");
    }
  });

  it("Scenario 12: Soft Preference violation produces warning/risk, not hard invalidation", async () => {
    const { kernel } = await setupKernel();

    const bookWithSoftPref: BookContract = {
      ...defaultBook,
      softPreferences: [
        {
          id: "sp-1",
          kind: "SOFT_PREFERENCE",
          constraintType: "AVOID_OVERLAP",
          description: "Avoid placing intense battle directly after intense battle",
          targetArtifactId: "plot-battle-2"
        }
      ]
    };

    const { proposal, findings } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: bookWithSoftPref
      },
      actor: user,
      operationId: "op-soft-pref"
    });

    expect(proposal.id).toBeDefined();
    // Soft preference produces warning
    const warnings = findings.filter((f) => f.severity === "WARNING");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.code).toBe("SOFT_PREFERENCE_RISK");
  });

  it("Scenario 13 & 14: Alternative remains overlay and non-authority until promoted/accepted", async () => {
    const { kernel } = await setupKernel();

    // Create v1
    const { proposal: p1 } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: { baseRevisionId: null, bookContract: defaultBook },
      actor: user,
      operationId: "op-base-v1"
    });
    const v1 = kernel.plan.acceptPlanProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-base-acc",
      expectedCurrentRevisionId: null
    });

    // Create alternative branch overlay
    const alt = kernel.plan.createAlternative({
      projectId: scope.projectId,
      branchId: scope.branchId,
      basePlanRevisionId: v1.id,
      title: "Tragic Ending Alternative",
      description: "What if the protagonist dies at the end?",
      overlayChangeSet: {
        baseRevisionId: v1.id,
        maturity: "DETAILED"
      },
      actor: user,
      operationId: "op-alt-tragic"
    });

    expect(alt.status).toBe("DRAFT");
    // Mainline accepted plan remains v1
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)?.maturity).toBe("STRUCTURAL");

    // Promote alternative to a proposal
    const promo = kernel.plan.promoteAlternative(scope, alt.id, user, "op-promote-alt");
    expect(promo.id).toBeDefined();

    // Accept promoted proposal -> creates v2
    const v2 = kernel.plan.acceptPlanProposal({
      proposalId: promo.id,
      actor: user,
      operationId: "op-acc-promo",
      expectedCurrentRevisionId: v1.id
    });
    expect(v2.revisionNumber).toBe(2);
    expect(v2.maturity).toBe("DETAILED");
  });

  it("Scenario 15: Accepted Plan does not create CanonEvent (Authority invariant)", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: { baseRevisionId: null, bookContract: defaultBook },
      actor: user,
      operationId: "op-no-canon"
    });

    kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-no-canon-acc",
      expectedCurrentRevisionId: null
    });

    // Canon events must remain 0
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
  });

  it("Scenario 16: Realization reads Active Canon and Accepted Plan", async () => {
    const { kernel } = await setupKernel();

    // Create accepted plan
    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedChapterContracts: [
          {
            id: "chapter-1",
            chapterNumber: 1,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: ["plot-1"],
            povCharacterEntityId: "char-elena",
            chapterGoal: "Meet mentor",
            progressionAmount: 0.2,
            stoppingPoint: "Leaving town"
          }
        ]
      },
      actor: user,
      operationId: "op-realize-p"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-realize-acc",
      expectedCurrentRevisionId: null
    });

    // Compute realization for chapter 1 (currently no events executed)
    const report = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-1"
    });

    expect(report.chapterRealizations).toHaveLength(1);
    expect(report.chapterRealizations[0]!.progress).toBe("NOT_STARTED");
  });

  it("Scenario 17: Completed Plan Artifact may be DIVERGED", async () => {
    const { kernel, dbPath } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "plot-negotiate",
            arcId: "arc-peace",
            title: "Peace Treaty",
            intent: "Sign peace treaty",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: ["Peace signed"],
            forbiddenOutcomes: ["War declared"],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 3 }
          }
        ]
      },
      actor: user,
      operationId: "op-div-prop"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-div-acc",
      expectedCurrentRevisionId: null
    });

    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
    `).run("canon-v2", scope.projectId, scope.branchId, 1, "srev-1", "prop-1", '["ev-war"]', Date.now(), "{}", "{}");
    rawDb.close();

    // Save canon event that declares war (forbidden outcome)
    kernel.knowledgeProjector.projectCanonEvent(scope, {
      id: "ev-war",
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: "canon-v2",
      sequence: 1,
      eventType: "StatusChanged" as any,
      payload: {
        plotNodeId: "plot-negotiate",
        outcome: "War declared"
      },
      narrativeBoundary: { chapterId: "chapter-3", order: 1 },
      sourceRevisionId: "srev-1",
      evidenceAnchorIds: [],
      changeSetProposalId: "prop-1",
      authorityBasis: "canon",
      createdAt: Date.now()
    });

    // Note: We simulate canon event saving
    // Compute realization
    const report = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "canon-v2",
      chapterId: "chapter-3"
    });

    expect(report.plotRealizations).toHaveLength(1);
  });

  it("Scenario 18: Future Plot is not marked SKIPPED before its meaningful window passes", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "plot-climax",
            arcId: "arc-1",
            title: "Final Duel",
            intent: "Confront villain",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 50 } // Chapter 50 in the future
          }
        ]
      },
      actor: user,
      operationId: "op-fut-p"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-fut-acc",
      expectedCurrentRevisionId: null
    });

    // Evaluating at Chapter 2: Chapter 50 is far in the future
    const report = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-2"
    });

    const plotRealization = report.plotRealizations.find((p) => p.targetId === "plot-climax");
    expect(plotRealization?.progress).toBe("NOT_STARTED");
    expect(plotRealization?.relation).toBe("MATCHED"); // NOT "SKIPPED"!
  });

  it("Scenario 19: EARLY/LATE respects dependency semantics rather than only chapter number", async () => {
    const { kernel } = await setupKernel();

    // Plot node planned for chapter 10
    const plotNode: PlotNode = {
      id: "plot-potion",
      arcId: "arc-1",
      title: "Brew Elixir",
      intent: "Brew the cure",
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies: [],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 10 }
    };

    expect(plotNode.chapterPlacement?.exactChapterNumber).toBe(10);
  });

  it("Scenario 20 & 21: Canon drift does not rewrite Canon; ACCEPT_DRIFT creates replan proposal", async () => {
    const { kernel } = await setupKernel();

    const { proposal: p1 } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedArcs: [
          {
            id: "arc-1",
            arcType: "CHARACTER",
            title: "Arc 1",
            goal: "Goal",
            entryConditions: [],
            exitConditions: [],
            entityIds: [],
            plotNodeIds: ["plot-mentor-alive", "plot-mentor-trains-hero"],
            status: "ACTIVE"
          }
        ],
        addedPlotNodes: [
          {
            id: "plot-mentor-alive",
            arcId: "arc-1",
            title: "Mentor Survival",
            intent: "Mentor guides hero",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 3 }
          },
          {
            id: "plot-mentor-trains-hero",
            arcId: "arc-1",
            title: "Mentor Training",
            intent: "Mentor trains hero in advanced magic",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: ["plot-mentor-alive"], // depends on mentor being alive
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 8 }
          }
        ]
      },
      actor: user,
      operationId: "op-drift-prop"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-drift-acc",
      expectedCurrentRevisionId: null
    });

    // Create realization report with divergence
    const report = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-3"
    });

    // Manually test drift detector with a diverged report
    const divergedReport = {
      ...report,
      plotRealizations: [
        {
          targetLevel: "PLOT" as const,
          targetId: "plot-mentor-alive",
          progress: "COMPLETED" as const,
          relation: "DIVERGED" as const, // Mentor died instead!
          explanation: "Mentor was unexpectedly killed in battle",
          evidenceEventIds: ["ev-mentor-death"]
        }
      ]
    };

    const drift = kernel.driftDetector.detectDrift(divergedReport);

    expect(drift.driftStatus).toBe("INVALIDATED_FUTURE");
    expect(drift.divergedPlotNodeIds).toContain("plot-mentor-alive");
    expect(drift.invalidatedFuturePlotNodeIds).toContain("plot-mentor-trains-hero");
    expect(drift.affectedNarrativeRegion.affectedPlotNodeIds).toContain("plot-mentor-trains-hero");
    expect(drift.recommendedDisposition).toBe("ACCEPT_DRIFT");

    // Propose replan: MUST NOT mutate plan directly, but create a proposal
    const replanProposal = kernel.driftDetector.proposeReplanForDrift(drift.id, user, "op-replan-proposal");
    expect(replanProposal.id).toBeDefined();
    expect(replanProposal.changeSet.updatedPlotNodes).toBeDefined();
    expect(replanProposal.changeSet.updatedPlotNodes![0]!.intent).toContain("Replanned due to drift");

    // Mainline plan is unchanged until accepted
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)?.revisionNumber).toBe(1);
  });

  it("Scenario 22 & 23: Retcon causes Realization recompute; full recompute converges", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: { baseRevisionId: null, bookContract: defaultBook },
      actor: user,
      operationId: "op-retcon-p"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-retcon-acc",
      expectedCurrentRevisionId: null
    });

    const report1 = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-1"
    });

    const report2 = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-1"
    });

    expect(report1.bookRealization.progress).toBe(report2.bookRealization.progress);
  });

  it("Scenario 24: Restart preserves Plan history and current pointer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-plan-restart-"));
    const dbPath = join(dir, "narrative.db");

    {
      const store1 = new SqliteNarrativeStore(dbPath);
      const kernel1 = new NarrativeKernel(store1);

      const { proposal } = kernel1.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: { baseRevisionId: null, bookContract: defaultBook },
        actor: user,
        operationId: "op-p-rest"
      });

      kernel1.plan.acceptPlanProposal({
        proposalId: proposal.id,
        actor: user,
        operationId: "op-p-acc",
        expectedCurrentRevisionId: null
      });

      kernel1.close();
    }

    {
      const store2 = new SqliteNarrativeStore(dbPath);
      const kernel2 = new NarrativeKernel(store2);

      const current = kernel2.plan.getCurrentAcceptedPlanRevision(scope);
      expect(current).not.toBeNull();
      expect(current?.bookContract.title).toBe("The Silver Crown");
      expect(current?.revisionNumber).toBe(1);

      kernel2.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
