import type {
  Actor,
  DurableOperation,
  LogicalRole,
  OperationCheckpoint,
  OperationStatus,
  ProjectBranch,
  RoleOutput,
  WorkflowDefinition,
  WorkflowState,
  WorkflowStepDefinition
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { OperationManager } from "./operation-manager.js";
import { computeRevisionFingerprint } from "./checkpoint-manager.js";
import type { AgentOperationRunner } from "./agent-operation-runner.js";

export const BUILTIN_WORKFLOWS: Record<string, WorkflowDefinition> = {
  RESEARCH_TO_ARCHITECT: {
    workflowType: "RESEARCH_TO_ARCHITECT",
    name: "Research to Architecture Workflow",
    steps: [
      {
        stepId: "step-research",
        role: "RESEARCHER",
        taskTemplate: "Conduct narrative world truth and consistency research"
      },
      {
        stepId: "step-architect",
        role: "ARCHITECT",
        taskTemplate: "Propose design updates based on research findings",
        requiresReviewGate: true
      }
    ]
  },
  PLAN_WRITE_CRITIQUE: {
    workflowType: "PLAN_WRITE_CRITIQUE",
    name: "Plan-Write-Critique-Analyze Workflow",
    steps: [
      {
        stepId: "step-plan",
        role: "PLANNER",
        taskTemplate: "Structure chapter plan and plot nodes"
      },
      {
        stepId: "step-write",
        role: "WRITER",
        taskTemplate: "Draft chapter content according to active plan"
      },
      {
        stepId: "step-critique",
        role: "CRITIC",
        taskTemplate: "Verify narrative coherence and consistency"
      },
      {
        stepId: "step-analyze",
        role: "REVISION_ANALYST",
        taskTemplate: "Synthesize findings into author review package",
        requiresReviewGate: true
      }
    ]
  },
  DRIFT_TO_REPLAN: {
    workflowType: "DRIFT_TO_REPLAN",
    name: "Drift Detection to Replan Workflow",
    steps: [
      {
        stepId: "step-drift",
        role: "REVISION_ANALYST",
        taskTemplate: "Detect realization drift against accepted plan"
      },
      {
        stepId: "step-replan",
        role: "PLANNER",
        taskTemplate: "Generate structured replan alternatives for author review",
        requiresReviewGate: true
      }
    ]
  }
};

export interface StartWorkflowInput {
  workflowId: string;
  workflowType: string;
  scope: ProjectBranch;
  actor: Actor;
  initialDescription?: string;
  customDefinition?: WorkflowDefinition;
}

export interface StepExecutionHandler {
  (
    step: WorkflowStepDefinition,
    stepOp: DurableOperation,
    previousArtifactIds: readonly string[]
  ): Promise<{ output: RoleOutput; artifactIds?: readonly string[] }>;
}

/**
 * Workflow Engine.
 * Coordinates multi-role, durable Agent workflows (Section 8 of SPEC-W3-L02).
 * Enforces step isolation, child operation provenance, checkpoint recovery,
 * and guarantees that Author Review Gates can never be bypassed (Scenario 10, 15, 20).
 */
export class WorkflowEngine {
  #manager: OperationManager;
  #runner?: AgentOperationRunner | undefined;
  #workflowStates = new Map<string, WorkflowState>();

  constructor(manager: OperationManager, runner?: AgentOperationRunner | undefined) {
    this.#manager = manager;
    this.#runner = runner;
  }

  getDefinition(workflowType: string, custom?: WorkflowDefinition): WorkflowDefinition {
    if (custom) return custom;
    const def = BUILTIN_WORKFLOWS[workflowType];
    if (!def) {
      throw new NarrativeAuthorityError("WORKFLOW_NOT_FOUND", `Unknown workflow type: ${workflowType}`);
    }
    return def;
  }

  async startWorkflow(
    input: StartWorkflowInput,
    stepHandler?: StepExecutionHandler
  ): Promise<WorkflowState> {
    const def = this.getDefinition(input.workflowType, input.customDefinition);
    const initialStep = def.steps[0];
    if (!initialStep) {
      throw new NarrativeAuthorityError("INVALID_WORKFLOW", `Workflow ${input.workflowType} has no steps`);
    }

    // Bind current kernel revisions for the root operation
    const currentBinding = this.#manager.revisionGuard.getCurrentBinding(input.scope);

    // Create root operation representing the workflow
    const rootOp = this.#manager.createOperation({
      operationId: input.workflowId,
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      taskType: input.workflowType,
      role: initialStep.role,
      actor: input.actor,
      taskDescription: input.initialDescription ?? `Workflow: ${def.name}`,
      revisionBinding: currentBinding,
      idempotencyKey: `wf-${input.workflowId}`
    });

    const state: WorkflowState = {
      workflowId: input.workflowId,
      workflowType: input.workflowType,
      currentStepIndex: 0,
      currentStepId: initialStep.stepId,
      status: "RUNNING",
      stepOperationIds: [],
      generatedArtifactIds: [],
      waitingForReviewGate: false
    };
    this.#workflowStates.set(input.workflowId, state);

    // Formally start operation: QUEUED -> RUNNING in durable storage
    await this.#manager.startOperation(input.workflowId);

    return this.executeSteps(state, def, stepHandler, input.scope, input.actor);
  }

  async executeSteps(
    state: WorkflowState,
    def: WorkflowDefinition,
    stepHandler: StepExecutionHandler | undefined,
    scope: ProjectBranch,
    actor: Actor
  ): Promise<WorkflowState> {
    let currentState = { ...state };
    const stepOps = [...currentState.stepOperationIds];
    const artifactIds = [...currentState.generatedArtifactIds];

    while (currentState.currentStepIndex < def.steps.length) {
      // --- PHASE A: Pre-flight checks before step execution ---
      // 1. Check root operation status before step execution
      const rootOpBefore = this.#manager.getOperation(currentState.workflowId);
      if (rootOpBefore && (rootOpBefore.status === "PAUSED" || rootOpBefore.status === "CANCELLED" || rootOpBefore.status === "FAILED" || rootOpBefore.status === "STALE" || rootOpBefore.status === "WAITING_FOR_REVIEW")) {
        currentState = {
          ...currentState,
          status: rootOpBefore.status,
          stepOperationIds: Object.freeze([...stepOps]),
          generatedArtifactIds: Object.freeze([...artifactIds])
        };
        this.#workflowStates.set(currentState.workflowId, currentState);
        return currentState;
      }

      // 2. Check root operation baseline revision freshness
      const rootStalenessBefore = this.#manager.verifyRevisionBinding(currentState.workflowId);
      if (rootStalenessBefore.isStale) {
        await this.#manager.markOperationStale(currentState.workflowId, `Stale root revision baseline before step ${def.steps[currentState.currentStepIndex]?.stepId}: ${rootStalenessBefore.reason}`);
        currentState = {
          ...currentState,
          status: "STALE",
          stepOperationIds: Object.freeze([...stepOps]),
          generatedArtifactIds: Object.freeze([...artifactIds])
        };
        this.#workflowStates.set(currentState.workflowId, currentState);
        return currentState;
      }

      const step = def.steps[currentState.currentStepIndex]!;

      // Create child operation with explicit parent provenance (Scenario 15)
      const childOpId = `${currentState.workflowId}-step-${currentState.currentStepIndex}-${step.stepId}`;
      const currentBinding = this.#manager.revisionGuard.getCurrentBinding(scope);

      const childOp = this.#manager.createOperation({
        operationId: childOpId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        taskType: step.stepId,
        role: step.role,
        actor,
        taskDescription: step.taskTemplate,
        parentOperationId: currentState.workflowId,
        revisionBinding: currentBinding,
        idempotencyKey: `wf-child-${childOpId}`
      });

      let runningChildOp: DurableOperation;
      let result: { output: RoleOutput; artifactIds?: readonly string[] };

      if (childOp.status === "COMPLETED") {
        runningChildOp = childOp;
        if (!childOp.finalOutput) {
          throw new NarrativeAuthorityError("INVALID_STATE", `Child operation ${childOpId} is COMPLETED but has no finalOutput`);
        }
        result = {
          output: childOp.finalOutput,
          artifactIds
        };
      } else {
        runningChildOp = await this.#manager.startOperation(childOpId);

        // Check child revision freshness before step execution
        const staleness = this.#manager.verifyRevisionBinding(childOpId);
        if (staleness.isStale) {
          await this.#manager.markOperationStale(currentState.workflowId, `Stale revisions at step ${step.stepId}: ${staleness.reason}`);
          currentState = {
            ...currentState,
            status: "STALE",
            stepOperationIds: Object.freeze([...stepOps]),
            generatedArtifactIds: Object.freeze([...artifactIds])
          };
          this.#workflowStates.set(currentState.workflowId, currentState);
          return currentState;
        }

        // Execute step handler asynchronously
        if (stepHandler) {
          result = await stepHandler(step, runningChildOp, artifactIds);
        } else if (this.#runner) {
          const runRes = await this.#runner.runAgentOperation({
            operationId: childOpId,
            projectId: scope.projectId,
            branchId: scope.branchId,
            taskType: step.stepId,
            role: step.role,
            actor,
            taskDescription: step.taskTemplate,
            parentOperationId: currentState.workflowId,
            idempotencyKey: `wf-child-${childOpId}`,
            requiresReviewGate: step.requiresReviewGate
          });
          if (runRes.operation.status === "FAILED" || runRes.operation.status === "CANCELLED") {
            const reason = runRes.operation.failureReason ?? `Step ${step.stepId} failed`;
            if (runRes.operation.status === "CANCELLED") {
              await this.#manager.cancelOperation(currentState.workflowId, reason);
            } else {
              await this.#manager.failOperation(currentState.workflowId, reason);
            }
            currentState = {
              ...currentState,
              status: runRes.operation.status,
              stepOperationIds: Object.freeze([...stepOps]),
              generatedArtifactIds: Object.freeze([...artifactIds])
            };
            this.#workflowStates.set(currentState.workflowId, currentState);
            return currentState;
          }
          const childEffects = this.#manager.store.listIdempotentSideEffects(childOpId);
          const childArtifactIds = childEffects
            .map((e) => e.artifactId)
            .filter((id): id is string => typeof id === "string");
          if ((runRes.output as any)?.artifact?.id && !childArtifactIds.includes((runRes.output as any).artifact.id)) {
            childArtifactIds.push((runRes.output as any).artifact.id);
          }
          if ((runRes.output as any)?.proposal?.id && !childArtifactIds.includes((runRes.output as any).proposal.id)) {
            childArtifactIds.push((runRes.output as any).proposal.id);
          }
          if ((runRes.output as any)?.draft?.id && !childArtifactIds.includes((runRes.output as any).draft.id)) {
            childArtifactIds.push((runRes.output as any).draft.id);
          }
          result = { output: runRes.output, artifactIds: childArtifactIds };
        } else {
          throw new NarrativeAuthorityError("HANDLER_MISSING", `No stepHandler or AgentOperationRunner provided for step ${step.stepId}`);
        }

        if (result.output.kind === "STALE_OPERATION") {
          const reason = result.output.changedRevisions.join(", ") || `Step ${step.stepId} encountered stale revisions`;
          await this.#manager.markOperationStale(currentState.workflowId, reason);
          currentState = {
            ...currentState,
            status: "STALE",
            stepOperationIds: Object.freeze([...stepOps]),
            generatedArtifactIds: Object.freeze([...artifactIds])
          };
          this.#workflowStates.set(currentState.workflowId, currentState);
          return currentState;
        }
      }

      // --- PHASE B: Post-execution verification BEFORE commit ---
      // 1. Re-check root operation status from storage (e.g. paused/cancelled in flight)
      const rootOpAfter = this.#manager.getOperation(currentState.workflowId);
      if (rootOpAfter && (rootOpAfter.status === "PAUSED" || rootOpAfter.status === "CANCELLED" || rootOpAfter.status === "FAILED" || rootOpAfter.status === "STALE" || rootOpAfter.status === "WAITING_FOR_REVIEW")) {
        currentState = {
          ...currentState,
          status: rootOpAfter.status,
          stepOperationIds: Object.freeze([...stepOps]),
          generatedArtifactIds: Object.freeze([...artifactIds])
        };
        this.#workflowStates.set(currentState.workflowId, currentState);
        return currentState;
      }

      // 2. Re-check root and child revision freshness after execution
      const rootStalenessAfter = this.#manager.verifyRevisionBinding(currentState.workflowId);
      const childStalenessAfter = this.#manager.verifyRevisionBinding(childOpId);
      if (rootStalenessAfter.isStale || childStalenessAfter.isStale) {
        const reason = rootStalenessAfter.reason ?? childStalenessAfter.reason;
        await this.#manager.markOperationStale(currentState.workflowId, `Revision baseline changed during step ${step.stepId}: ${reason}`);
        currentState = {
          ...currentState,
          status: "STALE",
          stepOperationIds: Object.freeze([...stepOps]),
          generatedArtifactIds: Object.freeze([...artifactIds])
        };
        this.#workflowStates.set(currentState.workflowId, currentState);
        return currentState;
      }

      // --- PHASE C: Commit step results, effects, and advance checkpoint ---
      if (result.artifactIds) {
        for (const artId of result.artifactIds) {
          if (!artifactIds.includes(artId)) {
            artifactIds.push(artId);
          }
        }
      }

      // Mark child operation completed with output if not already completed
      const currentChildOp = this.#manager.getOperation(childOpId);
      if (currentChildOp && currentChildOp.status !== "COMPLETED") {
        await this.#manager.completeOperation(childOpId, result.output);
      }
      stepOps.push(childOpId);

      // Save step checkpoint
      this.#manager.checkpointManager.saveCheckpoint({
        operationId: currentState.workflowId,
        stepIndex: currentState.currentStepIndex + 1,
        currentRole: step.role,
        boundRevisionFingerprint: computeRevisionFingerprint(currentBinding),
        artifacts: artifactIds,
        completedEffects: stepOps
      });

      // Check Author Review Gate (Scenario 20: 完整 workflow 不绕过 Author Gate)
      if (step.requiresReviewGate) {
        await this.#manager.setWaitingForReview(currentState.workflowId, {
          completedStepId: step.stepId,
          role: step.role,
          outputKind: result.output.kind,
          generatedArtifactIds: artifactIds
        });

        currentState = {
          ...currentState,
          currentStepIndex: currentState.currentStepIndex + 1,
          status: "WAITING_FOR_REVIEW",
          stepOperationIds: Object.freeze([...stepOps]),
          generatedArtifactIds: Object.freeze([...artifactIds]),
          waitingForReviewGate: true
        };
        this.#workflowStates.set(currentState.workflowId, currentState);
        return currentState;
      }

      currentState = {
        ...currentState,
        currentStepIndex: currentState.currentStepIndex + 1,
        stepOperationIds: Object.freeze([...stepOps]),
        generatedArtifactIds: Object.freeze([...artifactIds])
      };
      this.#workflowStates.set(currentState.workflowId, currentState);
    }

    // All steps completed
    await this.#manager.completeOperation(currentState.workflowId, {
      kind: "REVISION_PROPOSAL",
      proposal: {
        id: `rev-prop-${currentState.workflowId}`,
        operationId: currentState.workflowId,
        role: def.steps[def.steps.length - 1]!.role,
        title: `Workflow ${def.name} Completed`,
        summary: `Workflow ${def.name} completed successfully`,
        affectedArtifacts: artifactIds,
        recommendedAction: "AUTHOR_DECISION",
        proposedChanges: {},
        createdAt: Date.now()
      }
    });

    currentState = {
      ...currentState,
      status: "COMPLETED",
      waitingForReviewGate: false
    };
    this.#workflowStates.set(currentState.workflowId, currentState);
    return currentState;
  }

  getWorkflowState(workflowId: string): WorkflowState | null {
    const mem = this.#workflowStates.get(workflowId);
    if (mem) return mem;

    const op = this.#manager.getOperation(workflowId);
    if (!op) return null;

    const checkpoint = this.#manager.checkpointManager.getLatestCheckpoint(workflowId);
    const stepIndex = checkpoint ? checkpoint.stepIndex : 0;
    const artifacts = checkpoint?.generatedArtifactIds ?? [];
    const stepOps = checkpoint?.completedToolEffectIds ?? [];

    let def: WorkflowDefinition | null = null;
    try {
      def = this.getDefinition(op.taskType);
    } catch {
      // ignore
    }
    const currentStepId = def?.steps[stepIndex]?.stepId ?? (stepIndex >= (def?.steps.length ?? 0) ? "completed" : "initial");

    const reconstructed: WorkflowState = {
      workflowId: op.operationId,
      workflowType: op.taskType,
      currentStepIndex: stepIndex,
      currentStepId,
      status: op.status,
      stepOperationIds: Object.freeze(stepOps),
      generatedArtifactIds: Object.freeze(artifacts),
      waitingForReviewGate: op.status === "WAITING_FOR_REVIEW"
    };

    this.#workflowStates.set(workflowId, reconstructed);
    return reconstructed;
  }

  async resumeWorkflow(
    workflowId: string,
    stepHandler?: StepExecutionHandler,
    customDefinition?: WorkflowDefinition
  ): Promise<WorkflowState> {
    const state = this.getWorkflowState(workflowId);
    if (!state) throw new NarrativeAuthorityError("NOT_FOUND", `Workflow ${workflowId} not found`);
    const op = this.#manager.getOperation(workflowId);
    if (!op) throw new NarrativeAuthorityError("NOT_FOUND", `Operation ${workflowId} not found`);

    if (state.status === "WAITING_FOR_REVIEW" || state.waitingForReviewGate || op.status === "WAITING_FOR_REVIEW") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Workflow ${workflowId} is waiting for author review; must be resolved via resolveReviewGate, cannot resume directly.`
      );
    }
    if (op.status === "COMPLETED" || op.status === "CANCELLED" || op.status === "FAILED") {
      throw new NarrativeAuthorityError(
        "INVALID_STATE",
        `[INVALID_STATE] Cannot resume workflow in terminal status ${op.status}`
      );
    }

    const def = this.getDefinition(state.workflowType, customDefinition);
    const scope: ProjectBranch = { projectId: op.projectId, branchId: op.branchId };

    let resumedOp = op;
    if (op.status === "PAUSED") {
      resumedOp = await this.#manager.resumeOperation(workflowId);
    } else {
      const validation = this.#manager.verifyRevisionBinding(workflowId);
      if (validation.isStale) {
        resumedOp = await this.#manager.markOperationStale(workflowId, validation.reason ?? "Baseline drifted");
      }
    }
    if (resumedOp.status === "STALE") {
      const staleState: WorkflowState = {
        ...state,
        status: "STALE",
        waitingForReviewGate: false
      };
      this.#workflowStates.set(workflowId, staleState);
      return staleState;
    }
    if (resumedOp.status !== "RUNNING") {
      return state;
    }

    const updatedState: WorkflowState = {
      ...state,
      status: "RUNNING",
      waitingForReviewGate: false
    };
    this.#workflowStates.set(workflowId, updatedState);
    return this.executeSteps(updatedState, def, stepHandler, scope, op.actor);
  }

  // --- Author Gate Review Resolution (Human Author Only) ---
  async resolveReviewGate(
    workflowId: string,
    author: Actor,
    decision: "ACCEPT" | "REJECT",
    reason?: string,
    resumeOptions?: {
      stepHandler?: StepExecutionHandler;
      customDefinition?: WorkflowDefinition;
    }
  ): Promise<WorkflowState> {
    if (author.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot accept or bypass Author Review Gates; human author approval required."
      );
    }

    const state = this.getWorkflowState(workflowId);
    if (!state) throw new NarrativeAuthorityError("NOT_FOUND", `Workflow ${workflowId} not found`);

    if (decision === "ACCEPT") {
      const op = this.#manager.getOperation(workflowId);
      if (!op) throw new NarrativeAuthorityError("NOT_FOUND", `Operation ${workflowId} not found`);
      const def = this.getDefinition(state.workflowType, resumeOptions?.customDefinition);

      // If steps remain, stepHandler is required to continue execution; cannot bypass remaining steps
      if (state.currentStepIndex < def.steps.length) {
        if (!resumeOptions?.stepHandler) {
          throw new NarrativeAuthorityError(
            "INVALID_INPUT",
            `[INVALID_INPUT] Workflow ${workflowId} has ${def.steps.length - state.currentStepIndex} remaining step(s); a continuation stepHandler is required.`
          );
        }
        const scope: ProjectBranch = { projectId: op.projectId, branchId: op.branchId };
        await this.#manager.resumeFromReview({ operationId: workflowId, actor: author });
        const updatedState: WorkflowState = {
          ...state,
          status: "RUNNING",
          waitingForReviewGate: false
        };
        this.#workflowStates.set(workflowId, updatedState);
        return this.executeSteps(updatedState, def, resumeOptions.stepHandler, scope, op.actor);
      }

      await this.#manager.resumeFromReview({ operationId: workflowId, actor: author });
      await this.#manager.completeOperation(workflowId, {
        kind: "REVISION_PROPOSAL",
        proposal: {
          id: `rev-prop-${workflowId}-accepted`,
          operationId: workflowId,
          role: "REVISION_ANALYST",
          title: `Author Accepted Workflow ${workflowId}`,
          summary: `Author accepted review: ${reason ?? "Approved"}`,
          affectedArtifacts: state.generatedArtifactIds,
          recommendedAction: "AUTHOR_DECISION",
          proposedChanges: {},
          createdAt: Date.now()
        }
      });
      const updated: WorkflowState = {
        ...state,
        status: "COMPLETED",
        waitingForReviewGate: false
      };
      this.#workflowStates.set(workflowId, updated);
      return updated;
    } else {
      await this.#manager.cancelOperation(workflowId, reason ?? "Author rejected workflow review");
      const updated: WorkflowState = {
        ...state,
        status: "CANCELLED",
        waitingForReviewGate: false
      };
      this.#workflowStates.set(workflowId, updated);
      return updated;
    }
  }
}
