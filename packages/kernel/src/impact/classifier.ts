import type { ImpactItem, ImpactSeverity, SemanticDelta } from "@narrative-os/contracts";
import type { TraversalStep } from "./traversal.js";

export class ImpactClassifier {
  classify(
    delta: SemanticDelta,
    traversalSteps: Map<string, TraversalStep>
  ): ImpactItem[] {
    const items: ImpactItem[] = [];

    // Map changed keys to check if they were stateChanges or removals
    const stateChangesMap = new Map<string, { from: unknown; to: unknown }>();
    for (const sc of delta.stateChanges) {
      stateChangesMap.set(sc.entityId, { from: sc.from, to: sc.to });
      stateChangesMap.set(`${sc.domain}:${sc.key}`, { from: sc.from, to: sc.to });
    }

    const removalsSet = new Set<string>();
    for (const rm of delta.removals) {
      if (rm.entityId) removalsSet.add(rm.entityId);
      removalsSet.add(`${rm.domain}:${rm.key}`);
    }

    for (const [targetId, step] of traversalSteps.entries()) {
      if (!step.edge) continue;

      const upstreamId = step.edge.upstreamId;
      let severity: ImpactSeverity = "RECHECK";

      const wasRemoved = removalsSet.has(upstreamId);
      const stateChange = stateChangesMap.get(upstreamId);

      let impactLevel: import("@narrative-os/contracts").ImpactLevel = "SEMANTIC_RELEVANCE";

      if (step.edge.edgeKind === "REQUIRES") {
        if (wasRemoved || (stateChange && stateChange.to === "DEAD")) {
          severity = "INVALIDATED";
          impactLevel = "CONFIRMED_INVALIDATION";
        } else {
          severity = "HIGH_RISK";
          impactLevel = "REQUIRES_REVIEW";
        }
      } else if (step.edge.edgeKind === "DEPENDS_ON") {
        if (wasRemoved || (stateChange && stateChange.to === "DEAD")) {
          severity = "HIGH_RISK";
          impactLevel = "REQUIRES_REVIEW";
        } else {
          severity = "RECHECK";
          impactLevel = "REQUIRES_REVIEW";
        }
      } else if (step.edge.edgeKind === "INVALIDATES") {
        severity = "INVALIDATED";
        impactLevel = "CONFIRMED_INVALIDATION";
      } else {
        severity = "RECHECK";
        impactLevel = "SEMANTIC_RELEVANCE";
      }

      const reason = `Downstream ${step.edge.downstreamKind} '${targetId}' depends on upstream '${upstreamId}' (${step.edge.reason}). Path: ${step.path.join(" -> ")}`;

      items.push({
        targetId,
        targetKind: step.edge.downstreamKind,
        severity,
        impactLevel,
        reason,
        path: step.path
      });
    }

    return items;
  }
}
