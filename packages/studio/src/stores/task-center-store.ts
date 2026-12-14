import type {
  DurableOperation,
  LogicalRole,
  OperationEvent,
  OperationStatus,
  ProjectBranch,
  StudioServiceClient
} from "@narrative-os/contracts";

export interface TaskCenterStoreState {
  operations: Map<string, DurableOperation>;
  operationEvents: Map<string, OperationEvent[]>;
  selectedOperationId: string | null;
  statusFilter: OperationStatus | null;
  roleFilter: LogicalRole | null;
  isLoading: boolean;
  errorMessage: string | null;
}

/**
 * Task Center Store for monitoring and controlling long-running Agent operations.
 * Subscribes to real-time events, tracks statuses, artifact links, and exposes pause/resume/cancel controls.
 */
export class TaskCenterStore {
  #client: StudioServiceClient;
  #state: TaskCenterStoreState;
  #listeners = new Set<(state: TaskCenterStoreState) => void>();
  #subscriptions = new Map<string, () => void>();
  #currentScope: ProjectBranch | null = null;

  constructor(client: StudioServiceClient) {
    this.#client = client;
    this.#state = {
      operations: new Map(),
      operationEvents: new Map(),
      selectedOperationId: null,
      statusFilter: null,
      roleFilter: null,
      isLoading: false,
      errorMessage: null
    };
  }

  get state(): Readonly<TaskCenterStoreState> {
    return this.#state;
  }

  subscribe(listener: (state: TaskCenterStoreState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener(this.#state);
    }
  }

  async init(scope?: ProjectBranch): Promise<void> {
    if (scope) {
      if (!this.#currentScope || this.#currentScope.projectId !== scope.projectId || this.#currentScope.branchId !== scope.branchId) {
        for (const unsub of this.#subscriptions.values()) {
          try { unsub(); } catch {}
        }
        this.#subscriptions.clear();
        this.#state.operations.clear();
        this.#state.operationEvents.clear();
        this.#state.selectedOperationId = null;
      }
      this.#currentScope = scope;
    }
    return this.loadOperations();
  }

  async loadOperations(filter?: { status?: OperationStatus; role?: LogicalRole }): Promise<void> {
    if (!this.#client.listOperations) return;
    this.#state.isLoading = true;
    this.#state.errorMessage = null;
    this.#state.statusFilter = filter?.status ?? null;
    this.#state.roleFilter = filter?.role ?? null;
    this.#notify();

    try {
      const queryFilter: { status?: OperationStatus; role?: LogicalRole; scope?: ProjectBranch } = {};
      if (filter?.status !== undefined) queryFilter.status = filter.status;
      if (filter?.role !== undefined) queryFilter.role = filter.role;
      if (this.#currentScope) queryFilter.scope = this.#currentScope;
      const ops = await this.#client.listOperations(queryFilter);

      // Verify scope hasn't changed while request was in-flight
      if (this.#currentScope && queryFilter.scope) {
        if (this.#currentScope.projectId !== queryFilter.scope.projectId || this.#currentScope.branchId !== queryFilter.scope.branchId) {
          return;
        }
      }

      const newOps = new Map<string, DurableOperation>();
      const currentOpIds = new Set<string>();

      for (const op of ops) {
        newOps.set(op.operationId, op);
        currentOpIds.add(op.operationId);
        if (!this.#subscriptions.has(op.operationId)) {
          this.subscribeToOperation(op.operationId);
        }
      }

      // Clean up subscriptions for operations no longer in view
      for (const [subOpId, unsub] of this.#subscriptions.entries()) {
        if (!currentOpIds.has(subOpId)) {
          try { unsub(); } catch {}
          this.#subscriptions.delete(subOpId);
        }
      }

      this.#state.operations = newOps;
      this.#state.isLoading = false;
    } catch (err: unknown) {
      this.#state.isLoading = false;
      this.#state.errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.#notify();
  }

  selectOperation(operationId: string | null): void {
    this.#state.selectedOperationId = operationId;
    if (operationId && !this.#subscriptions.has(operationId)) {
      this.subscribeToOperation(operationId);
    }
    this.#notify();
  }

  subscribeToOperation(operationId: string): void {
    if (!this.#client.subscribeOperationEvents) return;
    if (this.#subscriptions.has(operationId)) return;

    const unsubscribe = this.#client.subscribeOperationEvents(operationId, (event) => {
      let events = this.#state.operationEvents.get(operationId);
      if (!events) {
        events = [];
        this.#state.operationEvents.set(operationId, events);
      }
      events.push(event);

      // Update operation status in state if event alters status
      const existing = this.#state.operations.get(operationId);
      if (existing) {
        let updatedStatus: OperationStatus = existing.status;
        if (event.eventType === "paused") updatedStatus = "PAUSED";
        else if (event.eventType === "resumed") updatedStatus = "RUNNING";
        else if (event.eventType === "cancelled") updatedStatus = "CANCELLED";
        else if (event.eventType === "completed") updatedStatus = "COMPLETED";
        else if (event.eventType === "failed") updatedStatus = "FAILED";
        else if (event.eventType === "waiting_for_review") updatedStatus = "WAITING_FOR_REVIEW";
        else if (event.eventType === "stale") updatedStatus = "STALE";

        this.#state.operations.set(operationId, {
          ...existing,
          status: updatedStatus,
          updatedAt: event.timestamp
        });
      }
      this.#notify();
    });

    this.#subscriptions.set(operationId, unsubscribe);
  }

  async pause(operationId: string): Promise<void> {
    if (!this.#client.pauseOperation) throw new Error("pauseOperation not supported");
    await this.#client.pauseOperation(operationId);
    if (this.#client.getOperation) {
      const realOp = await this.#client.getOperation(operationId);
      if (realOp) {
        this.#state.operations.set(operationId, realOp);
        this.#notify();
        return;
      }
    }
    const op = this.#state.operations.get(operationId);
    if (op) {
      this.#state.operations.set(operationId, { ...op, status: "PAUSED", updatedAt: Date.now() });
      this.#notify();
    }
  }

  async resume(operationId: string): Promise<void> {
    if (!this.#client.resumeOperation) throw new Error("resumeOperation not supported");
    await this.#client.resumeOperation(operationId);
    if (this.#client.getOperation) {
      const realOp = await this.#client.getOperation(operationId);
      if (realOp) {
        this.#state.operations.set(operationId, realOp);
        this.#notify();
        return;
      }
    }
    const op = this.#state.operations.get(operationId);
    if (op) {
      this.#state.operations.set(operationId, { ...op, status: "RUNNING", updatedAt: Date.now() });
      this.#notify();
    }
  }

  async cancel(operationId: string): Promise<void> {
    if (!this.#client.cancelOperation) throw new Error("cancelOperation not supported");
    await this.#client.cancelOperation(operationId);
    if (this.#client.getOperation) {
      const realOp = await this.#client.getOperation(operationId);
      if (realOp) {
        this.#state.operations.set(operationId, realOp);
        this.#notify();
        return;
      }
    }
    const op = this.#state.operations.get(operationId);
    if (op) {
      this.#state.operations.set(operationId, { ...op, status: "CANCELLED", updatedAt: Date.now() });
      this.#notify();
    }
  }

  getOperation(operationId: string): DurableOperation | null {
    return this.#state.operations.get(operationId) ?? null;
  }

  getEvents(operationId: string): readonly OperationEvent[] {
    return Object.freeze(this.#state.operationEvents.get(operationId) ?? []);
  }

  getGeneratedArtifactIds(operationId: string): readonly string[] {
    const events = this.#state.operationEvents.get(operationId) ?? [];
    const artifacts = new Set<string>();
    for (const e of events) {
      if (e.relatedArtifactId) artifacts.add(e.relatedArtifactId);
    }
    return Object.freeze(Array.from(artifacts));
  }

  teardown(): void {
    for (const unsub of this.#subscriptions.values()) {
      unsub();
    }
    this.#subscriptions.clear();
    this.#listeners.clear();
  }
}

export function useTaskCenterStore(client: StudioServiceClient): TaskCenterStore {
  return new TaskCenterStore(client);
}
