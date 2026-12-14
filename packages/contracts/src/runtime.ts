import type {
  Actor,
  AuthoringState,
  FindingResolutionInput,
  LogicalRole,
  NarrativeBoundary,
  NarrativeScope,
  OperationEvent,
  OperationStatus,
  ProjectBranch,
  ContextProfile,
  WorkflowDefinition,
  AuthorReviewItem,
  RevisionHistoryItem,
  WorkingDraft,
  SourceRevision,
  HardNarrativeState,
  ContextPackage,
  NarrativeStateView,
  NarrativeExploreQuery,
  NarrativeExploreResult,
  SystemLogQuery,
  SystemLogEvent,
  DiagnosticsSummary,
  DerivedProjectionBuildState,
  DurableOperation,
  DesignRevision,
  PlanRevision,
  PlanDriftReport,
  RealizationReport,
  AgentRevisionBinding,
  NarrativeRevision,
  ValidatedChangeSetProposal,
  CanonEvent,
  Entity,
  EntityLineageEvent,
  Mention,
  CharacterKnowledge,
  ReaderKnowledge,
  EvidenceAnchor,
  DependencyEdge
} from "./index.js";
import type { PromptDefinition, PromptRevision, PromptLayerKind, PromptBundleRef, ResolvedPromptBundle, OperationProvenanceView } from "./prompts.js";
import type { DesignChangeSet, DesignProposal } from "./workspace-design.js";
import type { PlanChangeSet, PlanProposal } from "./plan.js";
import type { WorkingContextSnapshot, StudioSurface, WorkingContextCaptureInput } from "./working-context.js";
import type { NarrativeTaskMode, PiIntentPreview } from "./pi-task.js";
import type { NarrativeArtifact, ArtifactWorkbenchState, CreateArtifactInput, ArtifactApplyPreparation, ArtifactApplyAttemptView, ArtifactApplyResultReceipt } from "./artifacts.js";
import type { NarrativeSearchQuery, NarrativeSearchResult, SearchNamespace, SearchIndexStats } from "./search.js";
import type { GraphNeighborhoodQuery, GraphNeighborhoodResult, GraphStats } from "./graph.js";
import type { ChapterAuditRequest, ChapterAuditReport } from "./chapter-audit.js";
import type { ChapterAuditRunRecord } from "./chapter-audit.js";
import type { SemanticInterpretationOverride } from "./semantic.js";
import type { CreatePiAttachmentInput, PiAttachmentRecord, ListPiAttachmentsQuery } from "./pi-attachments.js";
import type { StructuredSourceRecipe, DiscussionTurnInput } from "./semantic-recipes.js";
import type {
  InjectedSkillReceipt,
  NormalizedResource,
  NormalizedSkillResource,
  SkillDetail,
  SaveSkillInput,
  DeleteSkillInput,
  ToggleSkillInput,
  McpServerConfig,
  ResourceScope
} from "./pi-resources.js";
import type {
  BookWikiOverview,
  ChapterBeatCard,
  ChapterBlastRadiusResult,
  ChapterConsolidationResult,
  ChapterDigestRecord,
  ChapterDriftCheckResult,
  ChapterHandoffPreviewResult,
  DecideWikiProposalInput,
  ListTemporalWikiQuery,
  ListWikiThreadPagesQuery,
  NarrativeStatePatch,
  NovelGraphExploreQuery,
  NovelGraphExploreResult,
  NovelGraphParagraphContextQuery,
  NovelGraphParagraphContextResult,
  OpenLoopOverrideRecord,
  OpenLoopOverrideStatus,
  SaveChapterBeatCardInput,
  StoryProgressLedger,
  TemporalWikiEntry,
  UpsertTemporalWikiEntryInput,
  UpsertWikiProgressionInput,
  UpsertWikiThreadPageInput,
  WikiEntityProposal,
  WikiProgressionEntry,
  WikiProposalStatus,
  WikiRelationGraphQuery,
  WikiRelationGraphResult,
  WikiThreadDiscoveryProposal,
  WikiThreadPage,
  WikiTriggerPreviewRequest,
  WikiTriggerPreviewResult
} from "./temporal-wiki.js";

// --- Health & System Status ---

export type RuntimeHealthStatus = "HEALTHY" | "DEGRADED" | "UNHEALTHY";

export interface RuntimeHealth {
  readonly status: RuntimeHealthStatus;
  readonly dbConnected: boolean;
  readonly authorityReady: boolean;
  readonly modelConfigured: boolean;
  readonly activeProfileId: string | null;
  /** Stable, non-secret reasons explaining why capabilities are degraded. */
  readonly reasons: readonly ("AUTHORITY_NOT_READY" | "MODEL_PROFILE_MISSING" | "MODEL_PROFILE_DISABLED" | "MODEL_CREDENTIAL_MISSING" | "MODEL_ENDPOINT_INVALID")[];
  readonly version: string;
  readonly uptimeSeconds: number;
}

export type AuthoringStage = "ACCEPTED" | "COMPILED" | "ACTIVATED" | "REVIEW_REQUIRED" | "FAILED";

/** Product-level agent intent. Runtime, never the renderer, binds it to a role and permissions. */
export type AgentExecutionMode = "TEXT_DRAFT" | "STRUCTURED_PROPOSAL" | "REVIEW" | "ANALYSIS" | "ROUTING";
export type NarrativeAgentOperationType =
  | "WRITER_CONTINUE_CHAPTER" | "WRITER_REWRITE_SELECTION" | "WRITER_EXPAND_BEAT"
  | "ARCHITECT_PROPOSE_DESIGN_CHANGE" | "ARCHITECT_ANALYZE_DESIGN_CONFLICT"
  | "PLANNER_PROPOSE_PLAN_CHANGE" | "PLANNER_PROPOSE_CHAPTER_CONTRACT" | "PLANNER_REPLAN_AFFECTED_REGION"
  | "CRITIC_REVIEW_CHAPTER" | "REVISION_ANALYST_RETCON_ANALYSIS" | "REVISION_ANALYST_PROPOSE_REPAIR"
  | "RESEARCHER_RESEARCH_TO_WORKSPACE";

export interface SourceAcceptCompileResult {
  readonly operationId: string;
  readonly stage: AuthoringStage;
  readonly acceptedSourceRevision: SourceRevision;
  readonly compileResult: ValidatedChangeSetProposal | null;
  readonly activatedRevision: NarrativeRevision | null;
  readonly failureReason?: string | undefined;
}

export interface DraftReplanResult {
  readonly operationId: string;
  readonly proposal: PlanProposal;
  readonly artifact: NarrativeArtifact;
  readonly affectedPlotNodeIds: readonly string[];
}

// --- Non-Secret Model Profile Views ---

export interface ModelProfileView {
  readonly id: string;
  readonly name: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly baseUrl?: string | undefined;
  readonly generation?: ModelGenerationSettings | undefined;
  readonly isDefault: boolean;
  readonly isEnabled: boolean;
  readonly hasCredential: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ModelGenerationSettings {
  readonly temperature?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  /** Route outbound HTTP(S) directly via physical/campus NIC, bypassing local proxy TUN VPNs and HTTP_PROXY. */
  readonly bypassVpn?: boolean | undefined;
}

/** Console session is a UI grouping of independent durable operations, never story memory. */
export interface AgentConsoleSession {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly branchId: string | null;
  readonly title: string;
  readonly activeRole: LogicalRole;
  readonly modelProfileId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AgentConsoleTurn {
  readonly turnId: string;
  readonly sessionId: string;
  readonly operationId: string;
  readonly userText: string;
  readonly createdAt: number;
}

export interface SaveModelProfileInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly baseUrl?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly generation?: ModelGenerationSettings | undefined;
  readonly isDefault?: boolean | undefined;
  readonly isEnabled?: boolean | undefined;
}

// --- Project / Branch / Chapter directory ---

export interface ProjectRecord {
  readonly projectId: string;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type ProjectLifecycleStatus = "DRAFTING" | "PAUSED" | "COMPLETED" | "ARCHIVED";

/** Presentation metadata. This is not Design, Plan, Source, or Canon authority. */
export interface ProjectMetadata {
  readonly projectId: string;
  readonly displayTitle: string;
  readonly coverAssetRef: string | null;
  readonly genre: string | null;
  readonly tags: readonly string[];
  readonly synopsis: string | null;
  readonly targetWordCount: number | null;
  readonly lifecycleStatus: ProjectLifecycleStatus;
  readonly lastOpenedAt: number | null;
  readonly updatedAt: number;
}

export interface ProjectSummary {
  readonly project: ProjectRecord;
  readonly metadata: ProjectMetadata;
  readonly defaultBranchId: string;
  readonly chapterCount: number;
  readonly workingWordCount: number;
  readonly acceptedWordCount: number;
  readonly pendingReviewCount: number;
  readonly blockingFindingCount: number;
  readonly driftCount: number;
  readonly currentRevisions: RevisionVector;
  readonly lastEditedAt: number;
}

export interface BranchRecord extends ProjectBranch {
  readonly name: string;
  readonly isDefault: boolean;
  readonly createdAt: number;
}

export interface ChapterRecord extends NarrativeScope {
  readonly title: string;
  readonly narrativeOrder: number;
  readonly createdAt: number;
}

export type ChapterSourceStatus = "DRAFTING" | "SOURCE_SUBMITTED" | "SOURCE_ACCEPTED";

export interface ChapterOverviewItem extends ChapterRecord {
  readonly sourceStatus: ChapterSourceStatus;
  readonly draftVersion: number | null;
  readonly draftCharCount: number;
  readonly draftHash: string | null;
  readonly acceptedRevisionId: string | null;
  readonly acceptedCharCount: number;
  readonly volumeNumber: number;
  readonly volumeTitle: string;
}

export interface ChapterDeterministicGateFindingView {
  readonly code: string;
  readonly severity: "P0" | "P1";
  readonly message: string;
  readonly evidence?: string | undefined;
}

export interface ChapterStyleAlertView {
  readonly code: string;
  readonly count: number;
  readonly samples: readonly string[];
  readonly note: string;
}

export interface ChapterDeterministicGateSnapshot {
  readonly passed: boolean;
  readonly canPromoteCanon: boolean;
  readonly p0Findings: readonly ChapterDeterministicGateFindingView[];
  readonly p1Findings: readonly ChapterDeterministicGateFindingView[];
  readonly styleAlerts: readonly ChapterStyleAlertView[];
}

export interface ChapterDeterministicGateResult extends ChapterDeterministicGateSnapshot {
  readonly chapterId: string | null;
  readonly chapterOrder: number;
  readonly checkedCharCount: number;
}

export interface ChapterLiteraryQualityReview {
  readonly literaryScore: number;
  readonly literaryVerdict: "STRONG" | "ACCEPTABLE" | "NEEDS_POLISH";
  readonly characterCharmAndVoice: string;
  readonly proseAndPacingNote: string;
  readonly seamAndRedundancyIssues: readonly string[];
}

export interface ChapterReviewModelOutput {
  readonly rawScore: number;
  readonly rawVerdict: "PASS" | "REVISE";
  readonly dimensionScores?: {
    readonly logicAndCausality?: number;
    readonly characterAndAgency?: number;
    readonly genrePayoff?: number;
    readonly proseNaturalness?: number;
    readonly continuityAndState?: number;
  } | undefined;
  readonly literaryReview?: ChapterLiteraryQualityReview | undefined;
  readonly strengthsToKeep: readonly string[];
  readonly p0Issues: readonly string[];
  readonly p1Issues: readonly string[];
  readonly p2Issues: readonly string[];
  readonly minimalFixPlan: string;
}

export interface ChapterReviewRunResult {
  readonly score: number;
  readonly rawModelScore: number | null;
  readonly verdict: "PASS" | "REVISE";
  readonly canPromoteCanon: boolean;
  readonly vetoedByP0: boolean;
  readonly engineeringPassed: boolean;
  readonly deterministicGate: ChapterDeterministicGateSnapshot;
  readonly literaryReview: ChapterLiteraryQualityReview | null;
  readonly modelReview: ChapterReviewModelOutput | null;
  readonly mergedP0Issues: readonly string[];
  readonly injectedSkills: readonly InjectedSkillReceipt[];
  readonly criticModelId: string | null;
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedTokens?: number | undefined;
  } | undefined;
}

export interface ChapterEditorialPassSummary {
  readonly chapterOrder: number;
  readonly chapterTitle: string;
  readonly editedText: string;
  readonly originalChars: number;
  readonly editedChars: number;
  readonly compressionPct: number;
  readonly modelId: string;
  readonly latencyMs: number;
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
    readonly cachedTokens?: number | undefined;
  };
  readonly engineeringGateBefore: ChapterDeterministicGateSnapshot;
  readonly engineeringGateAfter: ChapterDeterministicGateSnapshot;
}

export interface LegacyObjectMapping {
  readonly sourceSystem: string;
  readonly externalType: string;
  readonly externalId: string;
  readonly sourceVersion: string;
  readonly targetType: "PROJECT" | "BRANCH" | "CHAPTER" | "ENTITY";
  readonly targetId: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

export interface RevisionVector {
  readonly sourceRevisionId: string | null;
  readonly designRevisionId: string | null;
  readonly planRevisionId: string | null;
  readonly canonRevisionId: string | null;
}

// --- Session & Client Auth ---

export interface SessionInfo {
  readonly sessionId: string;
  readonly actor: Actor;
  readonly allowedOrigins: readonly string[];
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface SessionBootstrapRequest {
  readonly capability: string;
}

// --- Runtime Error Codes ---

export const RUNTIME_ERROR_CODES = [
  "UNAUTHORIZED",
  "FORBIDDEN",
  "INVALID_COMMAND",
  "COMMAND_NOT_FOUND",
  "MODEL_NOT_CONFIGURED",
  "AUTHORITY_NOT_READY",
  "VALIDATION_FAILED",
  "STALE_REVISION",
  "STALE_SESSION",
  "IDEMPOTENCY_CONFLICT",
  "RESOURCE_NOT_FOUND",
  "INTERNAL_ERROR"
] as const;

export type RuntimeErrorCode = (typeof RUNTIME_ERROR_CODES)[number];

// --- Discriminated Commands ---

export type RuntimeCommand =
  // Authoring / Draft
  | {
      readonly command: "DRAFT_SAVE";
      readonly scope: NarrativeScope;
      readonly title: string;
      readonly content: string;
      readonly expectedDraftVersion: number;
      readonly editorDocument?: unknown;
      readonly documentFormatVersion?: string | undefined;
      readonly authoringState?: AuthoringState | undefined;
      readonly origin?: "user" | "agent" | "import" | undefined;
    }
  | { readonly command: "PROJECT_CREATE"; readonly name: string; readonly defaultBranchName?: string | undefined }
  | { readonly command: "PROJECT_METADATA_UPDATE"; readonly metadata: Omit<ProjectMetadata, "updatedAt"> }
  | { readonly command: "PROJECT_REGISTER"; readonly projectId: string; readonly name: string }
  | { readonly command: "BRANCH_REGISTER"; readonly projectId: string; readonly branchId: string; readonly name: string; readonly isDefault?: boolean | undefined }
  | { readonly command: "CHAPTER_REGISTER"; readonly scope: NarrativeScope; readonly title: string; readonly narrativeOrder?: number | undefined }
  | { readonly command: "CHAPTER_CREATE"; readonly scope: ProjectBranch; readonly title: string; readonly narrativeOrder?: number | undefined }
  | { readonly command: "LEGACY_MAPPING_PUT"; readonly mapping: Omit<LegacyObjectMapping, "createdAt"> }
  | {
      readonly command: "SOURCE_SUBMIT";
      readonly scope: NarrativeScope;
      readonly semanticAnalysisRunId?: string | undefined;
      readonly semanticInterpretationVersion?: string | undefined;
      readonly expectedDraftVersion?: number | undefined;
      readonly expectedContentHash?: string | undefined;
    }
  | {
      readonly command: "SOURCE_ACCEPT_COMPILE";
      readonly scope: NarrativeScope;
      readonly sourceRevisionId: string;
      readonly autoActivate?: boolean | undefined;
      readonly semanticAnalysisRunId?: string | undefined;
      readonly semanticInterpretationVersion?: string | undefined;
    }
  | {
      readonly command: "DESIGN_PROPOSE";
      readonly scope: ProjectBranch;
      readonly changeSet: DesignChangeSet;
    }
  | {
      readonly command: "DESIGN_ACCEPT";
      readonly proposalId: string;
      readonly expectedCurrentRevisionId: string | null;
    }
  | {
      readonly command: "PLAN_PROPOSE";
      readonly scope: ProjectBranch;
      readonly changeSet: PlanChangeSet;
    }
  | {
      readonly command: "PLAN_ACCEPT";
      readonly proposalId: string;
      readonly expectedCurrentRevisionId: string | null;
    }
  // Operations & Agent Tasks
  | {
      readonly command: "AGENT_RUN_TASK";
      readonly scope: ProjectBranch;
      /** Typed product intent. Omit only for the temporary legacy chat adapter. */
      readonly operationType?: NarrativeAgentOperationType | undefined;
      readonly role: LogicalRole;
      readonly executionMode?: AgentExecutionMode | undefined;
      readonly task: string;
      readonly boundaryChapterId?: string | undefined;
      readonly povCharacterEntityId?: string | undefined;
      readonly modelProfileId?: string | undefined;
      readonly requiresReviewGate?: boolean | undefined;
      /** Returns a Writer candidate without mutating the Working Draft. */
      readonly candidateOnly?: boolean | undefined;
      readonly idempotencyKey?: string | undefined;
    }
  | {
      readonly command: "WORKFLOW_START";
      readonly scope: ProjectBranch;
      readonly workflowType: string;
      readonly customDefinition?: WorkflowDefinition | undefined;
      readonly workflowId?: string | undefined;
    }
  | {
      readonly command: "WORKFLOW_RESUME";
      readonly workflowId: string;
      readonly customDefinition?: WorkflowDefinition | undefined;
    }
  | {
      readonly command: "OPERATION_PAUSE";
      readonly operationId: string;
    }
  | {
      readonly command: "OPERATION_RESUME";
      readonly operationId: string;
    }
  | {
      readonly command: "OPERATION_CANCEL";
      readonly operationId: string;
      readonly reason?: string | undefined;
    }
  // Review Gates & Resolutions
  | {
      readonly command: "REVIEW_ACCEPT";
      readonly itemId: string;
      readonly decisionOperationId?: string | undefined;
    }
  | {
      readonly command: "REVIEW_REJECT";
      readonly itemId: string;
      readonly reason: string;
    }
  | {
      readonly command: "REVIEW_RESOLVE_FINDING";
      readonly resolution: FindingResolutionInput;
    }
  // Model Settings & Profiles
  | {
      readonly command: "PROFILE_SAVE";
      readonly profile: SaveModelProfileInput;
    }
  | {
      readonly command: "PROFILE_DELETE";
      readonly profileId: string;
    }
  | {
      readonly command: "PROFILE_SET_ACTIVE";
      readonly profileId: string;
    }
  | {
      readonly command: "PROFILE_TEST_CONNECTION";
      readonly profileId: string;
    }
  | {
      readonly command: "PROFILE_IMAGE_GENERATE";
      readonly prompt: string;
      readonly profileId?: string | undefined;
      readonly size?: string | undefined;
      readonly quality?: string | undefined;
    }
  | { readonly command: "PROMPT_REVISION_CREATE"; readonly promptKey: string; readonly layerKind: PromptLayerKind; readonly role?: LogicalRole | null | undefined; readonly content: string; readonly parentRevisionId?: string | null | undefined }
  | { readonly command: "PROMPT_REVISION_ACTIVATE"; readonly promptRevisionId: string }
  | { readonly command: "PROMPT_REVISION_ARCHIVE"; readonly promptRevisionId: string }
  | { readonly command: "PROMPT_RESTORE_DEFAULT"; readonly promptKey: string }
  // Pi Session Runtime Commands (Wave 05)
  | {
      readonly command: "PI_SESSION_CREATE";
      readonly projectId?: string | null | undefined;
      readonly branchId?: string | null | undefined;
      readonly title?: string | undefined;
      readonly defaultRole?: string | undefined;
      readonly modelProfileId?: string | null | undefined;
    }
  | {
      readonly command: "PI_SESSION_SEND";
      readonly sessionId: string;
      readonly text: string;
      readonly role?: string | undefined;
      readonly modelProfileId?: string | undefined;
      readonly clientId?: string | undefined;
      readonly workingContextSnapshotId?: string | undefined;
      readonly contextChapterId?: string | undefined;
      readonly intent?: "DISCUSSION" | "BOUND_TASK" | undefined;
      readonly taskMode?: NarrativeTaskMode | undefined;
      readonly resumeTaskId?: string | undefined;
      readonly attachmentIds?: readonly string[] | undefined;
      readonly selectedSkillId?: string | undefined;
      readonly includeDraftOverlay?: boolean | undefined;
      readonly pinnedWikiIds?: readonly string[] | undefined;
      readonly pinnedThreadIds?: readonly string[] | undefined;
      readonly expectedBeatCard?: { readonly chapterId: string; readonly cardVersion: number } | undefined;
    }
  | { readonly command: "PI_SESSION_ABORT"; readonly sessionId: string }
  | { readonly command: "PI_SESSION_FORK"; readonly sessionId: string; readonly newTitle: string }
  | { readonly command: "PI_SESSION_CLOSE"; readonly sessionId: string }
  | { readonly command: "PI_SESSION_COMPACT"; readonly sessionId: string; readonly customInstructions?: string | undefined }
  | { readonly command: "PI_SESSION_ACQUIRE_WRITER"; readonly sessionId: string; readonly clientId: string }
  | { readonly command: "PI_SESSION_RELEASE_WRITER"; readonly sessionId: string; readonly clientId: string }
  | { readonly command: "PI_RESOURCE_RELOAD"; readonly sessionId?: string | undefined }
  // Working Context & Artifact Commands (Wave 05 - W5-L02)
  | { readonly command: "WORKING_CONTEXT_SNAPSHOT_PUT"; readonly snapshot: WorkingContextCaptureInput }
  | { readonly command: "ARTIFACT_CREATE"; readonly artifact: CreateArtifactInput }
  | { readonly command: "ARTIFACT_STATE_UPDATE"; readonly artifactId: string; readonly state: ArtifactWorkbenchState }
  | { readonly command: "ARTIFACT_PREPARE_APPLY"; readonly artifactId: string; readonly expectedWorkingVersion?: number | undefined; readonly selectedChanges?: Record<string, boolean> | undefined }
  | { readonly command: "ARTIFACT_SAVE_APPLY_RESULT"; readonly applyId: string; readonly resultDTO: Record<string, unknown>; readonly expectedWorkingVersion?: number | undefined }
  | { readonly command: "ARTIFACT_ACK_APPLY"; readonly applyId: string; readonly receiptId: string; readonly resultSnapshotId?: string | undefined; readonly resultWorkingVersion?: number | undefined; readonly resultContentHash?: string | undefined }
  | { readonly command: "ARTIFACT_FAIL_APPLY"; readonly applyId: string; readonly message: string }
  | { readonly command: "CHAPTER_AUDIT_RUN"; readonly request: ChapterAuditRequest; readonly executionSessionId?: string | undefined; readonly clientId?: string | undefined; readonly modelProfileId?: string | undefined }
  | { readonly command: "SEMANTIC_OVERRIDE_PUT"; readonly override: SemanticInterpretationOverride }
  | { readonly command: "KNOWLEDGE_CANDIDATE_DECIDE"; readonly decision: import("./semantic.js").KnowledgeDecisionRequest }
  | { readonly command: "DRAFT_REPLAN_PROPOSE"; readonly auditId: string; readonly sessionId: string; readonly modelProfileId?: string | undefined; readonly idempotencyKey?: string | undefined }
  // Retrieval Index Commands (Wave 05 - W5-L05)
  | { readonly command: "NARRATIVE_SEARCH_REBUILD"; readonly scope: ProjectBranch; readonly namespace?: SearchNamespace | undefined }
  // Derived Narrative Graph Commands (Wave 05 - W5-L06)
  | { readonly command: "NARRATIVE_GRAPH_REBUILD"; readonly scope: ProjectBranch }
  // Pi Attachment & Structuring Commands (Wave 05 / Loom)
  | { readonly command: "ATTACHMENT_CREATE"; readonly input: CreatePiAttachmentInput }
  | { readonly command: "ATTACHMENT_DELETE"; readonly attachmentId: string }
  | { readonly command: "ATTACHMENT_SAVE_WORKSPACE"; readonly attachmentId: string; readonly scope: ProjectBranch }
  | { readonly command: "SOURCE_STRUCTURE_EXTRACT"; readonly scope: ProjectBranch; readonly recipe: StructuredSourceRecipe; readonly sourceId: string; readonly content: string; readonly discussionTurns?: readonly DiscussionTurnInput[] | undefined }
  | { readonly command: "SEMANTIC_REEVALUATE"; readonly scope: ProjectBranch; readonly chapterId: string; readonly candidateId?: string | undefined; readonly hardStateClaims?: readonly string[] | undefined }
  // Pi Resource & Skills & MCP Commands (Wave 05 / Loom)
  | { readonly command: "PI_SKILL_SAVE"; readonly input: SaveSkillInput }
  | { readonly command: "PI_SKILL_DELETE"; readonly input: DeleteSkillInput }
  | { readonly command: "PI_SKILL_TOGGLE"; readonly input: ToggleSkillInput }
  | { readonly command: "PI_MCP_SERVER_SAVE"; readonly server: McpServerConfig }
  | { readonly command: "PI_MCP_SERVER_DELETE"; readonly id: string }
  | { readonly command: "PI_MCP_SERVER_TOGGLE"; readonly id: string; readonly enabled: boolean }
  | { readonly command: "PI_MCP_SERVER_TEST"; readonly id: string }
  // Temporal Wiki & Story Ledger Commands (Wave 06 - W6-L01)
  | { readonly command: "TEMPORAL_WIKI_UPSERT"; readonly input: UpsertTemporalWikiEntryInput }
  | { readonly command: "TEMPORAL_WIKI_DELETE"; readonly entryId: string }
  | { readonly command: "WIKI_PROGRESSION_APPEND"; readonly entryId: string; readonly scope: ProjectBranch; readonly input: UpsertWikiProgressionInput }
  | { readonly command: "CHAPTER_CONSOLIDATE_DRAFT"; readonly scope: ProjectBranch; readonly chapterId: string; readonly modelProfileId?: string | undefined; readonly operationId?: string | undefined; readonly expectedDraftVersion?: number | undefined; readonly expectedContentHash?: string | undefined }
  | { readonly command: "CHAPTER_LOCK_CANON_DIGEST"; readonly scope: ProjectBranch; readonly chapterId: string; readonly modelProfileId?: string | undefined; readonly operationId?: string | undefined }
  // Novel DeepWiki Thread Commands (Wave 07 - W7-L01)
  | { readonly command: "WIKI_THREAD_UPSERT"; readonly input: UpsertWikiThreadPageInput }
  | { readonly command: "WIKI_THREAD_DELETE"; readonly threadId: string }
  | { readonly command: "WIKI_THREAD_DISCOVER"; readonly scope: ProjectBranch; readonly modelProfileId?: string | undefined; readonly autoCreate?: boolean | undefined }
  | { readonly command: "WIKI_THREAD_COMPILE"; readonly scope: ProjectBranch; readonly threadId: string; readonly modelProfileId?: string | undefined; readonly includeDraftOverlay?: boolean | undefined }
  // Wave 8 NovelGraph Commands
  | {
      readonly command: "LIVE_STATE_OVERRIDE_PUT";
      readonly scope: ProjectBranch;
      readonly chapterId: string;
      readonly patches: readonly NarrativeStatePatch[];
      readonly manualResolvedLoopIds?: readonly string[] | undefined;
    }
  // Wave 9: Entity Proposal Inbox, Hook Ledger Overrides & Rolling Beat Card
  | { readonly command: "WIKI_PROPOSAL_DECIDE"; readonly input: DecideWikiProposalInput }
  | {
      readonly command: "OPEN_LOOP_STATUS_SET";
      readonly scope: ProjectBranch;
      readonly loopId: string;
      readonly status: OpenLoopOverrideStatus;
      readonly effectiveChapterOrder?: number | undefined;
      readonly resolvedChapterOrder?: number | undefined;
      readonly note?: string | undefined;
    }
  | { readonly command: "CHAPTER_BEAT_CARD_SAVE"; readonly input: SaveChapterBeatCardInput }
  | {
      readonly command: "CHAPTER_BEAT_DRIFT_CHECK";
      readonly scope: ProjectBranch;
      readonly chapterId: string;
      readonly modelProfileId?: string | undefined;
      readonly expectedDraftVersion?: number | undefined;
      readonly expectedCardVersion?: number | undefined;
    }
  // Phase 1-4 Quality Breakthroughs & Role Model Routing Commands
  | {
      readonly command: "CHAPTER_DETERMINISTIC_GATE_CHECK";
      readonly scope: ProjectBranch;
      readonly chapterId?: string | undefined;
      readonly chapterOrder?: number | undefined;
      readonly draftText?: string | undefined;
      readonly includeDraftOverlay?: boolean | undefined;
      readonly propAppearanceSpecs?: Readonly<Record<string, readonly string[]>> | undefined;
    }
  | {
      readonly command: "CHAPTER_REVIEW_RUN";
      readonly scope: ProjectBranch;
      readonly chapterId?: string | undefined;
      readonly chapterOrder?: number | undefined;
      readonly chapterTitle?: string | undefined;
      readonly draftText?: string | undefined;
      readonly includeDraftOverlay?: boolean | undefined;
      readonly deterministicOnly?: boolean | undefined;
      readonly criticModelProfileId?: string | undefined;
      readonly propAppearanceSpecs?: Readonly<Record<string, readonly string[]>> | undefined;
    }
  | {
      readonly command: "CHAPTER_EDITORIAL_PASS";
      readonly scope: ProjectBranch;
      readonly chapterId?: string | undefined;
      readonly chapterOrder?: number | undefined;
      readonly chapterTitle?: string | undefined;
      readonly draftText?: string | undefined;
      readonly includeDraftOverlay?: boolean | undefined;
      readonly modelProfileId?: string | undefined;
      readonly chapterEditorialNotes?: readonly string[] | undefined;
      readonly targetCharHint?: string | undefined;
      readonly propAppearanceSpecs?: Readonly<Record<string, readonly string[]>> | undefined;
    }
  | {
      readonly command: "SETTINGS_ROLE_MODEL_OVERRIDE_SET";
      readonly role: LogicalRole;
      readonly profileId: string | null;
    };


// --- Discriminated Queries ---

export type RuntimeQuery =
  | { readonly query: "HEALTH_GET" }
  | { readonly query: "PROFILES_LIST" }
  | { readonly query: "PROJECTS_LIST" }
  | { readonly query: "PROJECT_SUMMARIES_LIST" }
  | { readonly query: "PROJECT_SUMMARY_GET"; readonly projectId: string }
  | { readonly query: "BRANCHES_LIST"; readonly projectId: string }
  | { readonly query: "CHAPTERS_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "LEGACY_MAPPING_GET"; readonly sourceSystem: string; readonly externalType: string; readonly externalId: string; readonly sourceVersion?: string | undefined }
  | { readonly query: "REVISION_VECTOR_GET"; readonly scope: ProjectBranch; readonly chapterId?: string | undefined }
  | { readonly query: "DRAFT_GET"; readonly scope: NarrativeScope }
  | { readonly query: "SOURCE_REVISIONS_LIST"; readonly scope: NarrativeScope }
  | { readonly query: "HARD_STATE_GET"; readonly scope: ProjectBranch; readonly boundary?: NarrativeBoundary | undefined }
  | { readonly query: "NARRATIVE_STATE_GET"; readonly scope: ProjectBranch; readonly boundaryChapterId?: string | undefined; readonly includeKnowledge?: boolean | undefined; readonly recentCanonLimit?: number | undefined }
  | {
      readonly query: "CONTEXT_COMPILE";
      readonly scope: ProjectBranch;
      readonly profile: ContextProfile;
      readonly boundaryChapterId: string;
      readonly boundary?: NarrativeBoundary | undefined;
      readonly povCharacterEntityId?: string | undefined;
    }
  | {
      readonly query: "OPERATIONS_LIST";
      readonly filter?: {
        readonly status?: OperationStatus | undefined;
        readonly role?: LogicalRole | undefined;
        readonly scope?: ProjectBranch | undefined;
      } | undefined;
    }
  | { readonly query: "OPERATION_GET"; readonly operationId: string }
  | { readonly query: "EVENTS_LIST"; readonly operationId: string; readonly afterSequence?: number | undefined }
  | { readonly query: "REVIEWS_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "REVISION_HISTORY_GET"; readonly scope: ProjectBranch }
  | { readonly query: "DESIGN_CURRENT_GET"; readonly scope: ProjectBranch }
  | { readonly query: "PLAN_CURRENT_GET"; readonly scope: ProjectBranch }
  | { readonly query: "PLAN_DRIFT_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "REALIZATION_REPORT_GET"; readonly scope: ProjectBranch; readonly chapterId: string }
  | { readonly query: "PROMPT_DEFINITIONS_LIST" }
  | { readonly query: "PROMPT_REVISIONS_LIST"; readonly promptKey?: string | undefined }
  | { readonly query: "PROMPT_ACTIVE_GET"; readonly promptKey: string }
  | { readonly query: "PROMPT_BUNDLE_PREVIEW"; readonly role: LogicalRole }
  | { readonly query: "PROMPT_OPERATION_PROVENANCE_GET"; readonly operationId: string }
  | { readonly query: "NARRATIVE_EXPLORE"; readonly input: NarrativeExploreQuery }
  | { readonly query: "SYSTEM_LOGS_QUERY"; readonly filter?: SystemLogQuery | undefined }
  | { readonly query: "DIAGNOSTICS_SUMMARY_GET" }
  // Pi Session Runtime Queries (Wave 05)
  | { readonly query: "PI_SESSION_LIST"; readonly projectId?: string | undefined; readonly branchId?: string | undefined }
  | { readonly query: "PI_SESSION_GET"; readonly sessionId: string }
  | { readonly query: "PI_SESSION_HISTORY"; readonly sessionId: string }
  | { readonly query: "PI_COMMAND_LIST" }
  | { readonly query: "PI_SKILL_LIST"; readonly scope?: ResourceScope | undefined; readonly projectId?: string | undefined }
  | { readonly query: "PI_EXTENSION_LIST" }
  | { readonly query: "PI_SESSION_STATUS"; readonly sessionId: string }
  // Working Context & Artifact Queries (Wave 05 - W5-L02)
  | { readonly query: "WORKING_CONTEXT_SNAPSHOT_GET"; readonly snapshotId: string; readonly expectedProjectId?: string | undefined }
  | { readonly query: "WORKING_CONTEXT_CURRENT_GET"; readonly projectId: string; readonly branchId: string; readonly surface?: StudioSurface | undefined }
  | { readonly query: "ARTIFACT_GET"; readonly artifactId: string }
  | { readonly query: "ARTIFACT_LIST"; readonly sessionId?: string | undefined; readonly projectId?: string | undefined; readonly state?: ArtifactWorkbenchState | undefined }
  | { readonly query: "ARTIFACT_APPLY_ATTEMPT_GET"; readonly applyId: string }
  | { readonly query: "ARTIFACT_APPLY_ATTEMPTS_LIST"; readonly artifactId: string }
  | { readonly query: "CHAPTER_AUDIT_LATEST_GET"; readonly scope: ProjectBranch; readonly chapterId: string; readonly mode?: "FAST" | "FULL" | undefined }
  | { readonly query: "KNOWLEDGE_AUTHOR_DECISIONS_LIST"; readonly scope: ProjectBranch; readonly analysisRunId: string }
  // Retrieval Index Queries (Wave 05 - W5-L05)
  | { readonly query: "NARRATIVE_SEARCH"; readonly queryInput: NarrativeSearchQuery }
  | { readonly query: "NARRATIVE_SEARCH_STATS"; readonly scope: ProjectBranch }
  // Derived Narrative Graph Queries (Wave 05 - W5-L06)
  | { readonly query: "NARRATIVE_GRAPH_NEIGHBORHOOD"; readonly queryInput: GraphNeighborhoodQuery }
  | { readonly query: "NARRATIVE_GRAPH_STATS"; readonly scope: ProjectBranch }
  | { readonly query: "NARRATIVE_DERIVED_STATE_LIST"; readonly scope: ProjectBranch }
  // Derived Views Queries (Wave 05 - W5-L08)
  | { readonly query: "CANON_TIMELINE_GET"; readonly scope: ProjectBranch }
  | { readonly query: "ENTITIES_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "ENTITY_GET"; readonly entityId: string }
  | { readonly query: "ENTITY_LINEAGE_GET"; readonly entityId: string }
  | { readonly query: "MENTIONS_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "UNRESOLVED_MENTIONS_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "CHARACTER_KNOWLEDGE_LIST"; readonly scope: ProjectBranch; readonly entityId: string }
  | { readonly query: "READER_KNOWLEDGE_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "EVIDENCE_ANCHOR_GET"; readonly anchorId: string }
  // Pi Attachment Queries
  | { readonly query: "ATTACHMENT_GET"; readonly attachmentId: string }
  | { readonly query: "ATTACHMENT_LIST"; readonly filter?: ListPiAttachmentsQuery | undefined }
  // Pi Resource Queries
  | { readonly query: "PI_RESOURCE_LIST" }
  | { readonly query: "PI_INTENT_PREVIEW"; readonly text: string; readonly projectId?: string | undefined }
  | { readonly query: "PI_SKILL_GET"; readonly id: string; readonly scope?: ResourceScope | "bundled" | undefined; readonly projectId?: string | undefined }
  | { readonly query: "PI_MCP_SERVER_LIST" }
  // Temporal Wiki & Story Ledger Queries (Wave 06 - W6-L01)
  | { readonly query: "TEMPORAL_WIKI_LIST"; readonly queryInput: ListTemporalWikiQuery }
  | { readonly query: "TEMPORAL_WIKI_GET"; readonly entryId: string }
  | { readonly query: "STORY_LEDGER_GET"; readonly scope: ProjectBranch; readonly boundaryChapterId?: string | undefined; readonly boundaryChapterOrder?: number | undefined; readonly includeDraftOverlay?: boolean | undefined; readonly includeBoundaryState?: boolean | undefined }
  | { readonly query: "WIKI_CONTEXT_PREVIEW"; readonly request: WikiTriggerPreviewRequest }
  // Novel DeepWiki Thread & Relation Graph Queries (Wave 07 - W7-L01)
  | { readonly query: "WIKI_THREAD_LIST"; readonly queryInput: ListWikiThreadPagesQuery }
  | { readonly query: "WIKI_THREAD_GET"; readonly threadId: string }
  | { readonly query: "WIKI_GRAPH_GET"; readonly queryInput: WikiRelationGraphQuery }
  // Wave 8 NovelGraph Queries
  | { readonly query: "NOVEL_GRAPH_EXPLORE"; readonly input: NovelGraphExploreQuery }
  | {
      readonly query: "CHAPTER_IMPACT_BLAST_RADIUS";
      readonly scope: ProjectBranch;
      readonly chapterId: string;
      readonly terms?: readonly string[] | undefined;
      readonly includeDraftOverlay?: boolean | undefined;
      readonly filterChapterOrder?: number | undefined;
      readonly maxHits?: number | undefined;
    }
  | { readonly query: "NOVEL_GRAPH_PARAGRAPH_CONTEXT"; readonly input: NovelGraphParagraphContextQuery }
  // Wave 9 Queries
  | { readonly query: "WIKI_PROPOSALS_LIST"; readonly scope: ProjectBranch; readonly status?: WikiProposalStatus | undefined; readonly chapterId?: string | undefined; readonly onlyValidEvidence?: boolean | undefined }
  | { readonly query: "OPEN_LOOP_OVERRIDES_LIST"; readonly scope: ProjectBranch }
  | { readonly query: "CHAPTER_BEAT_CARD_GET"; readonly scope: ProjectBranch; readonly chapterId: string }
  | { readonly query: "CHAPTER_HANDOFF_PREVIEW_GET"; readonly scope: ProjectBranch; readonly fromChapterId: string; readonly includeDraftOverlay?: boolean | undefined }
  // Phase 1-4 Hierarchical Wiki Overview, Role Routing & Batch Chapter Overview Queries
  | {
      readonly query: "BOOK_WIKI_OVERVIEW_GET";
      readonly scope: ProjectBranch;
      readonly boundaryChapterId?: string | undefined;
      readonly boundaryChapterOrder?: number | undefined;
      readonly includeDraftOverlay?: boolean | undefined;
      readonly revealSpoilers?: boolean | undefined;
    }
  | { readonly query: "SETTINGS_ROLE_MODEL_OVERRIDES_GET" }
  | { readonly query: "CHAPTERS_OVERVIEW_LIST"; readonly scope: ProjectBranch };


export interface PiSessionTurnResult {
  readonly turnId: string;
  readonly text: string;
  readonly toolCalls: readonly { readonly id: string; readonly name: string; readonly arguments: Record<string, unknown> }[];
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedTokens?: number | undefined } | undefined;
  readonly chapterAudit?: { readonly auditId: string; readonly chapterId: string; readonly draftSnapshotId: string } | undefined;
  readonly injectedSkills?: readonly InjectedSkillReceipt[] | undefined;
}

export type RoleModelOverrides = Readonly<Partial<Record<LogicalRole, string>>>;

export type RuntimeCommandResult<C extends RuntimeCommand> =
  C["command"] extends "PI_SESSION_SEND" ? PiSessionTurnResult :
  C["command"] extends "DRAFT_SAVE" ? WorkingDraft :
  C["command"] extends "SOURCE_SUBMIT" ? SourceRevision :
  C["command"] extends "SOURCE_ACCEPT_COMPILE" ? SourceAcceptCompileResult :
  C["command"] extends "PROJECT_CREATE" ? { readonly project: ProjectRecord; readonly branch: BranchRecord } :
  C["command"] extends "PROJECT_METADATA_UPDATE" ? ProjectMetadata :
  C["command"] extends "PROJECT_REGISTER" ? ProjectRecord :
  C["command"] extends "BRANCH_REGISTER" ? BranchRecord :
  C["command"] extends "CHAPTER_REGISTER" ? ChapterRecord :
  C["command"] extends "CHAPTER_CREATE" ? ChapterRecord :
  C["command"] extends "LEGACY_MAPPING_PUT" ? LegacyObjectMapping :
  C["command"] extends "DESIGN_PROPOSE" ? DesignProposal :
  C["command"] extends "DESIGN_ACCEPT" ? DesignRevision :
  C["command"] extends "PLAN_PROPOSE" ? PlanProposal :
  C["command"] extends "PLAN_ACCEPT" ? PlanRevision :
  C["command"] extends "WORKING_CONTEXT_SNAPSHOT_PUT" ? WorkingContextSnapshot :
  C["command"] extends "ARTIFACT_CREATE" ? NarrativeArtifact :
  C["command"] extends "ARTIFACT_STATE_UPDATE" ? NarrativeArtifact :
  C["command"] extends "ARTIFACT_PREPARE_APPLY" ? ArtifactApplyPreparation :
  C["command"] extends "ARTIFACT_SAVE_APPLY_RESULT" ? ArtifactApplyResultReceipt :
  C["command"] extends "ARTIFACT_ACK_APPLY" ? NarrativeArtifact :
  C["command"] extends "ARTIFACT_FAIL_APPLY" ? NarrativeArtifact :
  C["command"] extends "CHAPTER_AUDIT_RUN" ? ChapterAuditReport :
  C["command"] extends "SEMANTIC_OVERRIDE_PUT" ? SemanticInterpretationOverride :
  C["command"] extends "KNOWLEDGE_CANDIDATE_DECIDE" ? import("./semantic.js").KnowledgeAuthorDecision :
  C["command"] extends "DRAFT_REPLAN_PROPOSE" ? DraftReplanResult :
  C["command"] extends "ATTACHMENT_CREATE" ? PiAttachmentRecord :
  C["command"] extends "ATTACHMENT_DELETE" ? { readonly success: boolean } :
  C["command"] extends "SOURCE_STRUCTURE_EXTRACT" ? unknown :
  C["command"] extends "SEMANTIC_REEVALUATE" ? ChapterAuditReport :
  C["command"] extends "PI_SKILL_SAVE" ? NormalizedSkillResource :
  C["command"] extends "PI_SKILL_DELETE" ? { readonly success: boolean } :
  C["command"] extends "PI_SKILL_TOGGLE" ? { readonly success: boolean } :
  C["command"] extends "PI_MCP_SERVER_SAVE" ? McpServerConfig :
  C["command"] extends "PI_MCP_SERVER_DELETE" ? { readonly success: boolean } :
  C["command"] extends "PI_MCP_SERVER_TOGGLE" ? { readonly success: boolean } :
  C["command"] extends "PI_MCP_SERVER_TEST" ? { readonly success: boolean; readonly message: string; readonly toolsCount?: number | undefined; readonly readToolNames?: readonly string[] | undefined } :
  C["command"] extends "TEMPORAL_WIKI_UPSERT" ? TemporalWikiEntry :
  C["command"] extends "TEMPORAL_WIKI_DELETE" ? { readonly success: boolean } :
  C["command"] extends "WIKI_PROGRESSION_APPEND" ? WikiProgressionEntry :
  C["command"] extends "CHAPTER_CONSOLIDATE_DRAFT" ? ChapterConsolidationResult :
  C["command"] extends "CHAPTER_LOCK_CANON_DIGEST" ? ChapterConsolidationResult :
  C["command"] extends "WIKI_THREAD_UPSERT" ? WikiThreadPage :
  C["command"] extends "WIKI_THREAD_DELETE" ? { readonly success: boolean } :
  C["command"] extends "WIKI_THREAD_DISCOVER" ? { readonly proposals: readonly WikiThreadDiscoveryProposal[]; readonly createdThreads: readonly WikiThreadPage[]; readonly usedLlm: boolean } :
  C["command"] extends "WIKI_THREAD_COMPILE" ? { readonly thread: WikiThreadPage; readonly usedLlm: boolean } :
  C["command"] extends "LIVE_STATE_OVERRIDE_PUT" ? ChapterDigestRecord :
  C["command"] extends "WIKI_PROPOSAL_DECIDE" ? { readonly proposal: WikiEntityProposal; readonly entry?: TemporalWikiEntry | undefined } :
  C["command"] extends "OPEN_LOOP_STATUS_SET" ? OpenLoopOverrideRecord :
  C["command"] extends "CHAPTER_BEAT_CARD_SAVE" ? ChapterBeatCard :
  C["command"] extends "CHAPTER_BEAT_DRIFT_CHECK" ? ChapterDriftCheckResult :
  C["command"] extends "CHAPTER_DETERMINISTIC_GATE_CHECK" ? ChapterDeterministicGateResult :
  C["command"] extends "CHAPTER_REVIEW_RUN" ? ChapterReviewRunResult :
  C["command"] extends "CHAPTER_EDITORIAL_PASS" ? ChapterEditorialPassSummary :
  C["command"] extends "SETTINGS_ROLE_MODEL_OVERRIDE_SET" ? RoleModelOverrides :
  unknown;

export type RuntimeQueryResult<Q extends RuntimeQuery> =
  Q["query"] extends "HEALTH_GET" ? RuntimeHealth :
  Q["query"] extends "PROFILES_LIST" ? readonly ModelProfileView[] :
  Q["query"] extends "PROJECTS_LIST" ? readonly ProjectRecord[] :
  Q["query"] extends "PROJECT_SUMMARIES_LIST" ? readonly ProjectSummary[] :
  Q["query"] extends "PROJECT_SUMMARY_GET" ? ProjectSummary | null :
  Q["query"] extends "BRANCHES_LIST" ? readonly BranchRecord[] :
  Q["query"] extends "CHAPTERS_LIST" ? readonly ChapterRecord[] :
  Q["query"] extends "LEGACY_MAPPING_GET" ? LegacyObjectMapping | null :
  Q["query"] extends "REVISION_VECTOR_GET" ? RevisionVector :
  Q["query"] extends "DRAFT_GET" ? WorkingDraft | null :
  Q["query"] extends "SOURCE_REVISIONS_LIST" ? readonly SourceRevision[] :
  Q["query"] extends "HARD_STATE_GET" ? HardNarrativeState :
  Q["query"] extends "NARRATIVE_STATE_GET" ? NarrativeStateView :
  Q["query"] extends "CONTEXT_COMPILE" ? ContextPackage :
  Q["query"] extends "OPERATIONS_LIST" ? readonly DurableOperation[] :
  Q["query"] extends "OPERATION_GET" ? DurableOperation | null :
  Q["query"] extends "EVENTS_LIST" ? readonly OperationEvent[] :
  Q["query"] extends "REVIEWS_LIST" ? readonly AuthorReviewItem[] :
  Q["query"] extends "REVISION_HISTORY_GET" ? readonly RevisionHistoryItem[] :
  Q["query"] extends "DESIGN_CURRENT_GET" ? DesignRevision | null :
  Q["query"] extends "PLAN_CURRENT_GET" ? PlanRevision | null :
  Q["query"] extends "PLAN_DRIFT_LIST" ? readonly PlanDriftReport[] :
  Q["query"] extends "PROMPT_OPERATION_PROVENANCE_GET" ? OperationProvenanceView | null :
  Q["query"] extends "REALIZATION_REPORT_GET" ? RealizationReport | null :
  Q["query"] extends "WORKING_CONTEXT_SNAPSHOT_GET" ? WorkingContextSnapshot | null :
  Q["query"] extends "WORKING_CONTEXT_CURRENT_GET" ? WorkingContextSnapshot | null :
  Q["query"] extends "ARTIFACT_GET" ? NarrativeArtifact | null :
  Q["query"] extends "ARTIFACT_LIST" ? readonly NarrativeArtifact[] :
  Q["query"] extends "ARTIFACT_APPLY_ATTEMPT_GET" ? ArtifactApplyAttemptView | null :
  Q["query"] extends "ARTIFACT_APPLY_ATTEMPTS_LIST" ? readonly ArtifactApplyAttemptView[] :
  Q["query"] extends "CHAPTER_AUDIT_LATEST_GET" ? ChapterAuditRunRecord | null :
  Q["query"] extends "KNOWLEDGE_AUTHOR_DECISIONS_LIST" ? readonly import("./semantic.js").KnowledgeAuthorDecision[] :
  Q["query"] extends "NARRATIVE_SEARCH" ? readonly NarrativeSearchResult[] :
  Q["query"] extends "NARRATIVE_SEARCH_STATS" ? SearchIndexStats :
  Q["query"] extends "NARRATIVE_GRAPH_NEIGHBORHOOD" ? GraphNeighborhoodResult :
  Q["query"] extends "NARRATIVE_GRAPH_STATS" ? GraphStats :
  Q["query"] extends "NARRATIVE_DERIVED_STATE_LIST" ? readonly DerivedProjectionBuildState[] :
  Q["query"] extends "CANON_TIMELINE_GET" ? readonly CanonEvent[] :
  Q["query"] extends "ENTITIES_LIST" ? readonly Entity[] :
  Q["query"] extends "ENTITY_GET" ? Entity | null :
  Q["query"] extends "ENTITY_LINEAGE_GET" ? readonly EntityLineageEvent[] :
  Q["query"] extends "MENTIONS_LIST" ? readonly Mention[] :
  Q["query"] extends "UNRESOLVED_MENTIONS_LIST" ? readonly Mention[] :
  Q["query"] extends "CHARACTER_KNOWLEDGE_LIST" ? readonly CharacterKnowledge[] :
  Q["query"] extends "READER_KNOWLEDGE_LIST" ? readonly ReaderKnowledge[] :
  Q["query"] extends "EVIDENCE_ANCHOR_GET" ? EvidenceAnchor | null :
  Q["query"] extends "ATTACHMENT_GET" ? PiAttachmentRecord | null :
  Q["query"] extends "ATTACHMENT_LIST" ? readonly PiAttachmentRecord[] :
  Q["query"] extends "PI_RESOURCE_LIST" ? readonly NormalizedResource[] :
  Q["query"] extends "PI_INTENT_PREVIEW" ? PiIntentPreview :
  Q["query"] extends "PI_SKILL_LIST" ? readonly NormalizedSkillResource[] :
  Q["query"] extends "PI_SKILL_GET" ? SkillDetail | null :
  Q["query"] extends "PI_MCP_SERVER_LIST" ? readonly McpServerConfig[] :
  Q["query"] extends "TEMPORAL_WIKI_LIST" ? readonly TemporalWikiEntry[] :
  Q["query"] extends "TEMPORAL_WIKI_GET" ? TemporalWikiEntry | null :
  Q["query"] extends "STORY_LEDGER_GET" ? StoryProgressLedger :
  Q["query"] extends "WIKI_CONTEXT_PREVIEW" ? WikiTriggerPreviewResult :
  Q["query"] extends "WIKI_THREAD_LIST" ? readonly WikiThreadPage[] :
  Q["query"] extends "WIKI_THREAD_GET" ? WikiThreadPage | null :
  Q["query"] extends "WIKI_GRAPH_GET" ? WikiRelationGraphResult :
  Q["query"] extends "NOVEL_GRAPH_EXPLORE" ? NovelGraphExploreResult :
  Q["query"] extends "CHAPTER_IMPACT_BLAST_RADIUS" ? ChapterBlastRadiusResult :
  Q["query"] extends "NOVEL_GRAPH_PARAGRAPH_CONTEXT" ? NovelGraphParagraphContextResult :
  Q["query"] extends "WIKI_PROPOSALS_LIST" ? readonly WikiEntityProposal[] :
  Q["query"] extends "OPEN_LOOP_OVERRIDES_LIST" ? readonly OpenLoopOverrideRecord[] :
  Q["query"] extends "CHAPTER_BEAT_CARD_GET" ? ChapterBeatCard | null :
  Q["query"] extends "CHAPTER_HANDOFF_PREVIEW_GET" ? ChapterHandoffPreviewResult :
  Q["query"] extends "BOOK_WIKI_OVERVIEW_GET" ? BookWikiOverview :
  Q["query"] extends "SETTINGS_ROLE_MODEL_OVERRIDES_GET" ? RoleModelOverrides :
  Q["query"] extends "CHAPTERS_OVERVIEW_LIST" ? readonly ChapterOverviewItem[] :
  unknown;

// --- Request & Response Envelopes ---

export interface CommandEnvelope<T extends RuntimeCommand = RuntimeCommand> {
  readonly commandId: string;
  readonly timestamp: number;
  readonly expectedRevisions?: AgentRevisionBinding | undefined;
  readonly payload: T;
}

export interface CommandResponse<T = unknown> {
  readonly commandId: string;
  readonly success: boolean;
  readonly data?: T | undefined;
  readonly error?: {
    readonly code: RuntimeErrorCode | string;
    readonly message: string;
    readonly details?: unknown | undefined;
  } | undefined;
}

export interface QueryEnvelope<T extends RuntimeQuery = RuntimeQuery> {
  readonly queryId?: string | undefined;
  readonly payload: T;
}

export interface QueryResponse<T = unknown> {
  readonly success: boolean;
  readonly data?: T | undefined;
  readonly error?: {
    readonly code: RuntimeErrorCode | string;
    readonly message: string;
    readonly details?: unknown | undefined;
  } | undefined;
}

// --- SSE Event Stream ---

export type RuntimeStreamEvent =
  | { readonly type: "operation_event"; readonly event: OperationEvent }
  | { readonly type: "review_created"; readonly item: AuthorReviewItem }
  | { readonly type: "review_resolved"; readonly itemId: string; readonly decision: "ACCEPT" | "REJECT" }
  | { readonly type: "health_changed"; readonly health: RuntimeHealth }
  | { readonly type: "heartbeat"; readonly timestamp: number };

// --- Pi Session Types (Wave 05) ---

export interface PiSessionRecord {
  readonly sessionId: string;
  readonly piSessionRef: string;
  readonly projectId: string | null;
  readonly branchId: string | null;
  readonly title: string;
  readonly defaultRole: string | null;
  readonly modelProfileId: string | null;
  readonly resourceRoot: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastOpenedAt?: number | null;
}

export interface PiSessionHistoryEntry {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly content: string;
  readonly name?: string | undefined;
  readonly toolCallId?: string | undefined;
  readonly toolError?: boolean | undefined;
  readonly toolCalls?: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }[] | undefined;
  readonly timestamp: number;
  readonly metadata?: Record<string, unknown> | undefined;
}

export type PiStreamEvent =
  | { readonly type: "chapter_audit_completed"; readonly projectId: string; readonly branchId: string; readonly chapterId: string; readonly auditId: string; readonly draftSnapshotId: string }
  | { readonly type: "text_delta"; readonly text: string; readonly partialText: string }
  | { readonly type: "tool_start"; readonly toolName: string; readonly toolCallId: string; readonly args: Record<string, unknown> }
  | { readonly type: "tool_end"; readonly toolName: string; readonly toolCallId: string; readonly success: boolean; readonly result?: unknown }
  | { readonly type: "artifact_created"; readonly artifact: NarrativeArtifact }
  | { readonly type: "turn_start"; readonly sessionId: string; readonly turnId: string }
  | { readonly type: "turn_end"; readonly sessionId: string; readonly turnId: string; readonly responseText: string }
  | { readonly type: "status"; readonly status: string; readonly detail?: string }
  | { readonly type: "error"; readonly message: string; readonly code?: string };



