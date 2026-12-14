import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { ContextPackage, ContextProfile } from "@narrative-os/contracts";

export interface ContextItemViewModel {
  readonly id: string;
  readonly label: string;
  readonly namespace: string;
  readonly tier: "FULL" | "COMPACT" | "POINTER";
  readonly summary: string;
}

export interface WithheldItemViewModel {
  readonly id: string;
  readonly reason: string;
}

export interface ContextInspectorViewModel {
  readonly cacheKey: string;
  readonly profile: ContextProfile;
  readonly boundaryChapterId: string;
  readonly totalTokenEstimate: number;
  readonly spineItems: readonly ContextItemViewModel[];
  readonly withheldItems: readonly WithheldItemViewModel[];
  readonly boundRevisions: {
    readonly canonRevisionId?: string;
    readonly designRevisionId?: string;
    readonly planRevisionId?: string;
  };
}

/**
 * Context Inspector View Presenter.
 * Shows the exact ContextPackage compiled for an agent/writer profile.
 * Visualizes tiers (FULL/COMPACT/POINTER), namespaces, and withheld facts.
 */
export class ContextInspectorView {
  #store: NarrativeViewsStore;

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  async compileAndInspect(
    boundaryChapterId: string,
    profile: ContextProfile = "WRITER",
    povCharacterEntityId?: string
  ): Promise<ContextInspectorViewModel> {
    const pkg = await this.#store.inspectContext(boundaryChapterId, profile, povCharacterEntityId);

    const spineItems: ContextItemViewModel[] = [];
    for (const item of pkg.items) {
      spineItems.push({
        id: item.id,
        label: item.summary,
        namespace: item.sourceNamespace,
        tier: item.tier,
        summary: item.detail ?? item.summary
      });
    }

    const withheldItems: WithheldItemViewModel[] = pkg.auditTrail.withheldReasons.map((reason, idx) => ({
      id: `withheld-${idx}`,
      reason
    }));

    return Object.freeze({
      cacheKey: pkg.requestId,
      profile: pkg.profile,
      boundaryChapterId: pkg.boundaryChapterId,
      totalTokenEstimate: pkg.tokensEstimated,
      spineItems: Object.freeze(spineItems),
      withheldItems: Object.freeze(withheldItems),
      boundRevisions: {
        canonRevisionId: pkg.revisionsUsed.canonRevisionId,
        designRevisionId: pkg.revisionsUsed.designRevisionId,
        planRevisionId: pkg.revisionsUsed.planRevisionId
      }
    });
  }

  async getViewModel(
    boundaryChapterId: string = "ch-1",
    profile: ContextProfile = "WRITER"
  ): Promise<ContextInspectorViewModel & { effectiveCanonRevisionId?: string | undefined }> {
    const vm = await this.compileAndInspect(boundaryChapterId, profile);
    return Object.freeze({
      ...vm,
      effectiveCanonRevisionId: vm.boundRevisions.canonRevisionId
    });
  }
}
