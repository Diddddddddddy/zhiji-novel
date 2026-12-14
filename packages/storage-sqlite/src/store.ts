import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  ENTITY_TYPES,
  NarrativeAuthorityError,
  type AcceptSourceRevisionInput,
  type Actor,
  type AddAliasInput,
  type AddSecretIdentityInput,
  type AuthorityProposal,
  type BindMentionInput,
  type CreateEntityInput,
  type CreateEvidenceAnchorInput,
  type CreateMentionInput,
  type CreateProposalInput,
  type CreateWorkingDraftInput,
  type Entity,
  type EntityAlias,
  type EntityLineageEvent,
  type EntityLifecycleState,
  type EntityType,
  type EvidenceAnchor,
  type InvalidateEntityInput,
  type InvalidateMentionInput,
  type Mention,
  type MentionBinding,
  type MentionResolutionState,
  type MergeEntitiesInput,
  type NarrativeScope,
  type NarrativeStore,
  type Provenance,
  type RenameEntityInput,
  type RejectSourceRevisionInput,
  type RestoreAndAcceptSourceRevisionInput,
  type RestoreSourceRevisionInput,
  type SecretIdentityLink,
  type SourceRevision,
  type SourceRevisionState,
  type SplitEntityInput,
  type SubmitSourceRevisionInput,
  type SupersedeEntityInput,
  type UpdateWorkingDraftInput,
  type WorkingDraft,
  type CandidateBundle,
  type ValidatedChangeSetProposal,
  type ActiveNarrativeRevision,
  type CanonEvent,
  type HardStateSnapshot,
  type NarrativeRevision,
  type ProjectBranch,
  type CreateDependencyEdgeInput,
  type DependencyEdge,
  type ImpactReport,
  type CreateRetconDecisionInput,
  type RetconDecision,
  type CreateRestorationDecisionInput,
  type RestorationDecision,
  type CompilerAttestation,
  type CreateFindingDecisionInput,
  type FindingDecision,
  type ActivateProposalInput,
  type ChapterCatalogEntry,
  type DerivedWorkItem,
  type EnqueueDerivedWorkInput,
  type UpdateDerivedWorkStatusInput,
  type DerivedReadiness,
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
  WorkspaceLifecycleState,
  PlanRevision,
  PlanProposal,
  ProposePlanChangeInput,
  AcceptPlanProposalInput,
  PlanAlternative,
  CreatePlanAlternativeInput,
  RealizationReport,
  PlanDriftReport,
  TemporalEvent,
  CharacterKnowledge,
  ReaderKnowledge,
  ContextPackage,
  type NarrativeBoundary,
  type NarrativeSearchDocument,
  type NarrativeSearchQuery,
  type NarrativeSearchResult,
  type SearchIndexStats,
  type SearchNamespace,
  type NarrativeGraphNode,
  type NarrativeGraphEdge,
  type GraphNeighborhoodQuery,
  type GraphNeighborhoodResult,
  type GraphStats,
  type GraphNodeClass,
  type GraphEdgeClass,
  type SemanticInterpretationOverride,
  type SemanticAnalysisCacheRecord
  ,type DerivedProjectionBuildState
  ,type ChapterAuditRunRecord
  ,type CreatePiAttachmentInput
  ,type ListPiAttachmentsQuery
  ,type PiAttachmentRecord
} from "@narrative-os/contracts";
import { getMigrationHistory, migrateDatabase } from "./migrations.js";
import { SqliteWorkspaceDesignStore } from "./store-workspace-design.js";
import { SqlitePlanRealizationStore } from "./store-plan-realization.js";
import { SqliteTemporalKnowledgeStore } from "./store-temporal-knowledge.js";
import { SqliteContextStore } from "./store-context.js";
import { SqliteSearchStore } from "./store-search.js";
import { SqliteGraphStore } from "./store-graph.js";
import { SQLiteArtifactWorkingCopyStore } from "./store-artifact-working-copies.js";
import { SqlitePiAttachmentsStore } from "./store-pi-attachments.js";
import {
  SqliteTemporalWikiStore,
  type ChapterParagraphChunkMeta,
  type TemporalWikiEntryLite
} from "./store-temporal-wiki.js";
import {
  saveCandidateBundle,
  getCandidateBundle,
  saveChangeSetProposal,
  getChangeSetProposal,
  saveCompilerAuthorityMaterialAtomic,
  getCompilerAttestation,
  type SaveCompilerMaterialInput
} from "./store-compiler.js";
import {
  activateChangeSet,
  getActiveNarrativeRevision,
  getNarrativeRevision,
  listCanonEvents,
  listCanonEventsForBranch,
  listCanonEventsForRevision,
  listEffectiveCanonEvents,
  registerChapterOrder,
  listChapterCatalog,
  saveHardStateSnapshot,
  getHardStateSnapshot,
  deleteHardStateSnapshots
} from "./store-canon.js";
import {
  createDependencyEdge,
  listDependencyEdges,
  saveImpactReport,
  getImpactReport,
  createRetconDecision,
  getRetconDecision,
  createRestorationDecision,
  getRestorationDecision,
  listUnresolvedMentions
} from "./store-impact.js";
import {
  enqueueDerivedWork,
  listDerivedWork,
  updateDerivedWorkStatus,
  getDerivedReadiness
} from "./store-derived-work.js";

type Row = Record<string, unknown>;

const asString = (value: unknown): string => String(value ?? "");
const asNullableString = (value: unknown): string | null => value === null || value === undefined ? null : String(value);
const asNumber = (value: unknown): number => Number(value ?? 0);
const parseJson = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== "string") return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
};
const hash = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

function stableValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item)}`).join(",")}}`;
}

function requireOperationId(value: string | undefined): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new NarrativeAuthorityError("INVALID_OPERATION_ID", "A stable operationId is required for every durable write");
  }
  return value.trim();
}

function scopeValues(scope: NarrativeScope): [string, string, string] {
  return [scope.projectId, scope.branchId, scope.chapterId];
}

function actorValues(actor: Actor): [string, string] {
  return [actor.kind, actor.id];
}

function json(value: unknown): string {
  return JSON.stringify(value ?? {});
}

export interface SqliteNarrativeStoreOptions {
  now?: () => number;
  busyTimeoutMs?: number;
}

export interface ChapterDraftAndSourceMeta {
  readonly chapterId: string;
  readonly draftVersion: number | null;
  readonly draftTitle: string | null;
  readonly draftAuthoringState: WorkingDraft["authoringState"] | null;
  readonly draftCharCount: number;
  readonly draftHash: string | null;
  readonly draftUpdatedAt: number | null;
  readonly acceptedRevisionId: string | null;
  readonly acceptedHash: string | null;
  readonly acceptedCharCount: number;
  readonly acceptedAt: number | null;
  readonly hasSubmittedRevision: boolean;
}

/**
 * Durable W1-L01 authority store.
 *
 * The store deliberately exposes no mutable database handle. All authority
 * writes enter BEGIN IMMEDIATE transactions, and accepted revisions/entities
 * are represented by append-only rows/events plus current-head projections.
 */
export class SqliteNarrativeStore implements NarrativeStore {
  #db: DatabaseSync;
  #workspaceDesignStore: SqliteWorkspaceDesignStore;
  #planRealizationStore: SqlitePlanRealizationStore;
  #temporalKnowledgeStore: SqliteTemporalKnowledgeStore;
  #contextStore: SqliteContextStore;
  #searchStore: SqliteSearchStore;
  #graphStore: SqliteGraphStore;
  #artifactWorkingCopyStore: SQLiteArtifactWorkingCopyStore;
  #piAttachmentsStore: SqlitePiAttachmentsStore;
  #temporalWikiStore: SqliteTemporalWikiStore;
  #draftMetaCache = new Map<
    string,
    {
      readonly draftVersion: number;
      readonly updatedAt: number;
      readonly byteLen: number;
      readonly draftHash: string;
      readonly draftCharCount: number;
    }
  >();
  private readonly now: () => number;
  private closed = false;

  constructor(path: string, options: SqliteNarrativeStoreOptions = {}) {
    this.#db = new DatabaseSync(path);
    this.now = options.now ?? Date.now;
    const busyTimeoutMs = Math.max(0, Math.floor(options.busyTimeoutMs ?? 5_000));
    this.#db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    migrateDatabase(this.#db);
    this.#workspaceDesignStore = new SqliteWorkspaceDesignStore(this.#db);
    this.#planRealizationStore = new SqlitePlanRealizationStore(this.#db);
    this.#temporalKnowledgeStore = new SqliteTemporalKnowledgeStore(this.#db);
    this.#contextStore = new SqliteContextStore(this.#db);
    this.#searchStore = new SqliteSearchStore(this.#db);
    this.#graphStore = new SqliteGraphStore(this.#db);
    this.#artifactWorkingCopyStore = new SQLiteArtifactWorkingCopyStore(this.#db);
    this.#piAttachmentsStore = new SqlitePiAttachmentsStore(this.#db);
    this.#temporalWikiStore = new SqliteTemporalWikiStore(this.#db);
    this.resetInterruptedDerivedBuilds();
  }

  get artifactWorkingCopies(): SQLiteArtifactWorkingCopyStore {
    return this.#artifactWorkingCopyStore;
  }

  get piAttachments(): SqlitePiAttachmentsStore {
    return this.#piAttachmentsStore;
  }

  createPiAttachment(input: CreatePiAttachmentInput): PiAttachmentRecord {
    return this.#piAttachmentsStore.createAttachment(input);
  }

  getPiAttachment(attachmentId: string): PiAttachmentRecord | null {
    return this.#piAttachmentsStore.getAttachment(attachmentId);
  }

  listPiAttachments(query: ListPiAttachmentsQuery): readonly PiAttachmentRecord[] {
    return this.#piAttachmentsStore.listAttachments(query);
  }

  deletePiAttachment(attachmentId: string): void {
    this.#piAttachmentsStore.deleteAttachment(attachmentId);
  }

  get temporalWiki(): SqliteTemporalWikiStore {
    return this.#temporalWikiStore;
  }

  upsertTemporalWikiEntry(
    input: import("@narrative-os/contracts").UpsertTemporalWikiEntryInput
  ): import("@narrative-os/contracts").TemporalWikiEntry {
    return this.#temporalWikiStore.upsertEntry(input);
  }

  getTemporalWikiEntry(entryId: string): import("@narrative-os/contracts").TemporalWikiEntry | null {
    return this.#temporalWikiStore.getEntry(entryId);
  }

  hasAnyTemporalWikiEntries(scope: ProjectBranch): boolean {
    return this.#temporalWikiStore.hasAnyEntries(scope);
  }

  listTemporalWikiEntriesLite(
    query: import("@narrative-os/contracts").ListTemporalWikiQuery
  ): readonly TemporalWikiEntryLite[] {
    return this.#temporalWikiStore.listEntriesLite(query);
  }

  getChapterParagraphChunkMeta(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier: import("@narrative-os/contracts").WikiAuthorityTier
  ): { readonly contentHash: string; readonly chunkCount: number } | null {
    return this.#temporalWikiStore.getChapterParagraphChunkMeta(scope, chapterId, authorityTier);
  }

  listChapterParagraphChunkMeta(scope: ProjectBranch): readonly ChapterParagraphChunkMeta[] {
    return this.#temporalWikiStore.listChapterParagraphChunkMeta(scope);
  }

  listTemporalWikiEntries(
    query: import("@narrative-os/contracts").ListTemporalWikiQuery
  ): readonly import("@narrative-os/contracts").TemporalWikiEntry[] {
    return this.#temporalWikiStore.listEntries(query);
  }

  deleteTemporalWikiEntry(entryId: string): void {
    this.#temporalWikiStore.deleteEntry(entryId);
  }

  appendWikiProgression(
    entryId: string,
    scope: ProjectBranch,
    input: import("@narrative-os/contracts").UpsertWikiProgressionInput
  ): import("@narrative-os/contracts").WikiProgressionEntry {
    return this.#temporalWikiStore.appendProgression(entryId, scope, input);
  }

  promoteWikiProgressionsToCanon(scope: ProjectBranch, chapterId: string): number {
    return this.#temporalWikiStore.promoteProgressionsToCanon(scope, chapterId);
  }

  saveChapterDigest(
    input: import("@narrative-os/contracts").SaveChapterDigestInput
  ): import("@narrative-os/contracts").ChapterDigestRecord {
    return this.#temporalWikiStore.saveChapterDigest(input);
  }

  getChapterDigest(
    scope: ProjectBranch,
    chapterId: string,
    preferredTier?: import("@narrative-os/contracts").WikiAuthorityTier
  ): import("@narrative-os/contracts").ChapterDigestRecord | null {
    return this.#temporalWikiStore.getChapterDigest(scope, chapterId, preferredTier);
  }

  listChapterDigests(
    scope: ProjectBranch,
    options?: {
      includeDraftOverlay?: boolean | undefined;
      authorityTier?: import("@narrative-os/contracts").WikiAuthorityTier | undefined;
    }
  ): readonly import("@narrative-os/contracts").ChapterDigestRecord[] {
    return this.#temporalWikiStore.listChapterDigests(scope, options);
  }

  deleteChapterDigest(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier?: import("@narrative-os/contracts").WikiAuthorityTier
  ): void {
    this.#temporalWikiStore.deleteChapterDigest(scope, chapterId, authorityTier);
  }

  upsertWikiThreadPage(
    input: import("@narrative-os/contracts").UpsertWikiThreadPageInput
  ): import("@narrative-os/contracts").WikiThreadPage {
    return this.#temporalWikiStore.upsertThreadPage(input);
  }

  getWikiThreadPage(threadId: string): import("@narrative-os/contracts").WikiThreadPage | null {
    return this.#temporalWikiStore.getThreadPage(threadId);
  }

  listWikiThreadPages(
    query: import("@narrative-os/contracts").ListWikiThreadPagesQuery
  ): readonly import("@narrative-os/contracts").WikiThreadPage[] {
    return this.#temporalWikiStore.listThreadPages(query);
  }

  deleteWikiThreadPage(threadId: string): void {
    this.#temporalWikiStore.deleteThreadPage(threadId);
  }

  saveManualStateOverrides(
    scope: ProjectBranch,
    chapterId: string,
    patches: readonly import("@narrative-os/contracts").NarrativeStatePatch[],
    manualResolvedLoopIds?: readonly string[]
  ): import("@narrative-os/contracts").ChapterDigestRecord {
    const catalog = this.listChapterCatalog(scope);
    const entry = catalog.find((c) => c.chapterId === chapterId);
    return this.#temporalWikiStore.saveManualStateOverrides(
      scope,
      chapterId,
      patches,
      entry?.narrativeOrder,
      entry?.title,
      manualResolvedLoopIds
    );
  }

  replaceChapterParagraphChunks(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier: import("@narrative-os/contracts").WikiAuthorityTier,
    chapterOrder: number,
    chapterTitle: string,
    contentHash: string,
    chunks: readonly import("@narrative-os/contracts").SaveChapterParagraphChunkInput[]
  ): void {
    this.#temporalWikiStore.replaceChapterParagraphChunks(
      scope,
      chapterId,
      authorityTier,
      chapterOrder,
      chapterTitle,
      contentHash,
      chunks
    );
  }

  listChapterParagraphChunks(
    scope: ProjectBranch,
    options?: {
      maxChapterOrder?: number | undefined;
      minChapterOrder?: number | undefined;
      includeDraftOverlay?: boolean | undefined;
    }
  ): readonly import("@narrative-os/contracts").ChapterParagraphChunk[] {
    return this.#temporalWikiStore.listChapterParagraphChunks(scope, options);
  }

  upsertWikiProposal(
    input: import("@narrative-os/contracts").UpsertWikiProposalInput
  ): import("@narrative-os/contracts").WikiEntityProposal {
    return this.#temporalWikiStore.upsertWikiProposal(input);
  }

  getWikiProposal(proposalId: string): import("@narrative-os/contracts").WikiEntityProposal | null {
    return this.#temporalWikiStore.getWikiProposal(proposalId);
  }

  listWikiProposals(
    scope: ProjectBranch,
    status?: import("@narrative-os/contracts").WikiProposalStatus,
    options?: { readonly chapterId?: string | undefined; readonly onlyValidEvidence?: boolean | undefined }
  ): readonly import("@narrative-os/contracts").WikiEntityProposal[] {
    return this.#temporalWikiStore.listWikiProposals(scope, status, options);
  }

  decideWikiProposal(input: import("@narrative-os/contracts").DecideWikiProposalInput): {
    readonly proposal: import("@narrative-os/contracts").WikiEntityProposal;
    readonly entry?: import("@narrative-os/contracts").TemporalWikiEntry | undefined;
  } {
    return this.#temporalWikiStore.decideWikiProposal(input);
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
  ): import("@narrative-os/contracts").OpenLoopOverrideRecord {
    return this.#temporalWikiStore.setOpenLoopOverride(scope, loopId, status, options);
  }

  listOpenLoopOverrides(scope: ProjectBranch): readonly import("@narrative-os/contracts").OpenLoopOverrideRecord[] {
    return this.#temporalWikiStore.listOpenLoopOverrides(scope);
  }

  listOpenLoopOverrideEvents(scope: ProjectBranch): readonly import("@narrative-os/contracts").OpenLoopOverrideEventRecord[] {
    return this.#temporalWikiStore.listOpenLoopOverrideEvents(scope);
  }

  beginConsolidationAttempt(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: import("@narrative-os/contracts").WikiAuthorityTier;
    readonly sourceKey: string;
    readonly operationId?: string | undefined;
  }) {
    return this.#temporalWikiStore.beginConsolidationAttempt(input);
  }

  abortConsolidationAttempt(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: import("@narrative-os/contracts").WikiAuthorityTier;
    readonly operationId?: string | undefined;
    readonly requestSeq: number;
  }): void {
    this.#temporalWikiStore.abortConsolidationAttempt(input);
  }

  saveChapterBeatCard(
    input: import("@narrative-os/contracts").SaveChapterBeatCardInput
  ): import("@narrative-os/contracts").ChapterBeatCard {
    return this.#temporalWikiStore.saveChapterBeatCard(input);
  }

  getChapterBeatCard(
    scope: ProjectBranch,
    chapterId: string
  ): import("@narrative-os/contracts").ChapterBeatCard | null {
    return this.#temporalWikiStore.getChapterBeatCard(scope, chapterId);
  }

  commitChapterConsolidation(
    input: import("@narrative-os/contracts").CommitChapterConsolidationInput
  ): import("@narrative-os/contracts").ChapterConsolidationResult {
    return this.#temporalWikiStore.commitChapterConsolidation(input);
  }

  commitCanonChapterConsolidation(
    input: import("@narrative-os/contracts").CommitCanonConsolidationInput
  ): import("@narrative-os/contracts").ChapterConsolidationResult {
    return this.#temporalWikiStore.commitCanonChapterConsolidation(input);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.#db.close();
  }

  get schemaVersion(): number {
    const row = this.#db.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as Row;
    return asNumber(row.version);
  }

  get migrationHistory(): Array<{ version: number; appliedAt: number; description: string }> {
    return getMigrationHistory(this.#db);
  }

  private transaction<T>(work: () => T): T {
    if (this.closed) throw new NarrativeAuthorityError("STORE_CLOSED", "Narrative store is closed");
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.#db.exec("ROLLBACK"); } catch { /* retain the original failure */ }
      throw error;
    }
  }

  private idempotent<T>(operationId: string | undefined, kind: string, request: unknown, work: (id: string) => T): T {
    const id = requireOperationId(operationId);
    const requestHash = hash(stableValue(request));
    const existing = this.#db.prepare("SELECT operation_kind, request_hash, result_json FROM idempotency_keys WHERE operation_id = ?")
      .get(id) as Row | undefined;
    if (existing) {
      if (asString(existing.operation_kind) !== kind || asString(existing.request_hash) !== requestHash) {
        throw new NarrativeAuthorityError("IDEMPOTENCY_CONFLICT", "Operation ID was already used for a different request", { operationId: id });
      }
      return parseJson<T>(existing.result_json, undefined as T);
    }
    const result = work(id);
    this.#db.prepare("INSERT INTO idempotency_keys(operation_id, operation_kind, request_hash, result_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, kind, requestHash, JSON.stringify(result), this.now());
    return result;
  }

  private requireUser(actor: Actor, action: string): void {
    if (actor.kind !== "user") {
      throw new NarrativeAuthorityError("PERMISSION_DENIED", `Only a user may ${action}`, { actor: actor.kind, action });
    }
  }

  private requireActor(actor: Actor): void {
    if (!actor || (actor.kind !== "user" && actor.kind !== "agent") || !actor.id) {
      throw new NarrativeAuthorityError("INVALID_ACTOR", "An actor kind and id are required");
    }
  }

  #draftCacheKey(scope: NarrativeScope): string {
    return `${scope.projectId}\0${scope.branchId}\0${scope.chapterId}`;
  }

  #cacheDraftMeta(draft: WorkingDraft): void {
    this.#draftMetaCache.set(this.#draftCacheKey(draft), {
      draftVersion: draft.draftVersion,
      updatedAt: draft.updatedAt,
      byteLen: Buffer.byteLength(draft.content, "utf8"),
      draftHash: draft.content ? hash(draft.content) : "",
      draftCharCount: draft.content ? draft.content.replace(/\s+/g, "").length : 0
    });
  }

  createWorkingDraft(input: CreateWorkingDraftInput): WorkingDraft {
    this.requireActor(input.actor);
    const draft = this.transaction(() => this.idempotent(input.operationId, "draft.create", {
      projectId: input.projectId, branchId: input.branchId, chapterId: input.chapterId,
      title: input.title ?? "", content: input.content ?? "", authoringState: input.authoringState ?? "NOT_STARTED",
      editorDocument: input.editorDocument ?? null,
      documentFormatVersion: input.documentFormatVersion ?? "tiptap-json-v1",
      origin: input.origin ?? input.actor.kind, actor: input.actor
    }, () => {
      const existing = this.#db.prepare("SELECT * FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
        .get(...scopeValues(input)) as Row | undefined;
      if (existing) return this.readDraft(existing);
      const now = this.now();
      const created = {
        projectId: input.projectId, branchId: input.branchId, chapterId: input.chapterId,
        title: input.title ?? "", content: input.content ?? "", authoringState: input.authoringState ?? "NOT_STARTED",
        editorDocument: input.editorDocument ?? null,
        documentFormatVersion: input.documentFormatVersion ?? "tiptap-json-v1",
        draftVersion: 1, origin: input.origin ?? input.actor.kind, createdAt: now, updatedAt: now
      } satisfies WorkingDraft;
      this.#db.prepare(`INSERT INTO working_drafts
        (project_id, branch_id, chapter_id, title, content, editor_json, document_format_version, authoring_state, draft_version, origin, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(created.projectId, created.branchId, created.chapterId, created.title, created.content,
          created.editorDocument == null ? null : json(created.editorDocument), created.documentFormatVersion,
          created.authoringState, created.draftVersion, created.origin, created.createdAt, created.updatedAt);
      return created;
    }));
    this.#cacheDraftMeta(draft);
    return draft;
  }

  getWorkingDraft(scope: NarrativeScope): WorkingDraft | null {
    const row = this.#db.prepare("SELECT * FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(...scopeValues(scope)) as Row | undefined;
    return row ? this.readDraft(row) : null;
  }

  updateWorkingDraft(input: UpdateWorkingDraftInput): WorkingDraft {
    this.requireActor(input.actor);
    const updatedDraft = this.transaction(() => this.idempotent(input.operationId, "draft.update", {
      projectId: input.projectId, branchId: input.branchId, chapterId: input.chapterId,
      title: input.title, content: input.content, authoringState: input.authoringState,
      editorDocument: input.editorDocument,
      documentFormatVersion: input.documentFormatVersion,
      expectedDraftVersion: input.expectedDraftVersion, actor: input.actor
    }, () => {
      const current = this.#db.prepare("SELECT * FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
        .get(...scopeValues(input)) as Row | undefined;
      if (!current) throw new NarrativeAuthorityError("DRAFT_NOT_FOUND", "Working draft does not exist");
      if (asNumber(current.draft_version) !== input.expectedDraftVersion) {
        throw new NarrativeAuthorityError("STALE_DRAFT", "Working draft was changed by another writer", {
          expectedDraftVersion: input.expectedDraftVersion, actualDraftVersion: asNumber(current.draft_version)
        });
      }
      const nextVersion = input.expectedDraftVersion + 1;
      const now = this.now();
      const title = input.title ?? asString(current.title);
      const content = input.content ?? asString(current.content);
      const editorJson: string | null = input.editorDocument === undefined
        ? (current.editor_json == null ? null : asString(current.editor_json))
        : json(input.editorDocument);
      const documentFormatVersion = input.documentFormatVersion ?? asString(current.document_format_version);
      const authoringState = input.authoringState ?? asString(current.authoring_state);
      this.#db.prepare(`UPDATE working_drafts SET title = ?, content = ?, editor_json = ?, document_format_version = ?, authoring_state = ?, draft_version = ?, updated_at = ?
        WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND draft_version = ?`)
        .run(title, content, editorJson ?? null, documentFormatVersion, authoringState, nextVersion, now, ...scopeValues(input), input.expectedDraftVersion);
      const updated = this.#db.prepare("SELECT * FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
        .get(...scopeValues(input)) as Row;
      return this.readDraft(updated);
    }));
    this.#cacheDraftMeta(updatedDraft);
    return updatedDraft;
  }

  /**
   * Lightweight batch chapter metadata query covering working drafts and accepted source heads
   * in a single pass, avoiding N+1 full-text and TipTap editor_json loads.
   */
  listChapterDraftAndSourceMeta(scope: ProjectBranch): readonly ChapterDraftAndSourceMeta[] {
    const catalogRows = this.#db
      .prepare(`
        SELECT chapter_id
        FROM project_chapters
        WHERE project_id = ? AND branch_id = ?
        ORDER BY narrative_order ASC, chapter_id ASC
      `)
      .all(scope.projectId, scope.branchId) as Array<{ chapter_id: string }>;

    const draftMetaRows = this.#db
      .prepare(`
        SELECT chapter_id, title, authoring_state, draft_version, updated_at,
               LENGTH(CAST(content AS BLOB)) AS byte_len
        FROM working_drafts
        WHERE project_id = ? AND branch_id = ?
      `)
      .all(scope.projectId, scope.branchId) as Array<{
      chapter_id: string;
      title: string;
      authoring_state: string;
      draft_version: number;
      updated_at: number;
      byte_len: number;
    }>;

    const draftByChapter = new Map<
      string,
      {
        readonly draftVersion: number;
        readonly draftTitle: string;
        readonly draftAuthoringState: WorkingDraft["authoringState"];
        readonly draftUpdatedAt: number;
        readonly byteLen: number;
        draftHash: string;
        draftCharCount: number;
      }
    >();
    const cacheMissChapterIds: string[] = [];

    for (const row of draftMetaRows) {
      const chapterId = String(row.chapter_id);
      const draftVersion = Number(row.draft_version);
      const draftUpdatedAt = Number(row.updated_at);
      const byteLen = Number(row.byte_len ?? 0);
      const cacheKey = `${scope.projectId}\0${scope.branchId}\0${chapterId}`;
      const cached = this.#draftMetaCache.get(cacheKey);
      if (
        cached &&
        cached.draftVersion === draftVersion &&
        cached.updatedAt === draftUpdatedAt &&
        cached.byteLen === byteLen
      ) {
        draftByChapter.set(chapterId, {
          draftVersion,
          draftTitle: String(row.title ?? ""),
          draftAuthoringState: String(row.authoring_state) as WorkingDraft["authoringState"],
          draftUpdatedAt,
          byteLen,
          draftHash: cached.draftHash,
          draftCharCount: cached.draftCharCount
        });
      } else {
        draftByChapter.set(chapterId, {
          draftVersion,
          draftTitle: String(row.title ?? ""),
          draftAuthoringState: String(row.authoring_state) as WorkingDraft["authoringState"],
          draftUpdatedAt,
          byteLen,
          draftHash: "",
          draftCharCount: 0
        });
        cacheMissChapterIds.push(chapterId);
      }
    }

    if (cacheMissChapterIds.length > 0) {
      const chunkSize = 400;
      for (let i = 0; i < cacheMissChapterIds.length; i += chunkSize) {
        const slice = cacheMissChapterIds.slice(i, i + chunkSize);
        const placeholders = slice.map(() => "?").join(", ");
        const contentRows = this.#db
          .prepare(
            `SELECT chapter_id, content FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id IN (${placeholders})`
          )
          .all(scope.projectId, scope.branchId, ...slice) as Array<{ chapter_id: string; content: string }>;
        for (const crow of contentRows) {
          const chapterId = String(crow.chapter_id);
          const entry = draftByChapter.get(chapterId);
          if (!entry) continue;
          const content = String(crow.content ?? "");
          const draftHash = content ? hash(content) : "";
          const draftCharCount = content ? content.replace(/\s+/g, "").length : 0;
          entry.draftHash = draftHash;
          entry.draftCharCount = draftCharCount;
          this.#draftMetaCache.set(`${scope.projectId}\0${scope.branchId}\0${chapterId}`, {
            draftVersion: entry.draftVersion,
            updatedAt: entry.draftUpdatedAt,
            byteLen: entry.byteLen,
            draftHash,
            draftCharCount
          });
        }
      }
    }

    const acceptedRows = this.#db
      .prepare(`
        SELECT h.chapter_id, r.id AS accepted_revision_id, r.content_hash AS accepted_hash, h.accepted_at,
               LENGTH(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(r.content, ' ', ''), char(10), ''), char(13), ''), char(9), ''), '　', '')) AS accepted_char_count
        FROM accepted_source_heads h
        JOIN source_revisions r ON r.id = h.source_revision_id
        WHERE h.project_id = ? AND h.branch_id = ?
      `)
      .all(scope.projectId, scope.branchId) as Array<{
      chapter_id: string;
      accepted_revision_id: string;
      accepted_hash: string;
      accepted_at: number;
      accepted_char_count: number;
    }>;

    const acceptedByChapter = new Map<
      string,
      {
        readonly acceptedRevisionId: string;
        readonly acceptedHash: string;
        readonly acceptedCharCount: number;
        readonly acceptedAt: number;
      }
    >();
    for (const row of acceptedRows) {
      acceptedByChapter.set(String(row.chapter_id), {
        acceptedRevisionId: String(row.accepted_revision_id),
        acceptedHash: String(row.accepted_hash ?? ""),
        acceptedCharCount: Number(row.accepted_char_count ?? 0),
        acceptedAt: Number(row.accepted_at)
      });
    }

    const submittedRows = this.#db
      .prepare(`
        SELECT DISTINCT r.chapter_id
        FROM source_revisions r
        WHERE r.project_id = ? AND r.branch_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM source_revision_events e
            WHERE e.source_revision_id = r.id AND e.state IN ('ACCEPTED', 'REJECTED')
          )
      `)
      .all(scope.projectId, scope.branchId) as Array<{ chapter_id: string }>;
    const submittedSet = new Set(submittedRows.map((r) => String(r.chapter_id)));

    const orderedChapterIds: string[] = [];
    const seen = new Set<string>();
    for (const row of catalogRows) {
      const cid = String(row.chapter_id);
      if (!seen.has(cid)) {
        seen.add(cid);
        orderedChapterIds.push(cid);
      }
    }
    const extraIds = new Set<string>([
      ...draftByChapter.keys(),
      ...acceptedByChapter.keys(),
      ...submittedSet.values()
    ]);
    for (const cid of Array.from(extraIds).sort()) {
      if (!seen.has(cid)) {
        seen.add(cid);
        orderedChapterIds.push(cid);
      }
    }

    return orderedChapterIds.map((chapterId) => {
      const draft = draftByChapter.get(chapterId);
      const accepted = acceptedByChapter.get(chapterId);
      return {
        chapterId,
        draftVersion: draft ? draft.draftVersion : null,
        draftTitle: draft ? draft.draftTitle : null,
        draftAuthoringState: draft ? draft.draftAuthoringState : null,
        draftCharCount: draft ? draft.draftCharCount : 0,
        draftHash: draft ? draft.draftHash : null,
        draftUpdatedAt: draft ? draft.draftUpdatedAt : null,
        acceptedRevisionId: accepted ? accepted.acceptedRevisionId : null,
        acceptedHash: accepted ? accepted.acceptedHash : null,
        acceptedCharCount: accepted ? accepted.acceptedCharCount : 0,
        acceptedAt: accepted ? accepted.acceptedAt : null,
        hasSubmittedRevision: submittedSet.has(chapterId)
      };
    });
  }

  submitSourceRevision(input: SubmitSourceRevisionInput): SourceRevision {
    this.requireActor(input.actor);
    return this.transaction(() => this.idempotent(input.operationId, "source.submit", {
      projectId: input.projectId, branchId: input.branchId, chapterId: input.chapterId,
      draftVersion: input.draftVersion, origin: input.origin ?? { source: "working-draft" }, actor: input.actor
    }, () => {
      const draftRow = this.#db.prepare("SELECT * FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
        .get(...scopeValues(input)) as Row | undefined;
      if (!draftRow) throw new NarrativeAuthorityError("DRAFT_NOT_FOUND", "Working draft does not exist");
      const draft = this.readDraft(draftRow);
      if (input.draftVersion !== undefined && input.draftVersion !== draft.draftVersion) {
        throw new NarrativeAuthorityError("STALE_DRAFT", "The requested draft version is no longer current", {
          expectedDraftVersion: input.draftVersion, actualDraftVersion: draft.draftVersion
        });
      }
      const head = this.readCurrentHead(input);
      const now = this.now();
      const id = randomUUID();
      const revision = this.insertRevision({
        id, scope: input, title: draft.title, content: draft.content,
        parentRevisionId: head?.id ?? null, derivedFromRevisionId: null,
        origin: input.origin ?? { source: "working-draft" }, createdAt: now
      });
      return revision;
    }));
  }

  acceptSourceRevision(input: AcceptSourceRevisionInput): SourceRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "accept a source revision");
    return this.transaction(() => this.idempotent(input.operationId, "source.accept", {
      sourceRevisionId: input.sourceRevisionId, expectedCurrentRevisionId: input.expectedCurrentRevisionId,
      origin: input.origin ?? { source: "author-acceptance" }, actor: input.actor
    }, (operationId) => this.acceptRevisionInTransaction(input.sourceRevisionId, input.actor, operationId,
      input.expectedCurrentRevisionId, input.origin ?? { source: "author-acceptance" })));
  }

  rejectSourceRevision(input: RejectSourceRevisionInput): SourceRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "reject a source revision");
    return this.transaction(() => this.idempotent(input.operationId, "source.reject", {
      sourceRevisionId: input.sourceRevisionId, origin: input.origin ?? { source: "author-rejection" }, actor: input.actor
    }, (operationId) => {
      const row = this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(input.sourceRevisionId) as Row | undefined;
      if (!row) throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Source revision does not exist", { sourceRevisionId: input.sourceRevisionId });
      const revision = this.readSourceRevision(row);
      if (revision.acceptedAt) throw new NarrativeAuthorityError("SOURCE_ALREADY_ACCEPTED", "An accepted source revision cannot be rejected");
      const existing = this.#db.prepare(`SELECT * FROM source_revision_events WHERE source_revision_id = ? AND state = 'REJECTED'`)
        .get(input.sourceRevisionId) as Row | undefined;
      if (!existing) {
        this.#db.prepare(`INSERT INTO source_revision_events
          (event_id, source_revision_id, state, actor_kind, actor_id, operation_id, origin_json, created_at)
          VALUES (?, ?, 'REJECTED', ?, ?, ?, ?, ?)`)
          .run(randomUUID(), input.sourceRevisionId, ...actorValues(input.actor), operationId, json(input.origin ?? { source: "author-rejection" }), this.now());
      }
      return this.readSourceRevision(row);
    }));
  }

  restoreSourceRevision(input: RestoreSourceRevisionInput): SourceRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "restore a source revision");
    return this.transaction(() => this.idempotent(input.operationId, "source.restore", {
      sourceRevisionId: input.sourceRevisionId, origin: input.origin ?? { source: "restoration" }, actor: input.actor
    }, () => this.restoreInTransaction(input.sourceRevisionId, input.actor, input.origin ?? { source: "restoration" })));
  }

  restoreAndAcceptSourceRevision(input: RestoreAndAcceptSourceRevisionInput): SourceRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "restore and accept a source revision");
    return this.transaction(() => this.idempotent(input.operationId, "source.restore-accept", {
      sourceRevisionId: input.sourceRevisionId, expectedCurrentRevisionId: input.expectedCurrentRevisionId,
      origin: input.origin ?? { source: "restoration" }, actor: input.actor
    }, (operationId) => {
      const restored = this.restoreInTransaction(input.sourceRevisionId, input.actor, input.origin ?? { source: "restoration" });
      return this.acceptRevisionInTransaction(restored.id, input.actor, operationId, input.expectedCurrentRevisionId,
        input.origin ?? { source: "restoration" });
    }));
  }

  getSourceRevision(id: string): SourceRevision | null {
    const row = this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(id) as Row | undefined;
    return row ? this.readSourceRevision(row) : null;
  }

  listSourceRevisions(scope: NarrativeScope): SourceRevision[] {
    return (this.#db.prepare(`SELECT * FROM source_revisions
      WHERE project_id = ? AND branch_id = ? AND chapter_id = ? ORDER BY version_number ASC`).all(...scopeValues(scope)) as Row[])
      .map((row) => this.readSourceRevision(row));
  }

  listSourceRevisionsForBranch(scope: ProjectBranch): SourceRevision[] {
    return (this.#db.prepare(`SELECT * FROM source_revisions
      WHERE project_id = ? AND branch_id = ? ORDER BY chapter_id ASC, version_number ASC`).all(scope.projectId, scope.branchId) as Row[])
      .map((row) => this.readSourceRevision(row));
  }

  getCurrentAcceptedSourceRevision(scope: NarrativeScope): SourceRevision | null {
    const row = this.#db.prepare(`SELECT r.* FROM accepted_source_heads h JOIN source_revisions r ON r.id = h.source_revision_id
      WHERE h.project_id = ? AND h.branch_id = ? AND h.chapter_id = ?`).get(...scopeValues(scope)) as Row | undefined;
    return row ? this.readSourceRevision(row) : null;
  }

  private insertRevision(input: {
    id: string; scope: NarrativeScope; title: string; content: string;
    parentRevisionId: string | null; derivedFromRevisionId: string | null;
    origin: Provenance; createdAt: number;
  }): SourceRevision {
    const prior = this.#db.prepare(`SELECT COALESCE(MAX(version_number), 0) AS version_number FROM source_revisions
      WHERE project_id = ? AND branch_id = ? AND chapter_id = ?`).get(...scopeValues(input.scope)) as Row;
    const versionNumber = asNumber(prior.version_number) + 1;
    this.#db.prepare(`INSERT INTO source_revisions
      (id, project_id, branch_id, chapter_id, version_number, title, content, content_hash, byte_length, encoding,
       parent_revision_id, derived_from_revision_id, origin_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'utf8', ?, ?, ?, ?)`).run(
      input.id, input.scope.projectId, input.scope.branchId, input.scope.chapterId, versionNumber,
      input.title, input.content, hash(input.content), Buffer.byteLength(input.content, "utf8"),
      input.parentRevisionId, input.derivedFromRevisionId, json(input.origin), input.createdAt);
    return this.readSourceRevision(this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(input.id) as Row);
  }

  private restoreInTransaction(sourceRevisionId: string, actor: Actor, origin: Provenance): SourceRevision {
    const originalRow = this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(sourceRevisionId) as Row | undefined;
    if (!originalRow) throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Source revision does not exist", { sourceRevisionId });
    const original = this.readSourceRevision(originalRow);
    const head = this.readCurrentHead(original);
    return this.insertRevision({
      id: randomUUID(), scope: original, title: original.title, content: original.content,
      parentRevisionId: head?.id ?? null, derivedFromRevisionId: original.id, origin, createdAt: this.now()
    });
  }

  private acceptRevisionInTransaction(sourceRevisionId: string, actor: Actor, operationId: string,
    expectedCurrentRevisionId: string | null | undefined, origin: Provenance): SourceRevision {
    const row = this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(sourceRevisionId) as Row | undefined;
    if (!row) throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Source revision does not exist", { sourceRevisionId });
    const revision = this.readSourceRevision(row);
    const head = this.readCurrentHead(revision);
    if (expectedCurrentRevisionId !== undefined && (head?.id ?? null) !== expectedCurrentRevisionId) {
      throw new NarrativeAuthorityError("STALE_AUTHORITY", "Accepted source head changed during this operation", {
        expectedCurrentRevisionId, actualCurrentRevisionId: head?.id ?? null
      });
    }
    const accepted = this.#db.prepare(`SELECT * FROM source_revision_events WHERE source_revision_id = ? AND state = 'ACCEPTED'`)
      .get(sourceRevisionId) as Row | undefined;
    if (accepted) return this.readSourceRevision(row);
    const rejected = this.#db.prepare(`SELECT 1 AS found FROM source_revision_events
      WHERE source_revision_id = ? AND state = 'REJECTED' LIMIT 1`).get(sourceRevisionId) as Row | undefined;
    if (rejected) throw new NarrativeAuthorityError("SOURCE_REVISION_REJECTED", "A rejected source revision cannot be accepted without a new submission");
    const eventId = randomUUID();
    const acceptedAt = this.now();
    this.#db.prepare(`INSERT INTO source_revision_events
      (event_id, source_revision_id, state, actor_kind, actor_id, operation_id, origin_json, created_at)
      VALUES (?, ?, 'ACCEPTED', ?, ?, ?, ?, ?)`)
      .run(eventId, sourceRevisionId, ...actorValues(actor), operationId, json(origin), acceptedAt);
    this.#db.prepare(`INSERT INTO accepted_source_heads
      (project_id, branch_id, chapter_id, source_revision_id, accepted_event_id, accepted_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, branch_id, chapter_id) DO UPDATE SET
        source_revision_id = excluded.source_revision_id,
        accepted_event_id = excluded.accepted_event_id,
        accepted_at = excluded.accepted_at`)
      .run(revision.projectId, revision.branchId, revision.chapterId, sourceRevisionId, eventId, acceptedAt);
    return this.readSourceRevision(row);
  }

  private readCurrentHead(scope: NarrativeScope): SourceRevision | null {
    const row = this.#db.prepare(`SELECT r.* FROM accepted_source_heads h JOIN source_revisions r ON r.id = h.source_revision_id
      WHERE h.project_id = ? AND h.branch_id = ? AND h.chapter_id = ?`).get(...scopeValues(scope)) as Row | undefined;
    return row ? this.readSourceRevision(row) : null;
  }

  private readDraft(row: Row): WorkingDraft {
    return {
      projectId: asString(row.project_id), branchId: asString(row.branch_id), chapterId: asString(row.chapter_id),
      title: asString(row.title), content: asString(row.content), authoringState: asString(row.authoring_state) as WorkingDraft["authoringState"],
      editorDocument: row.editor_json == null ? null : parseJson(row.editor_json, null),
      documentFormatVersion: asString(row.document_format_version || "tiptap-json-v1"),
      draftVersion: asNumber(row.draft_version), origin: asString(row.origin) as WorkingDraft["origin"],
      createdAt: asNumber(row.created_at), updatedAt: asNumber(row.updated_at)
    };
  }

  private readSourceRevision(row: Row): SourceRevision {
    const accepted = this.#db.prepare(`SELECT e.* FROM source_revision_events e
      WHERE e.source_revision_id = ? AND e.state = 'ACCEPTED' ORDER BY e.sequence DESC LIMIT 1`)
      .get(asString(row.id)) as Row | undefined;
    const rejected = this.#db.prepare(`SELECT 1 AS found FROM source_revision_events e
      WHERE e.source_revision_id = ? AND e.state = 'REJECTED' LIMIT 1`)
      .get(asString(row.id)) as Row | undefined;
    const head = this.#db.prepare(`SELECT 1 AS found FROM accepted_source_heads
      WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND source_revision_id = ?`)
      .get(asString(row.project_id), asString(row.branch_id), asString(row.chapter_id), asString(row.id)) as Row | undefined;
    const sourceContent = asString(row.content);
    const contentHash = asString(row.content_hash);
    if (hash(sourceContent) !== contentHash || Buffer.byteLength(sourceContent, "utf8") !== asNumber(row.byte_length)) {
      throw new NarrativeAuthorityError("SOURCE_INTEGRITY_FAILURE", "Immutable source revision content hash does not match", { sourceRevisionId: row.id });
    }
    const state: SourceRevisionState = accepted ? (head ? "ACCEPTED" : "SUPERSEDED") : rejected ? "REJECTED" : "READY_FOR_REVIEW";
    return {
      projectId: asString(row.project_id), branchId: asString(row.branch_id), chapterId: asString(row.chapter_id),
      id: asString(row.id), versionNumber: asNumber(row.version_number), state, title: asString(row.title),
      content: sourceContent, contentHash, byteLength: asNumber(row.byte_length), encoding: "utf8",
      parentRevisionId: asNullableString(row.parent_revision_id), derivedFromRevisionId: asNullableString(row.derived_from_revision_id),
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at),
      acceptedAt: accepted ? asNumber(accepted.created_at) : null,
      acceptedBy: accepted ? { kind: asString(accepted.actor_kind) as Actor["kind"], id: asString(accepted.actor_id) } : null,
      acceptanceOrigin: accepted ? parseJson<Provenance>(accepted.origin_json, { source: "unknown" }) : null,
      isCurrentAccepted: Boolean(head)
    };
  }

  createEvidenceAnchor(input: CreateEvidenceAnchorInput): EvidenceAnchor {
    this.requireActor(input.actor);
    return this.transaction(() => this.idempotent(input.operationId, "evidence.create", {
      sourceRevisionId: input.sourceRevisionId, startOffset: input.startOffset, endOffset: input.endOffset,
      quotedText: input.quotedText, origin: input.origin, actor: input.actor
    }, () => {
      const revisionRow = this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(input.sourceRevisionId) as Row | undefined;
      if (!revisionRow) throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Source revision does not exist");
      const revision = this.readSourceRevision(revisionRow);
      this.validateRange(revision.content, input.startOffset, input.endOffset);
      const quotedText = input.quotedText ?? revision.content.slice(input.startOffset, input.endOffset);
      if (quotedText !== revision.content.slice(input.startOffset, input.endOffset)) {
        throw new NarrativeAuthorityError("EVIDENCE_MISMATCH", "Evidence quote does not match the immutable source range");
      }
      const anchor: EvidenceAnchor = {
        id: randomUUID(), sourceRevisionId: revision.id, startOffset: input.startOffset, endOffset: input.endOffset,
        quotedText, quoteHash: hash(quotedText), origin: input.origin, createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO evidence_anchors
        (id, source_revision_id, start_offset, end_offset, quoted_text, quote_hash, origin_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(anchor.id, anchor.sourceRevisionId, anchor.startOffset, anchor.endOffset, anchor.quotedText,
          anchor.quoteHash, json(anchor.origin), anchor.createdAt);
      return anchor;
    }));
  }

  getEvidenceAnchor(id: string): EvidenceAnchor | null {
    const row = this.#db.prepare("SELECT * FROM evidence_anchors WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    const quotedText = asString(row.quoted_text);
    if (hash(quotedText) !== asString(row.quote_hash)) {
      throw new NarrativeAuthorityError("EVIDENCE_INTEGRITY_FAILURE", "Evidence quote hash does not match", { anchorId: id });
    }
    const revision = this.getSourceRevision(asString(row.source_revision_id));
    if (!revision) {
      throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Evidence source revision does not exist", { anchorId: id });
    }
    const startOffset = asNumber(row.start_offset);
    const endOffset = asNumber(row.end_offset);
    this.validateRange(revision.content, startOffset, endOffset);
    if (quotedText !== revision.content.slice(startOffset, endOffset)) {
      throw new NarrativeAuthorityError("EVIDENCE_INTEGRITY_FAILURE", "Evidence quote does not match its immutable source range", { anchorId: id });
    }
    return {
      id: asString(row.id), sourceRevisionId: asString(row.source_revision_id), startOffset: asNumber(row.start_offset),
      endOffset: asNumber(row.end_offset), quotedText, quoteHash: asString(row.quote_hash),
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at)
    };
  }

  createEntity(input: CreateEntityInput): Entity {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "create an authority entity");
    if (!ENTITY_TYPES.includes(input.type)) {
      throw new NarrativeAuthorityError("INVALID_ENTITY_TYPE", "Unsupported entity type", { type: input.type });
    }
    return this.transaction(() => this.idempotent(input.operationId, "entity.create", {
      projectId: input.projectId, branchId: input.branchId, id: input.id, type: input.type,
      displayName: input.displayName, origin: input.origin, actor: input.actor
    }, (operationId) => {
      const id = input.id ?? randomUUID();
      const existing = this.#db.prepare("SELECT * FROM entities WHERE id = ?").get(id) as Row | undefined;
      if (existing) {
        const entity = this.readEntity(id);
        if (entity.projectId !== input.projectId || entity.branchId !== input.branchId || entity.type !== input.type || entity.displayName !== input.displayName) {
          throw new NarrativeAuthorityError("ENTITY_ID_CONFLICT", "Entity ID is already used in another scope or type", { entityId: id });
        }
        return entity;
      }
      const createdAt = this.now();
      this.#db.prepare(`INSERT INTO entities(id, project_id, branch_id, entity_type, created_at, origin_json)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, input.projectId, input.branchId, input.type, createdAt, json(input.origin));
      this.#db.prepare(`INSERT INTO entity_identity_events
        (event_id, entity_id, event_kind, display_name, actor_kind, actor_id, operation_id, origin_json, created_at)
        VALUES (?, ?, 'CREATED', ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), id, input.displayName, ...actorValues(input.actor), operationId, json(input.origin), createdAt);
      return this.readEntity(id);
    }));
  }

  getEntity(id: string): Entity | null {
      const row = this.#db.prepare("SELECT id FROM entities WHERE id = ?").get(id) as Row | undefined;
    return row ? this.readEntity(id) : null;
  }

  findEntityCandidates(scope: ProjectBranch, text: string): Entity[] {
    const normalized = text.trim().normalize("NFKC").toLocaleLowerCase();
    if (!normalized) return [];
    const ids = this.#db.prepare(`
      SELECT DISTINCT e.id
      FROM entities e
      LEFT JOIN entity_identity_events identity_event ON identity_event.entity_id = e.id
      LEFT JOIN entity_aliases alias ON alias.entity_id = e.id
      WHERE e.project_id = ? AND e.branch_id = ?
        AND (
          lower(identity_event.display_name) = ?
          OR alias.normalized_alias = ?
          OR EXISTS (
            SELECT 1
            FROM mentions mention
            JOIN mention_binding_events binding ON binding.mention_id = mention.id
            WHERE mention.project_id = e.project_id
              AND mention.branch_id = e.branch_id
              AND lower(mention.text) = ?
              AND binding.entity_id = e.id
              AND binding.sequence = (
                SELECT MAX(latest.sequence) FROM mention_binding_events latest
                WHERE latest.mention_id = mention.id
              )
              AND binding.state = 'BOUND'
          )
        )
    `).all(scope.projectId, scope.branchId, normalized, normalized, normalized) as Row[];
    return ids.map((row) => this.readEntity(asString(row.id)))
      .filter((entity) => entity.lifecycleState === "ACTIVE");
  }

  listEntities(scope: ProjectBranch): Entity[] {
    const ids = this.#db.prepare(`
      SELECT id FROM entities WHERE project_id = ? AND branch_id = ?
    `).all(scope.projectId, scope.branchId) as Row[];
    return ids.map((row) => this.readEntity(asString(row.id)))
      .filter((entity) => entity.lifecycleState === "ACTIVE");
  }

  renameEntity(input: RenameEntityInput): Entity {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "rename an authority entity");
    return this.transaction(() => this.idempotent(input.operationId, "entity.rename", {
      entityId: input.entityId, displayName: input.displayName, origin: input.origin, actor: input.actor
    }, (operationId) => {
      const current = this.requireEntity(input.entityId);
      const createdAt = this.now();
      this.#db.prepare(`INSERT INTO entity_identity_events
        (event_id, entity_id, event_kind, display_name, actor_kind, actor_id, operation_id, origin_json, created_at)
        VALUES (?, ?, 'RENAMED', ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), current.id, input.displayName, ...actorValues(input.actor), operationId, json(input.origin), createdAt);
      return this.readEntity(current.id);
    }));
  }

  addAlias(input: AddAliasInput): EntityAlias {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "add an authority alias");
    const alias = input.alias.trim();
    if (!alias) throw new NarrativeAuthorityError("INVALID_ALIAS", "An alias cannot be empty");
    return this.transaction(() => this.idempotent(input.operationId, "entity.alias", {
      entityId: input.entityId, alias, origin: input.origin, actor: input.actor
    }, (operationId) => {
      this.requireEntity(input.entityId);
      const normalized = alias.normalize("NFKC").toLocaleLowerCase();
      const existing = this.#db.prepare("SELECT * FROM entity_aliases WHERE entity_id = ? AND normalized_alias = ?")
        .get(input.entityId, normalized) as Row | undefined;
      if (existing) return this.readAlias(existing);
      const result: EntityAlias = { id: randomUUID(), entityId: input.entityId, alias, origin: input.origin, createdAt: this.now() };
      this.#db.prepare(`INSERT INTO entity_aliases
        (id, entity_id, alias, normalized_alias, origin_json, created_at, operation_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(result.id, result.entityId, result.alias, normalized, json(result.origin), result.createdAt, operationId);
      return result;
    }));
  }

  addSecretIdentity(input: AddSecretIdentityInput): SecretIdentityLink {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "record a secret identity");
    return this.transaction(() => this.idempotent(input.operationId, "entity.secret-identity", {
      publicEntityId: input.publicEntityId, secretEntityId: input.secretEntityId, origin: input.origin, actor: input.actor
    }, (operationId) => {
      const publicEntity = this.requireEntity(input.publicEntityId);
      const secretEntity = this.requireEntity(input.secretEntityId);
      if (publicEntity.projectId !== secretEntity.projectId || publicEntity.branchId !== secretEntity.branchId) {
        throw new NarrativeAuthorityError("SCOPE_MISMATCH", "Secret identities must belong to the same project and branch");
      }
      if (publicEntity.id === secretEntity.id) {
        throw new NarrativeAuthorityError("INVALID_SECRET_IDENTITY", "An entity cannot be its own secret identity");
      }
      const existing = this.#db.prepare(`SELECT * FROM entity_secret_identities
        WHERE public_entity_id = ? AND secret_entity_id = ?`).get(publicEntity.id, secretEntity.id) as Row | undefined;
      if (existing) return this.readSecretIdentity(existing);
      const link: SecretIdentityLink = {
        id: randomUUID(), publicEntityId: publicEntity.id, secretEntityId: secretEntity.id,
        origin: input.origin, createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO entity_secret_identities
        (id, public_entity_id, secret_entity_id, origin_json, created_at, operation_id)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(link.id, link.publicEntityId, link.secretEntityId, json(link.origin), link.createdAt, operationId);
      return link;
    }));
  }

  mergeEntities(input: MergeEntitiesInput): EntityLineageEvent {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "merge authority entities");
    return this.transaction(() => this.idempotent(input.operationId, "entity.merge", {
      sourceEntityId: input.sourceEntityId, targetEntityId: input.targetEntityId, origin: input.origin, actor: input.actor
    }, (operationId) => this.insertLineageEvent({
      kind: "MERGED", sourceEntityId: input.sourceEntityId, targetEntityId: input.targetEntityId,
      operationId, actor: input.actor, origin: input.origin
    })));
  }

  splitEntity(input: SplitEntityInput): { entity: Entity; event: EntityLineageEvent } {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "split authority entities");
    return this.transaction(() => this.idempotent(input.operationId, "entity.split", {
      entityId: input.entityId, newEntityType: input.newEntityType, newDisplayName: input.newDisplayName,
      origin: input.origin, actor: input.actor
    }, (operationId) => {
      const source = this.requireEntity(input.entityId);
      const type = input.newEntityType ?? source.type;
      if (!ENTITY_TYPES.includes(type)) throw new NarrativeAuthorityError("INVALID_ENTITY_TYPE", "Unsupported entity type", { type });
      const newEntityId = randomUUID();
      const createdAt = this.now();
      this.#db.prepare(`INSERT INTO entities(id, project_id, branch_id, entity_type, created_at, origin_json)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(newEntityId, source.projectId, source.branchId, type, createdAt, json(input.origin));
      this.#db.prepare(`INSERT INTO entity_identity_events
        (event_id, entity_id, event_kind, display_name, actor_kind, actor_id, operation_id, origin_json, created_at)
        VALUES (?, ?, 'CREATED', ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), newEntityId, input.newDisplayName, ...actorValues(input.actor), operationId, json(input.origin), createdAt);
      const event = this.insertLineageEvent({
        kind: "SPLIT", sourceEntityId: source.id, targetEntityId: newEntityId,
        operationId, actor: input.actor, origin: input.origin,
        metadata: { createdEntityId: newEntityId }
      });
      return { entity: this.readEntity(newEntityId), event };
    }));
  }

  supersedeEntity(input: SupersedeEntityInput): EntityLineageEvent {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "supersede an authority entity");
    return this.transaction(() => this.idempotent(input.operationId, "entity.supersede", {
      sourceEntityId: input.sourceEntityId, targetEntityId: input.targetEntityId, origin: input.origin, actor: input.actor
    }, (operationId) => this.insertLineageEvent({
      kind: "SUPERSEDED", sourceEntityId: input.sourceEntityId, targetEntityId: input.targetEntityId,
      operationId, actor: input.actor, origin: input.origin
    })));
  }

  invalidateEntity(input: InvalidateEntityInput): EntityLineageEvent {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "invalidate an authority entity");
    return this.transaction(() => this.idempotent(input.operationId, "entity.invalidate", {
      entityId: input.entityId, origin: input.origin, actor: input.actor
    }, (operationId) => this.insertLineageEvent({
      kind: "INVALIDATED", sourceEntityId: input.entityId, targetEntityId: null,
      operationId, actor: input.actor, origin: input.origin
    })));
  }

  listEntityLineage(entityId: string): EntityLineageEvent[] {
    this.requireEntity(entityId);
    return (this.#db.prepare(`SELECT * FROM entity_lineage_events
      WHERE source_entity_id = ? OR target_entity_id = ? ORDER BY sequence ASC`).all(entityId, entityId) as Row[])
      .map((row) => this.readLineage(row));
  }

  private insertLineageEvent(input: {
    kind: EntityLineageEvent["kind"];
    sourceEntityId: string;
    targetEntityId: string | null;
    operationId: string;
    actor: Actor;
    origin: Provenance;
    metadata?: Record<string, unknown>;
  }): EntityLineageEvent {
    const source = this.requireEntity(input.sourceEntityId);
    const target = input.targetEntityId ? this.requireEntity(input.targetEntityId) : null;
    if (target && (source.projectId !== target.projectId || source.branchId !== target.branchId)) {
      throw new NarrativeAuthorityError("SCOPE_MISMATCH", "Entity lineage must remain inside one project and branch");
    }
    if (target && source.id === target.id) {
      throw new NarrativeAuthorityError("INVALID_LINEAGE", "An entity cannot be related to itself");
    }
    const event: EntityLineageEvent = {
      id: randomUUID(), projectId: source.projectId, branchId: source.branchId, kind: input.kind,
      sourceEntityId: source.id, targetEntityId: target?.id ?? null, metadata: input.metadata ?? {},
      actor: input.actor, origin: input.origin, createdAt: this.now()
    };
    this.#db.prepare(`INSERT INTO entity_lineage_events
      (id, project_id, branch_id, kind, source_entity_id, target_entity_id, metadata_json,
       actor_kind, actor_id, origin_json, operation_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(event.id, event.projectId, event.branchId, event.kind, event.sourceEntityId, event.targetEntityId,
        json(event.metadata), ...actorValues(event.actor), json(event.origin), input.operationId, event.createdAt);
    return event;
  }

  private requireEntity(id: string): Entity {
    const row = this.#db.prepare("SELECT id FROM entities WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NarrativeAuthorityError("ENTITY_NOT_FOUND", "Entity does not exist", { entityId: id });
    return this.readEntity(id);
  }

  private readEntity(id: string): Entity {
    const row = this.#db.prepare("SELECT * FROM entities WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NarrativeAuthorityError("ENTITY_NOT_FOUND", "Entity does not exist", { entityId: id });
    const identity = this.#db.prepare(`SELECT display_name FROM entity_identity_events
      WHERE entity_id = ? ORDER BY sequence DESC LIMIT 1`).get(id) as Row | undefined;
    const aliases = (this.#db.prepare("SELECT * FROM entity_aliases WHERE entity_id = ? ORDER BY created_at, id").all(id) as Row[])
      .map((item) => this.readAlias(item));
    const secretIdentities = (this.#db.prepare(`SELECT * FROM entity_secret_identities
      WHERE public_entity_id = ? ORDER BY created_at, id`).all(id) as Row[]).map((item) => this.readSecretIdentity(item));
    const latestLineage = this.#db.prepare(`SELECT kind FROM entity_lineage_events
      WHERE source_entity_id = ? ORDER BY sequence DESC LIMIT 1`).get(id) as Row | undefined;
    const lifecycleState: EntityLifecycleState = latestLineage?.kind === "INVALIDATED" ? "INVALIDATED"
      : latestLineage?.kind === "MERGED" ? "MERGED"
        : latestLineage?.kind === "SUPERSEDED" ? "SUPERSEDED" : "ACTIVE";
    return {
      id: asString(row.id), projectId: asString(row.project_id), branchId: asString(row.branch_id),
      type: asString(row.entity_type) as EntityType, displayName: asString(identity?.display_name), aliases,
      secretIdentities, lifecycleState, origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at)
    };
  }

  private readAlias(row: Row): EntityAlias {
    return {
      id: asString(row.id), entityId: asString(row.entity_id), alias: asString(row.alias),
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at)
    };
  }

  private readSecretIdentity(row: Row): SecretIdentityLink {
    return {
      id: asString(row.id), publicEntityId: asString(row.public_entity_id), secretEntityId: asString(row.secret_entity_id),
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at)
    };
  }

  private readLineage(row: Row): EntityLineageEvent {
    return {
      id: asString(row.id), projectId: asString(row.project_id), branchId: asString(row.branch_id),
      kind: asString(row.kind) as EntityLineageEvent["kind"], sourceEntityId: asString(row.source_entity_id),
      targetEntityId: asNullableString(row.target_entity_id), metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
      actor: { kind: asString(row.actor_kind) as Actor["kind"], id: asString(row.actor_id) },
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at)
    };
  }

  createMention(input: CreateMentionInput): Mention {
    this.requireActor(input.actor);
    return this.transaction(() => this.idempotent(input.operationId, "mention.create", {
      sourceRevisionId: input.sourceRevisionId, startOffset: input.startOffset, endOffset: input.endOffset,
      text: input.text, origin: input.origin, actor: input.actor
    }, () => {
      const revisionRow = this.#db.prepare("SELECT * FROM source_revisions WHERE id = ?").get(input.sourceRevisionId) as Row | undefined;
      if (!revisionRow) throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", "Source revision does not exist");
      const revision = this.readSourceRevision(revisionRow);
      if (!revision.acceptedAt) {
        throw new NarrativeAuthorityError("SOURCE_NOT_ACCEPTED", "Mentions must anchor to an accepted source revision");
      }
      this.validateRange(revision.content, input.startOffset, input.endOffset);
      const text = input.text ?? revision.content.slice(input.startOffset, input.endOffset);
      if (text !== revision.content.slice(input.startOffset, input.endOffset)) {
        throw new NarrativeAuthorityError("MENTION_MISMATCH", "Mention text does not match the immutable source range");
      }
      if (input.endOffset === input.startOffset) {
        throw new NarrativeAuthorityError("INVALID_SOURCE_RANGE", "A mention must cover at least one source character", { startOffset: input.startOffset, endOffset: input.endOffset });
      }
      const mention: Mention = {
        id: randomUUID(), projectId: revision.projectId, branchId: revision.branchId, chapterId: revision.chapterId,
        sourceRevisionId: revision.id, startOffset: input.startOffset, endOffset: input.endOffset, text,
        resolutionState: "UNRESOLVED", entityId: null, origin: input.origin, createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO mentions
        (id, project_id, branch_id, chapter_id, source_revision_id, start_offset, end_offset, text, origin_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(mention.id, mention.projectId, mention.branchId, mention.chapterId, mention.sourceRevisionId,
          mention.startOffset, mention.endOffset, mention.text, json(input.origin), mention.createdAt);
      return mention;
    }));
  }

  getMention(id: string): Mention | null {
    const row = this.#db.prepare("SELECT * FROM mentions WHERE id = ?").get(id) as Row | undefined;
    return row ? this.readMention(row) : null;
  }

  listMentions(scope: ProjectBranch): Mention[] {
    const rows = this.#db.prepare("SELECT * FROM mentions WHERE project_id = ? AND branch_id = ? ORDER BY created_at ASC").all(scope.projectId, scope.branchId) as Row[];
    return rows.map((r) => this.readMention(r));
  }

  bindMention(input: BindMentionInput): MentionBinding {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "bind a mention to an authority entity");
    return this.transaction(() => this.idempotent(input.operationId, "mention.bind", {
      mentionId: input.mentionId, entityId: input.entityId, evidenceAnchorId: input.evidenceAnchorId,
      origin: input.origin, actor: input.actor
    }, (operationId) => {
      const mention = this.requireMention(input.mentionId);
      const entity = this.requireEntity(input.entityId);
      if (mention.projectId !== entity.projectId || mention.branchId !== entity.branchId) {
        throw new NarrativeAuthorityError("SCOPE_MISMATCH", "Mention binding must remain inside one project and branch");
      }
      const anchor = this.getEvidenceAnchor(input.evidenceAnchorId);
      if (!anchor || anchor.sourceRevisionId !== mention.sourceRevisionId ||
          anchor.startOffset > mention.startOffset || anchor.endOffset < mention.endOffset) {
        throw new NarrativeAuthorityError("EVIDENCE_SCOPE_MISMATCH", "Binding evidence must cover the mention in the same source revision");
      }
      const prior = this.#db.prepare(`SELECT * FROM mention_binding_events WHERE mention_id = ?
        ORDER BY sequence DESC LIMIT 1`).get(mention.id) as Row | undefined;
      if (prior?.state === "BOUND" && asNullableString(prior.entity_id) !== entity.id) {
        const supersededAt = this.now();
        this.#db.prepare(`INSERT INTO mention_binding_events
          (id, mention_id, project_id, branch_id, entity_id, state, evidence_anchor_id,
           actor_kind, actor_id, origin_json, operation_id, created_at)
          VALUES (?, ?, ?, ?, ?, 'SUPERSEDED', ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), mention.id, mention.projectId, mention.branchId, asNullableString(prior.entity_id),
            asNullableString(prior.evidence_anchor_id), ...actorValues(input.actor),
            json({ source: "authority", detail: "previous mention binding superseded" }), `${operationId}:supersede`, supersededAt);
      }
      const binding: MentionBinding = {
        id: randomUUID(), mentionId: mention.id, projectId: mention.projectId, branchId: mention.branchId,
        entityId: entity.id, state: "BOUND", evidenceAnchorId: anchor.id, actor: input.actor,
        origin: input.origin, createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO mention_binding_events
        (id, mention_id, project_id, branch_id, entity_id, state, evidence_anchor_id,
         actor_kind, actor_id, origin_json, operation_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(binding.id, binding.mentionId, binding.projectId, binding.branchId, binding.entityId, binding.state,
          binding.evidenceAnchorId, ...actorValues(binding.actor), json(binding.origin), operationId, binding.createdAt);
      return binding;
    }));
  }

  invalidateMention(input: InvalidateMentionInput): MentionBinding {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "invalidate a mention binding");
    return this.transaction(() => this.idempotent(input.operationId, "mention.invalidate", {
      mentionId: input.mentionId, origin: input.origin, actor: input.actor
    }, (operationId) => {
      const mention = this.requireMention(input.mentionId);
      const binding: MentionBinding = {
        id: randomUUID(), mentionId: mention.id, projectId: mention.projectId, branchId: mention.branchId,
        entityId: null, state: "INVALIDATED", evidenceAnchorId: null, actor: input.actor,
        origin: input.origin, createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO mention_binding_events
        (id, mention_id, project_id, branch_id, entity_id, state, evidence_anchor_id,
         actor_kind, actor_id, origin_json, operation_id, created_at)
        VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?)`)
        .run(binding.id, binding.mentionId, binding.projectId, binding.branchId, binding.state,
          ...actorValues(binding.actor), json(binding.origin), operationId, binding.createdAt);
      return binding;
    }));
  }

  listMentionBindings(mentionId: string): MentionBinding[] {
    this.requireMention(mentionId);
    return (this.#db.prepare(`SELECT * FROM mention_binding_events WHERE mention_id = ? ORDER BY sequence ASC`).all(mentionId) as Row[])
      .map((row) => this.readBinding(row));
  }

  createProposal(input: CreateProposalInput): AuthorityProposal {
    this.requireActor(input.actor);
    return this.transaction(() => this.idempotent(input.operationId, "proposal.create", {
      projectId: input.projectId, branchId: input.branchId, kind: input.kind,
      payload: input.payload, actor: input.actor
    }, (operationId) => {
      const proposal: AuthorityProposal = {
        id: randomUUID(), projectId: input.projectId, branchId: input.branchId, kind: input.kind,
        payload: input.payload, actor: input.actor, createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO authority_proposals
        (id, project_id, branch_id, kind, payload_json, actor_kind, actor_id, operation_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(proposal.id, proposal.projectId, proposal.branchId, proposal.kind, json(proposal.payload),
          ...actorValues(proposal.actor), operationId, proposal.createdAt);
      return proposal;
    }));
  }

  private requireMention(id: string): Mention {
    const row = this.#db.prepare("SELECT * FROM mentions WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NarrativeAuthorityError("MENTION_NOT_FOUND", "Mention does not exist", { mentionId: id });
    return this.readMention(row);
  }

  private readMention(row: Row): Mention {
    const revision = this.getSourceRevision(asString(row.source_revision_id));
    if (!revision) {
      throw new NarrativeAuthorityError("MENTION_INTEGRITY_FAILURE", "Mention source revision does not exist", { mentionId: row.id });
    }
    const startOffset = asNumber(row.start_offset);
    const endOffset = asNumber(row.end_offset);
    this.validateRange(revision.content, startOffset, endOffset);
    const text = asString(row.text);
    if (endOffset <= startOffset || text !== revision.content.slice(startOffset, endOffset)) {
      throw new NarrativeAuthorityError("MENTION_INTEGRITY_FAILURE", "Mention text does not match its immutable source range", { mentionId: row.id });
    }
    const latest = this.#db.prepare(`SELECT * FROM mention_binding_events WHERE mention_id = ?
      ORDER BY sequence DESC LIMIT 1`).get(asString(row.id)) as Row | undefined;
    const state: MentionResolutionState = latest ? asString(latest.state) as MentionResolutionState : "UNRESOLVED";
    return {
      id: asString(row.id), projectId: asString(row.project_id), branchId: asString(row.branch_id), chapterId: asString(row.chapter_id),
      sourceRevisionId: asString(row.source_revision_id), startOffset, endOffset,
      text, resolutionState: state, entityId: latest ? asNullableString(latest.entity_id) : null,
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }),
      createdAt: asNumber(row.created_at)
    };
  }

  private readBinding(row: Row): MentionBinding {
    return {
      id: asString(row.id), mentionId: asString(row.mention_id), projectId: asString(row.project_id), branchId: asString(row.branch_id),
      entityId: asNullableString(row.entity_id), state: asString(row.state) as MentionResolutionState,
      evidenceAnchorId: asNullableString(row.evidence_anchor_id),
      actor: { kind: asString(row.actor_kind) as Actor["kind"], id: asString(row.actor_id) },
      origin: parseJson<Provenance>(row.origin_json, { source: "unknown" }), createdAt: asNumber(row.created_at)
    };
  }

  private validateRange(content: string, startOffset: number, endOffset: number): void {
    if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || startOffset < 0 || endOffset < startOffset || endOffset > content.length) {
      throw new NarrativeAuthorityError("INVALID_SOURCE_RANGE", "Source range is outside the immutable revision", { startOffset, endOffset });
    }
  }

  // W1-L02 Compiler storage methods
  getCandidateBundle(id: string): CandidateBundle | null {
    return getCandidateBundle(this.#db, id);
  }
  getChangeSetProposal(id: string): ValidatedChangeSetProposal | null {
    return getChangeSetProposal(this.#db, id);
  }
  createFindingDecision(input: CreateFindingDecisionInput): FindingDecision {
    this.requireActor(input.actor);
    if ((input.kind === "AUTHOR_DECISION" || input.kind === "MARK_AS_SOFT") && input.actor.kind !== "user") {
      throw new NarrativeAuthorityError("PERMISSION_DENIED", "Only a user may make an authority finding decision");
    }
    return this.transaction(() => this.idempotent(input.operationId, "compiler.finding-decision", input, () => {
      const bundle = this.getCandidateBundle(input.bundleId);
      const proposal = this.getChangeSetProposal(input.proposalId);
      if (!bundle || !proposal || bundle.id !== input.bundleId || proposal.id !== input.proposalId) {
        throw new NarrativeAuthorityError("FINDING_DECISION_TARGET_NOT_FOUND", "Finding decision must target persisted compiler material");
      }
      if (bundle.sourceRevisionId !== input.sourceRevisionId || proposal.sourceRevisionId !== input.sourceRevisionId || bundle.compileOperationId !== proposal.compileOperationId) {
        throw new NarrativeAuthorityError("FINDING_DECISION_TARGET_MISMATCH", "Finding decision source and compiler material must match");
      }
      const finding = bundle.findings.find((item) => item.id === input.findingId);
      if (!finding) {
        throw new NarrativeAuthorityError("FINDING_NOT_FOUND", "Finding decision target does not exist in the candidate bundle", { findingId: input.findingId });
      }
      const attestation = this.#db.prepare("SELECT material_digest FROM compiler_attestations WHERE proposal_id = ?")
        .get(proposal.id) as { material_digest: string } | undefined;
      if (!attestation) {
        throw new NarrativeAuthorityError("COMPILER_ATTESTATION_NOT_FOUND", "Finding decision target lacks signed compiler material");
      }
      if (input.selectedEntityId) {
        if (input.kind !== "AUTHOR_DECISION" || finding.code !== "AMBIGUOUS_IDENTITY") {
          throw new NarrativeAuthorityError("INVALID_FINDING_DECISION", "Entity selection is only valid for an ambiguous identity decision");
        }
        const mention = bundle.mentions.find((item) => item.id === finding.candidateId);
        const selected = this.getEntity(input.selectedEntityId);
        if (!mention?.candidateEntityIds?.includes(input.selectedEntityId) || !selected ||
          selected.projectId !== proposal.scope.projectId || selected.branchId !== proposal.scope.branchId) {
          throw new NarrativeAuthorityError("INVALID_IDENTITY_SELECTION", "Selected entity is not a scope-bound candidate for this finding");
        }
      }
      const decision: FindingDecision = {
        id: randomUUID(),
        findingId: input.findingId,
        bundleId: input.bundleId,
        proposalId: input.proposalId,
        sourceRevisionId: input.sourceRevisionId,
        kind: input.kind,
        actor: input.actor,
        detail: input.detail,
        revalidationStatus: input.kind === "AUTHOR_DECISION" && input.selectedEntityId ? "VALID" : "PENDING",
        ...(input.selectedEntityId ? { selectedEntityId: input.selectedEntityId } : {}),
        targetMaterialDigest: attestation.material_digest,
        validationBaseline: proposal.validationBaseline ?? { canonRevisionId: null },
        createdAt: this.now()
      };
      this.#db.prepare(`INSERT INTO compiler_finding_decisions (
        id, finding_id, bundle_id, proposal_id, source_revision_id, decision_kind,
        detail, actor_kind, actor_id, revalidation_status, operation_id, created_at,
        selected_entity_id, target_material_digest, validation_baseline_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(decision.id, decision.findingId, decision.bundleId, decision.proposalId, decision.sourceRevisionId,
          decision.kind, decision.detail, ...actorValues(decision.actor), decision.revalidationStatus,
          input.operationId, decision.createdAt, decision.selectedEntityId ?? null,
          decision.targetMaterialDigest, json(decision.validationBaseline));
      return decision;
    }));
  }
  getFindingDecision(id: string): FindingDecision | null {
    const row = this.#db.prepare("SELECT * FROM compiler_finding_decisions WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    return {
      id: asString(row.id), findingId: asString(row.finding_id), bundleId: asString(row.bundle_id),
      proposalId: asString(row.proposal_id), sourceRevisionId: asString(row.source_revision_id),
      kind: asString(row.decision_kind) as FindingDecision["kind"], detail: asString(row.detail),
      actor: { kind: asString(row.actor_kind) as Actor["kind"], id: asString(row.actor_id) },
      revalidationStatus: asString(row.revalidation_status) as FindingDecision["revalidationStatus"],
      ...(row.selected_entity_id ? { selectedEntityId: asString(row.selected_entity_id) } : {}),
      targetMaterialDigest: asString(row.target_material_digest),
      validationBaseline: parseJson(row.validation_baseline_json, { canonRevisionId: null }),
      createdAt: asNumber(row.created_at)
    };
  }
  saveCompilerAuthorityMaterialAtomic(input: SaveCompilerMaterialInput): void {
    saveCompilerAuthorityMaterialAtomic(this.#db, input);
  }
  getCompilerAttestation(proposalId: string): CompilerAttestation | null {
    return getCompilerAttestation(this.#db, proposalId);
  }

  // W1-L03 Canon storage methods
  activateProposal(input: ActivateProposalInput): NarrativeRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "activate a change set");
    requireOperationId(input.operationId);
    const proposal = this.getChangeSetProposal(input.proposalId);
    if (!proposal) {
      throw new NarrativeAuthorityError("PROPOSAL_NOT_FOUND", `Change set proposal '${input.proposalId}' not found`);
    }
    return activateChangeSet(this.#db, {
      proposal,
      expectedCurrentRevisionId: input.expectedCurrentRevisionId,
      retconDecisionId: input.retconDecisionId,
      restorationDecisionId: input.restorationDecisionId,
      operationId: input.operationId,
      actor: input.actor,
      origin: input.origin
    }, this.now, randomUUID);
  }
  getActiveNarrativeRevision(scope: ProjectBranch): ActiveNarrativeRevision | null {
    return getActiveNarrativeRevision(this.#db, scope);
  }
  getNarrativeRevision(id: string): NarrativeRevision | null {
    return getNarrativeRevision(this.#db, id);
  }
  listCanonEvents(narrativeRevisionId: string): CanonEvent[] {
    return listCanonEvents(this.#db, narrativeRevisionId);
  }
  listCanonEventsForBranch(scope: ProjectBranch): CanonEvent[] {
    return listCanonEventsForBranch(this.#db, scope);
  }
  listCanonEventsForRevision(scope: ProjectBranch, canonRevisionId: string, boundaryChapterId?: string, boundaryOrderKey?: number): CanonEvent[] {
    return listCanonEventsForRevision(this.#db, scope, canonRevisionId, boundaryChapterId, boundaryOrderKey);
  }
  listEffectiveCanonEvents(scope: ProjectBranch, canonRevisionId: string, boundary?: NarrativeBoundary | { chapterId?: string; orderKey?: number }): CanonEvent[] {
    return listEffectiveCanonEvents(this.#db, scope, canonRevisionId, boundary);
  }
  registerChapterOrder(entry: ChapterCatalogEntry): ChapterCatalogEntry {
    return registerChapterOrder(this.#db, entry, this.now);
  }
  listChapterCatalog(scope: ProjectBranch): ChapterCatalogEntry[] {
    return listChapterCatalog(this.#db, scope);
  }
  saveHardStateSnapshot(snapshot: HardStateSnapshot): void {
    saveHardStateSnapshot(this.#db, snapshot);
  }
  getHardStateSnapshot(revisionId: string): HardStateSnapshot | null {
    return getHardStateSnapshot(this.#db, revisionId);
  }
  deleteHardStateSnapshots(scope: ProjectBranch): void {
    deleteHardStateSnapshots(this.#db, scope);
  }

  // W1-L04 Retcon & Impact storage methods
  createDependencyEdge(input: CreateDependencyEdgeInput): DependencyEdge {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return createDependencyEdge(this.#db, input, this.now, randomUUID);
  }
  listDependencyEdges(scope: ProjectBranch): DependencyEdge[] {
    return listDependencyEdges(this.#db, scope);
  }
  saveImpactReport(report: ImpactReport): ImpactReport {
    return saveImpactReport(this.#db, report);
  }
  getImpactReport(id: string): ImpactReport | null {
    return getImpactReport(this.#db, id);
  }
  createRetconDecision(input: CreateRetconDecisionInput): RetconDecision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "create a retcon decision");
    requireOperationId(input.operationId);
    return createRetconDecision(this.#db, input, this.now, randomUUID);
  }
  getRetconDecision(id: string): RetconDecision | null {
    return getRetconDecision(this.#db, id);
  }
  createRestorationDecision(input: CreateRestorationDecisionInput): RestorationDecision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "create a restoration decision");
    requireOperationId(input.operationId);
    return createRestorationDecision(this.#db, input, this.now, randomUUID);
  }
  getRestorationDecision(id: string): RestorationDecision | null {
    return getRestorationDecision(this.#db, id);
  }
  listUnresolvedMentions(scope: ProjectBranch): Mention[] {
    return listUnresolvedMentions(this.#db, scope);
  }
  enqueueDerivedWork(input: EnqueueDerivedWorkInput): DerivedWorkItem[] {
    return enqueueDerivedWork(this.#db, input, this.now, randomUUID);
  }
  listDerivedWork(scope: ProjectBranch, narrativeRevisionId?: string): DerivedWorkItem[] {
    return listDerivedWork(this.#db, scope, narrativeRevisionId);
  }
  updateDerivedWorkStatus(input: UpdateDerivedWorkStatusInput): DerivedWorkItem {
    return updateDerivedWorkStatus(this.#db, input, this.now);
  }
  getDerivedReadiness(scope: ProjectBranch, narrativeRevisionId: string): DerivedReadiness {
    return getDerivedReadiness(this.#db, scope, narrativeRevisionId);
  }

  // W2-L01 Workspace & Design storage methods
  createWorkspaceArtifact(input: CreateWorkspaceArtifactInput): WorkspaceArtifact {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.createWorkspaceArtifact(input);
  }
  updateWorkspaceArtifact(input: UpdateWorkspaceArtifactInput): WorkspaceArtifact {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.updateWorkspaceArtifact(input);
  }
  rejectWorkspaceArtifact(input: RejectWorkspaceArtifactInput): WorkspaceArtifact {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.rejectWorkspaceArtifact(input);
  }
  archiveWorkspaceArtifact(input: ArchiveWorkspaceArtifactInput): WorkspaceArtifact {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.archiveWorkspaceArtifact(input);
  }
  getWorkspaceArtifact(id: string): WorkspaceArtifact | null {
    return this.#workspaceDesignStore.getWorkspaceArtifact(id);
  }
  listWorkspaceArtifacts(scope: ProjectBranch, filter?: { type?: WorkspaceArtifactType; state?: WorkspaceLifecycleState }): WorkspaceArtifact[] {
    return this.#workspaceDesignStore.listWorkspaceArtifacts(scope, filter);
  }
  createWorkspaceRelation(input: { fromArtifactId: string; toArtifactId: string; relationType: string }): WorkspaceRelation {
    return this.#workspaceDesignStore.createWorkspaceRelation(input);
  }
  listWorkspaceRelations(artifactId: string): WorkspaceRelation[] {
    return this.#workspaceDesignStore.listWorkspaceRelations(artifactId);
  }
  createPromotionProposal(input: CreatePromotionProposalInput): PromotionProposal {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.createPromotionProposal(input);
  }
  getPromotionProposal(id: string): PromotionProposal | null {
    return this.#workspaceDesignStore.getPromotionProposal(id);
  }
  createDesignProposal(input: ProposeDesignChangeInput): DesignProposal {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.createDesignProposal(input);
  }
  getDesignProposal(id: string): DesignProposal | null {
    return this.#workspaceDesignStore.getDesignProposal(id);
  }
  acceptDesignProposal(input: AcceptDesignProposalInput): DesignRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "accept design proposal");
    requireOperationId(input.operationId);
    return this.#workspaceDesignStore.acceptDesignProposal(input);
  }
  getDesignRevision(id: string): DesignRevision | null {
    return this.#workspaceDesignStore.getDesignRevision(id);
  }
  getCurrentAcceptedDesignRevision(scope: ProjectBranch): DesignRevision | null {
    return this.#workspaceDesignStore.getCurrentAcceptedDesignRevision(scope);
  }
  listDesignRevisions(scope: ProjectBranch): DesignRevision[] {
    return this.#workspaceDesignStore.listDesignRevisions(scope);
  }

  // W2-L02 Plan & Realization storage methods
  createPlanProposal(input: ProposePlanChangeInput): PlanProposal {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#planRealizationStore.createPlanProposal(input);
  }
  getPlanProposal(id: string): PlanProposal | null {
    return this.#planRealizationStore.getPlanProposal(id);
  }
  acceptPlanProposal(input: AcceptPlanProposalInput): PlanRevision {
    this.requireActor(input.actor);
    this.requireUser(input.actor, "accept plan proposal");
    requireOperationId(input.operationId);
    return this.#planRealizationStore.acceptPlanProposal(input);
  }
  getPlanRevision(id: string): PlanRevision | null {
    return this.#planRealizationStore.getPlanRevision(id);
  }
  getCurrentAcceptedPlanRevision(scope: ProjectBranch): PlanRevision | null {
    return this.#planRealizationStore.getCurrentAcceptedPlanRevision(scope);
  }
  listPlanRevisions(scope: ProjectBranch): PlanRevision[] {
    return this.#planRealizationStore.listPlanRevisions(scope);
  }
  createPlanAlternative(input: CreatePlanAlternativeInput): PlanAlternative {
    this.requireActor(input.actor);
    requireOperationId(input.operationId);
    return this.#planRealizationStore.createPlanAlternative(input);
  }
  getPlanAlternative(id: string): PlanAlternative | null {
    return this.#planRealizationStore.getPlanAlternative(id);
  }
  listPlanAlternatives(scope: ProjectBranch): PlanAlternative[] {
    return this.#planRealizationStore.listPlanAlternatives(scope);
  }
  saveRealizationReport(report: RealizationReport): void {
    this.#planRealizationStore.saveRealizationReport(report);
  }
  getRealizationReport(scope: ProjectBranch, chapterId: string, revisions?: { planRevisionId?: string; canonRevisionId?: string }): RealizationReport | null {
    return this.#planRealizationStore.getRealizationReport(scope, chapterId, revisions);
  }
  savePlanDriftReport(report: PlanDriftReport): void {
    this.#planRealizationStore.savePlanDriftReport(report);
  }
  getPlanDriftReport(id: string): PlanDriftReport | null {
    return this.#planRealizationStore.getPlanDriftReport(id);
  }
  listPlanDriftReports(scope: ProjectBranch): PlanDriftReport[] {
    return this.#planRealizationStore.listPlanDriftReports(scope);
  }

  // W2-L03 Temporal & Knowledge storage methods
  saveTemporalEvent(event: TemporalEvent): void {
    this.#temporalKnowledgeStore.saveTemporalEvent(event);
  }
  getTemporalEvent(eventId: string): TemporalEvent | null {
    return this.#temporalKnowledgeStore.getTemporalEvent(eventId);
  }
  listTemporalEvents(scope: ProjectBranch): TemporalEvent[] {
    return this.#temporalKnowledgeStore.listTemporalEvents(scope);
  }
  saveCharacterKnowledge(record: CharacterKnowledge): void {
    this.#temporalKnowledgeStore.saveCharacterKnowledge(record);
  }
  getCharacterKnowledge(scope: ProjectBranch, characterEntityId: string, propositionId: string, boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }): CharacterKnowledge | null {
    return this.#temporalKnowledgeStore.getCharacterKnowledge(scope, characterEntityId, propositionId, boundary);
  }
  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): CharacterKnowledge[] {
    return this.#temporalKnowledgeStore.listCharacterKnowledge(scope, characterEntityId);
  }
  saveReaderKnowledge(record: ReaderKnowledge): void {
    this.#temporalKnowledgeStore.saveReaderKnowledge(record);
  }
  getReaderKnowledge(scope: ProjectBranch, propositionId: string, boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }): ReaderKnowledge | null {
    return this.#temporalKnowledgeStore.getReaderKnowledge(scope, propositionId, boundary);
  }
  listReaderKnowledge(scope: ProjectBranch): ReaderKnowledge[] {
    return this.#temporalKnowledgeStore.listReaderKnowledge(scope);
  }
  deleteKnowledgeProjections(scope: ProjectBranch): void {
    this.#temporalKnowledgeStore.deleteKnowledgeProjections(scope);
  }
  replaceKnowledgeProjections(scope: ProjectBranch, characterRecords: readonly CharacterKnowledge[], readerRecords: readonly ReaderKnowledge[]): void {
    this.#temporalKnowledgeStore.replaceKnowledgeProjections(scope, characterRecords, readerRecords);
  }
  getKnowledgeVersion(scope: ProjectBranch): number {
    return this.#temporalKnowledgeStore.getKnowledgeVersion(scope);
  }

  // W2-L04 Context Cache methods
  saveContextPackage(pkg: ContextPackage): void {
    this.#contextStore.saveContextPackage(pkg);
  }
  getContextPackage(cacheKey: string): ContextPackage | null {
    return this.#contextStore.getContextPackage(cacheKey);
  }
  invalidateContextCache(scope: ProjectBranch, filter?: { canonRevisionId?: string; designRevisionId?: string; planRevisionId?: string }): void {
    this.#contextStore.invalidateContextCache(scope, filter);
  }

  // W5-L05 Search Index methods
  get searchStore(): SqliteSearchStore {
    return this.#searchStore;
  }
  upsertSearchDocuments(docs: NarrativeSearchDocument[]): { inserted: number; updated: number; skipped: number } {
    return this.#searchStore.upsertSearchDocuments(docs);
  }
  deleteSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace; authorityId?: string; id?: string }): number {
    return this.#searchStore.deleteSearchDocuments(scope, filter);
  }
  replaceSearchNamespace(
    scope: ProjectBranch,
    namespace: SearchNamespace,
    docs: NarrativeSearchDocument[],
    options?: {
      buildState?: DerivedProjectionBuildState;
      validateBeforeCommit?: () => void;
    }
  ): { inserted: number; updated: number; skipped: number } {
    const buildState = options?.buildState;
    if (buildState && (
      buildState.projectId !== scope.projectId ||
      buildState.branchId !== scope.branchId ||
      buildState.projectionKind !== "SEARCH" ||
      buildState.namespace !== namespace ||
      buildState.status !== "READY" ||
      buildState.successfulAuthorityFingerprint !== buildState.authorityFingerprint
    )) {
      throw new Error("SEARCH_BUILD_STATE_MISMATCH: READY state must match the replaced project/branch namespace and requested fingerprint");
    }
    return this.#searchStore.replaceNamespace(scope, namespace, docs, {
      ...(options?.validateBeforeCommit ? { validateBeforeCommit: options.validateBeforeCommit } : {}),
      ...(buildState ? { saveBuildState: () => this.saveDerivedProjectionBuildState(buildState) } : {})
    });
  }
  getSearchDocument(id: string): NarrativeSearchDocument | null {
    return this.#searchStore.getSearchDocument(id);
  }
  listSearchDocuments(scope: ProjectBranch, filter?: { namespace?: SearchNamespace; revisionId?: string }): NarrativeSearchDocument[] {
    return this.#searchStore.listSearchDocuments(scope, filter);
  }
  search(query: NarrativeSearchQuery): NarrativeSearchResult[] {
    return this.#searchStore.search(query);
  }
  getSearchIndexStats(scope: ProjectBranch): SearchIndexStats {
    return this.#searchStore.getSearchIndexStats(scope);
  }
  optimizeFtsIndex(): void {
    this.#searchStore.optimizeFtsIndex();
  }

  // W5-L06 Derived Narrative Graph methods
  get graphStore(): SqliteGraphStore {
    return this.#graphStore;
  }
  upsertGraphNodes(nodes: NarrativeGraphNode[]): { inserted: number; updated: number } {
    return this.#graphStore.upsertGraphNodes(nodes);
  }
  upsertGraphEdges(edges: NarrativeGraphEdge[]): { inserted: number; updated: number } {
    return this.#graphStore.upsertGraphEdges(edges);
  }
  replaceGraphProjection(
    scope: ProjectBranch,
    nodes: NarrativeGraphNode[],
    edges: NarrativeGraphEdge[],
    options?: { buildState?: DerivedProjectionBuildState; validateBeforeCommit?: () => void }
  ): GraphStats {
    const state = options?.buildState;
    if (state && (
      state.projectId !== scope.projectId ||
      state.branchId !== scope.branchId ||
      state.projectionKind !== "GRAPH" ||
      (state.namespace ?? null) !== null ||
      state.status !== "READY" ||
      state.successfulAuthorityFingerprint !== state.authorityFingerprint
    )) {
      throw new Error("GRAPH_BUILD_STATE_INVALID: atomic graph replacement requires a matching successful GRAPH state");
    }
    return this.#graphStore.replaceProjection(scope, nodes, edges, {
      ...(options?.validateBeforeCommit ? { validateBeforeCommit: options.validateBeforeCommit } : {}),
      ...(state ? { saveBuildState: () => this.saveDerivedProjectionBuildState(state) } : {})
    });
  }
  deleteGraph(
    scope: ProjectBranch,
    filter?: {
      nodeClasses?: GraphNodeClass[];
      edgeClasses?: GraphEdgeClass[];
      authorityId?: string;
      revisionId?: string;
    }
  ): { deletedNodes: number; deletedEdges: number } {
    return this.#graphStore.deleteGraph(scope, filter);
  }
  getGraphNeighborhood(query: GraphNeighborhoodQuery): GraphNeighborhoodResult {
    return this.#graphStore.getGraphNeighborhood(query);
  }
  getGraphStats(scope: ProjectBranch): GraphStats {
    return this.#graphStore.getGraphStats(scope);
  }
  listGraphProjection(scope: ProjectBranch) {
    return this.#graphStore.listProjection(scope);
  }

  resetInterruptedDerivedBuilds(scope?: ProjectBranch): number {
    const now = Date.now();
    if (scope) {
      const info = this.#db.prepare(`
        UPDATE derived_projection_builds
        SET status = 'STALE', error = 'Build interrupted by system restart. Ready for retry.', updated_at = ?
        WHERE project_id = ? AND branch_id = ? AND status = 'RUNNING'
      `).run(now, scope.projectId, scope.branchId);
      return Number(info.changes);
    } else {
      const info = this.#db.prepare(`
        UPDATE derived_projection_builds
        SET status = 'STALE', error = 'Build interrupted by system restart. Ready for retry.', updated_at = ?
        WHERE status = 'RUNNING'
      `).run(now);
      return Number(info.changes);
    }
  }

  saveDerivedProjectionBuildState(state: DerivedProjectionBuildState): void {
    this.#db.prepare(`
      INSERT INTO derived_projection_builds
        (project_id, branch_id, projection_kind, namespace, authority_fingerprint, status,
         successful_authority_fingerprint, last_successful_at,
         error, started_at, completed_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, branch_id, projection_kind, namespace) DO UPDATE SET
        authority_fingerprint = excluded.authority_fingerprint,
        status = excluded.status,
        successful_authority_fingerprint = COALESCE(excluded.successful_authority_fingerprint, derived_projection_builds.successful_authority_fingerprint),
        last_successful_at = COALESCE(excluded.last_successful_at, derived_projection_builds.last_successful_at),
        error = excluded.error,
        started_at = excluded.started_at,
        completed_at = excluded.completed_at,
        updated_at = excluded.updated_at
    `).run(
      state.projectId, state.branchId, state.projectionKind, state.namespace ?? "",
      state.authorityFingerprint, state.status, state.successfulAuthorityFingerprint ?? null, state.lastSuccessfulAt ?? null, state.error, state.startedAt,
      state.completedAt, state.updatedAt
    );
  }

  getDerivedProjectionBuildState(scope: ProjectBranch, projectionKind: "GRAPH" | "SEARCH", namespace?: string | null): DerivedProjectionBuildState | null {
    const row = this.#db.prepare(`SELECT * FROM derived_projection_builds WHERE project_id = ? AND branch_id = ? AND projection_kind = ? AND namespace = ?`)
      .get(scope.projectId, scope.branchId, projectionKind, namespace ?? "") as Record<string, unknown> | undefined;
    return row ? this.#mapDerivedProjectionBuildState(row) : null;
  }

  listDerivedProjectionBuildStates(scope: ProjectBranch): DerivedProjectionBuildState[] {
    const rows = this.#db.prepare(`SELECT * FROM derived_projection_builds WHERE project_id = ? AND branch_id = ? ORDER BY projection_kind, namespace`)
      .all(scope.projectId, scope.branchId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.#mapDerivedProjectionBuildState(row));
  }

  #mapDerivedProjectionBuildState(row: Record<string, unknown>): DerivedProjectionBuildState {
    return {
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      projectionKind: String(row.projection_kind) as "GRAPH" | "SEARCH",
      namespace: row.namespace === null || row.namespace === "" ? null : String(row.namespace),
      authorityFingerprint: String(row.authority_fingerprint),
      successfulAuthorityFingerprint: row.successful_authority_fingerprint === null || row.successful_authority_fingerprint === undefined ? null : String(row.successful_authority_fingerprint),
      lastSuccessfulAt: row.last_successful_at === null || row.last_successful_at === undefined ? null : Number(row.last_successful_at),
      status: String(row.status) as DerivedProjectionBuildState["status"],
      error: row.error === null ? null : String(row.error),
      startedAt: row.started_at === null ? null : Number(row.started_at),
      completedAt: row.completed_at === null ? null : Number(row.completed_at),
      updatedAt: Number(row.updated_at)
    };
  }

  saveSemanticInterpretationOverride(override: SemanticInterpretationOverride): void {
    this.#db.prepare(`
      INSERT INTO semantic_interpretation_overrides
        (override_id, project_id, branch_id, source_content_hash, source_span_json,
         source_revision_id, candidate_kind, candidate_fingerprint, analysis_run_id,
         candidate_id, interpretation_version, correction_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, branch_id, source_content_hash, candidate_fingerprint)
      DO UPDATE SET override_id = excluded.override_id,
        source_span_json = excluded.source_span_json,
        source_revision_id = excluded.source_revision_id,
        candidate_kind = excluded.candidate_kind,
        analysis_run_id = excluded.analysis_run_id,
        candidate_id = excluded.candidate_id,
        interpretation_version = excluded.interpretation_version,
        correction_json = excluded.correction_json,
        created_at = excluded.created_at
    `).run(
      override.overrideId,
      override.projectId,
      override.branchId,
      override.sourceContentHash,
      JSON.stringify(override.sourceSpan),
      override.sourceRevisionId ?? null,
      override.candidateKind,
      override.candidateFingerprint,
      override.analysisRunId ?? null,
      override.candidateId ?? null,
      override.interpretationVersion ?? null,
      JSON.stringify(override.correction),
      override.createdAt
    );
    if (override.analysisRunId && override.candidateId && override.interpretationVersion) {
      this.#db.prepare(`
        INSERT INTO semantic_correction_lineage
          (override_id, analysis_run_id, candidate_id, parent_override_id, source_content_hash, interpretation_version, created_at)
        VALUES (?, ?, ?, NULL, ?, ?, ?)
        ON CONFLICT(override_id) DO UPDATE SET
          analysis_run_id = excluded.analysis_run_id,
          candidate_id = excluded.candidate_id,
          source_content_hash = excluded.source_content_hash,
          interpretation_version = excluded.interpretation_version,
          created_at = excluded.created_at
      `).run(
        override.overrideId,
        override.analysisRunId,
        override.candidateId,
        override.sourceContentHash,
        override.interpretationVersion,
        override.createdAt
      );
    }
  }

  saveKnowledgeAuthorDecision(record: import("@narrative-os/contracts").KnowledgeAuthorDecision): void {
    const existing = this.#db.prepare("SELECT record_json FROM knowledge_author_decisions WHERE id = ?").get(record.id) as { record_json: string } | undefined;
    if (existing) {
      if (existing.record_json !== JSON.stringify(record)) throw new NarrativeAuthorityError("KNOWLEDGE_DECISION_IMMUTABLE", "Decision ID already binds different material");
      return;
    }
    this.#db.prepare("INSERT INTO knowledge_author_decisions (id, project_id, branch_id, analysis_run_id, candidate_id, record_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(record.id, record.projectId, record.branchId, record.analysisRunId, record.candidateId, JSON.stringify(record), record.createdAt);
  }

  listKnowledgeAuthorDecisions(scope: ProjectBranch, analysisRunId: string): import("@narrative-os/contracts").KnowledgeAuthorDecision[] {
    return (this.#db.prepare("SELECT record_json FROM knowledge_author_decisions WHERE project_id = ? AND branch_id = ? AND analysis_run_id = ? ORDER BY created_at, rowid")
      .all(scope.projectId, scope.branchId, analysisRunId) as { record_json: string }[]).map((row) => JSON.parse(row.record_json));
  }

  listSemanticInterpretationOverrides(scope?: ProjectBranch, sourceContentHash?: string): SemanticInterpretationOverride[] {
    let sql = "SELECT * FROM semantic_interpretation_overrides WHERE 1 = 1";
    const params: string[] = [];
    if (scope) {
      sql += " AND project_id = ? AND branch_id = ?";
      params.push(scope.projectId, scope.branchId);
    }
    if (sourceContentHash) {
      sql += " AND source_content_hash = ?";
      params.push(sourceContentHash);
    }
    sql += " ORDER BY created_at ASC";
    const rows = this.#db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      overrideId: String(row.override_id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      sourceContentHash: String(row.source_content_hash),
      ...(row.source_revision_id ? { sourceRevisionId: String(row.source_revision_id) } : {}),
      sourceSpan: JSON.parse(String(row.source_span_json)),
      candidateKind: String(row.candidate_kind) as SemanticInterpretationOverride["candidateKind"],
      candidateFingerprint: String(row.candidate_fingerprint),
      ...(row.analysis_run_id ? { analysisRunId: String(row.analysis_run_id) } : {}),
      ...(row.candidate_id ? { candidateId: String(row.candidate_id) } : {}),
      ...(row.interpretation_version ? { interpretationVersion: String(row.interpretation_version) } : {}),
      correction: JSON.parse(String(row.correction_json)),
      createdAt: Number(row.created_at)
    }));
  }

  saveChapterAuditRun(record: ChapterAuditRunRecord): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.prepare(`
        INSERT INTO chapter_audit_runs
          (audit_id, project_id, branch_id, chapter_id, draft_snapshot_id, draft_content_hash, report_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(audit_id) DO UPDATE SET report_json = excluded.report_json
      `).run(record.auditId, record.projectId, record.branchId, record.chapterId, record.draftSnapshotId, record.draftContentHash, JSON.stringify(record.report), record.createdAt);

      this.#db.prepare("DELETE FROM semantic_analysis_sources WHERE analysis_run_id = ?").run(record.auditId);
      this.#db.prepare("DELETE FROM semantic_analysis_coverage WHERE analysis_run_id = ?").run(record.auditId);
      const spanMap = new Map<string, { sourceKind: string; sourceId: string; contentHash: string; startOffset: number; endOffset: number; quotedText: string; headingPath: readonly string[] }>();
      const addSpan = (span: { sourceKind: string; sourceId: string; contentHash: string; startOffset: number; endOffset: number; quotedText: string; headingPath?: readonly string[] }) => {
        spanMap.set(`${span.startOffset}:${span.endOffset}:${span.contentHash}`, {
          sourceKind: span.sourceKind,
          sourceId: span.sourceId,
          contentHash: span.contentHash,
          startOffset: span.startOffset,
          endOffset: span.endOffset,
          quotedText: span.quotedText,
          headingPath: span.headingPath ?? []
        });
      };
      for (const entity of record.report.interpretation.entities) addSpan(entity.sourceSpan);
      for (const claim of record.report.interpretation.claims) claim.sourceSpans.forEach(addSpan);
      for (const event of record.report.interpretation.events) event.sourceSpans.forEach(addSpan);
      for (const knowledge of record.report.interpretation.knowledgeChanges) knowledge.sourceSpans.forEach(addSpan);
      const spans = [...spanMap.values()].sort((left, right) => left.startOffset - right.startOffset || left.endOffset - right.endOffset);
      const insertSource = this.#db.prepare(`
        INSERT INTO semantic_analysis_sources
          (analysis_run_id, chunk_index, source_kind, source_id, content_hash, start_offset, end_offset, heading_path_json, text)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertCoverage = this.#db.prepare(`
        INSERT INTO semantic_analysis_coverage
          (analysis_run_id, segment_index, start_offset, end_offset, status, reason)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      spans.forEach((span, index) => {
        insertSource.run(record.auditId, index, span.sourceKind, span.sourceId, span.contentHash, span.startOffset, span.endOffset, JSON.stringify(span.headingPath), span.quotedText);
        insertCoverage.run(record.auditId, index, span.startOffset, span.endOffset, "ANALYZED", null);
      });
      if (record.report.coverage === "PARTIAL") {
        const start = spans[0]?.startOffset ?? 0;
        const end = spans.at(-1)?.endOffset ?? start;
        insertCoverage.run(record.auditId, spans.length, start, end, "UNRESOLVED", "Semantic interpretation reported partial coverage.");
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      try { this.#db.exec("ROLLBACK"); } catch { /* preserve original storage error */ }
      throw error;
    }
  }

  getChapterAuditRun(auditId: string): ChapterAuditRunRecord | null {
    const row = this.#db.prepare("SELECT * FROM chapter_audit_runs WHERE audit_id = ?").get(auditId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      auditId: String(row.audit_id), projectId: String(row.project_id), branchId: String(row.branch_id),
      chapterId: String(row.chapter_id), draftSnapshotId: String(row.draft_snapshot_id),
      draftContentHash: String(row.draft_content_hash), report: JSON.parse(String(row.report_json)), createdAt: Number(row.created_at)
    };
  }

  listChapterAuditRuns(scope: ProjectBranch, chapterId?: string): ChapterAuditRunRecord[] {
    const rows = this.#db.prepare(`
      SELECT * FROM chapter_audit_runs
      WHERE project_id = ? AND branch_id = ? AND (? IS NULL OR chapter_id = ?)
      ORDER BY created_at DESC
    `).all(scope.projectId, scope.branchId, chapterId ?? null, chapterId ?? null) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      auditId: String(row.audit_id), projectId: String(row.project_id), branchId: String(row.branch_id),
      chapterId: String(row.chapter_id), draftSnapshotId: String(row.draft_snapshot_id),
      draftContentHash: String(row.draft_content_hash), report: JSON.parse(String(row.report_json)), createdAt: Number(row.created_at)
    }));
  }

  saveSemanticAnalysisCache(record: SemanticAnalysisCacheRecord): void {
    this.#db.prepare(`
      INSERT INTO semantic_analysis_cache
        (cache_key, project_id, branch_id, source_content_hash, schema_version, recipe_version,
         model_profile_id, model_name, correction_version, entity_resolution_version,
         predicate_registry_version, interpretation_json, state, error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        interpretation_json = excluded.interpretation_json,
        state = excluded.state,
        error = excluded.error,
        updated_at = excluded.updated_at
    `).run(
      record.cacheKey,
      record.projectId,
      record.branchId,
      record.sourceContentHash,
      record.schemaVersion,
      record.recipeVersion,
      record.modelProfileId,
      record.modelName,
      record.correctionVersion,
      record.entityResolutionVersion,
      record.predicateRegistryVersion,
      record.interpretation ? JSON.stringify(record.interpretation) : null,
      record.state,
      record.error ?? null,
      record.createdAt,
      record.updatedAt
    );
  }

  getSemanticAnalysisCache(cacheKey: string): SemanticAnalysisCacheRecord | null {
    const row = this.#db.prepare("SELECT * FROM semantic_analysis_cache WHERE cache_key = ?").get(cacheKey) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      cacheKey: String(row.cache_key),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      sourceContentHash: String(row.source_content_hash),
      schemaVersion: String(row.schema_version),
      recipeVersion: String(row.recipe_version),
      modelProfileId: String(row.model_profile_id),
      modelName: String(row.model_name),
      correctionVersion: String(row.correction_version),
      entityResolutionVersion: String(row.entity_resolution_version),
      predicateRegistryVersion: String(row.predicate_registry_version),
      interpretation: row.interpretation_json ? JSON.parse(String(row.interpretation_json)) : null,
      state: String(row.state) as SemanticAnalysisCacheRecord["state"],
      ...(row.error ? { error: String(row.error) } : {}),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }
}
