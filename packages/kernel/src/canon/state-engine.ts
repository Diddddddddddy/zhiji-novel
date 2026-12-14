import {
  applyCanonEventToState,
  createInitialHardState,
  type CanonEvent,
  type HardNarrativeState,
  type NarrativeBoundary,
  type NarrativeStore,
  type ProjectBranch
} from "@narrative-os/contracts";

export class CanonStateEngine {
  #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  getCurrentState(scope: ProjectBranch): HardNarrativeState {
    const active = this.#store.getActiveNarrativeRevision(scope);
    if (!active) {
      return createInitialHardState();
    }

    const snapshot = this.#store.getHardStateSnapshot(active.activeRevisionId);
    if (snapshot) {
      return snapshot.state;
    }

    // If snapshot is missing or deleted, rebuild from Canon authority
    const state = this.replayFromCanon(scope, active.activeRevisionId);
    this.#store.saveHardStateSnapshot({
      id: `snap-${active.activeRevisionId}`,
      projectId: scope.projectId,
      branchId: scope.branchId,
      narrativeRevisionId: active.activeRevisionId,
      reducerVersion: "1.0.0",
      state,
      createdAt: Date.now()
    });
    return state;
  }

  getStateAtBoundary(scope: ProjectBranch, boundary: NarrativeBoundary): HardNarrativeState {
    const active = this.#store.getActiveNarrativeRevision(scope);
    if (!active) {
      return createInitialHardState();
    }
    const events = this.#store.listEffectiveCanonEvents(scope, active.activeRevisionId, boundary);
    let state = createInitialHardState();

    for (const event of events) {
      state = applyCanonEventToState(state, event);
    }

    return state;
  }

  replayFromCanon(scope: ProjectBranch, targetRevisionId?: string): HardNarrativeState {
    const effectiveRevId = targetRevisionId ?? this.#store.getActiveNarrativeRevision(scope)?.activeRevisionId;
    if (!effectiveRevId) {
      return createInitialHardState();
    }

    const events = this.#store.listEffectiveCanonEvents(scope, effectiveRevId);
    let state = createInitialHardState();

    for (const event of events) {
      state = applyCanonEventToState(state, event);
    }

    return state;
  }

  verifyConvergence(scope: ProjectBranch): {
    converged: boolean;
    incrementalState: HardNarrativeState;
    replayState: HardNarrativeState;
  } {
    const active = this.#store.getActiveNarrativeRevision(scope);
    if (!active) {
      const empty = createInitialHardState();
      return { converged: true, incrementalState: empty, replayState: empty };
    }

    const snapshot = this.#store.getHardStateSnapshot(active.activeRevisionId);
    const incrementalState = snapshot ? snapshot.state : this.getCurrentState(scope);
    const replayState = this.replayFromCanon(scope, active.activeRevisionId);

    const converged = JSON.stringify(incrementalState) === JSON.stringify(replayState);
    return { converged, incrementalState, replayState };
  }
}
