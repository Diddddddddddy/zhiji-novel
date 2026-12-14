import type {
  Actor,
  ContextProfile,
  DurableOperation,
  LogicalRole,
  AgentExecutionMode,
  NarrativeAgentOperationType,
  ProjectBranch,
  ResolvedPromptBundle,
  RoleOutput
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { ModelProvider } from "../adapter/mock-model-provider.js";
import type { PiAgentAdapter, AgentRunResult } from "../adapter/pi-agent-adapter.js";
import type { OperationManager } from "./operation-manager.js";
import { computeRevisionFingerprint } from "./checkpoint-manager.js";

export interface RunAgentOperationInput {
  readonly operationId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly taskType: string;
  readonly role: LogicalRole;
  readonly operationType?: NarrativeAgentOperationType | undefined;
  readonly executionMode?: AgentExecutionMode | undefined;
  readonly actor: Actor;
  readonly taskDescription: string;
  readonly boundaryChapterId?: string | undefined;
  readonly chapterId?: string | undefined;
  readonly povCharacterEntityId?: string | undefined;
  readonly parentOperationId?: string | undefined;
  readonly idempotencyKey: string;
  readonly customProfile?: ContextProfile | undefined;
  readonly modelProvider?: ModelProvider | undefined;
  readonly maxTurns?: number | undefined;
  readonly requiresReviewGate?: boolean | undefined;
  readonly candidateOnly?: boolean | undefined;
  readonly resolvedPromptBundle?: ResolvedPromptBundle | undefined;
}

export interface AgentOperationRunResult {
  readonly operation: DurableOperation;
  readonly output: RoleOutput;
  readonly isReused: boolean;
  readonly agentResult?: AgentRunResult | undefined;
}

export class AgentOperationRunner {
  readonly #manager: OperationManager;
  readonly #adapter: PiAgentAdapter;

  constructor(manager: OperationManager, adapter: PiAgentAdapter) {
    this.#manager = manager;
    this.#adapter = adapter;
  }

  get manager(): OperationManager {
    return this.#manager;
  }

  get adapter(): PiAgentAdapter {
    return this.#adapter;
  }

  async runAgentOperation(input: RunAgentOperationInput): Promise<AgentOperationRunResult> {
    const scope: ProjectBranch = { projectId: input.projectId, branchId: input.branchId };
    const boundaryChapter = input.boundaryChapterId ?? input.chapterId ?? (input.role === "PLANNER" || input.role === "ARCHITECT" ? "PLAN_HEAD" : "1");

    // 1. Create or retrieve existing durable operation
    const currentBinding = this.#manager.revisionGuard.getCurrentBinding(scope);
    const createOpInput: Parameters<OperationManager["createOperation"]>[0] = {
      operationId: input.operationId,
      projectId: input.projectId,
      branchId: input.branchId,
      taskType: input.taskType,
      role: input.role,
      actor: input.actor,
      taskDescription: input.taskDescription,
      revisionBinding: currentBinding,
      idempotencyKey: input.idempotencyKey,
      ...(input.parentOperationId !== undefined ? { parentOperationId: input.parentOperationId } : {}),
      ...(input.chapterId !== undefined ? { chapterId: input.chapterId } : {})
    };
    const op = this.#manager.createOperation(createOpInput);

    // 2. Check if operation has already finished (recovery/re-entrance)
    if (op.status === "COMPLETED") {
      return {
        operation: op,
        output: op.finalOutput ?? {
          kind: "BLOCKED",
          reason: "Operation marked COMPLETED without finalOutput",
          requirements: "Re-run operation"
        },
        isReused: true
      };
    }

    if (op.status === "CANCELLED" || op.status === "FAILED" || op.status === "STALE") {
      return {
        operation: op,
        output: op.finalOutput ?? {
          kind: "BLOCKED",
          reason: `Operation is in terminal state ${op.status}`,
          requirements: "Re-run operation"
        },
        isReused: true
      };
    }

    if (op.status === "PAUSED") {
      return {
        operation: op,
        output: op.finalOutput ?? {
          kind: "BLOCKED",
          reason: "Operation is currently PAUSED",
          requirements: "Resume operation"
        },
        isReused: true
      };
    }

    // 3. Formally advance QUEUED -> RUNNING
    let runningOp = op;
    if (op.status === "QUEUED") {
      runningOp = await this.#manager.startOperation(input.operationId);
    }

    // 4. Validate baseline revisions
    const staleness = this.#manager.verifyRevisionBinding(input.operationId);
    if (staleness.isStale) {
      const staleOp = await this.#manager.markOperationStale(
        input.operationId,
        `Stale revision baseline prior to agent execution: ${staleness.reason}`
      );
      return {
        operation: staleOp,
        output: {
          kind: "STALE_OPERATION",
          changedRevisions: staleness.reason ? [staleness.reason] : [],
          recommendedAction: "RECONTEXTUALIZE_OR_REBASE"
        },
        isReused: false
      };
    }

    // 5. Connect abort controller for cancellation propagation
    const abortController = this.#manager.getOrCreateAbortController(input.operationId);

    // 6. Execute Pi role agent
    let agentResult: AgentRunResult;
    try {
      agentResult = await this.#adapter.runRoleAgent(
        {
          role: input.role,
          operationType: input.operationType,
          executionMode: input.executionMode,
          task: input.taskDescription,
          projectId: input.projectId,
          branchId: input.branchId,
          boundaryChapterId: boundaryChapter,
          povCharacterEntityId: input.povCharacterEntityId,
          revisions: runningOp.revisionBinding,
          customProfile: input.customProfile,
          modelProvider: input.modelProvider,
          operationId: input.operationId,
          actor: input.actor,
          maxTurns: input.maxTurns,
          idempotentExecutor: this.#manager.idempotentExecutor,
          eventBus: this.#manager.eventBus,
          candidateOnly: input.candidateOnly,
          resolvedPromptBundle: input.resolvedPromptBundle
        },
        abortController.signal
      );
    } catch (error) {
      // Check if cancelled/aborted
      const currentOp = this.#manager.getOperation(input.operationId);
      if (currentOp && (currentOp.status === "CANCELLED" || currentOp.status === "PAUSED")) {
        return {
          operation: currentOp,
          output: currentOp.finalOutput ?? {
            kind: "BLOCKED",
            reason: `Operation was ${currentOp.status}`,
            requirements: "Resume operation"
          },
          isReused: false
        };
      }
      const failureReason = error instanceof Error ? error.message : String(error);
      const failedOp = await this.#manager.failOperation(input.operationId, failureReason);
      return {
        operation: failedOp,
        output: {
          kind: "BLOCKED",
          reason: failureReason,
          requirements: "Resolve execution error"
        },
        isReused: false
      };
    }

    // 7. Post-execution status checks
    const currentOpAfter = this.#manager.getOperation(input.operationId);
    if (currentOpAfter && (currentOpAfter.status === "CANCELLED" || currentOpAfter.status === "PAUSED")) {
      return {
        operation: currentOpAfter,
        output: currentOpAfter.finalOutput ?? agentResult.output,
        isReused: false,
        agentResult
      };
    }

    // Check revision freshness post-execution
    const stalenessAfter = this.#manager.verifyRevisionBinding(input.operationId);
    if (stalenessAfter.isStale) {
      const staleOp = await this.#manager.markOperationStale(
        input.operationId,
        `Revision baseline changed during agent execution: ${stalenessAfter.reason}`
      );
      return {
        operation: staleOp,
        output: {
          kind: "STALE_OPERATION",
          changedRevisions: stalenessAfter.reason ? [stalenessAfter.reason] : [],
          recommendedAction: "RECONTEXTUALIZE_OR_REBASE"
        },
        isReused: false,
        agentResult
      };
    }

    // 8. Determine final state and review gate
    const output = agentResult.output;
    let finalOp: DurableOperation;

    if (input.requiresReviewGate) {
      finalOp = await this.#manager.setWaitingForReview(input.operationId, {
        role: input.role,
        output,
        provenance: agentResult.provenance
      });
    } else if (output.kind === "BLOCKED") {
      finalOp = await this.#manager.failOperation(input.operationId, output.reason ?? "Agent blocked");
    } else {
      finalOp = await this.#manager.completeOperation(input.operationId, output);
    }

    // 9. Save step checkpoint with real effect IDs, generated artifacts, and event sequence
    const sideEffects = this.#manager.store.listIdempotentSideEffects(input.operationId);
    const completedEffectIds = sideEffects.map((e) => e.idempotencyKey);
    const generatedArtifactIds = sideEffects
      .map((e) => e.artifactId)
      .filter((id): id is string => typeof id === "string");

    if ((output as any)?.artifact?.id && !generatedArtifactIds.includes((output as any).artifact.id)) {
      generatedArtifactIds.push((output as any).artifact.id);
    }
    if ((output as any)?.proposal?.id && !generatedArtifactIds.includes((output as any).proposal.id)) {
      generatedArtifactIds.push((output as any).proposal.id);
    }
    if ((output as any)?.bundle?.id && !generatedArtifactIds.includes((output as any).bundle.id)) {
      generatedArtifactIds.push((output as any).bundle.id);
    }
    if ((output as any)?.draft?.id && !generatedArtifactIds.includes((output as any).draft.id)) {
      generatedArtifactIds.push((output as any).draft.id);
    }
    if ((output as any)?.finding?.id && !generatedArtifactIds.includes((output as any).finding.id)) {
      generatedArtifactIds.push((output as any).finding.id);
    }
    if ((output as any)?.decision?.id && !generatedArtifactIds.includes((output as any).decision.id)) {
      generatedArtifactIds.push((output as any).decision.id);
    }

    const latestEventSeq = this.#manager.eventBus.getLatestSequence(input.operationId);

    this.#manager.checkpointManager.saveCheckpoint({
      operationId: input.operationId,
      stepIndex: 1,
      currentRole: input.role,
      boundRevisionFingerprint: computeRevisionFingerprint(runningOp.revisionBinding),
      completedEffects: completedEffectIds,
      artifacts: generatedArtifactIds,
      reviewState: input.requiresReviewGate ? { role: input.role, output } : undefined,
      lastDurableEventSequence: latestEventSeq
    });

    return {
      operation: finalOp,
      output,
      isReused: false,
      agentResult
    };
  }
}
