import type {
  AcceptDesignProposalInput,
  Actor,
  DesignArtifact,
  DesignChangeSet,
  DesignConstraint,
  DesignConstraintType,
  DesignDomain,
  DesignProposal,
  DesignRevision,
  NarrativeStore,
  ProjectBranch,
  ProposeDesignChangeInput
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import { DesignValidator, type DesignValidationFinding } from "./design-validator.js";
import type { DerivedProjectionCoordinator } from "../indexing/derived-projection-coordinator.js";

export class DesignEngine {
  readonly #store: NarrativeStore;
  readonly #validator: DesignValidator;
  readonly #coordinator?: DerivedProjectionCoordinator | undefined;

  constructor(store: NarrativeStore, coordinator?: DerivedProjectionCoordinator | undefined) {
    this.#store = store;
    this.#validator = new DesignValidator(store);
    this.#coordinator = coordinator;
  }

  get validator(): DesignValidator {
    return this.#validator;
  }

  proposeDesignChange(input: ProposeDesignChangeInput): {
    proposal: DesignProposal;
    findings: readonly DesignValidationFinding[];
  } {
    const findings = this.#validator.validateChangeSet(input.changeSet);
    const hasErrors = findings.some((f) => f.severity === "ERROR");
    if (hasErrors) {
      throw new NarrativeAuthorityError("VALIDATION_FAILED", "Design change set failed validation", {
        findings
      });
    }

    const proposal = this.#store.createDesignProposal(input);
    return { proposal, findings };
  }

  acceptDesignProposal(input: AcceptDesignProposalInput): DesignRevision {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agent cannot accept design proposal; human author acceptance required"
      );
    }
    const revision = this.#store.acceptDesignProposal(input);
    const scope: ProjectBranch = {
      projectId: revision.projectId,
      branchId: revision.branchId
    };
    this.#coordinator?.onDesignAccepted(scope);
    return revision;
  }

  rollbackDesignRevision(
    scope: ProjectBranch,
    targetRevisionId: string,
    actor: Actor,
    operationId: string
  ): DesignRevision {
    if (actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agent cannot perform design rollback; human author acceptance required"
      );
    }

    const targetRev = this.#store.getDesignRevision(targetRevisionId);
    if (!targetRev) {
      throw new NarrativeAuthorityError("REVISION_NOT_FOUND", `Target DesignRevision '${targetRevisionId}' not found`);
    }

    const currentRev = this.#store.getCurrentAcceptedDesignRevision(scope);
    const currentArtifacts = currentRev?.artifacts ?? [];
    const targetArtifacts = targetRev.artifacts;

    const currentMap = new Map(currentArtifacts.map((a) => [a.id, a]));
    const targetMap = new Map(targetArtifacts.map((a) => [a.id, a]));

    const added: DesignArtifact[] = [];
    const updated: DesignArtifact[] = [];
    const removed: string[] = [];

    for (const [id, artifact] of targetMap) {
      if (!currentMap.has(id)) {
        added.push(artifact);
      } else {
        const cur = currentMap.get(id)!;
        if (JSON.stringify(cur) !== JSON.stringify(artifact)) {
          updated.push(artifact);
        }
      }
    }

    for (const id of currentMap.keys()) {
      if (!targetMap.has(id)) {
        removed.push(id);
      }
    }

    const changeSet: DesignChangeSet = {
      baseRevisionId: currentRev?.id ?? null,
      added,
      updated,
      removed
    };

    const propId = `rollback-prop-${operationId}`;
    const proposal = this.#store.createDesignProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: currentRev?.id ?? null,
      changeSet,
      actor,
      operationId: propId
    });

    const revision = this.#store.acceptDesignProposal({
      proposalId: proposal.id,
      actor,
      operationId,
      expectedCurrentRevisionId: currentRev?.id ?? null
    });
    this.#coordinator?.onDesignAccepted(scope);
    return revision;
  }

  getCurrentAcceptedDesignRevision(scope: ProjectBranch): DesignRevision | null {
    return this.#store.getCurrentAcceptedDesignRevision(scope);
  }

  getDesignRevision(id: string): DesignRevision | null {
    return this.#store.getDesignRevision(id);
  }

  listDesignRevisions(scope: ProjectBranch): DesignRevision[] {
    return this.#store.listDesignRevisions(scope);
  }

  getDesignArtifact(scope: ProjectBranch, artifactId: string): DesignArtifact | null {
    const current = this.#store.getCurrentAcceptedDesignRevision(scope);
    if (!current) return null;
    return current.artifacts.find((a) => a.id === artifactId) ?? null;
  }

  listDesignArtifacts(scope: ProjectBranch, domain?: DesignDomain): DesignArtifact[] {
    const current = this.#store.getCurrentAcceptedDesignRevision(scope);
    if (!current) return [];
    if (!domain) return [...current.artifacts];
    return current.artifacts.filter((a) => a.domain === domain);
  }

  listConstraints(scope: ProjectBranch, type?: DesignConstraintType): DesignConstraint[] {
    const current = this.#store.getCurrentAcceptedDesignRevision(scope);
    if (!current) return [];
    const all = current.artifacts.flatMap((a) => a.constraints);
    if (!type) return all;
    return all.filter((c) => c.type === type);
  }
}
