import type {
  CreateArtifactInput,
  NarrativeArtifact,
  RevisionVector
} from "@narrative-os/contracts";
import type { ArtifactService } from "../artifact-service.js";
import type { WorkingContextService } from "../working-context-service.js";
import type { NarrativeKernel } from "@narrative-os/kernel";

export class PiArtifactBridge {
  readonly #artifactService: ArtifactService;
  readonly #workingContextService?: WorkingContextService | undefined;
  readonly #kernel: NarrativeKernel;

  constructor(
    artifactService: ArtifactService,
    kernel: NarrativeKernel,
    workingContextService?: WorkingContextService | undefined
  ) {
    this.#artifactService = artifactService;
    this.#kernel = kernel;
    this.#workingContextService = workingContextService;
  }

  handleToolExecution(
    sessionId: string,
    toolName: string,
    toolCallId: string,
    args: Record<string, unknown>,
    result: unknown,
    workingContextSnapshotId?: string | undefined
  ): NarrativeArtifact | null {
    if (!result || typeof result !== "object") return null;

    let kind: NarrativeArtifact["kind"] | null = null;
    let title = "";
    const res = result as any;

    if (
      toolName === "narrative_design_propose" ||
      toolName === "design_propose_change" ||
      res.proposalType === "DESIGN_PROPOSAL" ||
      res.kind === "DESIGN_PROPOSAL" ||
      (res.changes && Array.isArray(res.changes) && toolName.includes("design"))
    ) {
      kind = "DESIGN_PROPOSAL";
      title = res.title ?? res.description ?? `Design Proposal (${toolCallId.slice(0, 8)})`;
    } else if (
      toolName === "narrative_plan_propose" ||
      toolName === "plan_propose_change" ||
      res.proposalType === "PLAN_PROPOSAL" ||
      res.kind === "PLAN_PROPOSAL" ||
      (res.changes && Array.isArray(res.changes) && toolName.includes("plan"))
    ) {
      kind = "PLAN_PROPOSAL";
      title = res.title ?? res.description ?? `Plan Proposal (${toolCallId.slice(0, 8)})`;
    } else if (toolName === "narrative_draft_write" || res.kind === "WORKING_DRAFT_CANDIDATE" || toolName === "manuscript_patch_propose") {
      kind = "WORKING_DRAFT_CANDIDATE";
      title = res.title ?? `Working Draft (${toolCallId.slice(0, 8)})`;
    } else if (res.kind === "REVISION_PROPOSAL" || toolName === "narrative_replan_region") {
      kind = "REVISION_PROPOSAL";
      title = res.title ?? `Revision Proposal (${toolCallId.slice(0, 8)})`;
    }

    if (!kind) return null;

    const projectId = String(args.projectId ?? "");
    const branchId = String(args.branchId ?? "");

    let baseWorkingVersion = 1;
    let baseRevisions: RevisionVector = {
      canonRevisionId: null,
      designRevisionId: null,
      planRevisionId: null,
      sourceRevisionId: null
    };

    if (workingContextSnapshotId && this.#workingContextService) {
      const snap = this.#workingContextService.getSnapshot(workingContextSnapshotId);
      if (snap) {
        baseWorkingVersion = snap.workingVersion;
        baseRevisions = {
          canonRevisionId: snap.baseRevisions.canonRevisionId,
          designRevisionId: snap.baseRevisions.designRevisionId,
          planRevisionId: snap.baseRevisions.planRevisionId,
          sourceRevisionId: snap.baseRevisions.sourceRevisionId ?? null
        };
      }
    } else if (projectId && branchId) {
      const currentCanon = this.#kernel.getActiveNarrativeRevision({ projectId, branchId });
      const currentDesign = this.#kernel.design.getCurrentAcceptedDesignRevision({ projectId, branchId });
      const currentPlan = this.#kernel.plan.getCurrentAcceptedPlanRevision({ projectId, branchId });
      baseRevisions = {
        canonRevisionId: currentCanon?.activeRevisionId ?? null,
        designRevisionId: currentDesign?.id ?? null,
        planRevisionId: currentPlan?.id ?? null,
        sourceRevisionId: null
      };
    }

    const input: CreateArtifactInput = {
      sessionId,
      operationId: toolCallId,
      kind,
      title,
      baseSnapshotId: workingContextSnapshotId,
      baseWorkingVersion,
      baseRevisions,
      payload: res
    };

    return this.#artifactService.createArtifact(input);
  }
}
