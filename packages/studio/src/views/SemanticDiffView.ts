import type {
  DesignProposal,
  DesignRevision,
  DesignSemanticDiff,
  PlanProposal,
  PlanRevision,
  PlanSemanticDiff
} from "@narrative-os/contracts";

/**
 * Semantic Diff View Presenter (Section 3 & 16 of SPEC-W3-L04).
 * Formats structured proposals into author-facing, understandable semantic diffs
 * instead of raw JSON dumps (Scenario 1 & 2).
 */
export class SemanticDiffView {
  renderDesignDiff(
    proposal: DesignProposal,
    baseRevision?: DesignRevision | null
  ): DesignSemanticDiff {
    const cs = proposal.changeSet;
    const addedArtifacts = (cs.added ?? []).map(a => ({
      id: a.id,
      name: a.name,
      domain: a.domain
    }));

    const updatedArtifacts = (cs.updated ?? []).map(u => ({
      id: u.id,
      name: u.name,
      changes: `Updated artifact '${u.name}' (${u.domain})`
    }));

    const removedArtifactIds = cs.removed ?? [];

    const constraintChanges: string[] = [];
    for (const a of cs.added ?? []) {
      if (a.constraints?.length) {
        constraintChanges.push(
          `Added constraints on '${a.name}': ${a.constraints.map(c => typeof c === "string" ? c : c.description).join(", ")}`
        );
      }
    }
    for (const u of cs.updated ?? []) {
      if (u.constraints?.length) {
        constraintChanges.push(
          `Updated constraints on '${u.name}': ${u.constraints.map(c => typeof c === "string" ? c : c.description).join(", ")}`
        );
      }
    }

    const visibilityChanges: string[] = [];
    for (const a of cs.added ?? []) {
      if (a.secretMetadata) {
        visibilityChanges.push(
          `Artifact '${a.name}' marked with secret level ${a.secretMetadata.visibilityLevel}`
        );
      }
    }
    for (const u of cs.updated ?? []) {
      if (u.secretMetadata) {
        visibilityChanges.push(
          `Artifact '${u.name}' updated secret level ${u.secretMetadata.visibilityLevel}`
        );
      }
    }

    const summaryParts: string[] = [];
    if (addedArtifacts.length > 0) summaryParts.push(`Added ${addedArtifacts.length} artifact(s)`);
    if (updatedArtifacts.length > 0) summaryParts.push(`Modified ${updatedArtifacts.length} artifact(s)`);
    if (removedArtifactIds.length > 0) summaryParts.push(`Removed ${removedArtifactIds.length} artifact(s)`);
    if (visibilityChanges.length > 0) summaryParts.push(`${visibilityChanges.length} confidentiality rule(s)`);

    return Object.freeze({
      addedArtifacts: Object.freeze(addedArtifacts),
      updatedArtifacts: Object.freeze(updatedArtifacts),
      removedArtifactIds: Object.freeze(removedArtifactIds),
      constraintChanges: Object.freeze(constraintChanges),
      visibilityChanges: Object.freeze(visibilityChanges),
      summary: summaryParts.join("; ") || "No design changes."
    });
  }

  renderPlanDiff(
    proposal: PlanProposal,
    baseRevision?: PlanRevision | null
  ): PlanSemanticDiff {
    const cs = proposal.changeSet;
    const addedArcs = (cs.addedArcs ?? []).map(a => a.title);
    const addedPlotNodes = (cs.addedPlotNodes ?? []).map(p => ({
      id: p.id,
      title: p.title
    }));
    const modifiedChapters = (cs.updatedChapterContracts ?? []).map(c => c.id);

    const dependencyChanges: string[] = [];
    for (const p of cs.addedPlotNodes ?? []) {
      if (p.dependencies?.length) {
        dependencyChanges.push(`Plot node '${p.title}' depends on [${p.dependencies.join(", ")}]`);
      }
      if (p.unlocks?.length) {
        dependencyChanges.push(`Plot node '${p.title}' unlocks [${p.unlocks.join(", ")}]`);
      }
    }
    for (const p of cs.updatedPlotNodes ?? []) {
      if (p.dependencies?.length) {
        dependencyChanges.push(`Plot node '${p.title}' dependencies updated to [${p.dependencies.join(", ")}]`);
      }
      if (p.unlocks?.length) {
        dependencyChanges.push(`Plot node '${p.title}' unlocks updated to [${p.unlocks.join(", ")}]`);
      }
    }

    let affectedRegion = "Local narrative scope";
    if (cs.addedPlotNodes?.length || cs.updatedPlotNodes?.length) {
      const affectedCount = (cs.addedPlotNodes?.length ?? 0) + (cs.updatedPlotNodes?.length ?? 0);
      affectedRegion = `Impacts narrative progression with ${affectedCount} plot node change(s)`;
    }

    const summaryParts: string[] = [];
    if (addedArcs.length > 0) summaryParts.push(`Added ${addedArcs.length} story arc(s)`);
    if (addedPlotNodes.length > 0) summaryParts.push(`Added ${addedPlotNodes.length} plot node(s)`);
    if (modifiedChapters.length > 0) summaryParts.push(`Updated ${modifiedChapters.length} chapter contract(s)`);
    if (dependencyChanges.length > 0) summaryParts.push(`${dependencyChanges.length} dependency update(s)`);

    return Object.freeze({
      addedArcs: Object.freeze(addedArcs),
      addedPlotNodes: Object.freeze(addedPlotNodes),
      modifiedChapters: Object.freeze(modifiedChapters),
      dependencyChanges: Object.freeze(dependencyChanges),
      affectedRegion,
      summary: summaryParts.join("; ") || "No plan changes."
    });
  }
}
