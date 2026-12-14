import type {
  ChapterOpenLoopItem,
  ChapterRecord,
  LiveCharacterLifeStatus,
  LiveNarrativeStateSnapshot,
  NarrativeStatePatch,
  PlanRevision,
  ResolvedOpenLoopRecord,
  StoryLedgerChapterSummary,
  StoryProgressLedger,
  TemporalWikiEntry,
  WikiAuthorityTier,
  WikiCategory,
  WikiVisibility,
} from '@narrative-os/studio/http'
import { WIKI_CATEGORIES } from '@narrative-os/studio/http'

export interface VerbatimQuoteRecord {
  readonly speaker: string
  readonly quote: string
  readonly chapterOrder: number
  readonly sceneNumber?: number
  readonly contextTag?: string
}

export interface ChapterWikiEntityRef {
  readonly id: string
  readonly title: string
  readonly category: WikiCategory
  readonly authorityTier: WikiAuthorityTier
  readonly visibility: WikiVisibility
  readonly redacted?: boolean
}

export interface ChapterWikiStateChange {
  readonly kind: string
  readonly subject: string
  readonly value: string
  readonly displayText: string
  readonly note?: string
}

export interface ChapterWikiCard {
  readonly chapterId: string
  readonly chapterOrder: number
  readonly title: string
  readonly volumeId: string
  readonly lifecycleState: string
  readonly authorityTier: WikiAuthorityTier
  readonly isStale: boolean
  readonly wordCount: number
  readonly summaryL0: string
  readonly digestL1?: string
  readonly cliffhanger?: string
  readonly plannedGoal?: string
  readonly mentionedEntities: readonly ChapterWikiEntityRef[]
  readonly stateChanges: readonly ChapterWikiStateChange[]
  readonly verbatimQuotes: readonly VerbatimQuoteRecord[]
  readonly openedLoops: readonly ChapterOpenLoopItem[]
  readonly resolvedLoops: readonly string[]
  readonly resolvedLoopIds?: readonly string[]
}

export type VolumeStateChangeCategory =
  | 'REALM'
  | 'LIFE_STATUS'
  | 'LOCATION'
  | 'ITEM'
  | 'FIXTURE'
  | 'RELATION'
  | 'DEADLINE'
  | 'ENTITY_STATE'

export interface VolumeStateChangeItem {
  readonly category: VolumeStateChangeCategory
  readonly subject: string
  readonly before?: string
  readonly after: string
  readonly chapterOrder: number
  readonly displayText: string
}

export interface VolumeWikiOverview {
  readonly volumeId: string
  readonly volumeNumber: number
  readonly title: string
  readonly isFallbackVolume: boolean
  readonly plannedTheme?: string
  readonly plannedEntryCondition?: string
  readonly plannedExitCondition?: string
  readonly plannedMilestones: readonly string[]
  readonly startChapterOrder: number
  readonly endChapterOrder: number
  readonly chapterCount: number
  readonly writtenChapterCount: number
  readonly canonChapterCount: number
  readonly totalWordCount: number
  readonly actualSummary: string
  readonly newlyIntroducedEntries: readonly ChapterWikiEntityRef[]
  readonly stateChanges: readonly VolumeStateChangeItem[]
  readonly openedLoopCount: number
  readonly resolvedLoopCount: number
  readonly carriedOutLoops: readonly ChapterOpenLoopItem[]
  readonly resolvedLoopsInVolume: readonly ResolvedOpenLoopRecord[]
  readonly chapters: readonly ChapterWikiCard[]
}

export interface BookWikiEntityOverviewItem {
  readonly id: string
  readonly title: string
  readonly aliases: readonly string[]
  readonly category: WikiCategory
  readonly summaryL0: string
  readonly authorityTier: WikiAuthorityTier
  readonly visibility: WikiVisibility
  readonly redacted: boolean
  readonly firstSeenChapterOrder?: number
  readonly mentionCount: number
  readonly latestProgressionSummary?: string
  readonly latestProgressionChapterOrder?: number
  readonly lifeStatus?: LiveCharacterLifeStatus
  readonly currentLocation?: string
  readonly currentRealm?: string
}

export interface BookWikiOverviewStats {
  readonly volumeCount: number
  readonly totalChapters: number
  readonly visibleChapters: number
  readonly writtenChapters: number
  readonly canonChapters: number
  readonly totalWordCount: number
  readonly wikiEntryCount: number
  readonly activeOpenLoopCount: number
  readonly resolvedOpenLoopCount: number
  readonly currentStoryDate?: string
}

export interface BookWikiOverview {
  readonly projectId: string
  readonly branchId: string
  readonly bookTitle: string
  readonly premise?: string
  readonly theme?: string
  readonly boundaryChapterId: string
  readonly boundaryChapterOrder: number
  readonly maxChapterOrder: number
  readonly includeDraftOverlay: boolean
  readonly revealSpoilers: boolean
  readonly stats: BookWikiOverviewStats
  readonly liveState: LiveNarrativeStateSnapshot
  readonly entitiesByCategory: Readonly<Record<WikiCategory, readonly BookWikiEntityOverviewItem[]>>
  readonly activeOpenLoops: readonly ChapterOpenLoopItem[]
  readonly resolvedOpenLoops: readonly ResolvedOpenLoopRecord[]
  readonly volumes: readonly VolumeWikiOverview[]
}

export function formatStatePatchToChinese(patch: NarrativeStatePatch): string {
  const noteSuffix = patch.note ? `（${patch.note}）` : ''
  switch (patch.kind) {
    case 'LOCATION':
      return `位置：${patch.subject} → ${patch.value}${noteSuffix}`
    case 'LIFE_STATUS': {
      const statusMap: Record<string, string> = {
        ALIVE: '存活',
        INJURED: '受伤',
        DEAD: '死亡',
        MISSING: '失踪',
        UNKNOWN: '去向不明',
      }
      return `生死状态：${patch.subject} → ${statusMap[patch.value] ?? patch.value}${noteSuffix}`
    }
    case 'ITEM_OWNER':
      return `物品归属：${patch.subject} → ${patch.value} 持有${noteSuffix}`
    case 'ITEM_STATE':
      return `物品状态：${patch.subject} → ${patch.value}${noteSuffix}`
    case 'CHARACTER_ATTR':
      return `${patch.attrKey || '状态'}：${patch.subject} → ${patch.value}${noteSuffix}`
    case 'ENTITY_STATE':
      return `规则/异常状态：${patch.subject} → ${patch.value}${noteSuffix}`
    case 'RELATION_DEBT':
      return `人物关系：${patch.subject}${patch.target ? ` 与 ${patch.target}` : ''} → ${patch.value}${noteSuffix}`
    case 'DEADLINE':
      return `时间期限：${patch.subject}（${patch.value}）${noteSuffix}`
    case 'TIMELINE':
      return `故事时间：${patch.value}${noteSuffix}`
    case 'INJURY_OR_RESOURCE':
      return `伤势/资源：${patch.subject} → ${patch.value}${noteSuffix}`
    default:
      return `${patch.subject}：${patch.value}${noteSuffix}`
  }
}

function mapPatchCategory(patch: NarrativeStatePatch): VolumeStateChangeCategory {
  switch (patch.kind) {
    case 'LIFE_STATUS':
      return 'LIFE_STATUS'
    case 'LOCATION':
      return 'LOCATION'
    case 'ITEM_OWNER':
    case 'ITEM_STATE':
      return 'ITEM'
    case 'RELATION_DEBT':
      return 'RELATION'
    case 'DEADLINE':
      return 'DEADLINE'
    case 'ENTITY_STATE':
      return 'ENTITY_STATE'
    case 'CHARACTER_ATTR':
      return patch.attrKey && /境界|修为|等阶|实力/.test(patch.attrKey) ? 'REALM' : 'REALM'
    default:
      return 'FIXTURE'
  }
}

/**
 * Client-side fallback composer for BookWikiOverview when Runtime doesn't yet expose
 * BOOK_WIKI_OVERVIEW_GET (or before backend dist sync completes).
 */
export function buildClientFallbackBookWikiOverview(input: {
  projectId: string
  branchId: string
  bookTitle: string
  ledger: StoryProgressLedger
  entries: readonly TemporalWikiEntry[]
  plan: PlanRevision | null
  chapters: readonly ChapterRecord[]
  boundaryChapterOrder?: number
  includeDraftOverlay: boolean
  revealSpoilers: boolean
}): BookWikiOverview {
  const { projectId, branchId, ledger, entries, plan, chapters, includeDraftOverlay, revealSpoilers } = input
  const allSummaries: readonly StoryLedgerChapterSummary[] = ledger.allChapters ?? []
  const maxChapterOrder = Math.max(
    1,
    ...allSummaries.map((c) => c.chapterOrder),
    ...chapters.map((c) => c.narrativeOrder)
  )
  const boundaryOrder = Math.min(maxChapterOrder, Math.max(1, input.boundaryChapterOrder ?? maxChapterOrder))
  const visibleSummaries = allSummaries
    .filter((c) => c.chapterOrder <= boundaryOrder)
    .sort((a, b) => a.chapterOrder - b.chapterOrder)

  const entryMap = new Map<string, TemporalWikiEntry>(entries.map((e) => [e.id, e]))
  const liveState: LiveNarrativeStateSnapshot = ledger.liveState ?? {
    locationsByPlace: {},
    characterStates: [],
    itemOwners: [],
    resources: [],
  }

  // First-seen & mention count per entry up to boundary
  const firstSeen = new Map<string, number>()
  const mentionCounts = new Map<string, number>()
  for (const ch of visibleSummaries) {
    for (const id of ch.mentionedWikiIds ?? []) {
      if (!firstSeen.has(id)) firstSeen.set(id, ch.chapterOrder)
      mentionCounts.set(id, (mentionCounts.get(id) ?? 0) + 1)
    }
  }
  for (const entry of entries) {
    for (const prog of entry.progressions ?? []) {
      if (prog.chapterOrder > boundaryOrder) continue
      const prev = firstSeen.get(entry.id)
      if (prev === undefined || prog.chapterOrder < prev) {
        firstSeen.set(entry.id, prog.chapterOrder)
      }
    }
  }

  const isRedacted = (entry: TemporalWikiEntry): boolean =>
    !revealSpoilers &&
    entry.visibility === 'SPOILER_HIDDEN' &&
    entry.revealChapterOrder !== undefined &&
    entry.revealChapterOrder > boundaryOrder

  const toEntityRef = (entry: TemporalWikiEntry): ChapterWikiEntityRef => {
    const redacted = isRedacted(entry)
    return {
      id: entry.id,
      title: redacted ? '【未揭晓秘密】' : entry.title,
      category: entry.category,
      authorityTier: entry.authorityTier,
      visibility: entry.visibility,
      ...(redacted ? { redacted: true } : {}),
    }
  }

  // Entities grouped by category
  const entitiesByCategory: Record<WikiCategory, BookWikiEntityOverviewItem[]> = {
    CHARACTER: [],
    WORLD_RULE: [],
    LOCATION_FACTION: [],
    SECRET_FORESHADOW: [],
  }
  for (const entry of entries) {
    if (!includeDraftOverlay && entry.authorityTier !== 'CANON') continue
    const redacted = isRedacted(entry)
    const visibleProgs = (entry.progressions ?? [])
      .filter((p) => p.chapterOrder <= boundaryOrder && (includeDraftOverlay || p.authorityTier === 'CANON'))
      .sort((a, b) => b.chapterOrder - a.chapterOrder)
    const latestProg = visibleProgs[0]
    const charState = liveState.characterStates.find(
      (cs) => cs.wikiEntryId === entry.id || cs.name === entry.title
    )
    const realmAttr = (liveState.characterAttrs ?? []).find(
      (a) => a.character === entry.title && /境界|修为|等阶|实力/.test(a.attrKey)
    )
    const cat = WIKI_CATEGORIES.includes(entry.category) ? entry.category : 'WORLD_RULE'
    entitiesByCategory[cat].push({
      id: entry.id,
      title: redacted ? '【未揭晓秘密】' : entry.title,
      aliases: redacted ? [] : entry.aliases,
      category: cat,
      summaryL0: redacted ? entry.safeSummaryPrompt || '剧情推进至后续章节后自动揭晓' : entry.summaryL0,
      authorityTier: entry.authorityTier,
      visibility: entry.visibility,
      redacted,
      ...(firstSeen.get(entry.id) !== undefined ? { firstSeenChapterOrder: firstSeen.get(entry.id) } : {}),
      mentionCount: mentionCounts.get(entry.id) ?? 0,
      ...(latestProg && !redacted
        ? {
            latestProgressionSummary: latestProg.summary,
            latestProgressionChapterOrder: latestProg.chapterOrder,
          }
        : {}),
      ...(charState?.status ? { lifeStatus: charState.status } : {}),
      ...(charState?.location ? { currentLocation: charState.location } : {}),
      ...(realmAttr?.value ? { currentRealm: realmAttr.value } : {}),
    })
  }

  // Volume definitions (fallback to "默认第一卷")
  const rawVolumes = [...(plan?.volumeContracts ?? [])].sort((a, b) => a.volumeNumber - b.volumeNumber)
  const volumeBuckets: Array<{
    volumeId: string
    volumeNumber: number
    title: string
    isFallbackVolume: boolean
    plannedTheme?: string
    plannedEntryCondition?: string
    plannedExitCondition?: string
    plannedMilestones: readonly string[]
    startChapterOrder: number
    endChapterOrder: number
    chapters: StoryLedgerChapterSummary[]
  }> = rawVolumes.length > 0
    ? rawVolumes.map((v) => ({
        volumeId: v.id,
        volumeNumber: v.volumeNumber,
        title: v.title || `第 ${v.volumeNumber} 卷`,
        isFallbackVolume: false,
        plannedTheme: v.theme || undefined,
        plannedEntryCondition: v.entryCondition || undefined,
        plannedExitCondition: v.exitCondition || undefined,
        plannedMilestones: v.milestones ?? [],
        startChapterOrder: v.targetChapterRange?.start ?? 1,
        endChapterOrder: v.targetChapterRange?.end ?? maxChapterOrder,
        chapters: [],
      }))
    : [
        {
          volumeId: 'default-vol-1',
          volumeNumber: 1,
          title: '默认第一卷',
          isFallbackVolume: true,
          plannedMilestones: [],
          startChapterOrder: 1,
          endChapterOrder: maxChapterOrder,
          chapters: [],
        },
      ]

  const overflowChapters: StoryLedgerChapterSummary[] = []
  for (const ch of visibleSummaries) {
    const matched = volumeBuckets.find(
      (vb) => ch.chapterOrder >= vb.startChapterOrder && ch.chapterOrder <= vb.endChapterOrder
    )
    if (matched) matched.chapters.push(ch)
    else overflowChapters.push(ch)
  }
  if (overflowChapters.length > 0) {
    if (volumeBuckets.length === 1 && volumeBuckets[0]!.isFallbackVolume) {
      volumeBuckets[0]!.chapters.push(...overflowChapters)
    } else {
      const start = Math.min(...overflowChapters.map((c) => c.chapterOrder))
      const end = Math.max(...overflowChapters.map((c) => c.chapterOrder))
      volumeBuckets.push({
        volumeId: 'unassigned-vol',
        volumeNumber: volumeBuckets.length + 1,
        title: '未分卷章节',
        isFallbackVolume: true,
        plannedMilestones: [],
        startChapterOrder: start,
        endChapterOrder: end,
        chapters: overflowChapters,
      })
    }
  }

  const allActiveLoops = ledger.activeOpenLoopItems ?? []
  const allResolvedLoops = ledger.resolvedOpenLoopItems ?? []

  const volumes: VolumeWikiOverview[] = volumeBuckets
    .filter((vb) => vb.chapters.length > 0 || !vb.isFallbackVolume)
    .map((vb) => {
      const chCards: ChapterWikiCard[] = vb.chapters.map((ch) => {
        const mentioned: ChapterWikiEntityRef[] = (ch.mentionedWikiIds ?? [])
          .map((id) => entryMap.get(id))
          .filter((e): e is TemporalWikiEntry => Boolean(e))
          .map(toEntityRef)
        const stateChanges: ChapterWikiStateChange[] = (ch.statePatches ?? []).map((p) => ({
          kind: p.kind,
          subject: p.subject,
          value: p.value,
          displayText: formatStatePatchToChinese(p),
          ...(p.note ? { note: p.note } : {}),
        }))
        return {
          chapterId: ch.chapterId,
          chapterOrder: ch.chapterOrder,
          title: ch.title,
          volumeId: vb.volumeId,
          lifecycleState: ch.lifecycleState,
          authorityTier: ch.authorityTier,
          isStale: ch.isStale,
          wordCount: ch.wordCount ?? 0,
          summaryL0: ch.summaryL0 || '',
          ...(ch.digestL1 ? { digestL1: ch.digestL1 } : {}),
          ...(ch.cliffhanger ? { cliffhanger: ch.cliffhanger } : {}),
          ...(ch.plannedGoal ? { plannedGoal: ch.plannedGoal } : {}),
          mentionedEntities: mentioned,
          stateChanges,
          verbatimQuotes: [],
          openedLoops: ch.openLoopItems ?? [],
          resolvedLoops: ch.resolvedLoops ?? [],
          ...(ch.resolvedLoopIds ? { resolvedLoopIds: ch.resolvedLoopIds } : {}),
        }
      })

      const actualStart = chCards.length ? Math.min(...chCards.map((c) => c.chapterOrder)) : vb.startChapterOrder
      const actualEnd = chCards.length ? Math.max(...chCards.map((c) => c.chapterOrder)) : vb.endChapterOrder

      const newlyIntroducedEntries: ChapterWikiEntityRef[] = entries
        .filter((e) => {
          const fs = firstSeen.get(e.id)
          return fs !== undefined && fs >= actualStart && fs <= actualEnd
        })
        .map(toEntityRef)

      const volStateChanges: VolumeStateChangeItem[] = []
      for (const ch of vb.chapters) {
        for (const p of ch.statePatches ?? []) {
          volStateChanges.push({
            category: mapPatchCategory(p),
            subject: p.subject,
            after: p.value,
            chapterOrder: ch.chapterOrder,
            displayText: formatStatePatchToChinese(p),
          })
        }
      }

      const resolvedInVol = allResolvedLoops.filter(
        (r) => r.resolvedChapterOrder >= actualStart && r.resolvedChapterOrder <= actualEnd
      )
      const carriedOut = allActiveLoops.filter((l) => l.openedChapterOrder <= actualEnd)
      const openedCount = chCards.reduce((sum, c) => sum + c.openedLoops.length, 0)
      const summaryLines = chCards
        .map((c) => c.summaryL0)
        .filter(Boolean)
        .slice(0, 6)
      const actualSummary = summaryLines.length
        ? summaryLines.join('；')
        : '本卷尚无已提炼的章节梗概，写作保存并收尾后将自动汇总。'

      return {
        volumeId: vb.volumeId,
        volumeNumber: vb.volumeNumber,
        title: vb.title,
        isFallbackVolume: vb.isFallbackVolume,
        ...(vb.plannedTheme ? { plannedTheme: vb.plannedTheme } : {}),
        ...(vb.plannedEntryCondition ? { plannedEntryCondition: vb.plannedEntryCondition } : {}),
        ...(vb.plannedExitCondition ? { plannedExitCondition: vb.plannedExitCondition } : {}),
        plannedMilestones: vb.plannedMilestones,
        startChapterOrder: actualStart,
        endChapterOrder: actualEnd,
        chapterCount: chCards.length,
        writtenChapterCount: chCards.filter((c) => c.wordCount > 0 || Boolean(c.summaryL0)).length,
        canonChapterCount: chCards.filter((c) => c.authorityTier === 'CANON').length,
        totalWordCount: chCards.reduce((sum, c) => sum + c.wordCount, 0),
        actualSummary,
        newlyIntroducedEntries,
        stateChanges: volStateChanges.slice(0, 24),
        openedLoopCount: openedCount,
        resolvedLoopCount: resolvedInVol.length,
        carriedOutLoops: carriedOut,
        resolvedLoopsInVolume: resolvedInVol,
        chapters: chCards,
      }
    })

  const totalWordCount = visibleSummaries.reduce((sum, c) => sum + (c.wordCount ?? 0), 0)
  const boundaryChapter = visibleSummaries[visibleSummaries.length - 1]

  return {
    projectId,
    branchId,
    bookTitle: input.bookTitle || plan?.bookContract?.title || projectId,
    ...(plan?.bookContract?.premise ? { premise: plan.bookContract.premise } : {}),
    ...(plan?.bookContract?.theme ? { theme: plan.bookContract.theme } : {}),
    boundaryChapterId: boundaryChapter?.chapterId ?? ledger.boundaryChapterId ?? '',
    boundaryChapterOrder: boundaryOrder,
    maxChapterOrder,
    includeDraftOverlay,
    revealSpoilers,
    stats: {
      volumeCount: volumes.length,
      totalChapters: Math.max(allSummaries.length, chapters.length),
      visibleChapters: visibleSummaries.length,
      writtenChapters: visibleSummaries.filter((c) => (c.wordCount ?? 0) > 0 || Boolean(c.summaryL0)).length,
      canonChapters: visibleSummaries.filter((c) => c.authorityTier === 'CANON').length,
      totalWordCount,
      wikiEntryCount: Object.values(entitiesByCategory).reduce((s, list) => s + list.length, 0),
      activeOpenLoopCount: allActiveLoops.length,
      resolvedOpenLoopCount: allResolvedLoops.length,
      ...(liveState.timeline?.currentDate ? { currentStoryDate: liveState.timeline.currentDate } : {}),
    },
    liveState,
    entitiesByCategory,
    activeOpenLoops: allActiveLoops,
    resolvedOpenLoops: allResolvedLoops,
    volumes,
  }
}
