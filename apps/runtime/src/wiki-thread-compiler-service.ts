import type {
  ChapterDigestRecord,
  ProjectBranch,
  TemporalWikiEntry,
  UpsertWikiThreadPageInput,
  WikiAuthorityTier,
  WikiThreadCitation,
  WikiThreadDiscoveryProposal,
  WikiThreadPage
} from "@narrative-os/contracts";
import { computeThreadSourceFingerprint, type NarrativeKernel } from "@narrative-os/kernel";
import type { ModelProviderFactory } from "./provider-factory.js";

function clipText(value: string, maxLen: number): string {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 3)).trim()}...`;
}

function tryParseJson(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const match = /\{[\s\S]*\}/.exec(cleaned);
    if (!match) return null;
    try {
      const parsed = JSON.parse(match[0]);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
}

export class WikiThreadCompilerService {
  readonly #kernel: NarrativeKernel;
  readonly #providerFactory: ModelProviderFactory;

  constructor(kernel: NarrativeKernel, providerFactory: ModelProviderFactory) {
    this.#kernel = kernel;
    this.#providerFactory = providerFactory;
  }

  async #getExtractorProvider(modelProfileId?: string) {
    if (typeof this.#providerFactory.getProviderForRole === "function") {
      return this.#providerFactory.getProviderForRole("EXTRACTOR", modelProfileId);
    }
    return this.#providerFactory.getProvider(modelProfileId);
  }

  async discoverThreads(
    scope: ProjectBranch,
    options: { modelProfileId?: string | undefined; autoCreate?: boolean | undefined } = {}
  ): Promise<{
    readonly proposals: readonly WikiThreadDiscoveryProposal[];
    readonly createdThreads: readonly WikiThreadPage[];
    readonly usedLlm: boolean;
  }> {
    const entries = this.#kernel.listTemporalWikiEntries({ ...scope, includeDraftOverlay: true });
    const digests = this.#kernel.listChapterDigests(scope, { includeDraftOverlay: true });
    const existingThreads = this.#kernel.listWikiThreadPages({ ...scope, lens: "STORY_STATE" });
    const plan = this.#kernel.plan.getCurrentAcceptedPlanRevision(scope);

    let proposals: WikiThreadDiscoveryProposal[] | null = null;
    let usedLlm = false;

    const llmProposals = await this.#tryLlmDiscover(
      entries,
      digests,
      existingThreads,
      plan,
      options.modelProfileId
    );
    if (llmProposals && llmProposals.length > 0) {
      proposals = llmProposals;
      usedLlm = true;
    } else {
      proposals = this.#buildDeterministicProposals(entries, digests, existingThreads, plan);
    }

    const existingTitles = new Set(existingThreads.map((t) => t.title.trim().toLowerCase()));
    const createdThreads: WikiThreadPage[] = [];
    if (options.autoCreate) {
      for (const prop of proposals) {
        if (existingTitles.has(prop.title.trim().toLowerCase())) continue;
        const created = this.#kernel.upsertWikiThreadPage({
          projectId: scope.projectId,
          branchId: scope.branchId,
          lens: "STORY_STATE",
          title: prop.title,
          summaryL0: prop.summaryL0,
          focusPrompt: prop.focusPrompt,
          linkedWikiIds: prop.linkedWikiIds,
          plannedBlueprintMarkdown: prop.plannedBlueprintMarkdown,
          origin: "AI_DISCOVERED"
        });
        createdThreads.push(created);
        existingTitles.add(prop.title.trim().toLowerCase());
      }
    }

    return { proposals, createdThreads, usedLlm };
  }

  async compileThread(
    scope: ProjectBranch,
    threadId: string,
    options: { modelProfileId?: string | undefined; includeDraftOverlay?: boolean | undefined } = {}
  ): Promise<{ readonly thread: WikiThreadPage; readonly usedLlm: boolean }> {
    const existing = this.#kernel.getWikiThreadPage(threadId);
    if (!existing || existing.projectId !== scope.projectId || existing.branchId !== scope.branchId) {
      throw new Error(`WIKI_THREAD_NOT_FOUND: thread '${threadId}' does not exist in scope.`);
    }

    const includeDraftOverlay = options.includeDraftOverlay ?? true;
    const entries = this.#kernel.listTemporalWikiEntries({ ...scope, includeDraftOverlay });
    const digests = this.#kernel.listChapterDigests(scope, { includeDraftOverlay });

    const { fingerprint, relevantDigests } = computeThreadSourceFingerprint(existing, digests, entries);
    const linkedSet = new Set(existing.linkedWikiIds);
    const linkedEntries = entries.filter((e) => linkedSet.has(e.id));

    let summaryL0 = existing.summaryL0;
    let compiledActualMarkdown = "";
    let mermaidDiagram: string | undefined;
    let citations: WikiThreadCitation[] = [];
    let usedLlm = false;

    const llmResult = await this.#tryLlmCompile(
      existing,
      relevantDigests,
      linkedEntries,
      options.modelProfileId
    );
    if (llmResult) {
      usedLlm = true;
      summaryL0 = llmResult.summaryL0;
      compiledActualMarkdown = llmResult.compiledActualMarkdown;
      mermaidDiagram = llmResult.mermaidDiagram;
      citations = llmResult.citations;
    } else {
      const fallback = this.#buildDeterministicCompile(existing, relevantDigests, linkedEntries);
      summaryL0 = fallback.summaryL0;
      compiledActualMarkdown = fallback.compiledActualMarkdown;
      mermaidDiagram = fallback.mermaidDiagram;
      citations = fallback.citations;
    }

    // Preserve authorNotes and plannedBlueprintMarkdown untouched!
    const upsertInput: UpsertWikiThreadPageInput = {
      id: existing.id,
      projectId: existing.projectId,
      branchId: existing.branchId,
      lens: existing.lens,
      title: existing.title,
      summaryL0,
      focusPrompt: existing.focusPrompt,
      linkedWikiIds: existing.linkedWikiIds,
      ...(existing.chapterRangeStart !== undefined ? { chapterRangeStart: existing.chapterRangeStart } : {}),
      ...(existing.chapterRangeEnd !== undefined ? { chapterRangeEnd: existing.chapterRangeEnd } : {}),
      authorNotes: existing.authorNotes,
      plannedBlueprintMarkdown: existing.plannedBlueprintMarkdown,
      compiledActualMarkdown,
      ...(mermaidDiagram ? { mermaidDiagram } : {}),
      citations,
      compiledSourceHash: fingerprint,
      origin: existing.origin
    };

    const thread = this.#kernel.upsertWikiThreadPage(upsertInput);
    return { thread, usedLlm };
  }

  #buildDeterministicProposals(
    entries: readonly TemporalWikiEntry[],
    digests: readonly ChapterDigestRecord[],
    existingThreads: readonly WikiThreadPage[],
    plan: ReturnType<NarrativeKernel["plan"]["getCurrentAcceptedPlanRevision"]>
  ): WikiThreadDiscoveryProposal[] {
    const existingSet = new Set(existingThreads.map((t) => t.title.trim().toLowerCase()));
    const proposals: WikiThreadDiscoveryProposal[] = [];

    const characters = entries.filter((e) => e.category === "CHARACTER");
    if (characters.length > 0 && !existingSet.has("主要人物成长与关系线")) {
      const topChars = characters.slice(0, 4);
      proposals.push({
        title: "主要人物成长与关系线",
        summaryL0: `追踪${topChars.map((c) => c.title).join("、")}等核心角色的立场、能力与羁绊演进`,
        focusPrompt: "梳理核心人物在各章节的目标变化、关键抉择、能力/伤势变化及人际关系裂隙。",
        linkedWikiIds: topChars.map((c) => c.id),
        plannedBlueprintMarkdown: plan?.volumeContracts?.length
          ? plan.volumeContracts
              .map((v) => `- 第${v.volumeNumber}卷《${v.title}》预设目标：${v.theme || v.exitCondition || "推进人物蜕变"}`)
              .join("\n")
          : "- [预设] 开端立场确立 → 中盘危机考验 → 角色观念转折"
      });
    }

    const secrets = entries.filter((e) => e.category === "SECRET_FORESHADOW");
    const openLoopCount = digests.reduce((sum, d) => sum + d.openLoops.length, 0);
    if ((secrets.length > 0 || openLoopCount > 0) && !existingSet.has("伏笔、暗线与悬念回收线")) {
      proposals.push({
        title: "伏笔、暗线与悬念回收线",
        summaryL0: `追踪本书 ${secrets.length} 项秘密设定与各章 ${openLoopCount} 条活跃悬念的埋设与回收`,
        focusPrompt: "盘点每章新埋与已收束的伏笔线索、幕后真相与读者当前已知边界。",
        linkedWikiIds: secrets.slice(0, 6).map((s) => s.id),
        plannedBlueprintMarkdown: "- [预设] 早期表象线索投放 → 局部真相碰撞 → 关键反转揭示"
      });
    }

    const worldAndArtifacts = entries.filter(
      (e) => e.category === "WORLD_RULE" || e.category === "LOCATION_FACTION"
    );
    if (worldAndArtifacts.length > 0 && !existingSet.has("世界规则、势力与关键道具线")) {
      const top = worldAndArtifacts.slice(0, 5);
      proposals.push({
        title: "世界规则、势力与关键道具线",
        summaryL0: `追踪${top.map((x) => x.title).join("、")}等规则、关键道具与势力格局演变`,
        focusPrompt: "梳理关键道具流转、规则触发边界、势力博弈与环境局势变迁。",
        linkedWikiIds: top.map((x) => x.id),
        plannedBlueprintMarkdown: plan?.bookContract?.premise
          ? `- 核心前提约束：${plan.bookContract.premise}`
          : "- [预设] 规则初显 → 边界试探 → 格局重构"
      });
    }

    if (proposals.length === 0 && !existingSet.has("全书主线推进总览")) {
      proposals.push({
        title: "全书主线推进总览",
        summaryL0: "按时间顺序串联本书主线剧情转折与关键事件节点",
        focusPrompt: "汇总各章核心冲突、转折后果与下一阶段钩子。",
        linkedWikiIds: entries.slice(0, 6).map((e) => e.id),
        plannedBlueprintMarkdown: plan?.bookContract?.premise || "- 待补充主线预设阶段"
      });
    }

    return proposals;
  }

  #buildDeterministicCompile(
    thread: WikiThreadPage,
    relevantDigests: readonly ChapterDigestRecord[],
    linkedEntries: readonly TemporalWikiEntry[]
  ): {
    summaryL0: string;
    compiledActualMarkdown: string;
    mermaidDiagram?: string | undefined;
    citations: WikiThreadCitation[];
  } {
    const sections: string[] = [];
    const citations: WikiThreadCitation[] = [];

    if (thread.authorNotes.trim()) {
      sections.push(`> **已生效作者纠偏批注**：${thread.authorNotes.trim()}`);
      sections.push("");
    }

    if (relevantDigests.length === 0 && linkedEntries.every((e) => e.progressions.length === 0)) {
      sections.push("当前尚未有匹配本线索的已整理章节实绩。请先在写作台或大纲页提炼章节摘要。");
      return {
        summaryL0: thread.summaryL0 || `${thread.title}（暂无实绩进展）`,
        compiledActualMarkdown: sections.join("\n"),
        citations: []
      };
    }

    sections.push(`### 已写实绩进展（覆盖 ${relevantDigests.length} 章）`);
    const mermaidLines: string[] = ["flowchart TD"];

    for (let i = 0; i < relevantDigests.length; i += 1) {
      const d = relevantDigests[i]!;
      const tierLabel = d.authorityTier === "CANON" ? "已入典定稿" : "初稿暂定";
      sections.push(`- **[第${d.chapterOrder}章《${d.chapterTitle}》 · ${tierLabel}]**：${d.digestL1 || d.summaryL0}`);
      if (d.cliffhanger) {
        sections.push(`  - 悬念/承接：${d.cliffhanger}`);
      }
      citations.push({
        chapterId: d.chapterId,
        chapterOrder: d.chapterOrder,
        chapterTitle: d.chapterTitle,
        quote: clipText(d.summaryL0 || d.digestL1, 68),
        authorityTier: d.authorityTier as WikiAuthorityTier
      });

      const nodeId = `Ch${d.chapterOrder}`;
      const label = clipText(d.summaryL0 || d.chapterTitle, 28).replace(/["`\[\]]/g, "");
      mermaidLines.push(`  ${nodeId}["第${d.chapterOrder}章: ${label}"]`);
      if (i > 0) {
        mermaidLines.push(`  Ch${relevantDigests[i - 1]!.chapterOrder} --> ${nodeId}`);
      }
    }

    if (linkedEntries.length > 0) {
      sections.push("");
      sections.push("### 关联词条状态演进");
      for (const entry of linkedEntries) {
        const progs = entry.progressions.slice(-4);
        if (progs.length === 0) {
          sections.push(`- **${entry.title}**：${entry.summaryL0}`);
          continue;
        }
        sections.push(`- **${entry.title}**`);
        for (const p of progs) {
          sections.push(`  - 第${p.chapterOrder}章 [${p.authorityTier === "CANON" ? "定稿" : "初稿"}]：${p.summary}`);
        }
      }
    }

    const latestDigest = relevantDigests[relevantDigests.length - 1];
    const summaryL0 = latestDigest
      ? clipText(`${thread.title}（截至第${latestDigest.chapterOrder}章）：${latestDigest.summaryL0}`, 96)
      : thread.summaryL0;

    return {
      summaryL0,
      compiledActualMarkdown: sections.join("\n"),
      ...(relevantDigests.length > 0 ? { mermaidDiagram: mermaidLines.join("\n") } : {}),
      citations
    };
  }

  #buildBudgetedDigestSummaryForDiscover(
    digests: readonly ChapterDigestRecord[],
    plan: ReturnType<NarrativeKernel["plan"]["getCurrentAcceptedPlanRevision"]>,
    maxBudgetChars = 9000
  ): {
    readonly totalDigests: number;
    readonly volumeRollups: readonly {
      readonly volumeLabel: string;
      readonly chapterRange: string;
      readonly chapterCount: number;
      readonly highlights: string;
      readonly openLoops: readonly string[];
    }[];
    readonly recentDigests: readonly {
      readonly chapterOrder: number;
      readonly chapterTitle: string;
      readonly tier: WikiAuthorityTier;
      readonly summaryL0: string;
      readonly openLoops: readonly string[];
    }[];
  } {
    const sorted = [...digests].sort((a, b) => a.chapterOrder - b.chapterOrder);
    const recentWindowSize = sorted.length <= 30 ? sorted.length : 15;
    const olderDigests = sorted.slice(0, sorted.length - recentWindowSize);
    const recentSlice = sorted.slice(-recentWindowSize);

    const recentDigests = recentSlice.map((d) => ({
      chapterOrder: d.chapterOrder,
      chapterTitle: d.chapterTitle,
      tier: d.authorityTier,
      summaryL0: clipText(d.summaryL0 || d.digestL1, 80),
      openLoops: d.openLoops.slice(0, 3)
    }));

    const volumeRollups: Array<{
      readonly volumeLabel: string;
      readonly chapterRange: string;
      readonly chapterCount: number;
      readonly highlights: string;
      readonly openLoops: readonly string[];
    }> = [];

    if (olderDigests.length > 0) {
      const planVolumes = [...(plan?.volumeContracts ?? [])].sort((a, b) => a.volumeNumber - b.volumeNumber);
      const groups: Array<{ label: string; items: ChapterDigestRecord[] }> = [];

      if (planVolumes.length > 0) {
        const assigned = new Set<string>();
        for (const vol of planVolumes) {
          const items = olderDigests.filter(
            (d) => d.chapterOrder >= vol.targetChapterRange.start && d.chapterOrder <= vol.targetChapterRange.end
          );
          if (items.length > 0) {
            for (const d of items) assigned.add(d.chapterId);
            groups.push({ label: `第${vol.volumeNumber}卷《${vol.title}》`, items });
          }
        }
        const leftovers = olderDigests.filter((d) => !assigned.has(d.chapterId));
        if (leftovers.length > 0) {
          groups.push({ label: "其他早期章节", items: leftovers });
        }
      } else {
        const blockSize = 15;
        for (let i = 0; i < olderDigests.length; i += blockSize) {
          const slice = olderDigests.slice(i, i + blockSize);
          const first = slice[0]!.chapterOrder;
          const last = slice[slice.length - 1]!.chapterOrder;
          groups.push({ label: `阶段汇总（第${first}~${last}章）`, items: slice });
        }
      }

      const recentChars = JSON.stringify(recentDigests).length;
      const remainingBudget = Math.max(1500, maxBudgetChars - recentChars);
      const perGroupHighlightChars = Math.max(140, Math.floor(remainingBudget / Math.max(1, groups.length) - 120));

      for (const grp of groups) {
        const first = grp.items[0]!.chapterOrder;
        const last = grp.items[grp.items.length - 1]!.chapterOrder;
        const sampled =
          grp.items.length <= 5
            ? grp.items
            : [
                grp.items[0]!,
                grp.items[Math.floor(grp.items.length * 0.25)]!,
                grp.items[Math.floor(grp.items.length * 0.5)]!,
                grp.items[Math.floor(grp.items.length * 0.75)]!,
                grp.items[grp.items.length - 1]!
              ].filter((x, idx, arr) => arr.findIndex((y) => y.chapterId === x.chapterId) === idx);
        const highlights = clipText(
          sampled.map((d) => `Ch${d.chapterOrder}:${clipText(d.summaryL0 || d.digestL1, 44)}`).join("；"),
          perGroupHighlightChars
        );
        const openLoops = Array.from(new Set(grp.items.flatMap((d) => d.openLoops))).slice(0, 6);
        volumeRollups.push({
          volumeLabel: grp.label,
          chapterRange: `Ch${first}-Ch${last}`,
          chapterCount: grp.items.length,
          highlights,
          openLoops
        });
      }
    }

    return {
      totalDigests: sorted.length,
      volumeRollups,
      recentDigests
    };
  }

  async #tryLlmDiscover(
    entries: readonly TemporalWikiEntry[],
    digests: readonly ChapterDigestRecord[],
    existingThreads: readonly WikiThreadPage[],
    plan: ReturnType<NarrativeKernel["plan"]["getCurrentAcceptedPlanRevision"]>,
    modelProfileId?: string
  ): Promise<WikiThreadDiscoveryProposal[] | null> {
    try {
      const provider = await this.#getExtractorProvider(modelProfileId);
      // Prioritize most active/progressed entries across all chapters rather than blind slice(0, 40)
      const sortedEntries = [...entries].sort((a, b) => {
        const progDiff = b.progressions.length - a.progressions.length;
        if (progDiff !== 0) return progDiff;
        return b.updatedAt - a.updatedAt;
      });
      const wikiList = sortedEntries.slice(0, 80).map((e) => ({
        id: e.id,
        category: e.category,
        title: e.title,
        summaryL0: clipText(e.summaryL0, 60)
      }));
      const digestPayload = this.#buildBudgetedDigestSummaryForDiscover(digests, plan);
      const systemPrompt = [
        "你是小说版 DeepWiki 的首席架构师。",
        "请根据本书的规划蓝图、现有 Wiki 词条目录与已写章节摘要，为这本小说动态设计 3～5 条最核心、最值得跨章追踪的“线索专题页”。",
        "切勿照搬固定模板，应紧贴本书具体题材（如特定污染体系、核心道具流转、关键人物关系线、悬疑暗线）。"
      ].join("\n");

      const userPrompt = [
        `作品标题：${plan?.bookContract?.title ?? "未命名作品"} | 核心前提：${plan?.bookContract?.premise ?? "暂无"}`,
        `已存在线索（勿重复）：${existingThreads.map((t) => t.title).join("、") || "无"}`,
        `L0 Wiki 词条目录（按活跃度优先，共 ${entries.length} 条，展示 ${wikiList.length} 条）：${JSON.stringify(wikiList)}`,
        digestPayload.volumeRollups.length > 0
          ? `早期分卷/阶段汇总（覆盖全书共 ${digestPayload.totalDigests} 章）：${JSON.stringify(digestPayload.volumeRollups)}`
          : "",
        `近期章节摘要：${JSON.stringify(digestPayload.recentDigests)}`,
        "返回严格 JSON：",
        `{"threads":[{"title":"专题线标题","summaryL0":"一句话概述(<=60字)","focusPrompt":"这条线重点追踪什么变化","linkedWikiIds":["关联词条id"],"plannedBlueprintMarkdown":"基于目前大纲生成的预期阶段列表(Markdown)"}]}`
      ]
        .filter(Boolean)
        .join("\n");

      const res = await provider.generate(
        systemPrompt,
        [{ role: "user", content: userPrompt }],
        [],
        undefined,
        { type: "json_object" }
      );
      const rawResponseText =
        res.message?.content ?? (res as { text?: string }).text ?? "";
      const parsed = tryParseJson(rawResponseText);
      const raw = Array.isArray(parsed?.threads) ? parsed!.threads : null;
      if (!raw || raw.length === 0) return null;

      const validIds = new Set(entries.map((e) => e.id));
      const proposals: WikiThreadDiscoveryProposal[] = [];
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const title = String(obj.title ?? "").trim();
        if (!title) continue;
        const linkedWikiIds = Array.isArray(obj.linkedWikiIds)
          ? obj.linkedWikiIds.map((id) => String(id)).filter((id) => validIds.has(id))
          : [];
        proposals.push({
          title,
          summaryL0: clipText(String(obj.summaryL0 ?? title), 90),
          focusPrompt: String(obj.focusPrompt ?? title),
          linkedWikiIds,
          plannedBlueprintMarkdown: String(obj.plannedBlueprintMarkdown ?? "")
        });
      }
      return proposals.length > 0 ? proposals : null;
    } catch {
      return null;
    }
  }

  async #tryLlmCompile(
    thread: WikiThreadPage,
    relevantDigests: readonly ChapterDigestRecord[],
    linkedEntries: readonly TemporalWikiEntry[],
    modelProfileId?: string
  ): Promise<{
    summaryL0: string;
    compiledActualMarkdown: string;
    mermaidDiagram?: string | undefined;
    citations: WikiThreadCitation[];
  } | null> {
    if (relevantDigests.length === 0 && linkedEntries.length === 0) return null;
    try {
      const provider = await this.#getExtractorProvider(modelProfileId);
      const systemPrompt = [
        "你是小说版 DeepWiki 编译器。",
        "你的职责是根据“已写章节摘要与词条演变”为专题线索页编译最新的跨章实绩综述与 Mermaid 脉络图。",
        "硬约束：1) 严格依据提供文本，不臆造未发生的情节；2) 若提供作者纠偏批注(authorNotes)，必须无条件以其为准修正理解；3) 区分已入典定稿(CANON)与前文初稿(DRAFT)。"
      ].join("\n");

      // Tiered window + token/char budget so 31-200 chapter threads stay visible without overflowing context
      const sortedRelevant = [...relevantDigests].sort((a, b) => a.chapterOrder - b.chapterOrder);
      const recentCutoff = Math.max(0, sortedRelevant.length - 15);
      const olderRelevant = sortedRelevant.slice(0, recentCutoff);
      const recentRelevant = sortedRelevant.slice(recentCutoff);
      const compactOlderDigests = olderRelevant.map((d) => ({
        chapterId: d.chapterId,
        chapterOrder: d.chapterOrder,
        chapterTitle: d.chapterTitle,
        tier: d.authorityTier,
        summaryL0: clipText(d.summaryL0 || d.digestL1, 80),
        ...(d.openLoops.length > 0 ? { openLoops: d.openLoops.slice(0, 2) } : {})
      }));
      const detailedRecentDigests = recentRelevant.map((d) => ({
        chapterId: d.chapterId,
        chapterOrder: d.chapterOrder,
        chapterTitle: d.chapterTitle,
        tier: d.authorityTier,
        digestL1: d.digestL1,
        cliffhanger: d.cliffhanger,
        openLoops: d.openLoops
      }));

      // Enforce char budget (~14k chars) on older digests if thread spans 100-200 chapters
      let budgetedOlder = compactOlderDigests;
      const olderJson = JSON.stringify(compactOlderDigests);
      if (olderJson.length > 8000 && compactOlderDigests.length > 20) {
        const stride = Math.ceil(compactOlderDigests.length / 40);
        budgetedOlder = compactOlderDigests.filter(
          (_, idx) => idx === 0 || idx === compactOlderDigests.length - 1 || idx % stride === 0
        );
      }

      const compactLinkedEntries = linkedEntries.map((e) => {
        const sortedProgs = [...e.progressions].sort((a, b) => a.chapterOrder - b.chapterOrder);
        const recentProgs = sortedProgs.slice(-12);
        const olderProgs = sortedProgs.slice(0, Math.max(0, sortedProgs.length - 12));
        return {
          title: e.title,
          ...(olderProgs.length > 0
            ? {
                earlierProgressionsSummary: clipText(
                  olderProgs.map((p) => `Ch${p.chapterOrder}:${clipText(p.summary, 32)}`).join("；"),
                  240
                )
              }
            : {}),
          progressions: recentProgs.map((p) => ({
            chapterOrder: p.chapterOrder,
            tier: p.authorityTier,
            summary: p.summary,
            quote: p.evidenceQuote
          }))
        };
      });

      const userPrompt = [
        `专题线标题：${thread.title}`,
        `追踪焦点：${thread.focusPrompt}`,
        thread.authorNotes.trim() ? `【作者置顶批注与纠偏】：\n${thread.authorNotes}` : "",
        thread.plannedBlueprintMarkdown.trim() ? `【预设规划蓝图（供对照偏离度）】：\n${thread.plannedBlueprintMarkdown}` : "",
        thread.compiledActualMarkdown.trim() ? `【上一版编译内容（增量对照参考）】：\n${thread.compiledActualMarkdown.slice(0, 2000)}` : "",
        budgetedOlder.length > 0
          ? `【早期关联章节概览（共 ${olderRelevant.length} 章，展示 ${budgetedOlder.length} 个关键节点）】：\n${JSON.stringify(budgetedOlder)}`
          : "",
        `【近期关联章节详细摘要（共 ${recentRelevant.length} 章）】：\n${JSON.stringify(detailedRecentDigests)}`,
        `【关联设定词条演变】：\n${JSON.stringify(compactLinkedEntries)}`,
        "返回严格 JSON：",
        `{"summaryL0":"截至当前最新进度的一句话概括","compiledActualMarkdown":"结构化 Markdown 实绩脉络（按阶段梳理、点出已落地/偏离规划/未收束悬念）","mermaidDiagram":"flowchart TD ... (合法 Mermaid 语法，无 markdown 围栏)","citations":[{"chapterId":"章节id","chapterOrder":1,"chapterTitle":"章节名","quote":"原章关键依据一句话","authorityTier":"CANON|DRAFT"}]}`
      ]
        .filter(Boolean)
        .join("\n\n");

      const res = await provider.generate(
        systemPrompt,
        [{ role: "user", content: userPrompt }],
        [],
        undefined,
        { type: "json_object" }
      );
      const rawResponseText =
        res.message?.content ?? (res as { text?: string }).text ?? "";
      const parsed = tryParseJson(rawResponseText);
      if (!parsed || typeof parsed.compiledActualMarkdown !== "string") return null;

      const rawCitations = Array.isArray(parsed.citations) ? parsed.citations : [];
      const citations: WikiThreadCitation[] = [];
      for (const c of rawCitations) {
        if (!c || typeof c !== "object") continue;
        const obj = c as Record<string, unknown>;
        const matchedDigest = obj.chapterId
          ? relevantDigests.find((d) => d.chapterId === String(obj.chapterId))
          : relevantDigests.find((d) => d.chapterOrder === Number(obj.chapterOrder));
        const chapterId = obj.chapterId ? String(obj.chapterId) : matchedDigest?.chapterId;
        if (!chapterId || !obj.quote) continue;
        citations.push({
          chapterId,
          chapterOrder: Number(obj.chapterOrder ?? matchedDigest?.chapterOrder ?? 1),
          chapterTitle: String(obj.chapterTitle ?? matchedDigest?.chapterTitle ?? ""),
          quote: clipText(String(obj.quote), 90),
          authorityTier: obj.authorityTier === "CANON" || (!obj.authorityTier && matchedDigest?.authorityTier === "CANON") ? "CANON" : "DRAFT"
        });
      }

      const mermaid = typeof parsed.mermaidDiagram === "string" ? parsed.mermaidDiagram.trim() : "";
      return {
        summaryL0: clipText(String(parsed.summaryL0 ?? thread.summaryL0 ?? thread.title), 96),
        compiledActualMarkdown: parsed.compiledActualMarkdown.trim(),
        ...(mermaid ? { mermaidDiagram: mermaid } : {}),
        citations
      };
    } catch {
      return null;
    }
  }
}
