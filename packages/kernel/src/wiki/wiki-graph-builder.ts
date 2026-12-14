import { createHash } from "node:crypto";
import type {
  ChapterDigestRecord,
  LiveCharacterLifeStatus,
  LiveNarrativeStateSnapshot,
  TemporalWikiEntry,
  WikiGraphEdge,
  WikiGraphNode,
  WikiRelationGraphQuery,
  WikiRelationGraphResult,
  WikiThreadPage
} from "@narrative-os/contracts";

export interface ThreadStalenessResult {
  readonly isStale: boolean;
  readonly staleChapterCount: number;
  readonly currentFingerprint: string;
}

export function computeThreadSourceFingerprint(
  thread: Pick<WikiThreadPage, "linkedWikiIds" | "chapterRangeStart" | "chapterRangeEnd" | "updatedAt">,
  digests: readonly ChapterDigestRecord[],
  entries: readonly TemporalWikiEntry[]
): { fingerprint: string; relevantDigests: readonly ChapterDigestRecord[]; staleChapterCount: number } {
  const linkedSet = new Set(thread.linkedWikiIds);
  const rangedDigests = digests.filter((d) => {
    if (thread.chapterRangeStart !== undefined && d.chapterOrder < thread.chapterRangeStart) return false;
    if (thread.chapterRangeEnd !== undefined && d.chapterOrder > thread.chapterRangeEnd) return false;
    return true;
  });

  // Deduplicate by chapterId preferring DRAFT over CANON when both exist in list
  const byChapter = new Map<string, ChapterDigestRecord>();
  for (const d of rangedDigests) {
    const prev = byChapter.get(d.chapterId);
    if (!prev || d.authorityTier === "DRAFT") {
      byChapter.set(d.chapterId, d);
    }
  }

  const relevantDigests = Array.from(byChapter.values())
    .filter((d) => {
      if (linkedSet.size === 0) return true;
      return d.mentionedWikiIds.some((id) => linkedSet.has(id));
    })
    .sort((a, b) => a.chapterOrder - b.chapterOrder);

  const relevantEntries = entries
    .filter((e) => linkedSet.size === 0 || linkedSet.has(e.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  const hash = createHash("sha256");
  for (const d of relevantDigests) {
    hash.update(`${d.chapterId}:${d.authorityTier}:${d.contentHash}:${d.updatedAt}\n`);
  }
  for (const e of relevantEntries) {
    hash.update(`wiki:${e.id}:${e.updatedAt}:${e.progressions.length}\n`);
  }
  const fingerprint = hash.digest("hex").slice(0, 16);

  const staleChapterCount = relevantDigests.filter((d) => d.updatedAt > thread.updatedAt).length;
  return { fingerprint, relevantDigests, staleChapterCount };
}

export function computeThreadStaleness(
  thread: Pick<WikiThreadPage, "linkedWikiIds" | "chapterRangeStart" | "chapterRangeEnd" | "compiledSourceHash" | "compiledActualMarkdown" | "updatedAt">,
  digests: readonly ChapterDigestRecord[],
  entries: readonly TemporalWikiEntry[]
): ThreadStalenessResult {
  const { fingerprint, relevantDigests, staleChapterCount } = computeThreadSourceFingerprint(thread, digests, entries);
  const hasCompiled = Boolean(thread.compiledSourceHash) && thread.compiledActualMarkdown.trim().length > 0;
  if (!hasCompiled) {
    return {
      isStale: relevantDigests.length > 0,
      staleChapterCount: relevantDigests.length,
      currentFingerprint: fingerprint
    };
  }
  const changed = thread.compiledSourceHash !== fingerprint;
  return {
    isStale: changed,
    staleChapterCount: changed ? Math.max(1, staleChapterCount) : 0,
    currentFingerprint: fingerprint
  };
}

export function buildWikiRelationGraph(
  entries: readonly TemporalWikiEntry[],
  digests: readonly ChapterDigestRecord[],
  threads: readonly WikiThreadPage[],
  query: WikiRelationGraphQuery,
  liveState?: LiveNarrativeStateSnapshot
): WikiRelationGraphResult {
  const includeDraftOverlay = query.includeDraftOverlay ?? true;
  const filteredEntries = entries.filter((entry) => {
    if (!includeDraftOverlay && entry.authorityTier !== "CANON") return false;
    if (query.category && entry.category !== query.category) return false;
    return true;
  });

  const entryIds = new Set(filteredEntries.map((e) => e.id));

  // Count mentions across filtered digests
  const rangedDigests = digests.filter((d) => {
    if (!includeDraftOverlay && d.authorityTier !== "CANON") return false;
    if (query.chapterOrderMin !== undefined && d.chapterOrder < query.chapterOrderMin) return false;
    if (query.chapterOrderMax !== undefined && d.chapterOrder > query.chapterOrderMax) return false;
    return true;
  });

  // Keep latest effective digest per chapterId
  const digestByChapter = new Map<string, ChapterDigestRecord>();
  for (const d of rangedDigests) {
    const prev = digestByChapter.get(d.chapterId);
    if (!prev || (includeDraftOverlay && d.authorityTier === "DRAFT")) {
      digestByChapter.set(d.chapterId, d);
    }
  }
  const activeDigests = Array.from(digestByChapter.values());

  const mentionCounts = new Map<string, number>();
  const firstSeenOrders = new Map<string, number>();
  for (const d of activeDigests) {
    for (const wid of d.mentionedWikiIds) {
      mentionCounts.set(wid, (mentionCounts.get(wid) ?? 0) + 1);
      const prevFirst = firstSeenOrders.get(wid);
      if (prevFirst === undefined || d.chapterOrder < prevFirst) {
        firstSeenOrders.set(wid, d.chapterOrder);
      }
    }
  }

  const boundaryMax = query.chapterOrderMax ?? Number.POSITIVE_INFINITY;
  const revealSpoilers = query.revealSpoilers === true;
  const unredactedEntries = revealSpoilers
    ? filteredEntries
    : filteredEntries.filter(
        (entry) =>
          entry.visibility !== "SPOILER_HIDDEN" ||
          (entry.revealChapterOrder !== undefined && entry.revealChapterOrder <= boundaryMax)
      );
  const unredactedIds = new Set(unredactedEntries.map((e) => e.id));

  const charStateById = new Map<string, { status: LiveCharacterLifeStatus; location?: string | undefined }>();
  const charStateByName = new Map<string, { status: LiveCharacterLifeStatus; location?: string | undefined }>();
  for (const cs of liveState?.characterStates ?? []) {
    const info = { status: cs.status, ...(cs.location ? { location: cs.location } : {}) };
    if (cs.wikiEntryId) charStateById.set(cs.wikiEntryId, info);
    charStateByName.set(cs.name.trim().toLowerCase(), info);
  }

  const nodes: WikiGraphNode[] = filteredEntries.map((entry) => {
    const redactedAtBoundary = !unredactedIds.has(entry.id);
    const firstSeenChapterOrder = redactedAtBoundary ? undefined : firstSeenOrders.get(entry.id);
    const matchedState =
      !redactedAtBoundary && entry.category === "CHARACTER"
        ? charStateById.get(entry.id) ??
          charStateByName.get(entry.title.trim().toLowerCase()) ??
          entry.aliases.map((a) => charStateByName.get(a.trim().toLowerCase())).find(Boolean)
        : undefined;

    return {
      id: entry.id,
      kind: "WIKI_ENTRY",
      category: entry.category,
      title: redactedAtBoundary ? "[未揭示设定]" : entry.title,
      summaryL0: redactedAtBoundary ? entry.safeSummaryPrompt || "（防剧透隐藏词条）" : entry.summaryL0,
      authorityTier: entry.authorityTier,
      visibility: entry.visibility,
      mentionCount: redactedAtBoundary ? 0 : mentionCounts.get(entry.id) ?? 0,
      ...(firstSeenChapterOrder !== undefined ? { firstSeenChapterOrder } : {}),
      ...(redactedAtBoundary ? { redactedAtBoundary } : {}),
      ...(matchedState ? { lifeStatus: matchedState.status } : {}),
      ...(matchedState?.location ? { currentLocation: matchedState.location } : {})
    };
  });

  // Map normalized title & alias -> entry.id across unredactedEntries only
  const titleToId = new Map<string, string>();
  for (const e of unredactedEntries) {
    titleToId.set(e.title.trim().toLowerCase(), e.id);
    for (const alias of e.aliases) {
      const na = alias.trim().toLowerCase();
      if (na && !titleToId.has(na)) titleToId.set(na, e.id);
    }
  }

  const edges: WikiGraphEdge[] = [];
  const wikilinkSeen = new Set<string>();
  const semanticSeen = new Set<string>();
  let wikilinkEdgeCount = 0;
  let semanticEdgeCount = 0;

  const inferPolarity = (text: string): "FRIENDLY" | "HOSTILE" | "NEUTRAL" => {
    if (/(?:敌|仇|杀|忌惮|压制|打压|算计|追杀|反目|冲突|欠债|债主|威胁|防备|HOSTILE|ENEMY|DEBT)/i.test(text)) {
      return "HOSTILE";
    }
    if (/(?:师|徒|父|母|兄|弟|姐|妹|友|盟|合作|旧交|信任|护|爱|恋|亲|引路|FRIENDLY|ALLY)/i.test(text)) {
      return "FRIENDLY";
    }
    return "NEUTRAL";
  };

  const pushSemanticEdge = (params: {
    sourceId: string;
    targetId: string;
    kind: "SEMANTIC_RELATION" | "POSSESSION" | "LOCATION" | "AFFILIATION";
    label: string;
    relationType?: string;
    polarity?: "FRIENDLY" | "HOSTILE" | "NEUTRAL";
    source: "LIVE_STATE" | "WIKI_EXPLICIT";
    weight?: number;
  }) => {
    if (!params.sourceId || !params.targetId || params.sourceId === params.targetId) return;
    if (!unredactedIds.has(params.sourceId) || !unredactedIds.has(params.targetId)) return;
    const cleanLabel = params.label.trim().slice(0, 24) || "关联";
    const dedupKey = `${params.sourceId}->${params.targetId}:${params.kind}:${cleanLabel}`;
    if (semanticSeen.has(dedupKey)) return;
    semanticSeen.add(dedupKey);
    semanticEdgeCount += 1;
    edges.push({
      id: `sem:${dedupKey}`,
      sourceId: params.sourceId,
      targetId: params.targetId,
      kind: params.kind,
      weight: params.weight ?? 3,
      label: cleanLabel,
      relationType: params.relationType ?? cleanLabel,
      polarity: params.polarity ?? inferPolarity(cleanLabel),
      directed: true,
      source: params.source
    });
  };

  const LIVE_REL_LABEL_MAP: Record<string, string> = {
    DEBT: "债务往来",
    ALLY: "同盟协作",
    HOSTILE: "敌对冲突",
    WITNESS: "目击见证",
    OTHER: "剧情关联"
  };

  // 1. Project real directed semantic relations from LiveNarrativeStateSnapshot
  for (const rel of liveState?.relations ?? []) {
    if (!rel.active) continue;
    const srcId = titleToId.get(rel.from.trim().toLowerCase());
    const dstId = titleToId.get(rel.to.trim().toLowerCase());
    if (!srcId || !dstId) continue;
    const relTypeStr = String(rel.relationType);
    const label = rel.value?.trim() || LIVE_REL_LABEL_MAP[relTypeStr] || relTypeStr;
    const kind =
      relTypeStr === "OWNERSHIP"
        ? "POSSESSION"
        : relTypeStr === "AFFILIATION"
          ? "AFFILIATION"
          : "SEMANTIC_RELATION";
    pushSemanticEdge({
      sourceId: srcId,
      targetId: dstId,
      kind,
      label,
      relationType: relTypeStr,
      polarity:
        rel.relationType === "ALLY"
          ? "FRIENDLY"
          : rel.relationType === "HOSTILE"
            ? "HOSTILE"
            : inferPolarity(`${relTypeStr} ${label}`),
      source: "LIVE_STATE",
      weight: 4
    });
  }

  for (const own of liveState?.itemOwners ?? []) {
    const ownerId = titleToId.get(own.owner.trim().toLowerCase());
    const itemId = own.wikiEntryId ?? titleToId.get(own.item.trim().toLowerCase());
    if (!ownerId || !itemId) continue;
    pushSemanticEdge({
      sourceId: ownerId,
      targetId: itemId,
      kind: "POSSESSION",
      label: own.note?.trim() ? `持有（${own.note.trim().slice(0, 12)}）` : "持有",
      relationType: "POSSESSION",
      polarity: "NEUTRAL",
      source: "LIVE_STATE",
      weight: 3
    });
  }

  for (const cs of liveState?.characterStates ?? []) {
    if (!cs.location?.trim()) continue;
    const charId = cs.wikiEntryId ?? titleToId.get(cs.name.trim().toLowerCase());
    const locId = titleToId.get(cs.location.trim().toLowerCase());
    if (!charId || !locId) continue;
    pushSemanticEdge({
      sourceId: charId,
      targetId: locId,
      kind: "LOCATION",
      label: "位于",
      relationType: "LOCATION",
      polarity: "NEUTRAL",
      source: "LIVE_STATE",
      weight: 3
    });
  }

  // 2. Parse explicit semantic relation lines in Wiki entry Markdown:
  //    e.g. "- 关系：[[赵师兄]]｜领路师兄" / "- 持有：[[测灵尺]]" / "- 隶属：[[青石宗]]" / "- 位于：[[荒药园]]"
  const explicitRelLineRe = /^\s*[-*•]?\s*(关系|持有|拥有|隶属|所属|位于|所在|常驻|敌对|合作|关联)\s*[:：]\s*\[\[([^\]|]+?)(?:\|[^\]]+)?\]\](?:\s*[|｜\-—:：（(]\s*([^)\n）]{1,28})[)）]?)?/gm;
  for (const entry of unredactedEntries) {
    const body = entry.contentMarkdown || "";
    let m: RegExpExecArray | null;
    while ((m = explicitRelLineRe.exec(body)) !== null) {
      const verb = m[1]!.trim();
      const targetTitle = m[2]!.trim();
      const detail = m[3]?.trim();
      const targetId = titleToId.get(targetTitle.toLowerCase());
      if (!targetId) continue;
      const kind: "SEMANTIC_RELATION" | "POSSESSION" | "LOCATION" | "AFFILIATION" =
        verb === "持有" || verb === "拥有"
          ? "POSSESSION"
          : verb === "隶属" || verb === "所属"
            ? "AFFILIATION"
            : verb === "位于" || verb === "所在" || verb === "常驻"
              ? "LOCATION"
              : "SEMANTIC_RELATION";
      const label = detail || (verb === "关系" || verb === "关联" ? "相关" : verb);
      pushSemanticEdge({
        sourceId: entry.id,
        targetId,
        kind,
        label,
        relationType: label,
        polarity: inferPolarity(`${verb} ${label}`),
        source: "WIKI_EXPLICIT",
        weight: 4
      });
    }
  }

  for (const entry of unredactedEntries) {
    for (const targetTitle of entry.outboundLinks) {
      const targetId = titleToId.get(targetTitle.trim().toLowerCase());
      if (!targetId || targetId === entry.id || !unredactedIds.has(targetId)) continue;
      const key = `${entry.id}->${targetId}`;
      if (wikilinkSeen.has(key)) continue;
      wikilinkSeen.add(key);
      wikilinkEdgeCount += 1;
      edges.push({
        id: `wl:${key}`,
        sourceId: entry.id,
        targetId,
        kind: "WIKILINK",
        weight: 2,
        label: "[[链接]]",
        directed: true,
        source: "WIKI_EXPLICIT"
      });
    }
  }

  // Co-occurrence edges from chapter digests
  const coCounts = new Map<string, number>();
  for (const d of activeDigests) {
    const ids = Array.from(new Set(d.mentionedWikiIds.filter((id) => unredactedIds.has(id)))).sort();
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = `${ids[i]}<->${ids[j]}`;
        coCounts.set(key, (coCounts.get(key) ?? 0) + 1);
      }
    }
  }

  let coOccurrenceEdgeCount = 0;
  for (const [pairKey, count] of coCounts.entries()) {
    const [leftId, rightId] = pairKey.split("<->");
    if (!leftId || !rightId) continue;
    coOccurrenceEdgeCount += 1;
    edges.push({
      id: `co:${pairKey}`,
      sourceId: leftId,
      targetId: rightId,
      kind: "CO_OCCURRENCE",
      weight: count,
      label: `同场 ${count} 章`,
      directed: false,
      source: "CO_OCCURRENCE"
    });
  }

  // Thread nodes (shown when no narrow category filter hides context threads)
  let threadCount = 0;
  const includeDraft = query.includeDraftOverlay !== false;
  if (!query.category) {
    for (const t of threads) {
      if (!revealSpoilers && t.chapterRangeStart !== undefined && t.chapterRangeStart > boundaryMax) {
        continue;
      }
      const visibleCitations = t.citations.filter(
        (c) => c.chapterOrder <= boundaryMax && (includeDraft || c.authorityTier === "CANON")
      );
      const threadNodeId = `thread:${t.id}`;
      threadCount += 1;
      nodes.push({
        id: threadNodeId,
        kind: "THREAD_PAGE",
        category: "THREAD",
        title: t.title,
        summaryL0: revealSpoilers
          ? (includeDraft || visibleCitations.length > 0 || t.citations.length === 0
              ? t.summaryL0
              : "（草稿专题，仅含未入典引文）")
          : (visibleCitations[0]?.quote || "（已写线索专题，未来规划已按章界隐藏）"),
        authorityTier: "CANON",
        visibility: "PUBLIC",
        mentionCount: visibleCitations.length
      });
      for (const wid of t.linkedWikiIds) {
        if (!unredactedIds.has(wid)) continue;
        edges.push({
          id: `th:${t.id}->${wid}`,
          sourceId: threadNodeId,
          targetId: wid,
          kind: "THREAD_LINK",
          weight: 1,
          label: "线索关联"
        });
      }
    }
  }

  return {
    nodes,
    edges,
    stats: {
      wikiCount: filteredEntries.length,
      threadCount,
      semanticEdgeCount,
      wikilinkEdgeCount,
      coOccurrenceEdgeCount
    }
  };
}
