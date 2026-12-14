import type {
  BookContract,
  ChapterContract,
  NarrativeStore,
  PlanChangeSet,
  PlotNode,
  ProjectBranch,
  StoryArc,
  VolumeContract
} from "@narrative-os/contracts";
import {
  detectPlanCycles,
  evaluatePlanConstraint,
  validatePlotNodesAgainstDesign,
  type PlanValidationFinding
} from "@narrative-os/contracts";

export type { PlanValidationFinding };

export class PlanValidator {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  validateChangeSet(scope: ProjectBranch, changeSet: PlanChangeSet): PlanValidationFinding[] {
    const findings: PlanValidationFinding[] = [];

    const currentPlan = this.#store.getCurrentAcceptedPlanRevision(scope);

    // 1. Gather all plot nodes (base + added + updated - removed)
    const plotMap = new Map<string, PlotNode>((currentPlan?.plotNodes ?? []).map((p) => [p.id, p]));
    for (const remId of changeSet.removedPlotNodeIds ?? []) {
      plotMap.delete(remId);
    }
    for (const add of changeSet.addedPlotNodes ?? []) {
      plotMap.set(add.id, add);
    }
    for (const upd of changeSet.updatedPlotNodes ?? []) {
      plotMap.set(upd.id, upd);
    }

    // Gather arcs
    const arcMap = new Map<string, StoryArc>((currentPlan?.storyArcs ?? []).map((a) => [a.id, a]));
    for (const remId of changeSet.removedArcIds ?? []) {
      arcMap.delete(remId);
    }
    for (const add of changeSet.addedArcs ?? []) {
      arcMap.set(add.id, add);
    }
    for (const upd of changeSet.updatedArcs ?? []) {
      arcMap.set(upd.id, upd);
    }

    // Gather chapters
    const chapMap = new Map<string, ChapterContract>((currentPlan?.chapterContracts ?? []).map((c) => [c.id, c]));
    for (const remId of changeSet.removedChapterContractIds ?? []) {
      chapMap.delete(remId);
    }
    for (const add of changeSet.addedChapterContracts ?? []) {
      chapMap.set(add.id, add);
    }
    for (const upd of changeSet.updatedChapterContracts ?? []) {
      chapMap.set(upd.id, upd);
    }

    // Gather volumes
    const volMap = new Map<string, VolumeContract>((currentPlan?.volumeContracts ?? []).map((v) => [v.id, v]));
    for (const remId of changeSet.removedVolumeIds ?? []) {
      volMap.delete(remId);
    }
    for (const add of changeSet.addedVolumes ?? []) {
      volMap.set(add.id, add);
    }
    for (const upd of changeSet.updatedVolumes ?? []) {
      volMap.set(upd.id, upd);
    }

    const nodes = Array.from(plotMap.values());
    const arcs = Array.from(arcMap.values());
    const chapters = Array.from(chapMap.values());
    const volumes = Array.from(volMap.values());

    // 2. DAG Cycle Detection on PlotNode dependencies
    const cycle = detectPlanCycles(nodes);
    if (cycle && cycle.length > 0) {
      findings.push({
        severity: "ERROR",
        code: "CYCLE_DETECTED",
        message: `Dependency cycle detected in plot nodes: ${cycle.join(" -> ")}`,
        ...(cycle[0] ? { targetId: cycle[0] } : {})
      });
    }

    // 3. Dependency existence check
    for (const node of nodes) {
      for (const depId of node.dependencies) {
        if (!plotMap.has(depId)) {
          findings.push({
            severity: "ERROR",
            code: "MISSING_DEPENDENCY",
            message: `PlotNode '${node.id}' depends on non-existent PlotNode '${depId}'`,
            targetId: node.id
          });
        }
      }
    }

    // 4. Referential integrity
    if (arcs.length > 0) {
      for (const node of nodes) {
        if (node.arcId && !arcMap.has(node.arcId)) {
          findings.push({
            severity: "ERROR",
            code: "MISSING_ARC",
            message: `PlotNode '${node.id}' references non-existent Arc '${node.arcId}'`,
            targetId: node.id
          });
        }
      }
      for (const chap of chapters) {
        if (chap.primaryArcId && !arcMap.has(chap.primaryArcId)) {
          findings.push({
            severity: "ERROR",
            code: "MISSING_ARC",
            message: `ChapterContract '${chap.id}' references non-existent Arc '${chap.primaryArcId}'`,
            targetId: chap.id
          });
        }
      }
    }
    if (nodes.length > 0) {
      for (const chap of chapters) {
        for (const pId of chap.plotNodeIds) {
          if (!plotMap.has(pId)) {
            findings.push({
              severity: "ERROR",
              code: "MISSING_PLOT_NODE",
              message: `ChapterContract '${chap.id}' references non-existent PlotNode '${pId}'`,
              targetId: chap.id
            });
          }
        }
      }
    }

    // 5. Structured PlanConstraint Evaluation
    const bookContract = changeSet.bookContract ?? currentPlan?.bookContract;
    if (bookContract?.hardConstraints) {
      for (const constraint of bookContract.hardConstraints) {
        const evalResult = evaluatePlanConstraint(constraint, nodes, chapters, volumes);
        if (evalResult.status === "FAIL") {
          findings.push({
            severity: "ERROR",
            code: "PLAN_CONSTRAINT_VIOLATED",
            message: `Book hard constraint '${constraint.id}' failed: ${evalResult.reason ?? constraint.description}`,
            ...(constraint.targetArtifactId ? { targetId: constraint.targetArtifactId } : {})
          });
        } else if (evalResult.status === "UNDETERMINED") {
          findings.push({
            severity: "WARNING",
            code: "UNDETERMINED_PLAN_CONSTRAINT",
            message: `Book hard constraint '${constraint.id}' could not be fully verified: ${evalResult.reason ?? constraint.description}`,
            ...(constraint.targetArtifactId ? { targetId: constraint.targetArtifactId } : {})
          });
        }
      }
    }

    // Volume hard constraints
    for (const vol of volumes) {
      for (const constraint of vol.hardConstraints ?? []) {
        const evalResult = evaluatePlanConstraint(constraint, nodes, chapters, volumes);
        if (evalResult.status === "FAIL") {
          findings.push({
            severity: "ERROR",
            code: "VOLUME_CONSTRAINT_VIOLATED",
            message: `Volume '${vol.id}' hard constraint '${constraint.id}' failed: ${evalResult.reason ?? constraint.description}`,
            ...(constraint.targetArtifactId ? { targetId: constraint.targetArtifactId } : {})
          });
        }
      }
    }

    // 6. Validate against Accepted Design Hard Constraints
    const currentDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
    if (currentDesign?.artifacts) {
      const designFindings = validatePlotNodesAgainstDesign(nodes, currentDesign.artifacts);
      findings.push(...designFindings);
    }

    // 7. Soft preferences validation (generates WARNINGs, not ERRORs)
    if (bookContract?.softPreferences) {
      for (const pref of bookContract.softPreferences) {
        if (pref.constraintType === "AVOID_OVERLAP" && pref.targetArtifactId) {
          findings.push({
            severity: "WARNING",
            code: "SOFT_PREFERENCE_RISK",
            message: `Soft preference notice: '${pref.description}'`,
            targetId: pref.targetArtifactId
          });
        }
      }
    }

    return findings;
  }
}
