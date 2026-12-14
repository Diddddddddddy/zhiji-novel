import type {
  AcceptPlanProposalInput,
  Actor,
  CreatePlanAlternativeInput,
  NarrativeStore,
  PlanAlternative,
  PlanProposal,
  PlanRevision,
  ProjectBranch,
  ProposePlanChangeInput
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import { PlanValidator, type PlanValidationFinding } from "./plan-validator.js";
import type { DerivedProjectionCoordinator } from "../indexing/derived-projection-coordinator.js";

export class PlanEngine {
  readonly #store: NarrativeStore;
  readonly #validator: PlanValidator;
  readonly #coordinator?: DerivedProjectionCoordinator | undefined;

  constructor(store: NarrativeStore, coordinator?: DerivedProjectionCoordinator | undefined) {
    this.#store = store;
    this.#validator = new PlanValidator(store);
    this.#coordinator = coordinator;
  }

  get validator(): PlanValidator {
    return this.#validator;
  }

  proposePlanChange(input: ProposePlanChangeInput): {
    proposal: PlanProposal;
    findings: readonly PlanValidationFinding[];
  } {
    const scope: ProjectBranch = { projectId: input.projectId, branchId: input.branchId };
    const findings = this.#validator.validateChangeSet(scope, input.changeSet);

    const hasErrors = findings.some((f) => f.severity === "ERROR");
    if (hasErrors) {
      throw new NarrativeAuthorityError("VALIDATION_FAILED", "Plan change set failed validation", {
        findings
      });
    }

    const proposal = this.#store.createPlanProposal(input);
    return { proposal, findings };
  }

  acceptPlanProposal(input: AcceptPlanProposalInput): PlanRevision {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agent cannot accept plan proposal; human author acceptance required"
      );
    }
    const revision = this.#store.acceptPlanProposal(input);
    const scope: ProjectBranch = {
      projectId: revision.projectId,
      branchId: revision.branchId
    };
    this.#coordinator?.onPlanAccepted(scope);
    return revision;
  }

  createAlternative(input: CreatePlanAlternativeInput): PlanAlternative {
    return this.#store.createPlanAlternative(input);
  }

  getAlternative(id: string): PlanAlternative | null {
    return this.#store.getPlanAlternative(id);
  }

  listAlternatives(scope: ProjectBranch): PlanAlternative[] {
    return this.#store.listPlanAlternatives(scope);
  }

  promoteAlternative(
    scope: ProjectBranch,
    alternativeId: string,
    actor: Actor,
    operationId: string
  ): PlanProposal {
    const alternative = this.#store.getPlanAlternative(alternativeId);
    if (!alternative) {
      throw new NarrativeAuthorityError("ALTERNATIVE_NOT_FOUND", `Plan alternative '${alternativeId}' not found`);
    }

    const current = this.#store.getCurrentAcceptedPlanRevision(scope);
    const { proposal } = this.proposePlanChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: current?.id ?? null,
      changeSet: alternative.overlayChangeSet,
      actor,
      operationId
    });

    return proposal;
  }

  getCurrentAcceptedPlanRevision(scope: ProjectBranch): PlanRevision | null {
    return this.#store.getCurrentAcceptedPlanRevision(scope);
  }

  getPlanRevision(id: string): PlanRevision | null {
    return this.#store.getPlanRevision(id);
  }

  listPlanRevisions(scope: ProjectBranch): PlanRevision[] {
    return this.#store.listPlanRevisions(scope);
  }
}
