import type { DesignDomain } from "./workspace-design.js";
import type { ProjectBranch } from "./index.js";

export const WIKI_CATEGORIES = [
  "CHARACTER",
  "WORLD_RULE",
  "LOCATION_FACTION",
  "SECRET_FORESHADOW"
] as const;

export type WikiCategory = (typeof WIKI_CATEGORIES)[number];

export const WIKI_CATEGORY_LABELS: Readonly<Record<WikiCategory, string>> = {
  CHARACTER: "人物角色",
  WORLD_RULE: "世界与规则",
  LOCATION_FACTION: "地点与势力",
  SECRET_FORESHADOW: "伏笔与秘密"
};

export const WIKI_VISIBILITIES = ["PUBLIC", "SPOILER_HIDDEN"] as const;
export type WikiVisibility = (typeof WIKI_VISIBILITIES)[number];

export const WIKI_AUTHORITY_TIERS = ["DRAFT", "CANON"] as const;
export type WikiAuthorityTier = (typeof WIKI_AUTHORITY_TIERS)[number];

export const CHAPTER_LIFECYCLE_STATES = [
  "PLANNED",
  "DRAFTING",
  "WORKING_COMPLETE",
  "CANON_LOCKED",
  "NEEDS_RECONCILE"
] as const;

export type ChapterLifecycleState = (typeof CHAPTER_LIFECYCLE_STATES)[number];

export function mapDesignDomainToWikiCategory(domain: DesignDomain | string): WikiCategory {
  switch (domain) {
    case "CHARACTER":
    case "CHARACTER_CARD":
    case "RELATIONSHIP":
      return "CHARACTER";
    case "LOCATION":
    case "LOCATION_CARD":
    case "FACTION_ORGANIZATION":
    case "FACTION_CARD":
      return "LOCATION_FACTION";
    case "SECRET":
    case "SECRET_REVEAL":
    case "CONFLICT_POLICY":
    case "RETCON_POLICY":
      return "SECRET_FORESHADOW";
    case "WORLD":
    case "WORLD_RULE":
    case "POWER_MAGIC_SYSTEM":
    case "CULTURE_SOCIETY":
    case "ITEM":
    case "CUSTOM":
    default:
      return "WORLD_RULE";
  }
}

export type WikiProgressionOrigin = "AUTHOR" | "CONSOLIDATION" | "LEGACY_UNKNOWN";
export type WikiProvenanceStatus = "VERIFIED" | "UNVERIFIED_LEGACY";

export interface WikiProgressionEntry {
  readonly id: string;
  readonly entryId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly authorityTier: WikiAuthorityTier;
  readonly summary: string;
  readonly evidenceQuote?: string | undefined;
  readonly sourceHash?: string | undefined;
  readonly origin?: WikiProgressionOrigin | undefined;
  readonly provenanceStatus?: WikiProvenanceStatus | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface WikiBacklinkRef {
  readonly sourceType: "WIKI" | "CHAPTER";
  readonly sourceId: string;
  readonly sourceTitle: string;
  readonly chapterOrder?: number | undefined;
  readonly linkText: string;
}

export interface TemporalWikiEntry {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly category: WikiCategory;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly summaryL0: string;
  readonly contentMarkdown: string;
  readonly visibility: WikiVisibility;
  readonly revealChapterOrder?: number | undefined;
  readonly safeSummaryPrompt?: string | undefined;
  readonly authorityTier: WikiAuthorityTier;
  readonly linkedDesignArtifactId?: string | undefined;
  readonly entityId?: string | undefined;
  readonly outboundLinks: readonly string[];
  readonly backlinks?: readonly WikiBacklinkRef[] | undefined;
  readonly progressions: readonly WikiProgressionEntry[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface UpsertWikiProgressionInput {
  readonly id?: string | undefined;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly authorityTier?: WikiAuthorityTier | undefined;
  readonly summary: string;
  readonly evidenceQuote?: string | undefined;
  readonly sourceHash?: string | undefined;
  readonly origin?: WikiProgressionOrigin | undefined;
}

export interface UpsertTemporalWikiEntryInput {
  readonly id?: string | undefined;
  readonly projectId: string;
  readonly branchId: string;
  readonly category: WikiCategory;
  readonly title: string;
  readonly aliases?: readonly string[] | undefined;
  readonly summaryL0?: string | undefined;
  readonly contentMarkdown: string;
  /** Optional author/critic-only truth (e.g. 8-field anomaly mechanism card); hidden from WRITER prose output. */
  readonly authorOnlyTruth?: string | undefined;
  readonly visibility?: WikiVisibility | undefined;
  readonly revealChapterOrder?: number | undefined;
  readonly safeSummaryPrompt?: string | undefined;
  readonly authorityTier?: WikiAuthorityTier | undefined;
  readonly linkedDesignArtifactId?: string | undefined;
  readonly entityId?: string | undefined;
  readonly progressions?: readonly UpsertWikiProgressionInput[] | undefined;
  /** Defaults to true: blocks PUBLIC entries that leak SPOILER_HIDDEN terms or meta-labels. */
  readonly strictLint?: boolean | undefined;
}

export type WikiLintIssueCode =
  | "SPOILER_LEAK_IN_PUBLIC"
  | "META_LABEL_IN_PUBLIC"
  | "MISSING_SHORT_TRIGGER_ALIAS";

export interface WikiLintIssue {
  readonly code: WikiLintIssueCode;
  readonly severity: "ERROR" | "WARNING";
  readonly message: string;
  readonly matchedTerm?: string | undefined;
  readonly suggestedAliases?: readonly string[] | undefined;
}

export interface WikiLintResult {
  readonly ok: boolean;
  readonly issues: readonly WikiLintIssue[];
  readonly suggestedAliases: readonly string[];
}

export interface ListTemporalWikiQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly category?: WikiCategory | undefined;
  readonly authorityTier?: WikiAuthorityTier | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly searchText?: string | undefined;
  readonly revealSpoilers?: boolean | undefined;
  readonly boundaryChapterOrder?: number | undefined;
}

export interface ChapterOpenLoopItem {
  readonly id: string;
  readonly text: string;
  readonly openedChapterOrder: number;
  readonly priority?: "HIGH" | "NORMAL" | undefined;
}

export const NARRATIVE_STATE_PATCH_KINDS = [
  "LOCATION",
  "LIFE_STATUS",
  "ITEM_OWNER",
  "INJURY_OR_RESOURCE",
  "TIMELINE",
  "CHARACTER_ATTR",
  "ENTITY_STATE",
  "RELATION_DEBT",
  "ITEM_STATE",
  "DEADLINE",
  "VERBATIM_QUOTE"
] as const;
export type NarrativeStatePatchKind = (typeof NARRATIVE_STATE_PATCH_KINDS)[number];

export interface NarrativeStatePatch {
  readonly kind: NarrativeStatePatchKind;
  readonly subject: string;
  readonly value: string;
  readonly attrKey?: string | undefined;
  readonly target?: string | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
  readonly note?: string | undefined;
  readonly evidenceQuote?: string | undefined;
  readonly source?: "LLM" | "MANUAL" | "DETERMINISTIC" | undefined;
}

export type LiveCharacterLifeStatus = "ALIVE" | "INJURED" | "DEAD" | "MISSING" | "UNKNOWN";
export type LiveEntityLifecycleStatus = "UNCONTAINED" | "CONTAINED_ACTIVE" | "DISABLED" | "DESTROYED" | "UNKNOWN";
export type LiveItemLifecycleStatus = "HELD" | "STORED" | "CONSUMED" | "DESTROYED";
export type LiveRelationType = "DEBT" | "ALLY" | "HOSTILE" | "WITNESS" | "OTHER";

export interface LiveTimelineSnapshot {
  readonly currentDate: string;
  readonly dayIndex?: number | undefined;
  readonly timeOfDay?: string | undefined;
  readonly updatedChapterOrder: number;
  readonly history: readonly {
    readonly chapterOrder: number;
    readonly dateText: string;
    readonly dayIndex?: number | undefined;
  }[];
}

export interface LiveCharacterAttrState {
  readonly character: string;
  readonly attrKey: string;
  readonly value: string;
  readonly note?: string | undefined;
  readonly updatedChapterOrder: number;
}

export interface LiveEntityStateRecord {
  readonly entity: string;
  readonly status: LiveEntityLifecycleStatus;
  readonly triggerSummary?: string | undefined;
  readonly conditionNote?: string | undefined;
  readonly firstRecordedChapterOrder: number;
  readonly firstRecordedDayIndex?: number | undefined;
  readonly updatedChapterOrder: number;
}

export interface LiveDirectedRelationRecord {
  readonly from: string;
  readonly to: string;
  readonly relationType: LiveRelationType;
  readonly value: string;
  readonly active: boolean;
  readonly note?: string | undefined;
  readonly updatedChapterOrder: number;
}

export interface LiveItemStateRecord {
  readonly item: string;
  readonly canonicalKey: string;
  readonly status: LiveItemLifecycleStatus;
  readonly owner?: string | undefined;
  readonly material?: string | undefined;
  readonly container?: string | undefined;
  readonly location?: string | undefined;
  readonly quantity?: string | undefined;
  readonly note?: string | undefined;
  readonly updatedChapterOrder: number;
}

export interface LiveStateAnomalyRecord {
  readonly code: string;
  readonly severity: "P0" | "P1";
  readonly chapterOrder: number;
  readonly subject: string;
  readonly message: string;
}

export interface ResolvedOpenLoopRecord {
  readonly id: string;
  readonly text: string;
  readonly priority?: "HIGH" | "NORMAL" | undefined;
  readonly openedChapterOrder: number;
  readonly resolvedChapterOrder: number;
  readonly resolvedByText?: string | undefined;
}

export interface ActiveDeadlineRecord {
  readonly id: string;
  readonly description: string;
  readonly deadlineText: string;
  readonly deadlineDayIndex?: number | undefined;
  readonly deadlineTimeOfDay?: string | undefined;
  readonly createdChapterOrder: number;
  readonly createdSceneNumber?: number | undefined;
  readonly status: "ACTIVE" | "RESOLVED" | "EXPIRED_UNHANDLED";
  readonly resolutionNote?: string | undefined;
}

export interface VerbatimQuoteRecord {
  readonly speaker: string;
  readonly quote: string;
  readonly chapterOrder: number;
  readonly sceneNumber?: number | undefined;
  readonly contextTag?: string | undefined;
}

export interface SceneNarrativeContinuation {
  /** When true, the next event directly continues this scene (no weather/time/costume restart). */
  readonly isContinuousScene: boolean;
  readonly alreadyIntroducedCharacters?: readonly string[] | undefined;
  readonly alreadyEstablishedSetting?: string | undefined;
  readonly alreadyExplainedRules?: readonly string[] | undefined;
  /** Open dynamic physical states that must stay honored (e.g. broken gate, opened lid crack, cold furnace). */
  readonly openPhysicalStates?: readonly string[] | undefined;
}

export interface SceneExitSnapshot {
  readonly chapterOrder: number;
  readonly sceneNumber: number;
  readonly sceneTitle: string;
  readonly exitTime: string;
  readonly exitDayIndex?: number | undefined;
  readonly exitLocationsByCharacter: Readonly<Record<string, string>>;
  readonly departedFromLocation?: Readonly<Record<string, string>> | undefined;
  readonly exitOngoingAction: string;
  readonly propAppearances?: Readonly<Record<string, string>> | undefined;
  readonly activeDeadlines: readonly ActiveDeadlineRecord[];
  readonly keyVerbatimQuotes: readonly VerbatimQuoteRecord[];
  readonly tailText: string;
  readonly narrativeContinuation?: SceneNarrativeContinuation | undefined;
}

export interface LiveNarrativeStateSnapshot {
  readonly locationsByPlace: Readonly<Record<string, readonly string[]>>;
  readonly characterStates: readonly {
    readonly name: string;
    readonly status: LiveCharacterLifeStatus;
    readonly location?: string | undefined;
    readonly note?: string | undefined;
    readonly wikiEntryId?: string | undefined;
    readonly updatedChapterOrder: number;
  }[];
  readonly itemOwners: readonly {
    readonly item: string;
    readonly owner: string;
    readonly note?: string | undefined;
    readonly wikiEntryId?: string | undefined;
    readonly updatedChapterOrder: number;
  }[];
  readonly resources: readonly {
    readonly label: string;
    readonly value: string;
    readonly updatedChapterOrder: number;
  }[];
  readonly timeline?: LiveTimelineSnapshot | undefined;
  readonly characterAttrs?: readonly LiveCharacterAttrState[] | undefined;
  readonly entityStates?: readonly LiveEntityStateRecord[] | undefined;
  readonly relations?: readonly LiveDirectedRelationRecord[] | undefined;
  readonly itemStates?: readonly LiveItemStateRecord[] | undefined;
  readonly activeDeadlines?: readonly ActiveDeadlineRecord[] | undefined;
  readonly stateAnomalies?: readonly LiveStateAnomalyRecord[] | undefined;
  readonly verbatimQuotes?: readonly VerbatimQuoteRecord[] | undefined;
}

export interface ChapterDigestRecord {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly lifecycleState: ChapterLifecycleState;
  readonly summaryL0: string;
  readonly digestL1: string;
  readonly cliffhanger?: string | undefined;
  readonly openLoops: readonly string[];
  readonly openLoopItems?: readonly ChapterOpenLoopItem[] | undefined;
  readonly resolvedLoops: readonly string[];
  readonly resolvedLoopIds?: readonly string[] | undefined;
  readonly statePatches?: readonly NarrativeStatePatch[] | undefined;
  readonly manualStateOverrides?: readonly NarrativeStatePatch[] | undefined;
  readonly mentionedWikiIds: readonly string[];
  readonly contentHash: string;
  readonly revisionId?: string | undefined;
  readonly provenanceStatus?: WikiProvenanceStatus | undefined;
  readonly updatedAt: number;
}

export interface SaveChapterDigestInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly lifecycleState: ChapterLifecycleState;
  readonly summaryL0: string;
  readonly digestL1: string;
  readonly cliffhanger?: string | undefined;
  readonly openLoops?: readonly string[] | undefined;
  readonly openLoopItems?: readonly ChapterOpenLoopItem[] | undefined;
  readonly resolvedLoops?: readonly string[] | undefined;
  readonly resolvedLoopIds?: readonly string[] | undefined;
  readonly statePatches?: readonly NarrativeStatePatch[] | undefined;
  readonly manualStateOverrides?: readonly NarrativeStatePatch[] | undefined;
  readonly mentionedWikiIds?: readonly string[] | undefined;
  readonly contentHash: string;
  readonly revisionId?: string | undefined;
}

export interface StoryLedgerChapterSummary {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly title: string;
  readonly lifecycleState: ChapterLifecycleState;
  readonly authorityTier: WikiAuthorityTier;
  readonly isStale: boolean;
  readonly summaryL0: string;
  readonly digestL1?: string | undefined;
  readonly cliffhanger?: string | undefined;
  readonly openLoops: readonly string[];
  readonly openLoopItems?: readonly ChapterOpenLoopItem[] | undefined;
  readonly resolvedLoops: readonly string[];
  readonly resolvedLoopIds?: readonly string[] | undefined;
  readonly statePatches?: readonly NarrativeStatePatch[] | undefined;
  readonly plannedGoal?: string | undefined;
  readonly plannedStoppingPoint?: string | undefined;
  readonly mentionedWikiIds: readonly string[];
  readonly contentHash?: string | undefined;
  readonly wordCount?: number | undefined;
}

export interface PendingReviewOpenLoopOverride {
  readonly projectId: string;
  readonly branchId: string;
  readonly loopId: string;
  readonly effectiveChapterOrder: number;
  readonly resolvedChapterOrder?: number | undefined;
  readonly status: OpenLoopOverrideStatus;
  readonly sourceEventId: string;
  readonly note?: string | undefined;
  readonly reason: string;
}

export interface StoryProgressLedger {
  readonly projectId: string;
  readonly branchId: string;
  readonly boundaryChapterId: string;
  readonly boundaryChapterOrder: number;
  readonly includeDraftOverlay: boolean;
  readonly canonChapters: readonly StoryLedgerChapterSummary[];
  readonly draftOverlayChapters: readonly StoryLedgerChapterSummary[];
  readonly currentChapter: StoryLedgerChapterSummary | null;
  readonly futureChapters: readonly StoryLedgerChapterSummary[];
  readonly allChapters: readonly StoryLedgerChapterSummary[];
  readonly activeOpenLoops: readonly string[];
  readonly activeOpenLoopItems?: readonly ChapterOpenLoopItem[] | undefined;
  readonly resolvedOpenLoopItems?: readonly ResolvedOpenLoopRecord[] | undefined;
  readonly supersededOpenLoopItems?: readonly SupersededOpenLoopRecord[] | undefined;
  readonly pendingReviewOverrides?: readonly PendingReviewOpenLoopOverride[] | undefined;
  readonly liveState?: LiveNarrativeStateSnapshot | undefined;
  readonly wikiIndexL0: readonly {
    readonly id: string;
    readonly category: WikiCategory;
    readonly title: string;
    readonly summaryL0: string;
    readonly visibility: WikiVisibility;
    readonly authorityTier: WikiAuthorityTier;
  }[];
}

export interface WikiTriggerPreviewRequest {
  readonly projectId: string;
  readonly branchId: string;
  readonly boundaryChapterOrder: number;
  readonly scanText?: string | undefined;
  readonly extraScanTexts?: readonly string[] | undefined;
  readonly pinnedWikiIds?: readonly string[] | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly tokenBudget?: number | undefined;
  readonly maxRecursionHops?: number | undefined;
  readonly revealSpoilers?: boolean | undefined;
  /** When true (ARCHITECT/RESEARCHER/CRITIC), include AUTHOR_ONLY truth blocks inside PUBLIC entries. */
  readonly includeAuthorOnlyTruth?: boolean | undefined;
}

export type WikiTriggerReason =
  | "PINNED"
  | "KEYWORD_EXACT"
  | "ALIAS_MATCH"
  | "DERIVED_TITLE_TOKEN"
  | "WIKILINK_RECURSIVE"
  | "SPOILER_REDACTED";

export interface TriggeredWikiItem {
  readonly entry: TemporalWikiEntry;
  readonly triggerReason: WikiTriggerReason;
  readonly matchedKeyword?: string | undefined;
  readonly hop: number;
  readonly redacted: boolean;
  readonly visibleProgressions: readonly WikiProgressionEntry[];
  readonly renderedMarkdown: string;
  readonly estimatedTokens: number;
}

export interface WikiTriggerPreviewResult {
  readonly boundaryChapterOrder: number;
  readonly includeDraftOverlay: boolean;
  readonly tokenBudget: number;
  readonly usedTokens: number;
  readonly triggered: readonly TriggeredWikiItem[];
  readonly omittedIds: readonly string[];
}

export interface ExtractedWikiDelta {
  readonly entryId?: string | undefined;
  readonly title: string;
  readonly category: WikiCategory;
  readonly progressionSummary: string;
  readonly evidenceQuote?: string | undefined;
  readonly matchedExisting: boolean;
  readonly conflictsWithExisting?: boolean | undefined;
  readonly conflictReason?: string | undefined;
}

export interface WikiProgressionConflict {
  readonly entryId: string;
  readonly title: string;
  readonly existingSummary: string;
  readonly proposedSummary: string;
  readonly conflictReason: string;
  readonly evidenceQuote?: string | undefined;
}

export interface SkippedWikiProgression {
  readonly entryId?: string | undefined;
  readonly title: string;
  readonly summary: string;
  readonly reason: string;
}

export interface ChapterConsolidationResult {
  readonly digest: ChapterDigestRecord;
  readonly appliedProgressions: readonly WikiProgressionEntry[];
  readonly suggestedNewEntries: readonly ExtractedWikiDelta[];
  readonly skippedProgressions?: readonly SkippedWikiProgression[] | undefined;
  readonly detectedConflicts?: readonly WikiProgressionConflict[] | undefined;
  readonly createdProposals?: readonly WikiEntityProposal[] | undefined;
  readonly verbatimQuotes?: readonly VerbatimQuoteRecord[] | undefined;
  readonly usedLlm: boolean;
  readonly promotedToCanon: boolean;
}

// --- Wave 7: Novel DeepWiki Thread Pages & Relation Graph ---

export const WIKI_COMPILER_LENSES = ["STORY_STATE", "CRAFT_DISSECTION"] as const;
export type WikiCompilerLens = (typeof WIKI_COMPILER_LENSES)[number];

export const WIKI_THREAD_ORIGINS = ["AI_DISCOVERED", "AUTHOR_CUSTOM", "PI_PROMOTED"] as const;
export type WikiThreadOrigin = (typeof WIKI_THREAD_ORIGINS)[number];

export interface WikiThreadCitation {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly quote: string;
  readonly authorityTier: WikiAuthorityTier;
}

export interface WikiThreadPage {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly lens: WikiCompilerLens;
  readonly title: string;
  readonly summaryL0: string;
  readonly focusPrompt: string;
  readonly linkedWikiIds: readonly string[];
  readonly chapterRangeStart?: number | undefined;
  readonly chapterRangeEnd?: number | undefined;
  readonly authorNotes: string;
  readonly plannedBlueprintMarkdown: string;
  readonly compiledActualMarkdown: string;
  readonly mermaidDiagram?: string | undefined;
  readonly citations: readonly WikiThreadCitation[];
  readonly compiledSourceHash: string;
  readonly isStale: boolean;
  readonly staleChapterCount: number;
  readonly origin: WikiThreadOrigin;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface UpsertWikiThreadPageInput {
  readonly id?: string | undefined;
  readonly projectId: string;
  readonly branchId: string;
  readonly lens?: WikiCompilerLens | undefined;
  readonly title: string;
  readonly summaryL0?: string | undefined;
  readonly focusPrompt: string;
  readonly linkedWikiIds?: readonly string[] | undefined;
  readonly chapterRangeStart?: number | undefined;
  readonly chapterRangeEnd?: number | undefined;
  readonly authorNotes?: string | undefined;
  readonly plannedBlueprintMarkdown?: string | undefined;
  readonly compiledActualMarkdown?: string | undefined;
  readonly mermaidDiagram?: string | undefined;
  readonly citations?: readonly WikiThreadCitation[] | undefined;
  readonly compiledSourceHash?: string | undefined;
  readonly origin?: WikiThreadOrigin | undefined;
}

export interface ListWikiThreadPagesQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly lens?: WikiCompilerLens | undefined;
}

export interface WikiThreadDiscoveryProposal {
  readonly title: string;
  readonly summaryL0: string;
  readonly focusPrompt: string;
  readonly linkedWikiIds: readonly string[];
  readonly plannedBlueprintMarkdown: string;
}

export interface WikiGraphNode {
  readonly id: string;
  readonly kind: "WIKI_ENTRY" | "THREAD_PAGE";
  readonly category: WikiCategory | "THREAD";
  readonly title: string;
  readonly summaryL0: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly visibility: WikiVisibility;
  readonly mentionCount: number;
  readonly firstSeenChapterOrder?: number | undefined;
  readonly redactedAtBoundary?: boolean | undefined;
  readonly lifeStatus?: LiveCharacterLifeStatus | undefined;
  readonly currentLocation?: string | undefined;
}

export type WikiGraphEdgeKind =
  | "SEMANTIC_RELATION"
  | "POSSESSION"
  | "LOCATION"
  | "AFFILIATION"
  | "WIKILINK"
  | "CO_OCCURRENCE"
  | "THREAD_LINK";

export interface WikiGraphEdge {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: WikiGraphEdgeKind;
  readonly weight: number;
  readonly label?: string | undefined;
  readonly relationType?: string | undefined;
  readonly polarity?: "FRIENDLY" | "HOSTILE" | "NEUTRAL" | undefined;
  readonly directed?: boolean | undefined;
  readonly source?: "LIVE_STATE" | "WIKI_EXPLICIT" | "CO_OCCURRENCE" | undefined;
}

export interface WikiRelationGraphQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly category?: WikiCategory | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly chapterOrderMin?: number | undefined;
  readonly chapterOrderMax?: number | undefined;
  readonly includeBoundaryState?: boolean | undefined;
  readonly revealSpoilers?: boolean | undefined;
}

export interface WikiRelationGraphResult {
  readonly nodes: readonly WikiGraphNode[];
  readonly edges: readonly WikiGraphEdge[];
  readonly stats: {
    readonly wikiCount: number;
    readonly threadCount: number;
    readonly semanticEdgeCount?: number | undefined;
    readonly wikilinkEdgeCount: number;
    readonly coOccurrenceEdgeCount: number;
  };
}

// --- Wave 8: NovelGraph Fusion (Paragraph Chunks + CodeGraph-style Explore + Blast Radius) ---

export interface ChapterParagraphChunk {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly contentHash: string;
  readonly text: string;
  readonly entityIds: readonly string[];
  readonly updatedAt: number;
}

export interface SaveChapterParagraphChunkInput {
  readonly paragraphIndex: number;
  readonly text: string;
  readonly entityIds: readonly string[];
}

export interface NovelGraphExploreQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly query: string;
  readonly boundaryChapterId?: string | undefined;
  readonly boundaryChapterOrder?: number | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly revealSpoilers?: boolean | undefined;
  readonly maxParagraphs?: number | undefined;
  readonly maxWikiEntries?: number | undefined;
  readonly includeBlastRadius?: boolean | undefined;
  readonly role?: string | undefined;
}

export interface NovelGraphVerbatimSpan {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly citationLabel: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly text: string;
  readonly matchedTerms: readonly string[];
  readonly entityIds: readonly string[];
  readonly score: number;
}

export interface ChapterBlastRadiusHit {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly paragraphIndex: number;
  readonly citationLabel: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly snippet: string;
  readonly matchedTerms: readonly string[];
  readonly matchedEntityIds: readonly string[];
  readonly relation: "ENTITY_REFERENCE" | "TERM_MATCH" | "OPEN_LOOP_CARRY";
}

export interface ChapterBlastSummaryItem {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly hitCount: number;
  readonly maxWeight: number;
  readonly topMatchedTerms: readonly string[];
}

export interface ChapterBlastRadiusResult {
  readonly sourceChapterId: string;
  readonly sourceChapterOrder: number;
  readonly trackedTerms: readonly string[];
  readonly trackedWikiTitles: readonly string[];
  readonly affectedChaptersCount: number;
  readonly chapterImpacts?: readonly ChapterBlastSummaryItem[] | undefined;
  readonly hits: readonly ChapterBlastRadiusHit[];
}

export interface NovelGraphParagraphContextQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly paragraphIndex: number;
  readonly window?: number | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly revealSpoilers?: boolean | undefined;
}

export interface NovelGraphParagraphContextResult {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly targetParagraphIndex: number;
  readonly paragraphs: readonly ChapterParagraphChunk[];
}

export interface NovelGraphExploreResult {
  readonly query: string;
  readonly boundaryChapterOrder: number;
  readonly includeDraftOverlay: boolean;
  readonly liveState: LiveNarrativeStateSnapshot;
  readonly activeOpenLoopItems: readonly ChapterOpenLoopItem[];
  readonly matchedWikiEntries: readonly {
    readonly id: string;
    readonly title: string;
    readonly category: WikiCategory;
    readonly summaryL0: string;
    readonly visibility: WikiVisibility;
    readonly redacted: boolean;
    readonly matchReason: string;
    readonly recentProgressions: readonly WikiProgressionEntry[];
  }[];
  readonly matchedThreads: readonly {
    readonly id: string;
    readonly title: string;
    readonly summaryL0: string;
    readonly authorNotes: string;
    readonly isStale: boolean;
  }[];
  readonly verbatimSpans: readonly NovelGraphVerbatimSpan[];
  readonly blastRadius: readonly ChapterBlastRadiusHit[];
}

// --- Wave 9: Entity Proposal Inbox, Hook Ledger Overrides & Rolling Beat Card ---

export const WIKI_PROPOSAL_ENTITY_KINDS = ["PERSON", "LOCATION", "FACTION", "ITEM", "RULE"] as const;
export type WikiProposalEntityKind = (typeof WIKI_PROPOSAL_ENTITY_KINDS)[number];

export const WIKI_PROPOSAL_SIGNIFICANCES = ["MAJOR", "MINOR", "ONE_OFF"] as const;
export type WikiProposalSignificance = (typeof WIKI_PROPOSAL_SIGNIFICANCES)[number];

export const WIKI_PROPOSAL_STATUSES = ["PENDING", "ACCEPTED", "MERGED", "DISMISSED"] as const;
export type WikiProposalStatus = (typeof WIKI_PROPOSAL_STATUSES)[number];

export type WikiProposalEvidenceStatus = "VALID" | "EXPIRED" | "UNVERIFIED";

export interface WikiEntityProposal {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly title: string;
  readonly entityKind: WikiProposalEntityKind;
  readonly significance: WikiProposalSignificance;
  readonly suggestedCategory: WikiCategory;
  readonly summary: string;
  readonly evidenceQuote?: string | undefined;
  readonly sourceChapterId: string;
  readonly sourceChapterOrder: number;
  readonly sourceDraftVersion?: number | undefined;
  readonly sourceContentHash?: string | undefined;
  readonly evidenceStatus?: WikiProposalEvidenceStatus | undefined;
  readonly evidenceId?: string | undefined;
  readonly status: WikiProposalStatus;
  readonly mergedIntoEntryId?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface UpsertWikiProposalInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly title: string;
  readonly entityKind: WikiProposalEntityKind;
  readonly significance: WikiProposalSignificance;
  readonly suggestedCategory: WikiCategory;
  readonly summary: string;
  readonly evidenceQuote?: string | undefined;
  readonly sourceChapterId: string;
  readonly sourceChapterOrder: number;
  readonly sourceDraftVersion?: number | undefined;
  readonly sourceContentHash?: string | undefined;
}

export interface DecideWikiProposalInput {
  readonly proposalId: string;
  readonly action: "ACCEPT" | "MERGE_ALIAS" | "DISMISS";
  readonly scope?: ProjectBranch | undefined;
  readonly category?: WikiCategory | undefined;
  readonly targetEntryId?: string | undefined;
  readonly evidenceId?: string | undefined;
  readonly evidenceChapterId?: string | undefined;
  readonly expectedSourceContentHash?: string | undefined;
}

export type OpenLoopOverrideStatus = "ACTIVE" | "RESOLVED" | "SUPERSEDED";

export interface OpenLoopOverrideRecord {
  readonly projectId: string;
  readonly branchId: string;
  readonly loopId: string;
  readonly status: OpenLoopOverrideStatus;
  readonly effectiveChapterOrder?: number | undefined;
  readonly resolvedChapterOrder?: number | undefined;
  readonly reviewStatus?: "CONFIRMED" | "NEEDS_REVIEW" | undefined;
  readonly note?: string | undefined;
  readonly updatedAt: number;
}

export interface OpenLoopOverrideEventRecord {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly loopId: string;
  readonly effectiveChapterOrder: number;
  readonly seqInChapter: number;
  readonly authorityTier: "AUTHOR" | "DRAFT" | "CANON";
  readonly status: OpenLoopOverrideStatus;
  readonly resolvedChapterOrder?: number | undefined;
  readonly sourceContentHash?: string | undefined;
  readonly reviewStatus?: "CONFIRMED" | "NEEDS_REVIEW" | undefined;
  readonly note?: string | undefined;
  readonly updatedAt: number;
}

export interface SupersededOpenLoopRecord {
  readonly id: string;
  readonly text: string;
  readonly priority?: "HIGH" | "NORMAL" | undefined;
  readonly openedChapterOrder: number;
  readonly note?: string | undefined;
  readonly updatedAt: number;
}

export type ChapterBeatCardStatus = "DRAFT" | "LOCKED";

export interface ChapterBeatCard {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly cardVersion: number;
  readonly status: ChapterBeatCardStatus;
  readonly coreGoal: string;
  readonly beats: readonly string[];
  readonly povChoiceAndEmotion: string;
  readonly mustHonorRules: readonly string[];
  readonly forbiddenSpoilers: readonly string[];
  readonly targetLoopIds: readonly string[];
  readonly updatedAt: number;
}

export interface SaveChapterBeatCardInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly expectedCardVersion?: number | undefined;
  readonly status: ChapterBeatCardStatus;
  readonly coreGoal: string;
  readonly beats: readonly string[];
  readonly povChoiceAndEmotion: string;
  readonly mustHonorRules: readonly string[];
  readonly forbiddenSpoilers: readonly string[];
  readonly targetLoopIds: readonly string[];
}

export interface ChapterDriftFinding {
  readonly severity: "BLOCKING" | "WARNING" | "INFO";
  readonly kind: "BEAT_DRIFT" | "RULE_OMISSION" | "SPOILER_LEAK" | "LOOP_MISSED" | "STATE_CONFLICT";
  readonly title: string;
  readonly detail: string;
  readonly evidenceQuote?: string | undefined;
}

export type DriftVerificationMode = "FULL_LLM" | "TRUNCATED_LLM" | "PARTIAL_KEYWORD_ONLY" | "EMPTY_DRAFT" | "NO_CARD";

export interface ChapterDriftCheckResult {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly hasBeatCard: boolean;
  readonly beatCardStatus?: ChapterBeatCardStatus | undefined;
  readonly aligned: boolean;
  readonly usedLlm: boolean;
  readonly verificationMode: DriftVerificationMode;
  readonly checkedContentHash: string;
  readonly checkedCardVersion: number;
  readonly evaluatedChars: number;
  readonly totalChars: number;
  readonly truncated: boolean;
  readonly summary: string;
  readonly findings: readonly ChapterDriftFinding[];
  readonly checkedAt: number;
}

export interface CommitChapterConsolidationInput {
  readonly scope: ProjectBranch;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly expectedDraftVersion: number;
  readonly expectedContentHash: string;
  readonly expectedAcceptedRevisionId?: string | undefined;
  readonly requestSeq?: number | undefined;
  readonly operationId?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly operationResultJson?: string | undefined;
  readonly suggestedNewEntries?: readonly ExtractedWikiDelta[] | undefined;
  readonly skippedProgressions?: readonly SkippedWikiProgression[] | undefined;
  readonly usedLlm?: boolean | undefined;
  readonly promotedToCanon?: boolean | undefined;
  readonly progressions: readonly {
    readonly entryId: string;
    readonly summary: string;
    readonly evidenceQuote?: string | undefined;
    readonly sourceHash: string;
  }[];
  readonly proposals: readonly UpsertWikiProposalInput[];
  readonly digest: SaveChapterDigestInput;
  readonly chunks: readonly SaveChapterParagraphChunkInput[];
}

export interface CommitCanonConsolidationInput {
  readonly scope: ProjectBranch;
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly expectedAcceptedRevisionId: string;
  readonly expectedContentHash: string;
  readonly requestSeq?: number | undefined;
  readonly operationId?: string | undefined;
  readonly sourceKey?: string | undefined;
  readonly operationResultJson?: string | undefined;
  readonly suggestedNewEntries?: readonly ExtractedWikiDelta[] | undefined;
  readonly skippedProgressions?: readonly SkippedWikiProgression[] | undefined;
  readonly usedLlm?: boolean | undefined;
  readonly promotedToCanon?: boolean | undefined;
  readonly progressions: readonly {
    readonly entryId: string;
    readonly summary: string;
    readonly evidenceQuote?: string | undefined;
    readonly sourceHash: string;
  }[];
  readonly digest: SaveChapterDigestInput;
  readonly chunks: readonly SaveChapterParagraphChunkInput[];
}

export interface ChapterHandoffPreviewResult {
  readonly fromChapterId: string;
  readonly fromChapterOrder: number;
  readonly hasNextChapter: boolean;
  readonly targetChapterId?: string | undefined;
  readonly targetChapterOrder?: number | undefined;
  readonly targetChapterTitle?: string | undefined;
  readonly predecessorChapterId?: string | undefined;
  readonly predecessorChapterOrder?: number | undefined;
  readonly includeDraftOverlay: boolean;
  readonly authorityMode: "CANON_ONLY" | "DRAFT_OVERLAY";
  readonly previousChapterDigest: StoryLedgerChapterSummary | null;
  readonly previousChapterTail: {
    readonly chapterOrder: number;
    readonly chapterTitle: string;
    readonly tailText: string;
    readonly authorityTier: WikiAuthorityTier;
  } | null;
  readonly carriedOpenLoops: readonly ChapterOpenLoopItem[];
  readonly liveState?: LiveNarrativeStateSnapshot | undefined;
  readonly nextBeatCard: ChapterBeatCard | null;
}

// --- Book -> Volume -> Chapter Hierarchical Wiki Overview ---

export type VolumeStateChangeCategory =
  | "REALM"
  | "LIFE_STATUS"
  | "LOCATION"
  | "ITEM"
  | "FIXTURE"
  | "RELATION"
  | "DEADLINE"
  | "ENTITY_STATE";

export interface VolumeStateChangeItem {
  readonly category: VolumeStateChangeCategory;
  readonly subject: string;
  readonly before?: string | undefined;
  readonly after: string;
  readonly chapterOrder: number;
  readonly displayText: string;
}

export interface ChapterWikiEntityRef {
  readonly id: string;
  readonly title: string;
  readonly category: WikiCategory;
  readonly authorityTier: WikiAuthorityTier;
  readonly visibility: WikiVisibility;
  readonly redacted?: boolean | undefined;
}

export interface ChapterWikiStateChange {
  readonly kind: NarrativeStatePatchKind;
  readonly subject: string;
  readonly value: string;
  readonly displayText: string;
  readonly note?: string | undefined;
}

export interface ChapterWikiCard {
  readonly chapterId: string;
  readonly chapterOrder: number;
  readonly title: string;
  readonly volumeId: string;
  readonly lifecycleState: ChapterLifecycleState;
  readonly authorityTier: WikiAuthorityTier;
  readonly isStale: boolean;
  readonly wordCount: number;
  readonly summaryL0: string;
  readonly digestL1?: string | undefined;
  readonly cliffhanger?: string | undefined;
  readonly plannedGoal?: string | undefined;
  readonly mentionedEntities: readonly ChapterWikiEntityRef[];
  readonly stateChanges: readonly ChapterWikiStateChange[];
  readonly verbatimQuotes: readonly VerbatimQuoteRecord[];
  readonly openedLoops: readonly ChapterOpenLoopItem[];
  readonly resolvedLoops: readonly string[];
  readonly resolvedLoopIds?: readonly string[] | undefined;
}

export interface VolumeWikiOverview {
  readonly volumeId: string;
  readonly volumeNumber: number;
  readonly title: string;
  readonly isFallbackVolume: boolean;
  readonly plannedTheme?: string | undefined;
  readonly plannedEntryCondition?: string | undefined;
  readonly plannedExitCondition?: string | undefined;
  readonly plannedMilestones: readonly string[];
  readonly startChapterOrder: number;
  readonly endChapterOrder: number;
  readonly chapterCount: number;
  readonly writtenChapterCount: number;
  readonly canonChapterCount: number;
  readonly totalWordCount: number;
  readonly actualSummary: string;
  readonly newlyIntroducedEntries: readonly ChapterWikiEntityRef[];
  readonly stateChanges: readonly VolumeStateChangeItem[];
  readonly openedLoopCount: number;
  readonly resolvedLoopCount: number;
  readonly carriedOutLoops: readonly ChapterOpenLoopItem[];
  readonly resolvedLoopsInVolume: readonly ResolvedOpenLoopRecord[];
  readonly chapters: readonly ChapterWikiCard[];
}

export interface BookWikiEntityOverviewItem {
  readonly id: string;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly category: WikiCategory;
  readonly summaryL0: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly visibility: WikiVisibility;
  readonly redacted: boolean;
  readonly firstSeenChapterOrder?: number | undefined;
  readonly mentionCount: number;
  readonly latestProgressionSummary?: string | undefined;
  readonly latestProgressionChapterOrder?: number | undefined;
  readonly lifeStatus?: LiveCharacterLifeStatus | undefined;
  readonly currentLocation?: string | undefined;
  readonly currentRealm?: string | undefined;
}

export interface BookWikiOverviewOptions {
  readonly boundaryChapterId?: string | undefined;
  readonly boundaryChapterOrder?: number | undefined;
  readonly includeDraftOverlay?: boolean | undefined;
  readonly revealSpoilers?: boolean | undefined;
}

export interface BookWikiOverview {
  readonly projectId: string;
  readonly branchId: string;
  readonly bookTitle: string;
  readonly premise?: string | undefined;
  readonly theme?: string | undefined;
  readonly boundaryChapterId: string;
  readonly boundaryChapterOrder: number;
  readonly maxChapterOrder: number;
  readonly includeDraftOverlay: boolean;
  readonly revealSpoilers: boolean;
  readonly stats: {
    readonly volumeCount: number;
    readonly totalChapters: number;
    readonly visibleChapters: number;
    readonly writtenChapters: number;
    readonly canonChapters: number;
    readonly totalWordCount: number;
    readonly wikiEntryCount: number;
    readonly activeOpenLoopCount: number;
    readonly resolvedOpenLoopCount: number;
    readonly currentStoryDate?: string | undefined;
  };
  readonly liveState: LiveNarrativeStateSnapshot;
  readonly entitiesByCategory: Readonly<Record<WikiCategory, readonly BookWikiEntityOverviewItem[]>>;
  readonly activeOpenLoops: readonly ChapterOpenLoopItem[];
  readonly resolvedOpenLoops: readonly ResolvedOpenLoopRecord[];
  readonly volumes: readonly VolumeWikiOverview[];
}
