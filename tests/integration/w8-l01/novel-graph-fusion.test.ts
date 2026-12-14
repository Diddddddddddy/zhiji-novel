import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { MockModelProvider, renderLayeredNarrativeContext } from "@narrative-os/agent-adapter";

describe("W8-L01 NovelGraph × DeepWiki Fusion", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it("closes open loops via resolvedLoopIds & semantic match, folds LiveStateSnapshot with programmatic headcounts and manual override precedence", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w8-live-state-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w8-state", branchId: "main" };
    const kernel = runtime.kernel;

    for (let i = 1; i <= 5; i += 1) {
      kernel.registerChapterOrder({
        ...scope,
        chapterId: `ch-${i}`,
        narrativeOrder: i,
        title: `第${i}章 测试`,
        createdAt: 1000 + i
      });
    }

    // Ch 1 opens L001-1 (closed later) and L001-2 (remains open)
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterTitle: "第1章 测试",
      authorityTier: "CANON",
      lifecycleState: "CANON_LOCKED",
      summaryL0: "初出灰烬堡",
      digestL1: "众人整装出发，手半剑交到江渡手中。",
      openLoops: ["停尸棚门为何从外上闩", "江渡究竟来自哪一本名册"],
      statePatches: [
        { kind: "LOCATION", subject: "江渡", value: "灰烬堡" },
        { kind: "LOCATION", subject: "巴尔特", value: "灰烬堡" },
        { kind: "ITEM_OWNER", subject: "手半剑", value: "江渡", note: "背在身后" }
      ],
      mentionedWikiIds: [],
      contentHash: "h1"
    });

    // Ch 2 closes L001-1 via ID & L002-1 opens; characters move to ferry
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-2",
      chapterOrder: 2,
      chapterTitle: "第2章 渡口",
      authorityTier: "DRAFT",
      lifecycleState: "WORKING_COMPLETE",
      summaryL0: "抵达渡口",
      digestL1: "停尸棚疑云查清；众人登船，巴尔特牺牲，艾琳留在栈桥。",
      openLoops: ["艾琳在栈桥留下后的生死处境", "霍克剩下的半句祷词未补完"],
      resolvedLoopIds: ["L001-1"],
      statePatches: [
        { kind: "LOCATION", subject: "江渡", value: "渡船" },
        { kind: "LOCATION", subject: "格雷戈里", value: "渡船" },
        { kind: "LOCATION", subject: "艾琳", value: "渡船" },
        { kind: "LOCATION", subject: "巴尔特", value: "渡船" },
        { kind: "LIFE_STATUS", subject: "巴尔特", value: "DEAD", note: "Ch2推船中箭牺牲" }
      ],
      mentionedWikiIds: [],
      contentHash: "h2"
    });

    // Author manually corrects Aileen's location to "栈桥" in Ch 2 (must beat AI's "渡船")
    kernel.saveManualStateOverrides(scope, "ch-2", [
      { kind: "LOCATION", subject: "艾琳", value: "栈桥", note: "留在栈桥断后" },
      { kind: "LIFE_STATUS", subject: "艾琳", value: "INJURED", note: "左膝中箭" }
    ]);

    // Ledger entering Ch 3 must fold Ch 1..2: Boat should have 2 living people (江渡, 格雷戈里), NOT DEAD 巴尔特 or overridden 艾琳!
    const ledgerAt3 = kernel.getStoryProgressLedger(scope, {
      boundaryChapterId: "ch-3",
      includeDraftOverlay: true,
      includeBoundaryState: false
    });

    expect(ledgerAt3.liveState).toBeDefined();
    expect(ledgerAt3.liveState!.locationsByPlace["渡船"]).toEqual(["格雷戈里", "江渡"]);
    expect(ledgerAt3.liveState!.locationsByPlace["栈桥"]).toEqual(["艾琳"]);
    expect(ledgerAt3.liveState!.itemOwners.find((i) => i.item === "手半剑")?.owner).toBe("江渡");

    const deadChars = ledgerAt3.liveState!.characterStates.filter((c) => c.status === "DEAD").map((c) => c.name);
    expect(deadChars).toContain("巴尔特");

    // Closed L001-1 must be gone; newest Ch 2 loops must sort BEFORE old Ch 1 loops
    const activeIds = (ledgerAt3.activeOpenLoopItems ?? []).map((l) => l.id);
    expect(activeIds).not.toContain("L001-1");
    expect(activeIds[0]).toBe("L002-1");
    expect(activeIds).toContain("L001-2");

    const rendered = renderLayeredNarrativeContext({
      ...scope,
      role: "WRITER",
      ledger: ledgerAt3,
      triggeredWiki: kernel.temporalWiki.previewTriggers({
        ...scope,
        boundaryChapterOrder: 3,
        scanText: "",
        includeDraftOverlay: true
      })
    });
    expect(rendered).toContain("渡船（2人）：格雷戈里、江渡");
    expect(rendered).toContain("栈桥（1人）：艾琳");
    expect(rendered).toContain("手半剑→江渡");
    expect(rendered).toContain("[L002-1|Ch2]");

    // Even if Ch 2 is re-saved by AI consolidation later, manual override survives
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-2",
      chapterOrder: 2,
      chapterTitle: "第2章 渡口",
      authorityTier: "DRAFT",
      lifecycleState: "WORKING_COMPLETE",
      summaryL0: "重编译渡口",
      digestL1: "重编译摘要",
      openLoops: ["霍克剩下的半句祷词未补完"],
      resolvedLoopIds: ["L001-1"],
      statePatches: [{ kind: "LOCATION", subject: "艾琳", value: "错误位置" }],
      mentionedWikiIds: [],
      contentHash: "h2-v2"
    });
    const ledgerAfter = kernel.getStoryProgressLedger(scope, {
      boundaryChapterId: "ch-3",
      includeDraftOverlay: true
    });
    expect(ledgerAfter.liveState!.locationsByPlace["栈桥"]).toEqual(["艾琳"]);
  });

  it("supports NovelGraphService.explore (numbered Ch#P spans + 1-hop Wiki + spoiler guard) & computeBlastRadius", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w8-novelgraph-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w8-ng", branchId: "main" };
    const kernel = runtime.kernel;

    const sword = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "手半剑",
      aliases: ["长剑", "佩剑"],
      contentMarkdown: "由[[老霍克]]重新开刃的铁剑，剑根一段磨平无刃。",
      authorityTier: "CANON"
    });
    kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "老霍克",
      aliases: ["霍克"],
      contentMarkdown: "灰烬堡铁匠，在霜崖渡用锤子卡住链轮。",
      authorityTier: "CANON"
    });
    kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "实验舱协议",
      contentMarkdown: "第120章才会揭示的模拟实验真相。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 120,
      safeSummaryPrompt: "（保密设定：暂不可见）",
      authorityTier: "CANON"
    });

    const chaptersData = [
      { id: "ch-1", order: 1, title: "卷刃", text: "天没亮，江渡走进铁匠铺。\n\n霍克接过那把卷刃的手半剑，把剑根磨平一掌，说这样反握也不割手。" },
      { id: "ch-10", order: 10, title: "旧巡道", text: "林子里的风很冷。\n\n众人清点干粮与燃料，准备南下赶路。" },
      { id: "ch-29", order: 29, title: "一尺半", text: "冰台上，八人围拢过来。\n\n江渡反手拔出背后那把霍克修好的手半剑，左手攥住无刃剑根横压盾手手腕。" }
    ];

    for (const c of chaptersData) {
      kernel.registerChapterOrder({ ...scope, chapterId: c.id, narrativeOrder: c.order, title: c.title, createdAt: c.order * 100 });
      kernel.createWorkingDraft({
        ...scope,
        chapterId: c.id,
        title: c.title,
        content: c.text,
        actor: { kind: "user", id: "author" },
        operationId: `op-${c.id}`
      });
    }

    // 1. Explore at Ch 20 as WRITER -> only sees Ch 1 (NOT future Ch 29!) + 1-hop to 老霍克 + redacts secret
    const writerExplore = kernel.novelGraph.explore({
      ...scope,
      query: "手半剑 剑根",
      boundaryChapterOrder: 20,
      includeDraftOverlay: true,
      revealSpoilers: false,
      role: "WRITER"
    });
    expect(writerExplore.verbatimSpans.some((s) => s.citationLabel === "Ch1#P2" && s.text.includes("剑根磨平"))).toBe(true);
    expect(writerExplore.verbatimSpans.some((s) => s.chapterOrder === 29)).toBe(false);
    expect(writerExplore.matchedWikiEntries.some((w) => w.title === "手半剑")).toBe(true);
    expect(writerExplore.matchedWikiEntries.some((w) => w.title === "老霍克")).toBe(true);

    // Querying hidden term as WRITER must stay redacted
    const secretExplore = kernel.novelGraph.explore({
      ...scope,
      query: "实验舱协议",
      boundaryChapterOrder: 20,
      revealSpoilers: false,
      role: "WRITER"
    });
    const secretMatch = secretExplore.matchedWikiEntries.find((w) => w.title === "实验舱协议");
    expect(!secretMatch || secretMatch.redacted).toBe(true);

    // 2. Blast Radius from Ch 1 (where 手半剑 & 老霍克 appear) -> must pinpoint Ch29#P2
    const blast = kernel.novelGraph.computeBlastRadius(scope, "ch-1", ["手半剑"], true);
    expect(blast.sourceChapterOrder).toBe(1);
    expect(blast.trackedWikiTitles).toContain(sword.title);
    expect(blast.hits.some((h) => h.citationLabel === "Ch29#P2" && h.snippet.includes("手半剑"))).toBe(true);
  });

  it("unlocks narrative_explore, manuscript_read, and chapter_blast_radius in DISCUSSION mode while enforcing chapter boundary", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w8-pi-discussion-tools-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w8-pi", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 铸剑", createdAt: 100 });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章 渡河", createdAt: 200 });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-3", narrativeOrder: 3, title: "第三章 未来剧透", createdAt: 300 });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 铸剑",
      content: "铁炉火星四溅，老霍克敲下最后一锤。\n\n江渡收起长剑，誓言记在心底。",
      actor: { kind: "user", id: "author" },
      operationId: "op-1"
    });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章 渡河",
      content: "船到江心，风雪骤急。",
      actor: { kind: "user", id: "author" },
      operationId: "op-2"
    });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-3",
      title: "第三章 未来剧透",
      content: "禁止越界偷看的第三章秘密正文。",
      actor: { kind: "user", id: "author" },
      operationId: "op-3"
    });

    let advertisedToolNames: string[] = [];
    let toolResults: Array<{ role: string; content: string }> = [];
    const mockProvider = new MockModelProvider().setDynamicHandler((_sys, messages, tools) => {
      advertisedToolNames = tools.map((t) => t.name);
      const toolMsgs = messages.filter((m) => m.role === "tool");
      toolResults = toolMsgs.map((m) => ({ role: m.role, content: String(m.content) }));

      if (toolMsgs.length === 0) {
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "call-exp", name: "narrative_explore", arguments: { query: "老霍克 最后一锤" } },
              { id: "call-read-ok", name: "manuscript_read", arguments: { chapterOrder: 1 } },
              { id: "call-read-deny", name: "manuscript_read", arguments: { chapterOrder: 3 } }
            ]
          }
        };
      }
      return {
        message: {
          role: "assistant",
          content: "已通过 NovelGraph 与原文抽查核对第1章细节，同时第3章越界读取被正确拦截。"
        }
      };
    });
    (runtime.providerFactory as any).getProvider = async () => mockProvider;

    const session = runtime.piSessionService.createSession({
      projectId: scope.projectId,
      branchId: scope.branchId,
      defaultRole: "CRITIC"
    });
    const turn = await runtime.piSessionService.send({
      sessionId: session.sessionId,
      role: "CRITIC",
      intent: "DISCUSSION",
      contextChapterId: "ch-2",
      text: "请核查第1章锻剑原文并检查第2章承接。"
    });

    expect(advertisedToolNames).toContain("narrative_explore");
    expect(advertisedToolNames).toContain("manuscript_read");
    expect(advertisedToolNames).toContain("chapter_blast_radius");

    expect(turn.toolCalls.map((t) => t.name)).toContain("narrative_explore");
    expect(turn.toolCalls.map((t) => t.name)).toContain("manuscript_read");

    const joinedTools = toolResults.map((r) => r.content).join("\n");
    expect(joinedTools).toContain("Ch1#P1");
    expect(joinedTools).toContain("铁炉火星四溅");
    expect(joinedTools).toContain("BOUNDARY_DENIED");
    expect(joinedTools).not.toContain("禁止越界偷看的第三章秘密正文");
  });

  it("canonicalizes Wiki aliases, tracks resolvedOpenLoopItems & manual loop closure, full chapterImpacts, and paragraph context", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w85-visual-contracts-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w85", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 铸剑", createdAt: 100 });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章 渡河", createdAt: 200 });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-3", narrativeOrder: 3, title: "第三章 进城", createdAt: 300 });

    const sword = runtime.kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "手半剑",
      aliases: ["半手剑", "未上账的剑"],
      summaryL0: "霍克留下的手半剑",
      contentMarkdown: "手半剑，别名半手剑。",
      authorityTier: "DRAFT"
    });
    const hawk = runtime.kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "老霍克",
      aliases: ["霍克"],
      summaryL0: "老铁匠",
      contentMarkdown: "老霍克。",
      authorityTier: "DRAFT"
    });
    const secret = runtime.kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "实验舱真相",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 3,
      summaryL0: "实验舱协议",
      safeSummaryPrompt: "（未揭示的秘密）",
      contentMarkdown: "真相。",
      authorityTier: "DRAFT"
    });

    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 铸剑",
      content: "第一段铺垫。\n\n第二段老霍克递出手半剑。\n\n第三段约定到对岸再补祷词。\n\n第四段收尾。",
      actor: { kind: "user", id: "author" },
      operationId: "op-1"
    });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章 渡河",
      content: "第一段渡船。\n\n第二段手半剑在背上。",
      actor: { kind: "user", id: "author" },
      operationId: "op-2"
    });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-3",
      title: "第三章 进城",
      content: "第一段入城。\n\n第二段再提手半剑与老霍克。",
      actor: { kind: "user", id: "author" },
      operationId: "op-3"
    });

    runtime.kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterTitle: "第一章 铸剑",
      authorityTier: "DRAFT",
      lifecycleState: "DRAFT_CONSOLIDATED",
      summaryL0: "铸剑",
      digestL1: "老霍克赠剑",
      openLoops: ["半句祷词未补", "手半剑未上账"],
      openLoopItems: [
        { id: "L001-1", text: "半句祷词未补", openedChapterOrder: 1, priority: "HIGH" },
        { id: "L001-2", text: "手半剑未上账", openedChapterOrder: 1, priority: "NORMAL" }
      ],
      statePatches: [
        { kind: "ITEM_OWNER", subject: "半手剑", value: "霍克", source: "AI" },
        { kind: "LIFE_STATUS", subject: "霍克", value: "DEAD", source: "AI" }
      ],
      mentionedWikiIds: [sword.id, hawk.id],
      contentHash: "h1"
    });
    runtime.kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-2",
      chapterOrder: 2,
      chapterTitle: "第二章 渡河",
      authorityTier: "DRAFT",
      lifecycleState: "DRAFT_CONSOLIDATED",
      summaryL0: "渡河",
      digestL1: "渡河途中",
      resolvedLoopIds: ["L001-1"],
      resolvedLoops: ["半句祷词已补完"],
      mentionedWikiIds: [sword.id],
      contentHash: "h2"
    });

    // Manual loop closure on ch-3 for L001-2
    runtime.kernel.saveManualStateOverrides(scope, "ch-3", [], ["L001-2"]);

    const ledgerAt3 = runtime.kernel.getStoryProgressLedger(scope, {
      boundaryChapterOrder: 3,
      includeDraftOverlay: true,
      includeBoundaryState: true
    });
    // Alias canonicalization: 半手剑 -> 手半剑, 霍克 -> 老霍克
    expect(ledgerAt3.liveState?.itemOwners[0]?.item).toBe("手半剑");
    expect(ledgerAt3.liveState?.itemOwners[0]?.owner).toBe("老霍克");
    expect(ledgerAt3.liveState?.itemOwners[0]?.wikiEntryId).toBe(sword.id);
    expect(ledgerAt3.liveState?.characterStates[0]?.name).toBe("老霍克");
    expect(ledgerAt3.liveState?.characterStates[0]?.status).toBe("DEAD");

    // Resolved loops tracking
    expect(ledgerAt3.activeOpenLoopItems?.length).toBe(0);
    expect(ledgerAt3.resolvedOpenLoopItems?.some((r) => r.id === "L001-1" && r.resolvedChapterOrder === 2)).toBe(true);
    expect(ledgerAt3.resolvedOpenLoopItems?.some((r) => r.id === "L001-2" && r.resolvedChapterOrder === 3)).toBe(true);

    // Dynamic Wiki graph boundary & lifeStatus
    const graphAt2 = runtime.kernel.buildWikiRelationGraph({
      ...scope,
      chapterOrderMax: 2,
      includeDraftOverlay: true,
      includeBoundaryState: true
    });
    const secretNodeAt2 = graphAt2.nodes.find((n) => n.id === secret.id);
    expect(secretNodeAt2?.redactedAtBoundary).toBe(true);
    expect(secretNodeAt2?.title).not.toContain("实验舱真相");
    const hawkNodeAt2 = graphAt2.nodes.find((n) => n.id === hawk.id);
    expect(hawkNodeAt2?.lifeStatus).toBe("DEAD");

    // Blast radius chapterImpacts + filterChapterOrder
    const blast = runtime.kernel.novelGraph.computeBlastRadius(scope, "ch-1", ["手半剑"], true, {
      filterChapterOrder: 3
    });
    expect(blast.chapterImpacts?.map((c) => c.chapterOrder)).toEqual([2, 3]);
    expect(blast.affectedChaptersCount).toBe(2);
    expect(blast.hits.every((h) => h.chapterOrder === 3)).toBe(true);

    // Paragraph context drawer query
    const ctx = runtime.kernel.novelGraph.getParagraphContext(scope, {
      ...scope,
      chapterId: "ch-1",
      paragraphIndex: 2,
      window: 1,
      includeDraftOverlay: true
    });
    expect(ctx.targetParagraphIndex).toBe(2);
    expect(ctx.paragraphs.map((p) => p.paragraphIndex)).toEqual([1, 2, 3]);
  });

  it("routes new wikiUpdates into PENDING proposals during consolidation while never auto-creating CHARACTER from statePatches", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w8-auto-wiki-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-auto-wiki", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第1章 雪夜", createdAt: 100 });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章 雪夜",
      content: "铁匠老霍克把半手剑递给江渡，女骑士艾琳守在栅栏旁，队伍在雪地里喘息。",
      actor: { kind: "user", id: "author" },
      operationId: "op-1"
    });

    const mockProvider = new MockModelProvider().setDynamicHandler(() => ({
      message: {
        role: "assistant",
        content: JSON.stringify({
          summaryL0: "老霍克赠剑，艾琳守夜。",
          digestL1: "风雪夜中，老霍克将半手剑交给江渡，女骑士艾琳在栅栏旁警戒。",
          openLoops: [{ text: "艾琳为何独自断后", priority: "HIGH" }],
          resolvedLoopIds: [],
          statePatches: [
            { kind: "LOCATION", subject: "艾琳", value: "栅栏旁", note: "女骑士警戒中" },
            { kind: "LIFE_STATUS", subject: "老霍克", value: "ALIVE", note: "铁匠" },
            { kind: "LOCATION", subject: "队伍", value: "雪地", note: "泛指集体应跳过" }
          ],
          wikiUpdates: [
            { title: "江渡", entityKind: "PERSON", significance: "MAJOR", category: "CHARACTER", summary: "接过半手剑。" }
          ]
        })
      }
    }));
    (runtime.providerFactory as any).getProvider = async () => mockProvider;

    const { ChapterConsolidationService } = await import("../../../apps/runtime/src/chapter-consolidation-service.js");
    const svc = new ChapterConsolidationService(runtime.kernel, runtime.providerFactory);
    const res = await svc.consolidateDraft(scope, "ch-1", "mock-profile", "DRAFT");

    expect(res.usedLlm).toBe(true);
    const entries = runtime.kernel.listTemporalWikiEntries({ ...scope, includeDraftOverlay: true });
    expect(entries.map((e) => e.title)).toEqual([]);
    const proposals = runtime.kernel.listWikiProposals(scope, "PENDING");
    expect(proposals.map((p) => p.title)).toContain("江渡");
    expect(proposals.map((p) => p.title)).not.toContain("队伍");
  });
});
