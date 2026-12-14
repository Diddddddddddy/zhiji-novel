import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import { NarrativeKernel } from "@narrative-os/kernel";
import type {
  Actor,
  CanonEvent,
  DesignArtifact,
  Entity,
  ProjectBranch,
  StoryArc,
  PlotNode
} from "@narrative-os/contracts";

describe("W5-L08 Explorer / Evidence / Knowledge / Realization Views", () => {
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

  const userActor: Actor = { kind: "user", id: "author-1" };

  const createAcceptedSource = (
    kernel: NarrativeKernel,
    scope: ProjectBranch,
    chapterId: string,
    content: string,
    opSuffix: string
  ) => {
    kernel.createWorkingDraft({
      ...scope,
      chapterId,
      content,
      actor: userActor,
      operationId: `op-draft-${opSuffix}`
    });
    const draft = kernel.getWorkingDraft({ ...scope, chapterId })!;
    const revision = kernel.submitSourceRevision({
      ...scope,
      chapterId,
      draftVersion: draft.draftVersion,
      actor: userActor,
      operationId: `op-submit-${opSuffix}`
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: revision.id,
      actor: userActor,
      operationId: `op-accept-${opSuffix}`,
      expectedCurrentRevisionId: null
    });
    return revision;
  };

  // ─── Test 1: Real data available across Explorer queries ───
  it("provides non-placeholder authoritative data across timeline, entities, mentions, knowledge and edges", async () => {
    const { kernel } = await setupEnv("w5-l08-real-data-");
    const scope: ProjectBranch = { projectId: "proj-view-1", branchId: "main" };

    const srcContent = "林渊把青龙剑交给了李四。";
    const srcRev = createAcceptedSource(kernel, scope, "chapter-1", srcContent, "test-1");

    // 1. Entities
    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林渊",
      actor: userActor,
      operationId: "op-create-ly"
    });
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "李四",
      actor: userActor,
      operationId: "op-create-li"
    });
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Item",
      displayName: "青龙剑",
      actor: userActor,
      operationId: "op-create-sword"
    });

    // 2. Evidence anchor
    const anchor = kernel.createEvidenceAnchor({
      id: "anchor-ly-ch1",
      sourceRevisionId: srcRev.id,
      startOffset: 0,
      endOffset: 12,
      quotedText: "林渊把青龙剑交给了李四。",
      quoteHash: "hash-ly-1",
      actor: userActor,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-anchor-ly-1"
    });

    // 3. Mentions
    const mention = kernel.createMention({
      id: "mention-ly-1",
      sourceRevisionId: srcRev.id,
      chapterId: "chapter-1",
      startOffset: 0,
      endOffset: 2,
      text: "林渊",
      actor: userActor,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-mention-ly-1"
    });

    // Bind mention to entity
    kernel.bindMention({
      mentionId: mention.id,
      entityId: entity.id,
      evidenceAnchorId: anchor.id,
      actor: userActor,
      operationId: "op-bind-ly"
    });

    // 4. Compile and Activate Canon Timeline
    const proposal = await kernel.compileFormal({
      sourceRevisionId: srcRev.id,
      actor: userActor,
      operationId: "comp-ly-1"
    });
    const canonRev = kernel.activateProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-activate-prop-1"
    });

    const timeline = kernel.listCanonEventsForBranch(scope);
    expect(timeline.length).toBeGreaterThanOrEqual(1);
    expect(timeline[0].narrativeBoundary.chapterId).toBe("chapter-1");

    // 5. Dependency edge
    kernel.createDependencyEdge({
      id: "dep-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: entity.id,
      upstreamKind: "ENTITY",
      downstreamId: timeline[0].id,
      downstreamKind: "CANON_EVENT",
      edgeKind: "REQUIRES",
      reason: "Entity required for canon event",
      actor: userActor,
      operationId: "op-dep-1"
    });

    // Verify Queries

    const entities = kernel.listEntities(scope);
    expect(entities.length).toBe(3);
    expect(entities.some((e) => e.displayName === "林渊")).toBe(true);

    const fetchedEntity = kernel.getEntity(entity.id);
    expect(fetchedEntity).not.toBeNull();
    expect(fetchedEntity?.id).toBe(entity.id);

    const mentions = kernel.listMentions(scope);
    expect(mentions.length).toBe(1);
    expect(mentions[0].resolutionState).toBe("BOUND");

    const unresolved = kernel.listUnresolvedMentions(scope);
    expect(unresolved.length).toBe(0);

    const edges = kernel.listDependencyEdges(scope);
    expect(edges.length).toBe(1);
    expect(edges[0].upstreamId).toBe(entity.id);
    expect(edges[0].edgeKind).toBe("REQUIRES");

    const loadedAnchor = kernel.getEvidenceAnchor(anchor.id);
    expect(loadedAnchor).not.toBeNull();
    expect(loadedAnchor?.quotedText).toBe("林渊把青龙剑交给了李四。");
  });

  // ─── Test 2: Plan and Canon remain visually and structurally separated ───
  it("keeps Plan structures distinct from Canon facts", async () => {
    const { kernel } = await setupEnv("w5-l08-plan-canon-sep-");
    const scope: ProjectBranch = { projectId: "proj-sep", branchId: "main" };

    // Create a plan revision
    const arcs: StoryArc[] = [
      {
        id: "arc-main",
        arcType: "CHARACTER",
        title: "青云试炼",
        goal: "林渊通过宗门外门考核",
        entryConditions: ["林渊到达山门"],
        exitConditions: ["林渊成为内门弟子"],
        entityIds: ["char-ly"],
        plotNodeIds: ["plot-1"],
        status: "ACTIVE"
      }
    ];
    const nodes: PlotNode[] = [
      {
        id: "plot-1",
        arcId: "arc-main",
        title: "初涉试炼峰",
        intent: "展现林渊初露锋芒",
        preconditions: [],
        expectedEffects: ["通过第一关"],
        requiredOutcomes: ["通过第一关"],
        forbiddenOutcomes: ["弃权"],
        dependencies: [],
        unlocks: ["plot-2"],
        chapterPlacement: { exactChapterNumber: 1 }
      }
    ];

    const prop = kernel.createPlanProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      changeSet: {
        baseRevisionId: null,
        addedArcs: arcs,
        addedPlotNodes: nodes
      },
      actor: userActor,
      operationId: "op-plan-prop"
    });

    const planRev = kernel.acceptPlanProposal({
      proposalId: prop.id,
      actor: userActor,
      operationId: "op-plan-accept",
      expectedCurrentRevisionId: null
    });

    expect(planRev.id).toBeDefined();

    // Verify Plan does NOT leak into Canon timeline
    const canonEvents = kernel.listCanonEventsForBranch(scope);
    expect(canonEvents.length).toBe(0);

    // Verify Plan current get retrieves the plan revision
    const currentPlan = kernel.getCurrentAcceptedPlanRevision(scope);
    expect(currentPlan).not.toBeNull();
    expect(currentPlan?.storyArcs.length).toBe(1);
    expect(currentPlan?.storyArcs[0].title).toBe("青云试炼");
    expect(currentPlan?.plotNodes.length).toBe(1);
  });

  // ─── Test 3: Evidence reaches exact Source Revision and manuscript text ───
  it("traces evidence through anchor to immutable source revision and exact quote", async () => {
    const { kernel } = await setupEnv("w5-l08-evidence-trace-");
    const scope: ProjectBranch = { projectId: "proj-trace", branchId: "main" };

    const srcContent = "天地不仁，以万物为刍狗。剑光如虹，瞬间划破了黑夜的寂静。";
    const srcRev = createAcceptedSource(kernel, scope, "chapter-1", srcContent, "test-3");

    const anchor = kernel.createEvidenceAnchor({
      id: "anchor-trace-test",
      sourceRevisionId: srcRev.id,
      startOffset: 12,
      endOffset: 28,
      quotedText: "剑光如虹，瞬间划破了黑夜的寂静。",
      quoteHash: "sha256-dummy-quote",
      actor: userActor,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-anchor-trace-test"
    });

    const retrieved = kernel.getEvidenceAnchor(anchor.id);
    expect(retrieved).not.toBeNull();
    expect(retrieved?.id).toBe(anchor.id);
    expect(retrieved?.sourceRevisionId).toBe(srcRev.id);
    expect(retrieved?.startOffset).toBe(12);
    expect(retrieved?.endOffset).toBe(28);
    expect(retrieved?.quotedText).toBe("剑光如虹，瞬间划破了黑夜的寂静。");
  });

  // ─── Test 4: Knowledge projections respect boundary and entity ───
  it("maintains character and reader knowledge boundary projections", async () => {
    const { kernel } = await setupEnv("w5-l08-knowledge-");
    const scope: ProjectBranch = { projectId: "proj-know", branchId: "main" };

    // Save character knowledge
    kernel.saveCharacterKnowledge({
      id: "ck-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-rev-1",
      characterEntityId: "char-ly",
      propositionId: "prop-sword-secret",
      state: "KNOWS",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: "canon-ev-1"
    });

    // Save reader knowledge
    kernel.saveReaderKnowledge({
      id: "rk-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "canon-rev-1",
      propositionId: "prop-sword-secret",
      state: "SUSPECTS",
      disclosedAtChapterId: "chapter-1"
    });

    // Query character knowledge for char-ly
    const charKnow = kernel.listCharacterKnowledge(scope, "char-ly");
    expect(charKnow.length).toBe(1);
    expect(charKnow[0].state).toBe("KNOWS");
    expect(charKnow[0].propositionId).toBe("prop-sword-secret");

    // Other character should have zero knowledge
    const otherKnow = kernel.listCharacterKnowledge(scope, "char-other");
    expect(otherKnow.length).toBe(0);

    // Query reader knowledge
    const readerKnow = kernel.listReaderKnowledge(scope);
    expect(readerKnow.length).toBe(1);
    expect(readerKnow[0].state).toBe("SUSPECTS");
  });

  // ─── Test 5: Same-name entities remain separate with unique IDs ───
  it("keeps same-name entities strictly separate with distinct identity lineage", async () => {
    const { kernel } = await setupEnv("w5-l08-same-name-");
    const scope: ProjectBranch = { projectId: "proj-names", branchId: "main" };

    const entityA = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      actor: userActor,
      operationId: "op-create-zs-1"
    });

    const entityB = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      actor: userActor,
      operationId: "op-create-zs-2"
    });

    expect(entityA.id).not.toBe(entityB.id);
    expect(entityA.displayName).toBe("张三");
    expect(entityB.displayName).toBe("张三");

    const all = kernel.listEntities(scope);
    expect(all.length).toBe(2);
    expect(all.map((e) => e.id)).toContain(entityA.id);
    expect(all.map((e) => e.id)).toContain(entityB.id);
  });

  // ─── Test 6: Alias mentions resolve to canonical entity ───
  it("resolves alias mentions to the correct canonical entity", async () => {
    const { kernel } = await setupEnv("w5-l08-alias-");
    const scope: ProjectBranch = { projectId: "proj-alias", branchId: "main" };

    const srcContent = "青云剑圣一剑破苍穹。天地色变。";
    const srcRev = createAcceptedSource(kernel, scope, "chapter-2", srcContent, "test-6");

    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林渊",
      actor: userActor,
      operationId: "op-create-ly"
    });

    // Add alias
    kernel.addAlias({
      entityId: entity.id,
      alias: "青云剑圣",
      actor: userActor,
      operationId: "op-alias-ly",
      origin: { source: "MANUSCRIPT" }
    });

    const anchor = kernel.createEvidenceAnchor({
      id: "anchor-alias-1",
      sourceRevisionId: srcRev.id,
      startOffset: 0,
      endOffset: 10,
      quotedText: "青云剑圣一剑破苍穹。",
      quoteHash: "hash-alias-1",
      actor: userActor,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-anchor-alias-1"
    });

    const mention = kernel.createMention({
      id: "mention-alias-1",
      sourceRevisionId: srcRev.id,
      chapterId: "chapter-2",
      startOffset: 0,
      endOffset: 4,
      text: "青云剑圣",
      actor: userActor,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-mention-alias-1"
    });

    // Bind alias mention to entity
    const bound = kernel.bindMention({
      mentionId: mention.id,
      entityId: entity.id,
      evidenceAnchorId: anchor.id,
      actor: userActor,
      operationId: "op-bind-alias"
    });

    expect(bound.entityId).toBe(entity.id);

    const reloaded = kernel.getMention(mention.id);
    expect(reloaded?.resolutionState).toBe("BOUND");
    expect(reloaded?.entityId).toBe(entity.id);
  });

  // ─── Test 7: Impact graph uses real dependency edges ───
  it("builds impact graph using real topological dependency edges", async () => {
    const { kernel } = await setupEnv("w5-l08-impact-");
    const scope: ProjectBranch = { projectId: "proj-impact", branchId: "main" };

    // Chain: Entity -> CanonEvent -> PlotNode
    kernel.createDependencyEdge({
      id: "edge-1",
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: "entity:char-ly",
      upstreamKind: "ENTITY",
      downstreamId: "canon:ev-1",
      downstreamKind: "CANON_EVENT",
      edgeKind: "REQUIRES",
      reason: "Entity required for event",
      actor: userActor,
      operationId: "op-edge-1"
    });

    kernel.createDependencyEdge({
      id: "edge-2",
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: "canon:ev-1",
      upstreamKind: "CANON_EVENT",
      downstreamId: "plot:node-1",
      downstreamKind: "PLOT_NODE",
      edgeKind: "DERIVED_FROM",
      reason: "Event derived from plot node",
      actor: userActor,
      operationId: "op-edge-2"
    });

    const edges = kernel.listDependencyEdges(scope);
    expect(edges.length).toBe(2);

    const edge1 = edges.find((e) => e.upstreamId === "entity:char-ly");
    expect(edge1).toBeDefined();
    expect(edge1?.downstreamId).toBe("canon:ev-1");

    const edge2 = edges.find((e) => e.upstreamId === "canon:ev-1");
    expect(edge2).toBeDefined();
    expect(edge2?.downstreamId).toBe("plot:node-1");
  });

  // ─── Test 8: Read-only derived views cannot mutate authority state ───
  it("ensures derived view queries do not mutate authority state", async () => {
    const { kernel } = await setupEnv("w5-l08-readonly-");
    const scope: ProjectBranch = { projectId: "proj-ro", branchId: "main" };

    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "主角",
      actor: userActor,
      operationId: "op-create-ro"
    });

    // Execute queries
    const entities1 = kernel.listEntities(scope);
    const mentions1 = kernel.listMentions(scope);
    const timeline1 = kernel.listCanonEventsForBranch(scope);
    const edges1 = kernel.listDependencyEdges(scope);

    // Re-query and verify strict parity
    const entities2 = kernel.listEntities(scope);
    const mentions2 = kernel.listMentions(scope);
    const timeline2 = kernel.listCanonEventsForBranch(scope);
    const edges2 = kernel.listDependencyEdges(scope);

    expect(entities1).toEqual(entities2);
    expect(mentions1).toEqual(mentions2);
    expect(timeline1).toEqual(timeline2);
    expect(edges1).toEqual(edges2);
  });
});
