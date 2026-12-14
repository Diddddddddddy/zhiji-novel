import { reactive, ref } from 'vue'
import {
  HttpStudioTransport,
  type AuthorReviewItem,
  type HardNarrativeState,
  type NarrativeScope,
  type ProjectBranch,
  type ProjectRecord,
  type ProjectMetadata,
  type ProjectSummary,
  type AgentExecutionMode,
  type NarrativeAgentOperationType,
  type BranchRecord,
  type ChapterRecord,
  type RevisionVector,
  type LegacyObjectMapping,
  type RuntimeHealth,
  type SourceAcceptCompileResult,
  type SourceRevision,
  type WorkingDraft,
  type ModelProfileView,
  type SaveModelProfileInput,
  type DesignArtifact,
  type DesignDomain,
  type DesignConstraint,
  type DesignConstraintType,
  type DesignSecretMetadata,
  type DesignVisibilityLevel,
  type DesignChangeSet,
  type DesignProposal,
  type DesignRevision,
  type BookContract,
  type VolumeContract,
  type StoryArc,
  type ArcType,
  type PlotNode,
  type ChapterContract,
  type SceneDetail,
  type PlanConstraint,
  type PlanConstraintType,
  type PlanMaturityState,
  type PlanChangeSet,
  type PlanProposal,
  type PlanRevision,
  type ContextPackage,
  type ContextProfile,
  type PlanDriftReport,
  type RealizationReport,
  type PromptDefinition,
  type PromptRevision,
  type PromptLayerKind,
  type ResolvedPromptBundle,
  type OperationProvenanceView,
  type DurableOperation,
  type OperationEvent,
  type FindingResolutionInput,
  type NarrativeExploreQuery,
  type NarrativeExploreResult,
  type SystemLogEvent,
  type SystemLogQuery,
  type DiagnosticsSummary,
  type LogicalRole,
  type WorkingContextSnapshot,
  type StudioSurface,
  type WorkingContextCaptureInput,
  type NarrativeArtifact,
  type ArtifactKind,
  type ArtifactWorkbenchState,
  type CreateArtifactInput,
  type ArtifactApplyPreparation,
  type ArtifactApplyResultReceipt,
  type ArtifactApplyAttemptView,
  type ChapterAuditRequest,
  type ChapterAuditReport,
  type ChapterAuditRunRecord,
  type SemanticInterpretationOverride,
  type CanonEvent,
  type Entity,
  type EntityLineageEvent,
  type Mention,
  type CharacterKnowledge,
  type ReaderKnowledge,
  type EvidenceAnchor,
  type DependencyEdge,
  type GraphNeighborhoodQuery,
  type GraphNeighborhoodResult,
  type GraphStats,
  type DerivedProjectionBuildState,
  type NarrativeSearchQuery,
  type NarrativeSearchResult,
  type SearchNamespace,
  type PiAttachmentRecord,
  type CreatePiAttachmentInput,
  type ListPiAttachmentsQuery,
  type StructuredSourceRecipe,
  type DiscussionTurnInput,
  type NormalizedResource,
  type NormalizedSkillResource,
  type SkillDetail,
  type SaveSkillInput,
  type DeleteSkillInput,
  type ToggleSkillInput,
  type McpServerConfig,
  type McpToolInfo,
  type ResourceScope,
  DESIGN_DOMAINS,
  DESIGN_CONSTRAINT_TYPES,
  DESIGN_VISIBILITY_LEVELS,
  ARC_TYPES,
  PLAN_MATURITY_STATES,
  PLAN_CONSTRAINT_TYPES,
  WIKI_CATEGORIES,
  WIKI_CATEGORY_LABELS,
  WIKI_VISIBILITIES,
  WIKI_AUTHORITY_TIERS,
  CHAPTER_LIFECYCLE_STATES,
  mapDesignDomainToWikiCategory,
  type TemporalWikiEntry,
  type UpsertTemporalWikiEntryInput,
  type UpsertWikiProgressionInput,
  type ListTemporalWikiQuery,
  type WikiCategory,
  type WikiVisibility,
  type WikiAuthorityTier,
  type ChapterLifecycleState,
  type WikiProgressionEntry,
  type WikiBacklinkRef,
  type ChapterDigestRecord,
  type StoryProgressLedger,
  type StoryLedgerChapterSummary,
  type WikiTriggerPreviewRequest,
  type WikiTriggerPreviewResult,
  type TriggeredWikiItem,
  type ChapterConsolidationResult,
  type WikiCompilerLens,
  type WikiThreadOrigin,
  type WikiThreadCitation,
  type WikiThreadPage,
  type UpsertWikiThreadPageInput,
  type ListWikiThreadPagesQuery,
  type WikiThreadDiscoveryProposal,
  type WikiGraphNode,
  type WikiGraphEdge,
  type WikiRelationGraphQuery,
  type WikiRelationGraphResult,
  type ChapterOpenLoopItem,
  type ResolvedOpenLoopRecord,
  type NarrativeStatePatch,
  type NarrativeStatePatchKind,
  type LiveCharacterLifeStatus,
  type LiveNarrativeStateSnapshot,
  type ChapterParagraphChunk,
  type NovelGraphExploreQuery,
  type NovelGraphExploreResult,
  type NovelGraphVerbatimSpan,
  type ChapterBlastRadiusHit,
  type ChapterBlastSummaryItem,
  type ChapterBlastRadiusResult,
  type NovelGraphParagraphContextQuery,
  type NovelGraphParagraphContextResult,
  type WikiProposalEntityKind,
  type WikiProposalSignificance,
  type WikiProposalStatus,
  type WikiEntityProposal,
  type DecideWikiProposalInput,
  type OpenLoopOverrideStatus,
  type OpenLoopOverrideRecord,
  type SupersededOpenLoopRecord,
  type ChapterBeatCardStatus,
  type ChapterBeatCard,
  type ChapterHandoffPreviewResult,
  type SaveChapterBeatCardInput,
  type ChapterDriftFinding,
  type ChapterDriftCheckResult
} from '@narrative-os/studio/http'

export type {
  DesignArtifact,
  DesignDomain,
  DesignConstraint,
  DesignConstraintType,
  DesignSecretMetadata,
  DesignVisibilityLevel,
  DesignChangeSet,
  DesignProposal,
  DesignRevision,
  BookContract,
  VolumeContract,
  StoryArc,
  ArcType,
  PlotNode,
  ChapterContract,
  SceneDetail,
  PlanConstraint,
  PlanConstraintType,
  PlanMaturityState,
  PlanChangeSet,
  PlanProposal,
  PlanRevision,
  PlanDriftReport,
  RealizationReport,
  CanonEvent,
  Entity,
  EntityLineageEvent,
  Mention,
  CharacterKnowledge,
  ReaderKnowledge,
  EvidenceAnchor,
  DependencyEdge,
  GraphNeighborhoodQuery,
  GraphNeighborhoodResult,
  GraphStats,
  NarrativeSearchQuery,
  NarrativeSearchResult,
}
export {
  DESIGN_DOMAINS,
  DESIGN_CONSTRAINT_TYPES,
  DESIGN_VISIBILITY_LEVELS,
  ARC_TYPES,
  PLAN_MATURITY_STATES,
  PLAN_CONSTRAINT_TYPES,
  WIKI_CATEGORIES,
  WIKI_CATEGORY_LABELS,
  WIKI_VISIBILITIES,
  WIKI_AUTHORITY_TIERS,
  CHAPTER_LIFECYCLE_STATES,
  mapDesignDomainToWikiCategory,
}
export type {
  TemporalWikiEntry,
  UpsertTemporalWikiEntryInput,
  UpsertWikiProgressionInput,
  ListTemporalWikiQuery,
  WikiCategory,
  WikiVisibility,
  WikiAuthorityTier,
  ChapterLifecycleState,
  WikiProgressionEntry,
  WikiBacklinkRef,
  ChapterDigestRecord,
  StoryProgressLedger,
  StoryLedgerChapterSummary,
  WikiTriggerPreviewRequest,
  WikiTriggerPreviewResult,
  TriggeredWikiItem,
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
  ChapterOpenLoopItem,
  ResolvedOpenLoopRecord,
  NarrativeStatePatch,
  NarrativeStatePatchKind,
  LiveNarrativeStateSnapshot,
  NovelGraphExploreQuery,
  NovelGraphExploreResult,
  NovelGraphVerbatimSpan,
  ChapterBlastRadiusHit,
  ChapterBlastSummaryItem,
  ChapterBlastRadiusResult,
  NovelGraphParagraphContextQuery,
  NovelGraphParagraphContextResult,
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
  ChapterDriftCheckResult,
  ChapterHandoffPreviewResult
}
export type { NarrativeScope, ProjectBranch, RevisionVector, ChapterRecord } from '@narrative-os/studio/http'
export { computeWorkingTextHash } from '@narrative-os/contracts/browser'
export type NarrativeCompileResult = SourceAcceptCompileResult

import {
  buildClientFallbackBookWikiOverview,
  type BookWikiOverview,
  type BookWikiEntityOverviewItem,
  type BookWikiOverviewStats,
  type VolumeWikiOverview,
  type VolumeStateChangeItem,
  type ChapterWikiCard,
  type ChapterWikiEntityRef,
  type ChapterWikiStateChange,
  type VerbatimQuoteRecord,
} from '@/utils/book-wiki-fallback'

export type {
  BookWikiOverview,
  BookWikiEntityOverviewItem,
  BookWikiOverviewStats,
  VolumeWikiOverview,
  VolumeStateChangeItem,
  ChapterWikiCard,
  ChapterWikiEntityRef,
  ChapterWikiStateChange,
  VerbatimQuoteRecord,
}

export interface BookWikiOverviewOptions {
  readonly boundaryChapterId?: string
  readonly boundaryChapterOrder?: number
  readonly includeDraftOverlay?: boolean
  readonly revealSpoilers?: boolean
}

export interface ChapterOverviewItem {
  readonly projectId?: string
  readonly branchId?: string
  readonly chapterId: string
  readonly narrativeOrder: number
  readonly title: string
  readonly createdAt?: number
  readonly sourceStatus: 'DRAFTING' | 'SOURCE_SUBMITTED' | 'SOURCE_ACCEPTED'
  readonly status: 'DRAFTING' | 'SOURCE_SUBMITTED' | 'SOURCE_ACCEPTED' | 'CANONIZED'
  readonly draftVersion: number | null
  readonly draftCharCount: number
  readonly draftHash?: string | null
  readonly acceptedRevisionId: string | null
  readonly acceptedCharCount: number
  readonly volumeNumber: number
  readonly volumeTitle: string
}

export interface DeterministicGateFinding {
  readonly code: string
  readonly severity: 'P0' | 'P1'
  readonly message: string
  readonly evidence?: string
}

export interface StyleDiagnosticAlert {
  readonly code: string
  readonly count: number
  readonly samples: readonly string[]
  readonly note: string
}

export interface DeterministicChapterGateResult {
  readonly chapterId?: string | null
  readonly chapterOrder?: number
  readonly checkedCharCount?: number
  readonly passed: boolean
  readonly canPromoteCanon: boolean
  readonly p0Findings: readonly DeterministicGateFinding[]
  readonly p1Findings: readonly DeterministicGateFinding[]
  readonly styleAlerts: readonly StyleDiagnosticAlert[]
}

export interface LiteraryQualityReview {
  readonly literaryScore: number
  readonly literaryVerdict: 'STRONG' | 'ACCEPTABLE' | 'NEEDS_POLISH'
  readonly characterCharmAndVoice: string
  readonly proseAndPacingNote: string
  readonly seamAndRedundancyIssues: readonly string[]
}

export interface AdversarialCriticModelOutput {
  readonly rawScore: number
  readonly rawVerdict: 'PASS' | 'REVISE'
  readonly dimensionScores?: {
    readonly logicAndCausality?: number
    readonly characterAndAgency?: number
    readonly genrePayoff?: number
    readonly proseNaturalness?: number
    readonly continuityAndState?: number
  }
  readonly literaryReview?: LiteraryQualityReview
  readonly strengthsToKeep: readonly string[]
  readonly p0Issues: readonly string[]
  readonly p1Issues: readonly string[]
  readonly p2Issues: readonly string[]
  readonly minimalFixPlan: string
}

export interface AdversarialCriticReport {
  readonly score: number
  readonly rawModelScore: number | null
  readonly verdict: 'PASS' | 'REVISE'
  readonly canPromoteCanon: boolean
  readonly vetoedByP0: boolean
  readonly engineeringPassed: boolean
  readonly deterministicGate: DeterministicChapterGateResult
  readonly literaryReview: LiteraryQualityReview | null
  readonly modelReview: AdversarialCriticModelOutput | null
  readonly mergedP0Issues: readonly string[]
  readonly criticModelId: string | null
  readonly usage?: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens?: number
  }
}

export interface ChapterEditorialPassResult {
  readonly chapterOrder: number
  readonly chapterTitle: string
  readonly editedText: string
  readonly originalChars: number
  readonly editedChars: number
  readonly compressionPct: number
  readonly modelId: string
  readonly latencyMs: number
  readonly usage: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly totalTokens: number
  }
  readonly engineeringGateBefore: DeterministicChapterGateResult
  readonly engineeringGateAfter: DeterministicChapterGateResult
}


export type NarrativeHealth = RuntimeHealth | {
  status: 'OFFLINE' | 'RECONNECTING' | 'STALE_SESSION'
  dbConnected: false
  authorityReady: false
  modelConfigured: false
  activeProfileId: null
  reasons: readonly RuntimeHealth['reasons'][number][]
  version: ''
  uptimeSeconds: 0
}

const OFFLINE: NarrativeHealth = {
  status: 'OFFLINE',
  dbConnected: false,
  authorityReady: false,
  modelConfigured: false,
  activeProfileId: null,
  reasons: [],
  version: '',
  uptimeSeconds: 0,
}

const unavailable = (status: 'OFFLINE' | 'RECONNECTING' | 'STALE_SESSION'): NarrativeHealth => ({
  ...OFFLINE,
  status,
})

// `localhost` remains loopback while working in Chromium's local-development
// context as well as in the desktop webview.  Runtime CORS pins this exact
// origin rather than accepting arbitrary localhost ports.
let transport = new HttpStudioTransport({ baseUrl: 'http://localhost:8787' })

/** Desktop sidecar supplies a per-launch loopback port; web development retains 8787. */
export const configureNarrativeRuntime = (baseUrl: string) => {
  transport = new HttpStudioTransport({ baseUrl })
}

export const getRuntimeTransport = (): HttpStudioTransport => transport
type AgentRole = LogicalRole

class NarrativeOsClient {
  targetSurfaceForArtifact(kind: ArtifactKind): StudioSurface {
    switch (kind) {
      case 'DESIGN_PROPOSAL':
      case 'RESEARCH_ARTIFACT': return 'DESIGN'
      case 'PLAN_PROPOSAL': return 'PLAN'
      case 'WORKING_DRAFT_CANDIDATE':
      case 'REVISION_PROPOSAL': return 'MANUSCRIPT'
      case 'REVIEW_FINDING': return 'REVIEW'
    }
    throw new Error(`Unknown artifact kind: ${kind}`)
  }
  get baseUrl() { return transport.baseUrl }
  get hasSession() { return Boolean(transport.sessionId) }

  async bootstrapSession(capability: string): Promise<boolean> {
    await transport.exchangeBootstrapCapability(capability)
    return true
  }

  async bootstrapSessionFromLocation(): Promise<boolean> {
    const url = new URL(window.location.href)
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''))
    // Query form survives history-mode route initialization in Chromium/Tauri.
    // Keep the fragment form for compatibility with existing launchers.
    const capability = url.searchParams.get('bootstrap') ?? hashParams.get('bootstrap')
    if (!capability) return this.hasSession
    url.searchParams.delete('bootstrap')
    hashParams.delete('bootstrap')
    const remainingHash = hashParams.toString()
    history.replaceState(null, '', `${url.pathname}${url.search}${remainingHash ? `#${remainingHash}` : ''}`)
    await this.bootstrapSession(capability)
    return true
  }

  async checkHealth(): Promise<NarrativeHealth> {
    try {
      const res = await fetch(`${transport.baseUrl}/health`)
      if (!res.ok) return unavailable('OFFLINE')
      if (!this.hasSession) return unavailable('STALE_SESSION')
      return await res.json() as RuntimeHealth
    } catch {
      return { ...OFFLINE }
    }
  }

  saveDraft(
    scope: NarrativeScope,
    title: string,
    content: string,
    expectedDraftVersion = 0,
    editorDocument?: unknown,
    requestId?: string,
  ): Promise<WorkingDraft> {
    return transport.command(
      {
        command: 'DRAFT_SAVE', scope, title, content, expectedDraftVersion,
        ...(editorDocument === undefined ? {} : { editorDocument, documentFormatVersion: 'tiptap-json-v1' }),
      },
      requestId ? { requestId } : undefined,
    )
  }

  createProject(name: string, requestId?: string): Promise<{ project: ProjectRecord; branch: BranchRecord }> {
    return transport.command({ command: 'PROJECT_CREATE', name }, requestId ? { requestId } : undefined)
  }

  listProjects(): Promise<readonly ProjectRecord[]> {
    return transport.query({ query: 'PROJECTS_LIST' })
  }

  listProjectSummaries(): Promise<readonly ProjectSummary[]> {
    return transport.query({ query: 'PROJECT_SUMMARIES_LIST' })
  }

  getProjectSummary(projectId: string): Promise<ProjectSummary | null> {
    return transport.query({ query: 'PROJECT_SUMMARY_GET', projectId })
  }

  updateProjectMetadata(metadata: Omit<ProjectMetadata, 'updatedAt'>): Promise<ProjectMetadata> {
    return transport.command({ command: 'PROJECT_METADATA_UPDATE', metadata })
  }

  async uploadProjectCover(projectId: string, file: File): Promise<string> {
    const sessionId = transport.sessionId
    if (!sessionId) throw new Error('[STALE_SESSION] 请重新启动 Studio 后再上传封面')
    const response = await fetch(`${transport.baseUrl}/api/projects/${encodeURIComponent(projectId)}/cover`, {
      method: 'POST', headers: { 'Content-Type': file.type, 'X-Session-ID': sessionId }, body: file,
    })
    const body = await response.json() as { coverAssetRef?: string; error?: { code?: string; message?: string } }
    if (!response.ok || !body.coverAssetRef) throw new Error(`[${body.error?.code ?? 'HTTP_ERROR'}] ${body.error?.message ?? '封面上传失败'}`)
    return body.coverAssetRef
  }

  async loadProjectCover(projectId: string, coverAssetRef: string): Promise<string> {
    const sessionId = transport.sessionId
    if (!sessionId) throw new Error('[STALE_SESSION] 请重新启动 Studio 后再读取封面')
    const query = new URLSearchParams({ ref: coverAssetRef })
    const response = await fetch(`${transport.baseUrl}/api/projects/${encodeURIComponent(projectId)}/cover?${query}`, {
      headers: { 'X-Session-ID': sessionId },
    })
    if (!response.ok) throw new Error('无法读取作品封面')
    return URL.createObjectURL(await response.blob())
  }

  listBranches(projectId: string): Promise<readonly BranchRecord[]> {
    return transport.query({ query: 'BRANCHES_LIST', projectId })
  }

  registerChapter(scope: NarrativeScope, title: string, narrativeOrder?: number): Promise<ChapterRecord> {
    return transport.command({
      command: 'CHAPTER_REGISTER', scope, title,
      ...(narrativeOrder === undefined ? {} : { narrativeOrder }),
    })
  }

  createChapter(scope: ProjectBranch, title: string, requestId: string): Promise<ChapterRecord> {
    return transport.command({ command: 'CHAPTER_CREATE', scope, title }, { requestId })
  }

  getLegacyMapping(externalType: string, externalId: string, sourceVersion = ''): Promise<LegacyObjectMapping | null> {
    return transport.query({
      query: 'LEGACY_MAPPING_GET', sourceSystem: 'easy-writing', externalType, externalId, sourceVersion,
    })
  }

  putLegacyMapping(mapping: Omit<LegacyObjectMapping, 'createdAt'>): Promise<LegacyObjectMapping> {
    return transport.command({ command: 'LEGACY_MAPPING_PUT', mapping })
  }

  listChapters(scope: ProjectBranch): Promise<readonly ChapterRecord[]> {
    return transport.query({ query: 'CHAPTERS_LIST', scope })
  }

  getRevisionVector(scope: ProjectBranch, chapterId?: string): Promise<RevisionVector> {
    return transport.query({ query: 'REVISION_VECTOR_GET', scope, ...(chapterId ? { chapterId } : {}) })
  }

  getDraft(scope: NarrativeScope): Promise<WorkingDraft | null> {
    return transport.query({ query: 'DRAFT_GET', scope })
  }

  listSourceRevisions(scope: NarrativeScope): Promise<readonly SourceRevision[]> {
    return transport.query({ query: 'SOURCE_REVISIONS_LIST', scope })
  }

  submitSource(
    scope: NarrativeScope,
    semantic?: { analysisRunId: string; interpretationVersion: string },
    options?: { expectedDraftVersion?: number; expectedContentHash?: string }
  ): Promise<SourceRevision> {
    return transport.command({
      command: 'SOURCE_SUBMIT',
      scope,
      ...(semantic ? { semanticAnalysisRunId: semantic.analysisRunId, semanticInterpretationVersion: semantic.interpretationVersion } : {}),
      ...(options?.expectedDraftVersion !== undefined ? { expectedDraftVersion: options.expectedDraftVersion } : {}),
      ...(options?.expectedContentHash ? { expectedContentHash: options.expectedContentHash } : {})
    })
  }

  acceptAndCompile(scope: NarrativeScope, sourceRevisionId: string, autoActivate = true, semantic?: { analysisRunId: string; interpretationVersion: string }): Promise<SourceAcceptCompileResult> {
    return transport.command({
      command: 'SOURCE_ACCEPT_COMPILE', scope, sourceRevisionId, autoActivate,
      ...(semantic ? { semanticAnalysisRunId: semantic.analysisRunId, semanticInterpretationVersion: semantic.interpretationVersion } : {})
    })
  }

  proposeDesign(scope: ProjectBranch, changeSet: DesignChangeSet) {
    return transport.command({ command: 'DESIGN_PROPOSE', scope, changeSet }) as Promise<DesignProposal>
  }

  acceptDesign(proposalId: string, expectedCurrentRevisionId: string | null) {
    return transport.command({ command: 'DESIGN_ACCEPT', proposalId, expectedCurrentRevisionId }) as Promise<DesignRevision>
  }

  async commitDesignChangeSet(scope: ProjectBranch, changeSet: DesignChangeSet): Promise<DesignRevision> {
    const proposal = await this.proposeDesign(scope, changeSet)
    return await this.acceptDesign(proposal.id, changeSet.baseRevisionId)
  }

  requestArchitectSuggestion(scope: ProjectBranch, task: string, modelProfileId?: string) {
    return this.runAgentOperation(scope, '', task, 'ARCHITECT', modelProfileId, true)
  }


  proposePlan(scope: ProjectBranch, changeSet: PlanChangeSet) {
    return transport.command({ command: 'PLAN_PROPOSE', scope, changeSet }) as Promise<PlanProposal>
  }

  acceptPlan(proposalId: string, expectedCurrentRevisionId: string | null) {
    return transport.command({ command: 'PLAN_ACCEPT', proposalId, expectedCurrentRevisionId }) as Promise<PlanRevision>
  }

  async commitPlanChangeSet(scope: ProjectBranch, changeSet: PlanChangeSet): Promise<PlanRevision> {
    const proposal = await this.proposePlan(scope, changeSet)
    return await this.acceptPlan(proposal.id, changeSet.baseRevisionId)
  }

  requestPlannerSuggestion(scope: ProjectBranch, task: string, modelProfileId?: string) {
    return this.runAgentOperation(scope, '', task, 'PLANNER', modelProfileId, true)
  }

  getHardState(scope: ProjectBranch): Promise<HardNarrativeState> {
    return transport.query({ query: 'HARD_STATE_GET', scope })
  }

  getCurrentDesign(scope: ProjectBranch) {
    return transport.query({ query: 'DESIGN_CURRENT_GET', scope }) as Promise<DesignRevision | null>
  }

  getCurrentPlan(scope: ProjectBranch) {
    return transport.query({ query: 'PLAN_CURRENT_GET', scope }) as Promise<PlanRevision | null>
  }

  compileContext(scope: ProjectBranch, boundaryChapterId: string, profile: ContextProfile = 'WRITER') {
    return transport.query({ query: 'CONTEXT_COMPILE', scope, boundaryChapterId, profile }) as Promise<ContextPackage>
  }

  listPlanDrift(scope: ProjectBranch) {
    return transport.query({ query: 'PLAN_DRIFT_LIST', scope }) as Promise<readonly PlanDriftReport[]>
  }

  getRealization(scope: ProjectBranch, chapterId: string) {
    return transport.query({ query: 'REALIZATION_REPORT_GET', scope, chapterId }) as Promise<RealizationReport | null>
  }

  listReviews(scope: ProjectBranch): Promise<readonly AuthorReviewItem[]> {
    return transport.query({ query: 'REVIEWS_LIST', scope }) as Promise<readonly AuthorReviewItem[]>
  }

  acceptReview(itemId: string, decisionOperationId?: string) {
    return transport.command({ command: 'REVIEW_ACCEPT', itemId, ...(decisionOperationId ? { decisionOperationId } : {}) })
  }
  rejectReview(itemId: string, reason: string) { return transport.command({ command: 'REVIEW_REJECT', itemId, reason }) }
  resolveFinding(resolution: FindingResolutionInput) { return transport.command({ command: 'REVIEW_RESOLVE_FINDING', resolution }) }
  async getReview(itemId: string, scope?: ProjectBranch): Promise<AuthorReviewItem | null> {
    if (scope) {
      const items = await this.listReviews(scope)
      return items.find(item => item.id === itemId) ?? null
    }
    return null
  }
  async resolveReview(itemId: string, options: { kind: string; reason?: string; decisionOperationId?: string; actor?: unknown }) {
    if (options.kind.toUpperCase() === 'REJECT') {
      return this.rejectReview(itemId, options.reason || 'Rejected by author')
    }
    return this.acceptReview(itemId, options.decisionOperationId)
  }

  listProfiles() {
    return transport.query({ query: 'PROFILES_LIST' }) as Promise<readonly ModelProfileView[]>
  }

  saveProfile(profile: SaveModelProfileInput) {
    return transport.command({ command: 'PROFILE_SAVE', profile }) as Promise<ModelProfileView>
  }

  testProfile(profileId: string) {
    return transport.command({ command: 'PROFILE_TEST_CONNECTION', profileId }) as Promise<{ success: boolean; latencyMs?: number; error?: string }>
  }

  deleteProfile(profileId: string) {
    return transport.command({ command: 'PROFILE_DELETE', profileId })
  }

  setActiveProfile(profileId: string) {
    return transport.command({ command: 'PROFILE_SET_ACTIVE', profileId })
  }

  generateImage(prompt: string, profileId?: string, size?: string, quality?: string) {
    return transport.command({
      command: 'PROFILE_IMAGE_GENERATE', prompt,
      ...(profileId ? { profileId } : {}),
      ...(size ? { size } : {}),
      ...(quality ? { quality } : {}),
    }) as Promise<{ b64Json?: string; remoteUrl?: string }>
  }

  listPromptDefinitions(): Promise<readonly PromptDefinition[]> { return transport.query({ query: 'PROMPT_DEFINITIONS_LIST' }) as Promise<readonly PromptDefinition[]> }
  listPromptRevisions(promptKey?: string): Promise<readonly PromptRevision[]> { return transport.query({ query: 'PROMPT_REVISIONS_LIST', ...(promptKey ? { promptKey } : {}) }) as Promise<readonly PromptRevision[]> }
  getActivePrompt(promptKey: string): Promise<PromptRevision | null> { return transport.query({ query: 'PROMPT_ACTIVE_GET', promptKey }) as Promise<PromptRevision | null> }
  previewPromptBundle(role: PromptDefinition['role'] extends infer R ? Exclude<R, null | undefined> : never): Promise<ResolvedPromptBundle> { return transport.query({ query: 'PROMPT_BUNDLE_PREVIEW', role }) as Promise<ResolvedPromptBundle> }
  createPromptRevision(input: { promptKey: string; layerKind: PromptLayerKind; role?: PromptDefinition['role']; content: string; parentRevisionId?: string | null }): Promise<PromptRevision> { return transport.command({ command: 'PROMPT_REVISION_CREATE', ...input }) as Promise<PromptRevision> }
  activatePromptRevision(promptRevisionId: string): Promise<PromptRevision> { return transport.command({ command: 'PROMPT_REVISION_ACTIVATE', promptRevisionId }) as Promise<PromptRevision> }
  archivePromptRevision(promptRevisionId: string): Promise<PromptRevision> { return transport.command({ command: 'PROMPT_REVISION_ARCHIVE', promptRevisionId }) as Promise<PromptRevision> }
  restoreDefaultPrompt(promptKey: string): Promise<PromptRevision> { return transport.command({ command: 'PROMPT_RESTORE_DEFAULT', promptKey }) as Promise<PromptRevision> }
  getOperation(operationId: string): Promise<DurableOperation | null> { return transport.query({ query: 'OPERATION_GET', operationId }) as Promise<DurableOperation | null> }
  subscribeOperationEvents(operationId: string, listener: (event: OperationEvent) => void): () => void { return transport.subscribeEvents(operationId, listener) }
  listOperationEvents(operationId: string): Promise<readonly OperationEvent[]> { return transport.query({ query: 'EVENTS_LIST', operationId }) as Promise<readonly OperationEvent[]> }
  getOperationProvenance(operationId: string): Promise<OperationProvenanceView | null> { return transport.query({ query: 'PROMPT_OPERATION_PROVENANCE_GET', operationId }) as Promise<OperationProvenanceView | null> }
  exploreNarrative(input: NarrativeExploreQuery): Promise<NarrativeExploreResult> { return transport.query({ query: 'NARRATIVE_EXPLORE', input }) as Promise<NarrativeExploreResult> }
  querySystemLogs(filter?: SystemLogQuery): Promise<readonly SystemLogEvent[]> { return transport.query({ query: 'SYSTEM_LOGS_QUERY', ...(filter ? { filter } : {}) }) as Promise<readonly SystemLogEvent[]> }
  getDiagnosticsSummary(): Promise<DiagnosticsSummary> { return transport.query({ query: 'DIAGNOSTICS_SUMMARY_GET' }) as Promise<DiagnosticsSummary> }

  /** Writer candidates are the only agent output that an author may insert directly. */
  async runTextCandidate(scope: ProjectBranch, chapterId: string, task: string, modelProfileId?: string) {
    return transport.command({
      command: 'AGENT_RUN_TASK',
      scope,
      role: 'WRITER',
      task,
      boundaryChapterId: chapterId,
      ...(modelProfileId ? { modelProfileId } : {}),
      operationType: 'WRITER_CONTINUE_CHAPTER', executionMode: 'TEXT_DRAFT',
      idempotencyKey: `writer-candidate-${crypto.randomUUID()}`,
    })
  }

  runTypedAgentOperation(input: { scope: ProjectBranch; chapterId: string; task: string; operationType: NarrativeAgentOperationType; role: AgentRole; executionMode: AgentExecutionMode; modelProfileId?: string }) {
    return transport.command({ command: 'AGENT_RUN_TASK', scope: input.scope, role: input.role, task: input.task, boundaryChapterId: input.chapterId, operationType: input.operationType, executionMode: input.executionMode, requiresReviewGate: input.executionMode !== 'TEXT_DRAFT', ...(input.modelProfileId ? { modelProfileId: input.modelProfileId } : {}), idempotencyKey: `agent-${input.operationType.toLowerCase()}-${crypto.randomUUID()}` })
  }

  /** Non-Writer roles produce typed Runtime artifacts/proposals for author review. */
  async runAgentOperation(
    scope: ProjectBranch,
    chapterId: string,
    task: string,
    role: Exclude<AgentRole, 'WRITER'>,
    modelProfileId?: string,
    requiresReviewGate = true,
  ) {
    return transport.command({
      command: 'AGENT_RUN_TASK',
      scope,
      role,
      task,
      boundaryChapterId: chapterId,
      ...(modelProfileId ? { modelProfileId } : {}),
      requiresReviewGate,
      idempotencyKey: `${role.toLowerCase()}-operation-${crypto.randomUUID()}`,
    })
  }

  putWorkingContextSnapshot(snapshot: WorkingContextCaptureInput): Promise<WorkingContextSnapshot> {
    return transport.command({ command: 'WORKING_CONTEXT_SNAPSHOT_PUT', snapshot })
  }

  getWorkingContextSnapshot(snapshotId: string): Promise<WorkingContextSnapshot | null> {
    return transport.query({ query: 'WORKING_CONTEXT_SNAPSHOT_GET', snapshotId })
  }

  getCurrentWorkingContext(projectId: string, branchId: string, surface?: StudioSurface): Promise<WorkingContextSnapshot | null> {
    return transport.query({ query: 'WORKING_CONTEXT_CURRENT_GET', projectId, branchId, ...(surface ? { surface } : {}) })
  }

  createArtifact(artifact: CreateArtifactInput): Promise<NarrativeArtifact> {
    return transport.command({ command: 'ARTIFACT_CREATE', artifact })
  }

  getArtifact(artifactId: string): Promise<NarrativeArtifact | null> {
    return transport.query({ query: 'ARTIFACT_GET', artifactId })
  }

  listArtifacts(filter?: { sessionId?: string; projectId?: string; state?: ArtifactWorkbenchState }): Promise<readonly NarrativeArtifact[]> {
    return transport.query({ query: 'ARTIFACT_LIST', ...(filter ? filter : {}) })
  }

  updateArtifactState(artifactId: string, state: ArtifactWorkbenchState): Promise<NarrativeArtifact> {
    return transport.command({ command: 'ARTIFACT_STATE_UPDATE', artifactId, state })
  }

  prepareArtifactApply(artifactId: string, expectedWorkingVersion?: number, selectedChanges?: Record<string, boolean>): Promise<ArtifactApplyPreparation> {
    return transport.command({
      command: 'ARTIFACT_PREPARE_APPLY',
      artifactId,
      ...(expectedWorkingVersion !== undefined ? { expectedWorkingVersion } : {}),
      ...(selectedChanges ? { selectedChanges } : {})
    })
  }

  saveArtifactApplyResult(
    applyId: string,
    resultDTO: Record<string, unknown>,
    expectedWorkingVersion?: number
  ): Promise<ArtifactApplyResultReceipt> {
    return transport.command({
      command: 'ARTIFACT_SAVE_APPLY_RESULT',
      applyId,
      resultDTO,
      ...(expectedWorkingVersion !== undefined ? { expectedWorkingVersion } : {})
    })
  }

  ackArtifactApply(
    applyId: string,
    receiptId: string,
    resultSnapshotId?: string,
    resultWorkingVersion?: number,
    resultContentHash?: string
  ): Promise<NarrativeArtifact> {
    return transport.command({
      command: 'ARTIFACT_ACK_APPLY',
      applyId,
      receiptId,
      ...(resultSnapshotId ? { resultSnapshotId } : {}),
      ...(resultWorkingVersion !== undefined ? { resultWorkingVersion } : {}),
      ...(resultContentHash ? { resultContentHash } : {})
    })
  }

  failArtifactApply(applyId: string, message: string): Promise<NarrativeArtifact> {
    return transport.command({ command: 'ARTIFACT_FAIL_APPLY', applyId, message })
  }

  getArtifactApplyAttempt(applyId: string): Promise<ArtifactApplyAttemptView | null> {
    return transport.query({ query: 'ARTIFACT_APPLY_ATTEMPT_GET', applyId })
  }

  listArtifactApplyAttempts(artifactId: string): Promise<readonly ArtifactApplyAttemptView[]> {
    return transport.query({ query: 'ARTIFACT_APPLY_ATTEMPTS_LIST', artifactId })
  }

  runChapterAudit(request: ChapterAuditRequest, options?: { executionSessionId?: string; clientId?: string }): Promise<ChapterAuditReport> {
    return transport.command({ command: 'CHAPTER_AUDIT_RUN', request, ...options })
  }

  getLatestChapterAudit(scope: ProjectBranch, chapterId: string, mode?: 'FAST' | 'FULL'): Promise<ChapterAuditRunRecord | null> {
    return transport.query({ query: 'CHAPTER_AUDIT_LATEST_GET', scope, chapterId, ...(mode ? { mode } : {}) })
  }

  putSemanticInterpretationOverride(override: SemanticInterpretationOverride): Promise<SemanticInterpretationOverride> {
    return transport.command({ command: 'SEMANTIC_OVERRIDE_PUT', override })
  }

  decideKnowledgeCandidate(decision: import('@narrative-os/studio/http').KnowledgeDecisionRequest) {
    return transport.command({ command: 'KNOWLEDGE_CANDIDATE_DECIDE', decision })
  }

  listKnowledgeAuthorDecisions(scope: ProjectBranch, analysisRunId: string) {
    return transport.query({ query: 'KNOWLEDGE_AUTHOR_DECISIONS_LIST', scope, analysisRunId })
  }

  proposeDraftReplan(input: { auditId: string; sessionId: string; modelProfileId?: string; idempotencyKey?: string }) {
    return transport.command({ command: 'DRAFT_REPLAN_PROPOSE', ...input })
  }

  getCanonTimeline(scope: ProjectBranch): Promise<readonly CanonEvent[]> {
    return transport.query({ query: 'CANON_TIMELINE_GET', scope })
  }

  listEntities(scope: ProjectBranch): Promise<readonly Entity[]> {
    return transport.query({ query: 'ENTITIES_LIST', scope })
  }

  getEntity(entityId: string): Promise<Entity | null> {
    return transport.query({ query: 'ENTITY_GET', entityId })
  }

  listEntityLineage(entityId: string): Promise<readonly EntityLineageEvent[]> {
    return transport.query({ query: 'ENTITY_LINEAGE_GET', entityId })
  }

  listMentions(scope: ProjectBranch): Promise<readonly Mention[]> {
    return transport.query({ query: 'MENTIONS_LIST', scope })
  }

  listUnresolvedMentions(scope: ProjectBranch): Promise<readonly Mention[]> {
    return transport.query({ query: 'UNRESOLVED_MENTIONS_LIST', scope })
  }

  listCharacterKnowledge(scope: ProjectBranch, entityId: string): Promise<readonly CharacterKnowledge[]> {
    return transport.query({ query: 'CHARACTER_KNOWLEDGE_LIST', scope, entityId })
  }

  listReaderKnowledge(scope: ProjectBranch): Promise<readonly ReaderKnowledge[]> {
    return transport.query({ query: 'READER_KNOWLEDGE_LIST', scope })
  }

  getEvidenceAnchor(anchorId: string): Promise<EvidenceAnchor | null> {
    return transport.query({ query: 'EVIDENCE_ANCHOR_GET', anchorId })
  }

  getGraphNeighborhood(queryInput: GraphNeighborhoodQuery): Promise<GraphNeighborhoodResult> {
    return transport.query({ query: 'NARRATIVE_GRAPH_NEIGHBORHOOD', queryInput })
  }

  getGraphStats(scope: ProjectBranch): Promise<GraphStats> {
    return transport.query({ query: 'NARRATIVE_GRAPH_STATS', scope })
  }

  getDerivedProjectionBuildStates(scope: ProjectBranch): Promise<readonly DerivedProjectionBuildState[]> {
    return transport.query({ query: 'NARRATIVE_DERIVED_STATE_LIST', scope })
  }

  rebuildSearchIndex(scope: ProjectBranch, namespace?: SearchNamespace): Promise<unknown> {
    return transport.command({ command: 'NARRATIVE_SEARCH_REBUILD', scope, ...(namespace ? { namespace } : {}) })
  }

  rebuildGraph(scope: ProjectBranch): Promise<unknown> {
    return transport.command({ command: 'NARRATIVE_GRAPH_REBUILD', scope })
  }

  search(queryInput: NarrativeSearchQuery): Promise<readonly NarrativeSearchResult[]> {
    return transport.query({ query: 'NARRATIVE_SEARCH', queryInput })
  }

  getCurrentDesignRevision(scope: ProjectBranch): Promise<DesignRevision | null> {
    return transport.query({ query: 'DESIGN_CURRENT_GET', scope })
  }

  getCurrentPlanRevision(scope: ProjectBranch): Promise<PlanRevision | null> {
    return transport.query({ query: 'PLAN_CURRENT_GET', scope })
  }

  getRealizationReport(scope: ProjectBranch, chapterId: string): Promise<RealizationReport | null> {
    return transport.query({ query: 'REALIZATION_REPORT_GET', scope, chapterId })
  }

  listPlanDriftReports(scope: ProjectBranch): Promise<readonly PlanDriftReport[]> {
    return transport.query({ query: 'PLAN_DRIFT_LIST', scope })
  }

  createAttachment(input: CreatePiAttachmentInput): Promise<PiAttachmentRecord> {
    return transport.command({ command: 'ATTACHMENT_CREATE', input })
  }

  deleteAttachment(attachmentId: string): Promise<{ success: boolean }> {
    return transport.command({ command: 'ATTACHMENT_DELETE', attachmentId })
  }

  getAttachment(attachmentId: string): Promise<PiAttachmentRecord | null> {
    return transport.query({ query: 'ATTACHMENT_GET', attachmentId })
  }

  saveAttachmentAsWorkspaceDocument(attachmentId: string, scope: ProjectBranch): Promise<unknown> {
    return transport.command({ command: 'ATTACHMENT_SAVE_WORKSPACE', attachmentId, scope })
  }

  listAttachments(filter?: ListPiAttachmentsQuery): Promise<readonly PiAttachmentRecord[]> {
    return transport.query({ query: 'ATTACHMENT_LIST', ...(filter ? { filter } : {}) })
  }

  extractSourceStructure(input: {
    scope: ProjectBranch
    recipe: StructuredSourceRecipe
    sourceId: string
    content: string
    discussionTurns?: readonly DiscussionTurnInput[]
  }): Promise<any> {
    return transport.command({
      command: 'SOURCE_STRUCTURE_EXTRACT',
      scope: input.scope,
      recipe: input.recipe,
      sourceId: input.sourceId,
      content: input.content,
      ...(input.discussionTurns ? { discussionTurns: input.discussionTurns } : {})
    })
  }

  reevaluateSemanticAudit(scope: ProjectBranch, chapterId: string, candidateId?: string, hardStateClaims?: readonly string[]): Promise<ChapterAuditReport> {
    return transport.command({
      command: 'SEMANTIC_REEVALUATE',
      scope,
      chapterId,
      ...(candidateId ? { candidateId } : {}),
      ...(hardStateClaims ? { hardStateClaims: hardStateClaims } : {})
    })
  }

  // --- Pi Resource & Skills & MCP API ---

  listPiResources(): Promise<readonly NormalizedResource[]> {
    return transport.query({ query: 'PI_RESOURCE_LIST' })
  }

  listPiSkills(filter?: { scope?: ResourceScope; projectId?: string }): Promise<readonly NormalizedSkillResource[]> {
    return transport.query({
      query: 'PI_SKILL_LIST',
      ...(filter?.scope ? { scope: filter.scope } : {}),
      ...(filter?.projectId ? { projectId: filter.projectId } : {})
    })
  }

  getPiSkill(id: string, scope?: ResourceScope | 'bundled', projectId?: string): Promise<SkillDetail | null> {
    return transport.query({
      query: 'PI_SKILL_GET',
      id,
      ...(scope ? { scope } : {}),
      ...(projectId ? { projectId } : {})
    })
  }

  savePiSkill(input: SaveSkillInput): Promise<NormalizedSkillResource> {
    return transport.command({ command: 'PI_SKILL_SAVE', input })
  }

  deletePiSkill(input: DeleteSkillInput): Promise<{ success: boolean }> {
    return transport.command({ command: 'PI_SKILL_DELETE', input })
  }

  togglePiSkill(input: ToggleSkillInput): Promise<{ success: boolean }> {
    return transport.command({ command: 'PI_SKILL_TOGGLE', input })
  }

  reloadPiResources(): Promise<{ success: boolean }> {
    return transport.command({ command: 'PI_RESOURCE_RELOAD' }) as Promise<{ success: boolean }>
  }

  listCommands(): Promise<readonly any[]> {
    return transport.query({ query: 'PI_COMMAND_LIST' } as any) as Promise<readonly any[]>
  }

  listMcpServers(): Promise<readonly McpServerConfig[]> {
    return transport.query({ query: 'PI_MCP_SERVER_LIST' })
  }

  saveMcpServer(server: McpServerConfig): Promise<McpServerConfig> {
    return transport.command({ command: 'PI_MCP_SERVER_SAVE', server })
  }

  deleteMcpServer(id: string): Promise<{ success: boolean }> {
    return transport.command({ command: 'PI_MCP_SERVER_DELETE', id })
  }

  toggleMcpServer(id: string, enabled: boolean): Promise<{ success: boolean }> {
    return transport.command({ command: 'PI_MCP_SERVER_TOGGLE', id, enabled })
  }

  testMcpServer(id: string): Promise<{ success: boolean; message: string; toolsCount?: number; readToolNames?: readonly string[] }> {
    return transport.command({ command: 'PI_MCP_SERVER_TEST', id })
  }

  // --- Temporal Wiki & Story Progress Ledger API (Wave 06 - W6-L01) ---

  listTemporalWikiEntries(queryInput: ListTemporalWikiQuery): Promise<readonly TemporalWikiEntry[]> {
    return transport.query({ query: 'TEMPORAL_WIKI_LIST', queryInput })
  }

  getTemporalWikiEntry(entryId: string): Promise<TemporalWikiEntry | null> {
    return transport.query({ query: 'TEMPORAL_WIKI_GET', entryId })
  }

  upsertTemporalWikiEntry(input: UpsertTemporalWikiEntryInput): Promise<TemporalWikiEntry> {
    return transport.command({ command: 'TEMPORAL_WIKI_UPSERT', input })
  }

  deleteTemporalWikiEntry(entryId: string): Promise<{ success: boolean }> {
    return transport.command({ command: 'TEMPORAL_WIKI_DELETE', entryId })
  }

  appendWikiProgression(entryId: string, scope: ProjectBranch, input: UpsertWikiProgressionInput): Promise<WikiProgressionEntry> {
    return transport.command({ command: 'WIKI_PROGRESSION_APPEND', entryId, scope, input })
  }

  getStoryProgressLedger(
    scope: ProjectBranch,
    options?: {
      boundaryChapterId?: string
      boundaryChapterOrder?: number
      includeDraftOverlay?: boolean
      includeBoundaryState?: boolean
    }
  ): Promise<StoryProgressLedger> {
    return transport.query({
      query: 'STORY_LEDGER_GET',
      scope,
      ...(options?.boundaryChapterId ? { boundaryChapterId: options.boundaryChapterId } : {}),
      ...(options?.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: options.boundaryChapterOrder } : {}),
      ...(options?.includeDraftOverlay !== undefined ? { includeDraftOverlay: options.includeDraftOverlay } : {}),
      ...(options?.includeBoundaryState !== undefined ? { includeBoundaryState: options.includeBoundaryState } : {})
    })
  }

  previewWikiContext(request: WikiTriggerPreviewRequest): Promise<WikiTriggerPreviewResult> {
    return transport.query({ query: 'WIKI_CONTEXT_PREVIEW', request })
  }

  consolidateChapterDraft(
    scope: ProjectBranch,
    chapterId: string,
    modelProfileIdOrOptions?:
      | string
      | {
          readonly modelProfileId?: string
          readonly operationId?: string
          readonly expectedDraftVersion?: number
          readonly expectedContentHash?: string
        }
  ): Promise<ChapterConsolidationResult> {
    const opts =
      typeof modelProfileIdOrOptions === 'string'
        ? { modelProfileId: modelProfileIdOrOptions }
        : (modelProfileIdOrOptions ?? {})
    return transport.command({
      command: 'CHAPTER_CONSOLIDATE_DRAFT',
      scope,
      chapterId,
      ...(opts.modelProfileId ? { modelProfileId: opts.modelProfileId } : {}),
      ...(opts.operationId ? { operationId: opts.operationId } : {}),
      ...(opts.expectedDraftVersion !== undefined ? { expectedDraftVersion: opts.expectedDraftVersion } : {}),
      ...(opts.expectedContentHash !== undefined ? { expectedContentHash: opts.expectedContentHash } : {})
    })
  }

  lockChapterCanonDigest(scope: ProjectBranch, chapterId: string, modelProfileId?: string): Promise<ChapterConsolidationResult> {
    return transport.command({
      command: 'CHAPTER_LOCK_CANON_DIGEST',
      scope,
      chapterId,
      ...(modelProfileId ? { modelProfileId } : {})
    })
  }

  // --- Wave 7: Novel DeepWiki Thread Pages & Relation Graph ---

  listWikiThreadPages(queryInput: ListWikiThreadPagesQuery): Promise<readonly WikiThreadPage[]> {
    return transport.query({ query: 'WIKI_THREAD_LIST', queryInput })
  }

  getWikiThreadPage(threadId: string): Promise<WikiThreadPage | null> {
    return transport.query({ query: 'WIKI_THREAD_GET', threadId })
  }

  upsertWikiThreadPage(input: UpsertWikiThreadPageInput): Promise<WikiThreadPage> {
    return transport.command({ command: 'WIKI_THREAD_UPSERT', input })
  }

  deleteWikiThreadPage(threadId: string): Promise<{ success: boolean }> {
    return transport.command({ command: 'WIKI_THREAD_DELETE', threadId })
  }

  discoverWikiThreads(
    scope: ProjectBranch,
    options?: { modelProfileId?: string; autoCreate?: boolean }
  ): Promise<{ readonly proposals: readonly WikiThreadDiscoveryProposal[]; readonly createdThreads: readonly WikiThreadPage[]; readonly usedLlm: boolean }> {
    return transport.command({
      command: 'WIKI_THREAD_DISCOVER',
      scope,
      ...(options?.modelProfileId ? { modelProfileId: options.modelProfileId } : {}),
      ...(options?.autoCreate !== undefined ? { autoCreate: options.autoCreate } : {})
    })
  }

  compileWikiThread(
    scope: ProjectBranch,
    threadId: string,
    options?: { modelProfileId?: string; includeDraftOverlay?: boolean }
  ): Promise<{ readonly thread: WikiThreadPage; readonly usedLlm: boolean }> {
    return transport.command({
      command: 'WIKI_THREAD_COMPILE',
      scope,
      threadId,
      ...(options?.modelProfileId ? { modelProfileId: options.modelProfileId } : {}),
      ...(options?.includeDraftOverlay !== undefined ? { includeDraftOverlay: options.includeDraftOverlay } : {})
    })
  }

  getWikiRelationGraph(queryInput: WikiRelationGraphQuery): Promise<WikiRelationGraphResult> {
    return transport.query({ query: 'WIKI_GRAPH_GET', queryInput })
  }

  // --- Wave 8: NovelGraph Fusion (CodeGraph Explore, Blast Radius & Live State Overrides) ---

  exploreNovelGraph(input: NovelGraphExploreQuery): Promise<NovelGraphExploreResult> {
    return transport.query({ query: 'NOVEL_GRAPH_EXPLORE', input })
  }

  getChapterBlastRadius(
    scope: ProjectBranch,
    chapterId: string,
    terms?: readonly string[],
    includeDraftOverlay = true,
    options?: { filterChapterOrder?: number; maxHits?: number }
  ): Promise<ChapterBlastRadiusResult> {
    return transport.query({
      query: 'CHAPTER_IMPACT_BLAST_RADIUS',
      scope,
      chapterId,
      ...(terms ? { terms } : {}),
      includeDraftOverlay,
      ...(options?.filterChapterOrder !== undefined ? { filterChapterOrder: options.filterChapterOrder } : {}),
      ...(options?.maxHits !== undefined ? { maxHits: options.maxHits } : {})
    })
  }

  getParagraphContext(input: NovelGraphParagraphContextQuery): Promise<NovelGraphParagraphContextResult> {
    return transport.query({ query: 'NOVEL_GRAPH_PARAGRAPH_CONTEXT', input })
  }

  putLiveStateOverrides(
    scope: ProjectBranch,
    chapterId: string,
    patches: readonly NarrativeStatePatch[],
    manualResolvedLoopIds?: readonly string[]
  ): Promise<ChapterDigestRecord> {
    return transport.command({
      command: 'LIVE_STATE_OVERRIDE_PUT',
      scope,
      chapterId,
      patches,
      ...(manualResolvedLoopIds && manualResolvedLoopIds.length > 0 ? { manualResolvedLoopIds } : {})
    })
  }

  // --- Wave 9: Entity Proposal Inbox, Hook Ledger Overrides & Rolling Beat Card ---

  listWikiProposals(
    scope: ProjectBranch,
    status?: WikiProposalStatus,
    options?: { readonly chapterId?: string; readonly onlyValidEvidence?: boolean }
  ): Promise<readonly WikiEntityProposal[]> {
    return transport.query({
      query: 'WIKI_PROPOSALS_LIST',
      scope,
      ...(status ? { status } : {}),
      ...(options?.chapterId ? { chapterId: options.chapterId } : {}),
      ...(options?.onlyValidEvidence !== undefined ? { onlyValidEvidence: options.onlyValidEvidence } : {})
    })
  }

  decideWikiProposal(
    input: DecideWikiProposalInput
  ): Promise<{ readonly proposal: WikiEntityProposal; readonly entry?: TemporalWikiEntry }> {
    return transport.command({
      command: 'WIKI_PROPOSAL_DECIDE',
      input
    })
  }

  listOpenLoopOverrides(scope: ProjectBranch): Promise<readonly OpenLoopOverrideRecord[]> {
    return transport.query({
      query: 'OPEN_LOOP_OVERRIDES_LIST',
      scope
    })
  }

  setOpenLoopStatus(
    scope: ProjectBranch,
    loopId: string,
    status: OpenLoopOverrideStatus,
    options?: { effectiveChapterOrder?: number; resolvedChapterOrder?: number; note?: string }
  ): Promise<OpenLoopOverrideRecord> {
    return transport.command({
      command: 'OPEN_LOOP_STATUS_SET',
      scope,
      loopId,
      status,
      ...(options?.effectiveChapterOrder !== undefined ? { effectiveChapterOrder: options.effectiveChapterOrder } : {}),
      ...(options?.resolvedChapterOrder !== undefined ? { resolvedChapterOrder: options.resolvedChapterOrder } : {}),
      ...(options?.note !== undefined ? { note: options.note } : {})
    })
  }

  getChapterBeatCard(scope: ProjectBranch, chapterId: string): Promise<ChapterBeatCard | null> {
    return transport.query({
      query: 'CHAPTER_BEAT_CARD_GET',
      scope,
      chapterId
    })
  }

  previewNextChapterHandoff(
    scope: ProjectBranch,
    fromChapterId: string,
    includeDraftOverlay?: boolean
  ): Promise<ChapterHandoffPreviewResult> {
    return transport.query({
      query: 'CHAPTER_HANDOFF_PREVIEW_GET',
      scope,
      fromChapterId,
      ...(includeDraftOverlay !== undefined ? { includeDraftOverlay } : {})
    })
  }

  saveChapterBeatCard(input: SaveChapterBeatCardInput): Promise<ChapterBeatCard> {
    return transport.command({
      command: 'CHAPTER_BEAT_CARD_SAVE',
      input
    })
  }

  checkChapterBeatDrift(
    scope: ProjectBranch,
    chapterId: string,
    options?: {
      modelProfileId?: string
      expectedDraftVersion?: number
      expectedCardVersion?: number
    }
  ): Promise<ChapterDriftCheckResult> {
    return transport.command({
      command: 'CHAPTER_BEAT_DRIFT_CHECK',
      scope,
      chapterId,
      ...(options?.modelProfileId ? { modelProfileId: options.modelProfileId } : {}),
      ...(options?.expectedDraftVersion !== undefined ? { expectedDraftVersion: options.expectedDraftVersion } : {}),
      ...(options?.expectedCardVersion !== undefined ? { expectedCardVersion: options.expectedCardVersion } : {})
    })
  }

  // --- Phase 1-4 Optimization APIs (with graceful fallbacks) ---

  async getBookWikiOverview(
    scope: ProjectBranch,
    options?: BookWikiOverviewOptions
  ): Promise<BookWikiOverview> {
    try {
      return await (transport.query({
        query: 'BOOK_WIKI_OVERVIEW_GET',
        scope,
        ...(options?.boundaryChapterId ? { boundaryChapterId: options.boundaryChapterId } : {}),
        ...(options?.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: options.boundaryChapterOrder } : {}),
        ...(options?.includeDraftOverlay !== undefined ? { includeDraftOverlay: options.includeDraftOverlay } : {}),
        ...(options?.revealSpoilers !== undefined ? { revealSpoilers: options.revealSpoilers } : {})
      } as any) as Promise<BookWikiOverview>)
    } catch {
      const includeDraftOverlay = options?.includeDraftOverlay ?? true
      const revealSpoilers = options?.revealSpoilers ?? true
      const [summary, ledger, entries, plan, chapters] = await Promise.all([
        this.getProjectSummary(scope.projectId).catch(() => null),
        this.getStoryProgressLedger(scope, {
          ...(options?.boundaryChapterId ? { boundaryChapterId: options.boundaryChapterId } : {}),
          ...(options?.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: options.boundaryChapterOrder } : {}),
          includeDraftOverlay,
          includeBoundaryState: true,
        }),
        this.listTemporalWikiEntries({
          projectId: scope.projectId,
          branchId: scope.branchId,
          includeDraftOverlay,
          revealSpoilers,
          ...(options?.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: options.boundaryChapterOrder } : {}),
        }).catch(() => [] as readonly TemporalWikiEntry[]),
        this.getCurrentPlan(scope).catch(() => null),
        this.listChapters(scope).catch(() => [] as readonly ChapterRecord[]),
      ])
      return buildClientFallbackBookWikiOverview({
        projectId: scope.projectId,
        branchId: scope.branchId,
        bookTitle: summary?.metadata.displayTitle ?? scope.projectId,
        ledger,
        entries,
        plan,
        chapters,
        ...(options?.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: options.boundaryChapterOrder } : {}),
        includeDraftOverlay,
        revealSpoilers,
      })
    }
  }

  async listChaptersOverview(scope: ProjectBranch): Promise<readonly ChapterOverviewItem[]> {
    try {
      const raw = await (transport.query({
        query: 'CHAPTERS_OVERVIEW_LIST',
        scope,
      } as any) as Promise<readonly any[]>)
      if (Array.isArray(raw)) {
        return raw.map((item) => {
          const sourceStatus: ChapterOverviewItem['sourceStatus'] =
            item.sourceStatus === 'SOURCE_ACCEPTED' || item.sourceStatus === 'SOURCE_SUBMITTED'
              ? item.sourceStatus
              : item.acceptedRevisionId
                ? 'SOURCE_ACCEPTED'
                : 'DRAFTING'
          return {
            projectId: item.projectId ?? scope.projectId,
            branchId: item.branchId ?? scope.branchId,
            chapterId: String(item.chapterId),
            narrativeOrder: Number(item.narrativeOrder ?? item.chapterOrder ?? 1),
            title: String(item.title ?? ''),
            createdAt: typeof item.createdAt === 'number' ? item.createdAt : undefined,
            sourceStatus,
            status: sourceStatus,
            draftVersion: item.draftVersion !== undefined && item.draftVersion !== null ? Number(item.draftVersion) : null,
            draftCharCount: Number(item.draftCharCount ?? 0),
            draftHash: item.draftHash ?? null,
            acceptedRevisionId: item.acceptedRevisionId ?? null,
            acceptedCharCount: Number(item.acceptedCharCount ?? 0),
            volumeNumber: Number(item.volumeNumber ?? 1),
            volumeTitle: String(item.volumeTitle || '默认第一卷'),
          }
        })
      }
    } catch {
      // Fallback: 2 batch queries instead of N+1 per-chapter listSourceRevisions
    }
    const [chaps, ledger] = await Promise.all([
      this.listChapters(scope),
      this.getStoryProgressLedger(scope, { includeDraftOverlay: true }).catch(() => null),
    ])
    const summaryById = new Map((ledger?.allChapters ?? []).map((c) => [c.chapterId, c]))
    return chaps.map((chap, idx) => {
      const s = summaryById.get(chap.chapterId)
      const sourceStatus: ChapterOverviewItem['sourceStatus'] =
        s?.lifecycleState === 'CANON_LOCKED' || s?.authorityTier === 'CANON'
          ? 'SOURCE_ACCEPTED'
          : 'DRAFTING'
      return {
        projectId: chap.projectId,
        branchId: chap.branchId,
        chapterId: chap.chapterId,
        narrativeOrder: chap.narrativeOrder ?? idx + 1,
        title: chap.title,
        createdAt: chap.createdAt,
        sourceStatus,
        status: s?.lifecycleState === 'CANON_LOCKED' ? 'CANONIZED' : sourceStatus,
        draftVersion: null,
        draftCharCount: s?.wordCount ?? 0,
        draftHash: null,
        acceptedRevisionId: sourceStatus === 'SOURCE_ACCEPTED' ? 'accepted' : null,
        acceptedCharCount: sourceStatus === 'SOURCE_ACCEPTED' ? (s?.wordCount ?? 0) : 0,
        volumeNumber: 1,
        volumeTitle: '默认第一卷',
      }
    })
  }

  checkChapterDeterministicGate(
    scope: ProjectBranch,
    chapterId: string,
    options?: { chapterOrder?: number; draftText?: string; includeDraftOverlay?: boolean }
  ): Promise<DeterministicChapterGateResult> {
    return transport.command({
      command: 'CHAPTER_DETERMINISTIC_GATE_CHECK',
      scope,
      chapterId,
      ...(options?.chapterOrder !== undefined ? { chapterOrder: options.chapterOrder } : {}),
      ...(options?.draftText !== undefined ? { draftText: options.draftText } : {}),
      ...(options?.includeDraftOverlay !== undefined ? { includeDraftOverlay: options.includeDraftOverlay } : {}),
    } as any) as Promise<DeterministicChapterGateResult>
  }

  runChapterReview(
    scope: ProjectBranch,
    chapterId: string,
    options?: {
      chapterOrder?: number
      chapterTitle?: string
      draftText?: string
      criticModelProfileId?: string
      includeDraftOverlay?: boolean
      deterministicOnly?: boolean
    }
  ): Promise<AdversarialCriticReport> {
    return transport.command({
      command: 'CHAPTER_REVIEW_RUN',
      scope,
      chapterId,
      ...(options?.chapterOrder !== undefined ? { chapterOrder: options.chapterOrder } : {}),
      ...(options?.chapterTitle ? { chapterTitle: options.chapterTitle } : {}),
      ...(options?.draftText !== undefined ? { draftText: options.draftText } : {}),
      ...(options?.criticModelProfileId ? { criticModelProfileId: options.criticModelProfileId } : {}),
      ...(options?.includeDraftOverlay !== undefined ? { includeDraftOverlay: options.includeDraftOverlay } : {}),
      ...(options?.deterministicOnly !== undefined ? { deterministicOnly: options.deterministicOnly } : {}),
    } as any) as Promise<AdversarialCriticReport>
  }

  runChapterEditorialPass(
    scope: ProjectBranch,
    chapterId: string,
    options?: {
      chapterOrder?: number
      chapterTitle?: string
      draftText?: string
      includeDraftOverlay?: boolean
      modelProfileId?: string
      chapterEditorialNotes?: readonly string[]
      targetCharHint?: string
    }
  ): Promise<ChapterEditorialPassResult> {
    return transport.command({
      command: 'CHAPTER_EDITORIAL_PASS',
      scope,
      chapterId,
      ...(options?.chapterOrder !== undefined ? { chapterOrder: options.chapterOrder } : {}),
      ...(options?.chapterTitle ? { chapterTitle: options.chapterTitle } : {}),
      ...(options?.draftText !== undefined ? { draftText: options.draftText } : {}),
      ...(options?.includeDraftOverlay !== undefined ? { includeDraftOverlay: options.includeDraftOverlay } : {}),
      ...(options?.modelProfileId ? { modelProfileId: options.modelProfileId } : {}),
      ...(options?.chapterEditorialNotes ? { chapterEditorialNotes: options.chapterEditorialNotes } : {}),
      ...(options?.targetCharHint ? { targetCharHint: options.targetCharHint } : {}),
    } as any) as Promise<ChapterEditorialPassResult>
  }

  async getRoleModelOverrides(): Promise<Record<string, string>> {
    try {
      const res = await (transport.query({
        query: 'SETTINGS_ROLE_MODEL_OVERRIDES_GET',
      } as any) as Promise<Record<string, string> | { overrides?: Record<string, string> }>)
      if (!res) return {}
      if ('overrides' in res && res.overrides && typeof res.overrides === 'object') {
        return { ...res.overrides }
      }
      return { ...(res as Record<string, string>) }
    } catch {
      return {}
    }
  }

  async setRoleModelOverride(role: LogicalRole, profileId: string | null): Promise<Record<string, string>> {
    const res = await (transport.command({
      command: 'SETTINGS_ROLE_MODEL_OVERRIDE_SET',
      role,
      profileId,
    } as any) as Promise<Record<string, string> | { overrides?: Record<string, string> }>)
    if (res && 'overrides' in res && res.overrides && typeof res.overrides === 'object') {
      return { ...res.overrides }
    }
    return res ? { ...(res as Record<string, string>) } : {}
  }
}

export const narrativeOsClient = new NarrativeOsClient()

const state = reactive<NarrativeHealth>({ ...OFFLINE })
const lastCheckTime = ref(0)
let pollTimer: number | null = null

export const useNarrativeStatus = () => {
  const refresh = async () => {
    if (state.status === 'OFFLINE') Object.assign(state, unavailable('RECONNECTING'))
    const health = await narrativeOsClient.checkHealth()
    Object.assign(state, health)
    lastCheckTime.value = Date.now()
    return health
  }
  const startPolling = (intervalMs = 8000) => {
    if (pollTimer) return
    void refresh()
    pollTimer = window.setInterval(() => void refresh(), intervalMs)
  }
  const stopPolling = () => {
    if (pollTimer) window.clearInterval(pollTimer)
    pollTimer = null
  }
  return { state, lastCheckTime, refresh, startPolling, stopPolling }
}





