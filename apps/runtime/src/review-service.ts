import type {
  Actor,
  AuthorReviewItem,
  FindingResolutionInput,
  ProjectBranch,
  ReviewDecisionRecord,
  ReviewDecisionStatus,
  ReviewFinding,
  ReviewItemRecord,
  ReviewItemType,
  ReviewStore,
  ResolutionKind
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { NarrativeKernel } from "@narrative-os/kernel";
import type { OperationManager, WorkflowEngine } from "@narrative-os/agent-adapter";
import type { AuthoringService } from "./authoring-service.js";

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
): { resolved: boolean; reason?: string } {
  if (!resolution) {
    return { resolved: false, reason: "No resolution provided" };
  }

  const resType =
    resolution.resolutionType ??
    (resolution.kind === "ACCEPTED_AS_EXCEPTION" ? "AUTHOR_DECISION" : resolution.kind);

  if (resType === "DEFER_DECISION" || resType === "DEFER") {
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

  return { resolved: true };
}

export interface ReviewServiceOptions {
  kernel: NarrativeKernel;
  reviewStore: ReviewStore;
  manager: OperationManager;
  authoringService?: AuthoringService | undefined;
  workflowEngine?: WorkflowEngine | undefined;
}

export class ReviewService {
  #kernel: NarrativeKernel;
  #store: ReviewStore;
  #manager: OperationManager;
  #authoringService?: AuthoringService | undefined;
  #workflowEngine?: WorkflowEngine | undefined;

  constructor(options: ReviewServiceOptions) {
    this.#kernel = options.kernel;
    this.#store = options.reviewStore;
    this.#manager = options.manager;
    this.#authoringService = options.authoringService;
    this.#workflowEngine = options.workflowEngine;
  }

  get store(): ReviewStore {
    return this.#store;
  }

  registerReviewItem(item: AuthorReviewItem | ReviewItemRecord): ReviewItemRecord {
    const now = Date.now();
    const record: ReviewItemRecord = {
      id: item.id,
      type: item.type,
      targetId: (item as any).targetId ?? String(item.payload?.proposalId ?? item.payload?.sourceRevisionId ?? item.id),
      scope: item.scope,
      baseRevisionId: item.baseRevisionId ?? null,
      operationId: item.operationId,
      sourceActor: item.sourceActor,
      sourceRole: item.sourceRole,
      title: item.title,
      semanticSummary: item.semanticSummary,
      isBlocking: item.isBlocking,
      availableActions: item.availableActions,
      findings: item.findings,
      payload: item.payload,
      status: (item as any).status ?? "PENDING",
      createdAt: (item as any).createdAt ?? now,
      updatedAt: now
    };

    this.#store.createReviewItem(record);

    // Maintain workspace artifact for backward-compatibility
    try {
      const existing = this.#kernel.workspace.getArtifact(item.id);
      if (!existing) {
        this.#kernel.workspace.createArtifact({
          id: item.id,
          projectId: item.scope.projectId,
          branchId: item.scope.branchId,
          type: "CRITIC_NOTE",
          title: item.title,
          content: JSON.stringify(record),
          actor: item.sourceActor,
          tags: ["review_item", item.type],
          state: record.status === "ACCEPTED" ? "ARCHIVED" : record.status === "REJECTED" ? "REJECTED" : "ACTIVE",
          operationId: item.operationId ?? `op-review-${item.id}`
        });
      }
    } catch {
      // ignore workspace artifact duplication
    }

    return record;
  }

  listReviewItems(scope: ProjectBranch): readonly AuthorReviewItem[] {
    const records = this.#store.listReviewItems(scope, { status: "PENDING" });
    // Direct Authority commands can complete after the review row was written.
    // Reconcile from durable Authority on read, including after a process crash.
    return records.filter((record) => {
      const accepted = record.type === "DESIGN_PROPOSAL"
        ? this.#kernel.getDesignProposal(record.targetId)?.status === "ACCEPTED"
        : record.type === "PLAN_PROPOSAL"
          ? this.#kernel.getPlanProposal(record.targetId)?.status === "ACCEPTED"
          : record.type === "MANUSCRIPT_SOURCE"
            ? this.#kernel.getReadBoundary().getSourceRevision(record.targetId)?.state === "ACCEPTED"
            : false;
      if (accepted) this.#store.updateReviewItemStatus(record.id, "ACCEPTED", Date.now());
      return !accepted;
    }).map((record) => this.#recordToAuthorItem(record));
  }

  getReviewItem(id: string): ReviewItemRecord | null {
    return this.#store.getReviewItem(id);
  }

  async acceptReviewItem(input: {
    itemId: string;
    actor: Actor;
    decisionOperationId?: string | undefined;
  }): Promise<{
    authorityResultId?: string | undefined;
    decisionId: string;
    status: ReviewDecisionStatus;
    alreadyFinalized?: boolean | undefined;
  }> {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot accept review proposals or source revisions; human author acceptance required."
      );
    }

    const decisionId = input.decisionOperationId ?? `dec-${input.itemId}`;

    // 1. Idempotency and crash-recovery check
    const existingDecision = this.#store.getDecision(decisionId);
    if (existingDecision && existingDecision.status === "FINALIZED") {
      return {
        authorityResultId: existingDecision.authorityResultId,
        decisionId,
        status: "FINALIZED",
        alreadyFinalized: true
      };
    }

    const item = this.#store.getReviewItem(input.itemId);
    if (!item) {
      // Check workspace fallback
      const artifact = this.#kernel.workspace.getArtifact(input.itemId);
      if (!artifact || !artifact.tags.includes("review_item")) {
        throw new NarrativeAuthorityError("NOT_FOUND", `Review item ${input.itemId} not found`);
      }
      return this.#acceptFromArtifact(artifact, input.actor, decisionId);
    }

    if (item.status === "ACCEPTED" && (!existingDecision || existingDecision.status === "FINALIZED")) {
      return {
        authorityResultId: existingDecision?.authorityResultId,
        decisionId,
        status: "FINALIZED",
        alreadyFinalized: true
      };
    }

    // 2. Validate blocking findings
    if (item.isBlocking) {
      const unresolvedBlocking = (item.findings ?? []).filter((f) => {
        if (f.severity !== "BLOCKING") return false;
        const evaluation = evaluateFindingResolution(f, f.resolution);
        return !evaluation.resolved;
      });

      if (unresolvedBlocking.length > 0 || !item.findings || item.findings.length === 0) {
        throw new NarrativeAuthorityError(
          "BLOCKING_FINDINGS_PRESENT",
          `[BLOCKING_FINDINGS_PRESENT] Cannot accept review item ${input.itemId}: has unresolved blocking finding(s)`
        );
      }
    }

    // 3. Record decision lifecycle: RECEIVED -> APPLYING
    if (!existingDecision) {
      this.#store.recordDecision({
        id: decisionId,
        reviewItemId: item.id,
        actor: input.actor,
        action: "ACCEPT",
        status: "RECEIVED",
        operationId: input.decisionOperationId,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
    }

    this.#store.updateDecision(decisionId, { status: "APPLYING", updatedAt: Date.now() });

    // 4. Route Authority execution to Kernel (if not already applied in pre-crash attempt)
    let authorityResultId = existingDecision?.authorityResultId;

    if (existingDecision?.status !== "APPLIED" || !authorityResultId) {
      authorityResultId = await this.#executeAuthorityAction(item, input.actor, decisionId);

      this.#store.updateDecision(decisionId, {
        status: "APPLIED",
        authorityResultId,
        updatedAt: Date.now()
      });
    }

    // 5. Finalize Review Item and linked durable operations
    this.#store.updateReviewItemStatus(item.id, "ACCEPTED", Date.now());

    if (item.operationId) {
      if (this.#workflowEngine && this.#workflowEngine.getWorkflowState(item.operationId)) {
        try {
          await this.#workflowEngine.resolveReviewGate(item.operationId, input.actor, "ACCEPT");
        } catch {
          // If continuation handler needed or already handled
        }
      } else {
        const op = this.#manager.getOperation(item.operationId);
        if (op && op.status === "WAITING_FOR_REVIEW") {
          await this.#manager.completeFromReview({
            operationId: item.operationId,
            actor: input.actor,
            decisionOperationId: decisionId,
            authorityResultId
          });
        }
      }
    }

    // Archive workspace artifact if present
    try {
      this.#kernel.workspace.archiveArtifact({
        id: item.id,
        actor: input.actor,
        operationId: decisionId
      });
    } catch {
      // ignore
    }

    this.#store.updateDecision(decisionId, { status: "FINALIZED", updatedAt: Date.now() });

    return {
      authorityResultId,
      decisionId,
      status: "FINALIZED"
    };
  }

  async rejectReviewItem(input: {
    itemId: string;
    actor: Actor;
    reason: string;
    decisionOperationId?: string | undefined;
  }): Promise<{ decisionId: string; status: ReviewDecisionStatus }> {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot reject review items on behalf of author."
      );
    }

    const decisionId = input.decisionOperationId ?? `dec-rej-${input.itemId}`;

    const item = this.#store.getReviewItem(input.itemId);
    if (!item) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Review item ${input.itemId} not found`);
    }

    this.#store.recordDecision({
      id: decisionId,
      reviewItemId: item.id,
      actor: input.actor,
      action: "REJECT",
      status: "REJECTED",
      reason: input.reason,
      operationId: input.decisionOperationId,
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    this.#store.updateReviewItemStatus(item.id, "REJECTED", Date.now());

    if (item.operationId) {
      if (this.#workflowEngine && this.#workflowEngine.getWorkflowState(item.operationId)) {
        await this.#workflowEngine.resolveReviewGate(item.operationId, input.actor, "REJECT", input.reason);
      } else {
        const op = this.#manager.getOperation(item.operationId);
        if (op && op.status === "WAITING_FOR_REVIEW") {
          await this.#manager.cancelOperation(item.operationId, input.reason);
        }
      }
    }

    try {
      this.#kernel.workspace.rejectArtifact({
        id: item.id,
        reason: input.reason,
        actor: input.actor,
        operationId: decisionId
      });
    } catch {
      // ignore
    }

    return { decisionId, status: "REJECTED" };
  }

  async resolveFinding(input: FindingResolutionInput): Promise<void> {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Only human authors can resolve review findings."
      );
    }

    const item = this.#store.getReviewItem(input.reviewItemId);
    if (!item) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Review item ${input.reviewItemId} not found`);
    }

    if (item.scope.projectId !== input.scope.projectId || item.scope.branchId !== input.scope.branchId) {
      throw new NarrativeAuthorityError("CROSS_SCOPE", `Review item does not belong to scope`);
    }

    const finding = item.findings?.find((f) => f.id === input.findingId);
    if (!finding) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Finding ${input.findingId} not found in item ${input.reviewItemId}`);
    }

    const kind: ResolutionKind =
      (input as any).kind ??
      (input.resolutionType === "RETCON"
        ? "RETCON_INTENTIONAL_CHANGE"
        : input.resolutionType === "DEFER_DECISION"
        ? "DEFER"
        : "AUTHOR_DECISION");

    // Record decision in Kernel if targeting compiler candidate material
    if (item.type === "COMPILER_FINDING" || item.payload?.bundleId) {
      try {
        this.#kernel.createFindingDecision({
          findingId: input.findingId,
          bundleId: (item.payload?.bundleId as string) ?? item.id,
          proposalId: (item.payload?.proposalId as string) ?? item.id,
          sourceRevisionId: (item.payload?.sourceRevisionId as string) ?? "",
          kind,
          detail: input.note ?? "Resolved by author",
          operationId: input.operationId,
          actor: input.actor
        });
      } catch {
        // Non-compiler finding; author resolution tracked in store
      }
    }

    // Update finding in store
    const updatedFindings = (item.findings ?? []).map((f) =>
      f.id === input.findingId ? { ...f, resolution: input } : f
    );
    this.#store.updateReviewItemFindings?.(item.id, updatedFindings, Date.now());

    // Update workspace artifact
    try {
      this.#kernel.workspace.updateArtifact({
        id: item.id,
        content: JSON.stringify({ ...item, findings: updatedFindings }),
        actor: input.actor,
        operationId: input.operationId
      });
    } catch {
      // ignore
    }
  }

  async #executeAuthorityAction(
    item: ReviewItemRecord,
    actor: Actor,
    decisionId: string
  ): Promise<string> {
    const payload = item.payload;

    switch (item.type) {
      case "WORKSPACE_PROMOTION": {
        const targetDomain = (payload.targetDomain as "DESIGN" | "PLAN") ?? "DESIGN";
        const artifactId = (payload.artifactId as string) ?? item.targetId;
        const promo = this.#kernel.promotion.proposePromotion({
          projectId: item.scope.projectId,
          branchId: item.scope.branchId,
          sourceArtifactIds: [artifactId],
          targetDomain,
          proposedPayload: payload.proposedPayload ?? {},
          actor,
          operationId: decisionId
        });
        if (targetDomain === "DESIGN") {
          const res = this.#kernel.design.acceptDesignProposal({
            proposalId: promo.id,
            actor,
            operationId: decisionId,
            expectedCurrentRevisionId: item.baseRevisionId ?? null
          });
          return res.id;
        } else {
          const res = this.#kernel.plan.acceptPlanProposal({
            proposalId: promo.id,
            actor,
            operationId: decisionId,
            expectedCurrentRevisionId: item.baseRevisionId ?? null
          });
          return res.id;
        }
      }

      case "PLAN_ALTERNATIVE_PROMOTION": {
        const proposalId = (payload.proposalId as string) ?? item.targetId;
        const alternativeId = payload.alternativeId as string;
        let targetProposalId = proposalId;
        if (alternativeId) {
          const prop = this.#kernel.plan.promoteAlternative(
            item.scope,
            alternativeId,
            actor,
            decisionId
          );
          targetProposalId = prop.id;
        }
        const res = this.#kernel.plan.acceptPlanProposal({
          proposalId: targetProposalId,
          actor,
          operationId: decisionId,
          expectedCurrentRevisionId: item.baseRevisionId ?? null
        });
        return res.id;
      }

      case "DESIGN_PROPOSAL": {
        const proposalId = (payload.proposalId as string) ?? item.targetId;
        const res = this.#kernel.design.acceptDesignProposal({
          proposalId,
          actor,
          operationId: decisionId,
          expectedCurrentRevisionId: item.baseRevisionId ?? null
        });
        return res.id;
      }

      case "PLAN_PROPOSAL":
      case "REPLAN_PROPOSAL": {
        const proposalId = (payload.proposalId as string) ?? item.targetId;
        const res = this.#kernel.plan.acceptPlanProposal({
          proposalId,
          actor,
          operationId: decisionId,
          expectedCurrentRevisionId: item.baseRevisionId ?? null
        });
        return res.id;
      }

      case "MANUSCRIPT_SOURCE": {
        const sourceRevisionId = (payload.sourceRevisionId as string) ?? item.targetId;
        const chapterId = item.scope.chapterId ?? (payload.chapterId as string);
        if (!chapterId) {
          throw new NarrativeAuthorityError(
            "INVALID_REVIEW_SCOPE",
            "Manuscript source review item must specify a chapterId"
          );
        }
        if (this.#authoringService) {
          const res = await this.#authoringService.acceptSourceAndCompile({
            scope: {
              projectId: item.scope.projectId,
              branchId: item.scope.branchId,
              chapterId
            },
            sourceRevisionId,
            actor,
            autoActivate: true,
            ...((payload.semanticAnalysisRunId && payload.semanticInterpretationVersion) ? {
              semanticAnalysisRunId: payload.semanticAnalysisRunId as string,
              semanticInterpretationVersion: payload.semanticInterpretationVersion as string
            } : {})
          });
          return res.acceptedSourceRevision.id;
        }
        const res = this.#kernel.acceptSourceRevision({
          sourceRevisionId,
          actor,
          operationId: decisionId
        });
        return res.id;
      }

      case "COMPILER_FINDING": {
        const findingId = (payload.findingId as string) ?? item.targetId;
        const res = this.#kernel.createFindingDecision({
          findingId,
          bundleId: (payload.bundleId as string) ?? item.id,
          proposalId: (payload.proposalId as string) ?? item.id,
          sourceRevisionId: (payload.sourceRevisionId as string) ?? "",
          kind: (payload.kind as any) ?? "AUTHOR_DECISION",
          detail: (payload.detail as string) ?? item.semanticSummary,
          operationId: decisionId,
          actor
        });
        return res.id;
      }

      case "RETCON_PROPOSAL": {
        const baseNarrativeRevisionId =
          typeof payload.baseNarrativeRevisionId === "string"
            ? payload.baseNarrativeRevisionId
            : item.baseRevisionId;
        const initiatingSourceRevisionId = payload.initiatingSourceRevisionId as string;
        const targetScope = (payload.targetScope as string) ?? item.scope.chapterId;
        const previewImpactReportId = payload.previewImpactReportId as string | undefined;

        if (!baseNarrativeRevisionId || typeof initiatingSourceRevisionId !== "string" || typeof targetScope !== "string") {
          throw new NarrativeAuthorityError(
            "INVALID_REVIEW_STATE",
            `Retcon review item ${item.id} is missing formal RetconDecision provenance.`
          );
        }

        const res = this.#kernel.createRetconDecision({
          projectId: item.scope.projectId,
          branchId: item.scope.branchId,
          baseNarrativeRevisionId,
          targetScope,
          rationale: typeof payload.rationale === "string" ? payload.rationale : item.semanticSummary,
          initiatingSourceRevisionId,
          ...(previewImpactReportId ? { previewImpactReportId } : {}),
          actor,
          operationId: decisionId
        });
        return res.id;
      }

      case "RESTORATION": {
        const restoreFromRevisionId = (payload.restoreFromRevisionId as string) ?? item.targetId;
        const currentRevisionId = (payload.currentRevisionId as string) ?? item.baseRevisionId ?? "";
        const newSourceRevisionId = (payload.newSourceRevisionId as string) ?? (payload.sourceRevisionId as string) ?? "";
        const res = this.#kernel.createRestorationDecision({
          projectId: item.scope.projectId,
          branchId: item.scope.branchId,
          restoreFromRevisionId,
          currentRevisionId,
          newSourceRevisionId,
          rationale: (payload.rationale as string) ?? item.semanticSummary,
          actor,
          operationId: decisionId
        });
        return res.id;
      }

      case "CRITIC_FINDING":
      case "IMPACT_FINDING":
      case "REVISION_PROPOSAL":
      default:
        return item.id;
    }
  }

  async #acceptFromArtifact(
    artifact: any,
    actor: Actor,
    decisionId: string
  ): Promise<{ authorityResultId?: string | undefined; decisionId: string; status: ReviewDecisionStatus }> {
    let parsed: AuthorReviewItem;
    try {
      parsed = JSON.parse(artifact.content) as AuthorReviewItem;
    } catch (cause) {
      throw new NarrativeAuthorityError("INVALID_REVIEW_STATE", `Artifact contains invalid JSON`, {
        cause: cause instanceof Error ? cause.message : String(cause)
      });
    }

    const registered = this.registerReviewItem(parsed);
    return this.acceptReviewItem({ itemId: registered.id, actor, decisionOperationId: decisionId });
  }

  #recordToAuthorItem(r: ReviewItemRecord): AuthorReviewItem {
    return {
      id: r.id,
      type: r.type,
      operationId: r.operationId,
      sourceActor: r.sourceActor,
      sourceRole: r.sourceRole,
      scope: r.scope,
      baseRevisionId: r.baseRevisionId,
      title: r.title,
      semanticSummary: r.semanticSummary,
      isBlocking: r.isBlocking,
      findings: r.findings,
      availableActions: r.availableActions,
      payload: r.payload,
      createdAt: r.createdAt
    };
  }
}
