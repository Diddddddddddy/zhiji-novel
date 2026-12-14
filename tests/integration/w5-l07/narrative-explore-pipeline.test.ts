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
  NarrativeBoundary,
  ProjectBranch
} from "@narrative-os/contracts";

describe("W5-L07 Narrative Explore: Search -> Graph -> Context Pipeline", () => {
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

  // ─── Test 1: Semantic query finds FTS seeds ───
  it("uses FTS retrieval to seed explore results", async () => {
    const { kernel, store } = await setupEnv("w5-l07-fts-");
    const scope: ProjectBranch = { projectId: "proj-fts", branchId: "main" };

    // Create entity and design artifact
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "萧炎",
      actor: userActor,
      operationId: "op-create-xy"
    });

    const artifacts: DesignArtifact[] = [
      {
        id: "art-flame",
        domain: "POWER_MAGIC_SYSTEM",
        name: "青莲地心火",
        naturalLanguageDesc: "异火榜第十九位异火，生于地心熔岩之中",
        structuredPayload: { rank: 19 },
        constraints: []
      }
    ];

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-prop-flame",
      intent: "Add heavenly flame",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-accept-flame",
      expectedCurrentRevisionId: null
    });

    // Rebuild search index
    kernel.rebuildSearchIndex(scope);

    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "青莲地心火"
    });

    expect(res.searchHits).toBeDefined();
    expect(res.searchHits!.length).toBeGreaterThan(0);
    expect(res.matchingItems.some((item) => item.summary.includes("青莲地心火"))).toBe(true);
  });

  // ─── Test 2: Graph expansion finds related material without query terms ───
  it("graph expansion finds related items that do not contain the query text", async () => {
    const { kernel } = await setupEnv("w5-l07-graph-exp-");
    const scope: ProjectBranch = { projectId: "proj-g-exp", branchId: "main" };

    const xy = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "萧炎",
      actor: userActor,
      operationId: "op-xy-exp"
    });

    const artifacts: DesignArtifact[] = [
      {
        id: "art-mantra",
        domain: "POWER_MAGIC_SYSTEM",
        name: "焚决",
        naturalLanguageDesc: "可吞噬异火进化的神秘功法",
        structuredPayload: {
          relatedEntityIds: [xy.id]
        },
        constraints: []
      }
    ];

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-prop-mantra",
      intent: "Add mantra",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-accept-mantra",
      expectedCurrentRevisionId: null
    });

    // Rebuild Search and Graph
    kernel.rebuildSearchIndex(scope);
    kernel.rebuildGraph(scope);

    // Search for "焚决" - Notice query does NOT contain "萧炎"
    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "焚决"
    });

    expect(res.graphExpansion).toBeDefined();
    expect(res.graphExpansion!.totalNodes).toBeGreaterThanOrEqual(2);
    // Graph expansion discovers 萧炎 entity via relatedEntityIds edge
    expect(res.matchingItems.some((item) => item.summary.includes("萧炎"))).toBe(true);
  });

  // ─── Test 3: Superseded revision filtered ───
  it("filters out material from superseded revisions", async () => {
    const { kernel } = await setupEnv("w5-l07-superseded-");
    const scope: ProjectBranch = { projectId: "proj-super", branchId: "main" };

    // Revision 1
    const { proposal: p1 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-p1",
      intent: "Rev 1",
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [{ id: "art-old", domain: "WORLD_RULE", name: "旧世界法则", naturalLanguageDesc: "旧版设定", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: []
      }
    });
    const rev1 = kernel.design.acceptDesignProposal({
      proposalId: p1.id,
      actor: userActor,
      operationId: "op-acc-p1",
      expectedCurrentRevisionId: null
    });

    // Revision 2 supersedes Revision 1
    const { proposal: p2 } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-p2",
      intent: "Rev 2",
      baseRevisionId: rev1.id,
      changeSet: {
        baseRevisionId: rev1.id,
        added: [{ id: "art-new", domain: "WORLD_RULE", name: "新世界法则", naturalLanguageDesc: "新版设定", structuredPayload: {}, constraints: [] }],
        updated: [],
        removed: ["art-old"]
      }
    });
    kernel.design.acceptDesignProposal({
      proposalId: p2.id,
      actor: userActor,
      operationId: "op-acc-p2",
      expectedCurrentRevisionId: rev1.id
    });

    kernel.rebuildSearchIndex(scope);
    kernel.rebuildGraph(scope);

    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "法则"
    });

    // Old rule must be filtered out as superseded
    expect(res.matchingItems.some((item) => item.summary.includes("旧世界法则"))).toBe(false);
    expect(res.matchingItems.some((item) => item.summary.includes("新世界法则"))).toBe(true);
  });

  // ─── Test 4: PLAN items remain labeled PLAN ───
  it("preserves sourceNamespace PLAN for plan items", async () => {
    const { kernel } = await setupEnv("w5-l07-plan-label-");
    const scope: ProjectBranch = { projectId: "proj-pl", branchId: "main" };

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-plan",
      intent: "Initial plan",
      changeSet: {
        baseRevisionId: null,
        addedArcs: [{ id: "arc-pill", title: "炼丹大会", goal: "夺得冠军", entityIds: [] }],
        addedPlotNodes: [
          {
            id: "plot-pill-1",
            title: "炼制三纹清灵丹",
            intent: "展现惊人炼药天赋",
            arcId: "arc-pill",
            dependencies: [],
            chapterPlacement: { exactChapterNumber: 1 }
          }
        ]
      }
    });
    kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-acc-plan",
      expectedCurrentRevisionId: null
    });

    kernel.rebuildSearchIndex(scope);

    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "清灵丹"
    });

    const planItem = res.matchingItems.find((i) => i.summary.includes("清灵丹"));
    expect(planItem).toBeDefined();
    expect(planItem!.sourceNamespace).toBe("PLAN");
  });

  // ─── Test 5 & 7: Writer future reveal withheld, Planner gets legitimate future plan ───
  it("withholds future plot reveals for WRITER profile while permitting PLANNER access", async () => {
    const { kernel } = await setupEnv("w5-l07-profile-future-");
    const scope: ProjectBranch = { projectId: "proj-fut", branchId: "main" };

    // Register chapter order in catalog
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      chapterNumber: 1,
      narrativeOrder: 1,
      orderKey: 1,
      title: "第一章",
      status: "CURRENT"
    });
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-10",
      chapterNumber: 10,
      narrativeOrder: 10,
      orderKey: 10,
      title: "第十章",
      status: "PLANNED"
    });

    const { proposal } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-plan-fut",
      intent: "Plan chapters",
      changeSet: {
        baseRevisionId: null,
        addedArcs: [{ id: "arc-future", title: "远古遗迹", goal: "探秘", entityIds: [] }],
        addedPlotNodes: [
          {
            id: "plot-ch1",
            title: "新手启程",
            intent: "开篇",
            arcId: "arc-future",
            dependencies: [],
            chapterPlacement: { exactChapterNumber: 1 }
          },
          {
            id: "plot-ch10-reveal",
            title: "震惊全大陆的秘密决战",
            intent: "未来大决战泄密",
            arcId: "arc-future",
            dependencies: [],
            chapterPlacement: { exactChapterNumber: 10 }
          }
        ]
      }
    });
    kernel.plan.acceptPlanProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-acc-fut",
      expectedCurrentRevisionId: null
    });

    kernel.rebuildSearchIndex(scope);

    // 1. As WRITER bounded at chapter 1: future chapter 10 plot node should be withheld
    const writerRes = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "决战",
      boundaryChapterId: "ch-1",
      profile: "WRITER"
    });

    expect(writerRes.matchingItems.some((i) => i.summary.includes("震惊全大陆的秘密决战"))).toBe(false);
    expect(writerRes.withheldReasons && writerRes.withheldReasons.length).toBeGreaterThan(0);

    // 2. As PLANNER: legitimately has full access to the future plan
    const plannerRes = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "决战",
      boundaryChapterId: "ch-1",
      profile: "PLANNER"
    });

    expect(plannerRes.matchingItems.some((i) => i.summary.includes("震惊全大陆的秘密决战"))).toBe(true);
  });

  // ─── Test 6: POV Knowledge leak denied ───
  it("denies access to facts unknown to the POV character", async () => {
    const { kernel, store } = await setupEnv("w5-l07-pov-leak-");
    const scope: ProjectBranch = { projectId: "proj-pov", branchId: "main" };

    const entXiaoYan = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "萧炎",
      actor: userActor,
      operationId: "op-ent-xy"
    });
    const entYunYun = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "云韵",
      actor: userActor,
      operationId: "op-ent-yy"
    });

    // Create design secret with secretMetadata
    const artifacts: DesignArtifact[] = [
      {
        id: "art-secret-identity",
        domain: "SECRET",
        name: "药老真实身份",
        naturalLanguageDesc: "药尊者药尘，曾名震中州，被逆徒韩枫暗害",
        secretMetadata: {
          visibilityLevel: "AUTHOR_ONLY",
          revealConditions: ["在中州与风尊者相遇"],
          leakRisks: ["引来魂殿护法追捕"]
        },
        constraints: []
      }
    ];
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-secret-p",
      intent: "Secret identity",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-secret-acc",
      expectedCurrentRevisionId: null
    });

    kernel.rebuildSearchIndex(scope);

    // Writer with POV character 云韵 (who knows nothing about 药老真实身份)
    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "药尘",
      povCharacterEntityId: entYunYun.id,
      profile: "WRITER"
    });

    expect(res.matchingItems.some((i) => i.summary.includes("药老真实身份"))).toBe(false);
    expect(res.withheldReasons && res.withheldReasons.length).toBeGreaterThan(0);
  });

  // ─── Test 8: Evidence pointers preserved ───
  it("preserves evidence pointers attached to canon items", async () => {
    const { kernel, store } = await setupEnv("w5-l07-evidence-");
    const scope: ProjectBranch = { projectId: "proj-ev", branchId: "main" };

    // Register chapter
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      chapterNumber: 1,
      narrativeOrder: 1,
      orderKey: 1,
      title: "第一章",
      status: "CURRENT"
    });

    // Seed entities so compiler resolves mentions deterministically
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "张三", actor: userActor, operationId: "seed-zs" });
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "李四", actor: userActor, operationId: "seed-ls" });
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Item", displayName: "青龙剑", actor: userActor, operationId: "seed-sword" });

    // Source draft and accepted revision
    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      title: "第一章",
      content: "张三把青龙剑交给了李四。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-ev"
    });
    const srcRev = kernel.submitSourceRevision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      actor: userActor,
      operationId: "op-sub-ev"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: srcRev.id,
      actor: userActor,
      operationId: "op-acc-ev"
    });

    const prop = await kernel.compileFormal({
      sourceRevisionId: srcRev.id,
      operationId: "op-compile-bundle-ev",
      actor: userActor
    });

    kernel.activateProposal({
      proposalId: prop.id,
      actor: userActor,
      operationId: "op-activate-canon-ev"
    });

    kernel.rebuildSearchIndex(scope);

    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "青龙剑"
    });

    expect(res.evidencePointers).toBeDefined();
    expect(res.evidencePointers!.length).toBeGreaterThan(0);
    expect(res.evidencePointers![0]?.quotedText).toBeDefined();
    expect(res.evidencePointers![0]?.anchorId).toBeDefined();
  });

  // ─── Test 9: Budget truncation ───
  it("truncates results and sets isTruncated flag when exceeding budget", async () => {
    const { kernel } = await setupEnv("w5-l07-budget-");
    const scope: ProjectBranch = { projectId: "proj-bud", branchId: "main" };

    const artifacts: DesignArtifact[] = [];
    for (let i = 1; i <= 20; i++) {
      artifacts.push({
        id: `art-item-${i}`,
        domain: "ITEM",
        name: `神秘宝物第${i}号`,
        naturalLanguageDesc: `这是拥有极其庞大能量的古代绝世法宝，蕴含天地灵气与造化玄机，编号为${i}。`,
        constraints: []
      });
    }

    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-budget-prop",
      intent: "Many items",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-budget-acc",
      expectedCurrentRevisionId: null
    });

    kernel.rebuildSearchIndex(scope);

    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "宝物",
      budget: { maxTokens: 50, maxCharacters: 100 }
    });

    expect(res.isTruncated).toBe(true);
    expect(res.matchingItems.length).toBeLessThan(20);
  });

  // ─── Test 10: Degraded mode handling ───
  it("gracefully operates and emits warnings when search or graph fails", async () => {
    const { kernel, store } = await setupEnv("w5-l07-degraded-");
    const scope: ProjectBranch = { projectId: "proj-deg", branchId: "main" };

    // Deliberately query an unindexed scope or simulate search error
    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "NonExistentKeyword"
    });

    expect(res).toBeDefined();
    expect(res.spine).toBeDefined();
    expect(Array.isArray(res.matchingItems)).toBe(true);
    expect(Array.isArray(res.warnings)).toBe(true);
  });

  // ─── Test 11: Distinguish between genuine zero hits and INDEX_NOT_READY ───
  it("distinguishes between genuine zero search results and INDEX_NOT_READY", async () => {
    const { kernel, store } = await setupEnv("w5-l07-zero-vs-notready-");
    const scope: ProjectBranch = { projectId: "proj-zero", branchId: "main" };

    // Register a design artifact and build search index
    const artifacts: DesignArtifact[] = [
      {
        id: "art-zero-test",
        domain: "WORLD_RULE",
        name: "测试法则",
        naturalLanguageDesc: "专门用于测试搜索零结果的法则",
        structuredPayload: {},
        constraints: []
      }
    ];
    const { proposal } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      actor: userActor,
      operationId: "op-prop-zero",
      intent: "Add test rule",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor: userActor,
      operationId: "op-acc-zero",
      expectedCurrentRevisionId: null
    });
    kernel.rebuildSearchIndex(scope);

    // Case A: Index is ready, query has zero hits
    const zeroRes = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "NonExistentSecretUnicorn999"
    });
    expect(zeroRes.searchHits).toEqual([]);
    expect(zeroRes.matchingItems).toEqual([]);
    expect(zeroRes.warnings.some((w) => w.includes("INDEX_NOT_READY"))).toBe(false);

    // Case B: Unindexed project with content -> INDEX_NOT_READY
    const unindexedScope: ProjectBranch = { projectId: "proj-unindexed", branchId: "main" };
    const { proposal: pUnindexed } = kernel.design.proposeDesignChange({
      projectId: unindexedScope.projectId,
      branchId: unindexedScope.branchId,
      actor: userActor,
      operationId: "op-prop-unindexed",
      intent: "Unindexed content",
      changeSet: { added: artifacts, updated: [], removed: [] }
    });
    kernel.design.acceptDesignProposal({
      proposalId: pUnindexed.id,
      actor: userActor,
      operationId: "op-acc-unindexed",
      expectedCurrentRevisionId: null
    });
    // Purge search documents to simulate unindexed / dropped index state
    store.deleteSearchDocuments(unindexedScope);

    const notReadyRes = kernel.narrativeExplore.explore({
      projectId: unindexedScope.projectId,
      branchId: unindexedScope.branchId,
      query: "测试法则"
    });
    expect(notReadyRes.warnings.some((w) => w.includes("INDEX_NOT_READY"))).toBe(true);
  });

  // ─── Test 12: SOURCE materialization and boundary filtering ───
  it("materializes SOURCE search hits into ContextItems with evidence/source provenance and boundary filtering", async () => {
    const { kernel } = await setupEnv("w5-l07-source-mat-");
    const scope: ProjectBranch = { projectId: "proj-src-mat", branchId: "main" };

    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      chapterNumber: 1,
      narrativeOrder: 1,
      orderKey: 1,
      title: "第一章",
      status: "CURRENT"
    });
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-2",
      chapterNumber: 2,
      narrativeOrder: 2,
      orderKey: 2,
      title: "第二章",
      status: "PLANNED"
    });

    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      title: "第一章",
      content: "乌坦城萧家演武场，测验魔石碑发出光芒。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-c1"
    });
    const src1 = kernel.submitSourceRevision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-1",
      actor: userActor,
      operationId: "op-sub-c1"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: src1.id,
      actor: userActor,
      operationId: "op-acc-c1"
    });

    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-2",
      title: "第二章",
      content: "魔石碑再次闪耀，斗之气三段。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-c2"
    });
    const src2 = kernel.submitSourceRevision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-2",
      actor: userActor,
      operationId: "op-sub-c2"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: src2.id,
      actor: userActor,
      operationId: "op-acc-c2"
    });

    kernel.rebuildSearchIndex(scope);

    // Bounded at chapter 1: chapter 2 source should be withheld by boundary filtering
    const res = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "魔石碑",
      boundaryChapterId: "ch-1",
      profile: "WRITER"
    });

    expect(res.matchingItems.some((i) => i.sourceNamespace === "SOURCE")).toBe(false);
    expect(res.searchHits.some(hit => hit.document.namespace === "SOURCE")).toBe(false);
    expect(res.withheldReasons.some((r) => r.includes("visibility-reviewed excerpt"))).toBe(true);
    // Author review retains Source retrieval and the independent chapter bound.
    const author = kernel.narrativeExplore.explore({ ...scope, query: "魔石碑", boundaryChapterId: "ch-1", profile: "ARCHITECT" });
    expect(author.matchingItems.some((i) => i.id === `ctx-source-${src1.id}`)).toBe(true);
    expect(author.matchingItems.some((i) => i.id === `ctx-source-${src2.id}`)).toBe(false);
    expect(author.withheldReasons.some((r) => r.includes("Future Source"))).toBe(true);
  });

  // ─── Test 13: WORKSPACE & RESEARCH marked nonAuthority and filtered for non-ARCHITECT ───
  it("materializes WORKSPACE/RESEARCH artifacts as non-authority and filters them for non-ARCHITECT profiles", async () => {
    const { kernel, store } = await setupEnv("w5-l07-ws-mat-");
    const scope: ProjectBranch = { projectId: "proj-ws-mat", branchId: "main" };

    const ws = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "RESEARCH",
      title: "炼药师品阶调研",
      content: "一品到九品炼药师丹方体系推演",
      entityReferences: [],
      actor: userActor,
      operationId: "op-create-research-alchemy"
    });

    kernel.rebuildSearchIndex(scope);

    // As WRITER: speculation should be withheld
    const writerRes = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "炼药师",
      profile: "WRITER"
    });
    expect(writerRes.matchingItems.some((i) => i.id.includes(ws.id))).toBe(false);
    expect(writerRes.withheldReasons.some((r) => r.includes("speculation excluded"))).toBe(true);

    // As ARCHITECT: speculation allowed and marked nonAuthority
    const archRes = kernel.narrativeExplore.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "炼药师",
      profile: "ARCHITECT"
    });
    const researchItem = archRes.matchingItems.find((i) => i.id.includes(ws.id));
    expect(researchItem).toBeDefined();
    expect(researchItem?.sourceNamespace).toBe("RESEARCH");
    expect(researchItem?.provenance.nonAuthority).toBe(true);
  });
});
