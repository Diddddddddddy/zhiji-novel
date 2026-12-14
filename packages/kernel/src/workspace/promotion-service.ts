import type {
  CreatePromotionProposalInput,
  NarrativeStore,
  PromotionProposal
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export class PromotionService {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  proposePromotion(input: CreatePromotionProposalInput): PromotionProposal {
    if (!input.sourceArtifactIds || input.sourceArtifactIds.length === 0) {
      throw new NarrativeAuthorityError("INVALID_INPUT", "Promotion proposal must have at least one source artifact");
    }

    // Verify all source artifacts exist
    for (const sourceId of input.sourceArtifactIds) {
      const artifact = this.#store.getWorkspaceArtifact(sourceId);
      if (!artifact) {
        throw new NarrativeAuthorityError("ARTIFACT_NOT_FOUND", `Source workspace artifact '${sourceId}' not found`);
      }
    }

    return this.#store.createPromotionProposal(input);
  }

  getPromotionProposal(id: string): PromotionProposal | null {
    return this.#store.getPromotionProposal(id);
  }
}
