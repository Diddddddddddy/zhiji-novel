import type { NarrativeKernel } from "@narrative-os/kernel";
import type { AgentToolDefinition, LogicalRole } from "@narrative-os/contracts";
import {
  createNarrativeTools,
  type NarrativeToolDefinition,
  type ToolExecutionContext
} from "../tools/narrative-tools.js";
import {
  ToolPermissionGate,
  FORBIDDEN_AUTHORITY_MUTATIONS,
  type CurrentKernelRevisions
} from "../gate/tool-permission-gate.js";
import {
  listOfficialCommands,
  type NarrativeCommandDefinition
} from "./narrative-commands.js";

export interface NarrativeExtensionOptions {
  readonly kernel: NarrativeKernel;
  readonly gate?: ToolPermissionGate | undefined;
  readonly defaultRole?: LogicalRole | undefined;
}

/**
 * Official Narrative Domain Extension for Pi Agent Runtime.
 * Registers Narrative OS high-level tools into the Pi session/harness ecosystem
 * while enforcing hard kernel-level ToolPermissionGate invariants.
 *
 * Invariants:
 * 1. Third-party skills/extensions cannot grant themselves authority mutations.
 * 2. All proposals remain proposals until explicit author acceptance.
 * 3. Kernel truth is isolated from session history.
 */
export class NarrativeExtension {
  readonly #kernel: NarrativeKernel;
  readonly #gate: ToolPermissionGate;
  readonly #defaultRole: LogicalRole;

  constructor(options: NarrativeExtensionOptions) {
    this.#kernel = options.kernel;
    this.#gate = options.gate ?? new ToolPermissionGate(options.kernel);
    this.#defaultRole = options.defaultRole ?? "ARCHITECT";
  }

  get kernel(): NarrativeKernel {
    return this.#kernel;
  }

  get gate(): ToolPermissionGate {
    return this.#gate;
  }

  /**
   * Returns registered high-level Narrative tools guarded by ToolPermissionGate.
   */
  getTools(ctx?: ToolExecutionContext, role?: LogicalRole, currentRevisions?: CurrentKernelRevisions): Map<string, NarrativeToolDefinition> {
    const rawTools = createNarrativeTools(this.#kernel, ctx);
    const guardedTools = new Map<string, NarrativeToolDefinition>();
    const effectiveRole = role ?? this.#defaultRole;

    for (const [name, tool] of rawTools.entries()) {
      // Guard each tool execution
      const guardedTool: NarrativeToolDefinition = {
        ...tool,
        execute: async (args: Record<string, any>) => {
          // Verify against forbidden mutations
          if (FORBIDDEN_AUTHORITY_MUTATIONS.has(name) || tool.isAuthorityMutation) {
            throw new Error(`AUTHORITY_MUTATION_DENIED: Tool '${name}' cannot directly mutate narrative authority.`);
          }

          const scope = args.scope ?? (args.projectId ? {
            projectId: args.projectId,
            branchId: args.branchId ?? "main"
          } : ctx?.scope);
          if (!scope || !scope.projectId) {
            throw new Error(`MISSING_SCOPE: Tool '${name}' requires an explicit projectId and branchId.`);
          }
          const revisionBinding = {
            projectId: scope.projectId,
            branchId: scope.branchId,
            canonRevisionId: currentRevisions?.canonRevisionId ?? null,
            designRevisionId: currentRevisions?.designRevisionId ?? null,
            planRevisionId: currentRevisions?.planRevisionId ?? null,
            sourceRevisionId: currentRevisions?.sourceRevisionId ?? null
          };

          // Hard permission gate check
          const validation = this.#gate.validate(
            {
              toolName: name,
              role: effectiveRole,
              scope,
              revisionBinding,
              operationId: ctx?.operationId ?? `op-${Date.now()}`,
              args
            },
            tool,
            currentRevisions
          );


          if (!validation.allowed) {
            throw new Error(`TOOL_PERMISSION_DENIED: ${validation.errorMessage ?? validation.errorCode ?? "Permission denied"}`);
          }

          return tool.execute(args);
        }
      };

      guardedTools.set(name, guardedTool);
    }

    return guardedTools;
  }

  /**
   * Checks if a tool execution from any source (including third-party skills/extensions)
   * attempts to bypass authority boundaries.
   */
  assertToolAllowed(toolName: string): void {
    if (
      FORBIDDEN_AUTHORITY_MUTATIONS.has(toolName) ||
      toolName.startsWith("narrative_accept_") ||
      toolName.startsWith("narrative_activate_")
    ) {
      throw new Error(`AUTHORITY_GATE_VIOLATION: Tool '${toolName}' is forbidden from executing in Narrative OS agent runtime.`);
    }
  }

  /**
   * Returns official slash commands available in Pi Workbench.
   */
  getCommands(): readonly NarrativeCommandDefinition[] {
    return listOfficialCommands();
  }
}
