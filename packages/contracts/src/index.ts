import type {
  CandidateBundle,
  CreateFindingDecisionInput,
  FindingDecision,
  ValidatedChangeSetProposal
} from "./compiler.js";
import type { SemanticAnalysisCacheRecord, SemanticInterpretationOverride } from "./semantic.js";
import type { CompilerAttestation } from "./attestation.js";
import type {
  CanonEvent,
  NarrativeRevision,
  ActiveNarrativeRevision,
  HardStateSnapshot,
  ActivateProposalInput,
  CanonEventSupersession,
  ChapterCatalogEntry,
  NarrativeBoundary
} from "./canon.js";
import type {
  CreateDependencyEdgeInput,
  DependencyEdge,
  ImpactReport,
  CreateRetconDecisionInput,
  RetconDecision,
  CreateRestorationDecisionInput,
  RestorationDecision
} from "./retcon-impact.js";
import type {
  DerivedWorkItem,
  EnqueueDerivedWorkInput,
  UpdateDerivedWorkStatusInput,
  DerivedReadiness
} from "./derived-work.js";
import type { DerivedProjectionBuildState } from "./derived-work.js";
import type {
  WorkspaceArtifact,
  CreateWorkspaceArtifactInput,
  UpdateWorkspaceArtifactInput,
  RejectWorkspaceArtifactInput,
  ArchiveWorkspaceArtifactInput,
  WorkspaceRelation,
  PromotionProposal,
  CreatePromotionProposalInput,
  DesignRevision,
  DesignProposal,
  ProposeDesignChangeInput,
  AcceptDesignProposalInput,
  WorkspaceArtifactType,
  WorkspaceLifecycleState
} from "./workspace-design.js";
import type {
  PlanRevision,
  PlanProposal,
  ProposePlanChangeInput,
  AcceptPlanProposalInput,
  PlanAlternative,
  CreatePlanAlternativeInput
} from "./plan.js";
import type {
  RealizationReport,
  PlanDriftReport
} from "./realization.js";
import type {
  TemporalEvent,
  CharacterKnowledge,
  ReaderKnowledge
} from "./temporal-knowledge.js";
import type {
  ContextPackage
} from "./context.js";
import type {
  NarrativeSearchDocument,
  NarrativeSearchQuery,
  NarrativeSearchResult,
  SearchIndexStats,
  SearchNamespace
} from "./search.js";
import type {
  NarrativeGraphNode,
  NarrativeGraphEdge,
  GraphNeighborhoodQuery,
  GraphNeighborhoodResult,
  GraphStats,
  GraphNodeClass,
  GraphEdgeClass
} from "./graph.js";

export const ENTITY_TYPES = [
  "Character",
  "Location",
  "Item",
  "Faction",
  "Organization",
  "Secret",
  "Event",
  "Custom"
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const AUTHORING_STATES = ["NOT_STARTED", "IN_PROGRESS", "COMPLETED"] as const;
export type AuthoringState = (typeof AUTHORING_STATES)[number];

export const SOURCE_REVISION_STATES = [
  "DRAFT",
  "READY_FOR_REVIEW",
  "ACCEPTED",
  "REJECTED",
  "SUPERSEDED"
] as const;
export type SourceRevisionState = (typeof SOURCE_REVISION_STATES)[number];

export const MENTION_RESOLUTION_STATES = ["UNRESOLVED", "BOUND", "SUPERSEDED", "INVALIDATED"] as const;
export type MentionResolutionState = (typeof MENTION_RESOLUTION_STATES)[number];

export const ENTITY_LIFECYCLE_STATES = ["ACTIVE", "MERGED", "SUPERSEDED", "INVALIDATED"] as const;
export type EntityLifecycleState = (typeof ENTITY_LIFECYCLE_STATES)[number];

export interface NarrativeScope {
  projectId: string;
  branchId: string;
  chapterId: string;
}

export interface ProjectBranch {
  projectId: string;
  branchId: string;
}

export interface Actor {
  kind: "user" | "agent";
  id: string;
}

export interface Provenance {
  source: string;
  detail?: string;
  decisionId?: string;
}

export interface WorkingDraft extends NarrativeScope {
  title: string;
  content: string;
  /** Browser editor document preserved atomically with canonical plain text. */
  editorDocument?: unknown;
  documentFormatVersion?: string;
  authoringState: AuthoringState;
  draftVersion: number;
  origin: "user" | "agent" | "import";
  createdAt: number;
  updatedAt: number;
}

export interface CreateWorkingDraftInput extends NarrativeScope {
  title?: string;
  content?: string;
  editorDocument?: unknown;
  documentFormatVersion?: string;
  authoringState?: AuthoringState;
  origin?: WorkingDraft["origin"];
  operationId: string;
  actor: Actor;
}

export interface UpdateWorkingDraftInput extends NarrativeScope {
  title?: string;
  content?: string;
  editorDocument?: unknown;
  documentFormatVersion?: string;
  authoringState?: AuthoringState;
  expectedDraftVersion: number;
  operationId: string;
  actor: Actor;
}

export interface SourceRevision extends NarrativeScope {
  id: string;
  versionNumber: number;
  state: SourceRevisionState;
  title: string;
  content: string;
  contentHash: string;
  byteLength: number;
  encoding: "utf8";
  parentRevisionId: string | null;
  derivedFromRevisionId: string | null;
  origin: Provenance;
  createdAt: number;
  acceptedAt: number | null;
  acceptedBy: Actor | null;
  acceptanceOrigin: Provenance | null;
  isCurrentAccepted: boolean;
}

export interface SubmitSourceRevisionInput extends NarrativeScope {
  draftVersion?: number;
  operationId: string;
  actor: Actor;
  origin?: Provenance;
}

export interface AcceptSourceRevisionInput {
  sourceRevisionId: string;
  operationId: string;
  actor: Actor;
  /** Optional optimistic guard for the current accepted head. */
  expectedCurrentRevisionId?: string | null;
  origin?: Provenance;
}

export interface RejectSourceRevisionInput {
  sourceRevisionId: string;
  operationId: string;
  actor: Actor;
  origin?: Provenance;
}

export interface RestoreSourceRevisionInput {
  sourceRevisionId: string;
  operationId: string;
  actor: Actor;
  origin?: Provenance;
}

export interface RestoreAndAcceptSourceRevisionInput extends RestoreSourceRevisionInput {
  expectedCurrentRevisionId?: string | null;
}

export interface EvidenceAnchor {
  id: string;
  sourceRevisionId: string;
  startOffset: number;
  endOffset: number;
  quotedText: string;
  quoteHash: string;
  origin: Provenance;
  createdAt: number;
}

export interface CreateEvidenceAnchorInput {
  sourceRevisionId: string;
  startOffset: number;
  endOffset: number;
  quotedText?: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface EntityAlias {
  id: string;
  entityId: string;
  alias: string;
  origin: Provenance;
  createdAt: number;
}

export interface SecretIdentityLink {
  id: string;
  publicEntityId: string;
  secretEntityId: string;
  origin: Provenance;
  createdAt: number;
}

export interface Entity extends ProjectBranch {
  id: string;
  type: EntityType;
  displayName: string;
  aliases: EntityAlias[];
  secretIdentities: SecretIdentityLink[];
  lifecycleState: EntityLifecycleState;
  origin: Provenance;
  createdAt: number;
}

export interface CreateEntityInput extends ProjectBranch {
  id?: string;
  type: EntityType;
  displayName: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface RenameEntityInput {
  entityId: string;
  displayName: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface AddAliasInput {
  entityId: string;
  alias: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface AddSecretIdentityInput {
  publicEntityId: string;
  secretEntityId: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export type EntityLineageKind = "MERGED" | "SPLIT" | "SUPERSEDED" | "INVALIDATED";

export interface EntityLineageEvent extends ProjectBranch {
  id: string;
  kind: EntityLineageKind;
  sourceEntityId: string;
  targetEntityId: string | null;
  metadata: Record<string, unknown>;
  actor: Actor;
  origin: Provenance;
  createdAt: number;
}

export interface MergeEntitiesInput {
  sourceEntityId: string;
  targetEntityId: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface SplitEntityInput {
  entityId: string;
  newEntityType?: EntityType;
  newDisplayName: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface SupersedeEntityInput {
  sourceEntityId: string;
  targetEntityId: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface InvalidateEntityInput {
  entityId: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface Mention extends NarrativeScope {
  id: string;
  sourceRevisionId: string;
  startOffset: number;
  endOffset: number;
  text: string;
  resolutionState: MentionResolutionState;
  entityId: string | null;
  origin: Provenance;
  createdAt: number;
}

export interface CreateMentionInput {
  sourceRevisionId: string;
  startOffset: number;
  endOffset: number;
  text?: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface MentionBinding extends ProjectBranch {
  id: string;
  mentionId: string;
  entityId: string | null;
  state: MentionResolutionState;
  evidenceAnchorId: string | null;
  actor: Actor;
  origin: Provenance;
  createdAt: number;
}

export interface BindMentionInput {
  mentionId: string;
  entityId: string;
  evidenceAnchorId: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface InvalidateMentionInput {
  mentionId: string;
  operationId: string;
  actor: Actor;
  origin: Provenance;
}

export interface AuthorityProposal extends ProjectBranch {
  id: string;
  kind: "ENTITY" | "ALIAS" | "MENTION_BINDING" | "LINEAGE";
  payload: Record<string, unknown>;
  actor: Actor;
  createdAt: number;
}

export interface CreateProposalInput extends ProjectBranch {
  kind: AuthorityProposal["kind"];
  payload: Record<string, unknown>;
  operationId: string;
  actor: Actor;
}

export interface NarrativeStore {
  close(): void;
  createWorkingDraft(input: CreateWorkingDraftInput): WorkingDraft;
  getWorkingDraft(scope: NarrativeScope): WorkingDraft | null;
  updateWorkingDraft(input: UpdateWorkingDraftInput): WorkingDraft;
  submitSourceRevision(input: SubmitSourceRevisionInput): SourceRevision;
  acceptSourceRevision(input: AcceptSourceRevisionInput): SourceRevision;
  rejectSourceRevision(input: RejectSourceRevisionInput): SourceRevision;
  restoreSourceRevision(input: RestoreSourceRevisionInput): SourceRevision;
  restoreAndAcceptSourceRevision(input: RestoreAndAcceptSourceRevisionInput): SourceRevision;
  getSourceRevision(id: string): SourceRevision | null;
  listSourceRevisions(scope: NarrativeScope): SourceRevision[];
  listSourceRevisionsForBranch(scope: ProjectBranch): SourceRevision[];
  getCurrentAcceptedSourceRevision(scope: NarrativeScope): SourceRevision | null;
  createEvidenceAnchor(input: CreateEvidenceAnchorInput): EvidenceAnchor;
  getEvidenceAnchor(id: string): EvidenceAnchor | null;
  createEntity(input: CreateEntityInput): Entity;
  getEntity(id: string): Entity | null;
  findEntityCandidates(scope: ProjectBranch, text: string): Entity[];
  listEntities(scope: ProjectBranch): Entity[];
  renameEntity(input: RenameEntityInput): Entity;
  addAlias(input: AddAliasInput): EntityAlias;
  addSecretIdentity(input: AddSecretIdentityInput): SecretIdentityLink;
  mergeEntities(input: MergeEntitiesInput): EntityLineageEvent;
  splitEntity(input: SplitEntityInput): { entity: Entity; event: EntityLineageEvent };
  supersedeEntity(input: SupersedeEntityInput): EntityLineageEvent;
  invalidateEntity(input: InvalidateEntityInput): EntityLineageEvent;
  listEntityLineage(entityId: string): EntityLineageEvent[];
  createMention(input: CreateMentionInput): Mention;
  getMention(id: string): Mention | null;
  listMentions(scope: ProjectBranch): Mention[];
  bindMention(input: BindMentionInput): MentionBinding;
  invalidateMention(input: InvalidateMentionInput): MentionBinding;
  listMentionBindings(mentionId: string): MentionBinding[];
  createProposal(input: CreateProposalInput): AuthorityProposal;

  // W1-L02 Compiler storage methods
  getCandidateBundle(id: string): CandidateBundle | null;
  getChangeSetProposal(id: string): ValidatedChangeSetProposal | null;
  createFindingDecision(input: CreateFindingDecisionInput): FindingDecision;
  getFindingDecision(id: string): FindingDecision | null;
  getCompilerAttestation(proposalId: string): CompilerAttestation | null;

  // W1-L03 Canon storage methods
  activateProposal(input: ActivateProposalInput): NarrativeRevision;
  getActiveNarrativeRevision(scope: ProjectBranch): ActiveNarrativeRevision | null;
  getNarrativeRevision(id: string): NarrativeRevision | null;
  listCanonEvents(narrativeRevisionId: string): CanonEvent[];
  listCanonEventsForBranch(scope: ProjectBranch): CanonEvent[];
  listCanonEventsForRevision(scope: ProjectBranch, canonRevisionId: string, boundaryChapterId?: string, boundaryOrderKey?: number): CanonEvent[];
  listEffectiveCanonEvents(scope: ProjectBranch, canonRevisionId: string, boundary?: NarrativeBoundary | { chapterId?: string; orderKey?: number }): CanonEvent[];
  registerChapterOrder(entry: ChapterCatalogEntry): ChapterCatalogEntry;
  listChapterCatalog(scope: ProjectBranch): ChapterCatalogEntry[];
  saveHardStateSnapshot(snapshot: HardStateSnapshot): void;
  getHardStateSnapshot(revisionId: string): HardStateSnapshot | null;
  deleteHardStateSnapshots(scope: ProjectBranch): void;

  // W1-L04 Retcon & Impact storage methods
  createDependencyEdge(input: CreateDependencyEdgeInput): DependencyEdge;
  listDependencyEdges(scope: ProjectBranch): DependencyEdge[];
  saveImpactReport(report: ImpactReport): ImpactReport;
  getImpactReport(id: string): ImpactReport | null;
  createRetconDecision(input: CreateRetconDecisionInput): RetconDecision;
  getRetconDecision(id: string): RetconDecision | null;
  createRestorationDecision(input: CreateRestorationDecisionInput): RestorationDecision;
  getRestorationDecision(id: string): RestorationDecision | null;
  listUnresolvedMentions(scope: ProjectBranch): Mention[];
  enqueueDerivedWork(input: EnqueueDerivedWorkInput): DerivedWorkItem[];
  listDerivedWork(scope: ProjectBranch, narrativeRevisionId?: string): DerivedWorkItem[];
  updateDerivedWorkStatus(input: UpdateDerivedWorkStatusInput): DerivedWorkItem;
  getDerivedReadiness(scope: ProjectBranch, narrativeRevisionId: string): DerivedReadiness;

  // W2-L01 Workspace & Design storage methods
  createWorkspaceArtifact(input: CreateWorkspaceArtifactInput): WorkspaceArtifact;
  updateWorkspaceArtifact(input: UpdateWorkspaceArtifactInput): WorkspaceArtifact;
  rejectWorkspaceArtifact(input: RejectWorkspaceArtifactInput): WorkspaceArtifact;
  archiveWorkspaceArtifact(input: ArchiveWorkspaceArtifactInput): WorkspaceArtifact;
  getWorkspaceArtifact(id: string): WorkspaceArtifact | null;
  listWorkspaceArtifacts(scope: ProjectBranch, filter?: { type?: WorkspaceArtifactType; state?: WorkspaceLifecycleState }): WorkspaceArtifact[];
  createWorkspaceRelation(input: { fromArtifactId: string; toArtifactId: string; relationType: string }): WorkspaceRelation;
  listWorkspaceRelations(artifactId: string): WorkspaceRelation[];
  createPromotionProposal(input: CreatePromotionProposalInput): PromotionProposal;
  getPromotionProposal(id: string): PromotionProposal | null;
  createDesignProposal(input: ProposeDesignChangeInput): DesignProposal;
  getDesignProposal(id: string): DesignProposal | null;
  acceptDesignProposal(input: AcceptDesignProposalInput): DesignRevision;
  getDesignRevision(id: string): DesignRevision | null;
  getCurrentAcceptedDesignRevision(scope: ProjectBranch): DesignRevision | null;
  listDesignRevisions(scope: ProjectBranch): DesignRevision[];

  // W2-L02 Plan & Realization storage methods
  createPlanProposal(input: ProposePlanChangeInput): PlanProposal;
  getPlanProposal(id: string): PlanProposal | null;
  acceptPlanProposal(input: AcceptPlanProposalInput): PlanRevision;
  getPlanRevision(id: string): PlanRevision | null;
  getCurrentAcceptedPlanRevision(scope: ProjectBranch): PlanRevision | null;
  listPlanRevisions(scope: ProjectBranch): PlanRevision[];
  createPlanAlternative(input: CreatePlanAlternativeInput): PlanAlternative;
  getPlanAlternative(id: string): PlanAlternative | null;
  listPlanAlternatives(scope: ProjectBranch): PlanAlternative[];
  saveRealizationReport(report: RealizationReport): void;
  getRealizationReport(scope: ProjectBranch, chapterId: string, revisions?: { planRevisionId?: string | undefined; canonRevisionId?: string | undefined }): RealizationReport | null;
  savePlanDriftReport(report: PlanDriftReport): void;
  getPlanDriftReport(id: string): PlanDriftReport | null;
  listPlanDriftReports(scope: ProjectBranch): PlanDriftReport[];

  // W2-L03 Temporal & Knowledge storage methods
  saveTemporalEvent(event: TemporalEvent): void;
  getTemporalEvent(eventId: string): TemporalEvent | null;
  listTemporalEvents(scope: ProjectBranch): TemporalEvent[];
  saveCharacterKnowledge(record: CharacterKnowledge): void;
  getCharacterKnowledge(scope: ProjectBranch, characterEntityId: string, propositionId: string, boundary?: { canonRevisionId?: string | undefined; boundaryChapterId?: string | undefined; boundaryOrderKey?: number | undefined }): CharacterKnowledge | null;
  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): CharacterKnowledge[];
  saveReaderKnowledge(record: ReaderKnowledge): void;
  getReaderKnowledge(scope: ProjectBranch, propositionId: string, boundary?: { canonRevisionId?: string | undefined; boundaryChapterId?: string | undefined; boundaryOrderKey?: number | undefined }): ReaderKnowledge | null;
  listReaderKnowledge(scope: ProjectBranch): ReaderKnowledge[];
  deleteKnowledgeProjections(scope: ProjectBranch): void;
  replaceKnowledgeProjections(scope: ProjectBranch, characterRecords: readonly CharacterKnowledge[], readerRecords: readonly ReaderKnowledge[]): void;
  getKnowledgeVersion(scope: ProjectBranch): number;

  // W2-L04 Context Cache methods
  saveContextPackage(pkg: ContextPackage): void;
  getContextPackage(cacheKey: string): ContextPackage | null;
  invalidateContextCache(scope: ProjectBranch, filter?: { canonRevisionId?: string | undefined; designRevisionId?: string | undefined; planRevisionId?: string | undefined }): void;

  // W5-L05 Retrieval Index methods
  upsertSearchDocuments(docs: NarrativeSearchDocument[]): { inserted: number; updated: number; skipped: number };
  replaceSearchNamespace?(
    scope: ProjectBranch,
    namespace: SearchNamespace,
    docs: NarrativeSearchDocument[],
    options?: {
      buildState?: DerivedProjectionBuildState;
      validateBeforeCommit?: () => void;
    }
  ): { inserted: number; updated: number; skipped: number };
  deleteSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace | undefined; authorityId?: string | undefined; id?: string | undefined }): number;
  getSearchDocument(id: string): NarrativeSearchDocument | null;
  listSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace | undefined; revisionId?: string | undefined }): NarrativeSearchDocument[];
  search(query: NarrativeSearchQuery): NarrativeSearchResult[];
  getSearchIndexStats(scope: ProjectBranch): SearchIndexStats;

  // W5-L06 Derived Narrative Graph methods
  upsertGraphNodes(nodes: NarrativeGraphNode[]): { inserted: number; updated: number };
  upsertGraphEdges(edges: NarrativeGraphEdge[]): { inserted: number; updated: number };
  replaceGraphProjection?(
    scope: ProjectBranch,
    nodes: NarrativeGraphNode[],
    edges: NarrativeGraphEdge[],
    options?: {
      buildState?: DerivedProjectionBuildState;
      validateBeforeCommit?: () => void;
    }
  ): GraphStats;
  deleteGraph(scope: ProjectBranch, filter?: { nodeClasses?: GraphNodeClass[] | undefined; edgeClasses?: GraphEdgeClass[] | undefined; authorityId?: string | undefined; revisionId?: string | undefined }): { deletedNodes: number; deletedEdges: number };
  getGraphNeighborhood(query: GraphNeighborhoodQuery): GraphNeighborhoodResult;
  getGraphStats(scope: ProjectBranch): GraphStats;
  listGraphProjection?(scope: ProjectBranch): { nodes: readonly NarrativeGraphNode[]; edges: readonly NarrativeGraphEdge[] };

  saveDerivedProjectionBuildState?(state: DerivedProjectionBuildState): void;
  getDerivedProjectionBuildState?(scope: ProjectBranch, projectionKind: "GRAPH" | "SEARCH", namespace?: string | null): DerivedProjectionBuildState | null;
  listDerivedProjectionBuildStates?(scope: ProjectBranch): DerivedProjectionBuildState[];
  resetInterruptedDerivedBuilds?(scope?: ProjectBranch): number;

  /** Semantic interpretation corrections are durable author decisions, not authority facts. */
  saveKnowledgeAuthorDecision?(record: import("./semantic.js").KnowledgeAuthorDecision): void;
  listKnowledgeAuthorDecisions?(scope: ProjectBranch, analysisRunId: string): import("./semantic.js").KnowledgeAuthorDecision[];
  saveSemanticInterpretationOverride?(override: SemanticInterpretationOverride): void;
  listSemanticInterpretationOverrides?(scope?: ProjectBranch, sourceContentHash?: string): SemanticInterpretationOverride[];
  saveChapterAuditRun?(record: import("./chapter-audit.js").ChapterAuditRunRecord): void;
  getChapterAuditRun?(auditId: string): import("./chapter-audit.js").ChapterAuditRunRecord | null;
  listChapterAuditRuns?(scope: ProjectBranch, chapterId?: string): readonly import("./chapter-audit.js").ChapterAuditRunRecord[];
  saveSemanticAnalysisCache?(record: SemanticAnalysisCacheRecord): void;
  getSemanticAnalysisCache?(cacheKey: string): SemanticAnalysisCacheRecord | null;

  createPiAttachment?(input: import("./pi-attachments.js").CreatePiAttachmentInput): import("./pi-attachments.js").PiAttachmentRecord;
  getPiAttachment?(attachmentId: string): import("./pi-attachments.js").PiAttachmentRecord | null;
  listPiAttachments?(query: import("./pi-attachments.js").ListPiAttachmentsQuery): readonly import("./pi-attachments.js").PiAttachmentRecord[];
  deletePiAttachment?(attachmentId: string): void;

  // W6-L01 Temporal Wiki & Chapter Digest Overlays
  upsertTemporalWikiEntry?(input: import("./temporal-wiki.js").UpsertTemporalWikiEntryInput): import("./temporal-wiki.js").TemporalWikiEntry;
  getTemporalWikiEntry?(entryId: string): import("./temporal-wiki.js").TemporalWikiEntry | null;
  listTemporalWikiEntries?(query: import("./temporal-wiki.js").ListTemporalWikiQuery): readonly import("./temporal-wiki.js").TemporalWikiEntry[];
  deleteTemporalWikiEntry?(entryId: string): void;
  appendWikiProgression?(entryId: string, scope: ProjectBranch, input: import("./temporal-wiki.js").UpsertWikiProgressionInput): import("./temporal-wiki.js").WikiProgressionEntry;
  promoteWikiProgressionsToCanon?(scope: ProjectBranch, chapterId: string): number;
  saveChapterDigest?(input: import("./temporal-wiki.js").SaveChapterDigestInput): import("./temporal-wiki.js").ChapterDigestRecord;
  getChapterDigest?(scope: ProjectBranch, chapterId: string, preferredTier?: import("./temporal-wiki.js").WikiAuthorityTier): import("./temporal-wiki.js").ChapterDigestRecord | null;
  listChapterDigests?(scope: ProjectBranch, options?: { includeDraftOverlay?: boolean | undefined; authorityTier?: import("./temporal-wiki.js").WikiAuthorityTier | undefined }): readonly import("./temporal-wiki.js").ChapterDigestRecord[];
  deleteChapterDigest?(scope: ProjectBranch, chapterId: string, authorityTier?: import("./temporal-wiki.js").WikiAuthorityTier): void;

  // W7-L01 Novel DeepWiki Thread Pages
  upsertWikiThreadPage?(input: import("./temporal-wiki.js").UpsertWikiThreadPageInput): import("./temporal-wiki.js").WikiThreadPage;
  getWikiThreadPage?(threadId: string): import("./temporal-wiki.js").WikiThreadPage | null;
  listWikiThreadPages?(query: import("./temporal-wiki.js").ListWikiThreadPagesQuery): readonly import("./temporal-wiki.js").WikiThreadPage[];
  deleteWikiThreadPage?(threadId: string): void;

  // W8 NovelGraph Paragraph Chunks & Manual Live-State Overrides
  saveManualStateOverrides?(
    scope: ProjectBranch,
    chapterId: string,
    patches: readonly import("./temporal-wiki.js").NarrativeStatePatch[],
    manualResolvedLoopIds?: readonly string[]
  ): import("./temporal-wiki.js").ChapterDigestRecord;
  replaceChapterParagraphChunks?(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier: import("./temporal-wiki.js").WikiAuthorityTier,
    chapterOrder: number,
    chapterTitle: string,
    contentHash: string,
    chunks: readonly import("./temporal-wiki.js").SaveChapterParagraphChunkInput[]
  ): void;
  listChapterParagraphChunks?(
    scope: ProjectBranch,
    options?: {
      maxChapterOrder?: number | undefined;
      minChapterOrder?: number | undefined;
      includeDraftOverlay?: boolean | undefined;
    }
  ): readonly import("./temporal-wiki.js").ChapterParagraphChunk[];

  // Wave 9: Entity Proposals, Open-Loop Overrides & Rolling Beat Cards
  upsertWikiProposal?(input: import("./temporal-wiki.js").UpsertWikiProposalInput): import("./temporal-wiki.js").WikiEntityProposal;
  getWikiProposal?(proposalId: string): import("./temporal-wiki.js").WikiEntityProposal | null;
  listWikiProposals?(
    scope: ProjectBranch,
    status?: import("./temporal-wiki.js").WikiProposalStatus,
    options?: {
      readonly chapterId?: string | undefined;
      readonly onlyValidEvidence?: boolean | undefined;
    }
  ): readonly import("./temporal-wiki.js").WikiEntityProposal[];
  decideWikiProposal?(input: import("./temporal-wiki.js").DecideWikiProposalInput): {
    readonly proposal: import("./temporal-wiki.js").WikiEntityProposal;
    readonly entry?: import("./temporal-wiki.js").TemporalWikiEntry | undefined;
  };
  setOpenLoopOverride?(
    scope: ProjectBranch,
    loopId: string,
    status: import("./temporal-wiki.js").OpenLoopOverrideStatus,
    options?: {
      effectiveChapterOrder?: number | undefined;
      resolvedChapterOrder?: number | undefined;
      note?: string | undefined;
    }
  ): import("./temporal-wiki.js").OpenLoopOverrideRecord;
  listOpenLoopOverrides?(scope: ProjectBranch): readonly import("./temporal-wiki.js").OpenLoopOverrideRecord[];
  listOpenLoopOverrideEvents?(scope: ProjectBranch): readonly import("./temporal-wiki.js").OpenLoopOverrideEventRecord[];
  beginConsolidationAttempt?(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: import("./temporal-wiki.js").WikiAuthorityTier;
    readonly sourceKey: string;
    readonly operationId?: string | undefined;
  }): {
    readonly requestSeq: number;
    readonly alreadyCompleted: boolean;
    readonly cachedResult?: import("./temporal-wiki.js").ChapterConsolidationResult | undefined;
  };
  abortConsolidationAttempt?(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: import("./temporal-wiki.js").WikiAuthorityTier;
    readonly operationId?: string | undefined;
    readonly requestSeq: number;
  }): void;
  saveChapterBeatCard?(input: import("./temporal-wiki.js").SaveChapterBeatCardInput): import("./temporal-wiki.js").ChapterBeatCard;
  getChapterBeatCard?(scope: ProjectBranch, chapterId: string): import("./temporal-wiki.js").ChapterBeatCard | null;
  commitChapterConsolidation?(
    input: import("./temporal-wiki.js").CommitChapterConsolidationInput
  ): import("./temporal-wiki.js").ChapterConsolidationResult;
  commitCanonChapterConsolidation?(
    input: import("./temporal-wiki.js").CommitCanonConsolidationInput
  ): import("./temporal-wiki.js").ChapterConsolidationResult;
}

export class NarrativeAuthorityError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "NarrativeAuthorityError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Public read contracts deliberately do not expose a database row, statement,
 * or mutable storage handle.  The deep form also makes nested aliases,
 * lineage, and binding history read-only to TypeScript consumers.
 */
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
      : T;

export type WorkingDraftRead = DeepReadonly<WorkingDraft>;
export type SourceRevisionRead = DeepReadonly<SourceRevision>;
export type EvidenceAnchorRead = DeepReadonly<EvidenceAnchor>;
export type EntityRead = DeepReadonly<Entity>;
export type EntityLineageEventRead = DeepReadonly<EntityLineageEvent>;
export type MentionRead = DeepReadonly<Mention>;
export type MentionBindingRead = DeepReadonly<MentionBinding>;

/** Versioned, read-only provenance metadata for downstream consumers. */
export interface ProvenanceRead {
  readonly source_ref: string;
  readonly decision: string;
  readonly license_ref: string;
  readonly inspected_at: string;
}

/**
 * The storage-independent W1-L01 read boundary.  It intentionally contains
 * no authority mutation methods and no SQLite-specific types.
 */
export interface NarrativeReadStore {
  getWorkingDraft(scope: NarrativeScope): WorkingDraftRead | null;
  getSourceRevision(id: string): SourceRevisionRead | null;
  listSourceRevisions(scope: NarrativeScope): readonly SourceRevisionRead[];
  listSourceRevisionsForBranch(scope: ProjectBranch): readonly SourceRevisionRead[];
  getCurrentAcceptedSourceRevision(scope: NarrativeScope): SourceRevisionRead | null;
  getEvidenceAnchor(id: string): EvidenceAnchorRead | null;
  getEntity(id: string): EntityRead | null;
  findEntityCandidates(scope: ProjectBranch, text: string): readonly EntityRead[];
  listEntities(scope: ProjectBranch): readonly EntityRead[];
  listEntityLineage(entityId: string): readonly EntityLineageEventRead[];
  getMention(id: string): MentionRead | null;
  listMentionBindings(mentionId: string): readonly MentionBindingRead[];
  getProvenanceRead(): readonly ProvenanceRead[];

  // W1-L02 / L03 / L04 read boundary
  getCandidateBundle(id: string): DeepReadonly<CandidateBundle> | null;
  getChangeSetProposal(id: string): DeepReadonly<ValidatedChangeSetProposal> | null;
  getFindingDecision(id: string): DeepReadonly<FindingDecision> | null;
  getChapterAuditRun?(auditId: string): DeepReadonly<import("./chapter-audit.js").ChapterAuditRunRecord> | null;
  getSemanticAnalysisCache?(cacheKey: string): DeepReadonly<SemanticAnalysisCacheRecord> | null;
  getCompilerAttestation(proposalId: string): DeepReadonly<CompilerAttestation> | null;
  getActiveNarrativeRevision(scope: ProjectBranch): DeepReadonly<ActiveNarrativeRevision> | null;
  getNarrativeRevision(id: string): DeepReadonly<NarrativeRevision> | null;
  listCanonEvents(narrativeRevisionId: string): readonly DeepReadonly<CanonEvent>[];
  listCanonEventsForBranch(scope: ProjectBranch): readonly DeepReadonly<CanonEvent>[];
  listCanonEventsForRevision(scope: ProjectBranch, canonRevisionId: string, boundaryChapterId?: string, boundaryOrderKey?: number): readonly DeepReadonly<CanonEvent>[];
  listEffectiveCanonEvents(scope: ProjectBranch, canonRevisionId: string, boundary?: NarrativeBoundary | { chapterId?: string; orderKey?: number }): readonly DeepReadonly<CanonEvent>[];
  listChapterCatalog(scope: ProjectBranch): readonly DeepReadonly<ChapterCatalogEntry>[];
  getHardStateSnapshot(revisionId: string): DeepReadonly<HardStateSnapshot> | null;
  listDependencyEdges(scope: ProjectBranch): readonly DeepReadonly<DependencyEdge>[];
  getImpactReport(id: string): DeepReadonly<ImpactReport> | null;
  getRetconDecision(id: string): DeepReadonly<RetconDecision> | null;
  getRestorationDecision(id: string): DeepReadonly<RestorationDecision> | null;
  getDerivedReadiness(scope: ProjectBranch, narrativeRevisionId: string): DeepReadonly<DerivedReadiness>;

  // W2-L01 Workspace & Design read boundary
  getWorkspaceArtifact(id: string): DeepReadonly<WorkspaceArtifact> | null;
  listWorkspaceArtifacts(scope: ProjectBranch, filter?: { type?: WorkspaceArtifactType; state?: WorkspaceLifecycleState }): readonly DeepReadonly<WorkspaceArtifact>[];
  getDesignRevision(id: string): DeepReadonly<DesignRevision> | null;
  getCurrentAcceptedDesignRevision(scope: ProjectBranch): DeepReadonly<DesignRevision> | null;
  listDesignRevisions(scope: ProjectBranch): readonly DeepReadonly<DesignRevision>[];

  // W2-L02 Plan & Realization read boundary
  getPlanRevision(id: string): DeepReadonly<PlanRevision> | null;
  getCurrentAcceptedPlanRevision(scope: ProjectBranch): DeepReadonly<PlanRevision> | null;
  listPlanRevisions(scope: ProjectBranch): readonly DeepReadonly<PlanRevision>[];
  getPlanAlternative(id: string): DeepReadonly<PlanAlternative> | null;
  listPlanAlternatives(scope: ProjectBranch): readonly DeepReadonly<PlanAlternative>[];
  getRealizationReport(scope: ProjectBranch, chapterId: string, revisions?: { planRevisionId?: string | undefined; canonRevisionId?: string | undefined }): DeepReadonly<RealizationReport> | null;
  listPlanDriftReports(scope: ProjectBranch): readonly DeepReadonly<PlanDriftReport>[];

  // W2-L03 Temporal & Knowledge read boundary
  getTemporalEvent(eventId: string): DeepReadonly<TemporalEvent> | null;
  listTemporalEvents(scope: ProjectBranch): readonly DeepReadonly<TemporalEvent>[];
  getCharacterKnowledge(scope: ProjectBranch, characterEntityId: string, propositionId: string, boundary?: { canonRevisionId?: string | undefined; boundaryChapterId?: string | undefined; boundaryOrderKey?: number | undefined }): DeepReadonly<CharacterKnowledge> | null;
  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): readonly DeepReadonly<CharacterKnowledge>[];
  getReaderKnowledge(scope: ProjectBranch, propositionId: string, boundary?: { canonRevisionId?: string | undefined; boundaryChapterId?: string | undefined; boundaryOrderKey?: number | undefined }): DeepReadonly<ReaderKnowledge> | null;
  listReaderKnowledge(scope: ProjectBranch): readonly DeepReadonly<ReaderKnowledge>[];
  getKnowledgeVersion(scope: ProjectBranch): number;

  // W2-L04 Context read boundary
  getContextPackage(cacheKey: string): DeepReadonly<ContextPackage> | null;

  // W5-L05 Retrieval Index read boundary
  getSearchDocument(id: string): DeepReadonly<NarrativeSearchDocument> | null;
  listSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace | undefined; revisionId?: string | undefined }): readonly DeepReadonly<NarrativeSearchDocument>[];
  search(query: NarrativeSearchQuery): readonly DeepReadonly<NarrativeSearchResult>[];
  getSearchIndexStats(scope: ProjectBranch): DeepReadonly<SearchIndexStats>;

  // W5-L06 Derived Narrative Graph read boundary
  getGraphNeighborhood(query: GraphNeighborhoodQuery): DeepReadonly<GraphNeighborhoodResult>;
  getGraphStats(scope: ProjectBranch): DeepReadonly<GraphStats>;
  listGraphProjection?(scope: ProjectBranch): { nodes: readonly DeepReadonly<NarrativeGraphNode>[]; edges: readonly DeepReadonly<NarrativeGraphEdge>[] };

  // W6-L01 Temporal Wiki & Chapter Digest read boundary
  getTemporalWikiEntry?(entryId: string): DeepReadonly<import("./temporal-wiki.js").TemporalWikiEntry> | null;
  listTemporalWikiEntries?(query: import("./temporal-wiki.js").ListTemporalWikiQuery): readonly DeepReadonly<import("./temporal-wiki.js").TemporalWikiEntry>[];
  getChapterDigest?(scope: ProjectBranch, chapterId: string, preferredTier?: import("./temporal-wiki.js").WikiAuthorityTier): DeepReadonly<import("./temporal-wiki.js").ChapterDigestRecord> | null;
  listChapterDigests?(scope: ProjectBranch, options?: { includeDraftOverlay?: boolean | undefined; authorityTier?: import("./temporal-wiki.js").WikiAuthorityTier | undefined }): readonly DeepReadonly<import("./temporal-wiki.js").ChapterDigestRecord>[];

  // W7-L01 Novel DeepWiki Thread Pages read boundary
  getWikiThreadPage?(threadId: string): DeepReadonly<import("./temporal-wiki.js").WikiThreadPage> | null;
  listWikiThreadPages?(query: import("./temporal-wiki.js").ListWikiThreadPagesQuery): readonly DeepReadonly<import("./temporal-wiki.js").WikiThreadPage>[];
}

export * from "./compiler.js";
export * from "./pi-task.js";
export * from "./semantic.js";
export * from "./semantic-recipes.js";
export * from "./chapter-audit.js";
export * from "./canon.js";
export * from "./search.js";
export * from "./graph.js";
export * from "./retcon-impact.js";
export * from "./derived-work.js";
export * from "./workspace-design.js";
export * from "./plan.js";
export * from "./realization.js";
export * from "./temporal-knowledge.js";
export * from "./context.js";
export * from "./agent.js";
export * from "./operations.js";
export * from "./studio.js";
export * from "./review.js";
export * from "./runtime.js";
export * from "./prompts.js";
export * from "./observability.js";
export * from "./working-context.js";
export * from "./working-copy-changes.js";
export * from "./artifacts.js";
export * from "./predicate-registry.js";
export * from "./pi-attachments.js";
export * from "./pi-resources.js";
export * from "./temporal-wiki.js";
export * from "./validation/design-rules.js";
export * from "./validation/plan-rules.js";
export * from "./validation/semantic-rules.js";
export type { CompilerAttestation } from "./attestation.js";
