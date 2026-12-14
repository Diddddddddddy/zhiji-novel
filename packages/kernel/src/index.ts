import type {
  AcceptSourceRevisionInput,
  RejectSourceRevisionInput,
  AddAliasInput,
  AddSecretIdentityInput,
  BindMentionInput,
  CreateEntityInput,
  CreateEvidenceAnchorInput,
  CreateMentionInput,
  CreateProposalInput,
  CreateWorkingDraftInput,
  InvalidateEntityInput,
  InvalidateMentionInput,
  MergeEntitiesInput,
  NarrativeScope,
  NarrativeReadStore,
  NarrativeStore,
  ProvenanceRead,
  RenameEntityInput,
  RestoreAndAcceptSourceRevisionInput,
  RestoreSourceRevisionInput,
  SplitEntityInput,
  SubmitSourceRevisionInput,
  SupersedeEntityInput,
  UpdateWorkingDraftInput,
  CandidateBundle,
  ValidatedChangeSetProposal,
  ActivateProposalInput,
  ActiveNarrativeRevision,
  CanonEvent,
  HardStateSnapshot,
  NarrativeRevision,
  ProjectBranch,
  ChapterCatalogEntry,
  DerivedReadiness,
  DerivedWorkItem,
  EnqueueDerivedWorkInput,
  UpdateDerivedWorkStatusInput,
  CreateDependencyEdgeInput,
  DependencyEdge,
  ImpactReport,
  CreateRetconDecisionInput,
  RetconDecision,
  CreateRestorationDecisionInput,
  RestorationDecision,
  FormalCompileInput,
  PreviewCompileInput,
  HardNarrativeState,
  NarrativeBoundary,
  Actor,
  ReResolveResult,
  CompilerAttestation,
  CreateWorkspaceArtifactInput,
  UpdateWorkspaceArtifactInput,
  RejectWorkspaceArtifactInput,
  ArchiveWorkspaceArtifactInput,
  WorkspaceArtifact,
  WorkspaceArtifactType,
  WorkspaceLifecycleState,
  WorkspaceRelation,
  CreatePromotionProposalInput,
  PromotionProposal,
  ProposeDesignChangeInput,
  DesignProposal,
  AcceptDesignProposalInput,
  DesignRevision,
  ProposePlanChangeInput,
  PlanProposal,
  AcceptPlanProposalInput,
  PlanRevision,
  CreatePlanAlternativeInput,
  PlanAlternative,
  RealizationReport,
  PlanDriftReport,
  TemporalEvent,
  CharacterKnowledge,
  ReaderKnowledge,
  ContextPackage,
  CreateFindingDecisionInput,
  FindingDecision,
  SearchNamespace,
  NarrativeSearchDocument,
  NarrativeSearchQuery,
  NarrativeSearchResult,
  SearchIndexStats,
  NarrativeGraphNode,
  NarrativeGraphEdge,
  GraphNeighborhoodQuery,
  GraphNeighborhoodResult,
  GraphStats,
  GraphNodeClass,
  GraphEdgeClass,
  NarrativeExploreQuery,
  NarrativeExploreResult
} from "@narrative-os/contracts";
import { computeMaterialDigest } from "@narrative-os/contracts/attestation";
import { computeWorkingTextHash, NarrativeAuthorityError } from "@narrative-os/contracts";
export * from "@narrative-os/contracts";

import { CompilerPipeline, type ValidationContext } from "./compiler/index.js";
import { CanonStateEngine } from "./canon/index.js";
import { computeSemanticDelta, DependencyTraverser, ImpactClassifier, reResolveMentions } from "./impact/index.js";
import { WorkspaceService, PromotionService } from "./workspace/index.js";
import { DesignEngine, DesignValidator } from "./design/index.js";
import { StoryTimeEngine, KnowledgeProjector, LeakEvaluator } from "./temporal-knowledge/index.js";
import { PlanEngine, PlanValidator } from "./plan/index.js";
import { RealizationEngine, PlanDriftDetector } from "./realization/index.js";
import { ContextCompiler, NarrativeExplore, NarrativeStateViewService } from "./context/index.js";
import { TemporalWikiService, StoryProgressLedgerService, NovelGraphService, type StoryLedgerQueryOptions } from "./wiki/index.js";
import { SearchDocumentBuilder } from "./indexing/search-document-builder.js";
import { SearchIndexer } from "./indexing/search-indexer.js";
import { GraphIndexer } from "./indexing/graph-indexer.js";
import { DerivedProjectionCoordinator } from "./indexing/derived-projection-coordinator.js";
import { DesignGraphProjector } from "./indexing/design-graph-projector.js";
import { PlanGraphProjector } from "./indexing/plan-graph-projector.js";
import { CanonGraphProjector } from "./indexing/canon-graph-projector.js";
import { EvidenceGraphProjector } from "./indexing/evidence-graph-projector.js";
import { KnowledgeGraphProjector } from "./indexing/knowledge-graph-projector.js";
import { RealizationGraphProjector } from "./indexing/realization-graph-projector.js";
import { IdentityGraphProjector } from "./indexing/identity-graph-projector.js";
import { SemanticEngine } from "./semantic/semantic-engine.js";

export * from "./compiler/index.js";
export * from "./canon/index.js";
export * from "./impact/index.js";
export * from "./workspace/index.js";
export * from "./design/index.js";
export * from "./temporal-knowledge/index.js";
export * from "./plan/index.js";
export * from "./realization/index.js";
export * from "./context/index.js";
export * from "./wiki/index.js";
export * from "./indexing/search-document-builder.js";
export * from "./indexing/search-indexer.js";
export * from "./indexing/graph-indexer.js";
export * from "./indexing/derived-projection-coordinator.js";
export * from "./indexing/design-graph-projector.js";
export * from "./indexing/plan-graph-projector.js";
export * from "./indexing/canon-graph-projector.js";
export * from "./indexing/canon-event-participant-adapter.js";
export * from "./indexing/evidence-graph-projector.js";
export * from "./indexing/knowledge-graph-projector.js";
export * from "./indexing/realization-graph-projector.js";
export * from "./indexing/identity-graph-projector.js";
export * from "./semantic/semantic-engine.js";
export * from "./semantic/entity-resolver.js";
export * from "./semantic/predicate-canonicalizer.js";
export * from "./chapter-audit/drift-classifier.js";
export * from "./chapter-audit/plan-alignment-engine.js";

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
};

const W1_PROVENANCE: readonly ProvenanceRead[] = Object.freeze([
  Object.freeze({
    source_ref: "references/easy-writing",
    decision: "REFERENCE_ONLY",
    license_ref: "references/easy-writing/LICENSE",
    inspected_at: "2026-09-06T00:00:00.000Z"
  }),
  Object.freeze({
    source_ref: "references/pi",
    decision: "REFERENCE_ONLY",
    license_ref: "references/pi/LICENSE",
    inspected_at: "2026-09-06T00:00:00.000Z"
  }),
  Object.freeze({
    source_ref: "references/codegraph",
    decision: "EXTRACT_AND_ADAPT",
    license_ref: "references/codegraph/LICENSE",
    inspected_at: "2026-09-07T00:00:00.000Z"
  })
]);

/** Runtime read-only facade: callers receive no write-capable store handle. */
export class NarrativeReadBoundary implements NarrativeReadStore {
  #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
    Object.freeze(this);
  }

  getWorkingDraft(scope: NarrativeScope) { return deepFreeze(this.#store.getWorkingDraft(scope)); }
  getSourceRevision(id: string) { return deepFreeze(this.#store.getSourceRevision(id)); }
  listSourceRevisions(scope: NarrativeScope) { return deepFreeze(this.#store.listSourceRevisions(scope)); }
  listSourceRevisionsForBranch(scope: ProjectBranch) { return deepFreeze(this.#store.listSourceRevisionsForBranch(scope)); }
  getCurrentAcceptedSourceRevision(scope: NarrativeScope) { return deepFreeze(this.#store.getCurrentAcceptedSourceRevision(scope)); }
  getEvidenceAnchor(id: string) { return deepFreeze(this.#store.getEvidenceAnchor(id)); }
  getEntity(id: string) { return deepFreeze(this.#store.getEntity(id)); }
  findEntityCandidates(scope: ProjectBranch, text: string) { return deepFreeze(this.#store.findEntityCandidates(scope, text)); }
  listEntities(scope: ProjectBranch) { return deepFreeze(this.#store.listEntities(scope)); }
  listEntityLineage(entityId: string) { return deepFreeze(this.#store.listEntityLineage(entityId)); }
  getMention(id: string) { return deepFreeze(this.#store.getMention(id)); }
  listMentionBindings(mentionId: string) { return deepFreeze(this.#store.listMentionBindings(mentionId)); }
  getProvenanceRead() { return deepFreeze(W1_PROVENANCE.map((item) => ({ ...item }))); }

  getCandidateBundle(id: string) { return deepFreeze(this.#store.getCandidateBundle(id)); }
  getChangeSetProposal(id: string) { return deepFreeze(this.#store.getChangeSetProposal(id)); }
  getFindingDecision(id: string) { return deepFreeze(this.#store.getFindingDecision(id)); }
  getChapterAuditRun(auditId: string) { return deepFreeze(this.#store.getChapterAuditRun?.(auditId) ?? null); }
  getSemanticAnalysisCache(cacheKey: string) { return deepFreeze(this.#store.getSemanticAnalysisCache?.(cacheKey) ?? null); }
  listChapterAuditRuns(scope: ProjectBranch, chapterId?: string) { return deepFreeze(this.#store.listChapterAuditRuns?.(scope, chapterId) ?? []); }
  getCompilerAttestation(proposalId: string) { return deepFreeze(this.#store.getCompilerAttestation(proposalId)); }
  getActiveNarrativeRevision(scope: ProjectBranch) { return deepFreeze(this.#store.getActiveNarrativeRevision(scope)); }
  getNarrativeRevision(id: string) { return deepFreeze(this.#store.getNarrativeRevision(id)); }
  listCanonEvents(narrativeRevisionId: string) { return deepFreeze(this.#store.listCanonEvents(narrativeRevisionId)); }
  listCanonEventsForBranch(scope: ProjectBranch) { return deepFreeze(this.#store.listCanonEventsForBranch(scope)); }
  listCanonEventsForRevision(scope: ProjectBranch, canonRevisionId: string, boundaryChapterId?: string, boundaryOrderKey?: number) {
    return deepFreeze(this.#store.listCanonEventsForRevision(scope, canonRevisionId, boundaryChapterId, boundaryOrderKey));
  }
  listEffectiveCanonEvents(scope: ProjectBranch, canonRevisionId: string, boundary?: NarrativeBoundary | { chapterId?: string; orderKey?: number }) {
    return deepFreeze(this.#store.listEffectiveCanonEvents(scope, canonRevisionId, boundary));
  }
  listChapterCatalog(scope: ProjectBranch) {
    return deepFreeze(this.#store.listChapterCatalog(scope));
  }
  getHardStateSnapshot(revisionId: string) { return deepFreeze(this.#store.getHardStateSnapshot(revisionId)); }
  listDependencyEdges(scope: ProjectBranch) { return deepFreeze(this.#store.listDependencyEdges(scope)); }
  getImpactReport(id: string) { return deepFreeze(this.#store.getImpactReport(id)); }
  getRetconDecision(id: string) { return deepFreeze(this.#store.getRetconDecision(id)); }
  getRestorationDecision(id: string) { return deepFreeze(this.#store.getRestorationDecision(id)); }
  getDerivedReadiness(scope: ProjectBranch, narrativeRevisionId: string) {
    return deepFreeze(this.#store.getDerivedReadiness(scope, narrativeRevisionId));
  }

  // W2-L01 Workspace & Design
  getWorkspaceArtifact(id: string) { return deepFreeze(this.#store.getWorkspaceArtifact(id)); }
  listWorkspaceArtifacts(scope: ProjectBranch, filter?: { type?: any; state?: any }) {
    return deepFreeze(this.#store.listWorkspaceArtifacts(scope, filter));
  }
  getDesignRevision(id: string) { return deepFreeze(this.#store.getDesignRevision(id)); }
  getCurrentAcceptedDesignRevision(scope: ProjectBranch) { return deepFreeze(this.#store.getCurrentAcceptedDesignRevision(scope)); }
  listDesignRevisions(scope: ProjectBranch) { return deepFreeze(this.#store.listDesignRevisions(scope)); }

  // W2-L02 Plan & Realization
  getPlanRevision(id: string) { return deepFreeze(this.#store.getPlanRevision(id)); }
  getCurrentAcceptedPlanRevision(scope: ProjectBranch) { return deepFreeze(this.#store.getCurrentAcceptedPlanRevision(scope)); }
  listPlanRevisions(scope: ProjectBranch) { return deepFreeze(this.#store.listPlanRevisions(scope)); }
  getPlanAlternative(id: string) { return deepFreeze(this.#store.getPlanAlternative(id)); }
  listPlanAlternatives(scope: ProjectBranch) { return deepFreeze(this.#store.listPlanAlternatives(scope)); }
  getRealizationReport(scope: ProjectBranch, chapterId: string, revisions?: { planRevisionId?: string; canonRevisionId?: string }) {
    return deepFreeze(this.#store.getRealizationReport(scope, chapterId, revisions));
  }
  listPlanDriftReports(scope: ProjectBranch) { return deepFreeze(this.#store.listPlanDriftReports(scope)); }

  // W2-L03 Temporal & Knowledge
  getTemporalEvent(eventId: string) { return deepFreeze(this.#store.getTemporalEvent(eventId)); }
  listTemporalEvents(scope: ProjectBranch) { return deepFreeze(this.#store.listTemporalEvents(scope)); }
  getCharacterKnowledge(scope: ProjectBranch, characterEntityId: string, propositionId: string, boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }) {
    return deepFreeze(this.#store.getCharacterKnowledge(scope, characterEntityId, propositionId, boundary));
  }
  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string) {
    return deepFreeze(this.#store.listCharacterKnowledge(scope, characterEntityId));
  }
  getReaderKnowledge(scope: ProjectBranch, propositionId: string, boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }) {
    return deepFreeze(this.#store.getReaderKnowledge(scope, propositionId, boundary));
  }
  listReaderKnowledge(scope: ProjectBranch) {
    return deepFreeze(this.#store.listReaderKnowledge(scope));
  }
  getKnowledgeVersion(scope: ProjectBranch) {
    return this.#store.getKnowledgeVersion(scope);
  }

  // W2-L04 Context
  getContextPackage(cacheKey: string) { return deepFreeze(this.#store.getContextPackage(cacheKey)); }

  // W5-L05 Retrieval Index
  getSearchDocument(id: string) { return deepFreeze(this.#store.getSearchDocument(id)); }
  listSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace | undefined; revisionId?: string | undefined }) { return deepFreeze(this.#store.listSearchDocuments(scope, filter)); }
  search(query: NarrativeSearchQuery) { return deepFreeze(this.#store.search(query)); }
  getSearchIndexStats(scope: ProjectBranch) { return deepFreeze(this.#store.getSearchIndexStats(scope)); }

  // W5-L06 Derived Narrative Graph
  getGraphNeighborhood(query: GraphNeighborhoodQuery) { return deepFreeze(this.#store.getGraphNeighborhood(query)); }
  getGraphStats(scope: ProjectBranch) { return deepFreeze(this.#store.getGraphStats(scope)); }
  listGraphProjection(scope: ProjectBranch) { return deepFreeze(this.#store.listGraphProjection?.(scope) ?? { nodes: [], edges: [] }); }
  getDerivedProjectionBuildStates(scope: ProjectBranch) {
    return deepFreeze(this.#store.listDerivedProjectionBuildStates?.(scope) ?? []);
  }

  // W6-L01 Temporal Wiki & Chapter Digest read boundary
  getTemporalWikiEntry(entryId: string) {
    return deepFreeze(this.#store.getTemporalWikiEntry?.(entryId) ?? null);
  }
  listTemporalWikiEntries(query: import("@narrative-os/contracts").ListTemporalWikiQuery) {
    return deepFreeze(this.#store.listTemporalWikiEntries?.(query) ?? []);
  }
  getChapterDigest(scope: ProjectBranch, chapterId: string, preferredTier?: import("@narrative-os/contracts").WikiAuthorityTier) {
    return deepFreeze(this.#store.getChapterDigest?.(scope, chapterId, preferredTier) ?? null);
  }
  listChapterDigests(
    scope: ProjectBranch,
    options?: { includeDraftOverlay?: boolean | undefined; authorityTier?: import("@narrative-os/contracts").WikiAuthorityTier | undefined }
  ) {
    return deepFreeze(this.#store.listChapterDigests?.(scope, options) ?? []);
  }

  // W7-L01 Novel DeepWiki Thread read boundary
  getWikiThreadPage(threadId: string) {
    return deepFreeze(this.#store.getWikiThreadPage?.(threadId) ?? null);
  }
  listWikiThreadPages(query: import("@narrative-os/contracts").ListWikiThreadPagesQuery) {
    return deepFreeze(this.#store.listWikiThreadPages?.(query) ?? []);
  }
}

/**
 * Main NarrativeKernel coordinator for Wave 1.
 */
export class NarrativeKernel implements NarrativeStore {
  #store: NarrativeStore;
  #compiler: CompilerPipeline;
  #canonState: CanonStateEngine;
  #classifier: ImpactClassifier;
  #workspace: WorkspaceService;
  #promotion: PromotionService;
  #design: DesignEngine;
  #storyTime: StoryTimeEngine;
  #knowledgeProjector: KnowledgeProjector;
  #leakEvaluator: LeakEvaluator;
  #plan: PlanEngine;
  #realization: RealizationEngine;
  #driftDetector: PlanDriftDetector;
  #contextCompiler: ContextCompiler;
  #narrativeExplore: NarrativeExplore;
  #narrativeState: NarrativeStateViewService;
  #temporalWiki: TemporalWikiService;
  #storyLedger: StoryProgressLedgerService;
  #novelGraph: NovelGraphService;
  #searchIndexer: SearchIndexer;
  #graphIndexer: GraphIndexer;
  #coordinator: DerivedProjectionCoordinator;
  #semantic: SemanticEngine;

  constructor(store: NarrativeStore) {
    this.#store = store;
    this.#compiler = new CompilerPipeline(store);
    this.#canonState = new CanonStateEngine(store);
    this.#classifier = new ImpactClassifier();
    this.#workspace = new WorkspaceService(store);
    this.#promotion = new PromotionService(store);
    this.#searchIndexer = new SearchIndexer(store);
    this.#graphIndexer = new GraphIndexer(store);
    this.#coordinator = new DerivedProjectionCoordinator(store, this.#searchIndexer, this.#graphIndexer);
    this.#design = new DesignEngine(store, this.#coordinator);
    this.#storyTime = new StoryTimeEngine(store);
    this.#knowledgeProjector = new KnowledgeProjector(store);
    this.#leakEvaluator = new LeakEvaluator(store);
    this.#plan = new PlanEngine(store, this.#coordinator);
    this.#realization = new RealizationEngine(store);
    this.#driftDetector = new PlanDriftDetector(store);
    this.#contextCompiler = new ContextCompiler(store);
    this.#narrativeExplore = new NarrativeExplore(store);
    this.#narrativeState = new NarrativeStateViewService(store);
    this.#temporalWiki = new TemporalWikiService(store);
    this.#storyLedger = new StoryProgressLedgerService(store, this.#temporalWiki);
    this.#novelGraph = new NovelGraphService(store, this.#temporalWiki, this.#storyLedger);
    this.#semantic = new SemanticEngine(new NarrativeReadBoundary(store), store);
  }

  get compiler(): CompilerPipeline { return this.#compiler; }
  get canonState(): CanonStateEngine { return this.#canonState; }
  get workspace(): WorkspaceService { return this.#workspace; }
  get promotion(): PromotionService { return this.#promotion; }
  get design(): DesignEngine { return this.#design; }
  get storyTime(): StoryTimeEngine { return this.#storyTime; }
  get knowledgeProjector(): KnowledgeProjector { return this.#knowledgeProjector; }
  get leakEvaluator(): LeakEvaluator { return this.#leakEvaluator; }
  get plan(): PlanEngine { return this.#plan; }
  get realization(): RealizationEngine { return this.#realization; }
  get driftDetector(): PlanDriftDetector { return this.#driftDetector; }
  get contextCompiler(): ContextCompiler { return this.#contextCompiler; }
  get narrativeExplore(): NarrativeExplore { return this.#narrativeExplore; }
  get narrativeState(): NarrativeStateViewService { return this.#narrativeState; }
  get temporalWiki(): TemporalWikiService { return this.#temporalWiki; }
  get storyLedger(): StoryProgressLedgerService { return this.#storyLedger; }
  get novelGraph(): NovelGraphService { return this.#novelGraph; }
  getStoryProgressLedger(scope: ProjectBranch, options?: StoryLedgerQueryOptions) {
    return this.#storyLedger.buildLedger(scope, options);
  }
  getNarrativeState(scope: ProjectBranch, options?: { boundaryChapterId?: string; includeKnowledge?: boolean; recentCanonLimit?: number }) {
    return this.#narrativeState.get(scope, options);
  }
  explore(query: NarrativeExploreQuery) { return this.#narrativeExplore.explore(query); }
  get searchIndexer(): SearchIndexer { return this.#searchIndexer; }
  get graphIndexer(): GraphIndexer { return this.#graphIndexer; }
  get projectionCoordinator(): DerivedProjectionCoordinator { return this.#coordinator; }
  get semantic(): SemanticEngine { return this.#semantic; }
  get chapterAudit(): SemanticEngine { return this.#semantic; }

  getReadBoundary(): NarrativeReadStore { return new NarrativeReadBoundary(this.#store); }
  saveSemanticAnalysisCache(record: import("@narrative-os/contracts").SemanticAnalysisCacheRecord): void {
    this.#store.saveSemanticAnalysisCache?.(record);
  }

  close(): void { this.#store.close(); }
  createWorkingDraft(input: CreateWorkingDraftInput) { return this.#store.createWorkingDraft(input); }
  getWorkingDraft(scope: NarrativeScope) { return this.#store.getWorkingDraft(scope); }
  updateWorkingDraft(input: UpdateWorkingDraftInput) { return this.#store.updateWorkingDraft(input); }
  submitSourceRevision(input: SubmitSourceRevisionInput) {
    const rev = this.#store.submitSourceRevision(input);
    this.#coordinator.onSourceUpdated({ projectId: input.projectId, branchId: input.branchId });
    return rev;
  }
  acceptSourceRevision(input: AcceptSourceRevisionInput) {
    const rev = this.#store.acceptSourceRevision(input);
    this.#semantic.rebindOverridesToSourceRevision(
      { projectId: rev.projectId, branchId: rev.branchId },
      computeWorkingTextHash(rev.content),
      rev.contentHash,
      rev.id
    );
    this.#coordinator.onSourceUpdated({ projectId: rev.projectId, branchId: rev.branchId });
    return rev;
  }
  rejectSourceRevision(input: RejectSourceRevisionInput) { return this.#store.rejectSourceRevision(input); }
  restoreSourceRevision(input: RestoreSourceRevisionInput) {
    const rev = this.#store.restoreSourceRevision(input);
    this.#coordinator.onSourceUpdated({ projectId: rev.projectId, branchId: rev.branchId });
    return rev;
  }
  restoreAndAcceptSourceRevision(input: RestoreAndAcceptSourceRevisionInput) {
    const rev = this.#store.restoreAndAcceptSourceRevision(input);
    this.#semantic.rebindOverridesToSourceRevision(
      { projectId: rev.projectId, branchId: rev.branchId },
      computeWorkingTextHash(rev.content),
      rev.contentHash,
      rev.id
    );
    this.#coordinator.onSourceUpdated({ projectId: rev.projectId, branchId: rev.branchId });
    return rev;
  }
  getSourceRevision(id: string) { return this.#store.getSourceRevision(id); }
  listSourceRevisions(scope: NarrativeScope) { return this.#store.listSourceRevisions(scope); }
  listSourceRevisionsForBranch(scope: ProjectBranch) { return this.#store.listSourceRevisionsForBranch(scope); }
  getCurrentAcceptedSourceRevision(scope: NarrativeScope) { return this.#store.getCurrentAcceptedSourceRevision(scope); }
  createEvidenceAnchor(input: CreateEvidenceAnchorInput) { return this.#store.createEvidenceAnchor(input); }
  getEvidenceAnchor(id: string) { return this.#store.getEvidenceAnchor(id); }
  createEntity(input: CreateEntityInput) {
    const res = this.#store.createEntity(input);
    this.#coordinator.onIdentityUpdated({ projectId: res.projectId, branchId: res.branchId });
    return res;
  }
  getEntity(id: string) { return this.#store.getEntity(id); }
  findEntityCandidates(scope: ProjectBranch, text: string) { return this.#store.findEntityCandidates(scope, text); }
  listEntities(scope: ProjectBranch) { return this.#store.listEntities(scope); }
  renameEntity(input: RenameEntityInput) {
    const res = this.#store.renameEntity(input);
    this.#coordinator.onIdentityUpdated({ projectId: res.projectId, branchId: res.branchId });
    return res;
  }
  addAlias(input: AddAliasInput) {
    const entity = this.#store.getEntity(input.entityId);
    const res = this.#store.addAlias(input);
    if (entity?.projectId && entity?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: entity.projectId, branchId: entity.branchId });
    }
    return res;
  }
  addSecretIdentity(input: AddSecretIdentityInput) {
    const entity = this.#store.getEntity(input.publicEntityId) ?? this.#store.getEntity(input.secretEntityId);
    const res = this.#store.addSecretIdentity(input);
    if (entity?.projectId && entity?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: entity.projectId, branchId: entity.branchId });
    }
    return res;
  }
  mergeEntities(input: MergeEntitiesInput) {
    const res = this.#store.mergeEntities(input);
    if (res?.projectId && res?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: res.projectId, branchId: res.branchId });
    }
    return res;
  }
  splitEntity(input: SplitEntityInput) {
    const res = this.#store.splitEntity(input);
    if (res?.event?.projectId && res?.event?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: res.event.projectId, branchId: res.event.branchId });
    }
    return res;
  }
  supersedeEntity(input: SupersedeEntityInput) {
    const res = this.#store.supersedeEntity(input);
    if (res?.projectId && res?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: res.projectId, branchId: res.branchId });
    }
    return res;
  }
  invalidateEntity(input: InvalidateEntityInput) {
    const res = this.#store.invalidateEntity(input);
    if (res?.projectId && res?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: res.projectId, branchId: res.branchId });
    }
    return res;
  }
  listEntityLineage(entityId: string) { return this.#store.listEntityLineage(entityId); }
  createMention(input: CreateMentionInput) {
    const res = this.#store.createMention(input);
    if (res?.projectId && res?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: res.projectId, branchId: res.branchId });
    }
    return res;
  }
  getMention(id: string) { return this.#store.getMention(id); }
  bindMention(input: BindMentionInput) {
    const mention = this.#store.getMention(input.mentionId);
    const res = this.#store.bindMention(input);
    if (mention?.projectId && mention?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: mention.projectId, branchId: mention.branchId });
    }
    return res;
  }
  invalidateMention(input: InvalidateMentionInput) {
    const mention = this.#store.getMention(input.mentionId);
    const res = this.#store.invalidateMention(input);
    if (mention?.projectId && mention?.branchId) {
      this.#coordinator.onIdentityUpdated({ projectId: mention.projectId, branchId: mention.branchId });
    }
    return res;
  }
  listMentionBindings(mentionId: string) { return this.#store.listMentionBindings(mentionId); }
  createProposal(input: CreateProposalInput) { return this.#store.createProposal(input); }

  // W1-L02 compiler methods
  getCandidateBundle(id: string) { return this.#store.getCandidateBundle(id); }
  getChangeSetProposal(id: string) { return this.#store.getChangeSetProposal(id); }
  createFindingDecision(input: CreateFindingDecisionInput): FindingDecision { return this.#store.createFindingDecision(input); }
  getFindingDecision(id: string) { return this.#store.getFindingDecision(id); }
  getCompilerAttestation(proposalId: string): CompilerAttestation | null { return this.#store.getCompilerAttestation(proposalId); }
  getChapterAuditRun(auditId: string) { return this.#store.getChapterAuditRun?.(auditId) ?? null; }
  getSemanticAnalysisCache(cacheKey: string) { return this.#store.getSemanticAnalysisCache?.(cacheKey) ?? null; }
  listChapterAuditRuns(scope: ProjectBranch, chapterId?: string) { return this.#store.listChapterAuditRuns?.(scope, chapterId) ?? []; }

  // W1-L03 canon methods
  activateProposal(input: ActivateProposalInput) {
    const rev = this.#store.activateProposal(input);
    const scope: ProjectBranch = { projectId: rev.projectId, branchId: rev.branchId };
    this.processDerivedWork(scope, rev.id);
    this.#coordinator.onCanonActivated(scope);
    return rev;
  }
  getActiveNarrativeRevision(scope: ProjectBranch) { return this.#store.getActiveNarrativeRevision(scope); }
  getNarrativeRevision(id: string) { return this.#store.getNarrativeRevision(id); }
  listCanonEvents(narrativeRevisionId: string) { return this.#store.listCanonEvents(narrativeRevisionId); }
  listCanonEventsForBranch(scope: ProjectBranch) { return this.#store.listCanonEventsForBranch(scope); }
  listCanonEventsForRevision(scope: ProjectBranch, canonRevisionId: string, boundaryChapterId?: string, boundaryOrderKey?: number): CanonEvent[] {
    return this.#store.listCanonEventsForRevision(scope, canonRevisionId, boundaryChapterId, boundaryOrderKey);
  }
  listEffectiveCanonEvents(scope: ProjectBranch, canonRevisionId: string, boundary?: NarrativeBoundary | { chapterId?: string; orderKey?: number }): CanonEvent[] {
    return this.#store.listEffectiveCanonEvents(scope, canonRevisionId, boundary);
  }
  registerChapterOrder(entry: ChapterCatalogEntry): ChapterCatalogEntry {
    return this.#store.registerChapterOrder(entry);
  }
  listChapterCatalog(scope: ProjectBranch): ChapterCatalogEntry[] {
    return this.#store.listChapterCatalog(scope);
  }
  saveHardStateSnapshot(snapshot: HardStateSnapshot) { this.#store.saveHardStateSnapshot(snapshot); }
  getHardStateSnapshot(revisionId: string) { return this.#store.getHardStateSnapshot(revisionId); }
  deleteHardStateSnapshots(scope: ProjectBranch) { this.#store.deleteHardStateSnapshots(scope); }

  createDependencyEdge(input: CreateDependencyEdgeInput) {
    const edge = this.#store.createDependencyEdge(input);
    try {
      this.#coordinator.rebuildGraph({ projectId: edge.projectId, branchId: edge.branchId });
    } catch {
      // Non-fatal
    }
    return edge;
  }
  listDependencyEdges(scope: ProjectBranch) { return this.#store.listDependencyEdges(scope); }
  saveImpactReport(report: ImpactReport) { return this.#store.saveImpactReport(report); }
  getImpactReport(id: string) { return this.#store.getImpactReport(id); }
  createRetconDecision(input: CreateRetconDecisionInput) { return this.#store.createRetconDecision(input); }
  getRetconDecision(id: string) { return this.#store.getRetconDecision(id); }
  createRestorationDecision(input: CreateRestorationDecisionInput) { return this.#store.createRestorationDecision(input); }
  getRestorationDecision(id: string) { return this.#store.getRestorationDecision(id); }
  listUnresolvedMentions(scope: ProjectBranch) { return this.#store.listUnresolvedMentions(scope); }
  listMentions(scope: ProjectBranch) { return this.#store.listMentions(scope); }
  getDerivedReadiness(scope: ProjectBranch, narrativeRevisionId: string): DerivedReadiness {
    return this.#store.getDerivedReadiness(scope, narrativeRevisionId);
  }
  rebuildTemporalKnowledge(scope: ProjectBranch, targetRevisionId?: string) {
    return this.#knowledgeProjector.rebuildProjections(scope, targetRevisionId);
  }
  processDerivedWork(scope: ProjectBranch, narrativeRevisionId?: string): DerivedReadiness {
    const revId = narrativeRevisionId ?? this.#store.getActiveNarrativeRevision(scope)?.activeRevisionId;
    if (!revId) {
      return { narrativeRevisionId: "none", status: "READY", items: [] };
    }

    const items = this.#store.listDerivedWork(scope, revId);
    for (const item of items) {
      if (item.status === "COMPLETED") continue;
      this.#store.updateDerivedWorkStatus({ id: item.id, status: "RUNNING" });

      try {
        switch (item.kind) {
          case "IMPACT": {
            this.computePostActivationImpact(revId);
            break;
          }
          case "KNOWLEDGE": {
            this.rebuildTemporalKnowledge(scope, revId);
            this.#coordinator.onKnowledgeUpdated(scope);
            break;
          }
          case "REALIZATION": {
            const currentPlan = this.#store.getCurrentAcceptedPlanRevision(scope);
            if (currentPlan) {
              const rev = this.#store.getNarrativeRevision(revId);
              const proposal = rev ? this.#store.getChangeSetProposal(rev.changeSetProposalId) : null;
              if (!proposal || !proposal.chapterId) {
                throw new Error(`Cannot compute realization: proposal or chapterId not found for revision ${revId}`);
              }
              this.#realization.computeRealization({
                projectId: scope.projectId,
                branchId: scope.branchId,
                planRevisionId: currentPlan.id,
                canonRevisionId: revId,
                chapterId: proposal.chapterId
              });
              this.#coordinator.onRealizationUpdated(scope);
            }
            break;
          }
          case "CONTEXT_INVALIDATION": {
            this.#store.invalidateContextCache(scope, { canonRevisionId: revId });
            break;
          }
        }
        this.#store.updateDerivedWorkStatus({ id: item.id, status: "COMPLETED" });
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.#store.updateDerivedWorkStatus({ id: item.id, status: "FAILED", error: errorMsg });
      }
    }

    return this.#store.getDerivedReadiness(scope, revId);
  }
  enqueueDerivedWork(input: EnqueueDerivedWorkInput): DerivedWorkItem[] {
    return this.#store.enqueueDerivedWork(input);
  }
  listDerivedWork(scope: ProjectBranch, narrativeRevisionId?: string): DerivedWorkItem[] {
    return this.#store.listDerivedWork(scope, narrativeRevisionId);
  }
  updateDerivedWorkStatus(input: UpdateDerivedWorkStatusInput): DerivedWorkItem {
    return this.#store.updateDerivedWorkStatus(input);
  }

  // W2-L01 Workspace & Design
  createWorkspaceArtifact(input: CreateWorkspaceArtifactInput): WorkspaceArtifact {
    const artifact = this.#store.createWorkspaceArtifact(input);
    this.#coordinator.onWorkspaceArtifactUpdated({ projectId: input.projectId, branchId: input.branchId }, input.type);
    return artifact;
  }
  updateWorkspaceArtifact(input: UpdateWorkspaceArtifactInput): WorkspaceArtifact {
    const prev = this.#store.getWorkspaceArtifact(input.id);
    const artifact = this.#store.updateWorkspaceArtifact(input);
    if (prev && prev.type !== artifact.type) {
      this.#coordinator.onWorkspaceArtifactUpdated({ projectId: artifact.projectId, branchId: artifact.branchId });
    } else {
      this.#coordinator.onWorkspaceArtifactUpdated({ projectId: artifact.projectId, branchId: artifact.branchId }, artifact.type);
    }
    return artifact;
  }
  rejectWorkspaceArtifact(input: RejectWorkspaceArtifactInput): WorkspaceArtifact {
    const artifact = this.#store.rejectWorkspaceArtifact(input);
    this.#coordinator.onWorkspaceArtifactUpdated({ projectId: artifact.projectId, branchId: artifact.branchId }, artifact.type);
    return artifact;
  }
  archiveWorkspaceArtifact(input: ArchiveWorkspaceArtifactInput): WorkspaceArtifact {
    const artifact = this.#store.archiveWorkspaceArtifact(input);
    this.#coordinator.onWorkspaceArtifactUpdated({ projectId: artifact.projectId, branchId: artifact.branchId }, artifact.type);
    return artifact;
  }
  getWorkspaceArtifact(id: string): WorkspaceArtifact | null { return this.#store.getWorkspaceArtifact(id); }
  listWorkspaceArtifacts(scope: ProjectBranch, filter?: { type?: WorkspaceArtifactType; state?: WorkspaceLifecycleState }): WorkspaceArtifact[] { return this.#store.listWorkspaceArtifacts(scope, filter); }
  createWorkspaceRelation(input: { fromArtifactId: string; toArtifactId: string; relationType: string }): WorkspaceRelation { return this.#store.createWorkspaceRelation(input); }
  listWorkspaceRelations(artifactId: string): WorkspaceRelation[] { return this.#store.listWorkspaceRelations(artifactId); }
  createPromotionProposal(input: CreatePromotionProposalInput): PromotionProposal { return this.#store.createPromotionProposal(input); }
  getPromotionProposal(id: string): PromotionProposal | null { return this.#store.getPromotionProposal(id); }
  createDesignProposal(input: ProposeDesignChangeInput): DesignProposal { return this.#store.createDesignProposal(input); }
  getDesignProposal(id: string): DesignProposal | null { return this.#store.getDesignProposal(id); }
  acceptDesignProposal(input: AcceptDesignProposalInput): DesignRevision { return this.#design.acceptDesignProposal(input); }
  getDesignRevision(id: string): DesignRevision | null { return this.#store.getDesignRevision(id); }
  getCurrentAcceptedDesignRevision(scope: ProjectBranch): DesignRevision | null { return this.#store.getCurrentAcceptedDesignRevision(scope); }
  listDesignRevisions(scope: ProjectBranch): DesignRevision[] { return this.#store.listDesignRevisions(scope); }

  // W2-L02 Plan & Realization
  createPlanProposal(input: ProposePlanChangeInput): PlanProposal { return this.#store.createPlanProposal(input); }
  getPlanProposal(id: string): PlanProposal | null { return this.#store.getPlanProposal(id); }
  acceptPlanProposal(input: AcceptPlanProposalInput): PlanRevision { return this.#plan.acceptPlanProposal(input); }
  getPlanRevision(id: string): PlanRevision | null { return this.#store.getPlanRevision(id); }
  getCurrentAcceptedPlanRevision(scope: ProjectBranch): PlanRevision | null { return this.#store.getCurrentAcceptedPlanRevision(scope); }
  listPlanRevisions(scope: ProjectBranch): PlanRevision[] { return this.#store.listPlanRevisions(scope); }
  createPlanAlternative(input: CreatePlanAlternativeInput): PlanAlternative { return this.#store.createPlanAlternative(input); }
  getPlanAlternative(id: string): PlanAlternative | null { return this.#store.getPlanAlternative(id); }
  listPlanAlternatives(scope: ProjectBranch): PlanAlternative[] { return this.#store.listPlanAlternatives(scope); }
  saveRealizationReport(report: RealizationReport): void { this.#store.saveRealizationReport(report); }
  getRealizationReport(scope: ProjectBranch, chapterId: string, revisions?: { planRevisionId?: string; canonRevisionId?: string }): RealizationReport | null {
    return this.#store.getRealizationReport(scope, chapterId, revisions);
  }
  savePlanDriftReport(report: PlanDriftReport): void { this.#store.savePlanDriftReport(report); }
  getPlanDriftReport(id: string): PlanDriftReport | null { return this.#store.getPlanDriftReport(id); }
  listPlanDriftReports(scope: ProjectBranch): PlanDriftReport[] { return this.#store.listPlanDriftReports(scope); }

  // W2-L03 Temporal & Knowledge
  saveTemporalEvent(event: TemporalEvent): void { this.#store.saveTemporalEvent(event); }
  getTemporalEvent(eventId: string): TemporalEvent | null { return this.#store.getTemporalEvent(eventId); }
  listTemporalEvents(scope: ProjectBranch): TemporalEvent[] { return this.#store.listTemporalEvents(scope); }
  saveCharacterKnowledge(record: CharacterKnowledge): void { this.#store.saveCharacterKnowledge(record); }
  getCharacterKnowledge(scope: ProjectBranch, characterEntityId: string, propositionId: string, boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }): CharacterKnowledge | null {
    return this.#store.getCharacterKnowledge(scope, characterEntityId, propositionId, boundary);
  }
  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): CharacterKnowledge[] { return this.#store.listCharacterKnowledge(scope, characterEntityId); }
  saveReaderKnowledge(record: ReaderKnowledge): void { this.#store.saveReaderKnowledge(record); }
  getReaderKnowledge(scope: ProjectBranch, propositionId: string, boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }): ReaderKnowledge | null {
    return this.#store.getReaderKnowledge(scope, propositionId, boundary);
  }
  listReaderKnowledge(scope: ProjectBranch): ReaderKnowledge[] { return this.#store.listReaderKnowledge(scope); }
  deleteKnowledgeProjections(scope: ProjectBranch): void { this.#store.deleteKnowledgeProjections(scope); }
  replaceKnowledgeProjections(scope: ProjectBranch, characterRecords: readonly CharacterKnowledge[], readerRecords: readonly ReaderKnowledge[]): void {
    this.#store.replaceKnowledgeProjections(scope, characterRecords, readerRecords);
  }
  getKnowledgeVersion(scope: ProjectBranch): number { return this.#store.getKnowledgeVersion(scope); }

  // W2-L04 Context Cache
  saveContextPackage(pkg: ContextPackage): void { this.#store.saveContextPackage(pkg); }
  getContextPackage(cacheKey: string): ContextPackage | null { return this.#store.getContextPackage(cacheKey); }
  invalidateContextCache(scope: ProjectBranch, filter?: { canonRevisionId?: string; designRevisionId?: string; planRevisionId?: string }): void {
    this.#store.invalidateContextCache(scope, filter);
  }

  // High-level operations
  compileFormal(input: FormalCompileInput, validationContext?: ValidationContext) {
    return this.#compiler.compileFormal(input, validationContext);
  }
  compilePreview(input: PreviewCompileInput, validationContext?: ValidationContext) {
    return this.#compiler.compilePreview(input, validationContext);
  }
  getHardState(scope: ProjectBranch) { return this.#canonState.getCurrentState(scope); }
  getStateAtBoundary(scope: ProjectBranch, boundary: NarrativeBoundary) { return this.#canonState.getStateAtBoundary(scope, boundary); }
  replayCanon(scope: ProjectBranch, targetRevisionId?: string) { return this.#canonState.replayFromCanon(scope, targetRevisionId); }
  verifyConvergence(scope: ProjectBranch) { return this.#canonState.verifyConvergence(scope); }

  previewImpact(proposal: ValidatedChangeSetProposal): ImpactReport {
    const scope = proposal.scope;
    const active = this.getActiveNarrativeRevision(scope);
    const baseState = active ? this.getHardState(scope) : null;

    // Simulate applying proposal candidates to state
    let targetState = baseState ? JSON.parse(JSON.stringify(baseState)) : {
      characterLocations: {}, characterLifeStatuses: {}, itemOwners: {}, factionMemberships: {}
    };

    for (const cand of proposal.hardCanonCandidates) {
      if (cand.eventType === "CharacterLifeStatusChanged") {
        const charId = String(cand.payload.characterEntityId ?? cand.payload.characterId);
        targetState.characterLifeStatuses[charId] = {
          status: cand.payload.status,
          boundaryOrder: 999999,
          eventId: cand.id
        };
      } else if (cand.eventType === "CharacterLocationChanged") {
        const charId = String(cand.payload.characterEntityId ?? cand.payload.characterId);
        targetState.characterLocations[charId] = {
          locationEntityId: String(cand.payload.locationEntityId ?? cand.payload.locationId),
          boundaryOrder: 999999,
          eventId: cand.id
        };
      } else if (cand.eventType === "ItemOwnershipTransferred" || cand.eventType === "ItemOwnerChanged") {
        const itemId = String(cand.payload.itemEntityId ?? cand.payload.itemId);
        const ownerId = String(cand.payload.newOwnerEntityId ?? cand.payload.ownerEntityId ?? cand.payload.ownerId ?? cand.payload.characterId);
        targetState.itemOwners[itemId] = {
          ownerEntityId: ownerId,
          boundaryOrder: 999999,
          eventId: cand.id
        };
      } else if (cand.eventType === "FactionMembershipChanged") {
        const memberId = String(cand.payload.memberEntityId ?? cand.payload.entityId ?? cand.payload.characterId);
        const factionId = String(cand.payload.factionEntityId ?? cand.payload.factionId);
        const action = cand.payload.action ?? "JOIN";
        const current: string[] = targetState.factionMemberships[memberId]?.factionEntityIds ?? [];
        let updated: string[];
        if (action === "LEAVE") {
          updated = current.filter((id: string) => id !== factionId);
        } else {
          updated = current.includes(factionId) ? current : [...current, factionId];
        }
        targetState.factionMemberships[memberId] = {
          factionEntityIds: updated,
          boundaryOrder: 999999,
          eventId: cand.id
        };
      }
    }

    const delta = computeSemanticDelta(baseState, targetState, active?.activeRevisionId ?? null, "proposal-preview");
    const changedNodeIds = [
      ...delta.stateChanges.map((s) => s.entityId),
      ...delta.removals.map((r) => r.entityId ?? r.key),
      ...delta.additions.map((a) => a.entityId ?? a.key)
    ];

    const traverser = new DependencyTraverser({ store: this.#store, scope });
    const steps = traverser.traverseReverse(changedNodeIds);
    const items = this.#classifier.classify(delta, steps);

    const report: ImpactReport = {
      id: `preview-impact-${proposal.id}`,
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: active?.activeRevisionId ?? null,
      targetRevisionId: "proposal-preview",
      isPreview: true,
      delta,
      items,
      createdAt: Date.now()
    };

    return this.saveImpactReport(report);
  }

  computePostActivationImpact(revisionId: string): ImpactReport {
    const revision = this.getNarrativeRevision(revisionId);
    if (!revision) {
      throw new Error(`Revision ${revisionId} not found`);
    }

    const scope = { projectId: revision.projectId, branchId: revision.branchId };
    const baseRevisionId = revision.parentRevisionId;
    const baseSnapshot = baseRevisionId ? this.getHardStateSnapshot(baseRevisionId) : null;
    const targetSnapshot = this.getHardStateSnapshot(revision.id);

    const baseState = baseSnapshot ? baseSnapshot.state : (baseRevisionId ? this.replayCanon(scope, baseRevisionId) : null);
    const targetState = targetSnapshot ? targetSnapshot.state : this.replayCanon(scope, revision.id);

    const delta = computeSemanticDelta(baseState, targetState, baseRevisionId, revision.id);
    const changedNodeIds = [
      ...delta.stateChanges.map((s) => s.entityId),
      ...delta.removals.map((r) => r.entityId ?? r.key),
      ...delta.additions.map((a) => a.entityId ?? a.key)
    ];

    const traverser = new DependencyTraverser({ store: this.#store, scope });
    const steps = traverser.traverseReverse(changedNodeIds);
    const items = this.#classifier.classify(delta, steps);

    const report: ImpactReport = {
      id: `impact-report-${revision.id}`,
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId,
      targetRevisionId: revision.id,
      isPreview: false,
      delta,
      items,
      createdAt: Date.now()
    };

    return this.saveImpactReport(report);
  }

  reResolveMentions(scope: ProjectBranch, entityId: string, actor: Actor, operationId: string): ReResolveResult {
    const result = reResolveMentions(this.#store, scope, entityId, actor, operationId);
    if (result.reboundCount > 0) this.#coordinator.onIdentityUpdated(scope);
    return result;
  }

  // W5-L05 Retrieval Index methods
  upsertSearchDocuments(docs: NarrativeSearchDocument[]) { return this.#store.upsertSearchDocuments(docs); }
  deleteSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace | undefined; authorityId?: string | undefined; id?: string | undefined }) { return this.#store.deleteSearchDocuments(scope, filter); }
  getSearchDocument(id: string) { return this.#store.getSearchDocument(id); }
  listSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace | undefined; revisionId?: string | undefined }) { return this.#store.listSearchDocuments(scope, filter); }
  search(query: NarrativeSearchQuery) { return this.#store.search(query); }
  getSearchIndexStats(scope: ProjectBranch) { return this.#store.getSearchIndexStats(scope); }
  rebuildSearchIndex(scope: ProjectBranch, namespace?: SearchNamespace | undefined) { return this.#coordinator.rebuildSearch(scope, namespace); }

  // W5-L06 Derived Narrative Graph methods
  upsertGraphNodes(nodes: NarrativeGraphNode[]) { return this.#store.upsertGraphNodes(nodes); }
  upsertGraphEdges(edges: NarrativeGraphEdge[]) { return this.#store.upsertGraphEdges(edges); }
  deleteGraph(scope: ProjectBranch, filter?: { nodeClasses?: GraphNodeClass[] | undefined; edgeClasses?: GraphEdgeClass[] | undefined; authorityId?: string | undefined; revisionId?: string | undefined }) {
    return this.#store.deleteGraph(scope, filter);
  }
  getGraphNeighborhood(query: GraphNeighborhoodQuery) { return this.#store.getGraphNeighborhood(query); }
  getGraphStats(scope: ProjectBranch) { return this.#store.getGraphStats(scope); }
  listGraphProjection(scope: ProjectBranch) { return this.#store.listGraphProjection?.(scope) ?? { nodes: [], edges: [] }; }
  getDerivedProjectionBuildStates(scope: ProjectBranch) { return this.#coordinator.getBuildStates(scope); }
  rebuildGraph(scope: ProjectBranch) { return this.#coordinator.rebuildGraph(scope); }
  incrementalUpdateGraph(scope: ProjectBranch, nodeClass: GraphNodeClass) { return this.#coordinator.incrementalUpdateGraph(scope, nodeClass); }
  rebuildDerivedProjections(scope: ProjectBranch) { return this.#coordinator.rebuildAll(scope); }

  upsertTemporalWikiEntry(input: import("@narrative-os/contracts").UpsertTemporalWikiEntryInput) {
    return this.#temporalWiki.upsertEntry(input);
  }
  getTemporalWikiEntry(entryId: string) {
    return this.#temporalWiki.getEntry(entryId);
  }
  listTemporalWikiEntries(query: import("@narrative-os/contracts").ListTemporalWikiQuery) {
    return this.#temporalWiki.listEntries(query);
  }
  deleteTemporalWikiEntry(entryId: string) {
    this.#temporalWiki.deleteEntry(entryId);
  }
  appendWikiProgression(
    entryId: string,
    scope: ProjectBranch,
    input: import("@narrative-os/contracts").UpsertWikiProgressionInput
  ) {
    return this.#temporalWiki.appendProgression(entryId, scope, input);
  }
  promoteWikiProgressionsToCanon(scope: ProjectBranch, chapterId: string) {
    return this.#temporalWiki.promoteProgressionsToCanon(scope, chapterId);
  }
  saveChapterDigest(input: import("@narrative-os/contracts").SaveChapterDigestInput) {
    if (!this.#store.saveChapterDigest) throw new Error("TEMPORAL_WIKI_STORE_UNAVAILABLE");
    return this.#store.saveChapterDigest(input);
  }
  getChapterDigest(
    scope: ProjectBranch,
    chapterId: string,
    preferredTier?: import("@narrative-os/contracts").WikiAuthorityTier
  ) {
    return this.#store.getChapterDigest?.(scope, chapterId, preferredTier) ?? null;
  }
  listChapterDigests(
    scope: ProjectBranch,
    options?: { includeDraftOverlay?: boolean | undefined; authorityTier?: import("@narrative-os/contracts").WikiAuthorityTier | undefined }
  ) {
    return this.#store.listChapterDigests?.(scope, options) ?? [];
  }
  deleteChapterDigest(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier?: import("@narrative-os/contracts").WikiAuthorityTier
  ) {
    this.#store.deleteChapterDigest?.(scope, chapterId, authorityTier);
  }
  upsertWikiThreadPage(input: import("@narrative-os/contracts").UpsertWikiThreadPageInput) {
    return this.#temporalWiki.upsertThreadPage(input);
  }
  getWikiThreadPage(threadId: string) {
    return this.#temporalWiki.getThreadPage(threadId);
  }
  listWikiThreadPages(query: import("@narrative-os/contracts").ListWikiThreadPagesQuery) {
    return this.#temporalWiki.listThreadPages(query);
  }
  deleteWikiThreadPage(threadId: string) {
    this.#temporalWiki.deleteThreadPage(threadId);
  }
  buildWikiRelationGraph(query: import("@narrative-os/contracts").WikiRelationGraphQuery) {
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const liveState =
      query.chapterOrderMax !== undefined
        ? this.#storyLedger.buildLedger(scope, {
            boundaryChapterOrder: query.chapterOrderMax,
            includeDraftOverlay: query.includeDraftOverlay ?? true,
            includeBoundaryState: query.includeBoundaryState ?? true
          }).liveState
        : this.#storyLedger.buildLedger(scope, {
            includeDraftOverlay: query.includeDraftOverlay ?? true,
            includeBoundaryState: query.includeBoundaryState ?? true
          }).liveState;
    return this.#temporalWiki.buildRelationGraph(query, liveState);
  }
  saveManualStateOverrides(
    scope: ProjectBranch,
    chapterId: string,
    patches: readonly import("@narrative-os/contracts").NarrativeStatePatch[],
    manualResolvedLoopIds?: readonly string[]
  ) {
    if (!this.#store.saveManualStateOverrides) throw new Error("NOVEL_GRAPH_STORE_UNAVAILABLE");
    return this.#store.saveManualStateOverrides(scope, chapterId, patches, manualResolvedLoopIds);
  }
  upsertWikiProposal(input: import("@narrative-os/contracts").UpsertWikiProposalInput) {
    if (!this.#store.upsertWikiProposal) throw new Error("WIKI_PROPOSAL_STORE_UNAVAILABLE");
    return this.#store.upsertWikiProposal(input);
  }
  listWikiProposals(
    scope: ProjectBranch,
    status?: import("@narrative-os/contracts").WikiProposalStatus,
    options?: { readonly chapterId?: string | undefined; readonly onlyValidEvidence?: boolean | undefined }
  ) {
    if (!this.#store.listWikiProposals) throw new Error("WIKI_PROPOSAL_STORE_UNAVAILABLE");
    return this.#store.listWikiProposals(scope, status, options);
  }
  decideWikiProposal(input: import("@narrative-os/contracts").DecideWikiProposalInput) {
    if (!this.#store.decideWikiProposal) throw new Error("WIKI_PROPOSAL_STORE_UNAVAILABLE");
    return this.#store.decideWikiProposal(input);
  }
  setOpenLoopOverride(
    scope: ProjectBranch,
    loopId: string,
    status: import("@narrative-os/contracts").OpenLoopOverrideStatus,
    options?: {
      effectiveChapterOrder?: number | undefined;
      resolvedChapterOrder?: number | undefined;
      note?: string | undefined;
    }
  ) {
    if (!this.#store.setOpenLoopOverride) throw new Error("OPEN_LOOP_OVERRIDE_STORE_UNAVAILABLE");
    return this.#store.setOpenLoopOverride(scope, loopId, status, options);
  }
  listOpenLoopOverrides(scope: ProjectBranch) {
    if (!this.#store.listOpenLoopOverrides) throw new Error("OPEN_LOOP_OVERRIDE_STORE_UNAVAILABLE");
    return this.#store.listOpenLoopOverrides(scope);
  }
  listOpenLoopOverrideEvents(scope: ProjectBranch) {
    return this.#store.listOpenLoopOverrideEvents?.(scope) ?? [];
  }
  beginConsolidationAttempt(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: import("@narrative-os/contracts").WikiAuthorityTier;
    readonly sourceKey: string;
    readonly operationId?: string | undefined;
  }) {
    return (
      this.#store.beginConsolidationAttempt?.(input) ?? {
        requestSeq: 1,
        alreadyCompleted: false
      }
    );
  }
  abortConsolidationAttempt(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: import("@narrative-os/contracts").WikiAuthorityTier;
    readonly operationId?: string | undefined;
    readonly requestSeq: number;
  }) {
    this.#store.abortConsolidationAttempt?.(input);
  }
  saveChapterBeatCard(input: import("@narrative-os/contracts").SaveChapterBeatCardInput) {
    if (!this.#store.saveChapterBeatCard) throw new Error("BEAT_CARD_STORE_UNAVAILABLE");
    return this.#store.saveChapterBeatCard(input);
  }
  getChapterBeatCard(scope: ProjectBranch, chapterId: string) {
    if (!this.#store.getChapterBeatCard) throw new Error("BEAT_CARD_STORE_UNAVAILABLE");
    return this.#store.getChapterBeatCard(scope, chapterId);
  }
  commitChapterConsolidation(input: import("@narrative-os/contracts").CommitChapterConsolidationInput) {
    if (!this.#store.commitChapterConsolidation) throw new Error("CONSOLIDATION_STORE_UNAVAILABLE");
    return this.#store.commitChapterConsolidation(input);
  }
  commitCanonChapterConsolidation(input: import("@narrative-os/contracts").CommitCanonConsolidationInput) {
    if (!this.#store.commitCanonChapterConsolidation) throw new Error("CONSOLIDATION_STORE_UNAVAILABLE");
    return this.#store.commitCanonChapterConsolidation(input);
  }
}

export const createNarrativeKernel = (store: NarrativeStore): NarrativeKernel => new NarrativeKernel(store);

/**
 * @deprecated Untrusted client helper. Does not possess compiler authority private key.
 * Any attestation produced by this function has signerKeyId "client-unauthorized"
 * and will be rejected by the Canon activation gate.
 */
export function mintCompilerAttestation(input: {
  compileOperationId: string;
  sourceRevisionId: string;
  proposalId: string;
  bundleId: string;
  hardCanonCandidates: unknown[];
  softSemanticAssertions: unknown[];
  findings?: unknown[];
}): CompilerAttestation {
  return Object.freeze({
    compileOperationId: input.compileOperationId,
    sourceRevisionId: input.sourceRevisionId,
    proposalId: input.proposalId,
    bundleId: input.bundleId,
    materialDigest: computeMaterialDigest(input),
    signature: "unauthorized-client-signature",
    signerKeyId: "client-unauthorized",
    issuedAt: Date.now()
  });
}

/**
 * @deprecated Legacy context scope, no longer serves as an authority boundary.
 */
export function executeWithCompilerAuthority<T>(
  _context: { operationId: string; sourceRevisionId: string },
  fn: () => Promise<T>
): Promise<T> {
  return fn();
}

export * from "./indexing/derived-equivalence.js";
export * from "./semantic/proposition-identity.js";
export * from "./wiki/read-policy.js";
export * from "./wiki/index.js";
export * from "./chapter-audit/deterministic-chapter-gate.js";
