import type {
  NarrativeGraphEdge,
  NarrativeGraphNode,
  PlanDriftReport,
  ProjectBranch,
  RealizationReport
} from "@narrative-os/contracts";

export class RealizationGraphProjector {
  static project(
    scope: ProjectBranch,
    realizationReports: readonly RealizationReport[] = [],
    planDriftReports: readonly PlanDriftReport[] = []
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();

    for (const rep of realizationReports) {
      for (const item of rep.plotRealizations ?? []) {
        const plotNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:plot:${item.targetId}`;
        const chapterNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:chapter:${rep.chapterNumber}`;

        edges.push({
          id: `edge:REALIZATION:plot:${item.targetId}:chapter:${rep.chapterNumber}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: plotNodeId,
          targetNodeId: chapterNodeId,
          edgeClass: "REALIZATION",
          edgeKind: "REALIZED_IN",
          confidence: "DETERMINISTIC",
          createdAt: now
        });

        for (const evId of item.evidenceEventIds ?? []) {
          edges.push({
            id: `edge:REALIZATION:plot:${item.targetId}:canon:${evId}`,
            projectId: scope.projectId,
            branchId: scope.branchId,
            sourceNodeId: plotNodeId,
            targetNodeId: `node:CANON:${scope.projectId}:${scope.branchId}:${evId}`,
            edgeClass: "REALIZATION",
            edgeKind: "REALIZED_BY",
            confidence: "DETERMINISTIC",
            createdAt: now
          });
        }
      }
    }

    for (const drift of planDriftReports) {
      const chapterNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:chapter:${drift.chapterNumber}`;

      for (const pId of drift.divergedPlotNodeIds ?? []) {
        const plotNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:plot:${pId}`;
        edges.push({
          id: `edge:REALIZATION:drift:${drift.id}:diverged:${pId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: plotNodeId,
          targetNodeId: chapterNodeId,
          edgeClass: "REALIZATION",
          edgeKind: "DRIFT",
          confidence: "DETERMINISTIC",
          metadata: { driftStatus: drift.driftStatus, explanation: drift.explanation },
          createdAt: now
        });
      }
    }

    return { nodes, edges };
  }
}
