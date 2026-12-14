import type {
  AgentRevisionBinding,
  LogicalRole,
  OperationCheckpoint,
  OperationStore
} from "@narrative-os/contracts";

export function computeRevisionFingerprint(binding: AgentRevisionBinding): string {
  const c = binding.canonRevisionId ?? "none";
  const d = binding.designRevisionId ?? "none";
  const p = binding.planRevisionId ?? "none";
  const s = binding.sourceRevisionId ?? "none";
  return `${binding.projectId}:${binding.branchId}:C=${c}:D=${d}:P=${p}:S=${s}`;
}

/**
 * Checkpoint Manager.
 * Persists and restores step-level operation checkpoints without serializing
 * hidden LLM reasoning thoughts (Scenario 6 & 10).
 */
export class CheckpointManager {
  #store: OperationStore;

  constructor(store: OperationStore) {
    this.#store = store;
  }

  createCheckpoint(input: {
    operationId: string;
    stepIndex: number;
    currentRole: LogicalRole;
    boundRevisionFingerprint: string;
    completedEffects?: readonly string[] | undefined;
    artifacts?: readonly string[] | undefined;
    pendingTasks?: readonly string[] | undefined;
    reviewState?: Record<string, unknown> | undefined;
    lastDurableEventSequence?: number | undefined;
  }): OperationCheckpoint {
    const now = Date.now();
    return {
      checkpointId: `chk-${input.operationId}-${input.stepIndex}-${now}`,
      operationId: input.operationId,
      stepIndex: input.stepIndex,
      currentRole: input.currentRole,
      completedToolEffectIds: input.completedEffects ? [...input.completedEffects] : [],
      generatedArtifactIds: input.artifacts ? [...input.artifacts] : [],
      pendingChildTasks: input.pendingTasks ? [...input.pendingTasks] : [],
      pendingReviewState: input.reviewState,
      boundRevisionFingerprint: input.boundRevisionFingerprint,
      lastDurableEventSequence: input.lastDurableEventSequence ?? 0,
      createdAt: now
    };
  }

  saveCheckpointRecord(checkpoint: OperationCheckpoint): void {
    this.#store.saveCheckpoint(checkpoint);
  }

  saveCheckpoint(input: Parameters<CheckpointManager["createCheckpoint"]>[0]): OperationCheckpoint {
    const checkpoint = this.createCheckpoint(input);
    this.saveCheckpointRecord(checkpoint);
    return checkpoint;
  }

  getLatestCheckpoint(operationId: string): OperationCheckpoint | null {
    return this.#store.getLatestCheckpoint(operationId);
  }
}
