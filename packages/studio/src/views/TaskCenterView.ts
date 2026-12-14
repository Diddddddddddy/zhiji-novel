import type { TaskCenterStore } from "../stores/task-center-store.js";
import type { DurableOperation, LogicalRole, OperationEvent, OperationStatus } from "@narrative-os/contracts";

export interface OperationCardViewModel {
  readonly operationId: string;
  readonly role: LogicalRole;
  readonly status: OperationStatus;
  readonly taskDescription: string;
  readonly canPause: boolean;
  readonly canResume: boolean;
  readonly canCancel: boolean;
  readonly eventCount: number;
  readonly artifactCount: number;
}

export interface TaskCenterViewModel {
  readonly operations: readonly OperationCardViewModel[];
  readonly selectedOperation: DurableOperation | null;
  readonly selectedEvents: readonly OperationEvent[];
  readonly generatedArtifactIds: readonly string[];
}

/**
 * Task Center View Presenter.
 * Exposes monitoring and control surface for background Agent operations.
 */
export class TaskCenterView {
  #store: TaskCenterStore;

  constructor(store: TaskCenterStore) {
    this.#store = store;
  }

  getViewModel(): TaskCenterViewModel {
    const state = this.#store.state;
    const cards: OperationCardViewModel[] = [];

    for (const op of state.operations.values()) {
      const events = state.operationEvents.get(op.operationId) ?? [];
      const artifacts = this.#store.getGeneratedArtifactIds(op.operationId);

      cards.push({
        operationId: op.operationId,
        role: op.role,
        status: op.status,
        taskDescription: op.taskDescription,
        canPause: op.status === "RUNNING",
        canResume: op.status === "PAUSED",
        canCancel: op.status === "RUNNING" || op.status === "PAUSED" || op.status === "QUEUED",
        eventCount: events.length,
        artifactCount: artifacts.length
      });
    }

    const selectedOp = state.selectedOperationId ? this.#store.getOperation(state.selectedOperationId) : null;
    const selectedEvents = state.selectedOperationId ? this.#store.getEvents(state.selectedOperationId) : [];
    const generatedArtifactIds = state.selectedOperationId
      ? this.#store.getGeneratedArtifactIds(state.selectedOperationId)
      : [];

    return Object.freeze({
      operations: Object.freeze(cards),
      selectedOperation: selectedOp,
      selectedEvents: Object.freeze(selectedEvents),
      generatedArtifactIds: Object.freeze(generatedArtifactIds)
    });
  }

  getActiveTasks(): readonly OperationCardViewModel[] {
    return this.getViewModel().operations;
  }

  async pause(operationId: string): Promise<void> {
    await this.#store.pause(operationId);
  }

  async resume(operationId: string): Promise<void> {
    await this.#store.resume(operationId);
  }

  async cancel(operationId: string): Promise<void> {
    await this.#store.cancel(operationId);
  }
}
