import type {
  Actor,
  AuthoringState,
  AuthorReviewItem,
  FindingResolutionInput,
  RevisionHistoryItem,
  ProvenanceKind,
  CanonEvent,
  CharacterKnowledge,
  ContextPackage,
  ContextProfile,
  DesignRevision,
  DurableOperation,
  EvidenceAnchor,
  HardNarrativeState,
  ImpactReport,
  LogicalRole,
  NarrativeBoundary,
  NarrativeExploreQuery,
  NarrativeExploreResult,
  NarrativeRevision,
  ActiveNarrativeRevision,
  NarrativeScope,
  OperationEvent,
  OperationStatus,
  PlanDriftReport,
  PlanRevision,
  PreviewCompileInput,
  ProjectBranch,
  ReaderKnowledge,
  RealizationReport,
  SourceRevision,
  StudioServiceClient,
  TemporalEvent,
  ValidatedChangeSetProposal,
  WorkingDraft
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { NarrativeKernel } from "@narrative-os/kernel";

/**
 * Transport abstraction for StudioServiceClient, allowing the UI domain layer
 * to run against in-process Kernel, local HTTP sidecar, Tauri IPC, or test mocks
 * without changing domain semantics (Scenario 22).
 */
export interface StudioTransport {
  invoke<T>(method: string, params: unknown): Promise<T>;
  isAvailable(): Promise<boolean>;
  subscribeEvents?(operationId: string, listener: (event: OperationEvent) => void): () => void;
  emitEvent?(event: OperationEvent): void;
}

export interface StudioServiceClientOptions {
  kernel?: NarrativeKernel;
  transport?: StudioTransport;
  operationManager?: any;
}

export interface FindingResolutionEvaluation {
  readonly resolved: boolean;
  readonly reason?: string;
}

const AUTHOR_CLARIFIABLE_CATEGORIES = new Set([
  "AMBIGUITY",
  "CLARIFICATION",
  "STYLE",
  "TONE",
  "INTERPRETATION",
  "PREFERENCE"
]);

export function evaluateFindingResolution(
  finding: { category?: string; severity?: string; message?: string; code?: string },
  resolution: any
): FindingResolutionEvaluation {
  if (!resolution) {
    return { resolved: false, reason: "No resolution provided" };
  }

  const resType = resolution.resolutionType ?? (resolution.kind === "ACCEPTED_AS_EXCEPTION" ? "AUTHOR_DECISION" : resolution.kind);

  if (resType === "DEFER_DECISION") {
    return { resolved: false, reason: "Decision deferred; blocking issue remains open" };
  }

  if (resType === "REVISE_MANUSCRIPT") {
    return { resolved: false, reason: "Manuscript revision required; unchanged source remains blocked until revised" };
  }

  if (resType === "RETCON") {
    return { resolved: false, reason: "Retcon required; unchanged source remains blocked until retcon is enacted" };
  }

  if (resType === "AUTHOR_DECISION" || resolution.kind === "ACCEPTED_AS_EXCEPTION") {
    const category = (finding.category ?? "").toUpperCase();
    if (!AUTHOR_CLARIFIABLE_CATEGORIES.has(category)) {
      return {
        resolved: false,
        reason: `Finding category '${finding.category ?? ""}' is not author-clarifiable`
      };
    }
    return { resolved: true };
  }

  return { resolved: false, reason: "Unknown resolution type" };
}

/**
 * Production implementation of StudioServiceClient.
 * Strictly wraps NarrativeKernel / StudioTransport without direct SQLite queries.
 */
export class KernelStudioServiceClient implements StudioServiceClient {
  #kernel?: NarrativeKernel;
  #transport?: StudioTransport;
  #operationManager?: any;
  #isAvailable = true;

  // In-memory operation event emitter / registry for durable operation monitoring
  #operations = new Map<string, DurableOperation>();
  #operationListeners = new Map<string, Set<(event: OperationEvent) => void>>();

  constructor(options: StudioServiceClientOptions | NarrativeKernel) {
    if ("getReadBoundary" in options) {
      this.#kernel = options as NarrativeKernel;
    } else {
      if (options.kernel) this.#kernel = options.kernel;
      if (options.transport) this.#transport = options.transport;
      if (options.operationManager) this.#operationManager = options.operationManager;
    }
  }

  // --- Availability controls ---
  setAvailable(available: boolean): void {
    this.#isAvailable = available;
  }

  async isAvailable(): Promise<boolean> {
    if (!this.#isAvailable) return false;
    if (this.#transport) return this.#transport.isAvailable();
    return true;
  }

  #ensureAvailable(): void {
    if (!this.#isAvailable) {
      throw new NarrativeAuthorityError(
        "DAEMON_UNAVAILABLE",
        "Narrative daemon is currently unreachable. Authority operations are suspended."
      );
    }
  }

  // --- Operations Management (Task Center) ---
  registerOperation(op: DurableOperation): void {
    this.#operations.set(op.operationId, op);
  }

  recordOperationEvent(event: OperationEvent): void {
    if (!this.#operations.has(event.operationId)) {
      const role = (event.payload?.role as LogicalRole) ?? "WRITER";
      this.registerOperation({
        operationId: event.operationId,
        projectId: "novel-studio",
        branchId: "main",
        taskType: "agent-task",
        role,
        actor: { kind: "agent", id: "agent-1" },
        taskDescription: (event.payload?.task as string) ?? "Agent task",
        revisionBinding: {
          projectId: "novel-studio",
          branchId: "main",
          canonRevisionId: "canon-v1",
          designRevisionId: "design-v1",
          planRevisionId: "plan-v1"
        },
        idempotencyKey: `idem-${event.operationId}`,
        status: "RUNNING",
        createdAt: event.timestamp,
        updatedAt: event.timestamp
      });
    }
    this.emitOperationEvent(event);
  }

  emitOperationEvent(event: OperationEvent): void {
    const listeners = this.#operationListeners.get(event.operationId);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // ignore subscriber error
        }
      }
    }
    const op = this.#operations.get(event.operationId);
    if (op) {
      let updatedStatus: OperationStatus = op.status;
      if (event.eventType === "paused") updatedStatus = "PAUSED";
      else if (event.eventType === "resumed") updatedStatus = "RUNNING";
      else if (event.eventType === "cancelled") updatedStatus = "CANCELLED";
      else if (event.eventType === "completed") updatedStatus = "COMPLETED";
      else if (event.eventType === "failed") updatedStatus = "FAILED";
      else if (event.eventType === "waiting_for_review") updatedStatus = "WAITING_FOR_REVIEW";
      else if (event.eventType === "stale") updatedStatus = "STALE";

      this.#operations.set(event.operationId, {
        ...op,
        status: updatedStatus,
        updatedAt: event.timestamp
      });
    }
  }

  async listOperations(
    filterOrScope?: ProjectBranch | { status?: OperationStatus; role?: LogicalRole; scope?: ProjectBranch },
    filterArg?: { status?: OperationStatus; role?: LogicalRole }
  ): Promise<readonly DurableOperation[]> {
    this.#ensureAvailable();
    let scope: ProjectBranch | undefined;
    let filter: { status?: OperationStatus; role?: LogicalRole } | undefined;

    if (filterOrScope && "projectId" in filterOrScope) {
      scope = filterOrScope;
      filter = filterArg;
    } else if (filterOrScope) {
      const f = filterOrScope as { status?: OperationStatus; role?: LogicalRole; scope?: ProjectBranch };
      scope = f.scope;
      filter = {};
      if (f.status !== undefined) filter.status = f.status;
      if (f.role !== undefined) filter.role = f.role;
    }

    if (this.#operationManager?.listOperations) {
      return this.#operationManager.listOperations(scope, filter);
    }
    let ops = Array.from(this.#operations.values());
    if (scope) {
      ops = ops.filter(op => op.projectId === scope?.projectId && op.branchId === scope?.branchId);
    }
    if (filter?.status) {
      const status = filter.status;
      ops = ops.filter(op => op.status === status);
    }
    if (filter?.role) {
      const role = filter.role;
      ops = ops.filter(op => op.role === role);
    }
    return Object.freeze(ops);
  }

  async getOperation(operationId: string): Promise<DurableOperation | null> {
    this.#ensureAvailable();
    if (this.#operationManager?.getOperation) {
      return this.#operationManager.getOperation(operationId);
    }
    return this.#operations.get(operationId) ?? null;
  }

  async pauseOperation(operationId: string): Promise<void> {
    this.#ensureAvailable();
    if (this.#operationManager?.pauseOperation) {
      await this.#operationManager.pauseOperation(operationId);
      return;
    }
    const op = this.#operations.get(operationId);
    if (op) {
      this.#operations.set(operationId, { ...op, status: "PAUSED", updatedAt: Date.now() });
    }
    this.emitOperationEvent({
      operationId,
      sequence: Date.now(),
      timestamp: Date.now(),
      eventType: "paused"
    });
  }

  async resumeOperation(operationId: string): Promise<void> {
    this.#ensureAvailable();
    if (this.#operationManager?.resumeOperation) {
      await this.#operationManager.resumeOperation(operationId);
      return;
    }
    const op = this.#operations.get(operationId);
    if (op) {
      this.#operations.set(operationId, { ...op, status: "RUNNING", updatedAt: Date.now() });
    }
    this.emitOperationEvent({
      operationId,
      sequence: Date.now(),
      timestamp: Date.now(),
      eventType: "resumed"
    });
  }

  async cancelOperation(operationId: string): Promise<void> {
    this.#ensureAvailable();
    if (this.#operationManager?.cancelOperation) {
      await this.#operationManager.cancelOperation(operationId);
      return;
    }
    const op = this.#operations.get(operationId);
    if (op) {
      this.#operations.set(operationId, { ...op, status: "CANCELLED", updatedAt: Date.now() });
    }
    this.emitOperationEvent({
      operationId,
      sequence: Date.now(),
      timestamp: Date.now(),
      eventType: "cancelled"
    });
  }

  subscribeOperationEvents(operationId: string, listener: (event: OperationEvent) => void): () => void {
    if (this.#operationManager?.eventBus?.subscribe) {
      return this.#operationManager.eventBus.subscribe(operationId, listener);
    }

    if (this.#transport?.subscribeEvents) {
      return this.#transport.subscribeEvents(operationId, listener);
    }

    let set = this.#operationListeners.get(operationId);
    if (!set) {
      set = new Set();
      this.#operationListeners.set(operationId, set);
    }
    set.add(listener);
    return () => {
      const current = this.#operationListeners.get(operationId);
      if (current) {
        current.delete(listener);
        if (current.size === 0) {
          this.#operationListeners.delete(operationId);
        }
      }
    };
  }

  // --- Source & Draft ---
  async getWorkingDraft(scope: NarrativeScope): Promise<WorkingDraft | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<WorkingDraft | null>("getWorkingDraft", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getWorkingDraft(scope);
  }

  async updateWorkingDraft(input: {
    scope: NarrativeScope;
    title: string;
    content: string;
    authoringState?: AuthoringState;
    expectedDraftVersion: number;
    actor: Actor;
    operationId: string;
  }): Promise<WorkingDraft> {
    this.#ensureAvailable();
    const payload = {
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      chapterId: input.scope.chapterId,
      title: input.title,
      content: input.content,
      authoringState: input.authoringState ?? "IN_PROGRESS",
      expectedDraftVersion: input.expectedDraftVersion,
      actor: input.actor,
      operationId: input.operationId
    };
    if (this.#transport) {
      return this.#transport.invoke<WorkingDraft>("updateWorkingDraft", payload);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    const existing = this.#kernel.getWorkingDraft(input.scope);
    if (!existing) {
      return this.#kernel.createWorkingDraft({
        projectId: input.scope.projectId,
        branchId: input.scope.branchId,
        chapterId: input.scope.chapterId,
        title: input.title,
        content: input.content,
        authoringState: input.authoringState ?? "IN_PROGRESS",
        actor: input.actor,
        operationId: input.operationId
      });
    }
    return this.#kernel.updateWorkingDraft(payload);
  }

  async submitSourceRevision(input: {
    scope: NarrativeScope;
    actor: Actor;
    operationId: string;
    draftVersion?: number;
  }): Promise<SourceRevision> {
    this.#ensureAvailable();
    const payload = {
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      chapterId: input.scope.chapterId,
      actor: input.actor,
      operationId: input.operationId,
      ...(input.draftVersion !== undefined ? { draftVersion: input.draftVersion } : {})
    };
    if (this.#transport) {
      return this.#transport.invoke<SourceRevision>("submitSourceRevision", payload);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.submitSourceRevision(payload);
  }

  async getSourceRevision(id: string): Promise<SourceRevision | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<SourceRevision | null>("getSourceRevision", { id });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getSourceRevision(id);
  }

  async listSourceRevisions(scope: NarrativeScope): Promise<readonly SourceRevision[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly SourceRevision[]>("listSourceRevisions", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.listSourceRevisions(scope);
  }

  // --- Narrative State & Evidence ---
  async getHardState(scope: ProjectBranch): Promise<HardNarrativeState> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<HardNarrativeState>("getHardState", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getHardState(scope);
  }

  async getStateAtBoundary(scope: ProjectBranch, boundary: NarrativeBoundary): Promise<HardNarrativeState> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<HardNarrativeState>("getStateAtBoundary", { scope, boundary });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getStateAtBoundary(scope, boundary);
  }

  async getEvidenceAnchor(id: string): Promise<EvidenceAnchor | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<EvidenceAnchor | null>("getEvidenceAnchor", { id });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getEvidenceAnchor(id);
  }

  async listCanonEvents(narrativeRevisionId: string): Promise<readonly CanonEvent[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly CanonEvent[]>("listCanonEvents", { narrativeRevisionId });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.listCanonEvents(narrativeRevisionId);
  }

  async getActiveNarrativeRevision(scope: ProjectBranch): Promise<ActiveNarrativeRevision | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<ActiveNarrativeRevision | null>("getActiveNarrativeRevision", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getActiveNarrativeRevision(scope);
  }

  async getNarrativeRevision(id: string): Promise<NarrativeRevision | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<NarrativeRevision | null>("getNarrativeRevision", { id });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getNarrativeRevision(id);
  }

  // --- Knowledge & Temporal ---
  async listTemporalEvents(scope: ProjectBranch): Promise<readonly TemporalEvent[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly TemporalEvent[]>("listTemporalEvents", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.listTemporalEvents(scope);
  }

  async getCharacterKnowledge(
    scope: ProjectBranch,
    characterEntityId: string,
    propositionId: string,
    boundary?: { canonRevisionId?: string; boundaryChapterId?: string }
  ): Promise<CharacterKnowledge | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<CharacterKnowledge | null>("getCharacterKnowledge", {
        scope,
        characterEntityId,
        propositionId,
        boundary
      });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getCharacterKnowledge(scope, characterEntityId, propositionId, boundary);
  }

  async listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): Promise<readonly CharacterKnowledge[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly CharacterKnowledge[]>("listCharacterKnowledge", {
        scope,
        characterEntityId
      });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.listCharacterKnowledge(scope, characterEntityId);
  }

  async getReaderKnowledge(
    scope: ProjectBranch,
    propositionId: string,
    boundary?: { canonRevisionId?: string; boundaryChapterId?: string }
  ): Promise<ReaderKnowledge | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<ReaderKnowledge | null>("getReaderKnowledge", {
        scope,
        propositionId,
        boundary
      });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getReaderKnowledge(scope, propositionId, boundary);
  }

  async listReaderKnowledge(scope: ProjectBranch): Promise<readonly ReaderKnowledge[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly ReaderKnowledge[]>("listReaderKnowledge", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.listReaderKnowledge(scope);
  }

  // --- Design & Plan ---
  async getCurrentDesignRevision(scope: ProjectBranch): Promise<DesignRevision | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<DesignRevision | null>("getCurrentDesignRevision", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.design.getCurrentAcceptedDesignRevision(scope);
  }

  async getCurrentPlanRevision(scope: ProjectBranch): Promise<PlanRevision | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<PlanRevision | null>("getCurrentPlanRevision", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.plan.getCurrentAcceptedPlanRevision(scope);
  }

  async getRealizationReport(scope: ProjectBranch, chapterId: string): Promise<RealizationReport | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<RealizationReport | null>("getRealizationReport", { scope, chapterId });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getRealizationReport(scope, chapterId);
  }

  async listPlanDriftReports(scope: ProjectBranch): Promise<readonly PlanDriftReport[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly PlanDriftReport[]>("listPlanDriftReports", scope);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.listPlanDriftReports(scope);
  }

  // --- Context & Explore ---
  async compileContext(input: {
    scope: ProjectBranch;
    profile: ContextProfile;
    boundaryChapterId: string;
    povCharacterEntityId?: string;
  }): Promise<ContextPackage> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<ContextPackage>("compileContext", input);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    const active = this.#kernel.getActiveNarrativeRevision(input.scope);
    const design = this.#kernel.design.getCurrentAcceptedDesignRevision(input.scope);
    const plan = this.#kernel.plan.getCurrentAcceptedPlanRevision(input.scope);
    return this.#kernel.contextCompiler.compile({
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      canonRevisionId: active?.activeRevisionId ?? "",
      designRevisionId: design?.id ?? "",
      planRevisionId: plan?.id ?? "",
      boundaryChapterId: input.boundaryChapterId,
      profile: input.profile,
      ...(input.povCharacterEntityId ? { povCharacterEntityId: input.povCharacterEntityId } : {})
    });
  }

  async explore(input: NarrativeExploreQuery): Promise<NarrativeExploreResult> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<NarrativeExploreResult>("explore", input);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.narrativeExplore.explore(input);
  }

  // --- Compile & Impact Read Surfaces ---
  async previewImpact(proposal: ValidatedChangeSetProposal): Promise<ImpactReport> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<ImpactReport>("previewImpact", proposal);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.previewImpact(proposal);
  }

  async getImpactReport(id: string): Promise<ImpactReport | null> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<ImpactReport | null>("getImpactReport", { id });
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.getImpactReport(id);
  }

  async compilePreview(input: PreviewCompileInput): Promise<any> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<any>("compilePreview", input);
    }
    if (!this.#kernel) throw new Error("No kernel or transport configured");
    return this.#kernel.compilePreview(input);
  }

  // --- Unified Author Review & Acceptance (W3-L04) ---
  #reviewItems = new Map<string, AuthorReviewItem>();
  #resolvedFindings = new Map<string, FindingResolutionInput>();

  #findingKey(reviewItemId: string, findingId: string): string {
    return `${reviewItemId}:${findingId}`;
  }

  addReviewItem(item: AuthorReviewItem): void {
    if (this.#kernel) {
      const serialized = JSON.stringify(item);
      const existing = this.#kernel.workspace.getArtifact(item.id);
      if (existing) {
        if (existing.content !== serialized) {
          throw new NarrativeAuthorityError(
            "IDEMPOTENCY_CONFLICT",
            `Review item ${item.id} already exists with different content`
          );
        }
        if (existing.state !== "ACTIVE") return;
      } else {
        this.#kernel.workspace.createArtifact({
          id: item.id,
          projectId: item.scope.projectId,
          branchId: item.scope.branchId,
          type: "CRITIC_NOTE",
          title: item.title,
          content: serialized,
          actor: item.sourceActor,
          tags: ["review_item", item.type],
          state: "ACTIVE",
          operationId: item.operationId ?? `op-review-${item.id}`
        });
      }
    }
    this.#reviewItems.set(item.id, item);
  }

  async listReviewItems(scope: ProjectBranch): Promise<readonly AuthorReviewItem[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly AuthorReviewItem[]>("listReviewItems", scope);
    }
    const itemsMap = new Map<string, AuthorReviewItem>();

    // Load from persistent SQLite workspace artifacts
    if (this.#kernel) {
      const artifacts = this.#kernel.workspace.listArtifacts(scope, { state: "ACTIVE" });
      for (const art of artifacts) {
        if (art.tags && art.tags.includes("review_item")) {
          let parsed: AuthorReviewItem;
          try {
            parsed = JSON.parse(art.content) as AuthorReviewItem;
          } catch (cause) {
            throw new NarrativeAuthorityError(
              "INVALID_REVIEW_STATE",
              `Review item ${art.id} contains invalid JSON`,
              { cause: cause instanceof Error ? cause.message : String(cause) }
            );
          }
          if (!parsed || parsed.id !== art.id) {
            throw new NarrativeAuthorityError("INVALID_REVIEW_STATE", `Review item ${art.id} has invalid identity`);
          }
          itemsMap.set(parsed.id, parsed);
        }
      }
    }

    // Overlay in-memory review items
    for (const [id, item] of this.#reviewItems.entries()) {
      if (item.scope.projectId === scope.projectId && item.scope.branchId === scope.branchId) {
        if (!itemsMap.has(id)) {
          itemsMap.set(id, item);
        }
      }
    }

    const items = Array.from(itemsMap.values());

    // Attach finding resolutions if any findings were resolved
    for (const item of items) {
      if (item.findings) {
        const updatedFindings = item.findings.map((f) => {
          const res = this.#resolvedFindings.get(this.#findingKey(item.id, f.id)) ?? f.resolution;
          if (res) {
            const key = this.#findingKey(item.id, f.id);
            if (!this.#resolvedFindings.has(key)) {
              this.#resolvedFindings.set(key, res);
            }
            return {
              ...f,
              resolution: res
            };
          }
          return f;
        });
        (item as any).findings = updatedFindings;
      }
    }

    return Object.freeze(items);
  }

  async acceptReviewItem(input: { itemId: string; actor: Actor; operationId: string }): Promise<void> {
    this.#ensureAvailable();
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot accept review proposals or source revisions; human author acceptance required."
      );
    }
    if (this.#transport) {
      await this.#transport.invoke("acceptReviewItem", input);
      return;
    }
    if (!this.#kernel) throw new Error("No kernel configured");

    const artifact = this.#kernel.workspace.getArtifact(input.itemId);
    if (!artifact || !artifact.tags.includes("review_item")) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Review item ${input.itemId} not found`);
    }
    if (artifact.state !== "ACTIVE") {
      throw new NarrativeAuthorityError("INVALID_STATE", `Review item ${input.itemId} is not active`);
    }
    let item: AuthorReviewItem;
    try {
      item = JSON.parse(artifact.content) as AuthorReviewItem;
    } catch (cause) {
      throw new NarrativeAuthorityError("INVALID_REVIEW_STATE", `Review item ${input.itemId} contains invalid JSON`, {
        cause: cause instanceof Error ? cause.message : String(cause)
      });
    }
    if (item.id !== input.itemId || item.scope.projectId !== artifact.projectId || item.scope.branchId !== artifact.branchId) {
      throw new NarrativeAuthorityError("INVALID_REVIEW_STATE", `Review item ${input.itemId} has inconsistent identity or scope`);
    }

    // Direct service entry check: must reject unresolved blocking findings
    const unresolvedBlocking = (item.findings ?? []).filter((f) => {
      if (f.severity !== "BLOCKING") return false;
      const res = this.#resolvedFindings.get(this.#findingKey(item.id, f.id)) ?? f.resolution;
      const evaluation = evaluateFindingResolution(f, res);
      return !evaluation.resolved;
    });

    if (unresolvedBlocking.length > 0 || (item.isBlocking && (!item.findings || item.findings.length === 0))) {
      throw new NarrativeAuthorityError(
        "BLOCKING_FINDINGS_PRESENT",
        `[BLOCKING_FINDINGS_PRESENT] Cannot accept review item ${input.itemId}: has unresolved blocking finding(s)`
      );
    }

    let authorityResultId: string | undefined;
    if (item.type === "DESIGN_PROPOSAL") {
      authorityResultId = this.#kernel.design.acceptDesignProposal({
        proposalId: (item.payload.proposalId as string) ?? item.id,
        actor: input.actor,
        operationId: input.operationId,
        expectedCurrentRevisionId: item.baseRevisionId
      }).id;
    } else if (item.type === "PLAN_PROPOSAL" || item.type === "REPLAN_PROPOSAL") {
      authorityResultId = this.#kernel.plan.acceptPlanProposal({
        proposalId: (item.payload.proposalId as string) ?? item.id,
        actor: input.actor,
        operationId: input.operationId,
        expectedCurrentRevisionId: item.baseRevisionId
      }).id;
    } else if (item.type === "MANUSCRIPT_SOURCE") {
      authorityResultId = this.#kernel.acceptSourceRevision({
        sourceRevisionId: (item.payload?.sourceRevisionId as string) ?? item.baseRevisionId ?? item.id,
        actor: input.actor,
        operationId: input.operationId
      }).id;
    } else if (item.type === "RETCON_PROPOSAL") {
      const payload = item.payload;
      const baseNarrativeRevisionId = typeof payload.baseNarrativeRevisionId === "string"
        ? payload.baseNarrativeRevisionId
        : item.baseRevisionId;
      const initiatingSourceRevisionId = payload.initiatingSourceRevisionId;
      const targetScope = payload.targetScope ?? item.scope.chapterId;
      const previewImpactReportId = payload.previewImpactReportId;
      if (
        !baseNarrativeRevisionId ||
        typeof initiatingSourceRevisionId !== "string" ||
        typeof targetScope !== "string" ||
        (previewImpactReportId !== undefined && previewImpactReportId !== null && typeof previewImpactReportId !== "string")
      ) {
        throw new NarrativeAuthorityError(
          "INVALID_REVIEW_STATE",
          `Retcon review item ${item.id} is missing formal RetconDecision provenance.`
        );
      }
      authorityResultId = this.#kernel.createRetconDecision({
        projectId: item.scope.projectId,
        branchId: item.scope.branchId,
        baseNarrativeRevisionId,
        targetScope,
        rationale: typeof payload.rationale === "string" ? payload.rationale : item.semanticSummary,
        initiatingSourceRevisionId,
        ...(typeof previewImpactReportId === "string" || previewImpactReportId === null ? { previewImpactReportId } : {}),
        actor: input.actor,
        operationId: input.operationId
      }).id;
    } else if (item.type === "CRITIC_FINDING" || item.type === "REVISION_PROPOSAL") {
      // Author accepts proposal/finding without extra kernel mutations
    } else {
      throw new NarrativeAuthorityError(
        "UNSUPPORTED_REVIEW_TYPE",
        `Review item type ${(item as any).type} cannot be accepted automatically.`
      );
    }

    try {
      if (authorityResultId) {
        item = { ...item, payload: { ...item.payload, authorityResultId } };
        this.#kernel.workspace.updateArtifact({
          id: input.itemId,
          content: JSON.stringify(item),
          actor: input.actor,
          operationId: input.operationId
        });
      }
      this.#kernel.workspace.archiveArtifact({
        id: input.itemId,
        actor: input.actor,
        operationId: input.operationId
      });
      if (
        item.operationId &&
        this.#operationManager &&
        this.#operationManager.getOperation(item.operationId)
      ) {
        await this.#operationManager.completeFromReview({
          operationId: item.operationId,
          actor: input.actor,
          decisionOperationId: input.operationId,
          authorityResultId
        });
      }
    } catch (cause) {
      throw new NarrativeAuthorityError(
        "REVIEW_FINALIZATION_FAILED",
        `Authority succeeded but review item ${input.itemId} could not be archived`,
        { authorityResultId, cause: cause instanceof Error ? cause.message : String(cause) }
      );
    }
    this.#reviewItems.delete(input.itemId);
  }

  async rejectReviewItem(input: { itemId: string; actor: Actor; reason: string; operationId?: string }): Promise<void> {
    this.#ensureAvailable();
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot reject review items on behalf of author."
      );
    }
    if (this.#transport) {
      await this.#transport.invoke("rejectReviewItem", input);
      return;
    }

    if (this.#kernel) {
      this.#kernel.workspace.rejectArtifact({
        id: input.itemId,
        reason: input.reason,
        actor: input.actor,
        operationId: input.operationId ?? `op-reject-${input.itemId}`
      });
    }
    this.#reviewItems.delete(input.itemId);
  }



  async resolveFinding(input: FindingResolutionInput): Promise<void> {
    this.#ensureAvailable();
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Only human authors can resolve review findings."
      );
    }
    if (this.#transport) {
      await this.#transport.invoke("resolveFinding", input);
      return;
    }
    if (!this.#kernel) throw new Error("No kernel configured");

    const artifact = this.#kernel.workspace.getArtifact(input.reviewItemId);
    if (!artifact || !artifact.tags.includes("review_item")) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Review item ${input.reviewItemId} not found`);
    }
    if (artifact.state !== "ACTIVE") {
      throw new NarrativeAuthorityError("INVALID_STATE", `Review item ${input.reviewItemId} is not active`);
    }
    if (artifact.projectId !== input.scope.projectId || artifact.branchId !== input.scope.branchId) {
      throw new NarrativeAuthorityError("CROSS_SCOPE", `Review item ${input.reviewItemId} does not belong to the requested scope`);
    }

    let targetItem: AuthorReviewItem;
    try {
      targetItem = JSON.parse(artifact.content) as AuthorReviewItem;
    } catch (cause) {
      throw new NarrativeAuthorityError("INVALID_REVIEW_STATE", `Review item ${input.reviewItemId} contains invalid JSON`, {
        cause: cause instanceof Error ? cause.message : String(cause)
      });
    }
    if (
      targetItem.id !== input.reviewItemId ||
      targetItem.scope.projectId !== input.scope.projectId ||
      targetItem.scope.branchId !== input.scope.branchId
    ) {
      throw new NarrativeAuthorityError("INVALID_REVIEW_STATE", `Review item ${input.reviewItemId} has inconsistent identity or scope`);
    }
    if (targetItem.operationId && targetItem.operationId === input.operationId) {
      throw new NarrativeAuthorityError(
        "INVALID_INPUT",
        "Finding resolution operationId must identify the author decision, not the originating Agent operation"
      );
    }
    if (!targetItem.findings?.some(f => f.id === input.findingId)) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Finding ${input.findingId} not found in review item ${input.reviewItemId}`);
    }

    const updatedItem: AuthorReviewItem = {
      ...targetItem,
      findings: targetItem.findings.map(f => f.id === input.findingId ? { ...f, resolution: input } : f)
    };
    this.#kernel.workspace.updateArtifact({
      id: input.reviewItemId,
      content: JSON.stringify(updatedItem),
      actor: input.actor,
      operationId: input.operationId
    });
    this.#reviewItems.set(input.reviewItemId, updatedItem);
    this.#resolvedFindings.set(this.#findingKey(input.reviewItemId, input.findingId), input);
  }

  async getRevisionHistory(scope: ProjectBranch): Promise<readonly RevisionHistoryItem[]> {
    this.#ensureAvailable();
    if (this.#transport) {
      return this.#transport.invoke<readonly RevisionHistoryItem[]>("getRevisionHistory", scope);
    }
    if (!this.#kernel) throw new Error("No kernel configured");

    const history: RevisionHistoryItem[] = [];

    // 1. Narrative Revisions (Canon) - full lineage traversal
    const activeNarrative = this.#kernel.getActiveNarrativeRevision(scope);
    if (activeNarrative) {
      let currentId: string | null = activeNarrative.activeRevisionId;
      while (currentId) {
        const activeRev = this.#kernel.getNarrativeRevision(currentId);
        if (!activeRev) break;
        history.push({
          revisionId: activeRev.id,
          revisionType: "CANON",
          revisionNumber: activeRev.revisionNumber,
          actor: activeRev.actor,
          provenanceKind: activeRev.actor.kind === "user" ? "HUMAN" : "AGENT",
          provenanceDetail: `Activated at ${new Date(activeRev.activatedAt).toISOString()}`,
          timestamp: activeRev.activatedAt,
          summary: `Canon Revision #${activeRev.revisionNumber}`,
          isActive: activeRev.id === activeNarrative.activeRevisionId
        });
        currentId = activeRev.parentRevisionId;
      }
    }

    // 2. Design Revisions
    const currentDesign = this.#kernel.design.getCurrentAcceptedDesignRevision(scope);
    const designRevs = this.#kernel.listDesignRevisions(scope);
    if (designRevs && designRevs.length > 0) {
      for (const d of designRevs) {
        history.push({
          revisionId: d.id,
          revisionType: "DESIGN",
          revisionNumber: d.revisionNumber,
          actor: d.actor,
          provenanceKind: d.actor.kind === "user" ? "HUMAN" : "AGENT",
          provenanceDetail: `Accepted from operation ${d.operationId}`,
          timestamp: d.createdAt,
          summary: `Design Revision #${d.revisionNumber} (${d.artifacts.length} artifacts)`,
          isActive: currentDesign?.id === d.id
        });
      }
    } else if (currentDesign) {
      history.push({
        revisionId: currentDesign.id,
        revisionType: "DESIGN",
        revisionNumber: currentDesign.revisionNumber,
        actor: currentDesign.actor,
        provenanceKind: currentDesign.actor.kind === "user" ? "HUMAN" : "AGENT",
        provenanceDetail: `Accepted from operation ${currentDesign.operationId}`,
        timestamp: currentDesign.createdAt,
        summary: `Design Revision #${currentDesign.revisionNumber} (${currentDesign.artifacts.length} artifacts)`,
        isActive: true
      });
    }

    // 3. Plan Revisions
    const currentPlan = this.#kernel.plan.getCurrentAcceptedPlanRevision(scope);
    const planRevs = this.#kernel.listPlanRevisions(scope);
    if (planRevs && planRevs.length > 0) {
      for (const p of planRevs) {
        history.push({
          revisionId: p.id,
          revisionType: "PLAN",
          revisionNumber: p.revisionNumber,
          actor: p.actor,
          provenanceKind: p.actor.kind === "user" ? "HUMAN" : "AGENT",
          provenanceDetail: `Accepted from operation ${p.operationId}`,
          timestamp: p.createdAt,
          summary: `Plan Revision #${p.revisionNumber} (${p.plotNodes.length} plot nodes)`,
          isActive: currentPlan?.id === p.id
        });
      }
    } else if (currentPlan) {
      history.push({
        revisionId: currentPlan.id,
        revisionType: "PLAN",
        revisionNumber: currentPlan.revisionNumber,
        actor: currentPlan.actor,
        provenanceKind: currentPlan.actor.kind === "user" ? "HUMAN" : "AGENT",
        provenanceDetail: `Accepted from operation ${currentPlan.operationId}`,
        timestamp: currentPlan.createdAt,
        summary: `Plan Revision #${currentPlan.revisionNumber} (${currentPlan.plotNodes.length} plot nodes)`,
        isActive: true
      });
    }

    // 4. Source Revisions across all project chapters
    try {
      const catalog = this.#kernel.listChapterCatalog(scope);
      const chapterIds = Array.from(new Set(catalog.map((c) => c.chapterId)));
      if (chapterIds.length === 0) chapterIds.push("1");
      const targetChapterId = (scope as any).chapterId;
      if (targetChapterId && !chapterIds.includes(targetChapterId)) {
        chapterIds.push(targetChapterId);
      }
      if (currentPlan?.chapterContracts) {
        for (const ch of currentPlan.chapterContracts) {
          if (!chapterIds.includes(ch.id)) {
            chapterIds.push(ch.id);
          }
        }
      }
      for (const chId of chapterIds) {
        const sourceRevs = this.#kernel.listSourceRevisions({ ...scope, chapterId: chId });
        for (const s of sourceRevs) {
          history.push({
            revisionId: s.id,
            revisionType: "SOURCE",
            revisionNumber: s.versionNumber,
            actor: s.acceptedBy ?? { kind: "user", id: s.origin.source },
            provenanceKind: s.acceptedBy?.kind === "agent" ? "AGENT" : "HUMAN",
            provenanceDetail: `Source Revision for Chapter ${s.chapterId}`,
            timestamp: s.createdAt,
            summary: `Source Revision #${s.versionNumber} for Chapter ${s.chapterId}`,
            isActive: s.isCurrentAccepted
          });
        }
      }
    } catch {
      // ignore
    }

    return Object.freeze(history.sort((a, b) => b.timestamp - a.timestamp));
  }
}

/**
 * Transport adapter implementation that routes invocations to a direct kernel instance.
 * Useful for demonstrating transport swappability without semantic change (Scenario 22).
 */
export class DirectKernelTransport implements StudioTransport {
  #kernel: NarrativeKernel;
  #available = true;

  constructor(kernel: NarrativeKernel) {
    this.#kernel = kernel;
  }

  setAvailable(available: boolean): void {
    this.#available = available;
  }

  async isAvailable(): Promise<boolean> {
    return this.#available;
  }

  async invoke<T>(method: string, params: unknown): Promise<T> {
    if (!this.#available) {
      throw new NarrativeAuthorityError(
        "DAEMON_UNAVAILABLE",
        "Narrative daemon is currently unreachable."
      );
    }
    const p = params as any;
    switch (method) {
      case "getWorkingDraft":
        return this.#kernel.getWorkingDraft(p) as T;
      case "updateWorkingDraft":
        return this.#kernel.updateWorkingDraft(p) as T;
      case "submitSourceRevision":
        return this.#kernel.submitSourceRevision(p) as T;
      case "getSourceRevision":
        return this.#kernel.getSourceRevision(p.id) as T;
      case "listSourceRevisions":
        return this.#kernel.listSourceRevisions(p) as T;
      case "getHardState":
        return this.#kernel.getHardState(p) as T;
      case "getStateAtBoundary":
        return this.#kernel.getStateAtBoundary(p.scope, p.boundary) as T;
      case "getEvidenceAnchor":
        return this.#kernel.getEvidenceAnchor(p.id) as T;
      case "listCanonEvents":
        return this.#kernel.listCanonEvents(p.narrativeRevisionId) as T;
      case "getActiveNarrativeRevision":
        return this.#kernel.getActiveNarrativeRevision(p) as T;
      case "getNarrativeRevision":
        return this.#kernel.getNarrativeRevision(p.id) as T;
      case "listTemporalEvents":
        return this.#kernel.listTemporalEvents(p) as T;
      case "getCharacterKnowledge":
        return this.#kernel.getCharacterKnowledge(p.scope, p.characterEntityId, p.propositionId, p.boundary) as T;
      case "listCharacterKnowledge":
        return this.#kernel.listCharacterKnowledge(p.scope, p.characterEntityId) as T;
      case "getReaderKnowledge":
        return this.#kernel.getReaderKnowledge(p.scope, p.propositionId, p.boundary) as T;
      case "listReaderKnowledge":
        return this.#kernel.listReaderKnowledge(p) as T;
      case "getCurrentDesignRevision":
        return this.#kernel.design.getCurrentAcceptedDesignRevision(p) as T;
      case "getCurrentPlanRevision":
        return this.#kernel.plan.getCurrentAcceptedPlanRevision(p) as T;
      case "getRealizationReport":
        return this.#kernel.getRealizationReport(p.scope, p.chapterId) as T;
      case "listPlanDriftReports":
        return this.#kernel.listPlanDriftReports(p) as T;
      case "compileContext": {
        const active = this.#kernel.getActiveNarrativeRevision(p.scope);
        const design = this.#kernel.design.getCurrentAcceptedDesignRevision(p.scope);
        const plan = this.#kernel.plan.getCurrentAcceptedPlanRevision(p.scope);
        return this.#kernel.contextCompiler.compile({
          projectId: p.scope.projectId,
          branchId: p.scope.branchId,
          canonRevisionId: active?.activeRevisionId ?? "",
          designRevisionId: design?.id ?? "",
          planRevisionId: plan?.id ?? "",
          boundaryChapterId: p.boundaryChapterId,
          profile: p.profile,
          ...(p.povCharacterEntityId ? { povCharacterEntityId: p.povCharacterEntityId } : {})
        }) as unknown as T;
      }
      case "explore":
        return this.#kernel.narrativeExplore.explore(p) as T;
      case "previewImpact":
        return this.#kernel.previewImpact(p) as T;
      case "getImpactReport":
        return this.#kernel.getImpactReport(p.id) as T;
      case "compilePreview":
        return this.#kernel.compilePreview(p) as T;
      default:
        throw new Error(`Unknown transport method: ${method}`);
    }
  }
}

export function createStudioServiceClient(
  optionsOrKernel: StudioServiceClientOptions | NarrativeKernel
): KernelStudioServiceClient {
  return new KernelStudioServiceClient(optionsOrKernel);
}
