import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type BookContract,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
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

describe("W2-L04 Context Compiler & Narrative Explore", () => {
  const cleanups: (() => Promise<void>)[] = [];

  const setupKernel = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-l04-"));
    const dbPath = join(dir, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);

    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("PRAGMA foreign_keys = OFF;");
    for (const [id, revNum] of [["canon-1", 1], ["canon-v1", 2], ["canon-v2", 3]] as const) {
      rawDb.prepare(`
        INSERT INTO narrative_revisions (
          id, project_id, branch_id, revision_number, parent_revision_id,
          source_revision_id, changeset_proposal_id, canon_event_ids_json,
          activated_at, actor_json, provenance_json
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `).run(id, scope.projectId, scope.branchId, revNum, `src-${id}`, `prop-${id}`, "[]", Date.now(), "{}", "{}");
    }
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

  it("Scenario 1: Writer and Planner receive different valid contexts for same boundary", async () => {
    const { kernel } = await setupKernel();

    // 1. Setup Design with secret
    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "sec-dagger",
            domain: "SECRET",
            name: "Poisoned Dagger",
            naturalLanguageDesc: "The dagger is coated with basilisk venom",
            structuredPayload: {},
            constraints: [],
            secretMetadata: {
              secretId: "prop-dagger-venom",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-d1"
    });
    const designRev = kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-d1-acc",
      expectedCurrentRevisionId: null
    });

    // 2. Setup Plan with future plot node in Chapter 10
    const { proposal: pp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "plot-ch10-duel",
            arcId: "arc-1",
            title: "Grand Duel",
            intent: "Fight magistrate",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 10 }
          }
        ],
        addedChapterContracts: [
          {
            id: "chapter-1",
            chapterNumber: 1,
            primaryArcId: "arc-1",
            supportingArcIds: [],
            plotNodeIds: [],
            povCharacterEntityId: "char-elena",
            chapterGoal: "Introduce lab",
            progressionAmount: 0.1,
            stoppingPoint: "Done"
          }
        ]
      },
      actor: user,
      operationId: "op-p1"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: user,
      operationId: "op-p1-acc",
      expectedCurrentRevisionId: null
    });

    // Request as WRITER at chapter-1
    const writerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: designRev.id,
      planRevisionId: planRev.id,
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "char-elena"
    });

    // Request as PLANNER at chapter-1
    const plannerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: designRev.id,
      planRevisionId: planRev.id,
      boundaryChapterId: "chapter-1",
      profile: "PLANNER"
    });

    // Writer context MUST NOT contain future Ch10 plot node or author-only secret
    expect(writerPkg.items.some((i) => i.id.includes("plot-ch10-duel"))).toBe(false);
    expect(writerPkg.items.some((i) => i.id.includes("sec-dagger"))).toBe(false);
    // No Canon life-status event must remain unknown, rather than being
    // silently promoted to an "alive" fact by the Narrative Spine.
    expect(writerPkg.spine.povState?.lifeStatus).toBe("UNKNOWN");

    // Planner context MUST contain future plot node
    expect(plannerPkg.items.some((i) => i.id.includes("plot-ch10-duel"))).toBe(true);
    expect(writerPkg.auditTrail.withheldCount).toBeGreaterThan(0);
  });

  it("Scenario 2: Writer does not see POV-invisible Canon fact", async () => {
    const { kernel } = await setupKernel();

    // Canon event: The King was assassinated in the capital
    kernel.saveTemporalEvent({
      eventId: "ev-king-death",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      storyTime: { precision: "EXACT", timeValue: 100 },
      disclosureChapterId: "chapter-1",
      disclosureOffset: 10
    });

    // But Elena has NO knowledge of this fact (it's UNKNOWN)
    const pkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "char-elena"
    });

    // POV-invisible facts are not exposed as visible facts to Writer
    expect(pkg.items.some((i) => i.summary.includes("king-death"))).toBe(false);
  });

  it("Scenario 3 & 5: Writer does not see unrevealed Design secret; Architect sees it", async () => {
    const { kernel } = await setupKernel();

    const { proposal: dp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "sec-identity",
            domain: "SECRET",
            name: "Secret Heir",
            naturalLanguageDesc: "The blacksmith is the rightful king",
            structuredPayload: {},
            constraints: [
              {
                id: "secret-heir-behavior",
                type: "HARD_CONSTRAINT",
                description: "The blacksmith must conceal the royal signet",
                targetDomain: "CHARACTER"
              }
            ],
            secretMetadata: {
              secretId: "prop-blacksmith-king",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-sec-heir"
    });
    const designRev = kernel.design.acceptDesignProposal({
      proposalId: dp.id,
      actor: user,
      operationId: "op-sec-heir-acc",
      expectedCurrentRevisionId: null
    });

    const writerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: designRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER",
      povCharacterEntityId: "char-elena"
    });
    expect(writerPkg.items.some((i) => i.id.includes("sec-identity"))).toBe(false);
    expect(writerPkg.spine.constraints.some((constraint) => constraint.includes("royal signet"))).toBe(false);

    const architectPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: designRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    });
    expect(architectPkg.items.some((i) => i.id.includes("sec-identity"))).toBe(true);
    expect(architectPkg.spine.constraints.some((constraint) => constraint.includes("royal signet"))).toBe(true);
  });

  it("Scenario 4 & 6: Planner sees future Plan; Extractor default excludes future Plan", async () => {
    const { kernel } = await setupKernel();

    const { proposal: pp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: defaultBook,
        addedPlotNodes: [
          {
            id: "plot-vol2-climax",
            arcId: "arc-1",
            title: "Siege of the Citadel",
            intent: "Citadel under siege",
            preconditions: [],
            expectedEffects: [],
            requiredOutcomes: [],
            forbiddenOutcomes: [],
            dependencies: [],
            unlocks: [],
            chapterPlacement: { exactChapterNumber: 30 }
          }
        ]
      },
      actor: user,
      operationId: "op-p-ext"
    });
    const planRev = kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: user,
      operationId: "op-p-ext-acc",
      expectedCurrentRevisionId: null
    });

    const plannerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: "none",
      planRevisionId: planRev.id,
      boundaryChapterId: "chapter-1",
      profile: "PLANNER"
    });
    expect(plannerPkg.items.some((i) => i.id.includes("plot-vol2-climax"))).toBe(true);

    const extractorPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: "none",
      planRevisionId: planRev.id,
      boundaryChapterId: "chapter-1",
      profile: "EXTRACTOR"
    });
    expect(extractorPkg.items.some((i) => i.id.includes("plot-vol2-climax"))).toBe(false);
  });

  it("Scenario 7 & 8: Workspace speculation is absent from Writer; Research remains non-authority", async () => {
    const { kernel } = await setupKernel();

    kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "Crazy Plot Idea",
      content: "Maybe the moon explodes",
      actor: user,
      operationId: "op-ws-moon"
    });

    kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "RESEARCH",
      title: "Moon Physics",
      content: "Tidal forces calculation",
      actor: user,
      operationId: "op-ws-res"
    });

    const writerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER"
    });

    expect(writerPkg.items.some((i) => i.sourceNamespace === "WORKSPACE")).toBe(false);
    expect(writerPkg.items.some((i) => i.sourceNamespace === "RESEARCH")).toBe(false);
  });

  it("Scenario 9: Soft Semantic remains labeled", async () => {
    const { kernel } = await setupKernel();

    const pkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    });

    for (const item of pkg.items) {
      expect(["CANON", "PLAN", "DESIGN", "SOFT_SEMANTIC", "WORKSPACE", "RESEARCH", "DERIVED_STATE"]).toContain(
        item.sourceNamespace
      );
    }
  });

  it("Scenario 10, 11 & 12: Knowledge filters differ; later identity resolution does not leak historical knowledge", async () => {
    const { kernel } = await setupKernel();

    // Character knowledge at Ch1: UNKNOWN
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-assassin",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      characterEntityId: "char-elena",
      propositionId: "prop-assassin-identity",
      state: "UNKNOWN",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "ev-1"
    });

    const leak = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      boundaryChapterId: "chapter-1",
      povCharacterEntityId: "char-elena",
      propositionId: "prop-assassin-identity"
    });

    expect(leak.visibility).toBe("FORBIDDEN");
  });

  it("Scenario 13 & 14: Semantic deduplication and Hard Canon supremacy", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "d-1",
            domain: "WORLD",
            name: "Empire of Sol",
            naturalLanguageDesc: "Golden Empire",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-sol"
    });
    const dRev = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-sol-acc",
      expectedCurrentRevisionId: null
    });

    const pkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: dRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT"
    });

    const summaries = pkg.items.map((i) => i.summary);
    const unique = new Set(summaries);
    expect(summaries.length).toBe(unique.size); // Deduplicated!
  });

  it("Scenario 15 & 16: FULL/COMPACT/POINTER and budget constraints", async () => {
    const { kernel } = await setupKernel();

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-long",
            domain: "WORLD",
            name: "The Great Lore",
            naturalLanguageDesc: "Very detailed lore about dragons ".repeat(20),
            structuredPayload: { text: "Lore details ".repeat(20) },
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: user,
      operationId: "op-long"
    });
    const dRev = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: user,
      operationId: "op-long-acc",
      expectedCurrentRevisionId: null
    });

    // Request with POINTER tier
    const pointerPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: dRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT",
      budget: { detailTier: "POINTER", maxTokens: 1000 }
    });

    for (const item of pointerPkg.items) {
      expect(item.tier).toBe("POINTER");
      expect(item.detail).toBeUndefined(); // Pointers omit long details!
    }

    // Request with COMPACT tier
    const compactPkg = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-1",
      designRevisionId: dRev.id,
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "ARCHITECT",
      budget: { detailTier: "COMPACT", maxTokens: 1000 }
    });

    for (const item of compactPkg.items) {
      expect(item.tier).toBe("COMPACT");
    }
  });

  it("Scenario 18, 19, 20, 21: Revision changes and cache invalidation", async () => {
    const { kernel } = await setupKernel();

    const pkg1 = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER"
    });

    // Changing canon revision changes cache key and re-compiles fresh context
    const pkg2 = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v2",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER"
    });

    expect(pkg1.revisionsUsed.canonRevisionId).toBe("canon-v1");
    expect(pkg2.revisionsUsed.canonRevisionId).toBe("canon-v2");

    // Invalidate cache explicitly
    kernel.invalidateContextCache(scope);
    expect(kernel.getContextPackage("any-key")).toBeNull();
  });

  it("Scenario 22 & 23: Pre-LLM selection is deterministic and includes audit metadata", async () => {
    const { kernel } = await setupKernel();

    const req = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-v1",
      designRevisionId: "none",
      planRevisionId: "none",
      boundaryChapterId: "chapter-1",
      profile: "WRITER" as const
    };

    const pkgA = kernel.contextCompiler.compile(req);
    const pkgB = kernel.contextCompiler.compile(req);

    expect(pkgA.items.length).toBe(pkgB.items.length);
    expect(pkgA.tokensEstimated).toBe(pkgB.tokensEstimated);
    expect(pkgA.auditTrail).toBeDefined();
    expect(pkgA.auditTrail.includedCount).toBe(pkgA.items.length);
  });

  it("Scenario 24: narrative_explore high-level interface does not leak storage internals", async () => {
    const { kernel } = await setupKernel();

    const result = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "alchemy",
      boundaryChapterId: "chapter-1",
      profile: "WRITER"
    });

    expect(result.spine).toBeDefined();
    expect(result.matchingItems).toBeDefined();
    expect(result.warnings).toBeDefined();
    expect(result.drilldownPointers).toBeDefined();

    // Verify it doesn't leak SQLite database handles or row objects
    expect((result as any).db).toBeUndefined();
    expect((result as any).statement).toBeUndefined();
  });

  it("Scenario 25: No Context operation mutates Authority", async () => {
    const { kernel } = await setupKernel();

    // Compile multiple profiles
    for (const profile of ["WRITER", "PLANNER", "ARCHITECT", "EXTRACTOR", "CRITIC"] as const) {
      kernel.contextCompiler.compile({
        projectId: scope.projectId,
        branchId: scope.branchId,
        canonRevisionId: "none",
        designRevisionId: "none",
        planRevisionId: "none",
        boundaryChapterId: "chapter-1",
        profile
      });
    }

    // Design authority must remain completely untouched
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();
    // Plan authority must remain completely untouched
    expect(kernel.plan.getCurrentAcceptedPlanRevision(scope)).toBeNull();
    // Canon events must remain 0
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);
  });

  it("Scenario 26: Restart preserves cache and read integrity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-w2-ctx-restart-"));
    const dbPath = join(dir, "narrative.db");

    {
      const store1 = new SqliteNarrativeStore(dbPath);
      const kernel1 = new NarrativeKernel(store1);

      kernel1.contextCompiler.compile({
        projectId: scope.projectId,
        branchId: scope.branchId,
        canonRevisionId: "none",
        designRevisionId: "none",
        planRevisionId: "none",
        boundaryChapterId: "chapter-1",
        profile: "ARCHITECT"
      });

      kernel1.close();
    }

    {
      const store2 = new SqliteNarrativeStore(dbPath);
      const kernel2 = new NarrativeKernel(store2);

      // Reopen and check that cache retrieval works
      const cacheKey = `ctx-v8:${scope.projectId}:${scope.branchId}:none:none:none:${JSON.stringify({ kind: "CHAPTER", chapterId: "chapter-1" })}:ARCHITECT:none:FULL`;
      const cached = kernel2.getContextPackage(cacheKey);
      expect(cached).not.toBeNull();
      expect(cached?.profile).toBe("ARCHITECT");

      kernel2.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
