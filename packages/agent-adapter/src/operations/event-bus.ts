import type {
  OperationEvent,
  OperationEventType,
  OperationStore
} from "@narrative-os/contracts";

/**
 * Operation Event Bus.
 * Guarantees monotonic event sequence numbering per operation, persistent storage in OperationStore,
 * and enables live subscription and post-disconnect sequence-based event replay (Scenario 12 & 13).
 */
export class OperationEventBus {
  #store: OperationStore;
  #seqCounters: Map<string, number> = new Map();
  #listeners: Map<string, Set<(event: OperationEvent) => void>> = new Map();
  #globalListeners: Set<(event: OperationEvent) => void> = new Set();

  constructor(store: OperationStore) {
    this.#store = store;
  }

  publish(
    operationId: string,
    eventType: OperationEventType,
    payload?: Record<string, unknown>,
    relatedArtifactId?: string,
    relatedToolName?: string
  ): OperationEvent {
    let nextSeq = this.#seqCounters.get(operationId);
    if (nextSeq === undefined) {
      const existingEvents = this.#store.listOperationEvents(operationId, 0);
      const maxSeq = existingEvents.reduce((max, ev) => Math.max(max, ev.sequence), 0);
      nextSeq = maxSeq + 1;
    } else {
      nextSeq += 1;
    }
    this.#seqCounters.set(operationId, nextSeq);

    const event: OperationEvent = {
      operationId,
      sequence: nextSeq,
      timestamp: Date.now(),
      eventType,
      payload,
      relatedArtifactId,
      relatedToolName
    };

    this.#store.appendOperationEvent(event);

    const specific = this.#listeners.get(operationId);
    if (specific) {
      for (const listener of specific) {
        try {
          listener(event);
        } catch {
          // Ignore subscriber errors to preserve emission
        }
      }
    }

    for (const listener of this.#globalListeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber errors to preserve emission
      }
    }

    return event;
  }

  subscribe(operationId: string, listener: (event: OperationEvent) => void): () => void {
    let set = this.#listeners.get(operationId);
    if (!set) {
      set = new Set();
      this.#listeners.set(operationId, set);
    }
    set.add(listener);

    return () => {
      set.delete(listener);
      if (set.size === 0) {
        this.#listeners.delete(operationId);
      }
    };
  }

  subscribeAll(listener: (event: OperationEvent) => void): () => void {
    this.#globalListeners.add(listener);
    return () => {
      this.#globalListeners.delete(listener);
    };
  }

  replay(operationId: string, afterSequence: number = 0): OperationEvent[] {
    return this.#store.listOperationEvents(operationId, afterSequence);
  }

  getLatestSequence(operationId: string): number {
    const current = this.#seqCounters.get(operationId);
    if (current !== undefined) return current;
    const existingEvents = this.#store.listOperationEvents(operationId, 0);
    return existingEvents.reduce((max, ev) => Math.max(max, ev.sequence), 0);
  }
}
