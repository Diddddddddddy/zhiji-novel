import type { NarrativeKernel } from "@narrative-os/kernel";
import type {
  Actor,
  NarrativeScope,
  SourceRevision,
  ValidatedChangeSetProposal,
  NarrativeRevision,
  ProjectBranch
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { DerivedWorker } from "./derived-worker.js";
import type { OperationManager } from "@narrative-os/agent-adapter";

export type AuthoringStage = "ACCEPTED" | "COMPILED" | "ACTIVATED" | "REVIEW_REQUIRED" | "FAILED";

export interface AcceptSourceAndCompileInput {
  readonly scope: NarrativeScope;
  readonly sourceRevisionId: string;
  readonly actor: Actor;
  readonly operationId?: string | undefined;
  readonly autoActivate?: boolean | undefined;
  readonly retconDecisionId?: string | null | undefined;
  readonly restorationDecisionId?: string | null | undefined;
  readonly semanticAnalysisRunId?: string | undefined;
  readonly semanticInterpretationVersion?: string | undefined;
}

export interface AuthoringPipelineResult {
  readonly operationId: string;
  readonly stage: AuthoringStage;
  readonly acceptedSourceRevision: SourceRevision;
  readonly proposal?: ValidatedChangeSetProposal | undefined;
  readonly activatedRevision?: NarrativeRevision | null | undefined;
  readonly failureReason?: string | undefined;
}

/**
 * Authoring Application Service (Section P6.3 of Project Surgical Repair Plan).
 * Coordinates the multi-stage Source -> Compile -> Validation Gate -> Canon Activation -> Derived Work pipeline.
 * Ensures:
 * - Failures preserve accepted Source Revision without pseudo-updating Canon.
 * - Blocking findings require Author Review and never contaminate Canon.
 * - Canon activation is atomic and triggers post-activation derived work.
 */
export class AuthoringService {
  readonly #kernel: NarrativeKernel;
  readonly #manager: OperationManager;
  readonly #derivedWorker: DerivedWorker;

  constructor(kernel: NarrativeKernel, manager: OperationManager, derivedWorker: DerivedWorker) {
    this.#kernel = kernel;
    this.#manager = manager;
    this.#derivedWorker = derivedWorker;
  }

  async acceptSourceAndCompile(input: AcceptSourceAndCompileInput): Promise<AuthoringPipelineResult> {
    const opId = input.operationId ?? `auth-pipeline-${Date.now()}`;
    const scope = input.scope;
    const projectBranch: ProjectBranch = { projectId: scope.projectId, branchId: scope.branchId };

    // 1. Verify source revision exists
    const sourceRev = this.#kernel.getReadBoundary().getSourceRevision(input.sourceRevisionId);
    if (!sourceRev) {
      throw new NarrativeAuthorityError(
        "NOT_FOUND",
        `Source revision ${input.sourceRevisionId} not found for project ${scope.projectId}`
      );
    }

    // 2. Accept Source Revision
    const acceptOpId = `${opId}-accept`;
    const accepted = this.#kernel.acceptSourceRevision({
      sourceRevisionId: input.sourceRevisionId,
      actor: input.actor,
      operationId: acceptOpId
    });

    // 3. Run Formal Compile
    const compileOpId = `${opId}-compile`;
    let proposal: ValidatedChangeSetProposal;
    try {
      proposal = await this.#kernel.compileFormal({
        sourceRevisionId: accepted.id,
        actor: input.actor,
        operationId: compileOpId,
        ...(input.semanticAnalysisRunId ? { semanticAnalysisRunId: input.semanticAnalysisRunId } : {}),
        ...(input.semanticInterpretationVersion ? { semanticInterpretationVersion: input.semanticInterpretationVersion } : {})
      });
    } catch (compileErr) {
      const msg = compileErr instanceof Error ? compileErr.message : String(compileErr);
      return {
        operationId: opId,
        stage: "FAILED",
        acceptedSourceRevision: accepted,
        failureReason: `Compilation failed: ${msg}`
      };
    }

    // 4. Check Validation Gate: are there unresolved blocking findings?
    const hasUnresolvedFindings = proposal.unresolvedFindings.length > 0;
    if (!proposal.isEligibleForCommit || hasUnresolvedFindings) {
      // Register findings as review items in workspace
      for (const finding of proposal.unresolvedFindings) {
        this.#kernel.createWorkspaceArtifact({
          id: `rev-item-${finding.id}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          type: "CRITIC_NOTE",
          title: `Validation Finding: ${finding.code}`,
          content: JSON.stringify({
            findingId: finding.id,
            code: finding.code,
            message: finding.message,
            severity: finding.severity,
            candidateId: finding.candidateId,
            sourceRevisionId: accepted.id,
            proposalId: proposal.id
          }),
          actor: input.actor,
          tags: ["review_item", "compiler_finding"],
          state: "ACTIVE",
          operationId: `${opId}-finding-${finding.id}`
        });
      }

      return {
        operationId: opId,
        stage: "REVIEW_REQUIRED",
        acceptedSourceRevision: accepted,
        proposal,
        activatedRevision: null
      };
    }

    // 5. Activation: If auto-activate requested and eligible
    let activatedRevision: NarrativeRevision | null = null;
    if (input.autoActivate) {
      const activateOpId = `${opId}-activate`;
      activatedRevision = this.#kernel.activateProposal({
        proposalId: proposal.id,
        retconDecisionId: input.retconDecisionId,
        restorationDecisionId: input.restorationDecisionId,
        actor: input.actor,
        operationId: activateOpId
      });

      // 6. Drain post-activation derived work (Impact, Knowledge, Realization, Context Cache)
      await this.#derivedWorker.drainPending(projectBranch);

      return {
        operationId: opId,
        stage: "ACTIVATED",
        acceptedSourceRevision: accepted,
        proposal,
        activatedRevision
      };
    }

    return {
      operationId: opId,
      stage: "COMPILED",
      acceptedSourceRevision: accepted,
      proposal,
      activatedRevision: null
    };
  }
}
