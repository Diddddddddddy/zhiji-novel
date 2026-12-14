import {
  computeWorkingTextHash,
  type ChapterBlastRadiusHit,
  type ChapterBlastRadiusResult,
  type ChapterBlastSummaryItem,
  type LogicalRole,
  type NarrativeStore,
  type NovelGraphExploreQuery,
  type NovelGraphExploreResult,
  type NovelGraphParagraphContextQuery,
  type NovelGraphParagraphContextResult,
  type NovelGraphVerbatimSpan,
  type ProjectBranch,
  type SaveChapterParagraphChunkInput,
  type TemporalWikiEntry,
  type WikiAuthorityTier,
  type WikiThreadPage
} from "@narrative-os/contracts";
import { normalizeNarrativeReadPolicy } from "./read-policy.js";
import type { StoryProgressLedgerService } from "./story-progress-ledger.js";
import type { TemporalWikiService } from "./temporal-wiki-service.js";

export function splitChapterParagraphs(content: string): string[] {
  return content
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function clipAroundMatch(text: string, matchedTerms: readonly string[], maxLen = 420): string {
  if (text.length <= maxLen) return text;
  let anchorIdx = -1;
  for (const t of matchedTerms) {
    const idx = text.indexOf(t);
    if (idx >= 0) {
      anchorIdx = idx;
      break;
    }
  }
  if (anchorIdx < 0) return `${text.slice(0, maxLen - 3).trim()}...`;
  const start = Math.max(0, anchorIdx - Math.floor(maxLen / 3));
  const end = Math.min(text.length, start + maxLen);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

function extractQueryTerms(query: string, wikiEntries: readonly TemporalWikiEntry[]): string[] {
  const clean = query.trim();
  if (!clean) return [];
  const terms = new Set<string>();

  for (const entry of wikiEntries) {
    if (entry.title && clean.includes(entry.title)) terms.add(entry.title);
    for (const alias of entry.aliases) {
      if (alias && alias.length >= 2 && clean.includes(alias)) terms.add(alias);
    }
  }

  for (const token of clean.split(/[\s,，。？！?!；;、：:|/]+/)) {
    const t = token.trim();
    if (t.length >= 2) terms.add(t);
    if (t.length >= 4 && /^[\u4e00-\u9fff]+$/.test(t)) {
      for (let len = 2; len <= 3; len += 1) {
        for (let i = 0; i <= t.length - len; i += 1) {
          terms.add(t.slice(i, i + len));
        }
      }
    }
  }

  return Array.from(terms).sort((a, b) => b.length - a.length);
}

function isSpoilerEntry(
  entry: Pick<TemporalWikiEntry, "visibility" | "revealChapterOrder">,
  boundaryOrder: number,
  revealSpoilers: boolean
): boolean {
  if (entry.visibility !== "SPOILER_HIDDEN" || revealSpoilers) return false;
  return entry.revealChapterOrder === undefined || entry.revealChapterOrder > boundaryOrder;
}

type FastNovelGraphStore = NarrativeStore & {
  getChapterParagraphChunkMeta?(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier: WikiAuthorityTier
  ): { readonly contentHash: string; readonly chunkCount: number } | null;
  listChapterParagraphChunkMeta?(scope: ProjectBranch): readonly {
    readonly chapterId: string;
    readonly authorityTier: WikiAuthorityTier;
    readonly contentHash: string;
    readonly chunkCount: number;
  }[];
  listChapterDraftAndSourceMeta?(scope: ProjectBranch): readonly {
    readonly chapterId: string;
    readonly draftVersion: number | null;
    readonly draftCharCount: number;
    readonly draftHash: string | null;
    readonly acceptedRevisionId: string | null;
    readonly acceptedHash: string | null;
    readonly acceptedCharCount: number;
  }[];
};

type WikiEntryMatcher = {
  readonly id: string;
  readonly terms: readonly string[];
};

export class NovelGraphService {
  readonly #store: NarrativeStore;
  readonly #wiki: TemporalWikiService;
  readonly #ledger: StoryProgressLedgerService;

  constructor(
    store: NarrativeStore,
    wiki: TemporalWikiService,
    ledger: StoryProgressLedgerService
  ) {
    this.#store = store;
    this.#wiki = wiki;
    this.#ledger = ledger;
  }

  #buildEntryMatchers(scope: ProjectBranch, authorityTier: WikiAuthorityTier): readonly WikiEntryMatcher[] {
    const wikiEntries = this.#wiki
      .listEntriesLite({ ...scope, includeDraftOverlay: authorityTier === "DRAFT" })
      .filter((entry) => authorityTier === "DRAFT" || entry.authorityTier === "CANON");
    return wikiEntries.map((entry) => ({
      id: entry.id,
      terms: Array.from(new Set([entry.title, ...entry.aliases].filter((t) => t && t.length >= 2)))
    }));
  }

  #indexChapterParagraphsInternal(
    scope: ProjectBranch,
    chapterId: string,
    options?: {
      includeDraftOverlay?: boolean | undefined;
      chapterOrder?: number | undefined;
      chapterTitle?: string | undefined;
      force?: boolean | undefined;
      preloadedMatchersByTier?: Map<WikiAuthorityTier, readonly WikiEntryMatcher[]> | undefined;
    }
  ): { indexedCount: number; skipped: boolean } {
    if (!this.#store.replaceChapterParagraphChunks) {
      return { indexedCount: 0, skipped: true };
    }
    const includeDraft = options?.includeDraftOverlay !== false;
    const draft = includeDraft ? this.#store.getWorkingDraft({ ...scope, chapterId }) : null;
    const source = draft ? null : this.#store.getCurrentAcceptedSourceRevision({ ...scope, chapterId });

    const authorityTier: WikiAuthorityTier = draft ? "DRAFT" : "CANON";
    const content = draft?.content ?? source?.content ?? "";
    const contentHash = content ? computeWorkingTextHash(content) : "";
    const hasContent = content.trim().length > 0;

    // Check stored contentHash FIRST before loading Wiki entries or splitting paragraphs
    if (!options?.force) {
      const fastStore = this.#store as FastNovelGraphStore;
      if (typeof fastStore.getChapterParagraphChunkMeta === "function") {
        const storedMeta = fastStore.getChapterParagraphChunkMeta(scope, chapterId, authorityTier);
        if (!hasContent && !storedMeta) {
          return { indexedCount: 0, skipped: true };
        }
        if (hasContent && storedMeta && storedMeta.contentHash === contentHash && storedMeta.chunkCount > 0) {
          return { indexedCount: storedMeta.chunkCount, skipped: true };
        }
      } else if (this.#store.listChapterParagraphChunks) {
        const orderForCheck =
          options?.chapterOrder ??
          this.#store.listChapterCatalog(scope).find((c) => c.chapterId === chapterId)?.narrativeOrder ??
          1;
        const existing = this.#store
          .listChapterParagraphChunks(scope, {
            minChapterOrder: orderForCheck,
            maxChapterOrder: orderForCheck,
            includeDraftOverlay: authorityTier === "DRAFT"
          })
          .filter((row) => row.chapterId === chapterId && row.authorityTier === authorityTier);
        if (!hasContent && existing.length === 0) {
          return { indexedCount: 0, skipped: true };
        }
        if (hasContent && existing.length > 0 && existing[0]!.contentHash === contentHash) {
          return { indexedCount: existing.length, skipped: true };
        }
      }
    }

    let chapterOrder = options?.chapterOrder;
    let chapterTitle = options?.chapterTitle ?? draft?.title;
    if (chapterOrder === undefined || chapterTitle === undefined) {
      const catalog = this.#store.listChapterCatalog(scope);
      const catalogEntry = catalog.find((c) => c.chapterId === chapterId);
      if (chapterOrder === undefined) chapterOrder = catalogEntry?.narrativeOrder ?? 1;
      if (chapterTitle === undefined) chapterTitle = catalogEntry?.title ?? `第${chapterOrder}章`;
    }

    const paragraphs = splitChapterParagraphs(content);
    let entryMatchers: readonly WikiEntryMatcher[] = [];
    if (paragraphs.length > 0) {
      const cached = options?.preloadedMatchersByTier?.get(authorityTier);
      if (cached) {
        entryMatchers = cached;
      } else {
        entryMatchers = this.#buildEntryMatchers(scope, authorityTier);
        options?.preloadedMatchersByTier?.set(authorityTier, entryMatchers);
      }
    }

    const chunks: SaveChapterParagraphChunkInput[] = paragraphs.map((text, idx) => {
      const entityIds: string[] = [];
      for (const m of entryMatchers) {
        if (m.terms.some((term) => text.includes(term))) {
          entityIds.push(m.id);
        }
      }
      return {
        paragraphIndex: idx + 1,
        text,
        entityIds
      };
    });

    this.#store.replaceChapterParagraphChunks(
      scope,
      chapterId,
      authorityTier,
      chapterOrder,
      chapterTitle,
      contentHash,
      chunks
    );
    return { indexedCount: chunks.length, skipped: false };
  }

  indexChapterParagraphs(
    scope: ProjectBranch,
    chapterId: string,
    options?: {
      includeDraftOverlay?: boolean | undefined;
      chapterOrder?: number | undefined;
      chapterTitle?: string | undefined;
      force?: boolean | undefined;
    }
  ): { indexedCount: number; skipped: boolean } {
    return this.#indexChapterParagraphsInternal(scope, chapterId, options);
  }

  ensureIndexed(scope: ProjectBranch, includeDraftOverlay = true): void {
    if (!this.#store.replaceChapterParagraphChunks) return;
    const catalog = [...this.#store.listChapterCatalog(scope)].sort(
      (a, b) => a.narrativeOrder - b.narrativeOrder
    );
    if (catalog.length === 0) return;

    const fastStore = this.#store as FastNovelGraphStore;
    if (
      typeof fastStore.listChapterDraftAndSourceMeta === "function" &&
      typeof fastStore.listChapterParagraphChunkMeta === "function"
    ) {
      const chapterMetas = fastStore.listChapterDraftAndSourceMeta(scope);
      const metaByChapter = new Map(chapterMetas.map((m) => [m.chapterId, m]));
      const chunkMetas = fastStore.listChapterParagraphChunkMeta(scope);
      const chunkMetaByKey = new Map(chunkMetas.map((m) => [`${m.chapterId}:${m.authorityTier}`, m]));

      const dirtyEntries = catalog.filter((entry) => {
        const meta = metaByChapter.get(entry.chapterId);
        const hasDraft = includeDraftOverlay && meta != null && meta.draftVersion !== null;
        const authorityTier: WikiAuthorityTier = hasDraft ? "DRAFT" : "CANON";
        const expectedHash = hasDraft ? (meta?.draftHash ?? "") : (meta?.acceptedHash ?? "");
        const hasText = hasDraft ? (meta?.draftCharCount ?? 0) > 0 : (meta?.acceptedCharCount ?? 0) > 0;
        const stored = chunkMetaByKey.get(`${entry.chapterId}:${authorityTier}`);
        if (!hasText && !stored) return false;
        if (hasText && stored && stored.contentHash === expectedHash && stored.chunkCount > 0) {
          return false;
        }
        return true;
      });
      if (dirtyEntries.length === 0) return;

      const preloadedMatchersByTier = new Map<WikiAuthorityTier, readonly WikiEntryMatcher[]>();
      for (const entry of dirtyEntries) {
        this.#indexChapterParagraphsInternal(scope, entry.chapterId, {
          includeDraftOverlay,
          chapterOrder: entry.narrativeOrder,
          chapterTitle: entry.title,
          preloadedMatchersByTier
        });
      }
      return;
    }

    const preloadedMatchersByTier = new Map<WikiAuthorityTier, readonly WikiEntryMatcher[]>();
    for (const entry of catalog) {
      this.#indexChapterParagraphsInternal(scope, entry.chapterId, {
        includeDraftOverlay,
        chapterOrder: entry.narrativeOrder,
        chapterTitle: entry.title,
        preloadedMatchersByTier
      });
    }
  }

  explore(query: NovelGraphExploreQuery): NovelGraphExploreResult {
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const catalog = [...this.#store.listChapterCatalog(scope)].sort(
      (a, b) => a.narrativeOrder - b.narrativeOrder
    );
    const effectiveRole = (query.role ?? (query.revealSpoilers === true ? "ARCHITECT" : "WRITER")) as LogicalRole;
    const policy = normalizeNarrativeReadPolicy({
      catalog,
      role: effectiveRole,
      discussionBoundary: {
        ...(query.boundaryChapterId ? { chapterId: query.boundaryChapterId } : {}),
        ...(query.boundaryChapterOrder !== undefined ? { chapterOrder: query.boundaryChapterOrder } : {}),
        ...(query.includeDraftOverlay !== undefined ? { includeDraftOverlay: query.includeDraftOverlay } : {})
      },
      requestedIncludeDraftOverlay: query.includeDraftOverlay,
      requestedRevealSpoilers: query.revealSpoilers
    });
    const includeDraft = policy.includeDraftOverlay;
    const revealSpoilers = policy.revealSpoilers;
    const boundaryOrder = policy.effectiveBoundary;
    const resolvedBoundaryChapterId = policy.effectiveChapterId;

    if (boundaryOrder === 0) {
      return {
        query: query.query,
        boundaryChapterOrder: 0,
        includeDraftOverlay: includeDraft,
        liveState: {
          locationsByPlace: {},
          characterStates: [],
          itemOwners: [],
          resources: []
        },
        activeOpenLoopItems: [],
        matchedWikiEntries: [],
        matchedThreads: [],
        verbatimSpans: [],
        blastRadius: []
      };
    }

    this.ensureIndexed(scope, includeDraft);

    const ledger = this.#ledger.buildLedger(scope, {
      ...(resolvedBoundaryChapterId ? { boundaryChapterId: resolvedBoundaryChapterId } : {}),
      boundaryChapterOrder: boundaryOrder,
      includeDraftOverlay: includeDraft,
      includeBoundaryState: query.role !== "WRITER",
      revealSpoilers
    });

    const wikiEntries = this.#wiki.listEntries({ ...scope, includeDraftOverlay: includeDraft });
    const visibleEntries = wikiEntries
      .map((entry) => ({
        entry,
        redacted: isSpoilerEntry(entry, boundaryOrder, revealSpoilers)
      }))
      .filter((item) => !item.redacted);

    const searchTerms = extractQueryTerms(query.query, visibleEntries.map((v) => v.entry));

    // 1. Score seed Wiki entries + expand 1-hop graph neighbors (only visible entries)
    const matchedWikiMap = new Map<string, { entry: TemporalWikiEntry; redacted: boolean; score: number; reason: string }>();
    const titleToEntry = new Map<string, TemporalWikiEntry>();
    for (const { entry } of visibleEntries) {
      titleToEntry.set(entry.title.trim().toLowerCase(), entry);
      for (const alias of entry.aliases) {
        if (alias.trim()) titleToEntry.set(alias.trim().toLowerCase(), entry);
      }
    }

    for (const { entry, redacted } of visibleEntries) {
      let score = 0;
      let reason = "";
      if (query.query.includes(entry.title)) {
        score += 12;
        reason = `直接命中词条《${entry.title}》`;
      } else if (entry.aliases.some((a) => a.length >= 2 && query.query.includes(a))) {
        score += 10;
        reason = `命中词条别名`;
      } else {
        const searchable = `${entry.summaryL0}\n${entry.contentMarkdown}\n${entry.progressions
          .filter((p) => p.chapterOrder <= boundaryOrder)
          .map((p) => p.summary)
          .join("\n")}`;
        const hitTerms = searchTerms.filter((t) => searchable.includes(t));
        if (hitTerms.length > 0) {
          score += hitTerms.length * 3;
          reason = `词条内容命中：${hitTerms.slice(0, 3).join("、")}`;
        }
      }
      if (score > 0) {
        matchedWikiMap.set(entry.id, { entry, redacted, score, reason });
      }
    }

    // 1-hop graph expansion across wikilinks and visible DeepWiki threads
    const allThreads = this.#wiki.listThreadPages({ ...scope, lens: "STORY_STATE" });
    const threads = allThreads.filter((t) => {
      if (revealSpoilers) return true;
      if (t.chapterRangeStart !== undefined && t.chapterRangeStart > boundaryOrder) {
        return false;
      }
      const visibleCitations = t.citations.filter(
        (c) => c.chapterOrder <= boundaryOrder && (includeDraft || c.authorityTier === "CANON")
      );
      return visibleCitations.length > 0;
    });
    const visibleEntryById = new Map(visibleEntries.map((v) => [v.entry.id, v.entry]));
    const seedIds = Array.from(matchedWikiMap.keys());
    for (const sid of seedIds) {
      const seed = matchedWikiMap.get(sid);
      if (!seed || seed.redacted) continue;
      for (const targetTitle of seed.entry.outboundLinks) {
        const target = titleToEntry.get(targetTitle.trim().toLowerCase());
        if (target && !matchedWikiMap.has(target.id)) {
          matchedWikiMap.set(target.id, {
            entry: target,
            redacted: false,
            score: 4,
            reason: `1跳图谱关联（← ${seed.entry.title}）`
          });
        }
      }
      for (const thread of threads) {
        if (thread.linkedWikiIds.includes(sid)) {
          for (const linkedId of thread.linkedWikiIds) {
            if (matchedWikiMap.has(linkedId)) continue;
            const neighbor = visibleEntryById.get(linkedId);
            if (neighbor) {
              matchedWikiMap.set(linkedId, {
                entry: neighbor,
                redacted: false,
                score: 3,
                reason: `同线索关联（《${thread.title}》）`
              });
            }
          }
        }
      }
    }

    const matchedWikiList = Array.from(matchedWikiMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, query.maxWikiEntries ?? 6);

    const allowedVisibleEntryIds = new Set(
      visibleEntries.filter((v) => !v.redacted).map((v) => v.entry.id)
    );
    const expandedWikiIds = new Set(
      matchedWikiList.filter((m) => !m.redacted).map((m) => m.entry.id)
    );

    // 2. Score numbered verbatim paragraph chunks (IDF-weighted terms + graph entity hits)
    const chunks =
      this.#store.listChapterParagraphChunks?.(scope, {
        maxChapterOrder: boundaryOrder,
        includeDraftOverlay: includeDraft
      }) ?? [];

    const docFreq = new Map<string, number>();
    for (const term of searchTerms) {
      let count = 0;
      for (const ch of chunks) {
        if (ch.text.includes(term)) count += 1;
      }
      docFreq.set(term, Math.max(1, count));
    }

    const totalChunks = Math.max(1, chunks.length);
    const scoredSpans: NovelGraphVerbatimSpan[] = [];
    for (const chunk of chunks) {
      let score = 0;
      const matchedTerms: string[] = [];
      for (const term of searchTerms) {
        if (chunk.text.includes(term)) {
          matchedTerms.push(term);
          const idf = Math.log(1 + totalChunks / (docFreq.get(term) ?? 1));
          const lenWeight = term.length >= 4 ? 2.2 : term.length === 3 ? 1.5 : 1;
          score += idf * lenWeight * 3;
        }
      }
      let entityMatches = 0;
      for (const eid of chunk.entityIds) {
        if (expandedWikiIds.has(eid)) entityMatches += 1;
      }
      score += entityMatches * 1.2;

      if (matchedTerms.length === 0 && entityMatches < 2) continue;
      if (score <= 0) continue;

      scoredSpans.push({
        chapterId: chunk.chapterId,
        chapterOrder: chunk.chapterOrder,
        chapterTitle: chunk.chapterTitle,
        paragraphIndex: chunk.paragraphIndex,
        citationLabel: `Ch${chunk.chapterOrder}#P${chunk.paragraphIndex}`,
        authorityTier: chunk.authorityTier,
        text: clipAroundMatch(chunk.text, matchedTerms, 420),
        matchedTerms: matchedTerms.slice(0, 6),
        entityIds: chunk.entityIds.filter((eid) => allowedVisibleEntryIds.has(eid)),
        score: Number(score.toFixed(2))
      });
    }

    scoredSpans.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.chapterOrder - a.chapterOrder;
    });

    const verbatimSpans = scoredSpans.slice(0, query.maxParagraphs ?? 8);

    // 3. Match DeepWiki thread pages (enforce spoiler firewall when !revealSpoilers)
    const matchedThreads = threads
      .filter((t) => {
        if (!revealSpoilers && t.chapterRangeStart !== undefined && t.chapterRangeStart > boundaryOrder) {
          return false;
        }
        const visibleCitations = t.citations.filter(
          (c) => c.chapterOrder <= boundaryOrder && (includeDraft || c.authorityTier === "CANON")
        );
        if (!revealSpoilers && visibleCitations.length === 0 && !t.linkedWikiIds.some((id) => expandedWikiIds.has(id))) {
          return false;
        }
        if (t.linkedWikiIds.some((id) => expandedWikiIds.has(id))) return true;
        const hay = revealSpoilers
          ? `${t.title}\n${t.summaryL0}\n${t.authorNotes}\n${t.compiledActualMarkdown}`
          : `${t.title}\n${visibleCitations.map((c) => c.quote).join("\n")}`;
        return searchTerms.some((term) => hay.includes(term));
      })
      .slice(0, 4)
      .map((t) => {
        const visibleCitations = t.citations.filter(
          (c) => c.chapterOrder <= boundaryOrder && (includeDraft || c.authorityTier === "CANON")
        );
        return {
          id: t.id,
          title: t.title,
          summaryL0: revealSpoilers
            ? t.summaryL0
            : visibleCitations[0]?.quote
              ? `截至第${boundaryOrder}章线索：${visibleCitations[0].quote}`
              : "（已写线索专题，未来规划已按章界隐藏）",
          authorNotes: revealSpoilers ? t.authorNotes : "",
          isStale: t.isStale
        };
      });

    // 4. Optional Blast Radius for non-WRITER roles
    let blastRadius: readonly ChapterBlastRadiusHit[] = [];
    if (query.includeBlastRadius && query.role !== "WRITER" && resolvedBoundaryChapterId) {
      const blast = this.computeBlastRadius(
        scope,
        resolvedBoundaryChapterId,
        searchTerms.slice(0, 5),
        includeDraft
      );
      blastRadius = blast.hits.slice(0, 8);
    }

    return {
      query: query.query,
      boundaryChapterOrder: boundaryOrder,
      includeDraftOverlay: includeDraft,
      liveState: ledger.liveState ?? {
        locationsByPlace: {},
        characterStates: [],
        itemOwners: [],
        resources: []
      },
      activeOpenLoopItems: ledger.activeOpenLoopItems ?? [],
      matchedWikiEntries: matchedWikiList.map(({ entry, redacted, reason }) => ({
        id: entry.id,
        title: entry.title,
        category: entry.category,
        summaryL0: redacted ? entry.safeSummaryPrompt || "（隐藏剧透设定）" : entry.summaryL0,
        visibility: entry.visibility,
        redacted,
        matchReason: reason,
        recentProgressions: redacted
          ? []
          : entry.progressions.filter((p) => p.chapterOrder <= boundaryOrder).slice(-5)
      })),
      matchedThreads,
      verbatimSpans,
      blastRadius
    };
  }

  computeBlastRadius(
    scope: ProjectBranch,
    sourceChapterId: string,
    explicitTerms?: readonly string[] | undefined,
    includeDraftOverlay = true,
    options?: {
      readonly filterChapterOrder?: number | undefined;
      readonly maxHits?: number | undefined;
    }
  ): ChapterBlastRadiusResult {
    this.ensureIndexed(scope, includeDraftOverlay);
    const catalog = this.#store.listChapterCatalog(scope);
    const sourceEntry = catalog.find((c) => c.chapterId === sourceChapterId);
    const sourceOrder = sourceEntry?.narrativeOrder ?? 1;

    const sourceDigest = this.#store.getChapterDigest?.(
      scope,
      sourceChapterId,
      includeDraftOverlay ? undefined : "CANON"
    );
    const wikiEntries = this.#wiki.listEntriesLite({ ...scope, includeDraftOverlay });
    const entryById = new Map(wikiEntries.map((e) => [e.id, e]));

    const sourceChunks =
      this.#store.listChapterParagraphChunks?.(scope, {
        minChapterOrder: sourceOrder,
        maxChapterOrder: sourceOrder,
        includeDraftOverlay
      }) ?? [];

    const trackedEntityCounts = new Map<string, number>();
    for (const id of sourceDigest?.mentionedWikiIds ?? []) {
      trackedEntityCounts.set(id, (trackedEntityCounts.get(id) ?? 0) + 2);
    }
    for (const chunk of sourceChunks) {
      for (const id of chunk.entityIds) {
        trackedEntityCounts.set(id, (trackedEntityCounts.get(id) ?? 0) + 1);
      }
    }

    const trackedTerms = Array.from(
      new Set((explicitTerms ?? []).map((t) => t.trim()).filter((t) => t.length >= 2))
    );
    const trackedEntityIds = new Set(trackedEntityCounts.keys());
    const trackedWikiTitles = Array.from(trackedEntityIds)
      .map((id) => entryById.get(id)?.title)
      .filter((t): t is string => Boolean(t));

    const downstreamChunks =
      this.#store.listChapterParagraphChunks?.(scope, {
        minChapterOrder: sourceOrder + 1,
        includeDraftOverlay
      }) ?? [];

    const candidates: Array<ChapterBlastRadiusHit & { weight: number }> = [];
    for (const chunk of downstreamChunks) {
      const matchedTerms = trackedTerms.filter((t) => chunk.text.includes(t));
      const matchedEntityIds = chunk.entityIds.filter((id) => trackedEntityIds.has(id));
      if (matchedTerms.length === 0 && matchedEntityIds.length === 0) continue;

      const entityTitles = matchedEntityIds
        .map((id) => entryById.get(id)?.title)
        .filter((t): t is string => Boolean(t));
      const relation = matchedTerms.length > 0 ? "TERM_MATCH" : "ENTITY_REFERENCE";
      const weight = matchedTerms.length * 5 + matchedEntityIds.length;
      const highlightTerms = matchedTerms.length > 0 ? matchedTerms : entityTitles;

      candidates.push({
        chapterId: chunk.chapterId,
        chapterOrder: chunk.chapterOrder,
        chapterTitle: chunk.chapterTitle,
        paragraphIndex: chunk.paragraphIndex,
        citationLabel: `Ch${chunk.chapterOrder}#P${chunk.paragraphIndex}`,
        authorityTier: chunk.authorityTier,
        snippet: clipAroundMatch(chunk.text, highlightTerms, 200),
        matchedTerms: highlightTerms.slice(0, 5),
        matchedEntityIds,
        relation,
        weight
      });
    }

    // Aggregate full-book per-chapter impacts BEFORE slicing hits
    const impactByChapter = new Map<
      string,
      {
        chapterId: string;
        chapterOrder: number;
        chapterTitle: string;
        hitCount: number;
        maxWeight: number;
        termCounts: Map<string, number>;
      }
    >();
    for (const c of candidates) {
      let bucket = impactByChapter.get(c.chapterId);
      if (!bucket) {
        bucket = {
          chapterId: c.chapterId,
          chapterOrder: c.chapterOrder,
          chapterTitle: c.chapterTitle,
          hitCount: 0,
          maxWeight: 0,
          termCounts: new Map()
        };
        impactByChapter.set(c.chapterId, bucket);
      }
      bucket.hitCount += 1;
      if (c.weight > bucket.maxWeight) bucket.maxWeight = c.weight;
      for (const term of c.matchedTerms) {
        bucket.termCounts.set(term, (bucket.termCounts.get(term) ?? 0) + 1);
      }
    }

    const chapterImpacts: ChapterBlastSummaryItem[] = Array.from(impactByChapter.values())
      .sort((a, b) => a.chapterOrder - b.chapterOrder)
      .map((item) => ({
        chapterId: item.chapterId,
        chapterOrder: item.chapterOrder,
        chapterTitle: item.chapterTitle,
        hitCount: item.hitCount,
        maxWeight: item.maxWeight,
        topMatchedTerms: Array.from(item.termCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([term]) => term)
      }));

    const filteredCandidates =
      options?.filterChapterOrder !== undefined
        ? candidates.filter((c) => c.chapterOrder === options.filterChapterOrder)
        : candidates;
    filteredCandidates.sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.chapterOrder - b.chapterOrder;
    });

    const maxHits = Math.max(1, Math.min(options?.maxHits ?? 40, 100));
    const hits: ChapterBlastRadiusHit[] = filteredCandidates
      .slice(0, maxHits)
      .map(({ weight: _w, ...hit }) => hit);

    return {
      sourceChapterId,
      sourceChapterOrder: sourceOrder,
      trackedTerms,
      trackedWikiTitles,
      affectedChaptersCount: chapterImpacts.length,
      chapterImpacts,
      hits
    };
  }

  getParagraphContext(
    scope: ProjectBranch,
    query: NovelGraphParagraphContextQuery
  ): NovelGraphParagraphContextResult {
    const includeDraft = query.includeDraftOverlay ?? true;
    this.ensureIndexed(scope, includeDraft);
    const catalog = this.#store.listChapterCatalog(scope);
    const chapter = catalog.find((c) => c.chapterId === query.chapterId);
    const chapterOrder = chapter?.narrativeOrder ?? 1;
    const chapterTitle = chapter?.title ?? `第${chapterOrder}章`;
    const windowSize = Math.max(0, Math.min(query.window ?? 3, 12));
    const minP = Math.max(1, query.paragraphIndex - windowSize);
    const maxP = query.paragraphIndex + windowSize;

    const chunks =
      this.#store.listChapterParagraphChunks?.(scope, {
        minChapterOrder: chapterOrder,
        maxChapterOrder: chapterOrder,
        includeDraftOverlay: includeDraft
      }) ?? [];

    const allowedEntityIds = new Set(
      this.#wiki
        .listEntriesLite({ ...scope, includeDraftOverlay: includeDraft })
        .filter((e) => (includeDraft || e.authorityTier === "CANON") && !isSpoilerEntry(e, chapterOrder, query.revealSpoilers ?? false))
        .map((e) => e.id)
    );

    const paragraphs = chunks
      .filter(
        (c) =>
          c.chapterId === query.chapterId &&
          c.paragraphIndex >= minP &&
          c.paragraphIndex <= maxP
      )
      .sort((a, b) => a.paragraphIndex - b.paragraphIndex)
      .map((c) => ({
        ...c,
        entityIds: c.entityIds.filter((eid) => allowedEntityIds.has(eid))
      }));

    return {
      chapterId: query.chapterId,
      chapterOrder,
      chapterTitle: paragraphs[0]?.chapterTitle || chapterTitle,
      targetParagraphIndex: query.paragraphIndex,
      paragraphs
    };
  }
}
