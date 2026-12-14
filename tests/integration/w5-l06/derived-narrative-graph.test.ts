import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import {
  NarrativeKernel,
  GraphIndexer,
  DependencyTraverser,
  CanonGraphProjector,
  KnowledgeGraphProjector,
  captureDerivedProjection,
  derivedProjectionsEquivalent
} from "@narrative-os/kernel";
import type {
  Actor,
  CanonEvent,
  CharacterKnowledge,
  DesignArtifact,
  Entity,
  NarrativeBoundary,
  PlanRevision,
  ProjectBranch,
  RealizationReport,
  ReaderKnowledge
} from "@narrative-os/contracts";

describe("W5-L06 Derived Narrative Graph, Identity & Impact", () => {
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

  const makeCanonEvent = (overrides: Partial<CanonEvent> = {}): CanonEvent => ({
    id: "event-default",
    projectId: "proj-default",
    branchId: "main",
    narrativeRevisionId: "revision-1",
    sequence: 1,
    eventType: "KnowledgeUpdated",
    payload: {},
    narrativeBoundary: { kind: "CHAPTER", chapterId: "chapter-1" },
    sourceRevisionId: "source-revision-1",
    evidenceAnchorIds: [],
    changeSetProposalId: "proposal-1",
    authorityBasis: "EXPLICIT_TEXT",
    createdAt: 100,
    ...overrides
  });

  it("projects both sides of ownership transfers and member-leave participants", () => {
    const scope: ProjectBranch = { projectId: "proj-participants", branchId: "main" };
    const transfer = makeCanonEvent({
      id: "event-transfer",
      eventType: "ItemOwnershipTransferred",
      payload: {
        itemEntityId: "sword",
        previousOwnerEntityId: "owner-before",
        newOwnerEntityId: "owner-after"
      }
    });
    const legacyTransfer = makeCanonEvent({
      id: "event-legacy-transfer",
      eventType: "ItemOwnershipTransferred",
      payload: { itemEntityId: "ring", ownerId: "legacy-owner" }
    });
    const memberLeave = makeCanonEvent({
      id: "event-member-leave",
      eventType: "FactionMembershipChanged",
      payload: { action: "LEAVE", memberEntityId: "member-1", factionEntityId: "faction-1" }
    });

    const { edges } = CanonGraphProjector.project(scope, [transfer, legacyTransfer, memberLeave]);
    const participantKinds = edges
      .filter((edge) => edge.edgeKind.startsWith("PARTICIPANT_"))
      .map((edge) => `${edge.edgeKind}:${edge.targetNodeId}`);

    expect(participantKinds).toContain("PARTICIPANT_OWNER_FROM:node:ENTITY:proj-participants:main:owner-before");
    expect(participantKinds).toContain("PARTICIPANT_OWNER_TO:node:ENTITY:proj-participants:main:owner-after");
    expect(participantKinds).toContain("PARTICIPANT_OWNER_TO:node:ENTITY:proj-participants:main:legacy-owner");
    expect(participantKinds).toContain("PARTICIPANT_MEMBER:node:ENTITY:proj-participants:main:member-1");
    expect(participantKinds).toContain("PARTICIPANT_FACTION:node:ENTITY:proj-participants:main:faction-1");
  });

  it("preserves each Canon knowledge transition, its boundary/evidence, reader belief state, and branch-local identity", () => {
    const scope: ProjectBranch = { projectId: "proj-knowledge", branchId: "main" };
    const believes = makeCanonEvent({
      id: "event-believes",
      narrativeRevisionId: "revision-1",
      narrativeBoundary: { kind: "CHAPTER", chapterId: "chapter-2", orderKey: 2 },
      evidenceAnchorIds: ["anchor-believes"],
      payload: {
        characterEntityId: "character-1",
        propositionId: "secret-identity",
        epistemicState: "BELIEVES",
        disclosedToReader: true,
        readerEpistemicState: "BELIEVES"
      }
    });
    const knows = makeCanonEvent({
      id: "event-knows",
      narrativeRevisionId: "revision-2",
      narrativeBoundary: { kind: "CHAPTER", chapterId: "chapter-7", orderKey: 7 },
      evidenceAnchorIds: ["anchor-knows"],
      payload: {
        characterEntityId: "character-1",
        propositionId: "secret-identity",
        epistemicState: "KNOWS",
        disclosedToReader: true,
        readerEpistemicState: "KNOWS"
      }
    });

    const characterKnowledge = [{
      id: "revision-2:character-1:secret-identity",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "revision-2",
      characterEntityId: "character-1",
      propositionId: "secret-identity",
      state: "KNOWS",
      effectiveChapterId: "chapter-7",
      sourceCanonEventId: "event-knows"
    }] satisfies CharacterKnowledge[];
    const readerKnowledge = [{
      id: "revision-2:reader:secret-identity",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "revision-2",
      propositionId: "secret-identity",
      state: "KNOWS",
      disclosedAtChapterId: "chapter-7",
      evidenceAnchorId: "anchor-knows"
    }] satisfies ReaderKnowledge[];

    const projection = KnowledgeGraphProjector.project(scope, characterKnowledge, readerKnowledge, [believes, knows]);
    const knowledgeEdges = projection.edges.filter((edge) => edge.edgeClass === "KNOWLEDGE");
    const characterEdges = knowledgeEdges.filter((edge) => edge.sourceNodeId.endsWith(":character-1"));
    const readerEdges = knowledgeEdges.filter((edge) => edge.sourceNodeId.endsWith(":reader"));

    expect(characterEdges).toHaveLength(2);
    expect(characterEdges.map((edge) => edge.metadata?.epistemicState).sort()).toEqual(["BELIEVES", "KNOWS"]);
    expect(readerEdges).toHaveLength(2);
    expect(readerEdges.map((edge) => edge.edgeKind).sort()).toEqual(["READER_BELIEVES", "READER_KNOWS"]);
    expect(characterEdges.find((edge) => edge.edgeKind === "BELIEVES")?.metadata).toMatchObject({
      canonRevisionId: "revision-1",
      effectiveChapterId: "chapter-2",
      sourceCanonEventId: "event-believes",
      evidenceAnchorId: "anchor-believes"
    });
    expect(new Set(projection.edges.map((edge) => edge.id)).size).toBe(projection.edges.length);

    const otherBranch = KnowledgeGraphProjector.project(
      { ...scope, branchId: "alternate" },
      characterKnowledge.map((record) => ({ ...record, branchId: "alternate" })),
      readerKnowledge.map((record) => ({ ...record, branchId: "alternate" })),
      [believes, knows]
    );
    const mainIds = new Set(projection.edges.map((edge) => edge.id));
    expect(otherBranch.edges.every((edge) => !mainIds.has(edge.id))).toBe(true);
  });

  it("converges automatic graph projection with full rebuild across Plan, Canon, Knowledge, Evidence, and Realization", async () => {
    const { kernel, store } = await setupEnv("w5-l06-composite-equivalence-");
    const scope: ProjectBranch = { projectId: "proj-composite", branchId: "main" };
    const character = kernel.createEntity({
      id: "character-composite",
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "萧炎",
      actor: userActor,
      operationId: "create-composite-character"
    });

    const content = "萧炎知晓秘密";
    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "chapter-1",
      title: "第一章",
      content,
      authoringState: "COMPLETED",
      origin: "user",
      actor: userActor,
      operationId: "create-composite-draft"
    });
    const source = kernel.submitSourceRevision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "chapter-1",
      actor: userActor,
      operationId: "submit-composite-source"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: source.id,
      actor: userActor,
      operationId: "accept-composite-source"
    });
    const anchor = kernel.createEvidenceAnchor({
      sourceRevisionId: source.id,
      startOffset: 0,
      endOffset: content.length,
      quotedText: content,
      actor: userActor,
      operationId: "create-composite-anchor"
    });

    const design = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "propose-composite-design",
      intent: "Relate a Design item to its character",
      changeSet: {
        baseRevisionId: null,
        added: [{
          id: "artifact-composite",
          domain: "ITEM",
          name: "传承古剑",
          naturalLanguageDesc: "萧炎持有的古剑。",
          structuredPayload: { relatedEntityIds: [character.id] },
          constraints: []
        }],
        updated: [],
        removed: []
      }
    });
    kernel.design.acceptDesignProposal({
      proposalId: design.proposal.id,
      actor: userActor,
      operationId: "accept-composite-design",
      expectedCurrentRevisionId: null
    });

    const arc = {
      id: "arc-composite",
      arcType: "CHARACTER" as const,
      title: "寻剑",
      goal: "找到古剑",
      entryConditions: [],
      exitConditions: [],
      entityIds: [character.id],
      plotNodeIds: ["plot-composite-1", "plot-composite-2"],
      status: "ACTIVE" as const
    };
    const plot1 = {
      id: "plot-composite-1",
      arcId: arc.id,
      title: "发现古剑",
      intent: "发现线索",
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies: [],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 1 }
    };
    const plot2 = {
      ...plot1,
      id: "plot-composite-2",
      title: "取得古剑",
      dependencies: [plot1.id]
    };
    const { proposal: planProposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "propose-composite-plan",
      intent: "Plan a dependent plot sequence",
      changeSet: {
        baseRevisionId: null,
        bookContract: { title: "测试", premise: "测试", theme: "测试" },
        addedArcs: [arc],
        addedPlotNodes: [plot1, plot2],
        addedChapterContracts: [{
          id: "chapter-1",
          chapterNumber: 1,
          primaryArcId: arc.id,
          supportingArcIds: [],
          plotNodeIds: [plot1.id, plot2.id],
          povCharacterEntityId: character.id,
          chapterGoal: "取得古剑",
          progressionAmount: 1,
          stoppingPoint: "古剑认主"
        }]
      }
    });
    const plan = kernel.plan.acceptPlanProposal({
      proposalId: planProposal.id,
      actor: userActor,
      operationId: "accept-composite-plan",
      expectedCurrentRevisionId: null
    });

    store.registerChapterOrder({
      ...scope,
      chapterId: "chapter-1",
      narrativeOrder: 1,
      createdAt: 1
    });
    const event = makeCanonEvent({
      id: "canon-composite-knowledge",
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: "canon-revision-composite",
      eventType: "KnowledgeAcquired",
      payload: {
        characterEntityId: character.id,
        propositionId: "proposition-composite-secret",
        epistemicState: "BELIEVES",
        disclosedToReader: true,
        readerEpistemicState: "BELIEVES"
      },
      sourceRevisionId: source.id,
      evidenceAnchorIds: [anchor.id]
    });
    store.saveCharacterKnowledge({
      id: "canon-revision-composite:character-composite:proposition-composite-secret",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: event.narrativeRevisionId,
      characterEntityId: character.id,
      propositionId: "proposition-composite-secret",
      state: "BELIEVES",
      effectiveChapterId: "chapter-1",
      sourceCanonEventId: event.id
    });
    store.saveReaderKnowledge({
      id: "canon-revision-composite:reader:proposition-composite-secret",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: event.narrativeRevisionId,
      propositionId: "proposition-composite-secret",
      state: "BELIEVES",
      disclosedAtChapterId: "chapter-1",
      evidenceAnchorId: anchor.id
    });
    const realization: RealizationReport = {
      id: "realization-composite",
      ...scope,
      planRevisionId: plan.id,
      canonRevisionId: event.narrativeRevisionId,
      chapterId: "chapter-1",
      chapterNumber: 1,
      chapterRealizations: [],
      plotRealizations: [{
        targetLevel: "PLOT",
        targetId: plot1.id,
        progress: "COMPLETED",
        relation: "MATCHED",
        explanation: "章节证据实现了计划情节点。",
        evidenceEventIds: [event.id]
      }],
      arcRealizations: [],
      volumeRealizations: [],
      bookRealization: {
        targetLevel: "BOOK",
        targetId: "book-composite",
        progress: "IN_PROGRESS",
        relation: "PARTIAL",
        explanation: "全书仍在推进。",
        evidenceEventIds: [event.id]
      },
      computedAt: 2
    };
    kernel.saveRealizationReport(realization);

    const activeRevision = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      activeRevisionId: event.narrativeRevisionId,
      activatedAt: event.createdAt
    };
    const originalGetActiveRevision = store.getActiveNarrativeRevision.bind(store);
    const originalListEffectiveEvents = store.listEffectiveCanonEvents.bind(store);
    Object.defineProperty(store, "getActiveNarrativeRevision", {
      configurable: true,
      value: (candidateScope: ProjectBranch) =>
        candidateScope.projectId === scope.projectId && candidateScope.branchId === scope.branchId
          ? activeRevision
          : originalGetActiveRevision(candidateScope)
    });
    Object.defineProperty(store, "listEffectiveCanonEvents", {
      configurable: true,
      value: (candidateScope: ProjectBranch, revisionId: string, boundary?: unknown) =>
        candidateScope.projectId === scope.projectId && candidateScope.branchId === scope.branchId && revisionId === event.narrativeRevisionId
          ? [event]
          : originalListEffectiveEvents(candidateScope, revisionId, boundary as NarrativeBoundary | undefined)
    });

    // This identity mutation invokes the production derived-projection
    // coordinator, which must project the active Canon/Knowledge/Realization
    // inputs alongside the already accepted Design and Plan revisions.
    kernel.addAlias({
      entityId: character.id,
      alias: "古剑传人",
      actor: userActor,
      operationId: "add-composite-alias"
    });

    const automaticGraph = store.listGraphProjection(scope);
    expect(automaticGraph.edges.some((edge) => edge.edgeKind === "DEPENDS_ON")).toBe(true);
    expect(automaticGraph.edges.some((edge) => edge.edgeKind === "ANCHORED_BY")).toBe(true);
    expect(automaticGraph.edges.some((edge) => edge.edgeKind === "BELIEVES")).toBe(true);
    expect(automaticGraph.edges.some((edge) => edge.edgeKind === "READER_BELIEVES")).toBe(true);
    expect(automaticGraph.edges.some((edge) => edge.edgeKind === "REALIZED_IN")).toBe(true);
    expect(automaticGraph.edges.some((edge) => edge.edgeKind === "REALIZED_BY")).toBe(true);

    const automaticProjection = { graph: store.listGraphProjection(scope), search: [] };
    kernel.rebuildGraph(scope);
    const fullProjection = { graph: store.listGraphProjection(scope), search: [] };
    expect(derivedProjectionsEquivalent(automaticProjection, fullProjection)).toBe(true);
  });

  // ─── Test 1: Design Graph Projection ───
  it("projects design revision, entities, factions, locations, and constraints into graph", async () => {
    const { kernel, store } = await setupEnv("w5-l06-design-");
    const scope: ProjectBranch = { projectId: "proj-1", branchId: "main" };

    // 1. Create entities
    const character = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林动",
      actor: userActor,
      operationId: "op-create-lindong"
    });
    const faction = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Faction",
      displayName: "林氏家族",
      actor: userActor,
      operationId: "op-create-lin-family"
    });

    // 2. Propose and accept design revision
    const artifacts: DesignArtifact[] = [
      {
        id: "art-martial",
        domain: "POWER_MAGIC_SYSTEM",
        name: "大荒囚天指",
        naturalLanguageDesc: "大荒宗至高武学",
        structuredPayload: {
          relatedEntityIds: [character.id],
          factionId: faction.id
        },
        constraints: [
          {
            id: "c-1",
            type: "HARD_CONSTRAINT",
            description: "需要元丹境大圆满方可施展完整五指",
            targetDomain: "POWER_MAGIC_SYSTEM"
          }
        ]
      }
    ];

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-design-prop-1",
      intent: "Add martial art",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-design-accept-1",
      expectedCurrentRevisionId: null
    });

    // 3. Rebuild graph
    const stats = kernel.rebuildGraph(scope);
    expect(stats.totalNodes).toBeGreaterThanOrEqual(3);
    expect(stats.totalEdges).toBeGreaterThanOrEqual(1);

    // 4. Query neighborhood
    const res = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [`node:DESIGN:${scope.projectId}:${scope.branchId}:art-martial`],
      maxDepth: 2,
      direction: "BOTH"
    });

    expect(res.nodes.some((n) => n.title === "大荒囚天指")).toBe(true);
  });

  // ─── Test 2: Plan Graph Projection ───
  it("projects plan revision hierarchy (book, volume, arc, plot, chapter, scene)", async () => {
    const { kernel } = await setupEnv("w5-l06-plan-");
    const scope: ProjectBranch = { projectId: "proj-plan", branchId: "main" };
    kernel.createEntity({
      id: "char-lindong",
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林动",
      actor: userActor,
      operationId: "create-plan-character"
    });

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-plan-prop",
      intent: "Initial plan",
      changeSet: {
        baseRevisionId: null,
        bookContract: {
          title: "武动乾坤",
          premise: "少年林动的逆袭之旅",
          theme: "坚毅与成长"
        },
        addedVolumes: [
          {
            volumeNumber: 1,
            title: "青阳风云",
            theme: "初涉江湖",
            wordCountTarget: 50000,
            milestones: ["发现神秘石符", "族比夺冠"]
          }
        ],
        addedArcs: [
          {
            id: "arc-stone-talisman",
            title: "石符奇缘",
            goal: "掌握石符基本秘密",
            entityIds: ["char-lindong"]
          }
        ],
        addedPlotNodes: [
          {
            id: "plot-find-stone",
            title: "后山发现石符",
            intent: "主线金手指获得",
            arcId: "arc-stone-talisman",
            dependencies: [],
            chapterPlacement: { exactChapterNumber: 1 }
          },
          {
            id: "plot-first-refine",
            title: "首次淬体",
            intent: "突破瓶颈",
            arcId: "arc-stone-talisman",
            dependencies: ["plot-find-stone"],
            chapterPlacement: { exactChapterNumber: 2 }
          }
        ],
        addedChapterContracts: [
          {
            id: "ch-1",
            chapterNumber: 1,
            primaryArcId: "arc-stone-talisman",
            supportingArcIds: [],
            plotNodeIds: ["plot-find-stone"],
            povCharacterEntityId: "char-lindong",
            chapterGoal: "引入主角并发现奇遇",
            progressionAmount: 1,
            stoppingPoint: "握紧石符",
            scenes: [
              {
                sceneNumber: 1,
                title: "后山水潭",
                beatSummary: "意外跌入深潭触碰石符"
              }
            ]
          }
        ]
      }
    });

    kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-plan-accept",
      expectedCurrentRevisionId: null
    });

    const stats = kernel.rebuildGraph(scope);
    expect(stats.totalNodes).toBeGreaterThanOrEqual(6); // book, volume, arc, 2 plots, chapter, scene
    expect(stats.nodesByClass.PLAN).toBeGreaterThanOrEqual(6);

    // Verify dependencies
    const plotNeighborhood = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [`node:PLAN:${scope.projectId}:${scope.branchId}:plot:plot-first-refine`],
      edgeClasses: ["DEPENDENCY"],
      direction: "OUTGOING"
    });

    expect(plotNeighborhood.edges.some((e) => e.edgeKind === "DEPENDS_ON")).toBe(true);
  });

  // ─── Test 3: Same Entity Many Aliases ───
  it("maintains canonical Entity ID while projecting multiple aliases as distinct identity edges", async () => {
    const { kernel } = await setupEnv("w5-l06-aliases-");
    const scope: ProjectBranch = { projectId: "proj-alias", branchId: "main" };

    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "萧炎",
      actor: userActor,
      operationId: "op-create-xy"
    });

    kernel.addAlias({
      entityId: entity.id,
      alias: "岩枭",
      actor: userActor,
      operationId: "op-alias-1"
    });
    kernel.addAlias({
      entityId: entity.id,
      alias: "药尊者传人",
      actor: userActor,
      operationId: "op-alias-2"
    });

    kernel.rebuildGraph(scope);

    const entityNodeId = `node:ENTITY:${scope.projectId}:${scope.branchId}:${entity.id}`;
    const res = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [entityNodeId],
      edgeClasses: ["IDENTITY"],
      direction: "OUTGOING"
    });

    expect(res.edges.filter((e) => e.edgeKind === "HAS_ALIAS")).toHaveLength(2);
    expect(res.nodes.some((n) => n.title === "岩枭")).toBe(true);
    expect(res.nodes.some((n) => n.title === "药尊者传人")).toBe(true);
  });

  // ─── Test 4: Same Name Distinct Entities ───
  it("does not collapse two distinct entities that share the same surface name", async () => {
    const { kernel } = await setupEnv("w5-l06-same-name-");
    const scope: ProjectBranch = { projectId: "proj-dist", branchId: "main" };

    const ent1 = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      actor: userActor,
      operationId: "op-zs-1"
    });
    const ent2 = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      actor: userActor,
      operationId: "op-zs-2"
    });

    expect(ent1.id).not.toBe(ent2.id);

    kernel.rebuildGraph(scope);

    const stats = kernel.getGraphStats(scope);
    expect(stats.nodesByClass.ENTITY).toBe(2);

    const node1 = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [`node:ENTITY:${scope.projectId}:${scope.branchId}:${ent1.id}`]
    });
    expect(node1.nodes[0]?.authorityId).toBe(ent1.id);

    const node2 = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [`node:ENTITY:${scope.projectId}:${scope.branchId}:${ent2.id}`]
    });
    expect(node2.nodes[0]?.authorityId).toBe(ent2.id);
  });

  // ─── Test 5: Unresolved Mention & Bound Mention ───
  it("projects mentions with EXPLICIT_TEXT or INFERRED confidence based on binding state", async () => {
    const { kernel, store } = await setupEnv("w5-l06-mentions-");
    const scope: ProjectBranch = { projectId: "proj-m", branchId: "main" };

    const ent = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "云韵",
      actor: userActor,
      operationId: "op-yy"
    });

    // Create source draft & revision
    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "chapter-1",
      title: "第一章",
      content: "云韵望向远方，云芝心中微颤。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-1"
    });
    const srcRev = kernel.submitSourceRevision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "chapter-1",
      actor: userActor,
      operationId: "op-sub-src"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: srcRev.id,
      actor: userActor,
      operationId: "op-accept-src"
    });

    const m1 = kernel.createMention({
      sourceRevisionId: srcRev.id,
      startOffset: 0,
      endOffset: 2,
      text: "云韵",
      actor: userActor,
      operationId: "op-m-1"
    });
    const anchor = kernel.createEvidenceAnchor({
      sourceRevisionId: srcRev.id,
      startOffset: 0,
      endOffset: 2,
      quotedText: "云韵",
      actor: userActor,
      operationId: "op-anchor-1"
    });
    kernel.bindMention({
      mentionId: m1.id,
      entityId: ent.id,
      evidenceAnchorId: anchor.id,
      state: "BOUND",
      actor: userActor,
      operationId: "op-bind-1",
      origin: { source: "author-decision", decisionId: "d-1" }
    });

    kernel.rebuildGraph(scope);

    const mentionNodeId = `node:EVIDENCE:${scope.projectId}:${scope.branchId}:mention:${m1.id}`;
    const res = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [mentionNodeId],
      direction: "OUTGOING"
    });

    expect(res.edges).toHaveLength(1);
    expect(res.edges[0]?.confidence).toBe("EXPLICIT_TEXT");
    expect(res.edges[0]?.edgeKind).toBe("BOUND_TO");

    kernel.invalidateMention({
      mentionId: m1.id,
      actor: userActor,
      operationId: "op-invalidate-bind-1",
      origin: { source: "author-correction", decisionId: "d-invalidate-1" }
    });
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) => state.projectionKind === "GRAPH")?.status).toBe("READY");
    const afterInvalidation = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [mentionNodeId],
      direction: "OUTGOING"
    });
    expect(afterInvalidation.edges.some((edge) => edge.edgeKind === "BOUND_TO")).toBe(false);

    const incremental = captureDerivedProjection(kernel.getReadBoundary(), scope);
    kernel.rebuildDerivedProjections(scope);
    const full = captureDerivedProjection(kernel.getReadBoundary(), scope);
    expect(derivedProjectionsEquivalent(incremental, full)).toBe(true);
  });

  // ─── Test 6: Secret Identity Later Resolution (Re-resolver) ───
  it("re-resolves mentions when new alias or secret identity is added", async () => {
    const { kernel } = await setupEnv("w5-l06-reresolve-");
    const scope: ProjectBranch = { projectId: "proj-secret", branchId: "main" };

    const ent = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "云韵",
      actor: userActor,
      operationId: "op-yy-secret"
    });

    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "chapter-1",
      title: "第一章",
      content: "云芝独立悬崖边。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-2"
    });
    const srcRev = kernel.submitSourceRevision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "chapter-1",
      actor: userActor,
      operationId: "op-sub-src-2"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: srcRev.id,
      actor: userActor,
      operationId: "op-accept-src-2"
    });

    const m = kernel.createMention({
      sourceRevisionId: srcRev.id,
      startOffset: 0,
      endOffset: 2,
      text: "云芝",
      actor: userActor,
      operationId: "op-m-yz"
    });

    // Currently unresolved
    const unresolvedBefore = kernel.listUnresolvedMentions(scope);
    expect(unresolvedBefore.some((item) => item.id === m.id)).toBe(true);

    // Author reveals identity by adding alias "云芝"
    kernel.addAlias({
      entityId: ent.id,
      alias: "云芝",
      actor: userActor,
      operationId: "op-add-yz-alias"
    });

    // Re-resolve mentions
    const reRes = kernel.reResolveMentions(scope, ent.id, userActor, "op-reresolve-yz");
    expect(reRes.reboundCount).toBe(1);
    expect(reRes.newBindings[0]?.mentionId).toBe(m.id);
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) => state.projectionKind === "GRAPH")?.status).toBe("READY");

    // The mutation wrapper must refresh the graph without a manual rebuild.
    const mentionNodeId = `node:EVIDENCE:${scope.projectId}:${scope.branchId}:mention:${m.id}`;
    const neighborhood = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [mentionNodeId],
      direction: "OUTGOING"
    });
    expect(neighborhood.edges.some((e) => e.edgeKind === "BOUND_TO")).toBe(true);

    const incremental = captureDerivedProjection(kernel.getReadBoundary(), scope);
    kernel.rebuildDerivedProjections(scope);
    const full = captureDerivedProjection(kernel.getReadBoundary(), scope);
    expect(derivedProjectionsEquivalent(incremental, full)).toBe(true);
  });

  // ─── Test 7: Merge and Split Lineage ───
  it("projects merge and split lineage events into graph as IDENTITY edges", async () => {
    const { kernel } = await setupEnv("w5-l06-lineage-");
    const scope: ProjectBranch = { projectId: "proj-lin", branchId: "main" };

    const e1 = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "分身甲",
      actor: userActor,
      operationId: "op-e1"
    });
    const e2 = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "本尊",
      actor: userActor,
      operationId: "op-e2"
    });

    kernel.mergeEntities({
      sourceEntityId: e1.id,
      targetEntityId: e2.id,
      actor: userActor,
      operationId: "op-merge-e1-e2"
    });

    kernel.rebuildGraph(scope);

    const res = kernel.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [`node:ENTITY:${scope.projectId}:${scope.branchId}:${e1.id}`],
      edgeClasses: ["IDENTITY"],
      direction: "OUTGOING"
    });

    expect(res.edges.some((e) => e.edgeKind === "MERGED_INTO")).toBe(true);
  });

  // ─── Test 8: Reverse Impact Traversal & Cycle Guard ───
  it("DependencyTraverser walks reverse dependencies using graph store with cycle protection", async () => {
    const { kernel, store } = await setupEnv("w5-l06-traverse-");
    const scope: ProjectBranch = { projectId: "proj-trav", branchId: "main" };

    // Set up a graph with cyclic dependency: A -> B -> C -> A
    store.upsertGraphNodes([
      {
        id: "node-a",
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: "a",
        title: "Node A",
        label: "PlotNode",
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: "node-b",
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: "b",
        title: "Node B",
        label: "PlotNode",
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: "node-c",
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: "c",
        title: "Node C",
        label: "PlotNode",
        createdAt: 1,
        updatedAt: 1
      }
    ]);

    store.upsertGraphEdges([
      {
        id: "edge-b-a", // B depends on A
        projectId: scope.projectId,
        branchId: scope.branchId,
        sourceNodeId: "node-b",
        targetNodeId: "node-a",
        edgeClass: "DEPENDENCY",
        edgeKind: "DEPENDS_ON",
        confidence: "DETERMINISTIC",
        createdAt: 1
      },
      {
        id: "edge-c-b", // C depends on B
        projectId: scope.projectId,
        branchId: scope.branchId,
        sourceNodeId: "node-c",
        targetNodeId: "node-b",
        edgeClass: "DEPENDENCY",
        edgeKind: "DEPENDS_ON",
        confidence: "DETERMINISTIC",
        createdAt: 1
      },
      {
        id: "edge-a-c", // A depends on C (Cycle!)
        projectId: scope.projectId,
        branchId: scope.branchId,
        sourceNodeId: "node-a",
        targetNodeId: "node-c",
        edgeClass: "DEPENDENCY",
        edgeKind: "DEPENDS_ON",
        confidence: "DETERMINISTIC",
        createdAt: 1
      }
    ]);

    // Use DependencyTraverser with store
    const traverser = new DependencyTraverser({ store, scope });
    // When node-a changes, what is impacted downstream?
    const steps = traverser.traverseReverse(["node-a"]);

    // It should discover node-b and node-c without getting stuck in an infinite loop
    expect(steps.has("node-b")).toBe(true);
    expect(steps.has("node-c")).toBe(true);
    expect(steps.size).toBeLessThanOrEqual(3);
  });

  // ─── Test 9: Incremental and Full Rebuild Equivalence ───
  it("produces identical logical graph between full rebuild and incremental update", async () => {
    const { kernel, store } = await setupEnv("w5-l06-equiv-");
    const scope: ProjectBranch = { projectId: "proj-eq", branchId: "main" };

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "牧尘",
      actor: userActor,
      operationId: "op-create-mc"
    });

    // Rebuild full
    const statsFull = kernel.rebuildGraph(scope);
    const fullNodes = store.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [],
      maxDepth: 1
    });

    // Incremental update of ENTITY
    const statsInc = kernel.incrementalUpdateGraph(scope, "ENTITY");

    expect(statsInc.nodesByClass.ENTITY).toBe(statsFull.nodesByClass.ENTITY);
    expect(statsInc.totalEdges).toBe(statsFull.totalEdges);
  });

  // ─── Test 10: Drop Graph -> Rebuild -> Same Logical Result ───
  it("dropping graph and rebuilding produces identical logical state without loss of authority", async () => {
    const { kernel, store } = await setupEnv("w5-l06-drop-");
    const scope: ProjectBranch = { projectId: "proj-drop", branchId: "main" };

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "药老",
      actor: userActor,
      operationId: "op-create-yl"
    });

    const stats1 = kernel.rebuildGraph(scope);
    expect(stats1.totalNodes).toBeGreaterThan(0);

    // Drop entire graph
    const delResult = store.deleteGraph(scope);
    expect(delResult.deletedNodes).toBe(stats1.totalNodes);

    const statsEmpty = kernel.getGraphStats(scope);
    expect(statsEmpty.totalNodes).toBe(0);
    expect(statsEmpty.totalEdges).toBe(0);

    // Rebuild
    const stats2 = kernel.rebuildGraph(scope);
    expect(stats2.totalNodes).toBe(stats1.totalNodes);
    expect(stats2.totalEdges).toBe(stats1.totalEdges);
  });

  // ─── Test 11: Automatic Graph Update on Design Accept Without Manual Rebuild ───

  it("automatically updates graph upon Design accept without requiring manual rebuild", async () => {
    const { kernel } = await setupEnv("w5-l06-auto-lifecycle-");
    const scope: ProjectBranch = { projectId: "proj-auto-graph", branchId: "main" };

    const artifacts: DesignArtifact[] = [
      {
        id: "art-auto-1",
        domain: "CHARACTER",
        name: "叶凡",
        naturalLanguageDesc: "遮天主角，荒古圣体",
        structuredPayload: {},
        constraints: []
      }
    ];

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-auto-prop",
      intent: "Add Ye Fan",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });

    kernel.design.acceptDesignProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      proposalId: proposal.id,
      expectedCurrentRevisionId: null,
      actor: userActor,
      operationId: "op-auto-accept"
    });



    // Without manual rebuild, the graph must already have indexed the design artifact
    const stats = kernel.getGraphStats(scope);
    expect((stats.nodesByClass as any).DESIGN_ARTIFACT ?? 0).toBeGreaterThan(0);
  });
});
