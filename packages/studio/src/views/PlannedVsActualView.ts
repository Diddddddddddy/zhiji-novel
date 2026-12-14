import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { RealizationReport, PlanDriftReport } from "@narrative-os/contracts";

export interface PlannedVsActualItemViewModel {
  readonly plotNodeId: string;
  readonly plotNodeTitle: string;
  readonly status: "MATCHED" | "DIVERGED" | "UNREALIZED" | "SPURIOUS";
  readonly summary: string;
  readonly driftSeverity?: "NONE" | "MINOR" | "MAJOR" | "CRITICAL";
  readonly affectedRegion?: string;
}

export interface PlannedVsActualViewModel {
  readonly chapterId: string;
  readonly planRevisionId?: string;
  readonly canonRevisionId?: string;
  readonly items: readonly PlannedVsActualItemViewModel[];
  readonly totalDriftCount: number;
}

/**
 * Planned-vs-Actual View Presenter.
 * Renders derived Realization states and Plan Drift reports.
 * Read-only: Does not permit UI state to mutate or overwrite Realization data.
 */
export class PlannedVsActualView {
  #store: NarrativeViewsStore;

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  async loadChapter(chapterId: string): Promise<PlannedVsActualViewModel> {
    const report = await this.#store.fetchRealization(chapterId);
    const plan = this.#store.state.currentPlanRevision;
    const drifts = this.#store.state.planDriftReports;

    const items: PlannedVsActualItemViewModel[] = [];
    if (report) {
      for (const nodeRel of report.plotRealizations) {
        const plotNode = plan?.plotNodes.find(pn => pn.id === nodeRel.targetId);
        const isDiverged = drifts.some(d => d.divergedPlotNodeIds.includes(nodeRel.targetId));

        items.push({
          plotNodeId: nodeRel.targetId,
          plotNodeTitle: plotNode?.title ?? nodeRel.targetId,
          status: nodeRel.relation === "MATCHED" ? "MATCHED" : nodeRel.relation === "DIVERGED" ? "DIVERGED" : "UNREALIZED",
          summary: nodeRel.explanation ?? `Plot node realization status: ${nodeRel.relation}`,
          driftSeverity: isDiverged ? "MAJOR" : "NONE",
          affectedRegion: chapterId
        });
      }
    }

    const vm: PlannedVsActualViewModel = {
      chapterId,
      items: Object.freeze(items),
      totalDriftCount: drifts.length,
      ...(report?.planRevisionId ? { planRevisionId: report.planRevisionId } : {}),
      ...(report?.canonRevisionId ? { canonRevisionId: report.canonRevisionId } : {})
    };

    return Object.freeze(vm);
  }

  async getViewModel(chapterId: string = "ch-1"): Promise<PlannedVsActualViewModel & { driftCount: number }> {
    const vm = await this.loadChapter(chapterId);
    return Object.freeze({
      ...vm,
      driftCount: vm.totalDriftCount
    });
  }
}
