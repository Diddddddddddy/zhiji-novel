import {
  type AgentRevisionBinding,
  type AgentToolDefinition,
  type LogicalRole,
  type RolePermissionError,
  type ToolCallInvocation,
  NarrativeAuthorityError
} from "@narrative-os/contracts";
import { getRoleDefinition } from "../roles/role-definitions.js";
import { hasRevisionChanged } from "../operations/revision-guard.js";

export const FORBIDDEN_AUTHORITY_MUTATIONS = new Set<string>([
  "activate_proposal",
  "activateProposal",
  "narrative_activate_canon",
  "accept_source_revision",
  "acceptSourceRevision",
  "narrative_accept_source",
  "accept_design_proposal",
  "acceptDesignProposal",
  "narrative_accept_design",
  "accept_plan_proposal",
  "acceptPlanProposal",
  "narrative_accept_plan",
  "create_retcon_decision",
  "createRetconDecision",
  "narrative_accept_retcon",
  "restore_and_accept_source_revision",
  "restoreAndAcceptSourceRevision",
  "raw_sql",
  "sqlite_exec",
  "db_query",
  "execute_sql"
]);

export interface CurrentKernelRevisions {
  readonly canonRevisionId: string | null;
  readonly designRevisionId: string | null;
  readonly planRevisionId: string | null;
  readonly sourceRevisionId?: string | null;
}

export interface ToolGateValidationResult {
  readonly allowed: boolean;
  readonly errorCode?: RolePermissionError | undefined;
  readonly errorMessage?: string | undefined;
  readonly changedRevisions?: readonly string[] | undefined;
}

export class ToolPermissionGate {
  readonly #kernel?: any;

  constructor(kernel?: any) {
    this.#kernel = kernel;
  }

  /**
   * Performs hard validation of a requested tool call.
   * Does not throw, returns structured validation result.
   */
  validate(
    invocation: ToolCallInvocation,
    toolDef?: (AgentToolDefinition & { readonly isAuthorityMutation?: boolean | undefined }) | undefined,
    currentRevisions?: CurrentKernelRevisions | undefined
  ): ToolGateValidationResult {
    const { toolName, role, revisionBinding, args } = invocation;

    // 1. Hard check: Authority Mutation Denial
    if (FORBIDDEN_AUTHORITY_MUTATIONS.has(toolName) || toolDef?.isAuthorityMutation === true) {
      return {
        allowed: false,
        errorCode: "AUTHORITY_MUTATION_DENIED",
        errorMessage: `Authority mutation tool '${toolName}' cannot be executed by an Agent. Only human author actions can mutate authority.`
      };
    }

    // 2. Check Revision Binding validity
    if (!revisionBinding || !revisionBinding.projectId || !revisionBinding.branchId) {
      return {
        allowed: false,
        errorCode: "INVALID_REVISION_BINDING",
        errorMessage: "Agent revision binding must contain valid projectId and branchId."
      };
    }

    // 3. Extract and check scope boundaries according to actual tool request schemas
    const scopesToCheck: Array<{ projectId?: string | undefined; branchId?: string | undefined; source: string }> = [];

    const inspectScope = (obj: unknown, source: string) => {
      if (obj && typeof obj === "object") {
        const rec = obj as Record<string, unknown>;
        const pId = typeof rec.projectId === "string" ? rec.projectId : undefined;
        const bId = typeof rec.branchId === "string" ? rec.branchId : undefined;
        if (pId !== undefined || bId !== undefined) {
          const entry: { projectId?: string | undefined; branchId?: string | undefined; source: string } = { source };
          if (pId !== undefined) entry.projectId = pId;
          if (bId !== undefined) entry.branchId = bId;
          scopesToCheck.push(entry);
        }
      }
    };

    inspectScope(args, "top-level");
    inspectScope(args?.input, "input");
    inspectScope(args?.scope, "scope");
    inspectScope(args?.request, "request");
    inspectScope(args?.payload, "payload");

    // Check for conflicting scopes between parameters (e.g. outer scope shadowing nested input)
    for (let i = 0; i < scopesToCheck.length; i++) {
      for (let j = i + 1; j < scopesToCheck.length; j++) {
        const a = scopesToCheck[i]!;
        const b = scopesToCheck[j]!;
        if (a.projectId && b.projectId && a.projectId !== b.projectId) {
          return {
            allowed: false,
            errorCode: "CROSS_SCOPE_TOOL_CALL",
            errorMessage: `Conflicting project scopes specified: ${a.source} ('${a.projectId}') vs ${b.source} ('${b.projectId}').`
          };
        }
        if (a.branchId && b.branchId && a.branchId !== b.branchId) {
          return {
            allowed: false,
            errorCode: "CROSS_SCOPE_TOOL_CALL",
            errorMessage: `Conflicting branch scopes specified: ${a.source} ('${a.branchId}') vs ${b.source} ('${b.branchId}').`
          };
        }
      }
    }

    // Check against bound revision scope
    for (const s of scopesToCheck) {
      if (s.projectId && s.projectId !== revisionBinding.projectId) {
        return {
          allowed: false,
          errorCode: "CROSS_SCOPE_TOOL_CALL",
          errorMessage: `Tool call attempted on project '${s.projectId}', but agent is bound to '${revisionBinding.projectId}'.`
        };
      }
      if (s.branchId && s.branchId !== revisionBinding.branchId) {
        return {
          allowed: false,
          errorCode: "CROSS_SCOPE_TOOL_CALL",
          errorMessage: `Tool call attempted on branch '${s.branchId}', but agent is bound to '${revisionBinding.branchId}'.`
        };
      }
    }

    // Object ID ownership checks if kernel is available
    if (this.#kernel) {
      const readBoundary = this.#kernel.getReadBoundary?.();
      const isForeignScope = (value: { projectId?: string; branchId?: string } | null | undefined) =>
        !!value && (
          value.projectId !== revisionBinding.projectId ||
          value.branchId !== revisionBinding.branchId
        );
      if (args?.sourceRevisionId) {
        try {
          const rev = readBoundary?.getSourceRevision?.(args.sourceRevisionId);
          if (isForeignScope(rev)) {
            return {
              allowed: false,
              errorCode: "CROSS_SCOPE_TOOL_CALL",
              errorMessage: `Source revision '${args.sourceRevisionId}' belongs to project '${rev.projectId}', not bound '${revisionBinding.projectId}'.`
            };
          }
        } catch {}
      }
      if (args?.entityId) {
        try {
          const entity = readBoundary?.getEntity?.(args.entityId);
          if (isForeignScope(entity)) {
            return {
              allowed: false,
              errorCode: "CROSS_SCOPE_TOOL_CALL",
              errorMessage: `Entity '${args.entityId}' belongs to project '${entity.projectId}', not bound '${revisionBinding.projectId}'.`
            };
          }
        } catch {}
      }
      if (args?.evidenceAnchorId) {
        try {
          const evidence = readBoundary?.getEvidenceAnchor?.(args.evidenceAnchorId);
          const source = evidence ? readBoundary?.getSourceRevision?.(evidence.sourceRevisionId) : null;
          if (isForeignScope(source)) {
            return {
              allowed: false,
              errorCode: "CROSS_SCOPE_TOOL_CALL",
              errorMessage: `Evidence anchor '${args.evidenceAnchorId}' belongs to project '${source.projectId}', not bound '${revisionBinding.projectId}'.`
            };
          }
        } catch {}
      }
      if (args?.artifactId) {
        try {
          const art = this.#kernel.workspace?.getArtifact?.(args.artifactId);
          if (art && (art.projectId !== revisionBinding.projectId || art.branchId !== revisionBinding.branchId)) {
            return {
              allowed: false,
              errorCode: "CROSS_SCOPE_TOOL_CALL",
              errorMessage: `Artifact '${args.artifactId}' belongs to project '${art.projectId}', not bound '${revisionBinding.projectId}'.`
            };
          }
        } catch {}
      }
      if (args?.proposalId) {
        try {
          const prop = this.#kernel.getDesignProposal?.(args.proposalId);
          if (prop && (prop.projectId !== revisionBinding.projectId || prop.branchId !== revisionBinding.branchId)) {
            return {
              allowed: false,
              errorCode: "CROSS_SCOPE_TOOL_CALL",
              errorMessage: `Design proposal '${args.proposalId}' belongs to project '${prop.projectId}', not bound '${revisionBinding.projectId}'.`
            };
          }
        } catch {}
      }
    }

    // 4. Role Capability & Tool Allowlist check
    const roleDef = getRoleDefinition(role);
    if (!roleDef.toolAllowlist.includes(toolName)) {
      return {
        allowed: false,
        errorCode: "ROLE_CAPABILITY_DENIED",
        errorMessage: `Tool '${toolName}' is not in the allowlist for role '${role}'.`
      };
    }

    if (toolDef && !roleDef.capabilities.includes(toolDef.capability)) {
      return {
        allowed: false,
        errorCode: "ROLE_CAPABILITY_DENIED",
        errorMessage: `Capability '${toolDef.capability}' required by '${toolName}' is not granted to role '${role}'.`
      };
    }

    // 4b. Profile Elevation Denial for explore
    if (toolName === "narrative_explore") {
      const requestedProfile = (args?.request as any)?.profile ?? (args?.profile as string | undefined);
      if (requestedProfile && requestedProfile !== roleDef.defaultContextProfile && role !== "DIRECTOR_ROUTER") {
        return {
          allowed: false,
          errorCode: "ROLE_CAPABILITY_DENIED",
          errorMessage: `Role '${role}' cannot elevate context profile to '${requestedProfile}'. Bound profile is '${roleDef.defaultContextProfile}'.`
        };
      }
    }

    // 5. Stale Revision Detection (only checked for side-effect operations)
    if (toolDef?.isSideEffect && currentRevisions) {
      const changed: string[] = [];

      if (hasRevisionChanged(revisionBinding.canonRevisionId, currentRevisions.canonRevisionId)) {
        changed.push(`Canon revision changed from ${revisionBinding.canonRevisionId} to ${currentRevisions.canonRevisionId}`);
      }

      if (hasRevisionChanged(revisionBinding.designRevisionId, currentRevisions.designRevisionId)) {
        changed.push(`Design revision changed from ${revisionBinding.designRevisionId} to ${currentRevisions.designRevisionId}`);
      }

      if (hasRevisionChanged(revisionBinding.planRevisionId, currentRevisions.planRevisionId)) {
        changed.push(`Plan revision changed from ${revisionBinding.planRevisionId} to ${currentRevisions.planRevisionId}`);
      }

      if (hasRevisionChanged(revisionBinding.sourceRevisionId, currentRevisions.sourceRevisionId)) {
        changed.push(`Source revision changed from ${revisionBinding.sourceRevisionId} to ${currentRevisions.sourceRevisionId}`);
      }

      if (changed.length > 0) {
        return {
          allowed: false,
          errorCode: "STALE_OPERATION",
          errorMessage: `Bound revision has changed before side-effect '${toolName}': ${changed.join("; ")}`,
          changedRevisions: changed
        };
      }
    }

    return { allowed: true };
  }

  /**
   * Asserts that a tool call is permitted.
   * Throws NarrativeAuthorityError if not allowed.
   */
  assertPermitted(
    invocation: ToolCallInvocation,
    toolDef?: (AgentToolDefinition & { readonly isAuthorityMutation?: boolean | undefined }) | undefined,
    currentRevisions?: CurrentKernelRevisions | undefined
  ): void {
    const res = this.validate(invocation, toolDef, currentRevisions);
    if (!res.allowed) {
      throw new NarrativeAuthorityError(
        res.errorCode ?? "ROLE_CAPABILITY_DENIED",
        res.errorMessage ?? "Tool execution denied by permission gate",
        {
          toolName: invocation.toolName,
          role: invocation.role,
          changedRevisions: res.changedRevisions
        }
      );
    }
  }
}
