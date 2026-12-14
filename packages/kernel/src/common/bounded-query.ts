import type { NarrativeStore, ProjectBranch } from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export class BoundedQueryHelper {
  static validateRevisionScope(
    store: NarrativeStore,
    scope: ProjectBranch,
    revisions: {
      canonRevisionId?: string | null;
      designRevisionId?: string | null;
      planRevisionId?: string | null;
    }
  ): void {
    if (revisions.canonRevisionId && revisions.canonRevisionId !== "none") {
      const canon = store.getNarrativeRevision(revisions.canonRevisionId);
      if (!canon) {
        throw new NarrativeAuthorityError(
          "REVISION_NOT_FOUND",
          `CanonRevision '${revisions.canonRevisionId}' not found in scope '${scope.projectId}/${scope.branchId}'`
        );
      } else if (canon.projectId !== scope.projectId || canon.branchId !== scope.branchId) {
        throw new NarrativeAuthorityError(
          "CROSS_SCOPE_REVISION_REJECTED",
          `CanonRevision '${revisions.canonRevisionId}' belongs to project '${canon.projectId}' branch '${canon.branchId}', not requested scope '${scope.projectId}/${scope.branchId}'`
        );
      }
    }

    if (revisions.designRevisionId && revisions.designRevisionId !== "none") {
      const design = store.getDesignRevision(revisions.designRevisionId);
      if (!design) {
        throw new NarrativeAuthorityError(
          "REVISION_NOT_FOUND",
          `DesignRevision '${revisions.designRevisionId}' not found in scope '${scope.projectId}/${scope.branchId}'`
        );
      }
      if (design.projectId !== scope.projectId || design.branchId !== scope.branchId) {
        throw new NarrativeAuthorityError(
          "CROSS_SCOPE_REVISION_REJECTED",
          `DesignRevision '${revisions.designRevisionId}' belongs to project '${design.projectId}' branch '${design.branchId}', not requested scope '${scope.projectId}/${scope.branchId}'`
        );
      }
    }

    if (revisions.planRevisionId && revisions.planRevisionId !== "none") {
      const plan = store.getPlanRevision(revisions.planRevisionId);
      if (!plan) {
        throw new NarrativeAuthorityError(
          "REVISION_NOT_FOUND",
          `PlanRevision '${revisions.planRevisionId}' not found in scope '${scope.projectId}/${scope.branchId}'`
        );
      }
      if (plan.projectId !== scope.projectId || plan.branchId !== scope.branchId) {
        throw new NarrativeAuthorityError(
          "CROSS_SCOPE_REVISION_REJECTED",
          `PlanRevision '${revisions.planRevisionId}' belongs to project '${plan.projectId}' branch '${plan.branchId}', not requested scope '${scope.projectId}/${scope.branchId}'`
        );
      }
    }
  }

  static getAncestorRevisionIds(store: NarrativeStore, canonRevisionId: string): Set<string> {
    const ancestors = new Set<string>();
    let currentId: string | null = canonRevisionId;
    while (currentId && currentId !== "none") {
      ancestors.add(currentId);
      const rev = store.getNarrativeRevision(currentId);
      currentId = rev?.parentRevisionId ?? null;
    }
    return ancestors;
  }
}
