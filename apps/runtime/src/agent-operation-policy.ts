import { NarrativeAuthorityError, type AgentExecutionMode, type LogicalRole, type NarrativeAgentOperationType } from "@narrative-os/contracts";

export interface AgentOperationPolicy { readonly role: LogicalRole; readonly executionMode: AgentExecutionMode; }

const POLICY: Readonly<Record<NarrativeAgentOperationType, AgentOperationPolicy>> = {
  WRITER_CONTINUE_CHAPTER: { role: "WRITER", executionMode: "TEXT_DRAFT" }, WRITER_REWRITE_SELECTION: { role: "WRITER", executionMode: "TEXT_DRAFT" }, WRITER_EXPAND_BEAT: { role: "WRITER", executionMode: "TEXT_DRAFT" },
  ARCHITECT_PROPOSE_DESIGN_CHANGE: { role: "ARCHITECT", executionMode: "STRUCTURED_PROPOSAL" }, ARCHITECT_ANALYZE_DESIGN_CONFLICT: { role: "ARCHITECT", executionMode: "ANALYSIS" },
  PLANNER_PROPOSE_PLAN_CHANGE: { role: "PLANNER", executionMode: "STRUCTURED_PROPOSAL" }, PLANNER_PROPOSE_CHAPTER_CONTRACT: { role: "PLANNER", executionMode: "STRUCTURED_PROPOSAL" }, PLANNER_REPLAN_AFFECTED_REGION: { role: "PLANNER", executionMode: "STRUCTURED_PROPOSAL" },
  CRITIC_REVIEW_CHAPTER: { role: "CRITIC", executionMode: "REVIEW" }, REVISION_ANALYST_RETCON_ANALYSIS: { role: "REVISION_ANALYST", executionMode: "ANALYSIS" }, REVISION_ANALYST_PROPOSE_REPAIR: { role: "REVISION_ANALYST", executionMode: "STRUCTURED_PROPOSAL" },
  RESEARCHER_RESEARCH_TO_WORKSPACE: { role: "RESEARCHER", executionMode: "ANALYSIS" }
};

export function validateAgentOperation(operationType: NarrativeAgentOperationType | undefined, role: LogicalRole, executionMode: AgentExecutionMode | undefined): AgentOperationPolicy | undefined {
  if (!operationType) return undefined; // Temporary legacy adapter remains explicitly quarantined.
  const expected = POLICY[operationType];
  if (role !== expected.role || executionMode !== expected.executionMode) {
    throw new NarrativeAuthorityError("VALIDATION_FAILED", `Agent operation '${operationType}' requires ${expected.role}/${expected.executionMode}`);
  }
  return expected;
}
