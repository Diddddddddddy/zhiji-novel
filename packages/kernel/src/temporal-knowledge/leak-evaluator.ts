import type {
  EvaluateKnowledgeLeakInput,
  KnowledgeLeakEvaluation,
  NarrativeStore,
  ProjectBranch
} from "@narrative-os/contracts";

export class LeakEvaluator {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  evaluateLeak(input: EvaluateKnowledgeLeakInput): KnowledgeLeakEvaluation {
    const scope: ProjectBranch = { projectId: input.projectId, branchId: input.branchId };

    // 2. Check Design secrets for explicit author-level visibility policy
    const design = this.#store.getCurrentAcceptedDesignRevision(scope);
    if (design) {
      for (const artifact of design.artifacts) {
        if (artifact.secretMetadata && (artifact.secretMetadata.secretId === input.propositionId || artifact.secretMetadata.propositionId === input.propositionId)) {
          const secret = artifact.secretMetadata;
          if (secret.visibilityLevel === "AUTHOR_ONLY") {
            return {
              propositionId: input.propositionId,
              requestedByPovEntityId: input.povCharacterEntityId,
              boundaryChapterId: input.boundaryChapterId,
              visibility: "FORBIDDEN",
              reason: "Proposition is an AUTHOR_ONLY design secret",
              allowedRoles: secret.allowedRoles
            };
          }
          if (secret.visibilityLevel === "ROLE_SCOPED") {
            return {
              propositionId: input.propositionId,
              requestedByPovEntityId: input.povCharacterEntityId,
              boundaryChapterId: input.boundaryChapterId,
              visibility: "FORBIDDEN",
              reason: "Character role is not authorized for this ROLE_SCOPED secret",
              allowedRoles: secret.allowedRoles
            };
          }
        }
      }
    }


    // 1. Check Character Knowledge projection
    const knowledge = this.#store.getCharacterKnowledge(
      scope,
      input.povCharacterEntityId,
      input.propositionId,
      {
        canonRevisionId: input.canonRevisionId,
        boundaryChapterId: input.boundaryChapterId
      }
    );

    if (knowledge) {
      if (knowledge.state === "KNOWS" || knowledge.state === "BELIEVES") {
        return {
          propositionId: input.propositionId,
          requestedByPovEntityId: input.povCharacterEntityId,
          boundaryChapterId: input.boundaryChapterId,
          visibility: "VISIBLE",
          reason: `Character ${knowledge.state.toLowerCase()} this proposition`
        };
      }
      if (knowledge.state === "SUSPECTS") {
        return {
          propositionId: input.propositionId,
          requestedByPovEntityId: input.povCharacterEntityId,
          boundaryChapterId: input.boundaryChapterId,
          visibility: "UNCERTAIN",
          reason: "Character only suspects this proposition; cannot be stated as established fact"
        };
      }
      if (knowledge.state === "MISUNDERSTANDS") {
        return {
          propositionId: input.propositionId,
          requestedByPovEntityId: input.povCharacterEntityId,
          boundaryChapterId: input.boundaryChapterId,
          visibility: "FORBIDDEN",
          reason: "Character misunderstands this proposition; truth cannot be leaked"
        };
      }
    }

    // Default: if proposition is not known to character, it is FORBIDDEN for POV
    return {
      propositionId: input.propositionId,
      requestedByPovEntityId: input.povCharacterEntityId,
      boundaryChapterId: input.boundaryChapterId,
      visibility: "FORBIDDEN",
      reason: "Proposition is unknown to POV character at current narrative boundary"
    };
  }
}
