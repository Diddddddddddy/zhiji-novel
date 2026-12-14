import type { NarrativeKernel } from "@narrative-os/kernel";
import type { DerivedWorkItem, ProjectBranch } from "@narrative-os/contracts";

export class DerivedWorker {
  readonly #kernel: NarrativeKernel;
  #running = false;
  #intervalTimer: NodeJS.Timeout | null = null;
  readonly #trackedScopes = new Map<string, ProjectBranch>();
  #isDraining = false;

  constructor(kernel: NarrativeKernel) {
    this.#kernel = kernel;
  }

  trackScope(scope: ProjectBranch): void {
    const key = `${scope.projectId}:${scope.branchId}`;
    this.#trackedScopes.set(key, scope);
  }

  async processItem(item: DerivedWorkItem): Promise<void> {
    const scope: ProjectBranch = { projectId: item.projectId, branchId: item.branchId };
    this.trackScope(scope);

    this.#kernel.updateDerivedWorkStatus({
      id: item.id,
      status: "RUNNING"
    });

    try {
      switch (item.kind) {
        case "IMPACT": {
          this.#kernel.computePostActivationImpact(item.narrativeRevisionId);
          break;
        }
        case "KNOWLEDGE": {
          this.#kernel.rebuildTemporalKnowledge(scope, item.narrativeRevisionId);
          break;
        }
        case "REALIZATION": {
          const currentPlan = this.#kernel.getCurrentAcceptedPlanRevision(scope);
          if (currentPlan) {
            const rev = this.#kernel.getNarrativeRevision(item.narrativeRevisionId);
            const proposal = rev ? this.#kernel.getChangeSetProposal(rev.changeSetProposalId) : null;
            if (!proposal || !proposal.chapterId) {
              throw new Error(`Cannot compute realization: proposal or chapterId not found for revision ${item.narrativeRevisionId}`);
            }
            this.#kernel.realization.computeRealization({
              projectId: scope.projectId,
              branchId: scope.branchId,
              planRevisionId: currentPlan.id,
              canonRevisionId: item.narrativeRevisionId,
              chapterId: proposal.chapterId
            });
          }
          break;
        }
        case "CONTEXT_INVALIDATION": {
          this.#kernel.invalidateContextCache(scope, { canonRevisionId: item.narrativeRevisionId });
          break;
        }
      }

      this.#kernel.updateDerivedWorkStatus({
        id: item.id,
        status: "COMPLETED"
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.#kernel.updateDerivedWorkStatus({
        id: item.id,
        status: "FAILED",
        error: errorMessage
      });
    }
  }

  async drainPending(scope: ProjectBranch): Promise<DerivedWorkItem[]> {
    this.trackScope(scope);
    this.#kernel.processDerivedWork(scope);
    return this.#kernel.listDerivedWork(scope);
  }

  async processPendingQueue(): Promise<void> {
    if (this.#isDraining) return;
    this.#isDraining = true;
    try {
      for (const scope of this.#trackedScopes.values()) {
        try {
          this.#kernel.processDerivedWork(scope);
        } catch (err) {
          console.error(`[DerivedWorker] Error processing pending items for ${scope.projectId}/${scope.branchId}:`, err);
        }
      }
    } finally {
      this.#isDraining = false;
    }
  }

  start(intervalMs = 5000): void {
    if (this.#running) return;
    this.#running = true;
    this.#intervalTimer = setInterval(async () => {
      if (!this.#running) return;
      await this.processPendingQueue();
    }, intervalMs);
    this.#intervalTimer.unref();
  }

  stop(): void {
    this.#running = false;
    if (this.#intervalTimer) {
      clearInterval(this.#intervalTimer);
      this.#intervalTimer = null;
    }
  }
}
