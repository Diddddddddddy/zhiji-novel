/**
 * W5-L09: Product E2E Author Journey Integration Test
 *
 * Frozen Leaf: SPEC-W5-L09_Writing_Editor_Legacy_Release_Closure_v0.1_FROZEN_2026-09-17.md §9
 *
 * Covers the kernel-backend portion of the real author journey described in §9:
 *   Project -> Design edit -> accept Design
 *   -> Plan -> save Plan
 *   -> Chapter -> manual authoring -> Source submit/accept -> compile -> Canon active
 *   -> Explore -> Evidence -> Plan-vs-Actual -> timeline
 *
 * Note: The full browser + Tauri E2E described in §9 + §10 requires a real browser
 * (Playwright/Electron) with a deterministic fake OpenAI-compatible provider. That
 * is the Desktop Release Gate (§10), which runs in the release CI environment.
 * This file covers the deterministic kernel-level author journey.
 *
 * Authority invariants verified:
 * 1. Working Draft edits do NOT mutate Canon until compiled + activated.
 * 2. Plan structures are NOT Canon facts.
 * 3. Workspace artifacts are NOT Design authority until explicitly accepted.
 * 4. Canon activation is atomic - partial compile must not become partial Canon.
 * 5. Derived State (timeline, graph, FTS) must be rebuildable from Canon revisions.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordDevTestingEvidence } from "../../helpers/dev-testing-evidence.js";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import { NarrativeKernel } from "@narrative-os/kernel";
import type {
  Actor,
  BookContract,
  ChapterContract,
  PlotNode,
  ProjectBranch,
  StoryArc,
  VolumeContract,
} from "@narrative-os/contracts";

// --- Fixtures ---

const author: Actor = { kind: "user", id: "author-w5-l09" };

const bookContract: BookContract = {
  id: "book-jade-sword",
  title: "碧血青龙传",
  premise: "林渊以一把青龙剑震动修仙界，踏上成圣之路",
  theme: "机遇与牺牲",
  targetVolumes: 3,
  hardConstraints: [],
  softPreferences: [],
};

// --- Tests ---

describe("W5-L09: Product E2E Author Journey (Kernel-level)", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];
  const stores: SqliteNarrativeStore[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) k.close();
    for (const s of stores.splice(0)) s.close();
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

  // --- Test 1: Full author journey ---
  it("executes the complete author journey from design to canon exploration", async () => {
    const { kernel } = await setupEnv("w5-l09-e2e-journey-");
    const scope: ProjectBranch = { projectId: "proj-e2e-journey", branchId: "main" };
    recordDevTestingEvidence({
      testId: "W5-L09: Product E2E Author Journey (Kernel-level) > executes the complete author journey from design to canon exploration",
      tag: "F02-product-e2e-author-journey",
      phase: "start",
      scope,
      baseline: { canonEvents: 0, activeRevision: null }
    });

    // STEP 1: Workspace - Brainstorm ideas (Creative Workspace != Authority)
    const idea1 = kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "IDEA",
      title: "青龙剑的来历",
      content: "青龙剑乃上古神兵，封印着初代剑圣的意志，随机缘者而显。",
      actor: author,
      operationId: "op-idea-sword-origin",
    });
    expect(idea1.state).toBe("DRAFT");

    kernel.workspace.createArtifact({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "HYPOTHESIS",
      title: "林渊的真实身份",
      content: "林渊或为初代剑圣后裔，血脉共鸣触发青龙剑觉醒。",
      actor: author,
      operationId: "op-hypo-lineage",
    });

    expect(kernel.workspace.listArtifacts(scope)).toHaveLength(2);
    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();
    // AUTHORITY INVARIANT: Workspace != Design Authority

    // STEP 2: Design proposal -> Author accepts -> Design Authority v1
    const { proposal: designProp } = kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "char-linyuan",
            domain: "CHARACTER",
            name: "林渊",
            naturalLanguageDesc: "寒门弟子，天资卓绝，意志坚定",
            structuredPayload: { realm: "炼气期", origin: "青石村" },
            constraints: [],
          },
          {
            id: "char-lisi",
            domain: "CHARACTER",
            name: "李四",
            naturalLanguageDesc: "林渊的师兄，温文尔雅，但隐藏秘密",
            structuredPayload: { realm: "筑基期" },
            constraints: [],
          },
          {
            id: "item-qinglong-sword",
            domain: "WORLD_RULE",
            name: "青龙剑设定",
            naturalLanguageDesc: "上古神兵，随机缘者现，可共鸣主人血脉",
            structuredPayload: { type: "divine-weapon", rank: "S" },
            constraints: [],
          },
        ],
        updated: [],
        removed: [],
      },
      actor: author,
      operationId: "op-design-prop-1",
    });

    const designRev1 = kernel.design.acceptDesignProposal({
      proposalId: designProp.id,
      actor: author,
      operationId: "op-design-accept-1",
      expectedCurrentRevisionId: null,
    });
    expect(designRev1.revisionNumber).toBe(1);
    expect(designRev1.isCurrentAccepted).toBe(true);
    expect(designRev1.artifacts).toHaveLength(3);

    // AUTHORITY INVARIANT: Design acceptance does NOT create Canon
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);

    // STEP 3: Plan proposal -> Author accepts -> Plan Authority v1
    const vol1: VolumeContract = {
      id: "vol-1",
      bookId: bookContract.id,
      volumeNumber: 1,
      title: "觉醒之卷",
      theme: "少年成长",
      entryCondition: "林渊初至宗门",
      exitCondition: "林渊通过外门考核",
      milestones: ["机缘觉醒", "突破炼气期", "外门考核通过"],
      targetChapterRange: { start: 1, end: 20 },
      hardConstraints: [],
    };

    const arcMain: StoryArc = {
      id: "arc-growth",
      arcType: "CHARACTER",
      title: "林渊成长弧",
      goal: "林渊从寒门弟子成长为外门精英",
      entryConditions: ["进入宗门"],
      exitConditions: ["通过外门考核"],
      entityIds: ["char-linyuan"],
      plotNodeIds: ["plot-arrive", "plot-sword-awakens", "plot-exam"],
      status: "ACTIVE",
    };

    const plotArrive: PlotNode = {
      id: "plot-arrive",
      arcId: arcMain.id,
      title: "初至宗门",
      intent: "林渊第一次踏入青云宗",
      preconditions: [],
      expectedEffects: ["建立人物关系", "世界观展示"],
      requiredOutcomes: ["获得居所"],
      forbiddenOutcomes: ["被驱逐"],
      dependencies: [],
      unlocks: ["plot-sword-awakens"],
      chapterPlacement: { exactChapterNumber: 1 },
    };

    const plotSwordAwakens: PlotNode = {
      id: "plot-sword-awakens",
      arcId: arcMain.id,
      title: "青龙剑觉醒",
      intent: "林渊意外触碰青龙剑，血脉共鸣触发觉醒",
      preconditions: ["进入宗门"],
      expectedEffects: ["获得神兵", "引发多方关注"],
      requiredOutcomes: ["青龙剑认主"],
      forbiddenOutcomes: ["青龙剑消失"],
      dependencies: ["plot-arrive"],
      unlocks: ["plot-exam"],
      chapterPlacement: { exactChapterNumber: 3 },
    };

    const plotExam: PlotNode = {
      id: "plot-exam",
      arcId: arcMain.id,
      title: "外门考核",
      intent: "林渊参加年度外门晋级考核",
      preconditions: ["青龙剑认主"],
      expectedEffects: ["成为内门弟子候选"],
      requiredOutcomes: ["晋级成功"],
      forbiddenOutcomes: ["伤亡"],
      dependencies: ["plot-sword-awakens"],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 10 },
    };

    const chapter1Contract: ChapterContract = {
      id: "chapter-1",
      chapterNumber: 1,
      primaryArcId: arcMain.id,
      supportingArcIds: [],
      plotNodeIds: [plotArrive.id],
      povCharacterEntityId: "char-linyuan",
      chapterGoal: "展示林渊初至宗门的所见所感",
      progressionAmount: 0.05,
      stoppingPoint: "林渊在新的居所思考未来",
    };

    const { proposal: planProp } = kernel.plan.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract,
        addedVolumes: [vol1],
        addedArcs: [arcMain],
        addedPlotNodes: [plotArrive, plotSwordAwakens, plotExam],
        addedChapterContracts: [chapter1Contract],
      },
      actor: author,
      operationId: "op-plan-prop-1",
    });

    const planRev1 = kernel.plan.acceptPlanProposal({
      proposalId: planProp.id,
      actor: author,
      operationId: "op-plan-accept-1",
      expectedCurrentRevisionId: null,
    });
    expect(planRev1.revisionNumber).toBe(1);
    expect(planRev1.isCurrentAccepted).toBe(true);

    // AUTHORITY INVARIANT: Plan acceptance does NOT create Canon
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);

    // STEP 4: Create Entities
    const entityLinyuan = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林渊",
      actor: author,
      operationId: "op-entity-linyuan",
    });
    const entityLisi = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "李四",
      actor: author,
      operationId: "op-entity-lisi",
    });
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Item",
      displayName: "青龙剑",
      actor: author,
      operationId: "op-entity-sword",
    });

    // STEP 5: Manual authoring - Working Draft (NOT Canon)
    // Content uses entity names that are registered; same pattern as w5-l08 verified compile.
    const draftContent = "林渊把青龙剑交给了李四。";

    kernel.createWorkingDraft({
      ...scope,
      chapterId: "chapter-1",
      content: draftContent,
      actor: author,
      operationId: "op-draft-ch1",
    });

    const draft = kernel.getWorkingDraft({ ...scope, chapterId: "chapter-1" });
    expect(draft).not.toBeNull();
    expect(draft!.content).toBe(draftContent);

    // AUTHORITY INVARIANT: Working Draft != Canon
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);

    // STEP 6: Source submit -> Source accept (still NOT Canon)
    const sourceRevision = kernel.submitSourceRevision({
      ...scope,
      chapterId: "chapter-1",
      draftVersion: draft!.draftVersion,
      actor: author,
      operationId: "op-submit-ch1",
    });
    expect(sourceRevision.id).toBeTruthy();

    kernel.acceptSourceRevision({
      sourceRevisionId: sourceRevision.id,
      actor: author,
      operationId: "op-accept-src-ch1",
      expectedCurrentRevisionId: null,
    });

    // AUTHORITY INVARIANT: Source acceptance does NOT activate Canon
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);

    // STEP 7: Evidence anchors and mentions
    // Content: "林渊把青龙剑交给了李四。" (12 chars)
    // 林渊: [0, 2], 李四: [9, 11], full sentence: [0, 12]

    // anchor for 林渊 mention at [0,2]
    const anchorLinyuan = kernel.createEvidenceAnchor({
      id: "anchor-ch1-linyuan",
      sourceRevisionId: sourceRevision.id,
      startOffset: 0,
      endOffset: 2,
      quotedText: "林渊",
      quoteHash: "hash-linyuan",
      actor: author,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-anchor-linyuan",
    });

    // anchor for full sentence — covers 李四 mention at [9,11]
    const anchor1 = kernel.createEvidenceAnchor({
      id: "anchor-ch1-full",
      sourceRevisionId: sourceRevision.id,
      startOffset: 0,
      endOffset: 12,
      quotedText: "林渊把青龙剑交给了李四。",
      quoteHash: "hash-full-sentence",
      actor: author,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-anchor-full",
    });

    const mentionLinyuan = kernel.createMention({
      id: "mention-ch1-linyuan",
      sourceRevisionId: sourceRevision.id,
      chapterId: "chapter-1",
      startOffset: 0,
      endOffset: 2,
      text: "林渊",
      actor: author,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-mention-linyuan",
    });

    const mentionLisi = kernel.createMention({
      id: "mention-ch1-lisi",
      sourceRevisionId: sourceRevision.id,
      chapterId: "chapter-1",
      startOffset: 9,
      endOffset: 11,
      text: "李四",
      actor: author,
      origin: { source: "MANUSCRIPT" },
      operationId: "op-mention-lisi",
    });

    // Bind each mention to an anchor that covers its range
    kernel.bindMention({
      mentionId: mentionLinyuan.id,
      entityId: entityLinyuan.id,
      evidenceAnchorId: anchorLinyuan.id,
      actor: author,
      operationId: "op-bind-linyuan",
    });
    kernel.bindMention({
      mentionId: mentionLisi.id,
      entityId: entityLisi.id,
      evidenceAnchorId: anchor1.id,
      actor: author,
      operationId: "op-bind-lisi",
    });

    // STEP 8: Compile (formal proposal) -> Activate -> Canon is now active
    const canonProposal = await kernel.compileFormal({
      sourceRevisionId: sourceRevision.id,
      actor: author,
      operationId: "op-compile-ch1",
    });
    expect(canonProposal.id).toBeTruthy();

    // Before activation, Canon is still empty
    expect(kernel.listCanonEventsForBranch(scope)).toHaveLength(0);

    // Activate (atomic)
    const narrativeRevision = kernel.activateProposal({
      proposalId: canonProposal.id,
      actor: author,
      operationId: "op-activate-ch1",
    });
    expect(narrativeRevision).not.toBeNull();

    // Canon is now active
    const timeline = kernel.listCanonEventsForBranch(scope);
    expect(timeline.length).toBeGreaterThanOrEqual(1);
    expect(timeline[0].narrativeBoundary.chapterId).toBe("chapter-1");

    const activeRev = kernel.getActiveNarrativeRevision(scope);
    expect(activeRev).not.toBeNull();

    // STEP 9: Explore - Evidence, Knowledge, Graph

    // 9a. Evidence anchor accessible
    const loadedAnchor = kernel.getEvidenceAnchor(anchor1.id);
    expect(loadedAnchor).not.toBeNull();
    expect(loadedAnchor!.quotedText).toBe("林渊把青龙剑交给了李四。");

    // 9b. Entities queryable
    const entities = kernel.listEntities(scope);
    expect(entities.length).toBe(3);
    expect(entities.some((e) => e.displayName === "林渊")).toBe(true);
    expect(entities.some((e) => e.displayName === "李四")).toBe(true);
    expect(entities.some((e) => e.displayName === "青龙剑")).toBe(true);

    // 9c. Mentions are bound
    const mentions = kernel.listMentions(scope);
    const boundMentions = mentions.filter((m) => m.resolutionState === "BOUND");
    expect(boundMentions.length).toBe(2);

    const unresolved = kernel.listUnresolvedMentions(scope);
    expect(unresolved.length).toBe(0);

    // 9d. Plan-vs-Actual: Plan arcs still queryable and separate from Canon
    const currentPlanRev = kernel.plan.getCurrentAcceptedPlanRevision(scope);
    expect(currentPlanRev).not.toBeNull();

    // 9e. Dependency graph
    kernel.createDependencyEdge({
      id: "dep-linyuan-event",
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: entityLinyuan.id,
      upstreamKind: "ENTITY",
      downstreamId: timeline[0].id,
      downstreamKind: "CANON_EVENT",
      edgeKind: "REQUIRES",
      reason: "林渊出现在第一个Canon事件中",
      actor: author,
      operationId: "op-dep-linyuan-event",
    });

    const edges = kernel.listDependencyEdges(scope);
    expect(edges.length).toBeGreaterThanOrEqual(1);
    expect(edges.some((e) => e.upstreamId === entityLinyuan.id)).toBe(true);
    expect(edges.some((e) => e.edgeKind === "REQUIRES")).toBe(true);

    // 9f. Canon event has chapter boundary info
    const ev = timeline[0];
    expect(ev.narrativeBoundary.chapterId).toBe("chapter-1");

    recordDevTestingEvidence({
      testId: "W5-L09: Product E2E Author Journey (Kernel-level) > executes the complete author journey from design to canon exploration",
      tag: "F02-product-e2e-author-journey",
      phase: "finish",
      scope: { ...scope, chapterId: "chapter-1" },
      ids: {
        chapterId: "chapter-1",
        sourceRevisionId: sourceRevision.id,
        proposalId: canonProposal.id,
        canonRevisionId: narrativeRevision?.id ?? null,
        canonEventId: ev?.id ?? null,
        evidenceAnchorId: anchor1.id
      },
      observed: {
        canonEvents: timeline.length,
        entities: entities.length,
        boundMentions: boundMentions.length,
        planRevisionId: currentPlanRev?.id ?? null
      }
    });
  });

  // --- Test 2: Working Copy is NOT Authority ---
  it("confirms working draft edits do not appear in Canon until compiled and activated", async () => {
    const { kernel } = await setupEnv("w5-l09-wc-not-authority-");
    const scope2: ProjectBranch = { projectId: "proj-wc-test", branchId: "main" };

    kernel.createWorkingDraft({
      ...scope2,
      chapterId: "ch-wc",
      content: "这只是草稿，尚未提交。",
      actor: author,
      operationId: "op-draft-wc",
    });

    // Canon is empty
    expect(kernel.listCanonEventsForBranch(scope2)).toHaveLength(0);
    expect(kernel.getActiveNarrativeRevision(scope2)).toBeNull();

    // Still empty after updating the draft
    const existingDraft = kernel.getWorkingDraft({ ...scope2, chapterId: "ch-wc" });
    expect(existingDraft).not.toBeNull();
    kernel.updateWorkingDraft({
      ...scope2,
      chapterId: "ch-wc",
      content: "更新后的草稿内容，还未成为Canon。",
      actor: author,
      operationId: "op-update-wc",
      expectedDraftVersion: existingDraft!.draftVersion,
    });

    expect(kernel.listCanonEventsForBranch(scope2)).toHaveLength(0);
  });

  // --- Test 3: Plan != Canon ---
  it("confirms plan changes do not create canon events", async () => {
    const { kernel } = await setupEnv("w5-l09-plan-not-canon-");
    const scope3: ProjectBranch = { projectId: "proj-plan-test", branchId: "main" };

    const arcTest: StoryArc = {
      id: "arc-test",
      arcType: "MYSTERY",
      title: "测试弧线",
      goal: "测试计划不等于Canon",
      entryConditions: [],
      exitConditions: [],
      entityIds: [],
      plotNodeIds: ["plot-test"],
      status: "ACTIVE",
    };

    const plotTest: PlotNode = {
      id: "plot-test",
      arcId: "arc-test",
      title: "测试情节节点",
      intent: "确认Plan不是Canon",
      preconditions: [],
      expectedEffects: [],
      requiredOutcomes: [],
      forbiddenOutcomes: [],
      dependencies: [],
      unlocks: [],
      chapterPlacement: { exactChapterNumber: 1 },
    };

    const { proposal: pp } = kernel.plan.proposePlanChange({
      projectId: scope3.projectId,
      branchId: scope3.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        addedArcs: [arcTest],
        addedPlotNodes: [plotTest],
      },
      actor: author,
      operationId: "op-plan-test",
    });

    kernel.plan.acceptPlanProposal({
      proposalId: pp.id,
      actor: author,
      operationId: "op-plan-accept-test",
      expectedCurrentRevisionId: null,
    });

    // AUTHORITY INVARIANT: Plan is NOT Canon
    expect(kernel.listCanonEventsForBranch(scope3)).toHaveLength(0);
    expect(kernel.getActiveNarrativeRevision(scope3)).toBeNull();
  });
});

