import type { NarrativeScope, ProjectBranch, Actor } from "./index.js";
import type { WorkspaceArtifact } from "./workspace-design.js";
import type { DesignProposal } from "./workspace-design.js";
import type { PlanProposal, PlanAlternative } from "./plan.js";
import type { WorkingDraft } from "./index.js";
import type { CandidateBundle } from "./compiler.js";
import type { ContextPackage, ContextProfile } from "./context.js";
import type { FindingResolutionInput } from "./studio.js";

export const LOGICAL_ROLES = [
  "RESEARCHER",
  "ARCHITECT",
  "PLANNER",
  "WRITER",
  "EXTRACTOR",
  "CRITIC",
  "REVISION_ANALYST",
  "DIRECTOR_ROUTER"
] as const;
export type LogicalRole = (typeof LOGICAL_ROLES)[number];

export const TOOL_CAPABILITIES = [
  "common:read",
  "workspace:read",
  "workspace:write",
  "design:read",
  "design:propose",
  "plan:read",
  "plan:propose",
  "manuscript:read",
  "manuscript:write",
  "review:read",
  "review:propose",
  "director:route"
] as const;
export type ToolCapability = (typeof TOOL_CAPABILITIES)[number];

export const ROLE_PERMISSION_ERRORS = [
  "ROLE_CAPABILITY_DENIED",
  "CROSS_SCOPE_TOOL_CALL",
  "STALE_OPERATION",
  "AUTHORITY_MUTATION_DENIED",
  "INVALID_REVISION_BINDING",
  "UNKNOWN_TOOL"
] as const;
export type RolePermissionError = (typeof ROLE_PERMISSION_ERRORS)[number];

export interface AgentRevisionBinding {
  readonly projectId: string;
  readonly branchId: string;
  readonly canonRevisionId: string | null;
  readonly designRevisionId: string | null;
  readonly planRevisionId: string | null;
  readonly sourceRevisionId?: string | null;
}

export interface ReviewFinding {
  readonly id: string;
  readonly role: LogicalRole;
  readonly severity: "INFO" | "WARNING" | "BLOCKING";
  readonly category: string;
  readonly message: string;
  readonly evidenceAnchorIds?: readonly string[];
  readonly targetScope?: string;
  readonly createdAt: number;
  readonly resolution?: FindingResolutionInput | null;
}

export interface RevisionProposal {
  readonly id: string;
  readonly operationId: string;
  readonly role: LogicalRole;
  readonly title: string;
  readonly summary: string;
  readonly affectedArtifacts: readonly string[];
  readonly recommendedAction: "REVISE_MANUSCRIPT" | "REPLAN" | "RETCON" | "AUTHOR_DECISION";
  readonly proposedChanges: Record<string, unknown>;
  readonly createdAt: number;
}

export interface RoutingDecision {
  readonly decisionId: string;
  readonly operationId: string;
  readonly chosenRole: LogicalRole;
  readonly nextTask: string;
  readonly inputArtifactId?: string;
  readonly rationale: string;
}

export type RoleOutput =
  | { kind: "RESEARCH_ARTIFACT"; artifact: WorkspaceArtifact }
  | { kind: "DESIGN_PROPOSAL"; proposal: DesignProposal }
  | { kind: "PLAN_PROPOSAL"; proposal: PlanProposal | PlanAlternative }
  | { kind: "WORKING_DRAFT"; draft: WorkingDraft }
  /** A Writer response intended for an author-controlled insertion.  It never
   * writes a WorkingDraft by itself. */
  | { kind: "TEXT_CANDIDATE"; text: string }
  | { kind: "EXTRACTION_CANDIDATE"; bundle: CandidateBundle }
  | { kind: "REVIEW_FINDING"; finding: ReviewFinding }
  | { kind: "REVISION_PROPOSAL"; proposal: RevisionProposal }
  | { kind: "ROUTING_DECISION"; decision: RoutingDecision }
  | { kind: "BLOCKED"; reason: string; requirements: string }
  | { kind: "STALE_OPERATION"; changedRevisions: readonly string[]; recommendedAction: "RECONTEXTUALIZE_OR_REBASE" }
  | { kind: "INVALID_STRUCTURED_OUTPUT"; reason: string; rawOutput?: string | undefined };

export interface AgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly capability: ToolCapability;
  readonly isSideEffect: boolean;
  readonly schema: Record<string, unknown>;
}

export interface ToolCallInvocation {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly operationId: string;
  readonly role: LogicalRole;
  readonly scope: ProjectBranch;
  readonly revisionBinding: AgentRevisionBinding;
}

export interface ToolCallResult<T = unknown> {
  readonly success: boolean;
  readonly data?: T;
  readonly error?: {
    readonly code: RolePermissionError | string;
    readonly message: string;
  };
}
