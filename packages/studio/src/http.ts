export { HttpStudioTransport } from "./services/http-studio-transport.js";
export type { HttpStudioTransportOptions } from "./services/http-studio-transport.js";
export type { ModelProfileView, SaveModelProfileInput } from "@narrative-os/contracts";
export type { KnowledgeDecisionRequest, KnowledgeAuthorDecision } from "@narrative-os/contracts";
export type {
  NormalizedResource,
  NormalizedSkillResource,
  SkillDetail,
  SaveSkillInput,
  DeleteSkillInput,
  ToggleSkillInput,
  McpServerConfig,
  McpToolInfo,
  ResourceScope,
  AuthorReviewItem,
  HardNarrativeState,
  NarrativeScope,
  ProjectBranch,
  ProjectRecord,
  BranchRecord,
  ChapterRecord,
  RevisionVector,
  LegacyObjectMapping,
  RuntimeHealth,
  RuntimeCommand,
  RuntimeQuery,
  SourceAcceptCompileResult,
  SourceRevision,
  WorkingDraft
  ,DesignArtifact
  ,DesignDomain
  ,DesignConstraint
  ,DesignConstraintType
  ,DesignSecretMetadata
  ,DesignVisibilityLevel
  ,DesignChangeSet
  ,DesignProposal
  ,DesignRevision
  ,BookContract
  ,VolumeContract
  ,StoryArc
  ,PlotNode
  ,ChapterContract
  ,SceneDetail
  ,ChapterRange
  ,ChapterPlacement
  ,PlanConstraint
  ,PlanConstraintType
  ,PlanConstraintKind
  ,ArcType
  ,PlanMaturity
  ,PlanMaturity as PlanMaturityState
  ,PlanChangeSet
  ,PlanProposal
  ,PlanRevision
  ,ContextPackage
  ,ContextProfile
  ,PlanDriftReport
  ,RealizationItem
  ,RealizationRelation
  ,RealizationReport
  ,PromptDefinition
  ,PromptRevision
  ,PromptLayerKind
  ,ResolvedPromptBundle
  ,OperationProvenanceView
  ,AgentConsoleSession
  ,AgentConsoleTurn
  ,DurableOperation
  ,OperationEvent
  ,FindingResolutionInput
  ,NarrativeExploreQuery
  ,NarrativeExploreResult
  ,SystemLogEvent
  ,SystemLogQuery
  ,DiagnosticsSummary
  ,ProjectSummary
  ,ProjectMetadata
  ,ProjectLifecycleStatus
  ,AgentExecutionMode
  ,NarrativeAgentOperationType
  ,LogicalRole
  ,WorkingContextSnapshot
  ,StudioSurface
  ,WorkingContextCaptureInput
  ,WorkingContextBaseRevisions
  ,NarrativeArtifact
  ,ArtifactKind
  ,ArtifactWorkbenchState
  ,CreateArtifactInput
  ,ArtifactApplyResult
  ,ArtifactApplyPreparation
  ,ArtifactApplyResultReceipt
  ,ArtifactApplyAttemptView
  ,ChapterAuditRequest
  ,ChapterAuditReport
  ,ChapterAuditRunRecord
  ,ChapterAuditFinding
  ,DerivedProjectionBuildState
  ,SemanticInterpretationOverride
  ,PiSessionRecord
  ,PiSessionHistoryEntry
  ,PiSessionTurnResult
  ,PiStreamEvent
  ,NarrativeTaskMode
  ,PiIntentPreview
  ,CanonEvent
  ,Entity
  ,EntityLineageEvent
  ,Mention
  ,CharacterKnowledge
  ,ReaderKnowledge
  ,EvidenceAnchor
  ,DependencyEdge
  ,GraphNeighborhoodQuery
  ,GraphNeighborhoodResult
  ,GraphStats
  ,NarrativeSearchQuery
  ,NarrativeSearchResult
  ,NarrativeSearchDocument
  ,SearchNamespace
  ,PiAttachmentRecord
  ,CreatePiAttachmentInput
  ,ListPiAttachmentsQuery
  ,PiAttachmentIntent
  ,StructuredSourceRecipe
  ,DiscussionTurnInput
} from "@narrative-os/contracts";
export {
  sanitizeAttachmentFileName,
  normalizeAttachmentText
} from "@narrative-os/contracts";
export { computeWorkingTextHash, computeWorkingContentHash, workingContextScopeKey, applyPlanWorkingChanges, applyDesignWorkingChanges, applyManuscriptWorkingChanges } from "@narrative-os/contracts/browser";
export type { ManuscriptWorkingEdit, PlanWorkingCopy, DesignWorkingCopy, IdentifiedWorkingItem } from "@narrative-os/contracts/browser";
export {
  WIKI_CATEGORIES,
  WIKI_CATEGORY_LABELS,
  WIKI_VISIBILITIES,
  WIKI_AUTHORITY_TIERS,
  CHAPTER_LIFECYCLE_STATES,
  WIKI_COMPILER_LENSES,
  WIKI_THREAD_ORIGINS,
  NARRATIVE_STATE_PATCH_KINDS,
  mapDesignDomainToWikiCategory
} from "@narrative-os/contracts/browser";
export type {
  WikiCategory,
  WikiVisibility,
  WikiAuthorityTier,
  ChapterLifecycleState,
  ChapterOpenLoopItem,
  ResolvedOpenLoopRecord,
  NarrativeStatePatchKind,
  NarrativeStatePatch,
  LiveCharacterLifeStatus,
  LiveNarrativeStateSnapshot,
  ChapterParagraphChunk,
  NovelGraphExploreQuery,
  NovelGraphVerbatimSpan,
  ChapterBlastRadiusHit,
  ChapterBlastSummaryItem,
  ChapterBlastRadiusResult,
  NovelGraphParagraphContextQuery,
  NovelGraphParagraphContextResult,
  NovelGraphExploreResult,
  WikiProgressionEntry,
  WikiBacklinkRef,
  TemporalWikiEntry,
  UpsertWikiProgressionInput,
  UpsertTemporalWikiEntryInput,
  ListTemporalWikiQuery,
  ChapterDigestRecord,
  StoryLedgerChapterSummary,
  StoryProgressLedger,
  WikiTriggerPreviewRequest,
  TriggeredWikiItem,
  WikiTriggerPreviewResult,
  ExtractedWikiDelta,
  ChapterConsolidationResult,
  WikiCompilerLens,
  WikiThreadOrigin,
  WikiThreadCitation,
  WikiThreadPage,
  UpsertWikiThreadPageInput,
  ListWikiThreadPagesQuery,
  WikiThreadDiscoveryProposal,
  WikiGraphNode,
  WikiGraphEdge,
  WikiRelationGraphQuery,
  WikiRelationGraphResult,
  WikiProposalEntityKind,
  WikiProposalSignificance,
  WikiProposalStatus,
  WikiEntityProposal,
  DecideWikiProposalInput,
  OpenLoopOverrideStatus,
  OpenLoopOverrideRecord,
  SupersededOpenLoopRecord,
  ChapterBeatCardStatus,
  ChapterBeatCard,
  SaveChapterBeatCardInput,
  ChapterDriftFinding,
  DriftVerificationMode,
  ChapterDriftCheckResult,
  ChapterHandoffPreviewResult
} from "@narrative-os/contracts/browser";

export const DESIGN_DOMAINS = [
  "CHARACTER",
  "WORLD",
  "WORLD_RULE",
  "LOCATION",
  "FACTION_ORGANIZATION",
  "ITEM",
  "SECRET",
  "RELATIONSHIP",
  "POWER_MAGIC_SYSTEM",
  "CULTURE_SOCIETY",
  "CUSTOM"
] as const;

export const DESIGN_CONSTRAINT_TYPES = ["HARD_CONSTRAINT", "SOFT_PREFERENCE"] as const;
export const DESIGN_VISIBILITY_LEVELS = ["AUTHOR_ONLY", "ROLE_SCOPED", "PUBLIC_REVEALED"] as const;

export const ARC_TYPES = [
  "CHARACTER",
  "RELATIONSHIP",
  "MYSTERY",
  "CONFLICT",
  "QUEST",
  "POLITICAL",
  "ROMANCE",
  "FACTION",
  "POWER_PROGRESSION",
  "CUSTOM"
] as const;

export const PLAN_MATURITY_STATES = [
  "STRUCTURAL",
  "OUTLINED",
  "DETAILED",
  "SCENE_PLANNED"
] as const;

export const PLAN_CONSTRAINT_TYPES = [
  "REQUIRES",
  "BEFORE",
  "AFTER",
  "MUTUALLY_EXCLUSIVE",
  "REQUIRES_KNOWLEDGE",
  "REQUIRES_STATE",
  "PREFER_BEFORE",
  "PREFER_AFTER",
  "PACING_DISTANCE",
  "PROXIMITY",
  "AVOID_OVERLAP"
] as const;



export { bindChapterAuditForSourceSubmission } from "./services/chapter-audit-source-binding.js";
