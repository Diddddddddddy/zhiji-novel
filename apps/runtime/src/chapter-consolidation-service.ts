import {
  computeWorkingTextHash,
  NarrativeAuthorityError,
  NARRATIVE_STATE_PATCH_KINDS,
  type ChapterConsolidationResult,
  type ChapterDigestRecord,
  type ChapterDriftCheckResult,
  type ChapterDriftFinding,
  type ChapterOpenLoopItem,
  type ExtractedWikiDelta,
  type LiveNarrativeStateSnapshot,
  type NarrativeStatePatch,
  type NarrativeStatePatchKind,
  type ProjectBranch,
  type SaveChapterDigestInput,
  type SkippedWikiProgression,
  type TemporalWikiEntry,
  type VerbatimQuoteRecord,
  type WikiAuthorityTier,
  type WikiCategory,
  type WikiEntityProposal,
  type WikiProgressionConflict,
  type WikiProgressionEntry,
  type WikiProposalEntityKind,
  type WikiProposalSignificance
} from "@narrative-os/contracts";
import {
  createEntityAliasResolver,
  extractDerivedTriggerTerms,
  extractKeyVerbatimQuotes,
  scanWikiTriggers,
  splitChapterParagraphs,
  type NarrativeKernel
} from "@narrative-os/kernel";
import type { ModelProviderFactory } from "./provider-factory.js";

/**
 * Deterministic contradiction check between an existing TemporalWikiEntry (and its prior progressions)
 * and a newly proposed chapter progression summary.
 * Prevents silent write-back pollution (e.g. rewriting "人形木偶" into "羽毛斑斓的实体怪鸟", or reusing a burned-out anomaly).
 */
export function detectWikiProgressionConflict(
  entry: TemporalWikiEntry,
  proposedSummary: string
): string | null {
  const existingText = [
    entry.summaryL0,
    entry.contentMarkdown,
    ...entry.progressions.map((p) => p.summary)
  ].join("\n");
  const proposed = proposedSummary.trim();
  if (!proposed) return null;

  // 1. Physical form / ontology contradiction: puppet/construct vs live bird/creature
  if (
    /(?:人形木偶|木偶|傀儡)/.test(existingText) &&
    /(?:羽毛|鸟喙|实体怪鸟|活鸟|怪鸟|羽翼)/.test(proposed) &&
    !/(?:伪装|幻化|寄宿|附身|变形)/.test(proposed)
  ) {
    return `既有词条定义为「人形木偶/傀儡」，新章演进却描述为「羽毛/鸟喙/实体怪鸟」，存在核心形态冲突。`;
  }

  // 2. Burned-out / destroyed / paralyzed entity reused as active without repair
  const latestProg = entry.progressions.at(-1)?.summary ?? "";
  if (
    /(?:彻底烧毁|精神.*烧毁|彻底瘫痪|已销毁|已损毁|彻底失效)/.test(latestProg) &&
    /(?:正常发动|释放模因|主动释放|大声复读|发威|正常使用|再次启动)/.test(proposed) &&
    !/(?:修复|恢复|重启|复苏|重铸)/.test(proposed)
  ) {
    return `既有演进已记录该词条「烧毁/瘫痪/失效」（${latestProg}），新章未交代修复却再次激活使用。`;
  }

  // 3. Realm contradiction without breakthrough event (e.g. "筑基无望" -> "筑基期/筑基真元")
  if (
    /(?:筑基无望|炼气(?:[一二三四五六七八九十\d]+层|期|圆满))/.test(existingText) &&
    /(?:筑基(?:期|初期|中期|后期|真元|修士)|金丹(?:期|真元|修士))/.test(proposed) &&
    !/(?:突破|破境|晋升|凝结|结丹|成功筑基)/.test(proposed)
  ) {
    return `既有设定记录角色处于炼气/筑基无望阶段，新章未经突破即出现高阶境界描写。`;
  }

  // 4. Dead character acting alive in non-flashback progression
  if (
    entry.category === "CHARACTER" &&
    /(?:已死亡|阵亡|身死|气绝身亡|化为干尸|被斩杀|丧命)/.test(latestProg) &&
    /(?:亲自出面|现身交谈|联手|赶来|带人前来|发号施令|冷笑|出手相助)/.test(proposed) &&
    !/(?:回忆|遗体|尸体|生前|复活|复苏|夺舍|替身|假死|幻象)/.test(proposed)
  ) {
    return `既有演进已记录角色「${entry.title}」死亡（${latestProg}），新章未交代复活或回忆语境却再次主动出场。`;
  }

  return null;
}

function extractVerbatimQuotesFromDigest(digest: ChapterDigestRecord): VerbatimQuoteRecord[] {
  const quotes: VerbatimQuoteRecord[] = [];
  for (const patch of digest.statePatches ?? []) {
    if (patch.kind !== "VERBATIM_QUOTE") continue;
    const sceneNumber =
      typeof patch.meta?.sceneNumber === "number" && Number.isFinite(patch.meta.sceneNumber)
        ? patch.meta.sceneNumber
        : undefined;
    const contextTag =
      patch.attrKey?.trim() ||
      (typeof patch.meta?.contextTag === "string" && patch.meta.contextTag.trim()
        ? patch.meta.contextTag.trim()
        : undefined);
    quotes.push({
      speaker: patch.subject,
      quote: patch.value,
      chapterOrder: digest.chapterOrder,
      ...(sceneNumber !== undefined ? { sceneNumber } : {}),
      ...(contextTag ? { contextTag } : {})
    });
  }
  return quotes;
}

function attachVerbatimQuotesToResult(result: ChapterConsolidationResult): ChapterConsolidationResult {
  const quotes = extractVerbatimQuotesFromDigest(result.digest);
  if (quotes.length === 0) return result;
  return { ...result, verbatimQuotes: quotes };
}

function buildVerbatimQuotePatches(
  chapterOrder: number,
  content: string,
  wikiEntries: readonly TemporalWikiEntry[],
  priorLiveState: LiveNarrativeStateSnapshot | undefined,
  statePatches: readonly NarrativeStatePatch[]
): NarrativeStatePatch[] {
  if (!content.trim()) return [];
  const aliasResolver = createEntityAliasResolver(wikiEntries);
  const speakerCandidates = new Set<string>();
  for (const entry of wikiEntries) {
    if (entry.category === "CHARACTER") {
      if (entry.title.trim().length >= 2) speakerCandidates.add(entry.title.trim());
      for (const a of entry.aliases) {
        if (a.trim().length >= 2) speakerCandidates.add(a.trim());
      }
    }
  }
  for (const c of priorLiveState?.characterStates ?? []) {
    if (c.name.trim().length >= 2) speakerCandidates.add(c.name.trim());
  }
  for (const p of statePatches) {
    if (p.kind === "LOCATION" || p.kind === "LIFE_STATUS" || p.kind === "CHARACTER_ATTR") {
      if (p.subject.trim().length >= 2) speakerCandidates.add(p.subject.trim());
    }
  }
  if (speakerCandidates.size === 0) return [];

  const extracted = extractKeyVerbatimQuotes(chapterOrder, content, Array.from(speakerCandidates)).slice(0, 8);
  const seen = new Set<string>();
  const patches: NarrativeStatePatch[] = [];
  for (const q of extracted) {
    const canonicalSpeaker = aliasResolver.resolve(q.speaker).canonicalName || q.speaker;
    const key = `${canonicalSpeaker}::${q.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    patches.push({
      kind: "VERBATIM_QUOTE",
      subject: canonicalSpeaker,
      value: q.quote,
      ...(q.contextTag ? { attrKey: q.contextTag } : {}),
      meta: {
        chapterOrder,
        ...(q.sceneNumber !== undefined ? { sceneNumber: q.sceneNumber } : {}),
        ...(q.contextTag ? { contextTag: q.contextTag } : {})
      },
      source: "DETERMINISTIC"
    });
  }
  return patches;
}

function collectEntityEvidenceTerms(entry?: TemporalWikiEntry, fallbackTitle?: string): string[] {
  if (entry) {
    return Array.from(
      new Set(
        [
          entry.title,
          ...entry.aliases,
          ...extractDerivedTriggerTerms(entry.title, entry.aliases)
        ]
          .map((t) => t.trim())
          .filter((t) => t.length >= 2)
      )
    );
  }
  if (fallbackTitle) {
    return Array.from(
      new Set(
        [fallbackTitle, ...extractDerivedTriggerTerms(fallbackTitle)]
          .map((t) => t.trim())
          .filter((t) => t.length >= 2)
      )
    );
  }
  return [];
}

function findGroundedSentenceForTerms(normalizedBody: string, terms: readonly string[]): string | undefined {
  const sentences = extractSentences(normalizedBody);
  const hit = sentences.find((s) => terms.some((t) => s.includes(t)));
  if (!hit) return undefined;
  return hit.length <= 80 ? hit : hit.slice(0, 80).trim();
}

function inferChapterOrder(chapterId: string, catalogOrder?: number): number {
  if (catalogOrder !== undefined) return catalogOrder;
  const digits = chapterId.replace(/\D/g, "");
  return digits ? Number.parseInt(digits, 10) : 1;
}

function clipText(value: string, maxLen: number): string {
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 3)).trim()}...`;
}

function extractSentences(content: string): string[] {
  return content
    .split(/(?<=[。！？!?])\s*|\r?\n+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 6);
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

const GENERIC_AUTO_WIKI_NAMES = new Set([
  "队伍", "众人", "大家", "士兵", "村民", "路人", "尸体", "怪物", "敌人",
  "他们", "她们", "所有人", "小队", "全队", "伤员", "来客", "无旗连队", "随行队伍"
]);

const VALID_ENTITY_KINDS = new Set<WikiProposalEntityKind>(["PERSON", "LOCATION", "FACTION", "ITEM", "RULE"]);
const VALID_SIGNIFICANCES = new Set<WikiProposalSignificance>(["MAJOR", "MINOR", "ONE_OFF"]);

function mapEntityKindToCategory(kind: WikiProposalEntityKind, fallback?: WikiCategory): WikiCategory {
  switch (kind) {
    case "PERSON":
      return "CHARACTER";
    case "LOCATION":
    case "FACTION":
      return "LOCATION_FACTION";
    case "ITEM":
    case "RULE":
      return "WORLD_RULE";
    default:
      return fallback ?? "WORLD_RULE";
  }
}

type LlmWikiDeltaWithMeta = ExtractedWikiDelta & {
  readonly entityKind?: WikiProposalEntityKind | undefined;
  readonly significance?: WikiProposalSignificance | undefined;
};

function isAutoWikiCandidateName(name: string): boolean {
  const clean = name.trim();
  if (clean.length < 2 || clean.length > 14) return false;
  if (GENERIC_AUTO_WIKI_NAMES.has(clean)) return false;
  if (/[，。；：、（）()→/\\\d]/.test(clean)) return false;
  return true;
}

function diceBigramSimilarity(a: string, b: string): number {
  const s1 = a.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
  const s2 = b.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return s1 === s2 ? 1 : 0;
  const bigrams1 = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams1.set(bg, (bigrams1.get(bg) ?? 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams1.get(bg) ?? 0;
    if (count > 0) {
      hits++;
      bigrams1.set(bg, count - 1);
    }
  }
  return (2 * hits) / (s1.length - 1 + (s2.length - 1));
}

type OpenLoopIntent = "WHO" | "WHERE" | "WHY" | "HOW" | "WHAT_PURPOSE" | "WHETHER" | "GENERAL";

function classifyOpenLoopIntent(text: string): OpenLoopIntent {
  const clean = text.replace(/\s+/g, "");
  if (/(被谁|是谁|谁偷|谁杀|谁寄|何人|哪位|谁的)/.test(clean)) return "WHO";
  if (/(去哪|去了哪里|在哪|何处|藏在|去向|下落)/.test(clean)) return "WHERE";
  if (/(为何|为什么|缘由|原因|动机)/.test(clean)) return "WHY";
  if (/(打开哪|能开|作何|用途|作用|用来干|什么用|哪扇|开启)/.test(clean)) return "WHAT_PURPOSE";
  if (/(如何|怎么|怎样|办法)/.test(clean)) return "HOW";
  if (/(是否|是不是|能否|会不会|真假)/.test(clean)) return "WHETHER";
  return "GENERAL";
}

function stripSharedEntities(text: string, entityTerms: readonly string[]): string {
  let result = text.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
  for (const term of entityTerms) {
    if (term.length >= 2) {
      result = result.split(term).join("");
    }
  }
  return result;
}

function resolveChapterOpenLoopBatch(
  chapterOrder: number,
  items: readonly ChapterOpenLoopItem[],
  existingLoops: readonly ChapterOpenLoopItem[],
  entityTerms: readonly string[] = []
): ChapterOpenLoopItem[] {
  const scoredPairs: Array<{ itemIdx: number; existingIdx: number; score: number }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const norm = item.text.replace(/\s+/g, " ").trim();
    const itemIntent = classifyOpenLoopIntent(norm);
    const itemPred = stripSharedEntities(norm, entityTerms);

    for (let j = 0; j < existingLoops.length; j++) {
      const old = existingLoops[j]!;
      const oldNorm = old.text.replace(/\s+/g, " ").trim();
      if (oldNorm === norm) {
        scoredPairs.push({ itemIdx: i, existingIdx: j, score: 1.5 });
        continue;
      }
      const oldIntent = classifyOpenLoopIntent(oldNorm);
      if (itemIntent !== "GENERAL" && oldIntent !== "GENERAL" && itemIntent !== oldIntent) {
        continue;
      }
      const fullSim = diceBigramSimilarity(norm, oldNorm);
      const oldPred = stripSharedEntities(oldNorm, entityTerms);
      const predSim = itemPred && oldPred ? diceBigramSimilarity(itemPred, oldPred) : 0;
      const explicitBonus = item.id && item.id === old.id ? 0.15 : 0;
      const sameSpecificIntent = itemIntent !== "GENERAL" && itemIntent === oldIntent;
      const cleanNorm = norm.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
      const cleanOld = oldNorm.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
      const sharedTerm = entityTerms.some((t) => t.length >= 2 && cleanNorm.includes(t) && cleanOld.includes(t));
      let sharedPrefixOrStem = sharedTerm;
      if (!sharedPrefixOrStem && cleanNorm.length >= 3 && cleanOld.length >= 3) {
        for (let k = 0; k <= cleanNorm.length - 3; k++) {
          if (cleanOld.includes(cleanNorm.slice(k, k + 3))) {
            sharedPrefixOrStem = true;
            break;
          }
        }
      }

      const matched =
        fullSim >= 0.68 ||
        (sameSpecificIntent && (predSim >= 0.45 || sharedPrefixOrStem)) ||
        (explicitBonus > 0 && predSim >= 0.4);
      if (matched) {
        const baseSim = sameSpecificIntent && sharedPrefixOrStem ? Math.max(fullSim, predSim, 0.55) : Math.max(fullSim, predSim);
        scoredPairs.push({
          itemIdx: i,
          existingIdx: j,
          score: baseSim + (sameSpecificIntent ? 0.15 : 0) + explicitBonus
        });
      }
    }
  }

  scoredPairs.sort((a, b) => b.score - a.score);
  const assignedItemToId = new Map<number, string>();
  const usedExistingIdx = new Set<number>();

  for (const pair of scoredPairs) {
    if (assignedItemToId.has(pair.itemIdx) || usedExistingIdx.has(pair.existingIdx)) continue;
    const runnerUp = scoredPairs.find(
      (other) =>
        other.itemIdx === pair.itemIdx &&
        other.existingIdx !== pair.existingIdx &&
        !usedExistingIdx.has(other.existingIdx)
    );
    if (runnerUp && pair.score < 1.4 && pair.score - runnerUp.score < 0.12) {
      continue;
    }
    assignedItemToId.set(pair.itemIdx, existingLoops[pair.existingIdx]!.id);
    usedExistingIdx.add(pair.existingIdx);
  }

  const usedIds = new Set<string>(assignedItemToId.values());
  return items.map((item, idx) => {
    const matchedId = assignedItemToId.get(idx);
    if (matchedId) {
      return { ...item, id: matchedId };
    }
    const norm = item.text.replace(/\s+/g, " ").trim();
    let candidateId = `L${String(chapterOrder).padStart(3, "0")}-${computeWorkingTextHash(norm).slice(0, 6)}`;
    let suffix = 2;
    while (usedIds.has(candidateId)) {
      candidateId = `L${String(chapterOrder).padStart(3, "0")}-${computeWorkingTextHash(`${norm}#${suffix++}`).slice(0, 6)}`;
    }
    usedIds.add(candidateId);
    return { ...item, id: candidateId };
  });
}

function resolveStableLoopId(
  chapterOrder: number,
  text: string,
  explicitExistingId: string | undefined,
  existingLoops: readonly ChapterOpenLoopItem[],
  alreadyAssignedIds: Set<string>
): string {
  const [resolved] = resolveChapterOpenLoopBatch(
    chapterOrder,
    [{ id: explicitExistingId ?? "", text, openedChapterOrder: chapterOrder }],
    existingLoops.filter((e) => !alreadyAssignedIds.has(e.id))
  );
  alreadyAssignedIds.add(resolved!.id);
  return resolved!.id;
}

export class ChapterConsolidationService {
  readonly #kernel: NarrativeKernel;
  readonly #providerFactory: ModelProviderFactory;

  constructor(kernel: NarrativeKernel, providerFactory: ModelProviderFactory) {
    this.#kernel = kernel;
    this.#providerFactory = providerFactory;
  }

  async #getRoleProvider(role: "EXTRACTOR" | "CRITIC", modelProfileId?: string) {
    if (typeof this.#providerFactory.getProviderForRole === "function") {
      return this.#providerFactory.getProviderForRole(role, modelProfileId);
    }
    return this.#providerFactory.getProvider(modelProfileId);
  }

  async consolidateDraft(
    scope: ProjectBranch,
    chapterId: string,
    modelProfileId?: string,
    authorityTier: WikiAuthorityTier = "DRAFT",
    operationId?: string,
    options?: {
      readonly expectedDraftVersion?: number | undefined;
      readonly expectedContentHash?: string | undefined;
    }
  ): Promise<ChapterConsolidationResult> {
    const workingDraft = this.#kernel.getWorkingDraft({ ...scope, chapterId });
    const acceptedSource = this.#kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId });
    const catalog = this.#kernel.listChapterCatalog(scope);
    const catalogEntry = catalog.find((item) => item.chapterId === chapterId);
    const chapterOrder = inferChapterOrder(chapterId, catalogEntry?.narrativeOrder);
    const chapterTitle =
      workingDraft?.title?.trim() ||
      catalogEntry?.title?.trim() ||
      `第${chapterOrder}章`;

    const expectedDraftVersion = workingDraft?.draftVersion ?? 0;
    const expectedAcceptedRevisionId = !workingDraft ? acceptedSource?.id : undefined;
    const content = workingDraft?.content ?? acceptedSource?.content ?? "";
    const contentHash = computeWorkingTextHash(content);
    if (
      options?.expectedDraftVersion !== undefined &&
      expectedDraftVersion !== options.expectedDraftVersion
    ) {
      throw new NarrativeAuthorityError(
        "STALE_CONSOLIDATION",
        `[STALE_CONSOLIDATION] Chapter '${chapterId}' draft version changed (expected v${options.expectedDraftVersion}, actual v${expectedDraftVersion}).`
      );
    }
    if (
      options?.expectedContentHash !== undefined &&
      contentHash !== options.expectedContentHash
    ) {
      throw new NarrativeAuthorityError(
        "STALE_CONSOLIDATION",
        `[STALE_CONSOLIDATION] Chapter '${chapterId}' content hash changed before consolidation started.`
      );
    }
    const sourceKey = workingDraft
      ? `draft:${scope.projectId}:${scope.branchId}:${chapterId}:v${expectedDraftVersion}:${contentHash}`
      : `draft-fallback:${scope.projectId}:${scope.branchId}:${chapterId}:${expectedAcceptedRevisionId ?? "empty"}:${contentHash}`;
    const attempt = this.#kernel.beginConsolidationAttempt({
      scope,
      chapterId,
      authorityTier,
      sourceKey,
      operationId
    });
    if (attempt.alreadyCompleted && attempt.cachedResult) {
      return attachVerbatimQuotesToResult(attempt.cachedResult);
    }
    try {
    const existingDigest = this.#kernel.getChapterDigest(scope, chapterId, authorityTier);
    const wikiEntries = this.#kernel.temporalWiki.listEntries({
      ...scope,
      includeDraftOverlay: true
    });

    const scanResult = scanWikiTriggers(wikiEntries, {
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterOrder: chapterOrder,
      scanText: content,
      includeDraftOverlay: true,
      tokenBudget: 3000,
      revealSpoilers: true
    });
    const mentionedWikiIds = scanResult.triggered.map((item) => item.entry.id);

    let summaryL0 = "";
    let digestL1 = "";
    let cliffhanger: string | undefined;
    let openLoops: string[] = [];
    let openLoopItems: ChapterOpenLoopItem[] = [];
    let resolvedLoops: string[] = [];
    let resolvedLoopIds: string[] = [];
    let statePatches: NarrativeStatePatch[] = [];
    let llmDeltas: LlmWikiDeltaWithMeta[] = [];
    let usedLlm = false;

    const priorLedger = this.#kernel.storyLedger.buildLedger(scope, {
      boundaryChapterOrder: chapterOrder,
      includeDraftOverlay: authorityTier === "DRAFT",
      includeBoundaryState: false
    });

    if (content.trim().length > 0) {
      const llmAttempt = await this.#tryLlmConsolidation(
        chapterOrder,
        chapterTitle,
        content,
        wikiEntries,
        priorLedger.activeOpenLoopItems ?? [],
        priorLedger.liveState,
        modelProfileId
      );
      if (llmAttempt) {
        usedLlm = true;
        summaryL0 = llmAttempt.summaryL0;
        digestL1 = llmAttempt.digestL1;
        cliffhanger = llmAttempt.cliffhanger;
        openLoops = llmAttempt.openLoops;
        openLoopItems = llmAttempt.openLoopItems;
        resolvedLoops = llmAttempt.resolvedLoops;
        resolvedLoopIds = llmAttempt.resolvedLoopIds;
        statePatches = llmAttempt.statePatches;
        llmDeltas = llmAttempt.wikiDeltas;
      }
    }

    if (!usedLlm) {
      const fallback = this.#buildDeterministicConsolidation(
        chapterOrder,
        chapterTitle,
        content,
        scanResult.triggered.map((item) => item.entry)
      );
      summaryL0 = fallback.summaryL0;
      digestL1 = fallback.digestL1;
      cliffhanger = fallback.cliffhanger;
      openLoops = fallback.openLoops;
      openLoopItems = fallback.openLoopItems;
      resolvedLoops = fallback.resolvedLoops;
      llmDeltas = fallback.wikiDeltas;
    }

    // Stabilize openLoopItems IDs: reuse existing ID for same/paraphrased text or derive from content hash
    const existingLoops = existingDigest?.openLoopItems ?? [];
    const assignedLoopIds = new Set<string>();
    const stableOpenLoopItems: ChapterOpenLoopItem[] = openLoopItems.map((item) => ({
      ...item,
      id: resolveStableLoopId(chapterOrder, item.text, item.id.startsWith("L") && existingLoops.some((e) => e.id === item.id) ? item.id : undefined, existingLoops, assignedLoopIds)
    }));

    const knownNameToId = new Map<string, string>();
    const entryById = new Map<string, TemporalWikiEntry>();
    for (const entry of wikiEntries) {
      entryById.set(entry.id, entry);
      if (entry.title.trim()) knownNameToId.set(entry.title.trim().toLowerCase(), entry.id);
      for (const alias of [...entry.aliases, ...extractDerivedTriggerTerms(entry.title, entry.aliases)]) {
        if (alias.trim().length >= 2 && !knownNameToId.has(alias.trim().toLowerCase())) {
          knownNameToId.set(alias.trim().toLowerCase(), entry.id);
        }
      }
    }

    const mentionedSet = new Set(mentionedWikiIds);
    const normalizedDraftBody = content.replace(/\r\n/g, "\n");
    const progressionsToWrite: Array<{
      entryId: string;
      summary: string;
      evidenceQuote?: string | undefined;
      sourceHash: string;
    }> = [];
    const skippedProgressions: SkippedWikiProgression[] = [];
    const detectedConflicts: WikiProgressionConflict[] = [];
    const proposalsToUpsert: import("@narrative-os/contracts").UpsertWikiProposalInput[] = [];
    const suggestedNewEntries: ExtractedWikiDelta[] = [];

    const checkAndQueueProgression = (
      targetEntryId: string,
      delta: ExtractedWikiDelta
    ): void => {
      const existingEntry = entryById.get(targetEntryId);
      const rawQuote = delta.evidenceQuote?.replace(/\r\n/g, "\n").trim();
      const entityTerms = collectEntityEvidenceTerms(existingEntry, delta.title);

      // Symmetric DRAFT evidence-quote & verbatim-body grounding check (eliminates hallucinated progressions)
      if (!rawQuote) {
        skippedProgressions.push({
          entryId: targetEntryId,
          title: existingEntry?.title ?? delta.title,
          summary: delta.progressionSummary,
          reason: "MISSING_EVIDENCE_QUOTE"
        });
        return;
      }
      if (!normalizedDraftBody.includes(rawQuote)) {
        skippedProgressions.push({
          entryId: targetEntryId,
          title: existingEntry?.title ?? delta.title,
          summary: delta.progressionSummary,
          reason: "EVIDENCE_QUOTE_NOT_IN_DRAFT_TEXT"
        });
        return;
      }
      if (entityTerms.length > 0 && !entityTerms.some((term) => rawQuote.includes(term))) {
        skippedProgressions.push({
          entryId: targetEntryId,
          title: existingEntry?.title ?? delta.title,
          summary: delta.progressionSummary,
          reason: "EVIDENCE_QUOTE_ENTITY_MISMATCH"
        });
        return;
      }

      const detConflict = existingEntry
        ? detectWikiProgressionConflict(existingEntry, delta.progressionSummary)
        : null;
      const conflictReason = delta.conflictsWithExisting
        ? delta.conflictReason?.trim() || detConflict || "正文描写与既有 Wiki 核心设定存在冲突"
        : detConflict;
      if (conflictReason && existingEntry) {
        // Strict conflict blocking: NEVER overwrite/append conflicting facts into Wiki progression timeline.
        detectedConflicts.push({
          entryId: targetEntryId,
          title: existingEntry.title,
          existingSummary: existingEntry.summaryL0 || existingEntry.contentMarkdown.slice(0, 120),
          proposedSummary: delta.progressionSummary,
          conflictReason,
          ...(rawQuote ? { evidenceQuote: rawQuote } : {})
        });
        skippedProgressions.push({
          entryId: targetEntryId,
          title: existingEntry.title,
          summary: delta.progressionSummary,
          reason: `WIKI_CONFLICT_BLOCKED: ${conflictReason}`
        });
        return;
      }
      mentionedSet.add(targetEntryId);
      progressionsToWrite.push({
        entryId: targetEntryId,
        summary: delta.progressionSummary,
        evidenceQuote: rawQuote,
        sourceHash: contentHash
      });
    };

    for (const delta of llmDeltas) {
      if (delta.matchedExisting && delta.entryId) {
        checkAndQueueProgression(delta.entryId, delta);
      } else if (isAutoWikiCandidateName(delta.title)) {
        const significance = delta.significance ?? "MINOR";
        if (significance === "ONE_OFF") {
          suggestedNewEntries.push(delta);
          continue;
        }
        const key = delta.title.trim().toLowerCase();
        const existingId = knownNameToId.get(key);
        if (existingId) {
          checkAndQueueProgression(existingId, delta);
          continue;
        }

        // Verify new entity actually appears in chapter prose, and any provided evidenceQuote is verbatim
        const newEntityTerms = collectEntityEvidenceTerms(undefined, delta.title);
        if (newEntityTerms.length > 0 && !newEntityTerms.some((term) => normalizedDraftBody.includes(term))) {
          skippedProgressions.push({
            title: delta.title,
            summary: delta.progressionSummary,
            reason: "NEW_ENTITY_NOT_IN_DRAFT_TEXT"
          });
          continue;
        }
        let groundedQuote = delta.evidenceQuote?.replace(/\r\n/g, "\n").trim();
        if (groundedQuote && !normalizedDraftBody.includes(groundedQuote)) {
          skippedProgressions.push({
            title: delta.title,
            summary: delta.progressionSummary,
            reason: "EVIDENCE_QUOTE_NOT_IN_DRAFT_TEXT"
          });
          continue;
        }
        if (!groundedQuote) {
          groundedQuote = findGroundedSentenceForTerms(normalizedDraftBody, newEntityTerms);
        }

        const entityKind: WikiProposalEntityKind =
          delta.entityKind ??
          (delta.category === "CHARACTER"
            ? "PERSON"
            : delta.category === "LOCATION_FACTION"
              ? "LOCATION"
              : "RULE");
        const suggestedCategory = mapEntityKindToCategory(entityKind, delta.category);
        proposalsToUpsert.push({
          ...scope,
          title: delta.title.trim(),
          entityKind,
          significance,
          suggestedCategory,
          summary: delta.progressionSummary,
          ...(groundedQuote ? { evidenceQuote: groundedQuote } : {}),
          sourceChapterId: chapterId,
          sourceChapterOrder: chapterOrder,
          sourceDraftVersion: expectedDraftVersion,
          sourceContentHash: contentHash
        });
        suggestedNewEntries.push({
          title: delta.title,
          category: suggestedCategory,
          progressionSummary: delta.progressionSummary,
          ...(groundedQuote ? { evidenceQuote: groundedQuote } : {}),
          matchedExisting: false
        });
      } else {
        suggestedNewEntries.push(delta);
      }
    }

    // Link known wiki entries from statePatches without auto-creating noisy CHARACTER entries
    for (const patch of statePatches) {
      const cleanName = patch.subject.trim();
      const matchedId = knownNameToId.get(cleanName.toLowerCase());
      if (matchedId) {
        mentionedSet.add(matchedId);
      }
    }

    // Deterministically extract & persist key verbatim dialogue quotes in statePatches (zero DB migration)
    const verbatimPatches = buildVerbatimQuotePatches(
      chapterOrder,
      content,
      wikiEntries,
      priorLedger.liveState,
      statePatches
    );
    const mergedStatePatches: NarrativeStatePatch[] = [
      ...statePatches.filter((p) => p.kind !== "VERBATIM_QUOTE"),
      ...verbatimPatches
    ];

    const digestInput: SaveChapterDigestInput = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId,
      chapterOrder,
      chapterTitle,
      authorityTier,
      lifecycleState: authorityTier === "CANON" ? "CANON_LOCKED" : "WORKING_COMPLETE",
      summaryL0,
      digestL1,
      ...(cliffhanger ? { cliffhanger } : {}),
      openLoops,
      ...(stableOpenLoopItems.length > 0 ? { openLoopItems: stableOpenLoopItems } : {}),
      resolvedLoops,
      ...(resolvedLoopIds.length > 0 ? { resolvedLoopIds } : {}),
      ...(mergedStatePatches.length > 0 ? { statePatches: mergedStatePatches } : {}),
      mentionedWikiIds: Array.from(mentionedSet),
      contentHash
    };

    const entryMatchers = wikiEntries.map((entry) => ({
      id: entry.id,
      terms: Array.from(
        new Set([entry.title, ...entry.aliases, ...extractDerivedTriggerTerms(entry.title, entry.aliases)].filter((t) => t && t.length >= 2))
      )
    }));
    const chunks = splitChapterParagraphs(content).map((text, idx) => ({
      paragraphIndex: idx + 1,
      text,
      entityIds: entryMatchers.filter((m) => m.terms.some((term) => text.includes(term))).map((m) => m.id)
    }));

    const committed = this.#kernel.commitChapterConsolidation({
      scope,
      chapterId,
      chapterOrder,
      chapterTitle,
      expectedDraftVersion,
      expectedContentHash: contentHash,
      ...(expectedAcceptedRevisionId ? { expectedAcceptedRevisionId } : {}),
      requestSeq: attempt.requestSeq,
      ...(operationId ? { operationId, sourceKey } : {}),
      suggestedNewEntries,
      ...(skippedProgressions.length > 0 ? { skippedProgressions } : {}),
      usedLlm,
      promotedToCanon: authorityTier === "CANON",
      progressions: progressionsToWrite.map((p) => ({ ...p, origin: "CONSOLIDATION" as const })),
      proposals: proposalsToUpsert,
      digest: digestInput,
      chunks
    });

    const draftResult: ChapterConsolidationResult = {
      ...committed,
      ...(skippedProgressions.length > 0 ? { skippedProgressions } : {}),
      ...(detectedConflicts.length > 0 ? { detectedConflicts } : {})
    };
    return attachVerbatimQuotesToResult(draftResult);
    } catch (err) {
      this.#kernel.abortConsolidationAttempt({
        scope,
        chapterId,
        authorityTier,
        operationId,
        requestSeq: attempt.requestSeq
      });
      throw err;
    }
  }

  async lockCanonDigest(
    scope: ProjectBranch,
    chapterId: string,
    modelProfileId?: string,
    operationId?: string
  ): Promise<ChapterConsolidationResult> {
    const acceptedSource = this.#kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId });
    if (!acceptedSource) {
      throw new NarrativeAuthorityError(
        "CANON_SOURCE_REQUIRED",
        "[CANON_SOURCE_REQUIRED] 当前章节尚无已审核通过（ACCEPTED）的正文修订，不能直接锁定为 CANON 摘要。请先提交并审核通过本章。"
      );
    }

    const catalog = this.#kernel.listChapterCatalog(scope);
    const catalogEntry = catalog.find((item) => item.chapterId === chapterId);
    const chapterOrder = inferChapterOrder(chapterId, catalogEntry?.narrativeOrder);
    const chapterTitle = acceptedSource.title?.trim() || catalogEntry?.title?.trim() || `第${chapterOrder}章`;
    const acceptedContent = acceptedSource.content ?? "";
    const acceptedHash = computeWorkingTextHash(acceptedContent);
    const canonSourceKey = `canon:${scope.projectId}:${scope.branchId}:${chapterId}:${acceptedSource.id}:${acceptedHash}`;
    const attempt = this.#kernel.beginConsolidationAttempt({
      scope,
      chapterId,
      authorityTier: "CANON",
      sourceKey: canonSourceKey,
      operationId
    });
    if (attempt.alreadyCompleted && attempt.cachedResult) {
      return attachVerbatimQuotesToResult(attempt.cachedResult);
    }
    try {

    const wikiEntries = this.#kernel.temporalWiki.listEntries({
      ...scope,
      includeDraftOverlay: false
    });
    const scanResult = scanWikiTriggers(wikiEntries, {
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterOrder: chapterOrder,
      scanText: acceptedContent,
      includeDraftOverlay: false,
      tokenBudget: 3000,
      revealSpoilers: true
    });
    const mentionedSet = new Set(scanResult.triggered.map((item) => item.entry.id));

    const existingCanonRaw = this.#kernel.getChapterDigest(scope, chapterId, "CANON");
    const existingCanon =
      existingCanonRaw && existingCanonRaw.provenanceStatus !== "UNVERIFIED_LEGACY"
        ? existingCanonRaw
        : undefined;
    const priorLedger = this.#kernel.storyLedger.buildLedger(scope, {
      boundaryChapterOrder: chapterOrder,
      includeDraftOverlay: false,
      includeBoundaryState: false,
      revealSpoilers: false
    });

    // B1 Path 1: CANON prompt input uses ONLY verified CANON loop anchors (never DRAFT text/secrets)
    const canonLoopMap = new Map<string, ChapterOpenLoopItem>();
    for (const item of existingCanon?.openLoopItems ?? []) {
      canonLoopMap.set(item.id, item);
    }
    const existingChapterLoops = Array.from(canonLoopMap.values());
    const assignedCanonLoopIds = new Set<string>();
    const canonPromptLoops = [
      ...(priorLedger.activeOpenLoopItems ?? []),
      ...existingChapterLoops.filter(
        (l) => !(priorLedger.activeOpenLoopItems ?? []).some((p) => p.id === l.id)
      )
    ];

    const priorCanonFingerprint = computeWorkingTextHash(
      JSON.stringify({
        canonChapters: priorLedger.canonChapters.map((c) => ({
          id: c.chapterId,
          hash: c.contentHash ?? ""
        })),
        canonWikiIds: wikiEntries.map((w) => `${w.id}:${w.updatedAt}`).sort()
      })
    );

    let summaryL0 = "";
    let digestL1 = "";
    let cliffhanger: string | undefined;
    let openLoops: string[] = [];
    let openLoopItems: ChapterOpenLoopItem[] = [];
    let resolvedLoops: string[] = [];
    let resolvedLoopIds: string[] = [];
    let statePatches: NarrativeStatePatch[] = [];
    let llmDeltas: LlmWikiDeltaWithMeta[] = [];
    let usedLlm = false;

    const existingDraftRaw = this.#kernel.getChapterDigest(scope, chapterId, "DRAFT");
    const existingDraft =
      existingDraftRaw && existingDraftRaw.provenanceStatus !== "UNVERIFIED_LEGACY"
        ? existingDraftRaw
        : undefined;

    let canReuseVerifiedDraft = false;
    if (
      !existingCanon &&
      existingDraft &&
      existingDraft.contentHash === acceptedHash &&
      existingDraft.digestL1.trim().length > 0 &&
      acceptedContent.trim().length > 0 &&
      priorCanonFingerprint.length > 0
    ) {
      const priorDraftLedger = this.#kernel.storyLedger.buildLedger(scope, {
        boundaryChapterOrder: chapterOrder,
        includeDraftOverlay: true,
        includeBoundaryState: false,
        revealSpoilers: false
      });
      const canonPriorLoopIds = new Set(canonPromptLoops.map((l) => l.id));
      const noPriorDraftOverlay =
        priorDraftLedger.draftOverlayChapters.length === 0 &&
        priorDraftLedger.canonChapters.length === priorLedger.canonChapters.length &&
        (priorDraftLedger.activeOpenLoopItems ?? []).every((l) => canonPriorLoopIds.has(l.id));
      const allResolvedIdsValidInCanon = (existingDraft.resolvedLoopIds ?? []).every((id) =>
        canonPriorLoopIds.has(id)
      );

      // Ensure no unrevealed SPOILER_HIDDEN terms or DRAFT-only wiki entries contaminated the DRAFT digest
      const allWikiEntries = this.#kernel.temporalWiki.listEntries({ ...scope, includeDraftOverlay: true });
      const draftOnlyWikiIds = new Set(
        allWikiEntries.filter((e) => e.authorityTier !== "CANON").map((e) => e.id)
      );
      const unrevealedSpoilerTerms = allWikiEntries
        .filter(
          (e) =>
            e.visibility === "SPOILER_HIDDEN" &&
            (e.revealChapterOrder === undefined || e.revealChapterOrder > chapterOrder)
        )
        .flatMap((e) => [e.title, ...e.aliases].map((t) => t.trim()).filter((t) => t.length >= 3));
      const draftBlob = [
        existingDraft.summaryL0,
        existingDraft.digestL1,
        existingDraft.cliffhanger ?? "",
        ...existingDraft.openLoops,
        ...existingDraft.resolvedLoops
      ].join("\n");
      const hasSpoilerLeakInDraftDigest = unrevealedSpoilerTerms.some(
        (term) => draftBlob.includes(term) && !acceptedContent.includes(term)
      );
      const mentionsDraftOnlyWiki = existingDraft.mentionedWikiIds.some((id) => draftOnlyWikiIds.has(id));

      canReuseVerifiedDraft =
        noPriorDraftOverlay &&
        allResolvedIdsValidInCanon &&
        !hasSpoilerLeakInDraftDigest &&
        !mentionsDraftOnlyWiki;
    }

    if (canReuseVerifiedDraft && existingDraft) {
      usedLlm = true;
      summaryL0 = existingDraft.summaryL0;
      digestL1 = existingDraft.digestL1;
      cliffhanger = existingDraft.cliffhanger;
      openLoops = [...existingDraft.openLoops];
      openLoopItems = resolveChapterOpenLoopBatch(
        chapterOrder,
        existingDraft.openLoopItems && existingDraft.openLoopItems.length > 0
          ? existingDraft.openLoopItems
          : existingDraft.openLoops.map((text, idx) => ({
              id: `L${String(chapterOrder).padStart(3, "0")}-${idx + 1}`,
              text,
              openedChapterOrder: chapterOrder,
              priority: idx === 0 ? ("HIGH" as const) : ("NORMAL" as const)
            })),
        existingChapterLoops,
        wikiEntries.flatMap((w) => [w.title, ...w.aliases])
      );
      resolvedLoops = [...existingDraft.resolvedLoops];
      resolvedLoopIds = [...(existingDraft.resolvedLoopIds ?? [])];
      statePatches = [...(existingDraft.statePatches ?? []).filter((p) => p.kind !== "VERBATIM_QUOTE")];
      // Collect any matching DRAFT progressions on CANON wiki entries so they pass strict CANON evidence+conflict verification
      llmDeltas = [];
      for (const entry of wikiEntries) {
        const matchingProg = entry.progressions.find(
          (p) =>
            p.chapterId === chapterId &&
            p.authorityTier === "DRAFT" &&
            p.sourceHash === acceptedHash &&
            p.provenanceStatus !== "UNVERIFIED_LEGACY"
        );
        if (matchingProg) {
          llmDeltas.push({
            entryId: entry.id,
            title: entry.title,
            category: entry.category,
            progressionSummary: matchingProg.summary,
            ...(matchingProg.evidenceQuote ? { evidenceQuote: matchingProg.evidenceQuote } : {}),
            matchedExisting: true
          });
        }
      }
    } else {
      if (acceptedContent.trim().length > 0) {
        const llmAttempt = await this.#tryLlmConsolidation(
          chapterOrder,
          chapterTitle,
          acceptedContent,
          wikiEntries,
          canonPromptLoops,
          priorLedger.liveState,
          modelProfileId
        );
        if (llmAttempt) {
          usedLlm = true;
          summaryL0 = llmAttempt.summaryL0;
          digestL1 = llmAttempt.digestL1;
          cliffhanger = llmAttempt.cliffhanger;
          openLoops = llmAttempt.openLoops;
          openLoopItems = resolveChapterOpenLoopBatch(
            chapterOrder,
            llmAttempt.openLoopItems,
            existingChapterLoops,
            wikiEntries.flatMap((w) => [w.title, ...w.aliases])
          );
          resolvedLoops = llmAttempt.resolvedLoops;
          resolvedLoopIds = llmAttempt.resolvedLoopIds;
          statePatches = llmAttempt.statePatches;
          llmDeltas = llmAttempt.wikiDeltas;
        }
      }
      if (!usedLlm) {
        const fallback = this.#buildDeterministicConsolidation(
          chapterOrder,
          chapterTitle,
          acceptedContent,
          scanResult.triggered.map((item) => item.entry)
        );
        summaryL0 = fallback.summaryL0;
        digestL1 = fallback.digestL1;
        cliffhanger = fallback.cliffhanger;
        openLoops = fallback.openLoops;
        openLoopItems = resolveChapterOpenLoopBatch(
          chapterOrder,
          fallback.openLoopItems,
          existingChapterLoops,
          wikiEntries.flatMap((w) => [w.title, ...w.aliases])
        );
        resolvedLoops = fallback.resolvedLoops;
        llmDeltas = fallback.wikiDeltas;
      }
    }

    const progressionsToWrite: Array<{
      entryId: string;
      summary: string;
      evidenceQuote?: string | undefined;
      sourceHash: string;
    }> = [];
    const skippedProgressions: Array<{
      entryId?: string | undefined;
      title: string;
      summary: string;
      reason: string;
    }> = [];
    const detectedConflicts: WikiProgressionConflict[] = [];

    const normalizedAcceptedBody = acceptedContent.replace(/\r\n/g, "\n");
    const entryById = new Map(wikiEntries.map((entry) => [entry.id, entry]));

    for (const delta of llmDeltas) {
      if (delta.matchedExisting && delta.entryId) {
        const entry = entryById.get(delta.entryId);
        const rawQuote = delta.evidenceQuote?.replace(/\r\n/g, "\n").trim();
        if (!rawQuote) {
          skippedProgressions.push({
            entryId: delta.entryId,
            title: delta.title,
            summary: delta.progressionSummary,
            reason: "MISSING_EVIDENCE_QUOTE"
          });
          continue;
        }
        if (!normalizedAcceptedBody.includes(rawQuote)) {
          skippedProgressions.push({
            entryId: delta.entryId,
            title: delta.title,
            summary: delta.progressionSummary,
            reason: "EVIDENCE_QUOTE_NOT_IN_ACCEPTED_TEXT"
          });
          continue;
        }
        const terms = collectEntityEvidenceTerms(entry, delta.title);
        if (terms.length > 0 && !terms.some((term) => rawQuote.includes(term))) {
          skippedProgressions.push({
            entryId: delta.entryId,
            title: delta.title,
            summary: delta.progressionSummary,
            reason: "EVIDENCE_QUOTE_ENTITY_MISMATCH"
          });
          continue;
        }
        // Symmetric conflict detection on CANON lock
        const detConflict = entry ? detectWikiProgressionConflict(entry, delta.progressionSummary) : null;
        const conflictReason = delta.conflictsWithExisting
          ? delta.conflictReason?.trim() || detConflict || "正文描写与既有 Wiki 核心设定存在冲突"
          : detConflict;
        if (conflictReason && entry) {
          detectedConflicts.push({
            entryId: delta.entryId,
            title: entry.title,
            existingSummary: entry.summaryL0 || entry.contentMarkdown.slice(0, 120),
            proposedSummary: delta.progressionSummary,
            conflictReason,
            evidenceQuote: rawQuote
          });
          skippedProgressions.push({
            entryId: delta.entryId,
            title: entry.title,
            summary: delta.progressionSummary,
            reason: `WIKI_CONFLICT_BLOCKED: ${conflictReason}`
          });
          continue;
        }
        mentionedSet.add(delta.entryId);
        progressionsToWrite.push({
          entryId: delta.entryId,
          summary: delta.progressionSummary,
          evidenceQuote: rawQuote,
          sourceHash: acceptedHash
        });
      }
    }

    const canonVerbatimPatches = buildVerbatimQuotePatches(
      chapterOrder,
      acceptedContent,
      wikiEntries,
      priorLedger.liveState,
      statePatches
    );
    const mergedCanonStatePatches: NarrativeStatePatch[] = [
      ...statePatches.filter((p) => p.kind !== "VERBATIM_QUOTE"),
      ...canonVerbatimPatches
    ];

    const entryMatchers = wikiEntries.map((entry) => ({
      id: entry.id,
      terms: Array.from(
        new Set([entry.title, ...entry.aliases, ...extractDerivedTriggerTerms(entry.title, entry.aliases)].filter((t) => t && t.length >= 2))
      )
    }));
    const chunks = splitChapterParagraphs(acceptedContent).map((text, idx) => ({
      paragraphIndex: idx + 1,
      text,
      entityIds: entryMatchers.filter((m) => m.terms.some((term) => text.includes(term))).map((m) => m.id)
    }));

    const canonDigestInput: SaveChapterDigestInput = {
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId,
      chapterOrder,
      chapterTitle,
      authorityTier: "CANON",
      lifecycleState: "CANON_LOCKED",
      summaryL0,
      digestL1,
      ...(cliffhanger ? { cliffhanger } : {}),
      openLoops,
      ...(openLoopItems.length > 0 ? { openLoopItems } : {}),
      resolvedLoops,
      ...(resolvedLoopIds.length > 0 ? { resolvedLoopIds } : {}),
      ...(mergedCanonStatePatches.length > 0 ? { statePatches: mergedCanonStatePatches } : {}),
      ...(existingCanon?.manualStateOverrides
        ? { manualStateOverrides: existingCanon.manualStateOverrides }
        : {}),
      mentionedWikiIds: Array.from(mentionedSet),
      contentHash: acceptedHash,
      revisionId: acceptedSource.id
    };

    const committed = this.#kernel.commitCanonChapterConsolidation({
      scope,
      chapterId,
      chapterOrder,
      chapterTitle,
      expectedAcceptedRevisionId: acceptedSource.id,
      expectedContentHash: acceptedHash,
      requestSeq: attempt.requestSeq,
      ...(operationId ? { operationId, sourceKey: canonSourceKey } : {}),
      suggestedNewEntries: [],
      ...(skippedProgressions.length > 0 ? { skippedProgressions } : {}),
      usedLlm,
      promotedToCanon: true,
      progressions: progressionsToWrite,
      digest: canonDigestInput,
      chunks
    });

    const canonResult: ChapterConsolidationResult = {
      ...committed,
      ...(detectedConflicts.length > 0 ? { detectedConflicts } : {})
    };
    return attachVerbatimQuotesToResult(canonResult);
    } catch (err) {
      this.#kernel.abortConsolidationAttempt({
        scope,
        chapterId,
        authorityTier: "CANON",
        operationId,
        requestSeq: attempt.requestSeq
      });
      throw err;
    }
  }

  #buildDeterministicConsolidation(
    chapterOrder: number,
    chapterTitle: string,
    content: string,
    triggeredEntries: readonly TemporalWikiEntry[]
  ): {
    summaryL0: string;
    digestL1: string;
    cliffhanger?: string | undefined;
    openLoops: string[];
    openLoopItems: ChapterOpenLoopItem[];
    resolvedLoops: string[];
    wikiDeltas: ExtractedWikiDelta[];
  } {
    const sentences = extractSentences(content);
    if (sentences.length === 0) {
      return {
        summaryL0: `${chapterTitle}：暂无正文内容`,
        digestL1: `${chapterTitle} 尚无实质正文，待起草或补充。`,
        openLoops: [],
        openLoopItems: [],
        resolvedLoops: [],
        wikiDeltas: []
      };
    }

    const first = sentences[0]!;
    const last = sentences[sentences.length - 1]!;
    const summaryL0 = clipText(`${chapterTitle}：${first}`, 90);

    const mid = sentences.length >= 3 ? sentences[Math.floor(sentences.length / 2)]! : "";
    const digestParts = [first, mid, last !== first ? last : ""].filter(Boolean);
    const digestL1 = clipText(digestParts.join(" "), 240);
    const cliffhanger =
      /[？?!！…]/.test(last) || sentences.length >= 2 ? clipText(last, 90) : undefined;

    const openLoops: string[] = [];
    for (const s of sentences.slice(-4)) {
      if (/[？?]|谜|线索|秘密|约定|危机|未解|暗中/.test(s)) {
        openLoops.push(clipText(s, 72));
      }
      if (openLoops.length >= 3) break;
    }

    const openLoopItems: ChapterOpenLoopItem[] = openLoops.map((text, idx) => ({
      id: `L${String(chapterOrder).padStart(3, "0")}-${idx + 1}`,
      text,
      openedChapterOrder: chapterOrder,
      priority: "NORMAL" as const
    }));

    const wikiDeltas: LlmWikiDeltaWithMeta[] = [];
    const existingLowerNames = new Set<string>();
    for (const entry of triggeredEntries) {
      existingLowerNames.add(entry.title.trim().toLowerCase());
      for (const a of entry.aliases) existingLowerNames.add(a.trim().toLowerCase());
    }
    for (const entry of triggeredEntries.slice(0, 6)) {
      const terms = collectEntityEvidenceTerms(entry);
      const matchingSentence = sentences.find((s) => terms.some((t) => s.includes(t)));
      if (!matchingSentence) continue;
      const verbatimQuote = matchingSentence.length <= 64 ? matchingSentence : matchingSentence.slice(0, 64).trim();
      wikiDeltas.push({
        entryId: entry.id,
        title: entry.title,
        category: entry.category,
        progressionSummary: clipText(matchingSentence, 96),
        evidenceQuote: verbatimQuote,
        matchedExisting: true
      });
    }

    // Deterministic 0-LLM new entity candidate proposals (quoted artifacts, manuals, locations, rules)
    // so authors still receive high-value pending Wiki proposals even when offline or LLM falls back.
    const candidateCounts = new Map<string, { count: number; kind: WikiProposalEntityKind }>();
    const quotedTermRe = /[《【“「]([\u4e00-\u9fa5]{2,8})[》】”」]/g;
    let m: RegExpExecArray | null;
    while ((m = quotedTermRe.exec(content)) !== null) {
      const term = m[1]!.trim();
      if (!isAutoWikiCandidateName(term)) continue;
      if (existingLowerNames.has(term.toLowerCase())) continue;
      if (/^(?:走|拼了|别喊|镇|啪|笃|嗡|呼|吸|拍子|逻辑缝隙|换气口|一|二|三|四|五|六|七)$/.test(term)) continue;
      const isBookOrRule = m[0].startsWith("《") || m[0].startsWith("【");
      const kind: WikiProposalEntityKind = isBookOrRule
        ? "RULE"
        : /(?:铺|阁|堂|宗|门|山|岭|园|亭|坊|集|村|镇|矿)$/.test(term)
          ? "LOCATION"
          : /(?:符|尺|盘|桩|草|丹|剑|刃|灯|镜|简|页|纸|印|笔|血|绳)$/.test(term)
            ? "ITEM"
            : "RULE";
      const prev = candidateCounts.get(term);
      candidateCounts.set(term, { count: (prev?.count ?? 0) + 1, kind });
    }
    const namedArtifactRe = /([\u4e00-\u9fa5]{2,4}(?:铜尺|镇灵桩|镇脉符|枯荣草|定脉铜盘|老当铺|封山志|勘舆堂|脉经))/g;
    while ((m = namedArtifactRe.exec(content)) !== null) {
      const term = m[1]!.trim();
      if (!isAutoWikiCandidateName(term) || existingLowerNames.has(term.toLowerCase())) continue;
      const kind: WikiProposalEntityKind = /(?:堂|铺|宗|阁)$/.test(term) ? "LOCATION" : "ITEM";
      const prev = candidateCounts.get(term);
      candidateCounts.set(term, { count: (prev?.count ?? 0) + 1, kind });
    }

    const sortedNewCandidates = [...candidateCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 5);
    for (const [term, meta] of sortedNewCandidates) {
      const evidenceSentence = sentences.find((s) => s.includes(term));
      if (!evidenceSentence) continue;
      const verbatimQuote = evidenceSentence.length <= 64 ? evidenceSentence : evidenceSentence.slice(0, 64).trim();
      wikiDeltas.push({
        title: term,
        category: mapEntityKindToCategory(meta.kind),
        entityKind: meta.kind,
        significance: meta.count >= 2 ? "MAJOR" : "MINOR",
        progressionSummary: clipText(evidenceSentence, 96),
        evidenceQuote: verbatimQuote,
        matchedExisting: false
      });
    }

    return {
      summaryL0,
      digestL1,
      ...(cliffhanger ? { cliffhanger } : {}),
      openLoops,
      openLoopItems,
      resolvedLoops: [],
      wikiDeltas
    };
  }

  async #tryLlmConsolidation(
    chapterOrder: number,
    chapterTitle: string,
    content: string,
    wikiEntries: readonly TemporalWikiEntry[],
    priorActiveLoops: readonly ChapterOpenLoopItem[],
    priorLiveState: LiveNarrativeStateSnapshot | undefined,
    modelProfileId?: string
  ): Promise<{
    summaryL0: string;
    digestL1: string;
    cliffhanger?: string | undefined;
    openLoops: string[];
    openLoopItems: ChapterOpenLoopItem[];
    resolvedLoops: string[];
    resolvedLoopIds: string[];
    statePatches: NarrativeStatePatch[];
    wikiDeltas: ExtractedWikiDelta[];
  } | null> {
    try {
      const provider = await this.#getRoleProvider("EXTRACTOR", modelProfileId);
      // Prioritize ALL Wiki entries matched in this chapter's prose first (never drop Ch41-200 entities via blind slice(0, 40)),
      // then fill remaining slots with core/recently updated entries up to 80 items.
      const matchedEntries: TemporalWikiEntry[] = [];
      const unmatchedEntries: TemporalWikiEntry[] = [];
      for (const item of wikiEntries) {
        const terms = collectEntityEvidenceTerms(item);
        if (terms.some((t) => content.includes(t))) {
          matchedEntries.push(item);
        } else {
          unmatchedEntries.push(item);
        }
      }
      unmatchedEntries.sort((a, b) => {
        const progDiff = b.progressions.length - a.progressions.length;
        if (progDiff !== 0) return progDiff;
        return b.updatedAt - a.updatedAt;
      });
      const prioritizedEntries = [
        ...matchedEntries,
        ...unmatchedEntries.slice(0, Math.max(20, 80 - matchedEntries.length))
      ].slice(0, 120);
      const knownTitles = prioritizedEntries.map((item) => ({
        id: item.id,
        title: item.title,
        ...(item.aliases.length > 0 ? { aliases: item.aliases } : {}),
        category: item.category,
        summaryL0: item.summaryL0,
        latestProgression: item.progressions.at(-1)?.summary ?? ""
      }));

      const activeLoopList = priorActiveLoops.slice(0, 50).map((item) => ({
        id: item.id,
        ch: item.openedChapterOrder,
        text: item.text
      }));

      // Build complete prior LiveNarrativeState context (realms, DEAD/INJURED, entityStates, relations, itemStates, deadlines)
      const priorStateSummary = priorLiveState
        ? {
            timeline: priorLiveState.timeline
              ? {
                  date: priorLiveState.timeline.currentDate,
                  ...(priorLiveState.timeline.dayIndex !== undefined ? { dayIndex: priorLiveState.timeline.dayIndex } : {}),
                  ...(priorLiveState.timeline.timeOfDay ? { timeOfDay: priorLiveState.timeline.timeOfDay } : {})
                }
              : undefined,
            locations: priorLiveState.locationsByPlace,
            deadOrInjured: priorLiveState.characterStates
              .filter((c) => c.status === "DEAD" || c.status === "INJURED" || c.status === "MISSING")
              .map((c) => ({ name: c.name, status: c.status, ch: c.updatedChapterOrder, ...(c.note ? { note: c.note } : {}) })),
            realmsAndAttrs: (priorLiveState.characterAttrs ?? [])
              .slice(0, 40)
              .map((a) => `${a.character}.${a.attrKey}=${a.value}(Ch${a.updatedChapterOrder})`),
            entityStates: (priorLiveState.entityStates ?? [])
              .slice(0, 30)
              .map((e) => ({ entity: e.entity, status: e.status, ch: e.updatedChapterOrder, ...(e.conditionNote ? { note: e.conditionNote } : {}) })),
            relations: (priorLiveState.relations ?? [])
              .filter((r) => r.active)
              .slice(0, 30)
              .map((r) => `${r.from}->${r.to}[${r.relationType}]:${r.value}`),
            itemStates: (priorLiveState.itemStates ?? [])
              .slice(0, 35)
              .map((i) => ({
                item: i.item,
                status: i.status,
                ...(i.owner ? { owner: i.owner } : {}),
                ...(i.material ? { material: i.material } : {}),
                ...(i.container ? { container: i.container } : {}),
                ...(i.location ? { location: i.location } : {}),
                ...(i.quantity ? { quantity: i.quantity } : {}),
                ...(i.note ? { note: i.note } : {})
              })),
            itemOwners: priorLiveState.itemOwners.slice(0, 20).map((i) => `${i.item}→${i.owner}`),
            activeDeadlines: (priorLiveState.activeDeadlines ?? []).map((d) => ({
              id: d.id,
              description: d.description,
              deadlineText: d.deadlineText,
              ...(d.deadlineTimeOfDay ? { timeOfDay: d.deadlineTimeOfDay } : {}),
              ch: d.createdChapterOrder
            }))
          }
        : null;
      const hasPriorState = Boolean(
        priorStateSummary &&
          (priorStateSummary.timeline ||
            Object.keys(priorStateSummary.locations).length > 0 ||
            priorStateSummary.deadOrInjured.length > 0 ||
            priorStateSummary.realmsAndAttrs.length > 0 ||
            priorStateSummary.entityStates.length > 0 ||
            priorStateSummary.relations.length > 0 ||
            priorStateSummary.itemStates.length > 0 ||
            priorStateSummary.itemOwners.length > 0 ||
            priorStateSummary.activeDeadlines.length > 0)
      );

      const systemPrompt = [
        "你是 Narrative OS 的章节记忆整理助手。",
        "请阅读单章正文，输出严格 JSON，用于维护前情摘要卡、伏笔编号销账、无损硬状态补丁与设定词条演进时间线，并核查正文是否与既有 Wiki 冲突。",
        "严格规则：",
        "1. statePatches 支持以下 10 类：LOCATION（仅人物位置）、LIFE_STATUS（仅人物 ALIVE|INJURED|DEAD|MISSING）、ITEM_OWNER（物品→持有人）、INJURY_OR_RESOURCE（伤势/资源，痊愈请标 HEALED/CLEARED）、TIMELINE（故事日历，subject='STORY_CLOCK'，value 为日期时段，meta 可含 dayIndex/timeOfDay）、CHARACTER_ATTR（角色境界/身份，attrKey='REALM'|'IDENTITY'）、ENTITY_STATE（异常/规则物体状态机：UNCONTAINED|CONTAINED_ACTIVE|DISABLED|DESTROYED）、RELATION_DEBT（有向关系/债务：subject 为债务人/发起方，target 为债权人/对象，attrKey='DEBT'|'WITNESS'|'ALLY'|'HOSTILE'，已结清 value='SETTLED'）、ITEM_STATE（带材质/容器/位置/数量/物理损毁与冷热状态的物品或场景设施：HELD|STORED|CONSUMED|DESTROYED，meta 可含 owner/material/container/location/quantity；若院门/设施损毁请标 value='DESTROYED'，若火炉熄冷/缺口撬开等物理状态请在 note 中注明）、DEADLINE（章节内出现的硬性倒计时/期限，如「今夜子时前」「三日内」，subject 为期限事项，value 为期限时间表述，已度过/解决时 value='RESOLVED'，meta 可含 deadlineText/deadlineTimeOfDay/deadlineDayIndex）。",
        "2. wikiUpdates 中必须对照已知 Wiki 的 summaryL0 与 latestProgression：若本章正文与既有设定发生根本冲突（如形态被改写、已烧毁/死亡对象未经修复再度生效、未经突破突然换境界），必须标 conflictsWithExisting=true 并填写 conflictReason，绝不粉饰掩盖。每条 wikiUpdates 必须摘录本章正文真实存在的逐字短句作为 evidenceQuote。",
        "3. wikiUpdates 中如果是新实体，必须准确标注 entityKind（PERSON/LOCATION/FACTION/ITEM/RULE）和 significance（MAJOR/MINOR/ONE_OFF），且实体名称必须在正文中真实出现。",
        "4. 不要臆造未出现的情节。"
      ].join("\n");

      const userPrompt = [
        `章节：第${chapterOrder}章 ${chapterTitle}`,
        `已知 Wiki 词条（本章命中词条全量优先，含核心定义与最近演进，用于比对冲突）：${JSON.stringify(knownTitles)}`,
        activeLoopList.length > 0
          ? `当前未收束活跃伏笔（请逐条核对：若本章已交代答案、解决或推进到替代结论，务必把对应 id 填入 resolvedLoopIds；严禁把列表中已有的旧伏笔换个说法再放进 openLoops）：${JSON.stringify(activeLoopList)}`
          : "",
        hasPriorState ? `入章前已知完整现场硬状态：${JSON.stringify(priorStateSummary)}` : "",
        "请返回 JSON 对象，字段如下：",
        `{"summaryL0":"一句话章节核心进度(<=60字)","digestL1":"150-250字剧情摘要","cliffhanger":"章末悬念或空字符串","openLoops":["仅填本章首次新埋下的跨章核心悬念，0到2条"],"resolvedLoops":["本章已收束的线索文字"],"resolvedLoopIds":["精准销账 id"],"statePatches":[{"kind":"LOCATION|LIFE_STATUS|ITEM_OWNER|INJURY_OR_RESOURCE|TIMELINE|CHARACTER_ATTR|ENTITY_STATE|RELATION_DEBT|ITEM_STATE|DEADLINE","subject":"实体/人物/物品/设施/期限名或STORY_CLOCK","value":"状态值或期限表述(已解决填RESOLVED)","attrKey":"可选(如REALM/DEBT/WITNESS)","target":"可选(有向关系对象)","meta":{"owner":"可选","material":"可选","container":"可选","location":"可选(如西墙角)","quantity":"可选","dayIndex":915,"timeOfDay":"可选","deadlineText":"可选","deadlineTimeOfDay":"可选","deadlineDayIndex":903},"note":"简短依据/物理或冷热状态(如早已冷透、门被踹碎)"}],"wikiUpdates":[{"title":"词条标题","entityKind":"PERSON|LOCATION|FACTION|ITEM|RULE","significance":"MAJOR|MINOR|ONE_OFF","category":"CHARACTER|WORLD_RULE|LOCATION_FACTION|SECRET_FORESHADOW","summary":"本章中该词条的状态变化或动作","evidenceQuote":"本章原文逐字短句依据(严禁改写)","conflictsWithExisting":false,"conflictReason":"若冲突必填具体冲突点"}]}`,
        "",
        "正文内容：",
        content.slice(0, 12000)
      ].filter(Boolean).join("\n");

      const response = await provider.generate(
        systemPrompt,
        [{ role: "user", content: userPrompt }],
        [],
        undefined,
        { type: "json_object" }
      );
      const rawText = response.message?.content ?? (response as { text?: string }).text ?? "";
      const parsed = tryParseJson(rawText);
      if (!parsed || typeof parsed.summaryL0 !== "string" || typeof parsed.digestL1 !== "string") {
        return null;
      }

      const byTitle = new Map<string, TemporalWikiEntry>();
      for (const entry of wikiEntries) {
        byTitle.set(entry.title.trim().toLowerCase(), entry);
        for (const alias of [...entry.aliases, ...extractDerivedTriggerTerms(entry.title, entry.aliases)]) {
          if (!byTitle.has(alias.trim().toLowerCase())) {
            byTitle.set(alias.trim().toLowerCase(), entry);
          }
        }
      }

      const rawUpdates = Array.isArray(parsed.wikiUpdates) ? parsed.wikiUpdates : [];
      const wikiDeltas: LlmWikiDeltaWithMeta[] = [];
      for (const item of rawUpdates) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const title = String(obj.title ?? "").trim();
        const summary = String(obj.summary ?? "").trim();
        if (!title || !summary) continue;
        const matched = byTitle.get(title.toLowerCase());
        const rawEntityKind = String(obj.entityKind ?? "").trim().toUpperCase() as WikiProposalEntityKind;
        const entityKind = VALID_ENTITY_KINDS.has(rawEntityKind) ? rawEntityKind : undefined;
        const rawSig = String(obj.significance ?? "").trim().toUpperCase() as WikiProposalSignificance;
        const significance = VALID_SIGNIFICANCES.has(rawSig) ? rawSig : undefined;
        const categoryRaw = String(obj.category ?? matched?.category ?? "WORLD_RULE") as WikiCategory;
        const evidenceQuote =
          typeof obj.evidenceQuote === "string" && obj.evidenceQuote.trim()
            ? obj.evidenceQuote.trim().slice(0, 140)
            : undefined;
        const conflictsWithExisting = obj.conflictsWithExisting === true;
        const conflictReason = typeof obj.conflictReason === "string" && obj.conflictReason.trim()
          ? clipText(obj.conflictReason.trim(), 160)
          : undefined;
        wikiDeltas.push({
          ...(matched ? { entryId: matched.id } : {}),
          title: matched?.title ?? title,
          category: matched?.category ?? categoryRaw,
          ...(entityKind ? { entityKind } : {}),
          ...(significance ? { significance } : {}),
          progressionSummary: clipText(summary, 120),
          ...(evidenceQuote ? { evidenceQuote } : {}),
          matchedExisting: Boolean(matched),
          ...(conflictsWithExisting ? { conflictsWithExisting } : {}),
          ...(conflictReason ? { conflictReason } : {})
        });
      }

      const rawOpenLoops = Array.isArray(parsed.openLoops)
        ? parsed.openLoops
            .map((x) => {
              if (x && typeof x === "object" && "text" in (x as Record<string, unknown>)) {
                return String((x as Record<string, unknown>).text ?? "").trim();
              }
              return String(x).trim();
            })
            .filter(Boolean)
        : [];
      const priorCrossChapterLoops = priorActiveLoops.filter((p) => p.openedChapterOrder < chapterOrder);
      const openLoops: string[] = [];
      for (const cand of rawOpenLoops) {
        const cleanCand = cand.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
        const candIntent = classifyOpenLoopIntent(cand);
        const isDuplicateOfPrior = priorCrossChapterLoops.some((prior) => {
          const cleanPrior = prior.text.replace(/[\s，。？！?!；;、：:“”"'‘’（）()《》]/g, "");
          if (!cleanCand || !cleanPrior) return false;
          if (cleanCand === cleanPrior) return true;
          if (diceBigramSimilarity(cleanCand, cleanPrior) >= 0.58) return true;
          const priorIntent = classifyOpenLoopIntent(prior.text);
          if (candIntent !== "GENERAL" && candIntent === priorIntent && cleanCand.length >= 3) {
            for (let k = 0; k <= cleanCand.length - 3; k++) {
              if (cleanPrior.includes(cleanCand.slice(k, k + 3))) return true;
            }
          }
          return false;
        });
        if (!isDuplicateOfPrior && !openLoops.includes(cand)) {
          openLoops.push(cand);
        }
        if (openLoops.length >= 2) break;
      }
      const openLoopItems: ChapterOpenLoopItem[] = openLoops.map((text, idx) => ({
        id: `L${String(chapterOrder).padStart(3, "0")}-${idx + 1}`,
        text,
        openedChapterOrder: chapterOrder,
        priority: idx === 0 ? ("HIGH" as const) : ("NORMAL" as const)
      }));

      const validPriorIds = new Set(priorActiveLoops.map((l) => l.id));
      const resolvedLoopIds = Array.isArray(parsed.resolvedLoopIds)
        ? parsed.resolvedLoopIds
            .map((x) => String(x).trim())
            .filter((id) => Boolean(id) && validPriorIds.has(id))
        : [];

      const validKinds = new Set<NarrativeStatePatchKind>(NARRATIVE_STATE_PATCH_KINDS);
      const statePatches: NarrativeStatePatch[] = [];
      if (Array.isArray(parsed.statePatches)) {
        for (const p of parsed.statePatches) {
          if (!p || typeof p !== "object") continue;
          const obj = p as Record<string, unknown>;
          const kind = String(obj.kind ?? "").trim().toUpperCase() as NarrativeStatePatchKind;
          const subject = String(obj.subject ?? "").trim();
          const value = String(obj.value ?? "").trim();
          if (!validKinds.has(kind) || !subject || !value) continue;
          const attrKey = typeof obj.attrKey === "string" && obj.attrKey.trim() ? clipText(obj.attrKey.trim(), 32) : undefined;
          const target = typeof obj.target === "string" && obj.target.trim() ? clipText(obj.target.trim(), 40) : undefined;
          const meta =
            obj.meta && typeof obj.meta === "object" && !Array.isArray(obj.meta)
              ? (obj.meta as Record<string, unknown>)
              : undefined;
          statePatches.push({
            kind,
            subject: clipText(subject, 40),
            value: clipText(value, 60),
            ...(attrKey ? { attrKey } : {}),
            ...(target ? { target } : {}),
            ...(meta ? { meta } : {}),
            ...(typeof obj.note === "string" && obj.note.trim() ? { note: clipText(obj.note.trim(), 80) } : {}),
            source: "LLM"
          });
        }
      }

      const cliff = typeof parsed.cliffhanger === "string" ? parsed.cliffhanger.trim() : "";
      return {
        summaryL0: clipText(parsed.summaryL0, 90),
        digestL1: clipText(parsed.digestL1, 280),
        ...(cliff ? { cliffhanger: clipText(cliff, 90) } : {}),
        openLoops,
        openLoopItems,
        resolvedLoops: Array.isArray(parsed.resolvedLoops)
          ? parsed.resolvedLoops.map((x) => String(x).trim()).filter(Boolean).slice(0, 6)
          : [],
        resolvedLoopIds,
        statePatches: statePatches.slice(0, 15),
        wikiDeltas
      };
    } catch {
      return null;
    }
  }

  async checkBeatCardDrift(
    scope: ProjectBranch,
    chapterId: string,
    modelProfileId?: string,
    options?: {
      expectedDraftVersion?: number | undefined;
      expectedCardVersion?: number | undefined;
    }
  ): Promise<ChapterDriftCheckResult> {
    const workingDraft = this.#kernel.getWorkingDraft({ ...scope, chapterId });
    const acceptedSource = this.#kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId });
    const catalog = this.#kernel.listChapterCatalog(scope);
    const catalogEntry = catalog.find((item) => item.chapterId === chapterId);
    const chapterOrder = inferChapterOrder(chapterId, catalogEntry?.narrativeOrder);
    const content = (workingDraft?.content ?? acceptedSource?.content ?? "").trim();
    const contentHash = computeWorkingTextHash(content);
    const totalChars = content.length;
    const beatCard = this.#kernel.getChapterBeatCard(scope, chapterId);

    if (
      options?.expectedDraftVersion !== undefined &&
      workingDraft &&
      workingDraft.draftVersion !== options.expectedDraftVersion
    ) {
      throw new NarrativeAuthorityError(
        "STALE_DRAFT",
        `草稿版本已变更为 v${workingDraft.draftVersion}（请求期望 v${options.expectedDraftVersion}），请先保存后再快检。`
      );
    }

    if (!beatCard) {
      return {
        chapterId,
        chapterOrder,
        hasBeatCard: false,
        aligned: true,
        usedLlm: false,
        verificationMode: "NO_CARD",
        checkedContentHash: contentHash,
        checkedCardVersion: 0,
        evaluatedChars: 0,
        totalChars,
        truncated: false,
        summary: "本章尚未创建「本章细纲卡」，跳过细纲契约比对。",
        findings: [],
        checkedAt: Date.now()
      };
    }

    if (options?.expectedCardVersion !== undefined && beatCard.cardVersion !== options.expectedCardVersion) {
      throw new NarrativeAuthorityError(
        "STALE_BEAT_CARD",
        `细纲卡版本已变更为 v${beatCard.cardVersion}（请求期望 v${options.expectedCardVersion}），请刷新后重试。`
      );
    }

    if (!content) {
      return {
        chapterId,
        chapterOrder,
        hasBeatCard: true,
        beatCardStatus: beatCard.status,
        aligned: false,
        usedLlm: false,
        verificationMode: "EMPTY_DRAFT",
        checkedContentHash: contentHash,
        checkedCardVersion: beatCard.cardVersion,
        evaluatedChars: 0,
        totalChars: 0,
        truncated: false,
        summary: "本章正文为空，尚无法对照细纲卡检查。",
        findings: [
          {
            severity: "WARNING",
            kind: "BEAT_DRIFT",
            title: "正文尚未起草",
            detail: "请先起草或投送本章正文后再执行防跑偏快检。"
          }
        ],
        checkedAt: Date.now()
      };
    }

    const priorLedger = this.#kernel.storyLedger.buildLedger(scope, {
      boundaryChapterOrder: chapterOrder,
      includeDraftOverlay: true,
      includeBoundaryState: false
    });

    const maxEvalChars = 24000;
    const evaluatedText = content.slice(0, maxEvalChars);
    const evaluatedChars = evaluatedText.length;
    const truncated = totalChars > maxEvalChars;

    try {
      const provider = await this.#getRoleProvider("CRITIC", modelProfileId);
      const deadChars = (priorLedger.liveState?.characterStates ?? [])
        .filter((c) => c.status === "DEAD")
        .map((c) => `${c.name}(第${c.updatedChapterOrder}章已死亡)`);
      const targetLoops = (priorLedger.activeOpenLoopItems ?? [])
        .filter((l) => beatCard.targetLoopIds.includes(l.id))
        .map((l) => `${l.id}: ${l.text}`);

      const systemPrompt = [
        "你是 Narrative OS 的单章防跑偏快检员。",
        "请严格对照【本章细纲微契约】与【入章前硬状态】，审读【本章正文】，只报告真实存在的跑偏、遗漏、剧透泄露或死人复活等硬伤。",
        "必须返回严格 JSON，不要臆造问题。"
      ].join("\n");

      const userPrompt = [
        `章节：第${chapterOrder}章`,
        `【本章细纲微契约（${beatCard.status} v${beatCard.cardVersion}）】`,
        `核心目标：${beatCard.coreGoal || "（未填）"}`,
        `情节点：${JSON.stringify(beatCard.beats)}`,
        `主角选择与目标情绪：${beatCard.povChoiceAndEmotion || "（未填）"}`,
        `必兑现规则/设定：${JSON.stringify(beatCard.mustHonorRules)}`,
        `禁止提前剧透底线：${JSON.stringify(beatCard.forbiddenSpoilers)}`,
        `计划推进伏笔：${JSON.stringify(targetLoops)}`,
        deadChars.length > 0 ? `入章前已死亡角色：${JSON.stringify(deadChars)}` : "",
        `请返回 JSON：{"aligned":true|false,"summary":"一句话结论","findings":[{"severity":"BLOCKING|WARNING|INFO","kind":"BEAT_DRIFT|RULE_OMISSION|SPOILER_LEAK|LOOP_MISSED|STATE_CONFLICT","title":"短标题","detail":"具体问题与建议修法","evidenceQuote":"正文短句依据或空"}]}`,
        "",
        "本章正文：",
        evaluatedText
      ].filter(Boolean).join("\n");

      const response = await provider.generate(
        systemPrompt,
        [{ role: "user", content: userPrompt }],
        [],
        undefined,
        { type: "json_object" }
      );
      const rawText = response.message?.content ?? (response as { text?: string }).text ?? "";
      const parsed = tryParseJson(rawText);
      if (parsed && Array.isArray(parsed.findings)) {
        const validSev = new Set(["BLOCKING", "WARNING", "INFO"]);
        const validKind = new Set(["BEAT_DRIFT", "RULE_OMISSION", "SPOILER_LEAK", "LOOP_MISSED", "STATE_CONFLICT"]);
        const findings: ChapterDriftFinding[] = parsed.findings
          .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
          .map((f) => ({
            severity: (validSev.has(String(f.severity)) ? String(f.severity) : "WARNING") as ChapterDriftFinding["severity"],
            kind: (validKind.has(String(f.kind)) ? String(f.kind) : "BEAT_DRIFT") as ChapterDriftFinding["kind"],
            title: clipText(String(f.title ?? "细纲偏差"), 60),
            detail: clipText(String(f.detail ?? ""), 240),
            ...(typeof f.evidenceQuote === "string" && f.evidenceQuote.trim()
              ? { evidenceQuote: clipText(f.evidenceQuote.trim(), 90) }
              : {})
          }))
          .filter((f) => f.detail.length > 0);
        if (truncated) {
          findings.push({
            severity: "WARNING",
            kind: "BEAT_DRIFT",
            title: `正文超出快检窗口（仅覆盖 ${evaluatedChars}/${totalChars} 字）`,
            detail: "末尾超出 24,000 字的部分未纳入语义比对，请分段核查。"
          });
        }
        const hasBlocking = findings.some((f) => f.severity === "BLOCKING");
        return {
          chapterId,
          chapterOrder,
          hasBeatCard: true,
          beatCardStatus: beatCard.status,
          aligned: !truncated && (typeof parsed.aligned === "boolean" ? parsed.aligned && !hasBlocking : !hasBlocking),
          usedLlm: true,
          verificationMode: truncated ? "TRUNCATED_LLM" : "FULL_LLM",
          checkedContentHash: contentHash,
          checkedCardVersion: beatCard.cardVersion,
          evaluatedChars,
          totalChars,
          truncated,
          summary: truncated
            ? `部分覆盖（前 ${evaluatedChars} / 共 ${totalChars} 字）：末尾超出窗口未核验，不可视为全章通过。`
            : typeof parsed.summary === "string" && parsed.summary.trim()
              ? clipText(parsed.summary.trim(), 160)
              : findings.length === 0
                ? "正文与本章细纲微契约完全对齐。"
                : `检出 ${findings.length} 项细纲/设定偏差。`,
          findings,
          checkedAt: Date.now()
        };
      }
    } catch {
      // Deterministic fallback when no LLM provider is configured
    }

    const fallbackFindings: ChapterDriftFinding[] = [
      {
        severity: "WARNING",
        kind: "BEAT_DRIFT",
        title: "模型离线：仅完成字面关键词兜底检查",
        detail: "当前未连接可用模型，未能验证核心目标、情节点推进与伏笔语义兑现，不可视为完整通过。"
      }
    ];
    for (const spoiler of beatCard.forbiddenSpoilers) {
      const clean = spoiler.trim();
      if (clean.length >= 2 && content.includes(clean)) {
        fallbackFindings.push({
          severity: "BLOCKING",
          kind: "SPOILER_LEAK",
          title: `疑似提前剧透：${clean}`,
          detail: `正文直接出现了禁止提前释放的关键词「${clean}」，请检查是否越界剧透。`,
          evidenceQuote: clean
        });
      }
    }
    for (const rule of beatCard.mustHonorRules) {
      const clean = rule.trim();
      if (clean.length >= 2 && !content.includes(clean)) {
        fallbackFindings.push({
          severity: "WARNING",
          kind: "RULE_OMISSION",
          title: `未直接命中必兑现关键词：${clean}`,
          detail: `正文中未直接出现「${clean}」，请确认是否已通过动作/对白兑现该设定。`
        });
      }
    }
    return {
      chapterId,
      chapterOrder,
      hasBeatCard: true,
      beatCardStatus: beatCard.status,
      aligned: false,
      usedLlm: false,
      verificationMode: "PARTIAL_KEYWORD_ONLY",
      checkedContentHash: contentHash,
      checkedCardVersion: beatCard.cardVersion,
      evaluatedChars: totalChars,
      totalChars,
      truncated: false,
      summary: `模型未就绪（仅关键词兜底），检出 ${fallbackFindings.length} 项待确认项。`,
      findings: fallbackFindings,
      checkedAt: Date.now()
    };
  }
}
