import type { NarrativeArtifact, ArtifactApplyResult, StudioSurface } from "@narrative-os/contracts";

export interface ArtifactApplyContext {
  readonly currentWorkingVersion: number;
  readonly appliedPayload?: unknown;
  readonly applyToManuscript?: (content: string) => void;
  readonly applyToDesign?: (entities: unknown) => void;
  readonly applyToPlan?: (nodes: unknown) => void;
}

export class ArtifactApplyService {
  /**
   * Applies an artifact to local working copy, protecting against silent overwriting of stale state.
   */
  apply(artifact: NarrativeArtifact, context: ArtifactApplyContext): ArtifactApplyResult {
    const targetSurface = this.targetSurface(artifact.kind);

    // Stale check
    if (
      artifact.baseWorkingVersion !== undefined &&
      context.currentWorkingVersion > artifact.baseWorkingVersion
    ) {
      return {
        success: false,
        isStale: true,
        targetSurface,
        requiresRebase: true,
        message: "STALE_ARTIFACT: Working copy has newer unsaved edits since this proposal was generated."
      };
    }

    const payloadToApply = (context.appliedPayload ?? artifact.payload) as any;

    switch (targetSurface) {
      case "MANUSCRIPT": {
        const text = (payloadToApply.content ?? payloadToApply.text ?? payloadToApply.draft) as string;
        if (typeof text !== "string" || !context.applyToManuscript) {
          return { success: false, isStale: false, targetSurface, message: "APPLY_REDUCER_REQUIRED: manuscript reducer was not provided." };
        }
        context.applyToManuscript(text);
        break;
      }
      case "DESIGN": {
        if (!context.applyToDesign) return { success: false, isStale: false, targetSurface, message: "APPLY_REDUCER_REQUIRED: design reducer was not provided." };
        context.applyToDesign(payloadToApply);
        break;
      }
      case "PLAN": {
        if (!context.applyToPlan) return { success: false, isStale: false, targetSurface, message: "APPLY_REDUCER_REQUIRED: plan reducer was not provided." };
        context.applyToPlan(payloadToApply);
        break;
      }
      default:
        return { success: false, isStale: false, targetSurface, message: "APPLY_REDUCER_REQUIRED: no reducer is registered for this surface." };
    }

    return {
      success: true,
      isStale: false,
      targetSurface,
      appliedPayload: payloadToApply,
      message: "Artifact applied to Working Copy. It remains uncommitted until formal save/proposal."
    };
  }

  targetSurface(kind: NarrativeArtifact["kind"]): StudioSurface {
    switch (kind) {
      case "DESIGN_PROPOSAL":
      case "RESEARCH_ARTIFACT":
        return "DESIGN";
      case "PLAN_PROPOSAL":
        return "PLAN";
      case "WORKING_DRAFT_CANDIDATE":
      case "REVISION_PROPOSAL":
        return "MANUSCRIPT";
      case "REVIEW_FINDING":
        return "REVIEW";
    }
  }
}
