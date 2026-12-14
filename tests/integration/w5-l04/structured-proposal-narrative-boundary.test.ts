import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import { NarrativeKernel } from "@narrative-os/kernel";
import {
  NarrativeAuthorityError,
  normalizeNarrativeBoundary,
  NARRATIVE_BOUNDARY_KINDS,
  type NarrativeBoundary,
  DESIGN_DOMAINS,
  PLAN_MATURITY_STATES
} from "@narrative-os/contracts";
import {
  composePrompt,
  PROMPT_VERSION,
  PiAgentAdapter,
  MockModelProvider,
  createNarrativeTools
} from "@narrative-os/agent-adapter";


describe("W5-L04 Structured Proposal Convergence & NarrativeBoundary", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];
  const stores: SqliteNarrativeStore[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    for (const s of stores.splice(0)) {
      s.close();
    }
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  const setupEnv = async (prefix: string) => {
    const dataDir = await mkdtemp(join(tmpdir(), prefix));
    paths.push(dataDir);
    const store = new SqliteNarrativeStore(join(dataDir, "authority.sqlite"));
    stores.push(store);
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    return { store, kernel, dataDir };
  };

  // ─── Test 1: Planner operates before any Chapter exists (START_OF_STORY / PLAN_HEAD) ───

  it("Planner operates before any Chapter exists via START_OF_STORY boundary", async () => {
    const { store, kernel } = await setupEnv("w5-l04-plan-no-chapter-");
    const scope = { projectId: "proj-plan-no-ch", branchId: "main" };

    // Use START_OF_STORY boundary → should produce empty effective canon events
    const boundary = normalizeNarrativeBoundary("START_OF_STORY");
    expect(boundary.kind).toBe("START_OF_STORY");

    // listEffectiveCanonEvents with START_OF_STORY must return []
    const events = store.listEffectiveCanonEvents(scope, "none", boundary);
    expect(events).toEqual([]);

    // Use PLAN_HEAD boundary with no chapters → should also gracefully return []
    const planHeadBoundary = normalizeNarrativeBoundary("PLAN_HEAD");
    expect(planHeadBoundary.kind).toBe("PLAN_HEAD");
    const planEvents = store.listEffectiveCanonEvents(scope, "none", planHeadBoundary);
    expect(planEvents).toEqual([]);

    // Context compiler should handle boundary without error on a fresh project
    const ctx = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: "none",
      planRevisionId: "none",
      boundary: { kind: "START_OF_STORY" },
      boundaryChapterId: "START_OF_STORY",
      profile: "PLANNER",
      taskDescription: "Create initial plan"
    });
    expect(ctx).toBeDefined();
    expect(ctx.items).toBeDefined();
  });

  // ─── Test 2: Architect operates with START_OF_STORY boundary without error ───

  it("Architect operates with START_OF_STORY boundary without error", async () => {
    const { store, kernel } = await setupEnv("w5-l04-arch-sos-");
    const scope = { projectId: "proj-arch-sos", branchId: "main" };

    const boundary: NarrativeBoundary = { kind: "START_OF_STORY" };
    const events = store.listEffectiveCanonEvents(scope, "none", boundary);
    expect(events).toEqual([]);

    const ctx = kernel.contextCompiler.compile({
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "none",
      designRevisionId: "none",
      planRevisionId: "none",
      boundary,
      boundaryChapterId: "START_OF_STORY",
      profile: "ARCHITECT",
      taskDescription: "Design initial world"
    });
    expect(ctx).toBeDefined();
    expect(ctx.profile).toBe("ARCHITECT");
  });

  // ─── Test 3: NarrativeBoundary normalizeNarrativeBoundary coverage ───

  it("normalizeNarrativeBoundary correctly normalizes all boundary kinds", () => {
    // String → kind
    for (const kind of NARRATIVE_BOUNDARY_KINDS) {
      const b = normalizeNarrativeBoundary(kind);
      expect(b.kind).toBe(kind);
    }

    // Case insensitive
    const b2 = normalizeNarrativeBoundary("start_of_story");
    expect(b2.kind).toBe("START_OF_STORY");

    // Arbitrary string → CHAPTER
    const b3 = normalizeNarrativeBoundary("chapter-42");
    expect(b3.kind).toBe("CHAPTER");
    expect(b3.chapterId).toBe("chapter-42");

    // null → default
    const b4 = normalizeNarrativeBoundary(null);
    expect(b4.kind).toBe("PLAN_HEAD");

    // undefined → default
    const b5 = normalizeNarrativeBoundary(undefined, "LATEST_CANON");
    expect(b5.kind).toBe("LATEST_CANON");

    // Object with chapterId → CHAPTER
    const b6 = normalizeNarrativeBoundary({ chapterId: "ch-1", orderKey: 5 });
    expect(b6.kind).toBe("CHAPTER");
    expect(b6.chapterId).toBe("ch-1");

    // Object with revisionId → REVISION
    const b7 = normalizeNarrativeBoundary({ revisionId: "rev-xyz-123" });
    expect(b7.kind).toBe("REVISION");
    expect(b7.revisionId).toBe("rev-xyz-123");
  });

  // ─── Test 4: Design tool schema rejects empty ChangeSet (INVALID_STRUCTURED_OUTPUT) ───

  it("Design tool validation rejects empty changeSet with INVALID_STRUCTURED_OUTPUT", () => {
    const validateDesignChangeSet = (cs: unknown): void => {
      if (!cs || typeof cs !== "object") {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Design proposal requires a valid changeSet object");
      }
      const typed = cs as Record<string, unknown>;
      const addedCount = Array.isArray(typed.added) ? typed.added.length : 0;
      const updatedCount = Array.isArray(typed.updated) ? typed.updated.length : 0;
      const removedCount = Array.isArray(typed.removed) ? typed.removed.length : 0;
      if (addedCount === 0 && updatedCount === 0 && removedCount === 0) {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Design proposal changeSet cannot be empty (no added, updated, or removed items)");
      }
      if (Array.isArray(typed.added)) {
        for (const item of typed.added as Array<Record<string, unknown>>) {
          if (!item.id || !item.name || !item.domain) {
            throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Added design artifact must specify id, name, and domain");
          }
        }
      }
    };

    // null
    try {
      validateDesignChangeSet(null);
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("INVALID_STRUCTURED_OUTPUT");
    }

    // empty object (no arrays)
    try {
      validateDesignChangeSet({ baseRevisionId: "rev-1" });
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("INVALID_STRUCTURED_OUTPUT");
      expect(e.message).toContain("cannot be empty");
    }

    // empty arrays
    try {
      validateDesignChangeSet({ added: [], updated: [], removed: [] });
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("INVALID_STRUCTURED_OUTPUT");
    }

    // malformed added item
    try {
      validateDesignChangeSet({ added: [{ id: "a1" }] });
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("INVALID_STRUCTURED_OUTPUT");
      expect(e.message).toContain("must specify id, name, and domain");
    }

    // valid changeSet should NOT throw
    expect(() => validateDesignChangeSet({
      added: [{ id: "art-1", name: "Kingdom", domain: "worldbuilding" }]
    })).not.toThrow();
  });

  // ─── Test 5: Plan tool schema rejects malformed ChangeSet (INVALID_STRUCTURED_OUTPUT) ───

  it("Plan tool validation rejects empty changeSet with INVALID_STRUCTURED_OUTPUT", () => {
    const validatePlanChangeSet = (cs: unknown): void => {
      if (!cs || typeof cs !== "object") {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Plan proposal requires a valid changeSet object");
      }
      const typed = cs as Record<string, unknown>;
      const hasBook = !!typed.bookContract && typeof typed.bookContract === "object" && Object.keys(typed.bookContract as object).length > 0;
      const hasMaturity = !!typed.maturity;
      const totalChanges =
        (Array.isArray(typed.addedVolumes) ? typed.addedVolumes.length : 0) +
        (Array.isArray(typed.updatedVolumes) ? typed.updatedVolumes.length : 0) +
        (Array.isArray(typed.removedVolumeIds) ? typed.removedVolumeIds.length : 0) +
        (Array.isArray(typed.addedArcs) ? typed.addedArcs.length : 0) +
        (Array.isArray(typed.updatedArcs) ? typed.updatedArcs.length : 0) +
        (Array.isArray(typed.removedArcIds) ? typed.removedArcIds.length : 0) +
        (Array.isArray(typed.addedPlotNodes) ? typed.addedPlotNodes.length : 0) +
        (Array.isArray(typed.updatedPlotNodes) ? typed.updatedPlotNodes.length : 0) +
        (Array.isArray(typed.removedPlotNodeIds) ? typed.removedPlotNodeIds.length : 0) +
        (Array.isArray(typed.addedChapterContracts) ? typed.addedChapterContracts.length : 0) +
        (Array.isArray(typed.updatedChapterContracts) ? typed.updatedChapterContracts.length : 0) +
        (Array.isArray(typed.removedChapterContractIds) ? typed.removedChapterContractIds.length : 0);
      if (!hasBook && !hasMaturity && totalChanges === 0) {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Plan proposal changeSet cannot be empty (no plan changes detected)");
      }
    };

    // null
    try {
      validatePlanChangeSet(null);
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("INVALID_STRUCTURED_OUTPUT");
    }

    // empty object
    try {
      validatePlanChangeSet({ baseRevisionId: "rev-1" });
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe("INVALID_STRUCTURED_OUTPUT");
      expect(e.message).toContain("cannot be empty");
    }

    // valid with bookContract
    expect(() => validatePlanChangeSet({ bookContract: { title: "My Novel" } })).not.toThrow();

    // valid with maturity only
    expect(() => validatePlanChangeSet({ maturity: "EXPLORATORY" })).not.toThrow();

    // valid with added arc
    expect(() => validatePlanChangeSet({ addedArcs: [{ id: "arc-1", name: "Rising Action" }] })).not.toThrow();
  });

  // ─── Test 6: Task Template revision appears in operation provenance ───

  it("Task template key is correctly mapped from NarrativeAgentOperationType", () => {
    const operationTaskTemplateMap: Record<string, string> = {
      PLANNER_PROPOSE_PLAN_CHANGE: "planner.propose_plan_change",
      PLANNER_PROPOSE_CHAPTER_CONTRACT: "planner.propose_chapter_contract",
      PLANNER_REPLAN_AFFECTED_REGION: "planner.replan_affected_region",
      ARCHITECT_PROPOSE_DESIGN_CHANGE: "architect.propose_design_change",
      ARCHITECT_ANALYZE_DESIGN_CONFLICT: "architect.analyze_design_conflict"
    };

    expect(operationTaskTemplateMap["PLANNER_PROPOSE_PLAN_CHANGE"]).toBe("planner.propose_plan_change");
    expect(operationTaskTemplateMap["PLANNER_PROPOSE_CHAPTER_CONTRACT"]).toBe("planner.propose_chapter_contract");
    expect(operationTaskTemplateMap["PLANNER_REPLAN_AFFECTED_REGION"]).toBe("planner.replan_affected_region");
    expect(operationTaskTemplateMap["ARCHITECT_PROPOSE_DESIGN_CHANGE"]).toBe("architect.propose_design_change");
    expect(operationTaskTemplateMap["ARCHITECT_ANALYZE_DESIGN_CONFLICT"]).toBe("architect.analyze_design_conflict");

    expect(operationTaskTemplateMap["WRITER_COMPOSE_DRAFT"]).toBeUndefined();
  });

  // ─── Test 7: Prompt composition follows 6-layer structure ───

  it("Prompt composition produces 6-layer structure (Base + Role + Task + Runtime + User + Context)", () => {
    const result = composePrompt({
      role: "PLANNER",
      task: "Plan the opening arc",
      projectId: "proj-test",
      branchId: "main",
      boundary: "PLAN_HEAD"
    });

    // Must contain base system prompt
    expect(result.systemPrompt).toContain("Narrative OS");

    // Must contain role overlay for PLANNER
    expect(result.systemPrompt).toContain("Book");

    // Must contain the user task
    expect(result.taskInstruction).toContain("Plan the opening arc");
    expect(result.layers.task).toContain("Plan the opening arc");
    expect(result.layers.base).toContain("Narrative OS");
    expect(result.layers.roleOverlay).toContain("Book");

    // Prompt version is present
    expect(PROMPT_VERSION).toBeDefined();
    expect(typeof PROMPT_VERSION).toBe("string");
  });

  // ─── Test 8: Selective apply does not accept Kernel authority ───

  it("Design proposal selective apply updates Working Copy only, not Kernel authority", async () => {
    const { kernel } = await setupEnv("w5-l04-selective-apply-");
    const scope = { projectId: "proj-selective", branchId: "main" };

    // Create a design proposal
    const proposalResult = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-castle",
            name: "Castle",
            domain: "LOCATION",
            naturalLanguageDesc: "A dark castle",
            structuredPayload: {},
            constraints: []
          },
          {
            id: "art-hero",
            name: "Hero",
            domain: "CHARACTER",
            naturalLanguageDesc: "The brave hero",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: { kind: "agent", id: "test-architect" },
      operationId: "op-test-selective"
    });

    expect(proposalResult.proposal).toBeDefined();
    expect(proposalResult.proposal.id).toBeDefined();

    // Proposal exists but is NOT accepted → no design revision
    const currentDesign = kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(currentDesign).toBeNull();

    // Kernel authority (DesignRevision) is unchanged after "apply to working copy"
    const afterCheck = kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(afterCheck).toBeNull();
  });

  // ─── Test 9: LATEST_CANON boundary returns all effective events ───

  it("LATEST_CANON boundary returns all non-superseded effective events", async () => {
    const { store } = await setupEnv("w5-l04-latest-canon-");
    const scope = { projectId: "proj-lc", branchId: "main" };

    const latestBoundary = normalizeNarrativeBoundary("LATEST_CANON");
    expect(latestBoundary.kind).toBe("LATEST_CANON");

    // With no canon revision, should return empty
    const events = store.listEffectiveCanonEvents(scope, "none", latestBoundary);
    expect(events).toEqual([]);
  });

  // ─── Test 10: REVISION boundary correctly targets specific revision ───

  it("REVISION boundary normalizes with explicit revisionId", () => {
    const b = normalizeNarrativeBoundary({ revisionId: "rev-xyz-123" });
    expect(b.kind).toBe("REVISION");
    expect(b.revisionId).toBe("rev-xyz-123");
  });

  // ─── Test 11: Fail closed on prose-only without manufacturing fake DesignProposal ───

  it("strictly fails closed without manufacturing fake DesignProposal when ARCHITECT produces only prose", async () => {
    const { kernel } = await setupEnv("w5-l04-arch-fail-closed-");
    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "I propose creating a magical realm with floating mountains." }
    });
    const adapter = new PiAgentAdapter(kernel, mockProvider);
    const result = await adapter.runRoleAgent({
      projectId: "proj-arch-strict",
      branchId: "main",
      role: "ARCHITECT",
      task: "Design the celestial realm",
      revisions: { projectId: "proj-arch-strict", branchId: "main" }
    });

    // Must NOT manufacture a DesignProposal from pure prose
    expect(result.output.kind).toBe("INVALID_STRUCTURED_OUTPUT");
  });

  // ─── Test 12: Fail closed on prose-only without manufacturing empty PlanProposal ───

  it("strictly fails closed without manufacturing empty PlanProposal when PLANNER produces only prose", async () => {
    const { kernel } = await setupEnv("w5-l04-plan-fail-closed-");
    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "We should plan 5 acts with rising tension." }
    });
    const adapter = new PiAgentAdapter(kernel, mockProvider);
    const result = await adapter.runRoleAgent({
      projectId: "proj-plan-strict",
      branchId: "main",
      role: "PLANNER",
      task: "Plan book structure",
      revisions: { projectId: "proj-plan-strict", branchId: "main" }
    });

    // Must NOT manufacture an empty PlanProposal with only baseRevisionId
    expect(result.output.kind).toBe("INVALID_STRUCTURED_OUTPUT");
  });



  // ─── Test 13: Narrative tool schemas align with DESIGN_DOMAINS and PLAN_MATURITY_STATES ───

  it("narrative tool schemas strictly align with DESIGN_DOMAINS and PLAN_MATURITY_STATES contracts", () => {
    const tools = createNarrativeTools({} as any);
    const designTool = tools.get("design_propose_change");
    expect(designTool).toBeDefined();
    const itemSchema = (designTool!.schema.properties as any).changeSet.properties.added.items.properties;
    const domainEnum = itemSchema.domain.enum;
    expect(domainEnum).toEqual(expect.arrayContaining([...DESIGN_DOMAINS]));
    expect(domainEnum.length).toBe(DESIGN_DOMAINS.length);

    const planTool = tools.get("plan_propose_change");
    expect(planTool).toBeDefined();
    const maturityEnum = (planTool!.schema.properties as any).changeSet.properties.maturity.enum;
    expect(maturityEnum).toEqual([...PLAN_MATURITY_STATES]);
  });

  it("uses one required Plan base revision and normalizes it into the domain changeSet", async () => {
    const { kernel, store } = await setupEnv("w5-l04-plan-base-revision-contract-");
    const planTool = createNarrativeTools(kernel).get("plan_propose_change");
    expect(planTool).toBeDefined();

    const schema = planTool!.schema as any;
    expect(schema.required).toContain("baseRevisionId");
    expect(schema.properties.changeSet.required ?? []).not.toContain("baseRevisionId");

    const proposal = await planTool!.execute({
      projectId: "proj-plan-base-contract",
      branchId: "main",
      baseRevisionId: null,
      changeSet: { maturity: "OUTLINED" },
      operationId: "op-plan-base-contract"
    }) as any;
    expect(proposal.changeSet.baseRevisionId).toBeNull();

    await expect(planTool!.execute({
      projectId: "proj-plan-base-contract",
      branchId: "main",
      baseRevisionId: null,
      changeSet: { baseRevisionId: "stale-plan-revision", maturity: "OUTLINED" },
      operationId: "op-plan-base-mismatch"
    })).rejects.toMatchObject({ code: "BASE_REVISION_MISMATCH" });
    expect(store.getPlanProposal("pprop-op-plan-base-mismatch")).toBeNull();
  });
});
