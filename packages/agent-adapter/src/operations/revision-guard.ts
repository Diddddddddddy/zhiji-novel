import type {
  AgentRevisionBinding,
  DurableOperation,
  ProjectBranch
} from "@narrative-os/contracts";
import type { NarrativeKernel } from "@narrative-os/kernel";
import { computeRevisionFingerprint } from "./checkpoint-manager.js";

export function hasRevisionChanged(
  bound: string | null | undefined,
  current: string | null | undefined
): boolean {
  return (bound ?? null) !== (current ?? null);
}

export interface RevisionValidationResult {
  readonly isStale: boolean;
  readonly reason?: string;
  readonly currentBinding: AgentRevisionBinding;
}

/**
 * Revision Guard.
 * Enforces the Revision Binding invariant (Section 4 of SPEC-W3-L02).
 * If Canon, Design, Plan, or Source revision has changed since the operation was bound,
 * detects staleness to prevent submitting proposals based on outdated context (Scenario 5 & 6).
 */
export class RevisionGuard {
  #kernel: NarrativeKernel;

  constructor(kernel: NarrativeKernel) {
    this.#kernel = kernel;
  }

  getCurrentBinding(scope: ProjectBranch, chapterId?: string): AgentRevisionBinding {
    const activeNarrative = this.#kernel.getActiveNarrativeRevision(scope);
    const activeDesign = this.#kernel.design.getCurrentAcceptedDesignRevision(scope);
    const activePlan = this.#kernel.plan.getCurrentAcceptedPlanRevision(scope);

    let sourceRevisionId: string | null = null;
    if (chapterId) {
      const sourceRevs = this.#kernel.listSourceRevisions({ ...scope, chapterId });
      const accepted = sourceRevs.filter(r => r.state === "ACCEPTED").pop();
      sourceRevisionId = accepted ? accepted.id : null;
    }

    return {
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: activeNarrative?.activeRevisionId ?? null,
      designRevisionId: activeDesign?.id ?? null,
      planRevisionId: activePlan?.id ?? null,
      sourceRevisionId
    };
  }

  validateBinding(
    operation: DurableOperation,
    chapterId?: string
  ): RevisionValidationResult {
    const scope: ProjectBranch = {
      projectId: operation.projectId,
      branchId: operation.branchId
    };
    const current = this.getCurrentBinding(scope, chapterId);
    const bound = operation.revisionBinding;

    const mismatches: string[] = [];

    if (hasRevisionChanged(bound.canonRevisionId, current.canonRevisionId)) {
      mismatches.push(`Canon revision changed (bound: ${bound.canonRevisionId}, current: ${current.canonRevisionId})`);
    }

    if ((bound.designRevisionId !== null || operation.taskType.startsWith("design_")) && hasRevisionChanged(bound.designRevisionId, current.designRevisionId)) {
      mismatches.push(`Design revision changed (bound: ${bound.designRevisionId}, current: ${current.designRevisionId})`);
    }

    if ((bound.planRevisionId !== null || operation.taskType.startsWith("plan_propose")) && hasRevisionChanged(bound.planRevisionId, current.planRevisionId)) {
      mismatches.push(`Plan revision changed (bound: ${bound.planRevisionId}, current: ${current.planRevisionId})`);
    }

    if ((bound.sourceRevisionId !== null && bound.sourceRevisionId !== undefined || (chapterId !== undefined && bound.sourceRevisionId !== undefined)) && hasRevisionChanged(bound.sourceRevisionId, current.sourceRevisionId)) {
      mismatches.push(`Source revision changed (bound: ${bound.sourceRevisionId}, current: ${current.sourceRevisionId})`);
    }

    if (mismatches.length > 0) {
      return {
        isStale: true,
        reason: mismatches.join("; "),
        currentBinding: current
      };
    }

    return {
      isStale: false,
      currentBinding: current
    };
  }

  isStale(operation: DurableOperation, chapterId?: string): boolean {
    return this.validateBinding(operation, chapterId).isStale;
  }
}
