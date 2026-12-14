import type {
  DesignArtifact,
  DesignChangeSet,
  NarrativeStore
} from "@narrative-os/contracts";
import {
  mergeDesignArtifacts,
  validateMergedDesignArtifacts,
  type DesignValidationFinding,
  type MergeDesignArtifactsResult
} from "@narrative-os/contracts";

export type { DesignValidationFinding, MergeDesignArtifactsResult };

export class DesignValidator {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  mergeArtifacts(
    baseArtifacts: readonly DesignArtifact[],
    changeSet: DesignChangeSet
  ): MergeDesignArtifactsResult {
    return mergeDesignArtifacts(baseArtifacts, changeSet);
  }

  validateArtifacts(artifacts: readonly DesignArtifact[]): DesignValidationFinding[] {
    return validateMergedDesignArtifacts(artifacts);
  }

  validateChangeSet(
    changeSet: DesignChangeSet,
    baseArtifacts?: readonly DesignArtifact[]
  ): DesignValidationFinding[] {
    const base =
      baseArtifacts ??
      (changeSet.baseRevisionId ? this.#store.getDesignRevision(changeSet.baseRevisionId)?.artifacts : undefined) ??
      [];

    const mergeResult = mergeDesignArtifacts(base, changeSet);
    const findings: DesignValidationFinding[] = [...mergeResult.errors];

    const validationFindings = validateMergedDesignArtifacts(mergeResult.merged);
    findings.push(...validationFindings);

    return findings;
  }
}
