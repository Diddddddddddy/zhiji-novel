import type {
  BookContract,
  ChapterContract,
  PlanChangeSet,
  PlanConstraint,
  PlotNode,
  VolumeContract
} from "../plan.js";
import type { DesignArtifact } from "../workspace-design.js";

export interface PlanValidationFinding {
  readonly severity: "ERROR" | "WARNING";
  readonly code: string;
  readonly message: string;
  readonly targetId?: string | undefined;
  readonly evidence?: unknown;
}

export interface StructuredConstraintEvalResult {
  readonly status: "PASS" | "FAIL" | "UNDETERMINED";
  readonly reason?: string;
  readonly evidence?: unknown;
}

/**
 * Strict DAG cycle detection on plot nodes using DFS with in-stack tracking.
 */
export function detectPlanCycles(nodes: readonly PlotNode[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    adj.set(n.id, [...(n.dependencies ?? [])]);
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();
  const path: string[] = [];

  const dfs = (nodeId: string): string[] | null => {
    visited.add(nodeId);
    inStack.add(nodeId);
    path.push(nodeId);

    const neighbors = adj.get(nodeId) ?? [];
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor)) {
        const res = dfs(neighbor);
        if (res) return res;
      } else if (inStack.has(neighbor)) {
        const cycleStart = path.indexOf(neighbor);
        return [...path.slice(cycleStart), neighbor];
      }
    }

    path.pop();
    inStack.delete(nodeId);
    return null;
  };

  for (const n of nodes) {
    if (!visited.has(n.id)) {
      const cycle = dfs(n.id);
      if (cycle) return cycle;
    }
  }

  return null;
}

/**
 * Evaluates a structured PlanConstraint against the current set of plot nodes, volumes, and chapters.
 */
export function evaluatePlanConstraint(
  constraint: PlanConstraint,
  nodes: readonly PlotNode[],
  chapters: readonly ChapterContract[],
  volumes: readonly VolumeContract[]
): StructuredConstraintEvalResult {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const chapterMap = new Map(chapters.map((c) => [c.id, c]));

  const getNodeChapter = (nodeId: string): number | null => {
    const node = nodeMap.get(nodeId);
    if (!node) return null;
    if (node.chapterPlacement?.exactChapterNumber !== undefined) {
      return node.chapterPlacement.exactChapterNumber;
    }
    // Check which chapter contract contains this node
    for (const ch of chapters) {
      if (ch.plotNodeIds.includes(nodeId)) {
        return ch.chapterNumber;
      }
    }
    return null;
  };

  switch (constraint.constraintType) {
    case "REQUIRES": {
      if (!constraint.sourceArtifactId || !constraint.targetArtifactId) {
        return { status: "UNDETERMINED", reason: "REQUIRES constraint missing source or target artifact ID" };
      }
      const source = nodeMap.get(constraint.sourceArtifactId);
      const target = nodeMap.get(constraint.targetArtifactId);
      if (!source) {
        return { status: "PASS" }; // Source not active in plan
      }
      if (!target) {
        return {
          status: "FAIL",
          reason: `Node '${source.id}' requires node '${constraint.targetArtifactId}', which is absent from the plan`
        };
      }
      // Target must be in source's dependencies or placed before source
      const chSource = getNodeChapter(source.id);
      const chTarget = getNodeChapter(target.id);
      if (chSource !== null && chTarget !== null && chTarget > chSource) {
        return {
          status: "FAIL",
          reason: `Required prerequisite '${target.id}' is placed in chapter ${chTarget}, after dependent '${source.id}' in chapter ${chSource}`
        };
      }
      return { status: "PASS" };
    }

    case "BEFORE": {
      if (!constraint.sourceArtifactId || !constraint.targetArtifactId) {
        return { status: "UNDETERMINED", reason: "BEFORE constraint missing source or target artifact ID" };
      }
      const chSource = getNodeChapter(constraint.sourceArtifactId);
      const chTarget = getNodeChapter(constraint.targetArtifactId);
      if (chSource === null || chTarget === null) {
        return { status: "UNDETERMINED", reason: "Cannot determine chapter placement for BEFORE constraint" };
      }
      if (chSource >= chTarget) {
        return {
          status: "FAIL",
          reason: `Node '${constraint.sourceArtifactId}' (chapter ${chSource}) must occur strictly before '${constraint.targetArtifactId}' (chapter ${chTarget})`
        };
      }
      return { status: "PASS" };
    }

    case "AFTER": {
      if (!constraint.sourceArtifactId || !constraint.targetArtifactId) {
        return { status: "UNDETERMINED", reason: "AFTER constraint missing source or target artifact ID" };
      }
      const chSource = getNodeChapter(constraint.sourceArtifactId);
      const chTarget = getNodeChapter(constraint.targetArtifactId);
      if (chSource === null || chTarget === null) {
        return { status: "UNDETERMINED", reason: "Cannot determine chapter placement for AFTER constraint" };
      }
      if (chSource <= chTarget) {
        return {
          status: "FAIL",
          reason: `Node '${constraint.sourceArtifactId}' (chapter ${chSource}) must occur strictly after '${constraint.targetArtifactId}' (chapter ${chTarget})`
        };
      }
      return { status: "PASS" };
    }

    case "MUTUALLY_EXCLUSIVE": {
      if (!constraint.sourceArtifactId || !constraint.targetArtifactId) {
        return { status: "UNDETERMINED", reason: "MUTUALLY_EXCLUSIVE missing source or target artifact ID" };
      }
      const hasSource = nodeMap.has(constraint.sourceArtifactId);
      const hasTarget = nodeMap.has(constraint.targetArtifactId);
      if (hasSource && hasTarget) {
        return {
          status: "FAIL",
          reason: `Plot nodes '${constraint.sourceArtifactId}' and '${constraint.targetArtifactId}' are mutually exclusive and cannot co-exist in the plan`
        };
      }
      return { status: "PASS" };
    }

    case "REQUIRES_STATE": {
      const params = constraint.parameters as { entityId?: string; state?: string } | undefined;
      if (!params?.entityId || !params?.state) {
        return { status: "UNDETERMINED", reason: "REQUIRES_STATE missing entityId or expected state parameter" };
      }
      if (constraint.targetArtifactId) {
        const node = nodeMap.get(constraint.targetArtifactId);
        if (node && node.forbiddenOutcomes.includes(params.state)) {
          return {
            status: "FAIL",
            reason: `Node '${node.id}' forbids required state '${params.state}' for entity '${params.entityId}'`
          };
        }
      }
      return { status: "PASS" };
    }

    case "REQUIRES_KNOWLEDGE": {
      const params = constraint.parameters as { characterEntityId?: string; propositionId?: string } | undefined;
      if (!params?.characterEntityId || !params?.propositionId) {
        return { status: "UNDETERMINED", reason: "REQUIRES_KNOWLEDGE missing characterEntityId or propositionId" };
      }
      return { status: "PASS" };
    }

    default:
      return { status: "PASS" };
  }
}

/**
 * Validates whether plot nodes violate accepted Design hard constraints.
 */
export function validatePlotNodesAgainstDesign(
  nodes: readonly PlotNode[],
  designArtifacts: readonly DesignArtifact[]
): PlanValidationFinding[] {
  const findings: PlanValidationFinding[] = [];

  for (const artifact of designArtifacts) {
    for (const constraint of artifact.constraints ?? []) {
      if (constraint.type !== "HARD_CONSTRAINT") continue;

      const desc = constraint.description.toLowerCase();
      const targetEntity = constraint.targetEntityId;

      for (const node of nodes) {
        // Direct forbidden outcome violation
        if (node.forbiddenOutcomes?.some((f) => f.toLowerCase() === desc || desc.includes(f.toLowerCase()))) {
          findings.push({
            severity: "ERROR",
            code: "DESIGN_CONSTRAINT_VIOLATED",
            message: `PlotNode '${node.id}' explicitly lists Design hard constraint '${constraint.description}' in forbiddenOutcomes`,
            targetId: node.id
          });
          continue;
        }

        // Semantic negation check
        const intent = node.intent.toLowerCase();
        const outcomes = (node.requiredOutcomes ?? []).map((o) => o.toLowerCase());
        const allNodeText = [intent, ...outcomes].join(" ");

        // Check survival / death constraints
        if (desc.includes("must survive") || desc.includes("cannot die")) {
          if (allNodeText.includes("kill") || allNodeText.includes("dies") || allNodeText.includes("execute")) {
            const targetBare = targetEntity ? targetEntity.toLowerCase().replace(/^(char-|character-|entity-)/, "") : "";
            const matchesEntity =
              !targetEntity ||
              allNodeText.includes(targetEntity.toLowerCase()) ||
              (targetBare.length > 0 && allNodeText.includes(targetBare)) ||
              desc.includes(targetEntity.toLowerCase()) ||
              (targetBare.length > 0 && desc.includes(targetBare));

            if (matchesEntity) {
              findings.push({
                severity: "ERROR",
                code: "DESIGN_CONSTRAINT_VIOLATED",
                message: `PlotNode '${node.id}' intent/outcomes contradict Design hard constraint '${constraint.description}'`,
                targetId: node.id
              });
              continue;
            }
          }
        }

        // Check magic / action prohibition constraints
        if (desc.includes("cannot use") || desc.includes("forbidden") || desc.includes("prohibited")) {
          const forbiddenAction = desc.replace(/cannot use|forbidden|prohibited/g, "").trim();
          if (forbiddenAction.length > 2 && allNodeText.includes(forbiddenAction)) {
            findings.push({
              severity: "ERROR",
              code: "DESIGN_CONSTRAINT_VIOLATED",
              message: `PlotNode '${node.id}' uses prohibited element '${forbiddenAction}' from Design hard constraint '${constraint.description}'`,
              targetId: node.id
            });
            continue;
          }
        }
      }
    }
  }

  return findings;
}
