import type {
  ArtifactApplyPreparation,
  ArtifactApplyResultReceipt,
  NarrativeArtifact
} from "@narrative-os/contracts";
import type { ArtifactService } from "./artifact-service.js";

export class ArtifactApplyCoordinator {
  readonly #artifactService: ArtifactService;

  constructor(artifactService: ArtifactService) {
    this.#artifactService = artifactService;
  }

  prepare(
    artifactId: string,
    requestedWorkingVersion?: number,
    selectedChanges?: Record<string, boolean>
  ): ArtifactApplyPreparation {
    return this.#artifactService.prepareArtifactApply(
      artifactId,
      requestedWorkingVersion,
      selectedChanges
    );
  }

  saveResult(
    applyId: string,
    resultDTO: Record<string, unknown>,
    expectedWorkingVersion?: number
  ): ArtifactApplyResultReceipt {
    return this.#artifactService.saveApplyResult(
      applyId,
      resultDTO,
      expectedWorkingVersion
    );
  }

  ack(
    applyId: string,
    receiptId: string,
    resultSnapshotId?: string,
    resultWorkingVersion?: number,
    resultContentHash?: string
  ): NarrativeArtifact {
    return this.#artifactService.ackArtifactApply(
      applyId,
      receiptId,
      resultSnapshotId,
      resultWorkingVersion,
      resultContentHash
    );
  }

  fail(applyId: string, message: string): NarrativeArtifact {
    return this.#artifactService.failArtifactApply(applyId, message);
  }
}
