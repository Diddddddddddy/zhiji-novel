import type {
  Actor,
  DurableOperation,
  LogicalRole,
  ProjectBranch
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";
import type { OperationManager } from "./operation-manager.js";

export interface RouteDecision {
  readonly targetRole: LogicalRole;
  readonly workflowType?: string;
  readonly reason: string;
}

/**
 * Director / Router.
 * Section 9 of SPEC-W3-L02:
 * Can:
 * - Route incoming intent/finding to dedicated specialized role
 * - Create child operations with explicit provenance
 * - Select workflow type based on task nature
 * Cannot (Scenario 14):
 * - Possess all role tools or authoring tools
 * - Directly accept story authority or mutate Canon
 * - Combine multiple specialized prompts into a monolithic prompt
 */
export class DirectorRouter {
  #manager: OperationManager;

  constructor(manager: OperationManager) {
    this.#manager = manager;
  }

  route(taskDescription: string, taskType?: string): RouteDecision {
    const desc = taskDescription.toLowerCase();
    const type = (taskType ?? "").toLowerCase();

    if (type.includes("drift") || desc.includes("drift") || desc.includes("replan") || desc.includes("retcon")) {
      return {
        targetRole: "REVISION_ANALYST",
        workflowType: "DRIFT_TO_REPLAN",
        reason: "Task involves realization drift or replanning; routed to Revision Analyst and Drift-to-Replan workflow."
      };
    }

    if (type.includes("research") || desc.includes("world") || desc.includes("lore") || desc.includes("canon truth")) {
      return {
        targetRole: "RESEARCHER",
        workflowType: "RESEARCH_TO_ARCHITECT",
        reason: "Task requires worldbuilding, lore or canon consistency research; routed to Researcher."
      };
    }

    if (
      type.includes("write") ||
      type.includes("draft") ||
      desc.includes("write") ||
      desc.includes("draft") ||
      desc.includes("chapter") ||
      desc.includes("dialogue")
    ) {
      return {
        targetRole: "WRITER",
        workflowType: "PLAN_WRITE_CRITIQUE",
        reason: "Task requires narrative drafting; routed to Writer and Plan-Write-Critique pipeline."
      };
    }

    if (type.includes("critique") || desc.includes("review") || desc.includes("coherence")) {
      return {
        targetRole: "CRITIC",
        reason: "Task involves critique and review; routed to Critic."
      };
    }

    // Default to Researcher for unstructured inquiry
    return {
      targetRole: "RESEARCHER",
      reason: "General inquiry routed to Researcher for safe knowledge isolation."
    };
  }

  dispatch(input: {
    operationId: string;
    scope: ProjectBranch;
    actor: Actor;
    taskDescription: string;
    taskType?: string;
  }): { parentOperation: DurableOperation; childOperation: DurableOperation } {
    const decision = this.route(input.taskDescription, input.taskType);
    const currentBinding = this.#manager.revisionGuard.getCurrentBinding(input.scope);

    // Parent Director operation
    const parent = this.#manager.createOperation({
      operationId: input.operationId,
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      taskType: input.taskType ?? "director_dispatch",
      role: "DIRECTOR_ROUTER",
      actor: input.actor,
      taskDescription: `Director routing: ${input.taskDescription}`,
      revisionBinding: currentBinding,
      idempotencyKey: `director-parent-${input.operationId}`
    });

    // Child specialized operation
    const childId = `${input.operationId}-child-${decision.targetRole.toLowerCase()}`;
    const child = this.#manager.createOperation({
      operationId: childId,
      projectId: input.scope.projectId,
      branchId: input.scope.branchId,
      taskType: decision.workflowType ?? decision.targetRole.toLowerCase(),
      role: decision.targetRole,
      actor: input.actor,
      taskDescription: input.taskDescription,
      parentOperationId: input.operationId,
      revisionBinding: currentBinding,
      idempotencyKey: `director-child-${childId}`
    });

    return { parentOperation: parent, childOperation: child };
  }

  // Invariant: Director must NEVER accept authority (Scenario 14)
  acceptAuthority(): never {
    throw new NarrativeAuthorityError(
      "PERMISSION_DENIED",
      "Director can only route tasks and create child operations; cannot accept story authority."
    );
  }
}
