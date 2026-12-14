import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { MockModelProvider, createNarrativeTools, renderLayeredNarrativeContext } from "@narrative-os/agent-adapter";

describe("W7-L01 Novel DeepWiki, Relation Graph & Long-Horizon Sliding Context", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it("supports SQLite v43 WikiThreadPage CRUD, staleness detection, and AI/fallback compile preserving authorNotes & blueprint", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w7-deepwiki-crud-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w7", branchId: "main" };
    const kernel = runtime.kernel;

    const stone = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "黑石碎片",
      aliases: ["玄黑石片"],
      contentMarkdown: "蕴含吞噬灵气的残片，与[[林渊]]体内暗伤共振。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 30,
      safeSummaryPrompt: "仅表现微弱吸灵异象，勿剧透幕后黑手。",
      authorityTier: "CANON"
    });

    const hero = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "林渊",
      aliases: ["林师兄"],
      contentMarkdown: "持剑宗外门弟子，暗中携带[[黑石碎片]]。",
      visibility: "PUBLIC",
      authorityTier: "CANON"
    });

    for (let i = 1; i <= 3; i += 1) {
      kernel.registerChapterOrder({
        ...scope,
        chapterId: `ch-${i}`,
        narrativeOrder: i,
        title: `第${i}章 风起`,
        createdAt: 1000 + i
      });
      kernel.saveChapterDigest({
        ...scope,
        chapterId: `ch-${i}`,
        chapterOrder: i,
        chapterTitle: `第${i}章 风起`,
        authorityTier: "CANON",
        lifecycleState: "CANONIZED",
        summaryL0: `林渊在第${i}章察觉黑石碎片悸动`,
        digestL1: `第${i}章详细：林渊探查遗迹，黑石碎片再度吸收了残余阴煞之气。`,
        mentionedWikiIds: [hero.id, stone.id],
        contentHash: `hash-${i}`
      });
    }

    // 1. Discover threads (deterministic fallback when no LLM configured)
    const discovered = await runtime.wikiThreadCompilerService.discoverThreads(scope, { autoCreate: true });
    expect(discovered.usedLlm).toBe(false);
    expect(discovered.createdThreads.length).toBeGreaterThan(0);

    // 2. Author custom thread with pinned notes & blueprint
    const customThread = kernel.upsertWikiThreadPage({
      ...scope,
      title: "黑石代价线索",
      focusPrompt: "追踪黑石碎片对林渊灵脉的反噬演化",
      linkedWikiIds: [hero.id, stone.id],
      authorNotes: "硬性铁律：第15章前绝不允许直接用黑石恢复全盛修为。",
      plannedBlueprintMarkdown: "第二卷揭示黑石实为镇狱碑碎片，代价是每动用一次折寿一年。",
      origin: "AUTHOR_CUSTOM"
    });

    // Newly created thread with relevant chapter digests starts marked stale until compiled
    expect(customThread.isStale).toBe(true);
    expect(customThread.staleChapterCount).toBe(3);

    // Compile deterministically -> clears staleness & strictly preserves authorNotes + blueprint
    const compiled1 = await runtime.wikiThreadCompilerService.compileThread(scope, customThread.id, {
      includeDraftOverlay: true
    });
    expect(compiled1.usedLlm).toBe(false);
    expect(compiled1.thread.isStale).toBe(false);
    expect(compiled1.thread.authorNotes).toBe("硬性铁律：第15章前绝不允许直接用黑石恢复全盛修为。");
    expect(compiled1.thread.plannedBlueprintMarkdown).toBe("第二卷揭示黑石实为镇狱碑碎片，代价是每动用一次折寿一年。");
    expect(compiled1.thread.compiledActualMarkdown).toContain("第1章");
    expect(compiled1.thread.citations.length).toBe(3);

    // Ensure a subsequent chapter digest bump creates timestamp separation
    await new Promise((r) => setTimeout(r, 15));
    kernel.registerChapterOrder({
      ...scope,
      chapterId: "ch-4",
      narrativeOrder: 4,
      title: "第4章 裂隙",
      createdAt: 2000
    });
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-4",
      chapterOrder: 4,
      chapterTitle: "第4章 裂隙",
      authorityTier: "DRAFT",
      lifecycleState: "DRAFTING",
      summaryL0: "林渊于古碑前压制黑石暴走",
      digestL1: "第4章初稿：黑石碎片险些撕裂丹田。",
      mentionedWikiIds: [hero.id, stone.id],
      contentHash: "hash-4"
    });

    const staleView = kernel.getWikiThreadPage(customThread.id)!;
    expect(staleView.isStale).toBe(true);
    expect(staleView.staleChapterCount).toBeGreaterThanOrEqual(1);

    // 3. Recompile via MockModelProvider -> preserves authorNotes & plannedBlueprintMarkdown
    const mockProvider = new MockModelProvider().setDynamicHandler(() => ({
      message: {
        role: "assistant",
        content: JSON.stringify({
          summaryL0: "黑石碎片在前四章已四次吞煞反噬林渊灵脉。",
          compiledActualMarkdown: "## 现状\n前四章已验证每次使用都会引发灵脉撕裂。",
          mermaidDiagram: "flowchart LR\n  Ch1[第1章初现] --> Ch4[第4章险些暴走]",
          citations: [{ chapterOrder: 4, quote: "黑石碎片险些撕裂丹田。" }]
        })
      }
    }));
    (runtime.providerFactory as any).getProvider = async () => mockProvider;

    const compiled2 = await runtime.wikiThreadCompilerService.compileThread(scope, customThread.id);
    expect(compiled2.usedLlm).toBe(true);
    expect(compiled2.thread.isStale).toBe(false);
    expect(compiled2.thread.summaryL0).toContain("黑石碎片");
    expect(compiled2.thread.mermaidDiagram).toContain("flowchart LR");
    expect(compiled2.thread.authorNotes).toBe("硬性铁律：第15章前绝不允许直接用黑石恢复全盛修为。");
    expect(compiled2.thread.plannedBlueprintMarkdown).toBe("第二卷揭示黑石实为镇狱碑碎片，代价是每动用一次折寿一年。");
  });

  it("builds deterministic WikiRelationGraph respecting [[WikiLink]], co-occurrence, thread links, and draft overlay filter", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w7-wiki-graph-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-graph", branchId: "main" };
    const kernel = runtime.kernel;

    const sect = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "LOCATION_FACTION",
      title: "青玄宗",
      contentMarkdown: "宗门秘宝为[[寒霜剑]]。",
      authorityTier: "CANON"
    });
    const sword = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "寒霜剑",
      contentMarkdown: "必须与[[青玄宗]]灵脉共鸣。",
      authorityTier: "CANON"
    });
    const draftRival = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "墨尘",
      contentMarkdown: "暂定初稿登场角色。",
      authorityTier: "DRAFT"
    });

    kernel.saveChapterDigest({
      ...scope,
      chapterId: "c1",
      chapterOrder: 1,
      chapterTitle: "初章",
      authorityTier: "CANON",
      lifecycleState: "CANONIZED",
      summaryL0: "初章",
      digestL1: "青玄宗与寒霜剑同框出现。",
      mentionedWikiIds: [sect.id, sword.id],
      contentHash: "h1"
    });

    kernel.saveChapterDigest({
      ...scope,
      chapterId: "c2",
      chapterOrder: 2,
      chapterTitle: "二章",
      authorityTier: "DRAFT",
      lifecycleState: "DRAFTING",
      summaryL0: "二章初稿",
      digestL1: "墨尘觊觎寒霜剑。",
      mentionedWikiIds: [draftRival.id, sword.id],
      contentHash: "h2"
    });

    const thread = kernel.upsertWikiThreadPage({
      ...scope,
      title: "佩剑争夺线",
      focusPrompt: "佩剑流转",
      linkedWikiIds: [sword.id]
    });

    const graphAll = kernel.buildWikiRelationGraph({ ...scope, includeDraftOverlay: true });
    expect(graphAll.nodes.map((n) => n.id)).toContain(draftRival.id);
    expect(graphAll.nodes.map((n) => n.id)).toContain(`thread:${thread.id}`);
    expect(graphAll.edges.some((e) => e.kind === "WIKILINK")).toBe(true);
    expect(graphAll.edges.some((e) => e.kind === "CO_OCCURRENCE")).toBe(true);
    expect(graphAll.edges.some((e) => e.kind === "THREAD_LINK" && e.sourceId === `thread:${thread.id}` && e.targetId === sword.id)).toBe(true);

    const graphCanonOnly = kernel.buildWikiRelationGraph({ ...scope, includeDraftOverlay: false });
    expect(graphCanonOnly.nodes.map((n) => n.id)).not.toContain(draftRival.id);
  });

  it("renders 4-layer anti-forgetting context with <outline_constraints>, N-1 tail, sliding L0/L1, and WRITER spoiler firewall", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w7-sliding-context-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-ctx", branchId: "main" };
    const kernel = runtime.kernel;

    for (let i = 1; i <= 5; i += 1) {
      kernel.registerChapterOrder({
        ...scope,
        chapterId: `ch-${i}`,
        narrativeOrder: i,
        title: `第${i}章 雾起`,
        createdAt: 1000 + i
      });
      kernel.saveChapterDigest({
        ...scope,
        chapterId: `ch-${i}`,
        chapterOrder: i,
        chapterTitle: `第${i}章 雾起`,
        authorityTier: i <= 4 ? "CANON" : "DRAFT",
        lifecycleState: i <= 4 ? "CANONIZED" : "DRAFTING",
        summaryL0: `L0摘要_CH${i}`,
        digestL1: `L1详情_CH${i}_包含关键事件`,
        cliffhanger: i === 5 ? "悬念_CH5" : undefined,
        mentionedWikiIds: [],
        contentHash: `hash-${i}`
      });
    }

    const thread = kernel.upsertWikiThreadPage({
      ...scope,
      title: "幕后棋局线索",
      focusPrompt: "幕后操控者身份",
      authorNotes: "作者纠偏：主角此时还不知晓密信来源。",
      plannedBlueprintMarkdown: "绝密预设剧透：宗主实为魔道卧底。",
      compiledActualMarkdown: "前五章只发现密信上有半枚残印。"
    });

    const ledgerAtCh6 = kernel.getStoryProgressLedger(scope, {
      boundaryChapterId: "ch-6",
      includeDraftOverlay: true
    });
    const triggered = kernel.temporalWiki.previewTriggers({
      ...scope,
      boundaryChapterOrder: 6,
      scanText: "第六章继续调查密信",
      includeDraftOverlay: true
    });

    const baseInput = {
      ...scope,
      ledger: { ...ledgerAtCh6, boundaryChapterId: "ch-6", boundaryChapterOrder: 6 },
      triggeredWiki: triggered,
      threadIndexL0: [thread],
      pinnedThreads: [thread],
      previousChapterTail: {
        chapterOrder: 5,
        chapterTitle: "第5章 雾起",
        authorityTier: "DRAFT",
        tailText: "残阳落入山涧，他指尖触及信封边缘的半枚血印，心跳陡然一滞。"
      },
      activePlanSummary: {
        bookTitle: "苍穹残印",
        premise: "以残印追溯十年旧案",
        theme: "代价与真相",
        volumeTitle: "第一卷 迷雾初开",
        volumeTheme: "探案入局",
        volumeEntry: "获得半枚血印",
        volumeExit: "查明外门管事失踪案",
        volumeMilestones: ["立碑夜审", "密室失火"],
        currentChapterGoal: "借夜巡时机核对库房名录",
        currentChapterStoppingPoint: "发现名录被撕去三页",
        currentChapterScenes: [
          { sceneNumber: 1, title: "潜入藏经库", beatSummary: "借换班空隙摸进偏房", conflict: "巡夜弟子临检", change: "翻出残破名录", characterKnowledge: "主角以为仅是盗窃案" },
          { sceneNumber: 2, title: "名录缺页", beatSummary: "对照日期发现三年前同一天被抹去" }
        ]
      }
    };

    const writerPrompt = renderLayeredNarrativeContext({ ...baseInput, role: "WRITER" });
    expect(writerPrompt).toContain("L0摘要_CH1");
    expect(writerPrompt).toContain("L0摘要_CH2");
    expect(writerPrompt).not.toContain("L1详情_CH1");
    expect(writerPrompt).not.toContain("L1详情_CH2");
    expect(writerPrompt).toContain("L1详情_CH3");
    expect(writerPrompt).toContain("L1详情_CH4");
    expect(writerPrompt).toContain("L1详情_CH5");
    expect(writerPrompt).toContain("<outline_constraints>");
    expect(writerPrompt).toContain("第一卷 迷雾初开");
    expect(writerPrompt).toContain("借夜巡时机核对库房名录");
    expect(writerPrompt).toContain("潜入藏经库");
    expect(writerPrompt).toContain("名录缺页");
    expect(writerPrompt).toContain('<previous_chapter_tail chapter_order="5"');
    expect(writerPrompt).toContain("半枚血印");
    expect(writerPrompt).toContain("<pinned_threads>");
    expect(writerPrompt).not.toContain("作者纠偏：主角此时还不知晓密信来源。");
    expect(writerPrompt).toContain("前五章只发现密信上有半枚残印。");
    expect(writerPrompt).not.toContain("绝密预设剧透：宗主实为魔道卧底。");

    const architectPrompt = renderLayeredNarrativeContext({ ...baseInput, role: "ARCHITECT" });
    expect(architectPrompt).toContain("作者纠偏：主角此时还不知晓密信来源。");
    expect(architectPrompt).toContain("绝密预设剧透：宗主实为魔道卧底。");

    // Test wiki_thread_read tool directly under WRITER vs ARCHITECT task binding
    const writerTools = createNarrativeTools(kernel, {
      getTaskBinding: () => ({
        projectId: scope.projectId,
        branchId: scope.branchId,
        role: "WRITER",
        boundaryChapterId: "ch-6",
        allowedTargets: []
      } as any)
    });
    const writerToolRes = await writerTools.get("wiki_thread_read")!.execute({ threadId: thread.id }) as any;
    expect(writerToolRes.found).toBe(true);
    expect(writerToolRes.plannedBlueprintRedacted).toBe(true);
    expect(writerToolRes.plannedBlueprintMarkdown).toBeUndefined();

    const architectTools = createNarrativeTools(kernel, {
      getTaskBinding: () => ({
        projectId: scope.projectId,
        branchId: scope.branchId,
        role: "ARCHITECT",
        boundaryChapterId: "ch-6",
        allowedTargets: []
      } as any)
    });
    const archToolRes = await architectTools.get("wiki_thread_read")!.execute({ threadId: thread.id }) as any;
    expect(archToolRes.found).toBe(true);
    expect(archToolRes.plannedBlueprintMarkdown).toBe("绝密预设剧透：宗主实为魔道卧底。");
  });

  it("injects N-1 tail prose, pinned threads, and unlocks wiki_thread_read in PiSessionService DISCUSSION turn", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w7-pi-thread-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-pi-w7", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 霜降", createdAt: 1000 });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章 归途", createdAt: 2000 });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 霜降",
      content: "夜雪封山，老僧将一枚铜铃交到沈砚手中，低声叮嘱天明前切莫回头。",
      operationId: "op-draft-ch1",
      actor: { kind: "user", id: "author-1" }
    });
    const thread = runtime.kernel.upsertWikiThreadPage({
      ...scope,
      title: "铜铃传承线",
      focusPrompt: "铜铃由来与触发机制",
      summaryL0: "第一章老僧赠铃",
      authorNotes: "铜铃只在午夜响动。",
      compiledActualMarkdown: "第1章：沈砚从老僧手中接过铜铃。"
    });

    let capturedSystem = "";
    let toolNames: string[] = [];
    const mockProvider = new MockModelProvider().setDynamicHandler((systemPrompt, messages, tools) => {
      capturedSystem = systemPrompt;
      toolNames = tools.map((t) => t.name);
      if (!messages.some((m) => m.role === "tool")) {
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "wt-1", name: "wiki_thread_read", arguments: { threadId: thread.id } }]
          }
        };
      }
      return {
        message: {
          role: "assistant",
          content: "已核对铜铃传承线与第1章末尾。"
        }
      };
    });
    (runtime.providerFactory as any).getProvider = async () => mockProvider;

    const session = runtime.piSessionService.createSession({
      projectId: scope.projectId,
      branchId: scope.branchId,
      defaultRole: "ARCHITECT"
    });
    const turn = await runtime.piSessionService.send({
      sessionId: session.sessionId,
      role: "ARCHITECT",
      intent: "DISCUSSION",
      contextChapterId: "ch-2",
      pinnedThreadIds: [thread.id],
      text: "第二章开头如何顺畅承接第1章末尾的铜铃？"
    });

    expect(toolNames).toContain("wiki_thread_read");
    expect(turn.toolCalls.map((t) => t.name)).toContain("wiki_thread_read");
    expect(capturedSystem).toContain("<book_index>");
    expect(capturedSystem).toContain("铜铃传承线");
    expect(capturedSystem).toContain("<pinned_threads>");
    expect(capturedSystem).toContain("铜铃只在午夜响动。");
    expect(capturedSystem).toContain('<previous_chapter_tail chapter_order="1"');
    expect(capturedSystem).toContain("切莫回头");
  });
});
