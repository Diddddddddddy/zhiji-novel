import type { ChapterAuditReport } from "@narrative-os/contracts";

export interface DriftClassification {
  readonly hasDrift: boolean;
  readonly driftedPlotNodeIds: readonly string[];
  readonly reason: string;
}

export class DriftClassifier {
  static classifyDrift(report: ChapterAuditReport): DriftClassification {
    const driftedPlotNodeIds = new Set<string>();

    for (const align of report.alignment) {
      if (align.status === "DIVERGED" || align.status === "EARLY" || align.status === "LATE") {
        driftedPlotNodeIds.add(align.plotNodeId);
      }
    }

    for (const finding of report.findings) {
      if (
        finding.category === "PLAN_DRIFT" ||
        finding.category === "FORBIDDEN_OUTCOME_PRESENT" ||
        finding.category === "EARLY_REALIZATION" ||
        finding.category === "LATE_REALIZATION"
      ) {
        for (const nodeId of finding.affectedPlotNodeIds ?? []) {
          driftedPlotNodeIds.add(nodeId);
        }
      }
    }

    const nodeIdsArray = Array.from(driftedPlotNodeIds);
    return {
      hasDrift: nodeIdsArray.length > 0,
      driftedPlotNodeIds: nodeIdsArray,
      reason: nodeIdsArray.length > 0
        ? `Draft deviated from planned contract across ${nodeIdsArray.length} plot node(s): ${nodeIdsArray.join(", ")}`
        : "No drift detected against active plan"
    };
  }
}
