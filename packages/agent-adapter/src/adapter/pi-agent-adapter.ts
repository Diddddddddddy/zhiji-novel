import {
  type Actor,
  type AgentRevisionBinding,
  type CandidateBundle,
  type ContextPackage,
  type ContextProfile,
  type LogicalRole,
  type AgentExecutionMode,
  type NarrativeAgentOperationType,
  type NarrativeBoundary,
  type NarrativeScope,
  type NarrativeTaskBinding,
  type ResolvedPromptBundle,
  type RoleOutput,
  type ToolCallInvocation,
  recipeInstruction
} from "@narrative-os/contracts";
import type { NarrativeKernel } from "@narrative-os/kernel";
import { composePrompt, type ComposedPrompt, PROMPT_VERSION } from "../prompts/prompt-composer.js";
import { getRoleDefinition, type RoleDefinition } from "../roles/role-definitions.js";
import {
  FORBIDDEN_AUTHORITY_MUTATIONS,
  ToolPermissionGate,
  type CurrentKernelRevisions,
  type ToolGateValidationResult
} from "../gate/tool-permission-gate.js";
import { createNarrativeTools, type NarrativeToolDefinition, type ToolExecutionContext } from "../tools/narrative-tools.js";
import { MockModelProvider, type ModelMessage, type ModelProvider } from "./mock-model-provider.js";
import { hasRevisionChanged } from "../operations/revision-guard.js";
import { runPiRuntime } from "./pi-runtime.js";
import type { IdempotentEffectExecutor } from "../operations/idempotent-executor.js";
import type { OperationEventBus } from "../operations/event-bus.js";

export interface AgentExecutionHooks {
  readonly onModelStart?: () => void;
  readonly onModelEnd?: (usage?: { inputTokens: number; outputTokens: number }) => void;
  readonly onToolStart?: (toolName: string, toolCallId: string, args: Record<string, unknown>) => void;
  readonly onToolEnd?: (toolName: string, toolCallId: string, success: boolean, resultOrError?: unknown) => void;
}

export interface AgentRunOptions {
  readonly role: LogicalRole;
  readonly operationType?: NarrativeAgentOperationType | undefined;
  readonly executionMode?: AgentExecutionMode | undefined;
  readonly task: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly boundary?: NarrativeBoundary | string | undefined;
  readonly boundaryChapterId?: string | undefined;
  readonly povCharacterEntityId?: string | undefined;
  readonly revisions: AgentRevisionBinding;
  readonly customProfile?: ContextProfile | undefined;
  readonly contextPackage?: ContextPackage | undefined;
  readonly resolvedPromptBundle?: ResolvedPromptBundle | undefined;
  readonly modelProvider?: ModelProvider | undefined;
  readonly operationId?: string | undefined;
  readonly actor?: Actor | undefined;
  readonly maxTurns?: number | undefined;
  readonly idempotentExecutor?: IdempotentEffectExecutor | undefined;
  readonly eventBus?: OperationEventBus | undefined;
  readonly executionHooks?: AgentExecutionHooks | undefined;
  /** Produce author-inserted Writer text; never execute draft mutation tools. */
  readonly candidateOnly?: boolean | undefined;
}

export interface AgentRunProvenance {
  readonly role: LogicalRole;
  readonly model: {
    readonly provider: string;
    readonly model: string;
  };
  readonly promptVersion: string;
  readonly revisionBinding: AgentRevisionBinding;
  readonly toolCalls: readonly {
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly success: boolean;
    readonly error?: string | undefined;
  }[];
  readonly executedAt: number;
}

export interface AgentRunResult {
  readonly output: RoleOutput;
  readonly provenance: AgentRunProvenance;
  readonly transcript: readonly ModelMessage[];
  readonly contextPackage: ContextPackage;
  readonly prompt: ComposedPrompt;
}

export interface RoleAgentInstance {
  readonly role: LogicalRole;
  readonly roleDefinition: RoleDefinition;
  readonly contextPackage: ContextPackage;
  readonly prompt: ComposedPrompt;
  readonly allowedTools: readonly NarrativeToolDefinition[];
  readonly gate: ToolPermissionGate;
  run(signal?: AbortSignal | undefined): Promise<AgentRunResult>;
}

export class PiAgentAdapter {
  readonly #kernel: NarrativeKernel;
  readonly #gate: ToolPermissionGate;
  readonly #defaultModelProvider: ModelProvider;

  constructor(kernel: NarrativeKernel, defaultModelProvider?: ModelProvider | undefined) {
    this.#kernel = kernel;
    this.#gate = new ToolPermissionGate(this.#kernel);
    this.#defaultModelProvider = defaultModelProvider ?? new MockModelProvider();
  }

  get gate(): ToolPermissionGate {
    return this.#gate;
  }

  get kernel(): NarrativeKernel {
    return this.#kernel;
  }

  getCurrentKernelRevisions(scope: { projectId: string; branchId: string; boundaryChapterId?: string }): CurrentKernelRevisions {
    const active = this.#kernel.getActiveNarrativeRevision(scope);
    const design = this.#kernel.design.getCurrentAcceptedDesignRevision(scope);
    const plan = this.#kernel.plan.getCurrentAcceptedPlanRevision(scope);
    const chapterId = scope.boundaryChapterId;
    const source = chapterId ? this.#kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId }) : null;

    return {
      canonRevisionId: active?.activeRevisionId ?? null,
      designRevisionId: design?.id ?? null,
      planRevisionId: plan?.id ?? null,
      sourceRevisionId: source?.id ?? null
    };
  }

  createRoleAgent(options: AgentRunOptions): RoleAgentInstance {
    const roleDef = getRoleDefinition(options.role);
    const operationId = options.operationId ?? `op-${Date.now()}`;
    const actor: Actor = options.actor ?? { kind: "agent", id: `pi-${options.role.toLowerCase()}` };

    // Enforce role profile boundaries: only DIRECTOR_ROUTER can request custom profiles.
    // All other roles are strictly bound to their roleDef.defaultContextProfile.
    const effectiveProfile =
      options.role === "DIRECTOR_ROUTER"
        ? (options.customProfile ?? roleDef.defaultContextProfile)
        : roleDef.defaultContextProfile;

    const effectiveBoundary = options.boundary ?? options.boundaryChapterId ?? (options.role === "PLANNER" || options.role === "ARCHITECT" ? { kind: "PLAN_HEAD" } : undefined);
    const boundaryStr = typeof effectiveBoundary === "string"
      ? effectiveBoundary
      : (effectiveBoundary?.chapterId ?? effectiveBoundary?.kind ?? "PLAN_HEAD");

    const contextRequest = {
      projectId: options.projectId,
      branchId: options.branchId,
      canonRevisionId: options.revisions.canonRevisionId ?? "",
      designRevisionId: options.revisions.designRevisionId ?? "",
      planRevisionId: options.revisions.planRevisionId ?? "",
      ...(effectiveBoundary !== undefined ? { boundary: effectiveBoundary } : {}),
      boundaryChapterId: options.boundaryChapterId ?? boundaryStr,
      profile: effectiveProfile,
      taskDescription: options.task,
      ...(options.povCharacterEntityId ? { povCharacterEntityId: options.povCharacterEntityId } : {})
    };

    let contextPackage = options.contextPackage;
    if (contextPackage && options.role !== "DIRECTOR_ROUTER" && contextPackage.profile !== roleDef.defaultContextProfile) {
      contextPackage = undefined;
    }
    if (!contextPackage) {
      contextPackage = this.#kernel.contextCompiler.compile(contextRequest);
    }

    // 2. Compose Prompt
    const prompt = composePrompt({
      role: options.role,
      task: options.task,
      projectId: options.projectId,
      branchId: options.branchId,
      boundary: boundaryStr,
      canonRevisionId: options.revisions.canonRevisionId,
      designRevisionId: options.revisions.designRevisionId,
      planRevisionId: options.revisions.planRevisionId,
      povCharacterEntityId: options.povCharacterEntityId,
      profile: contextPackage.profile,
      allowedCapabilities: roleDef.capabilities,
      expectedOutput: roleDef.expectedOutputType,
      contextPackage,
      resolvedPromptBundle: options.resolvedPromptBundle
    });

    // 3. Register high-level tools filtered strictly by role allowlist
    const toolCtx: ToolExecutionContext = {
      ...(options.operationId ? { operationId: options.operationId } : {}),
      ...(options.actor ? { actor: options.actor } : {}),
      scope: {
        projectId: options.projectId,
        branchId: options.branchId,
        boundaryChapterId: options.boundaryChapterId
      }
    };
    const allToolsMap = createNarrativeTools(this.#kernel, toolCtx);
    const allowedTools: NarrativeToolDefinition[] = [];
    for (const toolName of roleDef.toolAllowlist) {
      const toolDef = allToolsMap.get(toolName);
      if (toolDef) {
        allowedTools.push(toolDef);
      }
    }

    return {
      role: options.role,
      roleDefinition: roleDef,
      contextPackage,
      prompt,
      allowedTools,
      gate: this.#gate,
      run: (signal?: AbortSignal | undefined) => this.runRoleAgent(options, signal)
    };
  }

  async runRoleAgent(options: AgentRunOptions, signal?: AbortSignal | undefined): Promise<AgentRunResult> {
    const instance = this.createRoleAgent(options);
    const model = options.modelProvider ?? this.#defaultModelProvider;
    const maxTurns = options.maxTurns ?? 5;
    const toolCtx: ToolExecutionContext = {
      ...(options.operationId ? { operationId: options.operationId } : {}),
      ...(options.actor ? { actor: options.actor } : {}),
      scope: {
        projectId: options.projectId,
        branchId: options.branchId,
        boundaryChapterId: options.boundaryChapterId
      }
    };
    const allToolsMap = createNarrativeTools(this.#kernel, toolCtx);

    // The legacy adapter is still used by the durable operation runner, but it
    // must obey the same formal task boundary as the native Pi session. This
    // binding is execution metadata only; it does not create a second story
    // authority or persist narrative state outside Kernel/Runtime storage.
    const taskBinding: NarrativeTaskBinding = {
      taskId: options.operationId ?? `task-${options.role.toLowerCase()}-${Date.now()}`,
      projectId: options.projectId,
      branchId: options.branchId,
      mode: options.role === "WRITER"
        ? "MANUSCRIPT_REWRITE"
        : options.role === "PLANNER"
          ? "OUTLINE_GENERATION"
          : options.role === "ARCHITECT"
            ? "WORLD_BUILDING_STRUCTURING"
            : options.role === "CRITIC" || options.role === "EXTRACTOR"
              ? "CHAPTER_AUDIT"
              : "DISCUSSION",
      role: options.role,
      input: {
        snapshotIds: [],
        primarySnapshotId: null,
        chapterId: options.boundaryChapterId ?? null
      },
      baseRevisions: {
        canonRevisionId: options.revisions.canonRevisionId,
        designRevisionId: options.revisions.designRevisionId,
        planRevisionId: options.revisions.planRevisionId,
        sourceRevisionId: options.revisions.sourceRevisionId ?? null
      },
      visibility: {
        contextProfile: instance.contextPackage.profile,
        narrativeBoundary: typeof options.boundary === "string"
          ? { kind: "CHAPTER", chapterId: options.boundary }
          : options.boundary ?? (options.boundaryChapterId
            ? { kind: "CHAPTER", chapterId: options.boundaryChapterId }
            : { kind: "PLAN_HEAD" }),
        allowAuthorOnlySecrets: options.role === "ARCHITECT" || options.role === "RESEARCHER",
        allowedSourceKinds: options.role === "WRITER"
          ? ["WORKING_CONTEXT", "CANON", "PLAN", "DESIGN", "EVIDENCE"]
          : ["WORKING_CONTEXT", "CANON", "PLAN", "DESIGN", "KNOWLEDGE", "EVIDENCE", "SOURCE"]
      },
      createdAt: Date.now()
    };

    const recipe = options.role === "ARCHITECT"
      ? recipeInstruction("WORLD_MARKDOWN")
      : options.role === "PLANNER"
        ? recipeInstruction("OUTLINE_MARKDOWN")
        : options.role === "EXTRACTOR" || options.role === "CRITIC"
          ? recipeInstruction("CHAPTER_AUDIT")
          : recipeInstruction("DISCUSSION");
    const userPrompt = `【结构化任务配方】\n${recipe}\n\n${instance.prompt.taskInstruction}\n\n---\n\n${instance.prompt.contextText}`;

    const toolCallRecords: {
      toolName: string;
      args: Record<string, unknown>;
      success: boolean;
      error?: string | undefined;
    }[] = [];

    let lastCreatedArtifact: any = null;
    let staleDetectedResult: ToolGateValidationResult | null = null;
    let gateBlockedResult: ToolGateValidationResult | null = null;

    const legacyCandidateOnly = options.candidateOnly === true && !options.operationType;
    const textDraft = options.executionMode === "TEXT_DRAFT";
    const allowedNames = new Set(instance.allowedTools.map((tool) => tool.name));
    const advertisedTools = legacyCandidateOnly ? [] : [...allToolsMap.values()].filter((tool) => {
      if (!allowedNames.has(tool.name)) return false;
      return !textDraft || !tool.isSideEffect;
    });
    const runtimeTools: NarrativeToolDefinition[] = [...allToolsMap.values()];
    for (const name of FORBIDDEN_AUTHORITY_MUTATIONS) {
      if (runtimeTools.some((t) => t.name === name)) continue;
      runtimeTools.push({
        name,
        description: "Internal hard-gate sentinel; never advertised to the model.",
        capability: "common:read",
        isSideEffect: true,
        isAuthorityMutation: true,
        schema: { type: "object", additionalProperties: true },
        execute: async () => {
          throw new Error(`Authority mutation tool '${name}' cannot execute.`);
        }
      });
    }

    const effectiveOpId = options.operationId ?? `op-${Date.now()}`;
    const effectiveActor: Actor = options.actor ?? { kind: "agent", id: `pi-${options.role.toLowerCase()}` };

    const messages: ModelMessage[] = signal?.aborted
      ? [{ role: "user", content: userPrompt }]
      : [...await runPiRuntime({
          systemPrompt: instance.prompt.systemPrompt,
          userPrompt,
          provider: model,
          advertisedTools,
          runtimeTools,
          maxTurns,
          signal,
          onModelStart: () => {
            options.executionHooks?.onModelStart?.();
            if (options.eventBus && options.operationId) {
              options.eventBus.publish(options.operationId, "model_started", { role: options.role });
            }
          },
          onModelEnd: (usage) => {
            options.executionHooks?.onModelEnd?.(usage);
            if (options.eventBus && options.operationId) {
              options.eventBus.publish(options.operationId, "model_completed", { role: options.role, usage });
            }
          },
          onToolStart: (toolName, toolCallId, args) => {
            options.executionHooks?.onToolStart?.(toolName, toolCallId, args);
            if (options.eventBus && options.operationId) {
              options.eventBus.publish(options.operationId, "tool_started", { toolCallId, args }, undefined, toolName);
            }
          },
          onToolEnd: (toolName, toolCallId, success, resultOrError) => {
            options.executionHooks?.onToolEnd?.(toolName, toolCallId, success, resultOrError);
            if (options.eventBus && options.operationId) {
              options.eventBus.publish(options.operationId, "tool_completed", { toolCallId, success }, undefined, toolName);
            }
          },
          beforeToolCall: (toolName, args, toolCallId) => {
            const toolDef = runtimeTools.find((tool) => tool.name === toolName);
            const currentRevisions = this.getCurrentKernelRevisions({
              projectId: options.projectId,
              branchId: options.branchId,
              ...(options.boundaryChapterId ? { boundaryChapterId: options.boundaryChapterId } : {})
            });
            const invocation: ToolCallInvocation = {
              toolName,
              args,
              operationId: effectiveOpId,
              role: options.role,
              scope: { projectId: options.projectId, branchId: options.branchId },
              revisionBinding: options.revisions
            };
            const gateDecision = this.#gate.validate(invocation, toolDef, currentRevisions);
            if (gateDecision.allowed) return undefined;

            if (gateDecision.errorCode === "STALE_OPERATION") {
              staleDetectedResult = gateDecision;
            } else {
              gateBlockedResult = gateDecision;
            }
            const error = `${gateDecision.errorCode}: ${gateDecision.errorMessage}`;
            toolCallRecords.push({ toolName, args, success: false, error });
            return { block: true, reason: error };
          },
          executeTool: async (tool, args, toolCallId) => {
            const toolCtx: ToolExecutionContext = {
              operationId: effectiveOpId,
              actor: effectiveActor,
              idempotentExecutor: options.idempotentExecutor,
              toolCallId,
              getTaskBinding: () => taskBinding
            };
            const runtimeToolMap = createNarrativeTools(this.#kernel, toolCtx);
            const targetTool = runtimeToolMap.get(tool.name) ?? tool;
            try {
              const data = await targetTool.execute({ ...args, ...(toolCallId ? { toolCallId } : {}) });
              lastCreatedArtifact = data;
              toolCallRecords.push({ toolName: tool.name, args, success: true });
              const artifactId = (data as any)?.id ?? (data as any)?.proposal?.id;
              if (artifactId && options.eventBus && options.operationId) {
                options.eventBus.publish(options.operationId, "artifact_created", { data }, artifactId, tool.name);
              }
              return { data, text: JSON.stringify(data) };
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              toolCallRecords.push({ toolName: tool.name, args, success: false, error: message });
              throw error;
            }
          }
        })];

    if (signal?.aborted) {
      const provenance: AgentRunProvenance = {
        role: options.role,
        model: {
          provider: model.providerId,
          model: model.modelId
        },
        promptVersion: PROMPT_VERSION,
        revisionBinding: options.revisions,
        toolCalls: toolCallRecords,
        executedAt: Date.now()
      };

      return {
        output: {
          kind: "BLOCKED",
          reason: "Agent execution was aborted by cancellation signal",
          requirements: "Re-run operation"
        },
        provenance,
        transcript: messages,
        contextPackage: instance.contextPackage,
        prompt: instance.prompt
      };
    }

    // Output Mapping to formal Kernel artifact / proposal contracts
    const output = (options.candidateOnly || options.executionMode === "TEXT_DRAFT")
      ? { kind: "TEXT_CANDIDATE" as const, text: [...messages].reverse().find((m) => m.role === "assistant")?.content ?? "" }
      : this.mapOutput({
      role: options.role,
      messages,
      lastCreatedArtifact,
      staleDetectedResult,
      gateBlockedResult,
      options
    });

    const provenance: AgentRunProvenance = {
      role: options.role,
      model: {
        provider: model.providerId,
        model: model.modelId
      },
      promptVersion: PROMPT_VERSION,
      revisionBinding: options.revisions,
      toolCalls: toolCallRecords,
      executedAt: Date.now()
    };

    return {
      output,
      provenance,
      transcript: messages,
      contextPackage: instance.contextPackage,
      prompt: instance.prompt
    };
  }

  private mapOutput(args: {
    role: LogicalRole;
    messages: ModelMessage[];
    lastCreatedArtifact: any;
    staleDetectedResult: ToolGateValidationResult | null;
    gateBlockedResult: ToolGateValidationResult | null;
    options: AgentRunOptions;
  }): RoleOutput {
    const { role, messages, lastCreatedArtifact, staleDetectedResult, gateBlockedResult, options } = args;

    // 1. Fresh Stale check against current kernel revisions
    const currentRevisions = this.getCurrentKernelRevisions({
      projectId: options.projectId,
      branchId: options.branchId,
      ...(options.boundaryChapterId ? { boundaryChapterId: options.boundaryChapterId } : {})
    });

    const changed: string[] = [];
    if (hasRevisionChanged(options.revisions.canonRevisionId, currentRevisions.canonRevisionId)) {
      changed.push(`Canon revision changed from ${options.revisions.canonRevisionId} to ${currentRevisions.canonRevisionId}`);
    }
    if (hasRevisionChanged(options.revisions.designRevisionId, currentRevisions.designRevisionId)) {
      changed.push(`Design revision changed from ${options.revisions.designRevisionId} to ${currentRevisions.designRevisionId}`);
    }
    if (hasRevisionChanged(options.revisions.planRevisionId, currentRevisions.planRevisionId)) {
      changed.push(`Plan revision changed from ${options.revisions.planRevisionId} to ${currentRevisions.planRevisionId}`);
    }
    if (
      options.revisions.sourceRevisionId !== undefined &&
      hasRevisionChanged(options.revisions.sourceRevisionId, currentRevisions.sourceRevisionId)
    ) {
      changed.push(`Source revision changed from ${options.revisions.sourceRevisionId} to ${currentRevisions.sourceRevisionId}`);
    }

    if (staleDetectedResult || changed.length > 0) {
      return {
        kind: "STALE_OPERATION",
        changedRevisions: staleDetectedResult?.changedRevisions ?? changed,
        recommendedAction: "RECONTEXTUALIZE_OR_REBASE"
      };
    }

    // 2. Blocked status
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    const assistantText = lastAssistant?.content ?? "";

    if (gateBlockedResult) {
      return {
        kind: "BLOCKED",
        reason: gateBlockedResult.errorMessage ?? "Gate blocked tool call",
        requirements: `Resolve gate violation ${gateBlockedResult.errorCode}`
      };
    }

    if (assistantText.includes("STATUS: BLOCKED")) {
      return {
        kind: "BLOCKED",
        reason: assistantText,
        requirements: "Author review or recontextualization needed"
      };
    }

    const opId = options.operationId ?? `op-${Date.now()}`;
    const actor: Actor = options.actor ?? { kind: "agent", id: `agent-${role.toLowerCase()}` };

    // 3. Map based on role output contract, validating any fallback action via ToolPermissionGate
    switch (role) {
      case "RESEARCHER": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && "type" in lastCreatedArtifact) {
          return { kind: "RESEARCH_ARTIFACT", artifact: lastCreatedArtifact };
        }
        const gateCheck = this.#gate.validate({
          toolName: "workspace_create",
          role,
          args: { fallback: true },
          operationId: opId,
          scope: { projectId: options.projectId, branchId: options.branchId },
          revisionBinding: options.revisions
        }, undefined, currentRevisions);
        if (!gateCheck.allowed) {
          return {
            kind: "BLOCKED",
            reason: gateCheck.errorMessage ?? "Role not permitted to create workspace artifact",
            requirements: `Resolve gate violation ${gateCheck.errorCode}`
          };
        }
        const artifact = this.#kernel.workspace.createArtifact({
          projectId: options.projectId,
          branchId: options.branchId,
          type: "RESEARCH",
          title: `Research Output - ${options.task.slice(0, 30)}`,
          content: assistantText,
          actor,
          operationId: opId,
          tags: ["research"],
          state: "ACTIVE"
        });
        return { kind: "RESEARCH_ARTIFACT", artifact };
      }

      case "ARCHITECT": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && "changeSet" in lastCreatedArtifact) {
          return { kind: "DESIGN_PROPOSAL", proposal: lastCreatedArtifact };
        }
        return {
          kind: "INVALID_STRUCTURED_OUTPUT",
          reason: "Architect did not invoke design_propose_change or provide valid structured design output",
          rawOutput: assistantText
        };
      }

      case "PLANNER": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && ("changeSet" in lastCreatedArtifact || "overlayChangeSet" in lastCreatedArtifact)) {
          return { kind: "PLAN_PROPOSAL", proposal: lastCreatedArtifact };
        }
        return {
          kind: "INVALID_STRUCTURED_OUTPUT",
          reason: "Planner did not invoke plan_propose_change or provide valid structured plan output",
          rawOutput: assistantText
        };
      }

      case "WRITER": {
        // Writer output is a reviewable candidate only.  The Studio reducer
        // owns selective application to a Working Context; this adapter must
        // never create or mutate a WorkingDraft as a fallback.
        return { kind: "TEXT_CANDIDATE", text: assistantText };
      }

      case "EXTRACTOR": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && "compileOperationId" in lastCreatedArtifact) {
          return { kind: "EXTRACTION_CANDIDATE", bundle: lastCreatedArtifact };
        }
        return {
          kind: "INVALID_STRUCTURED_OUTPUT",
          reason: "Extractor did not produce a valid extraction candidate bundle",
          rawOutput: assistantText
        };
      }

      case "CRITIC": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && "severity" in lastCreatedArtifact) {
          return { kind: "REVIEW_FINDING", finding: lastCreatedArtifact };
        }
        const finding = {
          id: `finding-${Date.now()}`,
          role: "CRITIC" as const,
          severity: "WARNING" as const,
          category: "CONTINUITY",
          message: assistantText,
          createdAt: Date.now()
        };
        return { kind: "REVIEW_FINDING", finding };
      }

      case "REVISION_ANALYST": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && "recommendedAction" in lastCreatedArtifact) {
          return { kind: "REVISION_PROPOSAL", proposal: lastCreatedArtifact };
        }
        const proposal = {
          id: `rev-proposal-${Date.now()}`,
          operationId: opId,
          role: "REVISION_ANALYST" as const,
          title: "Revision Proposal",
          summary: assistantText,
          affectedArtifacts: [],
          recommendedAction: "AUTHOR_DECISION" as const,
          proposedChanges: { summary: assistantText },
          createdAt: Date.now()
        };
        return { kind: "REVISION_PROPOSAL", proposal };
      }

      case "DIRECTOR_ROUTER": {
        if (lastCreatedArtifact && typeof lastCreatedArtifact === "object" && "chosenRole" in lastCreatedArtifact) {
          return { kind: "ROUTING_DECISION", decision: lastCreatedArtifact };
        }
        const decision = {
          decisionId: `route-${Date.now()}`,
          operationId: opId,
          chosenRole: "WRITER" as const,
          nextTask: assistantText,
          rationale: "Default routing from director"
        };
        return { kind: "ROUTING_DECISION", decision };
      }
    }
  }
}
