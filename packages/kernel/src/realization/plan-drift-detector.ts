import type {
  Actor,
  AffectedNarrativeRegion,
  DriftDisposition,
  NarrativeStore,
  PlanDriftReport,
  PlanDriftStatus,
  PlanProposal,
  ProjectBranch,
  RealizationReport
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export class PlanDriftDetector {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  detectDrift(report: RealizationReport): PlanDriftReport {
    const scope: ProjectBranch = { projectId: report.projectId, branchId: report.branchId };
    const plan = this.#store.getPlanRevision(report.planRevisionId) ?? this.#store.getCurrentAcceptedPlanRevision(scope);

    const divergedPlotNodeIds = report.plotRealizations
      .filter((p) => p.relation === "DIVERGED")
      .map((p) => p.targetId);

    const unplannedPlotNodeIds = report.chapterRealizations
      .filter((c) => c.relation === "UNPLANNED")
      .map((c) => c.targetId);

    // Find any future plot nodes whose dependencies include diverged or transitively invalidated nodes
    const invalidatedFutureSet = new Set<string>();
    if (plan) {
      let added = true;
      while (added) {
        added = false;
        for (const node of plan.plotNodes) {
          if (!divergedPlotNodeIds.includes(node.id) && !invalidatedFutureSet.has(node.id)) {
            const hasDep = node.dependencies.some(
              (depId) => divergedPlotNodeIds.includes(depId) || invalidatedFutureSet.has(depId)
            );
            if (hasDep) {
              invalidatedFutureSet.add(node.id);
              added = true;
            }
          }
        }
      }
    }
    const invalidatedFuturePlotNodeIds = Array.from(invalidatedFutureSet);

    // Determine affected arcs
    const affectedNodeSet = new Set([...divergedPlotNodeIds, ...invalidatedFuturePlotNodeIds]);
    const affectedArcIds: string[] = [];
    if (plan) {
      for (const arc of plan.storyArcs) {
        if (arc.plotNodeIds.some((pId) => affectedNodeSet.has(pId))) {
          affectedArcIds.push(arc.id);
        }
      }
    }

    const startChapter = report.chapterNumber;
    let endChapter = startChapter + 3;
    if (plan) {
      for (const node of plan.plotNodes) {
        if (affectedNodeSet.has(node.id) && node.chapterPlacement?.exactChapterNumber) {
          endChapter = Math.max(endChapter, node.chapterPlacement.exactChapterNumber);
        }
      }
    }

    const affectedNarrativeRegion: AffectedNarrativeRegion = {
      startChapter,
      endChapter,
      affectedPlotNodeIds: Array.from(affectedNodeSet),
      affectedArcIds
    };

    let driftStatus: PlanDriftStatus = "MATCHED";
    if (invalidatedFuturePlotNodeIds.length > 0) {
      driftStatus = "INVALIDATED_FUTURE";
    } else if (divergedPlotNodeIds.length > 0) {
      driftStatus = "DIVERGED";
    } else if (unplannedPlotNodeIds.length > 0) {
      driftStatus = "UNPLANNED";
    }

    let recommendedDisposition: DriftDisposition = "DEFER_DECISION";
    if (driftStatus === "DIVERGED" || driftStatus === "INVALIDATED_FUTURE") {
      recommendedDisposition = "ACCEPT_DRIFT";
    }

    const driftReport: PlanDriftReport = {
      id: `drift-${report.id}`,
      projectId: report.projectId,
      branchId: report.branchId,
      planRevisionId: report.planRevisionId,
      canonRevisionId: report.canonRevisionId,
      chapterNumber: report.chapterNumber,
      driftStatus,
      divergedPlotNodeIds,
      unplannedPlotNodeIds,
      invalidatedFuturePlotNodeIds,
      affectedNarrativeRegion,
      recommendedDisposition,
      explanation:
        driftStatus === "MATCHED"
          ? "No drift detected between canon execution and accepted plan"
          : `Plan drift detected: ${divergedPlotNodeIds.length} diverged nodes, ${invalidatedFuturePlotNodeIds.length} invalidated future nodes`,
      createdAt: Date.now()
    };

    this.#store.savePlanDriftReport(driftReport);
    return driftReport;
  }

  proposeReplanForDrift(
    driftReportId: string,
    actor: Actor,
    operationId: string
  ): PlanProposal {
    const report = this.#store.getPlanDriftReport(driftReportId);
    if (!report) {
      throw new NarrativeAuthorityError("REPORT_NOT_FOUND", `Plan drift report '${driftReportId}' not found`);
    }

    const scope: ProjectBranch = { projectId: report.projectId, branchId: report.branchId };
    const currentPlan = this.#store.getCurrentAcceptedPlanRevision(scope);

    // Formulate a replan proposal: updates the affected plot nodes to accommodate the drift
    const proposal = this.#store.createPlanProposal({
      projectId: report.projectId,
      branchId: report.branchId,
      baseRevisionId: currentPlan?.id ?? null,
      changeSet: {
        baseRevisionId: currentPlan?.id ?? null,
        updatedPlotNodes: (currentPlan?.plotNodes ?? [])
          .filter((p) => report.affectedNarrativeRegion.affectedPlotNodeIds.includes(p.id))
          .map((p) => ({
            ...p,
            intent: `${p.intent} (Replanned due to drift at Ch${report.chapterNumber})`
          }))
      },
      actor,
      operationId
    });

    return proposal;
  }

  getDriftReport(id: string): PlanDriftReport | null {
    return this.#store.getPlanDriftReport(id);
  }

  listDriftReports(scope: ProjectBranch): PlanDriftReport[] {
    return this.#store.listPlanDriftReports(scope);
  }
}
