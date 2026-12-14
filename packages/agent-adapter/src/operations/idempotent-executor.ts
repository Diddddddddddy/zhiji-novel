import { NarrativeAuthorityError, type IdempotentSideEffectRecord, type OperationStore } from "@narrative-os/contracts";

/**
 * Idempotent Effect Executor.
 * Guarantees that side-effecting actions (Design Proposals, Plan Proposals, Findings, etc.)
 * are never duplicated on retry or recovery (Section 7 of SPEC-W3-L02, Scenarios 7, 8, 9).
 */
export class IdempotentEffectExecutor {
  #store: OperationStore;
  #inFlight = new Map<string, Promise<unknown>>();

  constructor(store: OperationStore) {
    this.#store = store;
  }

  async execute<T>(
    idempotencyKey: string,
    operationId: string,
    toolName: string,
    action: () => Promise<T> | T,
    requestPayload?: unknown
  ): Promise<T> {
    const existing = this.#store.getIdempotentSideEffectRecord<T>(idempotencyKey);
    if (existing !== null) {
      // Validate key consistency across operation, tool, and request payload
      if (existing.operationId !== operationId) {
        throw new NarrativeAuthorityError(
          "IDEMPOTENCY_KEY_COLLISION",
          `Idempotency key '${idempotencyKey}' is already bound to operation '${existing.operationId}', cannot reuse for '${operationId}'`
        );
      }
      if (existing.toolName !== toolName) {
        throw new NarrativeAuthorityError(
          "IDEMPOTENCY_KEY_COLLISION",
          `Idempotency key '${idempotencyKey}' is already bound to tool '${existing.toolName}', cannot reuse for '${toolName}'`
        );
      }
      if (requestPayload !== undefined && existing.requestJson) {
        const incomingJson = JSON.stringify(requestPayload);
        if (incomingJson !== existing.requestJson) {
          throw new NarrativeAuthorityError(
            "IDEMPOTENCY_KEY_COLLISION",
            `Idempotency key '${idempotencyKey}' was previously invoked with a different request payload`
          );
        }
      }
      return existing.result;
    }

    const running = this.#inFlight.get(idempotencyKey) as Promise<T> | undefined;
    if (running) {
      return running;
    }

    const requestJson = requestPayload !== undefined ? JSON.stringify(requestPayload) : undefined;

    // Register in-flight promise before invoking action to prevent concurrent races
    const execution: Promise<T> = Promise.resolve()
      .then(() => action())
      .then((result) => {
        const artifactId =
          typeof (result as any)?.id === "string"
            ? (result as any).id
            : typeof (result as any)?.proposal?.id === "string"
            ? (result as any).proposal.id
            : undefined;

        const options: { requestJson?: string; artifactId?: string; status?: "RUNNING" | "FAILED" | "COMMITTED" } = {
          status: "COMMITTED"
        };
        if (requestJson !== undefined) {
          options.requestJson = requestJson;
        }
        if (artifactId !== undefined) {
          options.artifactId = artifactId;
        }
        this.#store.recordIdempotentSideEffect(idempotencyKey, operationId, toolName, result, options);
        return result;
      });

    this.#inFlight.set(idempotencyKey, execution);

    try {
      return await execution;
    } finally {
      if (this.#inFlight.get(idempotencyKey) === execution) {
        this.#inFlight.delete(idempotencyKey);
      }
    }
  }

  hasExecuted(idempotencyKey: string): boolean {
    return this.#store.getIdempotentSideEffect(idempotencyKey) !== null;
  }

  getCachedResult<T>(idempotencyKey: string): T | null {
    return this.#store.getIdempotentSideEffect<T>(idempotencyKey);
  }

  getEffectRecord<T>(idempotencyKey: string): IdempotentSideEffectRecord<T> | null {
    return this.#store.getIdempotentSideEffectRecord<T>(idempotencyKey);
  }
}
