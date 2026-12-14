import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { MockModelProvider, renderLayeredNarrativeContext } from "@narrative-os/agent-adapter";

describe("W6-L01 Temporal Wiki, Dual-Track Ledger & Discussion Tools", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it("supports Temporal Wiki CRUD, [[WikiLink]] backlinks, SillyTavern trigger scan, temporal slicing and spoiler redaction", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w6-wiki-core-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w6", branchId: "main" };
    const kernel = runtime.kernel;

    const sect = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "LOCATION_FACTION",
      title: "青玄宗",
      aliases: ["玄门祖庭"],
      contentMarkdown: "东域三大修仙宗门之一，护山大阵需要[[灵脉核心]]驱动。",
      visibility: "PUBLIC",
      authorityTier: "CANON"
    });

    const secretCore = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "灵脉核心",
      aliases: ["古井微光"],
      contentMarkdown: "实为上古魔尊封印之眼，第20章后才会揭开真相。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 20,
      safeSummaryPrompt: "第20章前仅知古井偶有灵光闪烁，切勿剧透魔尊封印。",
      authorityTier: "CANON"
    });

    const hero = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "林渊",
      aliases: ["林师兄", "青衫弟子"],
      contentMarkdown: "外门杂役弟子，入门自[[青玄宗]]。",
      visibility: "PUBLIC",
      authorityTier: "CANON",
      progressions: [
        {
          chapterId: "chapter-1",
          chapterOrder: 1,
          authorityTier: "CANON",
          summary: "于百草园发现古井异常。"
        },
        {
          chapterId: "chapter-5",
          chapterOrder: 5,
          authorityTier: "DRAFT",
          summary: "在长老试炼中意外引动剑意。"
        }
      ]
    });

    const reloadedSect = kernel.getTemporalWikiEntry(sect.id)!;
    expect(reloadedSect.outboundLinks).toContain("灵脉核心");
    expect(reloadedSect.backlinks?.some((b) => b.sourceId === hero.id)).toBe(true);

    const reloadedCore = kernel.getTemporalWikiEntry(secretCore.id)!;
    expect(reloadedCore.backlinks?.some((b) => b.sourceId === sect.id)).toBe(true);

    // At chapter 3: alias matches "林师兄" -> recursively triggers "青玄宗" -> triggers redacted "灵脉核心"
    const previewCh3 = kernel.temporalWiki.previewTriggers({
      ...scope,
      boundaryChapterOrder: 3,
      scanText: "今日林师兄独自走进山门。",
      includeDraftOverlay: true,
      tokenBudget: 3000,
      maxRecursionHops: 2
    });

    const triggeredIds = previewCh3.triggered.map((item) => item.entry.id);
    expect(triggeredIds).toContain(hero.id);
    expect(triggeredIds).toContain(sect.id);
    expect(triggeredIds).toContain(secretCore.id);

    const heroTrigger = previewCh3.triggered.find((item) => item.entry.id === hero.id)!;
    expect(heroTrigger.triggerReason).toBe("ALIAS_MATCH");
    expect(heroTrigger.visibleProgressions.map((p) => p.chapterOrder)).toEqual([1]);

    const secretTrigger = previewCh3.triggered.find((item) => item.entry.id === secretCore.id)!;
    expect(secretTrigger.redacted).toBe(true);
    expect(secretTrigger.renderedMarkdown).toContain("切勿剧透魔尊封印");
    expect(secretTrigger.renderedMarkdown).not.toContain("魔尊封印之眼");
  });

  it("losslessly auto-projects existing Accepted DesignRevision into Temporal Wiki entries", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w6-wiki-proj-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-legacy", branchId: "main" };
    const proposed = runtime.kernel.design.proposeDesignChange({
      ...scope,
      baseRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-design-1",
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-char-1",
            domain: "CHARACTER",
            name: "沈清秋",
            naturalLanguageDesc: "冷面剑修长老",
            structuredPayload: { aliases: ["沈长老"], realm: "金丹后期" },
            constraints: [{ id: "c1", type: "HARD_CONSTRAINT", description: "从不无故伤及无辜", targetDomain: "CHARACTER" }],
            secretMetadata: {
              visibilityLevel: "AUTHOR_ONLY",
              revealedAtChapterId: "chapter-18",
              safeBehaviorPrompt: "第18章前表现严厉冷漠，不暴露暗中护短之心。"
            }
          }
        ],
        updated: [],
        removed: []
      }
    });
    runtime.kernel.design.acceptDesignProposal({
      proposalId: proposed.proposal.id,
      expectedCurrentRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-design-accept"
    });

    const projected = runtime.kernel.listTemporalWikiEntries({ ...scope, includeDraftOverlay: true });
    expect(projected).toHaveLength(1);
    expect(projected[0]!.title).toBe("沈清秋");
    expect(projected[0]!.category).toBe("CHARACTER");
    expect(projected[0]!.aliases).toEqual(["沈长老"]);
    expect(projected[0]!.visibility).toBe("SPOILER_HIDDEN");
    expect(projected[0]!.revealChapterOrder).toBe(18);
    expect(projected[0]!.contentMarkdown).toContain("金丹后期");
    expect(projected[0]!.contentMarkdown).toContain("从不无故伤及无辜");
  });

  it("isolates Locked Canon Base vs Draft Provisional Overlay and promotes cleanly on lock", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w6-ledger-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-ledger", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "chapter-1", narrativeOrder: 1, title: "第一章 初入宗门", createdAt: Date.now() });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "chapter-2", narrativeOrder: 2, title: "第二章 暗井微光", createdAt: Date.now() });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "chapter-3", narrativeOrder: 3, title: "第三章 剑气初鸣", createdAt: Date.now() });

    const hero = runtime.kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "苏尘",
      contentMarkdown: "主角，擅长察言观色。",
      authorityTier: "CANON"
    });

    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "chapter-1",
      title: "第一章 初入宗门",
      content: "苏尘清晨挑水经过百草园，听闻山门将有大比。",
      operationId: "op-draft-1",
      actor: { kind: "user", id: "author" }
    });
    runtime.kernel.createWorkingDraft({
      ...scope,
      chapterId: "chapter-2",
      title: "第二章 暗井微光",
      content: "深夜苏尘在古井旁捡到一枚残缺玉简，耳畔响起低语？",
      operationId: "op-draft-2",
      actor: { kind: "user", id: "author" }
    });

    // Lock chapter 1 into Canon, consolidate chapter 2 as Draft Overlay
    const canon1 = await runtime.chapterConsolidationService.lockCanonDigest(scope, "chapter-1");
    expect(canon1.promotedToCanon).toBe(true);
    expect(canon1.digest.authorityTier).toBe("CANON");

    const draft2 = await runtime.chapterConsolidationService.consolidateDraft(scope, "chapter-2");
    expect(draft2.promotedToCanon).toBe(false);
    expect(draft2.digest.authorityTier).toBe("DRAFT");
    expect(draft2.digest.mentionedWikiIds).toContain(hero.id);

    // Build ledger at Chapter 3 with includeDraftOverlay = true vs false
    const ledgerWithDraft = runtime.kernel.getStoryProgressLedger(scope, {
      boundaryChapterId: "chapter-3",
      includeDraftOverlay: true
    });
    expect(ledgerWithDraft.canonChapters.map((c) => c.chapterId)).toEqual(["chapter-1"]);
    expect(ledgerWithDraft.draftOverlayChapters.map((c) => c.chapterId)).toEqual(["chapter-2"]);

    const ledgerCanonOnly = runtime.kernel.getStoryProgressLedger(scope, {
      boundaryChapterId: "chapter-3",
      includeDraftOverlay: false
    });
    expect(ledgerCanonOnly.canonChapters.map((c) => c.chapterId)).toEqual(["chapter-1"]);
    expect(ledgerCanonOnly.draftOverlayChapters).toHaveLength(0);

    const xmlPrompt = renderLayeredNarrativeContext({
      ...scope,
      role: "WRITER",
      ledger: ledgerWithDraft,
      triggeredWiki: runtime.kernel.temporalWiki.previewTriggers({
        ...scope,
        boundaryChapterOrder: 3,
        scanText: "苏尘"
      })
    });
    expect(xmlPrompt).toContain("[已入典定稿 · 铁律事实]");
    expect(xmlPrompt).toContain("[前文初稿 · 暂定衔接]");
    expect(xmlPrompt).toContain("<book_index>");
    expect(xmlPrompt).toContain("<active_wiki");
    expect(xmlPrompt).toContain("[第1章 · 定稿]");
  });

  it("preserves working focus in DISCUSSION mode and unlocks read-only wiki_search / chapter_digest_read tools", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w6-pi-discuss-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-pi", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "chapter-1", narrativeOrder: 1, title: "第一章 雾夜", createdAt: Date.now() });
    runtime.kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "寒渊剑意",
      contentMarkdown: "施展时会令周围温度骤降，需要以灵脉温养。",
      authorityTier: "CANON"
    });

    const snap = runtime.workingContextService.putSnapshot({
      ...scope,
      surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER",
      focusedObjectId: "chapter-1",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      workingVersion: 1,
      structuredState: {
        chapterDraft: { chapterId: "chapter-1", title: "第一章 雾夜", content: "雾夜里剑气森寒，他握紧长剑。", draftVersion: 1 },
        selection: { selectedText: "雾夜里剑气森寒" }
      }
    });

    let capturedSystem = "";
    let advertisedNames: string[] = [];
    const mockProvider = new MockModelProvider().setDynamicHandler((systemPrompt, messages, tools) => {
      capturedSystem = systemPrompt;
      advertisedNames = tools.map((t) => t.name);
      if (!messages.some((m) => m.role === "tool")) {
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "wiki-call-1", name: "wiki_search", arguments: { query: "寒渊剑意" } }]
          }
        };
      }
      const toolMsg = messages.find((m) => m.role === "tool");
      return {
        message: {
          role: "assistant",
          content: `已在讨论中查阅词条：${String(toolMsg?.content ?? "").includes("寒渊剑意") ? "寒渊剑意" : "未找到"}`
        }
      };
    });

    // Override providerFactory for deterministic mock discussion test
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
      workingContextSnapshotId: snap.snapshotId,
      contextChapterId: "chapter-1",
      text: "这段雾夜里的剑气怎么衔接寒渊剑意比较好？"
    });

    expect(advertisedNames).toContain("wiki_search");
    expect(advertisedNames).toContain("wiki_read");
    expect(advertisedNames).toContain("chapter_digest_read");
    expect(advertisedNames).not.toContain("manuscript_patch_propose");
    expect(advertisedNames).not.toContain("design_propose_change");
    expect(capturedSystem).toContain('<workspace_focus mode="WORKING_COPY_READ_ONLY"');
    expect(capturedSystem).toContain("雾夜里剑气森寒");
    expect(turn.toolCalls.map((t) => t.name)).toContain("wiki_search");
    expect(turn.text).toContain("寒渊剑意");
  });
});
