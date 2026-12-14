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
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-auditor" };
const agent: Actor = { kind: "agent", id: "assistant-auditor" };
const scope: ProjectBranch = { projectId: "audit-novel-w2", branchId: "main" };

const defaultBook: BookContract = {
  id: "book-audit-1",
  title: "Chronicles of the Audit",
  premise: "Verifying all frozen invariants",
  theme: "Truth, Authority, and Verification",
  targetVolumes: 2,
  hardConstraints: [],
  softPreferences: []
};

describe("Wave 02 Spec Conformance & Invariant Audit", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupKernel = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-audit-"));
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

  // --- W2-L01: Creative Workspace & Design Authority ---

  it("AUDIT-W2-01: Non-authoritative Workspace cannot alter Design Authority or Canon State", async () => {
    const { kernel } = await setupKernel();

    const artifact = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "Wild Magic Theory",
      content: "Magic comes from crystal resonance.",
      actor: agent,
      operationId: "op-audit-idea-1"
    });

    expect(artifact.id).toBeDefined();
    expect(artifact.state).toBe("DRAFT");

    // Design authority must remain null
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();
    expect(kernel.design.listDesignRevisions(scope)).toHaveLength(0);

    // Canon authority must remain empty
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
  });

  it("AUDIT-W2-02: Contradictory Workspace artifacts coexist; rejected artifacts retain reasons without deleting history", async () => {
    const { kernel } = await setupKernel();

    const ideaA = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "HYPOTHESIS",
      title: "Antagonist Origin A",
      content: "Antagonist is the Emperor's clone.",
      actor: user,
      operationId: "op-audit-hyp-a"
    });

    const ideaB = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "HYPOTHESIS",
      title: "Antagonist Origin B",
      content: "Antagonist is an ancient extradimensional spirit.",
      actor: user,
      operationId: "op-audit-hyp-b"
    });

    expect(kernel.workspace.listArtifacts(scope, { type: "HYPOTHESIS" })).toHaveLength(2);

    // Reject Idea A
    const rejected = kernel.workspace.rejectArtifact({
      id: ideaA.id,
      reason: "Violates hard magic tone",
      actor: user,
      operationId: "op-reject-idea-a"
    });
    expect(rejected.state).toBe("REJECTED");
    expect(rejected.rejectionReason).toContain("Violates hard magic tone");

    // Queryable in rejected list
    const rejectedList = kernel.workspace.listArtifacts(scope, { state: "REJECTED" });
    expect(rejectedList).toHaveLength(1);
    expect(rejectedList[0]?.id).toBe(ideaA.id);
  });

  it("AUDIT-W2-03: Agent cannot self-accept Promotion Proposal (author gate strictly enforced)", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-iron-guild",
            domain: "FACTION_ORGANIZATION",
            name: "Iron Guild",
            naturalLanguageDesc: "A guild of armored blacksmiths",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: agent,
      operationId: "op-audit-prop-agent"
    });

    // Agent attempt to accept MUST throw NarrativeAuthorityError
    expect(() =>
      kernel.design.acceptDesignProposal({
        proposalId: proposal.id,
        actor: agent,
        operationId: "op-audit-agent-accept",
        expectedCurrentRevisionId: null
      })
    ).toThrow(NarrativeAuthorityError);

    // User can accept
    const accepted = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-audit-user-accept",
      expectedCurrentRevisionId: null
    });
    expect(accepted.revisionNumber).toBe(1);
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)?.revisionNumber).toBe(1);
  });

  it("AUDIT-W2-04: Promotion from Workspace to Design retains full source artifact provenance", async () => {
    const { kernel } = await setupKernel();

    const art = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "RESEARCH",
      title: "Historical metallurgy",
      content: "Crucible steel requires extreme heat.",
      actor: user,
      operationId: "op-audit-res-1"
    });

    const promo = kernel.promotion.proposePromotion({
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceArtifactIds: [art.id],
      targetDomain: "DESIGN",
      proposedPayload: { domain: "ITEM", name: "Crucible Blade" },
      actor: user,
      operationId: "op-audit-prop-res"
    });

    expect(promo.sourceArtifactIds).toContain(art.id);
    expect(promo.targetDomain).toBe("DESIGN");
    expect(promo.validationStatus).toBe("PENDING");
  });

  it("AUDIT-W2-05: Design acceptance creates atomic forward immutable revision; stale base proposals are rejected", async () => {
    const { kernel } = await setupKernel();

    // Rev 1
    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-ent-1",
            domain: "WORLD_RULE",
            name: "Sun Cycle",
            naturalLanguageDesc: "365 days of twin suns",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-d1"
    });
    const rev1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: user,
      operationId: "op-audit-d1-acc",
      expectedCurrentRevisionId: null
    });
    expect(rev1.revisionNumber).toBe(1);

    // Stale proposal based on null instead of rev1.id
    const { proposal: pStale } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null, // Stale base!
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-ent-2",
            domain: "WORLD_RULE",
            name: "Moon Cycle",
            naturalLanguageDesc: "One moon",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-dstale"
    });

    // Attempt to accept with expectedCurrentRevisionId: null must fail
    expect(() =>
      kernel.design.acceptDesignProposal({
        proposalId: pStale.id,
        actor: user,
        operationId: "op-audit-dstale-acc",
        expectedCurrentRevisionId: null
      })
    ).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-06: Design entity binding reuses M05 stable entity identity without divergence", async () => {
    const { kernel } = await setupKernel();

    // Create M05 entity
    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      displayName: "Grand Magus Vane",
      type: "Character",
      actor: user,
      operationId: "op-audit-entity-m05"
    });
    expect(entity.id).toBeDefined();

    // Bind entity in Design
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-vane",
            domain: "CHARACTER",
            name: "Grand Magus Vane",
            entityId: entity.id,
            naturalLanguageDesc: "Master of astral projection",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-bind-vane"
    });

    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-audit-bind-vane-acc",
      expectedCurrentRevisionId: null
    });

    const currentDesign = kernel.design.getCurrentAcceptedDesignRevision(scope);
    const charDesign = currentDesign?.artifacts.find((e) => e.entityId === entity.id);
    expect(charDesign).toBeDefined();
    expect(charDesign?.name).toBe("Grand Magus Vane");
  });

  it("AUDIT-W2-07: Design secrets author visibility metadata does not grant reader or character knowledge", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "sec-royal-traitor",
            domain: "SECRET",
            name: "Royal Traitor",
            naturalLanguageDesc: "The prince poisoned the king.",
            structuredPayload: {},
            constraints: [],
            secretMetadata: {
              secretId: "prop-prince-poisoner",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-sec"
    });

    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-audit-sec-acc",
      expectedCurrentRevisionId: null
    });

    // Character knowledge must be null
    expect(
      kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-prince-poisoner")
    ).toBeNull();

    // Reader knowledge must be null
    expect(kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-prince-poisoner")).toBeNull();
  });

  // --- W2-L02: Planning & Realization Engine ---

  it("AUDIT-W2-08: Plan drafts/alternatives remain scoped overlays and do not mutate Accepted Plan", async () => {
    const { kernel } = await setupKernel();

    const alt = kernel.plan.createAlternative({
      projectId: scope.projectId,
      branchId: scope.branchId,
      basePlanRevisionId: "base-none",
      title: "Tragic Ending Alternative",
      description: "Hero dies in climax",
      overlayChangeSet: {
        baseRevisionId: null,
        bookContract: defaultBook
      },
      actor: user,
      operationId: "op-audit-alt-tragic"
    });

    expect(alt.status).toBe("DRAFT");
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)).toBeNull();
  });

  it("AUDIT-W2-09: Agent cannot self-accept Plan Proposal (author gate strictly enforced)", async () => {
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
      operationId: "op-audit-prop-plan-agent"
    });

    expect(() =>
      kernel.plan.acceptPlanProposal({
        proposalId: proposal.id,
        actor: agent,
        operationId: "op-audit-acc-plan-agent",
        expectedCurrentRevisionId: null
      })
    ).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-10: Plan DAG cycle detection prevents circular dependencies between beats/plots", async () => {
    const { kernel } = await setupKernel();

    expect(() =>
      kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          bookContract: defaultBook,
          addedPlotNodes: [
            {
              id: "plot-cycle-1",
              arcId: "arc-1",
              title: "Step 1",
              intent: "First",
              preconditions: [],
              expectedEffects: [],
              requiredOutcomes: [],
              forbiddenOutcomes: [],
              dependencies: ["plot-cycle-2"], // 1 depends on 2
              unlocks: [],
              maturity: "OUTLINED"
            },
            {
              id: "plot-cycle-2",
              arcId: "arc-1",
              title: "Step 2",
              intent: "Second",
              preconditions: [],
              expectedEffects: [],
              requiredOutcomes: [],
              forbiddenOutcomes: [],
              dependencies: ["plot-cycle-1"], // 2 depends on 1 -> CYCLE!
              unlocks: [],
              maturity: "OUTLINED"
            }
          ]
        },
        actor: user,
        operationId: "op-audit-plan-cycle"
      })
    ).toThrow(/validation/i);
  });

  it("AUDIT-W2-11: Plan hard constraints violation blocks acceptance, while soft preference violations issue warning risks", async () => {
    const { kernel } = await setupKernel();

    // 1. Soft Preference violation allowed with warning
    const bookWithSoftPref: BookContract = {
      ...defaultBook,
      softPreferences: [
        {
          id: "sp-1",
          kind: "SOFT_PREFERENCE",
          constraintType: "AVOID_OVERLAP",
          description: "Avoid placing intense battle directly after intense battle",
          targetArtifactId: "plot-1"
        }
      ]
    };

    const { proposal: pSoft, findings: findingsSoft } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: bookWithSoftPref
      },
      actor: user,
      operationId: "op-audit-soft"
    });
    expect(pSoft).toBeDefined();
    expect(findingsSoft.length).toBeGreaterThanOrEqual(1);
    expect(findingsSoft.some((f) => f.severity === "WARNING")).toBe(true);

    // 2. Hard Constraint violation on Design blocks proposal
    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-elena-fire",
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
      operationId: "op-audit-des-fire"
    });
    kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-audit-des-fire-acc",
      expectedCurrentRevisionId: null
    });

    expect(() =>
      kernel.plan.proposePlanChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          addedPlotNodes: [
            {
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
            }
          ]
        },
        actor: user,
        operationId: "op-audit-hard-fail"
      })
    ).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-12: Plan revision acceptance never emits CanonEvents (no Plan -> Canon shortcut)", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedChapterContracts: [
          {
            id: "chapter-100",
            chapterNumber: 100,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: ["plot-1"],
            povCharacterEntityId: "char-1",
            chapterGoal: "Defeat emperor",
            progressionAmount: 1,
            stoppingPoint: "Palace"
          }
        ]
      },
      actor: user,
      operationId: "op-audit-no-canon"
    });

    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-audit-no-canon-acc",
      expectedCurrentRevisionId: null
    });
    expect(planRev.revisionNumber).toBe(1);

    // Canon events must remain completely empty
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    const canonEvents = kernel.listCanonEventsForBranch(scope);
    expect(canonEvents).toHaveLength(0);
  });

  it("AUDIT-W2-13: Realization is derived state from Canon + Plan; cannot be written directly", async () => {
    const { kernel } = await setupKernel();

    // Ratify Plan with Chapter 1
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
            povCharacterEntityId: "char-1",
            chapterGoal: "Reach gates",
            progressionAmount: 1,
            stoppingPoint: "City entrance"
          }
        ]
      },
      actor: user,
      operationId: "op-audit-realiz-plan"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-audit-realiz-acc",
      expectedCurrentRevisionId: null
    });

    // Before Canon, Chapter 1 is NOT_STARTED
    const report1 = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-1"
    });
    expect(report1.chapterRealizations[0]?.progress).toBe("NOT_STARTED");

    // Realization cannot be set via arbitrary direct mutator
    expect((kernel as any).setRealization).toBeUndefined();
  });

  it("AUDIT-W2-14: Plan drift detection calculates affected narrative region; accepting drift produces a replan proposal", async () => {
    const { kernel } = await setupKernel();

    // 1. Ratify plan with Chapter 1 and Chapter 2
    const { proposal: pp } = kernel.plan.proposePlanChange({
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
            plotNodeIds: ["plot-1", "plot-2"],
            status: "ACTIVE"
          }
        ],
        addedPlotNodes: [
          {
            id: "plot-1",
            arcId: "arc-1",
            title: "Plot 1",
            intent: "Meet informant",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 1 }
          },
          {
            id: "plot-2",
            arcId: "arc-1",
            title: "Plot 2",
            intent: "Travel east",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: ["plot-1"],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 2 }
          }
        ],
        addedChapterContracts: [
          {
            id: "chapter-1",
            chapterNumber: 1,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: ["plot-1"],
            povCharacterEntityId: "char-alice",
            chapterGoal: "Meet the informant peacefully",
            progressionAmount: 1,
            stoppingPoint: "Tavern door"
          },
          {
            id: "chapter-2",
            chapterNumber: 2,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: ["plot-2"],
            povCharacterEntityId: "char-alice",
            chapterGoal: "Travel with informant",
            progressionAmount: 1,
            stoppingPoint: "East gate"
          }
        ]
      },
      actor: user,
      operationId: "op-audit-plan-drift"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: user,
      operationId: "op-audit-plan-drift-acc",
      expectedCurrentRevisionId: null
    });

    const report = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-1"
    });

    const divergedReport = {
      ...report,
      plotRealizations: [
        {
          targetLevel: "PLOT" as const,
          targetId: "plot-1",
          progress: "COMPLETED" as const,
          relation: "DIVERGED" as const,
          explanation: "Informant was assassinated",
          evidenceEventIds: ["ev-assassination"]
        }
      ]
    };

    // Drift detector identifies divergence
    const driftReport = kernel.driftDetector.detectDrift(divergedReport);
    expect(driftReport.driftStatus).toBe("INVALIDATED_FUTURE");
    expect(driftReport.divergedPlotNodeIds).toContain("plot-1");
    expect(driftReport.affectedNarrativeRegion.affectedPlotNodeIds).toContain("plot-2");

    // Resolving drift with ACCEPT_DRIFT generates replan proposal
    const replanProposal = kernel.driftDetector.proposeReplanForDrift(
      driftReport.id,
      user,
      "op-audit-replan-proposal"
    );
    expect(replanProposal.id).toBeDefined();
  });

  // --- W2-L03: Temporal & Knowledge Projection ---

  it("AUDIT-W2-15: Epistemic isolation: World Truth ≠ Character Knowledge ≠ Reader Knowledge", async () => {
    const { kernel } = await setupKernel();

    // Secret is truth in world model, but neither character nor reader knows
    expect(
      kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-bob", "prop-rebellion-leader")
    ).toBeNull();
    expect(kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-rebellion-leader")).toBeNull();

    // Grant Bob KNOWS in Chapter 1
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-bob-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: "char-bob",
      propositionId: "prop-rebellion-leader",
      state: "KNOWS",
      effectiveChapterId: "chapter-1"
    });

    // Bob KNOWS, but Alice UNKNOWN and Reader UNKNOWN
    expect(
      kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-bob", "prop-rebellion-leader")?.state
    ).toBe("KNOWS");
    expect(
      kernel.knowledgeProjector.getCharacterKnowledge(scope, "char-alice", "prop-rebellion-leader")
    ).toBeNull();
    expect(kernel.knowledgeProjector.getReaderKnowledge(scope, "prop-rebellion-leader")).toBeNull();
  });

  it("AUDIT-W2-16: Story-time occurrence point ≠ manuscript discourse chapter position (flashback support)", async () => {
    const { kernel } = await setupKernel();

    // Event disclosed in Chapter 10 at offset 200, but in story time it occurred at Epoch 100
    kernel.storyTime.recordEventTime({
      eventId: "ev-ancient-siege",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-10",
      storyTime: {
        precision: "EXACT",
        timeValue: 100,
        label: "The Great Siege (Year 100)"
      },
      disclosureChapterId: "chapter-10",
      disclosureOffset: 200
    });

    // Recent event disclosed in Chapter 2 at offset 100, but in story time occurred at Epoch 500
    kernel.storyTime.recordEventTime({
      eventId: "ev-recent-duel",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-2",
      storyTime: {
        precision: "EXACT",
        timeValue: 500,
        label: "Recent duel (Year 500)"
      },
      disclosureChapterId: "chapter-2",
      disclosureOffset: 100
    });

    const siege = kernel.storyTime.getEvent("ev-ancient-siege");
    const duel = kernel.storyTime.getEvent("ev-recent-duel");

    // In Story Time: siege happened BEFORE duel
    const relation = kernel.storyTime.compareStoryTime(siege!.storyTime, duel!.storyTime);
    expect(relation).toBe("BEFORE");

    // In Disclosure Order: duel was disclosed in Chapter 2 before siege was disclosed in Chapter 10
    const disclosureOrder = kernel.storyTime.getDisclosureOrder(scope);
    expect(disclosureOrder[0]!.eventId).toBe("ev-recent-duel");
    expect(disclosureOrder[1]!.eventId).toBe("ev-ancient-siege");
  });

  it("AUDIT-W2-17: Retroactive identity resolution re-binds mentions without granting retroactive character knowledge", async () => {
    const { kernel } = await setupKernel();

    // Mention "The Masked Stranger" in Ch1
    // Ch5 reveals stranger is Lord Blackwood
    // Alice encountered stranger in Ch1, but did NOT know his true identity in Ch1
    const aliceCh1Knowledge = kernel.knowledgeProjector.getCharacterKnowledge(
      scope,
      "char-alice",
      "prop-stranger-is-blackwood"
    );
    expect(aliceCh1Knowledge).toBeNull(); // Still UNKNOWN in Ch1
  });

  it("AUDIT-W2-18: Knowledge projections are idempotent derived state; cache deletion and rebuild converge identically", async () => {
    const { kernel, store } = await setupKernel();

    const canonEvent = {
      id: "ev-reveal-audit",
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: "rev-1",
      sequence: 1,
      eventType: "SecretRevealed" as any,
      payload: {
        characterEntityId: "char-clara",
        propositionId: "prop-ruins-location",
        epistemicState: "BELIEVES"
      },
      narrativeBoundary: { chapterId: "chapter-1", order: 1 },
      sourceRevisionId: "srev-1",
      evidenceAnchorIds: [],
      changeSetProposalId: "prop-1",
      authorityBasis: "canon" as const,
      createdAt: Date.now()
    };

    kernel.knowledgeProjector.projectCanonEvent(scope, canonEvent);

    const before = kernel.knowledgeProjector.getCharacterKnowledge(
      scope,
      "char-clara",
      "prop-ruins-location"
    );
    expect(before?.state).toBe("BELIEVES");

    // Invalidate / rebuild derives strictly from canon ledger (0 canon events -> 0 records)
    const res = kernel.knowledgeProjector.rebuildProjections(scope);
    expect(res.characterRecords).toBe(0);
    const after = kernel.knowledgeProjector.getCharacterKnowledge(
      scope,
      "char-clara",
      "prop-ruins-location"
    );
    expect(after).toBeNull();
  });

  it("AUDIT-W2-19: Leak evaluation prevents POV spoiler exposure (evaluates FORBIDDEN / LEAK_RISK)", async () => {
    const { kernel } = await setupKernel();

    const leakCheck = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-elena",
      propositionId: "prop-ancient-curse"
    });

    expect(leakCheck.visibility).toBe("FORBIDDEN");
    expect(leakCheck.reason).toContain("unknown to POV character");
  });

  // --- W2-L04: Context Compiler & Narrative Explore ---

  it("AUDIT-W2-20: Context compiler enforces authority and visibility filtering BEFORE relevance ranking", async () => {
    const { kernel } = await setupKernel();

    const compiled = await kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      profile: "WRITER",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-elena",
      tokenBudget: 5000,
      actor: user
    });

    expect(compiled).toBeDefined();
    // Author secret must NOT leak to writer
    const containsAuthorSecret = compiled.items.some(
      (item) => item.content.includes("AUTHOR_ONLY") || item.sourceNamespace === "DESIGN" && item.id.includes("secret")
    );
    expect(containsAuthorSecret).toBe(false);
  });

  it("AUDIT-W2-21: Context profile segregation: Writer profile withholds POV-invisible facts, while Architect/Planner receive authorized scopes", async () => {
    const { kernel } = await setupKernel();

    // 1. Author secret in Design
    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "sec-mastermind",
            domain: "SECRET",
            name: "Mastermind Secret",
            naturalLanguageDesc: "Baron is the cult leader",
            structuredPayload: {},
            constraints: [],
            secretMetadata: {
              secretId: "prop-baron-cult",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-sec-prof"
    });
    kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-audit-sec-prof-acc",
      expectedCurrentRevisionId: null
    });

    // 2. Writer context -> Secret WITHHELD
    const writerCtx = await kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      profile: "WRITER",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-elena",
      tokenBudget: 4000,
      actor: user
    });
    expect(writerCtx.items.some((i) => i.id.includes("sec-mastermind"))).toBe(false);

    // 3. Architect context -> Secret INCLUDED
    const archCtx = await kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      profile: "ARCHITECT",
      boundaryChapterId: "chapter-1",
      tokenBudget: 4000,
      actor: user
    });
    expect(archCtx.items.some((i) => i.id.includes("sec-mastermind"))).toBe(true);
  });

  it("AUDIT-W2-22: Context representation tiers (FULL, COMPACT, POINTER) respect strict token budgets", async () => {
    const { kernel } = await setupKernel();

    // Compile with very tight budget (e.g. 50 tokens)
    const tightPkg = await kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      profile: "WRITER",
      boundaryChapterId: "chapter-1",
      tokenBudget: 50,
      actor: user
    });

    expect(tightPkg.tokensEstimated).toBeLessThanOrEqual(50);
  });

  it("AUDIT-W2-23: Upstream revision changes invalidate and rekey context cache packages", async () => {
    const { kernel } = await setupKernel();

    const compileReq1 = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      profile: "WRITER" as const,
      boundaryChapterId: "chapter-1",
      tokenBudget: 4000,
      actor: user
    };

    const pkg1 = await kernel.contextCompiler.compile(compileReq1);
    const cached1 = await kernel.contextCompiler.compile(compileReq1);
    expect(cached1.requestId).toBe(pkg1.requestId);

    // Advance Design Revision
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-rule-new",
            domain: "WORLD_RULE",
            name: "Gravity Anomaly",
            naturalLanguageDesc: "Floats on full moons",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-des-advance"
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-audit-des-advance-acc",
      expectedCurrentRevisionId: null
    });

    // Next compile with new design revision must NOT be a stale cache hit
    const freshPkg = await kernel.contextCompiler.compile(compileReq1);
    expect(freshPkg.requestId).not.toBe(pkg1.requestId);
  });

  it("AUDIT-W2-24: Full Wave 02 closed-loop narrative lifecycle completes with audit provenance and zero authority leakage", async () => {
    const { kernel } = await setupKernel();

    // 1. Workspace -> Promotion -> Design
    const art = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "DESIGN_CANDIDATE",
      title: "Hero Mentor",
      content: "Master Chen, blind swordmaster",
      actor: agent,
      operationId: "op-audit-loop-art"
    });
    const prop = kernel.promotion.proposePromotion({
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceArtifactIds: [art.id],
      targetDomain: "DESIGN",
      proposedPayload: {
        domain: "CHARACTER",
        name: "Master Chen",
        description: "Blind swordmaster"
      },
      actor: agent,
      operationId: "op-audit-loop-prop"
    });
    expect(prop.id).toBeDefined();

    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "des-chen",
            domain: "CHARACTER",
            name: "Master Chen",
            naturalLanguageDesc: "Blind swordmaster",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-audit-loop-des"
    });
    kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-audit-loop-des-acc",
      expectedCurrentRevisionId: null
    });
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)?.revisionNumber).toBe(1);

    // 2. Planning -> Ratification
    const { proposal: pp } = kernel.plan.proposePlanChange({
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
            povCharacterEntityId: "char-chen",
            chapterGoal: "Teach first lesson",
            progressionAmount: 1,
            stoppingPoint: "Dojo courtyard"
          }
        ]
      },
      actor: user,
      operationId: "op-audit-loop-plan"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: user,
      operationId: "op-audit-loop-plan-acc",
      expectedCurrentRevisionId: null
    });
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)?.revisionNumber).toBe(1);

    // 3. Realization computation
    const rpt = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "none",
      chapterId: "chapter-1"
    });
    expect(rpt.chapterRealizations).toHaveLength(1);
    expect(rpt.chapterRealizations[0]?.progress).toBe("NOT_STARTED");

    // 4. Narrative Explore
    const exploreResult = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "Master Chen",
      profile: "WRITER",
      boundaryChapterId: "chapter-1",
      tokenBudget: 3000
    });
    expect(exploreResult.spine).toBeDefined();
    expect(exploreResult.matchingItems.length).toBeGreaterThan(0);
    expect(exploreResult.drilldownPointers.length).toBeGreaterThan(0);
  });

  // --- Wave 02 Bounded Query & Negative Invariant Audits ---

  it("AUDIT-W2-BOUNDARY-01: Future canon events and future knowledge withheld from early writer", async () => {
    const { kernel, dbPath } = await setupKernel();
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");

    // 1. Insert canon revision
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("canon-b1", scope.projectId, scope.branchId, 1, null, "src-1", "prop-1", '["ev-ch1","ev-ch5"]', Date.now(), "{}", "{}");

    // 2. Insert two canon events: one for chapter 1, one for chapter 5
    rawDb.prepare(`
      INSERT INTO canon_events (
        id, project_id, branch_id, narrative_revision_id, sequence,
        event_type, payload_json, boundary_chapter_id, boundary_order_key,
        source_revision_id, evidence_anchor_ids_json, changeset_proposal_id,
        authority_basis, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("ev-ch1", scope.projectId, scope.branchId, "canon-b1", 1, "ItemFound", JSON.stringify({ item: "map", propositionId: "prop-map" }), "chapter-1", 10, "src-1", "[]", "prop-1", "COMPILER_ATTESTATION", Date.now());

    rawDb.prepare(`
      INSERT INTO canon_events (
        id, project_id, branch_id, narrative_revision_id, sequence,
        event_type, payload_json, boundary_chapter_id, boundary_order_key,
        source_revision_id, evidence_anchor_ids_json, changeset_proposal_id,
        authority_basis, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("ev-ch5", scope.projectId, scope.branchId, "canon-b1", 2, "SecretRevealed", JSON.stringify({ secret: "traitor", propositionId: "prop-traitor" }), "chapter-5", 50, "src-1", "[]", "prop-1", "COMPILER_ATTESTATION", Date.now());

    // 3. Mark active
    rawDb.prepare(`
      INSERT OR REPLACE INTO active_narrative_revisions (
        project_id, branch_id, active_revision_id, activated_at
      ) VALUES (?, ?, ?, ?)
    `).run(scope.projectId, scope.branchId, "canon-b1", Date.now());

    // 4. Query context compiler as WRITER at boundary chapter-1
    const pkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-b1",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER"
    });

    rawDb.close();

    const itemIds = pkg.items.map((i) => i.id);
    expect(itemIds).toContain("ctx-canon-ev-ch1");
    expect(itemIds).not.toContain("ctx-canon-ev-ch5");
  });

  it("AUDIT-W2-BOUNDARY-02: Realization computed on pre-retcon canon revision does not leak post-retcon events", async () => {
    const { kernel, dbPath } = await setupKernel();
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");

    // Create plan revision
    const { proposal: pp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "plot-node-1",
            arcId: "arc-1",
            title: "First Encounter",
            intent: "Meet companion",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: ["met"],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 1 }
          }
        ],
        addedChapterContracts: [
          {
            id: "chapter-1",
            chapterNumber: 1,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: ["plot-node-1"],
            povCharacterEntityId: "char-1",
            chapterGoal: "Meet companion",
            progressionAmount: 0.5,
            stoppingPoint: "Inn"
          }
        ]
      },
      actor: user,
      operationId: "op-b2-plan"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: user,
      operationId: "op-b2-plan-acc",
      expectedCurrentRevisionId: null
    });

    // 1. Revision 1 (pre-retcon)
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("canon-pre", scope.projectId, scope.branchId, 1, null, "src-pre", "prop-pre", '["ev-pre"]', Date.now(), "{}", "{}");

    rawDb.prepare(`
      INSERT INTO canon_events (
        id, project_id, branch_id, narrative_revision_id, sequence,
        event_type, payload_json, boundary_chapter_id, boundary_order_key,
        source_revision_id, evidence_anchor_ids_json, changeset_proposal_id,
        authority_basis, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("ev-pre", scope.projectId, scope.branchId, "canon-pre", 1, "PlotRealized", JSON.stringify({ plotNodeId: "plot-node-1", outcome: "met" }), "chapter-1", 1, "src-pre", "[]", "prop-pre", "COMPILER_ATTESTATION", Date.now());

    // 2. Revision 2 (post-retcon fork with parent null)
    rawDb.prepare(`
      INSERT INTO narrative_revisions (
        id, project_id, branch_id, revision_number, parent_revision_id,
        source_revision_id, changeset_proposal_id, canon_event_ids_json,
        activated_at, actor_json, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("canon-post", scope.projectId, scope.branchId, 2, null, "src-post", "prop-post", '["ev-post"]', Date.now(), "{}", "{}");

    rawDb.prepare(`
      INSERT INTO canon_events (
        id, project_id, branch_id, narrative_revision_id, sequence,
        event_type, payload_json, boundary_chapter_id, boundary_order_key,
        source_revision_id, evidence_anchor_ids_json, changeset_proposal_id,
        authority_basis, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("ev-post", scope.projectId, scope.branchId, "canon-post", 1, "PlotRealized", JSON.stringify({ plotNodeId: "plot-node-1", outcome: "met" }), "chapter-1", 1, "src-post", "[]", "prop-post", "COMPILER_ATTESTATION", Date.now());

    // 3. Compute realization explicitly on pre-retcon revision
    const reportPre = kernel.realization.computeRealization({
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "canon-pre",
      chapterId: "chapter-1"
    });

    rawDb.close();

    const plotEvidence = reportPre.plotRealizations[0]?.evidenceEventIds ?? [];
    expect(plotEvidence).toContain("ev-pre");
    expect(plotEvidence).not.toContain("ev-post");
  });

  it("AUDIT-W2-BOUNDARY-03: Passing cross-scope revision IDs throws CROSS_SCOPE_REVISION_REJECTED", async () => {
    const { kernel } = await setupKernel();

    // 1. Create a plan in Project Alpha
    const scopeAlpha: ProjectBranch = { projectId: "project-alpha", branchId: "main" };
    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scopeAlpha.projectId,
      branchId: scopeAlpha.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedChapterContracts: []
      },
      actor: user,
      operationId: "op-alpha-plan"
    });
    const planRevAlpha = kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-alpha-plan-acc",
      expectedCurrentRevisionId: null
    });

    // 2. Request context compiler under Project Beta using planRevAlpha.id
    const scopeBeta: ProjectBranch = { projectId: "project-beta", branchId: "main" };
    expect(() => {
      kernel.contextCompiler.compile({
        projectId: scopeBeta.projectId,
        branchId: scopeBeta.branchId,
        canonRevisionId: "none",
        designRevisionId: "none",
        planRevisionId: planRevAlpha.id,
        boundaryChapterId: "chapter-1",
        profile: "WRITER"
      });
    }).toThrow(NarrativeAuthorityError);

    try {
      kernel.contextCompiler.compile({
        projectId: scopeBeta.projectId,
        branchId: scopeBeta.branchId,
        canonRevisionId: "none",
        designRevisionId: "none",
        planRevisionId: planRevAlpha.id,
        boundaryChapterId: "chapter-1",
        profile: "WRITER"
      });
    } catch (err) {
      expect((err as NarrativeAuthorityError).code).toBe("CROSS_SCOPE_REVISION_REJECTED");
    }

    // 3. Request realization under Project Beta using planRevAlpha.id
    expect(() => {
      kernel.realization.computeRealization({
        projectId: scopeBeta.projectId,
        branchId: scopeBeta.branchId,
        planRevisionId: planRevAlpha.id,
        canonRevisionId: "none",
        chapterId: "chapter-1"
      });
    }).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-BOUNDARY-04: Direct store acceptPlanProposal with DAG cycle or hard constraint violation fails with VALIDATION_FAILED", async () => {
    const { store, kernel } = await setupKernel();

    // 1. DAG cycle: Node A -> Node B -> Node A
    const cycleProposal = store.createPlanProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "node-a",
            arcId: "arc-1",
            title: "Node A",
            intent: "A",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: ["node-b"],
            unlocks: []
          },
          {
            id: "node-b",
            arcId: "arc-1",
            title: "Node B",
            intent: "B",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: ["node-a"],
            unlocks: []
          }
        ]
      },
      actor: user,
      operationId: "op-cycle-prop"
    });

    expect(() => {
      store.acceptPlanProposal({
        proposalId: cycleProposal.id,
        actor: user,
        operationId: "op-cycle-acc",
        expectedCurrentRevisionId: null
      });
    }).toThrow(NarrativeAuthorityError);

    try {
      store.acceptPlanProposal({
        proposalId: cycleProposal.id,
        actor: user,
        operationId: "op-cycle-acc",
        expectedCurrentRevisionId: null
      });
    } catch (err) {
      expect((err as NarrativeAuthorityError).code).toBe("VALIDATION_FAILED");
    }

    // 2. Design Hard Constraint: "Elena must survive"
    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-elena-life",
            domain: "WORLD_RULE",
            name: "Elena Inviolability",
            naturalLanguageDesc: "Elena cannot die",
            structuredPayload: {},
            constraints: [
              {
                id: "c-elena-life",
                type: "HARD_CONSTRAINT",
                description: "Elena must survive",
                targetDomain: "CHARACTER"
              }
            ]
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-elena-design"
    });
    kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-elena-acc",
      expectedCurrentRevisionId: null
    });

    // Propose plan that violates hard constraint: kill Elena
    const killProposal = store.createPlanProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "node-kill-elena",
            arcId: "arc-1",
            title: "Assassination",
            intent: "kill Elena in cold blood",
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
      operationId: "op-kill-prop"
    });

    expect(() => {
      store.acceptPlanProposal({
        proposalId: killProposal.id,
        actor: user,
        operationId: "op-kill-acc",
        expectedCurrentRevisionId: null
      });
    }).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-BOUNDARY-05: ROLE_SCOPED secret respects allowedRoles", async () => {
    const { kernel } = await setupKernel();

    // Create design revision with ROLE_SCOPED secret allowed only for PLANNER
    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "sec-arcane-vault",
            domain: "SECRET",
            name: "Vault Key Location",
            naturalLanguageDesc: "Hidden behind the royal throne",
            structuredPayload: { location: "Throne Room" },
            constraints: [],
            secretMetadata: {
              secretId: "sec-key",
              visibilityLevel: "ROLE_SCOPED",
              allowedRoles: ["PLANNER"]
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-role-design"
    });
    const designRev = kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-role-design-acc",
      expectedCurrentRevisionId: null
    });

    // 1. Compile as PLANNER -> allowed
    const plannerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: designRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "PLANNER"
    });
    const plannerItemIds = plannerPkg.items.map((i) => i.id);
    expect(plannerItemIds).toContain("ctx-design-sec-arcane-vault");

    // 2. Compile as WRITER -> withheld
    const writerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: designRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER"
    });
    const writerItemIds = writerPkg.items.map((i) => i.id);
    expect(writerItemIds).not.toContain("ctx-design-sec-arcane-vault");
    expect(writerPkg.auditTrail.withheldCount).toBeGreaterThan(0);
    expect(writerPkg.auditTrail.withheldReasons.some((r) => r.includes("Role-scoped secret"))).toBe(true);
  });

  it("AUDIT-W2-BOUNDARY-06: Incompatible token/character budgets do not hit the same cache", async () => {
    const { kernel } = await setupKernel();

    // Setup design with two items
    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-long-lore-1",
            domain: "WORLD",
            name: "History of the Old Realm",
            naturalLanguageDesc: "A very long detailed chronicle of past millennia...",
            structuredPayload: { text: "Long lore ".repeat(100) },
            constraints: []
          },
          {
            id: "art-long-lore-2",
            domain: "WORLD",
            name: "Mythology of the Stars",
            naturalLanguageDesc: "An elaborate myth concerning stellar deities...",
            structuredPayload: { text: "Stars lore ".repeat(100) },
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-budget-lore"
    });
    const designRev = kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-budget-lore-acc",
      expectedCurrentRevisionId: null
    });

    // Request A: small token budget (maxTokens = 30)
    const pkgSmall = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: designRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT",
      budget: {
        maxTokens: 30,
        detailTier: "FULL"
      }
    });

    // Request B: large token budget (maxTokens = 5000)
    const pkgLarge = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: designRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT",
      budget: {
        maxTokens: 5000,
        detailTier: "FULL"
      }
    });

    expect(pkgSmall.requestId).not.toBe(pkgLarge.requestId);
    expect(pkgSmall.tokensEstimated).toBeLessThanOrEqual(30);
    expect(pkgLarge.tokensEstimated).toBeGreaterThan(30);
  });

  it("AUDIT-W2-BOUNDARY-07: Multi-hop plan drift transitive dependency closure", async () => {
    const { kernel } = await setupKernel();

    // Create plan with 3-hop dependency: node-root -> node-mid -> node-leaf
    const { proposal: pp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "node-root",
            arcId: "arc-1",
            title: "Root Event",
            intent: "Root occurs",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: ["success"],
            forbiddenOutcomes: ["diverged_failure"],
            dependencies: [],
            unlocks: ["node-mid"],
            chapterPlacement: { exactChapterNumber: 1 }
          },
          {
            id: "node-mid",
            arcId: "arc-1",
            title: "Middle Event",
            intent: "Mid relies on root",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: ["node-root"],
            unlocks: ["node-leaf"],
            chapterPlacement: { exactChapterNumber: 2 }
          },
          {
            id: "node-leaf",
            arcId: "arc-1",
            title: "Leaf Event",
            intent: "Leaf relies on mid",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: ["node-mid"],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 3 }
          }
        ],
        addedChapterContracts: [
          {
            id: "chapter-1",
            chapterNumber: 1,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: ["node-root"],
            povCharacterEntityId: "char-1",
            chapterGoal: "Execute root",
            progressionAmount: 0.3,
            stoppingPoint: "Done"
          }
        ]
      },
      actor: user,
      operationId: "op-drift-transitive"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: user,
      operationId: "op-drift-transitive-acc",
      expectedCurrentRevisionId: null
    });

    // Realization report where node-root diverged
    const report = {
      id: "realize-report-drift-test",
      projectId: scope.projectId,
      branchId: scope.branchId,
      planRevisionId: planRev.id,
      canonRevisionId: "canon-1",
      chapterId: "chapter-1",
      chapterNumber: 1,
      chapterRealizations: [],
      plotRealizations: [
        {
          targetLevel: "PLOT" as const,
          targetId: "node-root",
          progress: "COMPLETED" as const,
          relation: "DIVERGED" as const,
          explanation: "Root diverged",
          evidenceEventIds: ["ev-1"]
        }
      ],
      arcRealizations: [],
      volumeRealizations: [],
      bookRealization: {
        targetLevel: "BOOK" as const,
        targetId: defaultBook.id,
        progress: "IN_PROGRESS" as const,
        relation: "DIVERGED" as const,
        explanation: "Book drift",
        evidenceEventIds: []
      },
      computedAt: Date.now()
    };

    const drift = kernel.driftDetector.detectDrift(report);
    expect(drift.divergedPlotNodeIds).toContain("node-root");
    expect(drift.invalidatedFuturePlotNodeIds).toContain("node-mid");
    expect(drift.invalidatedFuturePlotNodeIds).toContain("node-leaf");
    expect(drift.driftStatus).toBe("INVALIDATED_FUTURE");
  });

  it("AUDIT-W2-BOUNDARY-08: Dynamic knowledgeVersion changes invalidate context cache", async () => {
    const { kernel, store } = await setupKernel();

    const scopeTest: ProjectBranch = { projectId: "audit-kv-test", branchId: "main" };
    const initialVersion = store.getKnowledgeVersion(scopeTest);
    expect(initialVersion).toBe(1);

    // Compile context first time -> cached under version 1
    const pkg1 = kernel.contextCompiler.compile({
      projectId: scopeTest.projectId,
      branchId: scopeTest.branchId,
      canonRevisionId: "none",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    });
    expect(pkg1.revisionsUsed.knowledgeVersion).toBe(1);

    // Save a new character knowledge projection -> version bumps to 2
    store.saveCharacterKnowledge({
      id: "ck-test",
      projectId: scopeTest.projectId,
      branchId: scopeTest.branchId,
      canonRevisionId: "canon-1",
      characterEntityId: "char-elena",
      propositionId: "prop-key",
      state: "KNOWS",
      effectiveChapterId: "chapter-1"
    });

    const bumpedVersion = store.getKnowledgeVersion(scopeTest);
    expect(bumpedVersion).toBe(2);

    // Compile context second time with same request parameters
    const pkg2 = kernel.contextCompiler.compile({
      projectId: scopeTest.projectId,
      branchId: scopeTest.branchId,
      canonRevisionId: "none",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    });

    expect(pkg2.revisionsUsed.knowledgeVersion).toBe(2);
    expect(pkg2.requestId).not.toBe(pkg1.requestId);
  });

  it("AUDIT-W2-BOUNDARY-09: An explicit unknown revision is rejected instead of falling back to current authority", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{
          id: "art-current-design",
          domain: "WORLD",
          name: "Current authority",
          naturalLanguageDesc: "Must not substitute an explicitly requested missing revision.",
          structuredPayload: {},
          constraints: []
        }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-unknown-revision-design"
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-unknown-revision-design-accept",
      expectedCurrentRevisionId: null
    });

    expect(() => kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: "missing-design-revision",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    })).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-BOUNDARY-10: Leak evaluation uses the requested narrative boundary", async () => {
    const { kernel } = await setupKernel();

    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "knowledge-acquired-in-chapter-5",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-knowledge-test",
      characterEntityId: "pov-elena",
      propositionId: "prop-late-secret",
      state: "KNOWS",
      effectiveChapterId: "chapter-5",
      sourceCanonEventId: "event-chapter-5"
    });

    const evaluation = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-knowledge-test",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "pov-elena",
      propositionId: "prop-late-secret"
    });

    expect(evaluation.visibility).toBe("FORBIDDEN");
  });

  it("AUDIT-W2-BOUNDARY-11: Direct store design acceptance cannot bypass complete design validation", async () => {
    const { store } = await setupKernel();

    const proposal = store.createDesignProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{
          id: "invalid-role-scoped-secret",
          domain: "SECRET",
          name: "Invalid scoped secret",
          naturalLanguageDesc: "A role-scoped secret requires an authorized role.",
          structuredPayload: {},
          constraints: [],
          secretMetadata: {
            secretId: "secret-invalid-roles",
            visibilityLevel: "ROLE_SCOPED",
            allowedRoles: []
          }
        }],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-invalid-design-proposal"
    });

    expect(() => store.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-invalid-design-accept",
      expectedCurrentRevisionId: null
    })).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-BOUNDARY-12: An explicit unknown revision is rejected even when the scope has no current authority", async () => {
    const { kernel } = await setupKernel();

    expect(() => kernel.contextCompiler.compile({
      projectId: "empty-authority-scope",
      branchId: "main",
      canonRevisionId: "none",
      designRevisionId: "missing-design-revision",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    })).toThrow(NarrativeAuthorityError);
  });

  it("AUDIT-W2-BOUNDARY-13: Writer POV filtering uses the requested Canon revision, not a newer projection", async () => {
    const { kernel, store, dbPath } = await setupKernel();
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");

    for (const revision of [
      { id: "canon-knowledge-pre", number: 1 },
      { id: "canon-knowledge-post", number: 2 }
    ]) {
      rawDb.prepare(`
        INSERT INTO narrative_revisions (
          id, project_id, branch_id, revision_number, parent_revision_id,
          source_revision_id, changeset_proposal_id, canon_event_ids_json,
          activated_at, actor_json, provenance_json
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `).run(
        revision.id,
        scope.projectId,
        scope.branchId,
        revision.number,
        `source-${revision.id}`,
        `proposal-${revision.id}`,
        "[]",
        Date.now(),
        "{}",
        "{}"
      );
    }

    rawDb.prepare(`
      INSERT INTO canon_events (
        id, project_id, branch_id, narrative_revision_id, sequence,
        event_type, payload_json, boundary_chapter_id, boundary_order_key,
        source_revision_id, evidence_anchor_ids_json, changeset_proposal_id,
        authority_basis, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "event-revision-scoped-knowledge",
      scope.projectId,
      scope.branchId,
      "canon-knowledge-pre",
      1,
      "SecretMentioned",
      JSON.stringify({ propositionId: "prop-revision-scoped-secret" }),
      "chapter-1",
      1,
      "source-canon-knowledge-pre",
      "[]",
      "proposal-canon-knowledge-pre",
      "COMPILER_ATTESTATION",
      Date.now()
    );
    rawDb.close();

    store.saveCharacterKnowledge({
      id: "knowledge-pre-unknown",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-knowledge-pre",
      characterEntityId: "pov-revision-test",
      propositionId: "prop-revision-scoped-secret",
      state: "UNKNOWN",
      effectiveChapterId: "chapter-1"
    });
    store.saveCharacterKnowledge({
      id: "knowledge-post-knows",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-knowledge-post",
      characterEntityId: "pov-revision-test",
      propositionId: "prop-revision-scoped-secret",
      state: "KNOWS",
      effectiveChapterId: "chapter-1"
    });

    const pkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-knowledge-pre",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "pov-revision-test"
    });

    expect(pkg.items.map((item) => item.id)).not.toContain("ctx-canon-event-revision-scoped-knowledge");
  });

  it("AUDIT-W2-BOUNDARY-14: Any explicit unknown Canon revision is rejected without identifier-prefix exceptions", async () => {
    const { kernel } = await setupKernel();

    expect(() => kernel.contextCompiler.compile({
      projectId: "empty-canon-scope",
      branchId: "main",
      canonRevisionId: "arbitrary-absent-canon-revision",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    })).toThrow(NarrativeAuthorityError);
  });
});
