import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { ImpactItem, ValidatedChangeSetProposal } from "@narrative-os/contracts";

export interface RetconPreviewViewModel {
  readonly reportId: string;
  readonly baseRevisionId: string | null;
  readonly targetRevisionId: string;
  readonly isReadOnly: true; // Invariant: Scenario 17
  readonly totalAffectedCount: number;
  readonly stateChanges: readonly {
    readonly entityId: string;
    readonly before: string;
    readonly after: string;
  }[];
  readonly affectedItems: readonly ImpactItem[];
}

/**
 * Retcon Preview View Presenter.
 * Shows semantic deltas and cascade impact analysis for proposed revisions.
 * Strict Invariant (Scenario 17): Preview is strictly read-only.
 */
export class RetconPreviewView {
  #store: NarrativeViewsStore;

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  async loadProposalPreview(proposal: ValidatedChangeSetProposal): Promise<RetconPreviewViewModel> {
    const report = await this.#store.previewRetcon(proposal);

    const stateChanges = (report.delta.stateChanges ?? []).map(sc => ({
      entityId: sc.entityId,
      before: JSON.stringify(sc.from),
      after: JSON.stringify(sc.to)
    }));

    return Object.freeze({
      reportId: report.id,
      baseRevisionId: report.baseRevisionId,
      targetRevisionId: report.targetRevisionId,
      isReadOnly: true,
      totalAffectedCount: report.items.length,
      stateChanges: Object.freeze(stateChanges),
      affectedItems: Object.freeze([...report.items])
    });
  }

  async renderPreview(targetRevisionId: string): Promise<RetconPreviewViewModel> {
    const mockProposal: ValidatedChangeSetProposal = {
      id: `prop-preview-${targetRevisionId}`,
      compileOperationId: `op-preview-${targetRevisionId}`,
      sourceRevisionId: "src-preview",
      scope: this.#store.state.projectBranch ?? { projectId: "default-project", branchId: "main" },
      chapterId: "ch-1",
      hardCanonCandidates: [],
      softSemanticAssertions: [],
      identityBindings: [],
      retainedWarnings: [],
      unresolvedFindings: [],
      isEligibleForCommit: true,
      isPreview: true,
      provenance: {
        compilerVersion: "1.0.0",
        extractorVersion: "1.0.0",
        createdAt: Date.now()
      },
      createdAt: Date.now()
    };
    const vm = await this.loadProposalPreview(mockProposal);
    return Object.freeze({
      ...vm,
      targetRevisionId
    });
  }
}
