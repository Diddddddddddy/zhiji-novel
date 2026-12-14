import type {
  Actor,
  CreateOperationInput,
  DurableOperation,
  LogicalRole,
  OperationCheckpoint,
  OperationEvent,
  OperationEventType,
  OperationStatus,
  OperationStore,
  ProjectBranch,
  RoleOutput
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { NarrativeKernel } from "@narrative-os/kernel";
import { OperationEventBus } from "./event-bus.js";
import { CheckpointManager, computeRevisionFingerprint } from "./checkpoint-manager.js";
import { RevisionGuard, type RevisionValidationResult } from "./revision-guard.js";
import { IdempotentEffectExecutor } from "./idempotent-executor.js";

export interface OperationManagerConfig {
  store: OperationStore;
  kernel: NarrativeKernel;
  eventBus?: OperationEventBus;
  checkpointManager?: CheckpointManager;
  revisionGuard?: RevisionGuard;
  idempotentExecutor?: IdempotentEffectExecutor;
}

const ALLOWED_TRANSITIONS: Record<OperationStatus, readonly OperationStatus[]> = {
  QUEUED: ["RUNNING", "FAILED", "CANCELLED", "STALE"],
  RUNNING: ["PAUSED", "WAITING_FOR_REVIEW", "COMPLETED", "FAILED", "CANCELLED", "STALE"],
  PAUSED: ["RUNNING", "FAILED", "CANCELLED", "STALE"],
  WAITING_FOR_REVIEW: ["RUNNING", "COMPLETED", "CANCELLED", "STALE"],
  STALE: ["CANCELLED"],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: []
};

/**
 * Operation Manager.
 * Orchestrates the full lifecycle of durable, revision-bound Narrative Operations (SPEC-W3-L02).
 * Supports pause, cancel, resume, retry without duplicate side effects, crash recovery,
 * and monitors revision binding drift across the Kernel authority boundary.
 */
export class OperationManager {
  #store: OperationStore;
  #kernel: NarrativeKernel;
  #eventBus: OperationEventBus;
  #checkpointManager: CheckpointManager;
  #revisionGuard: RevisionGuard;
  #idempotentExecutor: IdempotentEffectExecutor;
  #abortControllers = new Map<string, AbortController>();

  constructor(config: OperationManagerConfig) {
    this.#store = config.store;
    this.#kernel = config.kernel;
    this.#eventBus = config.eventBus ?? new OperationEventBus(this.#store);
    this.#checkpointManager = config.checkpointManager ?? new CheckpointManager(this.#store);
    this.#revisionGuard = config.revisionGuard ?? new RevisionGuard(this.#kernel);
    this.#idempotentExecutor = config.idempotentExecutor ?? new IdempotentEffectExecutor(this.#store);
  }

  get store(): OperationStore {
    return this.#store;
  }

  get kernel(): NarrativeKernel {
    return this.#kernel;
  }

  get eventBus(): OperationEventBus {
    return this.#eventBus;
  }

  get checkpointManager(): CheckpointManager {
    return this.#checkpointManager;
  }

  get revisionGuard(): RevisionGuard {
    return this.#revisionGuard;
  }

  get idempotentExecutor(): IdempotentEffectExecutor {
    return this.#idempotentExecutor;
  }

  getOrCreateAbortController(operationId: string): AbortController {
    let controller = this.#abortControllers.get(operationId);
    if (!controller) {
      controller = new AbortController();
      this.#abortControllers.set(operationId, controller);
    }
    return controller;
  }

  getAbortController(operationId: string): AbortController | undefined {
    return this.#abortControllers.get(operationId);
  }

  // --- 1. Operation Creation & Lookup ---
  createOperation(input: CreateOperationInput): DurableOperation {
    const existing = this.#store.getOperationByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      if (
        existing.projectId !== input.projectId ||
        existing.branchId !== input.branchId ||
        existing.role !== input.role ||
        existing.taskType !== input.taskType ||
        existing.taskDescription !== input.taskDescription
      ) {
        throw new NarrativeAuthorityError(
          "IDEMPOTENCY_KEY_COLLISION",
          `Idempotency key '${input.idempotencyKey}' was already used for a different operation request`
        );
      }
      return existing;
    }

    return this.#store.createOperation(input);
  }

  getOperation(operationId: string): DurableOperation | null {
    return this.#store.getOperation(operationId);
  }

  listOperations(
    scope?: ProjectBranch,
    filter?: { status?: OperationStatus; role?: string }
  ): DurableOperation[] {
    return this.#store.listOperations(scope, filter);
  }

  // --- 2. Lifecycle Control: Pause, Resume, Cancel ---
  #transition(
    operationId: string,
    targetStatus: OperationStatus,
    options?: {
      allowedFrom?: readonly OperationStatus[];
      finalOutput?: RoleOutput | undefined;
      failureReason?: string | undefined;
      eventType?: OperationEventType;
      eventPayload?: Record<string, unknown>;
    }
  ): DurableOperation {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    if (op.status === targetStatus) return op;

    const allowed = ALLOWED_TRANSITIONS[op.status].includes(targetStatus);
    const allowedForMethod = !options?.allowedFrom || options.allowedFrom.includes(op.status);
    if (!allowed || !allowedForMethod) {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot transition operation ${operationId} from ${op.status} to ${targetStatus}`
      );
    }

    const updated = this.#store.updateOperationStatus(operationId, targetStatus, {
      finalOutput: options?.finalOutput,
      failureReason: options?.failureReason
    });
    if (options?.eventType) {
      this.#eventBus.publish(operationId, options.eventType, options.eventPayload);
    }
    return updated;
  }

  async pauseOperation(operationId: string): Promise<DurableOperation> {
    const updated = this.#transition(operationId, "PAUSED", {
      allowedFrom: ["RUNNING"],
      eventType: "paused"
    });
    const controller = this.#abortControllers.get(operationId);
    if (controller) {
      controller.abort("Operation paused");
      this.#abortControllers.delete(operationId);
    }
    return updated;
  }

  async startOperation(operationId: string): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    if (op.status !== "QUEUED") {
      if (op.status === "RUNNING") {
        return op;
      }
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot start operation in status ${op.status}; must be QUEUED`
      );
    }

    return this.#transition(operationId, "RUNNING", {
      allowedFrom: ["QUEUED"],
      eventType: "operation_started",
      eventPayload: {
        taskType: op.taskType,
        role: op.role,
        taskDescription: op.taskDescription
      }
    });
  }

  async resumeOperation(operationId: string, chapterId?: string): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    if (op.status === "COMPLETED" || op.status === "CANCELLED" || op.status === "FAILED") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot resume operation in terminal status ${op.status}`
      );
    }

    if (op.status === "WAITING_FOR_REVIEW") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot resume operation in WAITING_FOR_REVIEW status directly; must be resolved via review gate`
      );
    }

    if (op.status !== "PAUSED") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot resume operation in status ${op.status}; must be PAUSED`
      );
    }

    // Check revision staleness before resuming
    const validation = this.#revisionGuard.validateBinding(op, chapterId ?? op.chapterId);
    if (validation.isStale) {
      return this.#transition(operationId, "STALE", {
        allowedFrom: ["PAUSED"],
        failureReason: validation.reason ?? undefined,
        eventType: "stale",
        eventPayload: { reason: validation.reason }
      });
    }

    return this.#transition(operationId, "RUNNING", {
      allowedFrom: ["PAUSED"],
      eventType: "resumed"
    });
  }

  async cancelOperation(operationId: string, reason?: string): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    if (op.status === "COMPLETED" || op.status === "CANCELLED" || op.status === "FAILED") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot cancel operation in terminal status ${op.status}`
      );
    }

    const updated = this.#transition(operationId, "CANCELLED", {
      allowedFrom: ["QUEUED", "RUNNING", "PAUSED", "WAITING_FOR_REVIEW", "STALE"],
      failureReason: reason ?? "User cancelled operation",
      eventType: "cancelled",
      eventPayload: { reason }
    });
    const controller = this.#abortControllers.get(operationId);
    if (controller) {
      controller.abort(reason ?? "Operation cancelled");
      this.#abortControllers.delete(operationId);
    }
    return updated;
  }

  async completeOperation(operationId: string, output?: RoleOutput): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);
    if (op.status === "CANCELLED" || op.status === "FAILED" || op.status === "COMPLETED") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot complete operation in ${op.status} status`
      );
    }

    const updated = this.#transition(operationId, "COMPLETED", {
      allowedFrom: ["RUNNING"],
      finalOutput: output,
      eventType: "completed",
      eventPayload: { outputKind: output?.kind }
    });
    this.#abortControllers.delete(operationId);
    return updated;
  }

  async failOperation(operationId: string, reason: string): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);
    if (op.status === "COMPLETED" || op.status === "CANCELLED") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `Cannot fail operation in ${op.status} status`
      );
    }

    const updated = this.#transition(operationId, "FAILED", {
      allowedFrom: ["QUEUED", "RUNNING", "PAUSED"],
      failureReason: reason,
      eventType: "failed",
      eventPayload: { reason }
    });
    this.#abortControllers.delete(operationId);
    return updated;
  }

  async markOperationStale(operationId: string, reason: string): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    const updated = this.#transition(operationId, "STALE", {
      allowedFrom: ["QUEUED", "RUNNING", "PAUSED", "WAITING_FOR_REVIEW"],
      failureReason: reason,
      eventType: "stale",
      eventPayload: { reason }
    });
    this.#abortControllers.delete(operationId);
    return updated;
  }

  async setWaitingForReview(
    operationId: string,
    pendingReviewState?: Record<string, unknown>
  ): Promise<DurableOperation> {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    if (op.status !== "RUNNING") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot transition operation ${operationId} from ${op.status} to WAITING_FOR_REVIEW`
      );
    }

    const latest = this.#checkpointManager.getLatestCheckpoint(operationId);
    const lastEventSequence = this.#store
      .listOperationEvents(operationId, 0)
      .reduce((max, event) => Math.max(max, event.sequence), latest?.lastDurableEventSequence ?? 0);
    const reviewCheckpoint = this.#checkpointManager.createCheckpoint({
      operationId,
      stepIndex: latest?.stepIndex ?? 0,
      currentRole: latest?.currentRole ?? op.role,
      boundRevisionFingerprint: computeRevisionFingerprint(op.revisionBinding),
      completedEffects: latest?.completedToolEffectIds ?? [],
      artifacts: latest?.generatedArtifactIds ?? [],
      pendingTasks: latest?.pendingChildTasks ?? [],
      reviewState: pendingReviewState ?? undefined,
      lastDurableEventSequence: lastEventSequence
    });

    const updated = this.#store.runInTransaction(() => {
      const waiting = this.#transition(operationId, "WAITING_FOR_REVIEW", {
        allowedFrom: ["RUNNING"]
      });
      this.#checkpointManager.saveCheckpointRecord(reviewCheckpoint);
      return waiting;
    });
    this.#eventBus.publish(operationId, "waiting_for_review", pendingReviewState);

    return updated;
  }

  async resumeFromReview(
    inputOrId: string | { operationId: string; actor: Actor; decisionOperationId?: string },
    maybeActor?: Actor
  ): Promise<DurableOperation> {
    const operationId = typeof inputOrId === "string" ? inputOrId : inputOrId.operationId;
    const actor = typeof inputOrId === "string" ? maybeActor : inputOrId.actor;

    if (!actor || actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        `[PERMISSION_DENIED] Only human author can release a review gate; got ${actor ? actor.kind : "missing actor"}`
      );
    }

    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    if (op.status !== "WAITING_FOR_REVIEW") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot resume from review when operation status is ${op.status}; must be WAITING_FOR_REVIEW`
      );
    }

    return this.#transition(operationId, "RUNNING", {
      allowedFrom: ["WAITING_FOR_REVIEW"],
      eventType: "resumed",
      eventPayload: { fromReview: true, actor }
    });
  }

  /**
   * Records the author decision that closes an operation's review gate.  This
   * is deliberately separate from resumeFromReview(): some workflows continue
   * after review, whereas an accepted proposal has already reached its final
   * authority result and must become terminal without re-running the agent.
   */
  async completeFromReview(input: {
    operationId: string;
    actor: Actor;
    decisionOperationId: string;
    authorityResultId?: string;
  }): Promise<DurableOperation> {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        `[PERMISSION_DENIED] Only human author can complete a review-gated operation; got ${input.actor.kind}`
      );
    }

    return this.#transition(input.operationId, "COMPLETED", {
      allowedFrom: ["WAITING_FOR_REVIEW"],
      eventType: "completed",
      eventPayload: {
        fromReview: true,
        actor: input.actor,
        decisionOperationId: input.decisionOperationId,
        authorityResultId: input.authorityResultId
      }
    });
  }

  // --- 3. Revision Verification & Guard ---
  verifyRevisionBinding(
    operationId: string,
    chapterId?: string
  ): RevisionValidationResult {
    const op = this.getOperation(operationId);
    if (!op) throw new NarrativeAuthorityError("OPERATION_NOT_FOUND", `Operation ${operationId} not found`);

    const result = this.#revisionGuard.validateBinding(op, chapterId ?? op.chapterId);
    if (result.isStale && op.status === "RUNNING") {
      this.#transition(operationId, "STALE", {
        allowedFrom: ["RUNNING"],
        failureReason: result.reason ?? undefined,
        eventType: "stale",
        eventPayload: { reason: result.reason }
      });
    }
    return result;
  }

  // --- 4. Execution wrapper with AbortSignal ---
  createAbortController(operationId: string): AbortSignal {
    const controller = new AbortController();
    this.#abortControllers.set(operationId, controller);
    return controller.signal;
  }

  getAbortSignal(operationId: string): AbortSignal | null {
    return this.#abortControllers.get(operationId)?.signal ?? null;
  }
}
