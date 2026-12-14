import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeWorkingTextHash } from "@narrative-os/contracts";
import { createRuntime } from "@narrative-os/runtime";
import {
  MockModelProvider,
  createNarrativeTools,
  renderLayeredNarrativeContext
} from "@narrative-os/agent-adapter";
import { ChapterConsolidationService } from "../../../apps/runtime/src/chapter-consolidation-service.js";
import { extractCleanManuscript } from "../../../apps/studio/src/utils/pi-content-format.js";

describe("W9-L02 Codex Audit Remediation (Adversarial)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it("Blocking 1: rejects lockCanonDigest without ACCEPTED source, and promotes only ACCEPTED content when newer draft exists", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w9-b1-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-b1", branchId: "main" };
    const kernel = runtime.kernel;
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第1章", createdAt: 100 });
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "尚未提交审核的草稿内容。",
      actor: { kind: "user", id: "author" },
      operationId: "op-b1-1"
    });

    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    await expect(svc.lockCanonDigest(scope, "ch-1")).rejects.toThrow(/CANON_SOURCE_REQUIRED/);

    // Submit & accept v1, then edit draft to v2 without submitting
    const sub = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-b1-sub" });
    const acc = kernel.acceptSourceRevision({
      sourceRevisionId: sub.id,
      expectedCurrentRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-b1-acc"
    });
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "这是新版草稿，绝对不能混入CANON。",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-b1-upd"
    });

    // Consolidate draft v2 first (creates DRAFT overlay for v2)
    await svc.consolidateDraft(scope, "ch-1");
    // Lock CANON must ignore DRAFT v2 and digest ACCEPTED v1
    const canonRes = await svc.lockCanonDigest(scope, "ch-1");
    expect(canonRes.digest.authorityTier).toBe("CANON");
    expect(canonRes.digest.revisionId).toBe(acc.id);
    expect(canonRes.digest.digestL1).not.toContain("绝对不能混入CANON");
  });

  it("Blocking 2 & Medium 1: blocks WRITER spoiler bypasses across tools, NovelGraph, WikiGraph, prompt-composer, and backlinks", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w9-b2-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-b2", branchId: "main" };
    const kernel = runtime.kernel;
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第1章", createdAt: 100 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-9", narrativeOrder: 9, title: "第9章", createdAt: 109 });
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "第1章草稿正文",
      actor: { kind: "user", id: "author" },
      operationId: "op-b2-d1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-b2-s1" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-b2-a1" });
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "第1章未审核新草稿",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-b2-d2"
    });

    const publicEntry = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "江渡",
      contentMarkdown: "主角，关联 [[实验室真相]]",
      authorityTier: "CANON"
    });
    const secretEntry = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "实验室真相",
      contentMarkdown: "秘密核心词：实验舱07号",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 9,
      safeSummaryPrompt: "表面无异常",
      authorityTier: "CANON"
    });
    const draftOnlyEntry = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "草稿路人",
      contentMarkdown: "关联 [[江渡]]",
      authorityTier: "DRAFT"
    });
    const thread = kernel.upsertWikiThreadPage({
      ...scope,
      title: "身份悬疑线",
      summaryL0: "剧透摘要：第9章揭晓实验舱",
      focusPrompt: "追踪身份",
      linkedWikiIds: [publicEntry.id, secretEntry.id],
      chapterRangeStart: 1,
      authorNotes: "作者私密批注：实验舱第9章才暴露",
      plannedBlueprintMarkdown: "未来蓝图：第9章苏醒",
      compiledActualMarkdown: "实绩",
      citations: [
        { chapterId: "ch-1", chapterOrder: 1, chapterTitle: "第1章", quote: "Ch1正常线索", authorityTier: "CANON" },
        { chapterId: "ch-9", chapterOrder: 9, chapterTitle: "第9章", quote: "Ch9实验舱剧透", authorityTier: "CANON" }
      ]
    });

    // 1. Medium 1: CANON-only listEntries must not leak draftOnlyEntry into backlinks
    const canonList = kernel.listTemporalWikiEntries({ ...scope, includeDraftOverlay: false });
    const canonJiang = canonList.find((e) => e.id === publicEntry.id)!;
    expect(canonJiang.backlinks?.some((b) => b.sourceId === draftOnlyEntry.id)).toBe(false);

    // 2. Graph builder with revealSpoilers: false must drop secretEntry title & outbound edge
    const graph = kernel.buildWikiRelationGraph({ ...scope, chapterOrderMax: 1, includeDraftOverlay: false, revealSpoilers: false });
    const secretNode = graph.nodes.find((n) => n.id === secretEntry.id);
    expect(secretNode?.redactedAtBoundary).toBe(true);
    expect(secretNode?.title).not.toContain("实验室真相");
    expect(graph.edges.some((e) => e.targetId === secretEntry.id || e.sourceId === secretEntry.id)).toBe(false);

    // 3. NovelGraph.explore with revealSpoilers: false must hide thread authorNotes & future summaryL0
    const explore = kernel.novelGraph.explore({
      ...scope,
      query: "身份",
      boundaryChapterOrder: 1,
      includeDraftOverlay: false,
      revealSpoilers: false,
      role: "WRITER"
    });
    expect(explore.matchedThreads.every((t) => t.authorNotes === "" && !t.summaryL0.includes("第9章揭晓实验舱"))).toBe(true);

    // 4. Prompt composer must hide authorNotes for WRITER
    const ledger = kernel.getStoryProgressLedger(scope, { boundaryChapterOrder: 1, includeDraftOverlay: false });
    const prompt = renderLayeredNarrativeContext({
      ...scope,
      role: "WRITER",
      ledger,
      triggeredWiki: { boundaryChapterOrder: 1, includeDraftOverlay: false, tokenBudget: 1000, usedTokens: 0, triggered: [], omittedIds: [] },
      threadIndexL0: [thread],
      pinnedThreads: [thread],
      previousChapterTail: null,
      workingFocus: null
    });
    expect(prompt).not.toContain("作者私密批注");

    // 5. Tools in WRITER discussion mode at Ch1 with includeDraftOverlay: false
    const tools = createNarrativeTools(kernel, {
      scope,
      getRole: () => "WRITER",
      getDiscussionBoundary: () => ({ chapterId: "ch-1", chapterOrder: 1, includeDraftOverlay: false })
    });

    const wikiReadRes = await tools.get("wiki_read")!.execute({ title: "实验室真相" }) as any;
    expect(wikiReadRes.redacted).toBe(true);
    expect(JSON.stringify(wikiReadRes)).not.toContain("实验舱07号");

    const wikiSearchRes = await tools.get("wiki_search")!.execute({ query: "实验舱07号" }) as any[];
    expect(wikiSearchRes).toHaveLength(0);

    const threadReadRes = await tools.get("wiki_thread_read")!.execute({ threadId: thread.id }) as any;
    expect(threadReadRes.plannedBlueprintRedacted).toBe(true);
    expect(threadReadRes.authorNotes).toBeUndefined();
    expect(threadReadRes.citations).toHaveLength(1);

    const msReadRes = await tools.get("manuscript_read")!.execute({ chapterId: "ch-1" }) as any;
    expect(msReadRes.content).toBe("第1章草稿正文");
  });

  it("High 1, 2, 3, 4, 5: concurrent consolidation guard, proposal scope/status lock, loop history isolation, clean prose & offline drift honesty", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w9-h15-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-h", branchId: "main" };
    const kernel = runtime.kernel;
    for (let i = 1; i <= 3; i += 1) {
      kernel.registerChapterOrder({ ...scope, chapterId: `ch-${i}`, narrativeOrder: i, title: `第${i}章`, createdAt: 100 + i });
    }
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "旧版正文：老铁匠登场。",
      actor: { kind: "user", id: "author" },
      operationId: "op-h-1"
    });

    // High 1: Concurrent stale consolidation must throw STALE_CONSOLIDATION
    const slowProvider = new MockModelProvider("mock", "slow");
    slowProvider.setDynamicHandler(async () => {
      // Simulate user editing draft while LLM is running
      kernel.updateWorkingDraft({
        ...scope,
        chapterId: "ch-1",
        title: "第1章",
        content: "新版正文：仅江渡一人。",
        expectedDraftVersion: 1,
        actor: { kind: "user", id: "author" },
        operationId: "op-h-2"
      });
      return {
        message: {
          role: "assistant",
          content: JSON.stringify({
            summaryL0: "旧摘要",
            digestL1: "旧摘要正文",
            openLoops: ["旧伏笔"],
            resolvedLoopIds: [],
            statePatches: [],
            wikiUpdates: []
          })
        },
        toolCalls: []
      };
    });
    const svcSlow = new ChapterConsolidationService(kernel, { getProvider: async () => slowProvider } as any);
    await expect(svcSlow.consolidateDraft(scope, "ch-1")).rejects.toThrow(/STALE_CONSOLIDATION/);

    // High 2: Dismissed proposal cannot be re-accepted & re-consolidation skips dismissed title
    const prop = kernel.upsertWikiProposal({
      ...scope,
      title: "一次性路标",
      entityKind: "LOCATION",
      significance: "MINOR",
      suggestedCategory: "LOCATION_FACTION",
      summary: "路标",
      sourceChapterId: "ch-1",
      sourceChapterOrder: 1
    });
    kernel.decideWikiProposal({ proposalId: prop.id, action: "DISMISS", scope });
    expect(() =>
      kernel.decideWikiProposal({ proposalId: prop.id, action: "ACCEPT", scope })
    ).toThrow(/PROPOSAL_ALREADY_DECIDED/);
    const reUpsert = kernel.upsertWikiProposal({
      ...scope,
      title: "一次性路标",
      entityKind: "LOCATION",
      significance: "MINOR",
      suggestedCategory: "LOCATION_FACTION",
      summary: "路标",
      sourceChapterId: "ch-1",
      sourceChapterOrder: 1
    });
    expect(reUpsert.status).toBe("DISMISSED");

    // High 2: ACCEPT existing SPOILER_HIDDEN CANON entry must NOT downgrade its visibility or tier
    const hiddenCanon = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "实验体甲",
      contentMarkdown: "绝密档案",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 20,
      authorityTier: "CANON"
    });
    const ch2DraftText = "实验体甲在第二章短暂现身。";
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章",
      content: ch2DraftText,
      actor: { kind: "user", id: "author" },
      operationId: "op-prop-ch2-draft"
    });
    const sameNameProp = kernel.upsertWikiProposal({
      ...scope,
      title: "实验体甲",
      entityKind: "PERSON",
      significance: "MAJOR",
      suggestedCategory: "CHARACTER",
      summary: "本章短暂现身",
      evidenceQuote: ch2DraftText,
      sourceChapterId: "ch-2",
      sourceChapterOrder: 2,
      sourceContentHash: computeWorkingTextHash(ch2DraftText)
    });
    kernel.decideWikiProposal({ proposalId: sameNameProp.id, action: "ACCEPT", category: "CHARACTER", scope });
    const afterEntry = kernel.getTemporalWikiEntry(hiddenCanon.id)!;
    expect(afterEntry.visibility).toBe("SPOILER_HIDDEN");
    expect(afterEntry.authorityTier).toBe("CANON");

    // High 2: Cross-branch MERGE_ALIAS must fail
    const otherBranchEntry = kernel.upsertTemporalWikiEntry({
      projectId: scope.projectId,
      branchId: "other-branch",
      category: "CHARACTER",
      title: "异分支人物",
      contentMarkdown: "x"
    });
    const crossProp = kernel.upsertWikiProposal({
      ...scope,
      title: "待合并词",
      entityKind: "PERSON",
      significance: "MINOR",
      suggestedCategory: "CHARACTER",
      summary: "x",
      sourceChapterId: "ch-1",
      sourceChapterOrder: 1
    });
    expect(() =>
      kernel.decideWikiProposal({ proposalId: crossProp.id, action: "MERGE_ALIAS", targetEntryId: otherBranchEntry.id, scope })
    ).toThrow(/PROPOSAL_MERGE_SCOPE_MISMATCH/);

    // High 3: Open-loop override at Ch3 must NOT mutate Ch2 historical ledger
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterTitle: "第1章",
      authorityTier: "CANON",
      lifecycleState: "CANON_LOCKED",
      summaryL0: "s",
      digestL1: "d",
      openLoops: ["铁钎去向"],
      openLoopItems: [{ id: "L001-iron", text: "铁钎去向", openedChapterOrder: 1, priority: "HIGH" }],
      mentionedWikiIds: [],
      contentHash: "h1"
    });
    kernel.setOpenLoopOverride(scope, "L001-iron", "RESOLVED", { effectiveChapterOrder: 3, resolvedChapterOrder: 3 });
    const ledgerAt2 = kernel.getStoryProgressLedger(scope, { boundaryChapterOrder: 2, includeDraftOverlay: false });
    expect(ledgerAt2.activeOpenLoopItems?.some((l) => l.id === "L001-iron")).toBe(true);
    const ledgerAt3 = kernel.getStoryProgressLedger(scope, { boundaryChapterOrder: 3, includeDraftOverlay: false, includeBoundaryState: true });
    expect(ledgerAt3.resolvedOpenLoopItems?.some((l) => l.id === "L001-iron")).toBe(true);

    // High 4: extractCleanManuscript preserves legitimate multi-act "---"
    const twoActs = extractCleanManuscript("第一幕：雪夜\n\n---\n\n第二幕：黎明");
    expect(twoActs).toContain("第一幕：雪夜");
    expect(twoActs).toContain("第二幕：黎明");

    // High 5: Offline beat card drift check must return PARTIAL_KEYWORD_ONLY & aligned: false
    kernel.saveChapterBeatCard({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      status: "LOCKED",
      coreGoal: "测试目标",
      beats: ["节拍一"],
      povChoiceAndEmotion: "冷静",
      mustHonorRules: [],
      forbiddenSpoilers: [],
      targetLoopIds: []
    });
    const offlineSvc = new ChapterConsolidationService(kernel, {
      getProvider: async () => {
        throw new Error("offline");
      }
    } as any);
    const drift = await offlineSvc.checkBeatCardDrift(scope, "ch-1");
    expect(drift.verificationMode).toBe("PARTIAL_KEYWORD_ONLY");
    expect(drift.aligned).toBe(false);
  });
});
