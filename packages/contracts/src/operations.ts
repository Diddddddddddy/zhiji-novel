import type { ProjectBranch, Actor } from "./index.js";
import type { LogicalRole, RoleOutput, AgentRevisionBinding } from "./agent.js";

export const OPERATION_STATUSES = [
  "QUEUED",
  "RUNNING",
  "PAUSED",
  "WAITING_FOR_REVIEW",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "STALE"
] as const;
export type OperationStatus = (typeof OPERATION_STATUSES)[number];

export const OPERATION_EVENT_TYPES = [
  "operation_started",
  "progress",
  "model_started",
  "model_completed",
  "tool_started",
  "tool_completed",
  "artifact_created",
  "waiting_for_review",
  "paused",
  "resumed",
  "stale",
  "completed",
  "failed",
  "cancelled"
] as const;
export type OperationEventType = (typeof OPERATION_EVENT_TYPES)[number];

export interface OperationEvent {
  readonly operationId: string;
  readonly sequence: number;
  readonly timestamp: number;
  readonly eventType: OperationEventType;
  readonly payload?: Record<string, unknown> | undefined;
  readonly relatedArtifactId?: string | undefined;
  readonly relatedToolName?: string | undefined;
}

export interface OperationCheckpoint {
  readonly checkpointId: string;
  readonly operationId: string;
  readonly stepIndex: number;
  readonly currentRole: LogicalRole;
  readonly completedToolEffectIds: readonly string[];
  readonly generatedArtifactIds: readonly string[];
  readonly pendingChildTasks: readonly string[];
  readonly pendingReviewState?: Record<string, unknown> | undefined;
  readonly boundRevisionFingerprint: string;
  readonly lastDurableEventSequence: number;
  readonly createdAt: number;
}

export interface DurableOperation {
  readonly operationId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly taskType: string;
  readonly role: LogicalRole;
  readonly actor: Actor;
  readonly taskDescription: string;
  readonly parentOperationId?: string | undefined;
  /** Narrative boundary whose accepted source revision is bound to this run. */
  readonly chapterId?: string | undefined;
  readonly childOperationIds?: readonly string[] | undefined;
  readonly revisionBinding: AgentRevisionBinding;
  readonly contextFingerprint?: string | undefined;
  readonly idempotencyKey: string;
  readonly status: OperationStatus;
  readonly finalOutput?: RoleOutput | undefined;
  readonly failureReason?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateOperationInput {
  readonly operationId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly taskType: string;
  readonly role: LogicalRole;
  readonly actor: Actor;
  readonly taskDescription: string;
  readonly parentOperationId?: string;
  readonly chapterId?: string;
  readonly revisionBinding: AgentRevisionBinding;
  readonly contextFingerprint?: string;
  readonly idempotencyKey: string;
}

export interface WorkflowStepDefinition {
  readonly stepId: string;
  readonly role: LogicalRole;
  readonly taskTemplate: string;
  readonly requiresReviewGate?: boolean;
}

export interface WorkflowDefinition {
  readonly workflowType: string;
  readonly name: string;
  readonly steps: readonly WorkflowStepDefinition[];
}

export interface WorkflowState {
  readonly workflowId: string;
  readonly workflowType: string;
  readonly currentStepIndex: number;
  readonly currentStepId: string;
  readonly status: OperationStatus;
  readonly stepOperationIds: readonly string[];
  readonly generatedArtifactIds: readonly string[];
  readonly waitingForReviewGate: boolean;
}

export interface IdempotentSideEffectRecord<T = unknown> {
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly toolName: string;
  readonly requestJson?: string | undefined;
  readonly artifactId?: string | undefined;
  readonly status: "RUNNING" | "COMMITTED" | "FAILED";
  readonly result: T;
  readonly createdAt: number;
}

export interface OperationStore {
  runInTransaction<T>(work: () => T): T;
  createOperation(input: CreateOperationInput): DurableOperation;
  getOperation(operationId: string): DurableOperation | null;
  getOperationByIdempotencyKey(key: string): DurableOperation | null;
  updateOperationStatus(
    operationId: string,
    status: OperationStatus,
    options?: { finalOutput?: RoleOutput | undefined; failureReason?: string | undefined }
  ): DurableOperation;
  listOperations(scope?: ProjectBranch, filter?: { status?: OperationStatus; role?: string }): DurableOperation[];
  appendOperationEvent(event: OperationEvent): void;
  listOperationEvents(operationId: string, afterSequence?: number): OperationEvent[];
  saveCheckpoint(checkpoint: OperationCheckpoint): void;
  getLatestCheckpoint(operationId: string): OperationCheckpoint | null;
  recordIdempotentSideEffect(
    key: string,
    operationId: string,
    toolName: string,
    result: unknown,
    options?: { requestJson?: string; artifactId?: string; status?: "RUNNING" | "COMMITTED" | "FAILED" }
  ): void;
  getIdempotentSideEffect<T = unknown>(key: string): T | null;
  getIdempotentSideEffectRecord<T = unknown>(key: string): IdempotentSideEffectRecord<T> | null;
  listIdempotentSideEffects(operationId: string): readonly IdempotentSideEffectRecord[];
}
