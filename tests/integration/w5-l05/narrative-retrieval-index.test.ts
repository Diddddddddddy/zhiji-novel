import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import { NarrativeKernel, SearchIndexer } from "@narrative-os/kernel";
import type {
  Actor,
  CanonEvent,
  DesignArtifact,
  DerivedProjectionBuildState,
  NarrativeBoundary,
  NarrativeSearchDocument,
  PlanRevision,
  ProjectBranch,
  WorkspaceArtifact
} from "@narrative-os/contracts";

describe("W5-L05 Narrative Retrieval Index V1", () => {
  const paths: string[] = [];
  const databases: DatabaseSync[] = [];
  const kernels: NarrativeKernel[] = [];
  const stores: SqliteNarrativeStore[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    for (const db of databases.splice(0)) {
      db.close();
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

  const searchDocument = (id: string, scope: ProjectBranch, title: string): NarrativeSearchDocument => ({
    id,
    projectId: scope.projectId,
    branchId: scope.branchId,
    namespace: "DESIGN",
    authorityId: id,
    revisionId: null,
    chapterId: null,
    orderKey: null,
    entityIds: [],
    arcIds: [],
    plotIds: [],
    evidenceAnchorIds: [],
    contentHash: `hash:${title}`,
    visibilityMetadata: null,
    title,
    summary: title,
    body: title,
    createdAt: 1,
    updatedAt: 1
  });

  const readySearchState = (scope: ProjectBranch, fingerprint: string, at: number): DerivedProjectionBuildState => ({
    ...scope,
    projectionKind: "SEARCH",
    namespace: "DESIGN",
    authorityFingerprint: fingerprint,
    successfulAuthorityFingerprint: fingerprint,
    lastSuccessfulAt: at,
    status: "READY",
    error: null,
    startedAt: at - 1,
    completedAt: at,
    updatedAt: at
  });

  // ─── Test 1: Chinese term search ───

  it("Chinese term search finds matching documents via FTS and substring", async () => {
    const { store, kernel } = await setupEnv("w5-l05-chinese-");
    const scope: ProjectBranch = { projectId: "proj-cn", branchId: "main" };

    // Insert search documents directly
    const docs: NarrativeSearchDocument[] = [
      {
        id: "doc:DESIGN:art-sword",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: "art-sword",
        entityIds: ["item-sword"],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "hash-sword",
        title: "青釭剑",
        summary: "[ITEM] 曹操随身佩戴的削铁如泥的神兵宝剑",
        body: "青釭剑与倚天剑并称绝世双剑，锋利无比，削铁如泥。",
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      {
        id: "doc:CANON:ev-liangshan",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "CANON",
        authorityId: "ev-liangshan",
        chapterId: "10",
        orderKey: 10,
        entityIds: ["char-linchong", "loc-liangshan"],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: ["anc-10-1"],
        contentHash: "hash-liangshan",
        title: "林冲雪夜上梁山 (Chapter 10)",
        summary: "[Canon] 林冲在大雪纷飞之夜投奔水泊梁山",
        body: "林冲在梁山水泊雪夜上梁山，被逼无奈落草为寇。",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ];

    const res = store.upsertSearchDocuments(docs);
    expect(res.inserted).toBe(2);

    // Search 3+ chars: "梁山水泊" -> FTS trigram match
    const r1 = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "梁山水泊"
    });
    expect(r1.length).toBeGreaterThan(0);
    expect(r1[0].document.id).toBe("doc:CANON:ev-liangshan");
    expect(r1[0].score).toBeGreaterThan(0);

    // Search 2 chars: "青釭" -> Substring / Title match
    const r2 = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "青釭"
    });
    expect(r2.length).toBeGreaterThan(0);
    expect(r2[0].document.title).toBe("青釭剑");
  });

  // ─── Test 2: Alias search ───

  it("Alias search finds document via exact alias match", async () => {
    const { store } = await setupEnv("w5-l05-alias-");
    const scope: ProjectBranch = { projectId: "proj-alias", branchId: "main" };

    // Register an entity with an alias
    const entity = store.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林冲",
      actor: userActor,
      operationId: "op-create-lin"
    });

    store.addAlias({
      entityId: entity.id,
      alias: "豹子头",
      actor: userActor,
      operationId: "op-alias-lin"
    });

    // Add search document bound to this entity
    store.upsertSearchDocuments([
      {
        id: "doc:DESIGN:linchong",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: entity.id,
        entityIds: [entity.id],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "hash-lin",
        title: "林冲设定卡",
        summary: "[CHARACTER] 八十万禁军枪棒教头",
        body: "武艺高强，为人隐忍，后被高俅陷害。",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]);

    // Search using the alias "豹子头"
    const results = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "豹子头"
    });

    expect(results.length).toBe(1);
    expect(results[0].document.id).toBe("doc:DESIGN:linchong");
    expect(results[0].matchReason).toContain("EXACT_ALIAS");
  });

  // ─── Test 3: Same-name entities remain distinct ───

  it("Same-name entities remain distinct across search documents", async () => {
    const { store } = await setupEnv("w5-l05-same-name-");
    const scope: ProjectBranch = { projectId: "proj-distinct", branchId: "main" };

    // Create two entities with same name but distinct IDs
    const e1 = store.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      actor: userActor,
      operationId: "op-create-zs1"
    });

    const e2 = store.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      actor: userActor,
      operationId: "op-create-zs2"
    });

    expect(e1.id).not.toBe(e2.id);

    store.upsertSearchDocuments([
      {
        id: `doc:DESIGN:${e1.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: e1.id,
        entityIds: [e1.id],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "hash-zs1",
        title: "张三 (铁匠)",
        summary: "村头铁匠",
        body: "专精锻造兵刃",
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      {
        id: `doc:DESIGN:${e2.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: e2.id,
        entityIds: [e2.id],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "hash-zs2",
        title: "张三 (捕快)",
        summary: "京城捕快",
        body: "专精缉拿盗贼",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]);

    // Search by specific entityId
    const resFiltered = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "张三",
      entityIds: [e1.id]
    });

    expect(resFiltered.length).toBe(1);
    expect(resFiltered[0].document.id).toBe(`doc:DESIGN:${e1.id}`);
    expect(resFiltered[0].document.authorityId).toBe(e1.id);
  });

  // ─── Test 4: Namespace filtering ───

  it("Namespace filtering restricts results to requested namespaces", async () => {
    const { store } = await setupEnv("w5-l05-ns-");
    const scope: ProjectBranch = { projectId: "proj-ns", branchId: "main" };

    store.upsertSearchDocuments([
      {
        id: "doc:DESIGN:item",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: "art-1",
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h1",
        title: "魔法权杖",
        summary: "古代法器",
        body: "蕴含强大的火焰魔力",
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      {
        id: "doc:PLAN:plot",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: "plot-1",
        entityIds: [],
        arcIds: [],
        plotIds: ["plot-1"],
        evidenceAnchorIds: [],
        contentHash: "h2",
        title: "夺取魔法权杖",
        summary: "主角潜入地牢",
        body: "剧情节点：主角夺取魔法权杖引发地震",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]);

    // Filter to DESIGN only
    const designResults = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "魔法权杖",
      namespaces: ["DESIGN"]
    });
    expect(designResults.length).toBe(1);
    expect(designResults[0].document.namespace).toBe("DESIGN");

    // Filter to PLAN only
    const planResults = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "魔法权杖",
      namespaces: ["PLAN"]
    });
    expect(planResults.length).toBe(1);
    expect(planResults[0].document.namespace).toBe("PLAN");
  });

  // ─── Test 5: Revision filtering ───

  it("Revision filtering excludes documents from mismatching revisions", async () => {
    const { store } = await setupEnv("w5-l05-rev-");
    const scope: ProjectBranch = { projectId: "proj-rev", branchId: "main" };

    store.upsertSearchDocuments([
      {
        id: "doc:DESIGN:rev1",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: "art-1",
        revisionId: "rev-v1",
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h1",
        title: "设定版本一",
        summary: "最初世界观",
        body: "世界包含五大王国",
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      {
        id: "doc:DESIGN:rev2",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: "art-1",
        revisionId: "rev-v2",
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h2",
        title: "设定版本二",
        summary: "重构世界观",
        body: "世界重组为七大城邦",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]);

    const resultsV2 = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "世界",
      revisionId: "rev-v2"
    });

    expect(resultsV2.length).toBe(1);
    expect(resultsV2[0].document.revisionId).toBe("rev-v2");
  });

  // ─── Test 6: Chapter metadata filtering ───

  it("Chapter metadata correctly indexes chapterId and filters by boundary", async () => {
    const { store } = await setupEnv("w5-l05-ch-");
    const scope: ProjectBranch = { projectId: "proj-ch", branchId: "main" };

    store.upsertSearchDocuments([
      {
        id: "doc:SOURCE:ch1",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "SOURCE",
        authorityId: "src-1",
        chapterId: "1",
        orderKey: 1,
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h1",
        title: "第一章 启程",
        summary: "少年离开故乡",
        body: "那是命运旅途的开始，少年背上行囊踏出村庄。",
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      {
        id: "doc:SOURCE:ch2",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "SOURCE",
        authorityId: "src-2",
        chapterId: "2",
        orderKey: 2,
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h2",
        title: "第二章 迷雾森林",
        summary: "少年遭遇森林恶兽",
        body: "迷雾森林中充满未知凶险，少年举起短剑迎敌。",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]);

    const filtered = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "少年",
      boundaryChapterId: "2"
    });

    expect(filtered.length).toBe(1);
    expect(filtered[0].document.chapterId).toBe("2");
  });

  // ─── Test 7: Evidence pointers preservation ───

  it("Evidence pointers are preserved on indexed canon and source documents", async () => {
    const { store } = await setupEnv("w5-l05-evidence-");
    const scope: ProjectBranch = { projectId: "proj-ev", branchId: "main" };

    const doc: NarrativeSearchDocument = {
      id: "doc:CANON:ev-with-anchor",
      projectId: scope.projectId,
      branchId: scope.branchId,
      namespace: "CANON",
      authorityId: "ev-anchor-1",
      chapterId: "5",
      orderKey: 5,
      entityIds: ["char-hero"],
      arcIds: [],
      plotIds: [],
      evidenceAnchorIds: ["anchor-ch5-para3", "anchor-ch5-para4"],
      contentHash: "hash-ev-anchor",
      title: "斩杀恶龙事件",
      summary: "英雄在深渊之底刺穿恶龙心脏",
      body: "英雄在深渊之底刺穿恶龙心脏，确凿发生于第五章。",
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    store.upsertSearchDocuments([doc]);

    const retrieved = store.getSearchDocument(doc.id);
    expect(retrieved).not.toBeNull();
    expect(retrieved?.evidenceAnchorIds).toEqual(["anchor-ch5-para3", "anchor-ch5-para4"]);

    const searchRes = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "斩杀恶龙"
    });
    expect(searchRes[0].document.evidenceAnchorIds).toContain("anchor-ch5-para3");
  });

  // ─── Test 8: Incremental update & content-hash no-op ───

  it("Incremental update skips identical documents via content-hash check", async () => {
    const { store } = await setupEnv("w5-l05-incremental-");
    const scope: ProjectBranch = { projectId: "proj-inc", branchId: "main" };

    const doc1: NarrativeSearchDocument = {
      id: "doc:DESIGN:art-castle",
      projectId: scope.projectId,
      branchId: scope.branchId,
      namespace: "DESIGN",
      authorityId: "art-castle",
      entityIds: [],
      arcIds: [],
      plotIds: [],
      evidenceAnchorIds: [],
      contentHash: "hash-castle-v1",
      title: "黑色城堡",
      summary: "北方孤峰上的要塞",
      body: "矗立于风暴之巅的巍峨古堡",
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    // First insert: inserted = 1
    const res1 = store.upsertSearchDocuments([doc1]);
    expect(res1.inserted).toBe(1);
    expect(res1.skipped).toBe(0);

    // Second insert with identical hash: skipped = 1
    const res2 = store.upsertSearchDocuments([doc1]);
    expect(res2.inserted).toBe(0);
    expect(res2.skipped).toBe(1);

    // Third insert with modified hash: updated = 1
    const doc1Updated: NarrativeSearchDocument = {
      ...doc1,
      contentHash: "hash-castle-v2",
      body: "矗立于风暴之巅的巍峨古堡，已被战火焚毁"
    };
    const res3 = store.upsertSearchDocuments([doc1Updated]);
    expect(res3.updated).toBe(1);
    expect(res3.skipped).toBe(0);

    const check = store.getSearchDocument(doc1.id);
    expect(check?.body).toContain("战火焚毁");
  });

  // ─── Test 9: Full rebuild equivalence (incremental index == full rebuild) ───

  it("Full rebuild equivalence: incremental result matches full rebuild result", async () => {
    const { kernel, store } = await setupEnv("w5-l05-rebuild-");
    const scope: ProjectBranch = { projectId: "proj-rebuild", branchId: "main" };

    // Create accepted design change in kernel
    const propRes = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-kingdom",
            name: "晨曦王国",
            domain: "WORLD",
            naturalLanguageDesc: "东方的大型人族国度",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: userActor,
      operationId: "op-design-p"
    });

    kernel.design.acceptDesignProposal({
      proposalId: propRes.proposal.id,
      expectedCurrentRevisionId: null,
      actor: userActor,
      operationId: "op-design-accept"
    });

    // Run incremental index
    const incRes = kernel.searchIndexer.incrementalUpdate(scope, "DESIGN");
    expect(incRes.totalIndexed).toBe(1);

    const docsAfterInc = store.listSearchDocuments(scope, { namespace: "DESIGN" });

    // Run full rebuild
    const rebuildRes = kernel.searchIndexer.rebuildIndex(scope, "DESIGN");
    expect(rebuildRes.totalIndexed).toBe(1);

    const docsAfterRebuild = store.listSearchDocuments(scope, { namespace: "DESIGN" });

    // Invariant: incremental index result == full rebuild result
    expect(docsAfterRebuild.length).toBe(docsAfterInc.length);
    expect(docsAfterRebuild[0].id).toBe(docsAfterInc[0].id);
    expect(docsAfterRebuild[0].contentHash).toBe(docsAfterInc[0].contentHash);
  });

  // ─── Test 10: Working copy exclusion ───

  it("Working copy is NOT indexed in search documents", async () => {
    const { kernel, store } = await setupEnv("w5-l05-working-copy-");
    const scope: ProjectBranch = { projectId: "proj-wc", branchId: "main" };

    // Create an uncommitted working draft
    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "1",
      title: "草稿秘密未发布章节",
      content: "秘密内容：藏宝图埋在后山古树下。",
      authoringState: "IN_PROGRESS",
      draftVersion: 1,
      origin: "user",
      actor: userActor,
      operationId: "op-create-draft-1"
    });

    // Rebuild index
    kernel.searchIndexer.rebuildIndex(scope);

    // Search for the draft's unique phrase
    const res = store.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "藏宝图埋在后山"
    });

    // Must be completely empty: transient working draft must NOT be indexed
    expect(res).toEqual([]);
  });

  // ─── Test 11: Index deletion cannot damage Authority ───

  it("Deleting search index documents does not damage underlying Authority", async () => {
    const { kernel, store } = await setupEnv("w5-l05-authority-safety-");
    const scope: ProjectBranch = { projectId: "proj-safe", branchId: "main" };

    // Create accepted design revision
    const corePropRes = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-core",
            name: "核心权威设定",
            domain: "WORLD_RULE",
            naturalLanguageDesc: "不可违背的世界法则",
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: userActor,
      operationId: "op-design-core"
    });

    kernel.design.acceptDesignProposal({
      proposalId: corePropRes.proposal.id,
      expectedCurrentRevisionId: null,
      actor: userActor,
      operationId: "op-accept-core"
    });

    // Index it
    kernel.searchIndexer.rebuildIndex(scope);
    expect(store.listSearchDocuments(scope).length).toBe(1);

    // Now wipe out search index completely
    store.deleteSearchDocuments(scope);
    expect(store.listSearchDocuments(scope).length).toBe(0);

    // Authority must remain intact and valid
    const activeDesign = kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(activeDesign).not.toBeNull();
    expect(activeDesign?.artifacts.length).toBe(1);
    expect(activeDesign?.artifacts[0].name).toBe("核心权威设定");
  });

  // ─── Test 12: Index stats query ───

  it("Search index stats correctly reports total and per-namespace counts", async () => {
    const { store } = await setupEnv("w5-l05-stats-");
    const scope: ProjectBranch = { projectId: "proj-stats", branchId: "main" };

    store.upsertSearchDocuments([
      {
        id: "doc:DESIGN:1",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN",
        authorityId: "a1",
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h1",
        title: "设定1",
        summary: "概述1",
        body: "正文1",
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      {
        id: "doc:PLAN:1",
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: "p1",
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        contentHash: "h2",
        title: "计划1",
        summary: "概述2",
        body: "正文2",
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
    ]);

    const stats = store.getSearchIndexStats(scope);
    expect(stats.totalDocuments).toBe(2);
    expect(stats.byNamespace.DESIGN).toBe(1);
    expect(stats.byNamespace.PLAN).toBe(1);
    expect(stats.byNamespace.CANON).toBe(0);
    expect(stats.lastRebuiltAt).toBeGreaterThan(0);
  });

  // ─── Test 17: SOURCE index rebuild across branch without chapterId: '' bug ───

  it("SOURCE index rebuild indexes all chapter source revisions across branch without chapterId: '' bug", async () => {
    const { store, kernel } = await setupEnv("w5-l05-source-rebuild-");
    const scope: ProjectBranch = { projectId: "proj-src-rebuild", branchId: "main" };

    // Register two chapters with real IDs
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-real-alpha",
      narrativeOrder: 1,
      title: "赤壁鏖战",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-real-beta",
      narrativeOrder: 2,
      title: "华容道义释曹操",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });



    // Create draft and submit source for both
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-real-alpha",
      title: "赤壁之战初稿",
      content: "周瑜火烧赤壁，曹操八十三万大军灰飞烟灭。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-1"
    });
    kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-real-alpha",
      actor: userActor,
      operationId: "op-sub-1"
    });

    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-real-beta",
      title: "华容道初稿",
      content: "关云长在华容道义释曹操，放走曹军残部。",
      authoringState: "IN_PROGRESS",
      origin: "user",
      actor: userActor,
      operationId: "op-draft-2"
    });
    kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-real-beta",
      actor: userActor,
      operationId: "op-sub-2"
    });


    // Now rebuild search index for branch
    const searchIndexer = new SearchIndexer(store);
    searchIndexer.rebuildIndex(scope);


    // Both source revisions must be indexed in SOURCE namespace
    const stats = store.getSearchIndexStats(scope);
    expect(stats.byNamespace.SOURCE).toBe(2);

    // Both chapters must be searchable
    const r1 = store.search({ ...scope, query: "八十三万大军" });
    expect(r1.length).toBeGreaterThan(0);
    const r2 = store.search({ ...scope, query: "关云长" });
    expect(r2.length).toBeGreaterThan(0);
  });

  it.each([
    ["search document insertion", "CREATE TRIGGER fail_search_doc BEFORE INSERT ON narrative_search_documents WHEN NEW.id = 'doc:DESIGN:new' BEGIN SELECT RAISE(ABORT, 'injected document failure'); END;"],
    ["READY build-state save", "CREATE TRIGGER fail_search_ready_insert BEFORE INSERT ON derived_projection_builds WHEN NEW.projection_kind = 'SEARCH' AND NEW.namespace = 'DESIGN' AND NEW.status = 'READY' BEGIN SELECT RAISE(ABORT, 'injected search state failure'); END; CREATE TRIGGER fail_search_ready_update BEFORE UPDATE ON derived_projection_builds WHEN NEW.projection_kind = 'SEARCH' AND NEW.namespace = 'DESIGN' AND NEW.status = 'READY' BEGIN SELECT RAISE(ABORT, 'injected search state failure'); END;"]
  ])("rolls back namespace documents and build state when %s fails", async (_failure, trigger) => {
    const { store, dataDir } = await setupEnv("w5-l05-search-atomic-");
    const scope: ProjectBranch = { projectId: "search-atomic-project", branchId: "main" };
    const db = new DatabaseSync(join(dataDir, "authority.sqlite"));
    databases.push(db);
    const previousDocument = searchDocument("doc:DESIGN:old", scope, "Ancient jade shield");
    const previousState = readySearchState(scope, "fingerprint-old", 10);
    store.replaceSearchNamespace(scope, "DESIGN", [previousDocument], { buildState: previousState });
    db.exec(trigger);

    expect(() => store.replaceSearchNamespace(scope, "DESIGN", [
      searchDocument("doc:DESIGN:new", scope, "New silver spear")
    ], { buildState: readySearchState(scope, "fingerprint-new", 20) })).toThrow(/injected/);

    expect(store.listSearchDocuments(scope, { namespace: "DESIGN" })).toEqual([previousDocument]);
    expect(store.getDerivedProjectionBuildState(scope, "SEARCH", "DESIGN")).toEqual(previousState);
    expect(store.search({ ...scope, query: "Ancient" }).map((result) => result.document.id)).toEqual([previousDocument.id]);
    expect(store.search({ ...scope, query: "silver" }).map((result) => result.document.id)).toEqual([]);
  });

  it("keeps accepted Design successful when Search replacement fails, then recovers the namespace", async () => {
    const { store, kernel, dataDir } = await setupEnv("w5-l05-search-recovery-");
    const scope: ProjectBranch = { projectId: "search-recovery-project", branchId: "main" };
    const db = new DatabaseSync(join(dataDir, "authority.sqlite"));
    databases.push(db);
    const firstArtifact: DesignArtifact = {
      id: "artifact:first",
      domain: "WORLD",
      name: "Old star system",
      naturalLanguageDesc: "The original searchable world setting.",
      structuredPayload: {},
      constraints: []
    };
    const firstProposal = kernel.design.proposeDesignChange({
      ...scope,
      actor: userActor,
      operationId: "search-recovery-first-proposal",
      intent: "Create initial design",
      changeSet: { added: [firstArtifact], updated: [], removed: [] }
    }).proposal;
    const firstRevision = kernel.design.acceptDesignProposal({
      proposalId: firstProposal.id,
      actor: userActor,
      operationId: "search-recovery-first-accept",
      expectedCurrentRevisionId: null
    });
    const previousDocuments = store.listSearchDocuments(scope, { namespace: "DESIGN" });
    const previousState = store.getDerivedProjectionBuildState(scope, "SEARCH", "DESIGN")!;
    expect(previousDocuments).toHaveLength(1);
    expect(previousState.status).toBe("READY");

    db.exec("CREATE TRIGGER fail_search_doc BEFORE INSERT ON narrative_search_documents WHEN NEW.id = 'doc:DESIGN:search-recovery-project:main:artifact:second' BEGIN SELECT RAISE(ABORT, 'injected search replacement failure'); END;");
    const secondProposal = kernel.design.proposeDesignChange({
      ...scope,
      baseRevisionId: firstRevision.id,
      actor: userActor,
      operationId: "search-recovery-second-proposal",
      intent: "Add another searchable design artifact",
      changeSet: {
        baseRevisionId: firstRevision.id,
        added: [{
          id: "artifact:second",
          domain: "WORLD",
          name: "New star system",
          naturalLanguageDesc: "The second world setting.",
          structuredPayload: {},
          constraints: []
        }],
        updated: [],
        removed: []
      }
    }).proposal;

    const secondRevision = kernel.design.acceptDesignProposal({
      proposalId: secondProposal.id,
      actor: userActor,
      operationId: "search-recovery-second-accept",
      expectedCurrentRevisionId: firstRevision.id
    });

    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)?.id).toBe(secondRevision.id);
    expect(kernel.design.listDesignRevisions(scope)).toHaveLength(2);
    expect(store.listSearchDocuments(scope, { namespace: "DESIGN" })).toEqual(previousDocuments);
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) =>
      state.projectionKind === "SEARCH" && state.namespace === "DESIGN"
    )).toMatchObject({
      status: "FAILED",
      successfulAuthorityFingerprint: previousState.successfulAuthorityFingerprint,
      error: expect.stringContaining("injected search replacement failure")
    });

    db.exec("DROP TRIGGER fail_search_doc;");
    kernel.rebuildSearchIndex(scope, "DESIGN");

    expect(store.listSearchDocuments(scope, { namespace: "DESIGN" })).toHaveLength(2);
    expect(store.getDerivedProjectionBuildState(scope, "SEARCH", "DESIGN")).toMatchObject({ status: "READY" });
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)?.id).toBe(secondRevision.id);
    expect(kernel.design.listDesignRevisions(scope)).toHaveLength(2);
  });
});
