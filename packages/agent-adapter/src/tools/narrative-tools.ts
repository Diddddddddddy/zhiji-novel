import type {
  Actor,
  AgentToolDefinition,
  CandidateBundle,
  DesignProposal,
  EvaluateKnowledgeLeakInput,
  PlanAlternative,
  PlanProposal,
  ReviewFinding,
  RevisionProposal,
  RoutingDecision,
  WorkspaceArtifact,
  NarrativeTaskBinding
} from "@narrative-os/contracts";
import {
  NarrativeAuthorityError,
  DESIGN_DOMAINS,
  PLAN_MATURITY_STATES
} from "@narrative-os/contracts";
import { normalizeNarrativeReadPolicy, type NarrativeKernel } from "@narrative-os/kernel";
import type { IdempotentEffectExecutor } from "../operations/idempotent-executor.js";

export interface NarrativeToolDefinition extends AgentToolDefinition {
  readonly isAuthorityMutation?: boolean | undefined;
  readonly allowInDiscussion?: boolean | undefined;
  readonly execute: (args: Record<string, any>) => Promise<unknown>;
}

export interface ToolExecutionContext {
  readonly operationId?: string | undefined;
  readonly actor?: Actor | undefined;
  readonly scope?: { projectId: string; branchId: string; boundaryChapterId?: string | undefined } | undefined;
  readonly idempotentExecutor?: IdempotentEffectExecutor | undefined;
  readonly toolCallId?: string | undefined;
  readonly getWorkingContextSnapshot?: ((projectId: string, branchId: string, surface?: string) => unknown) | undefined;
  /** Formal task binding. Read tools must not broaden this boundary. */
  readonly getTaskBinding?: (() => NarrativeTaskBinding | null) | undefined;
  readonly getBoundWorkingContextSnapshot?: (() => unknown) | undefined;
  readonly getRole?: (() => import("@narrative-os/contracts").LogicalRole) | undefined;
  readonly getDiscussionBoundary?: (() => { chapterId?: string | undefined; chapterOrder?: number | undefined; includeDraftOverlay?: boolean | undefined } | null) | undefined;
}

function resolveReadPolicy(
  ctx: ToolExecutionContext | undefined,
  kernel: NarrativeKernel,
  scope: { projectId: string; branchId: string },
  args: Record<string, any>
) {
  const task = ctx?.getTaskBinding?.() ?? null;
  const discBoundary = ctx?.getDiscussionBoundary?.() ?? null;
  const catalog = kernel.listChapterCatalog(scope);

  const normalized = normalizeNarrativeReadPolicy({
    catalog,
    role: ctx?.getRole?.(),
    taskBinding: task,
    discussionBoundary: discBoundary,
    requestedBoundaryChapterId:
      typeof args.boundaryChapterId === "string"
        ? args.boundaryChapterId
        : typeof args.chapterId === "string"
          ? args.chapterId
          : undefined,
    requestedBoundaryChapterOrder:
      typeof args.boundaryChapterOrder === "number"
        ? args.boundaryChapterOrder
        : typeof args.chapterOrder === "number"
          ? args.chapterOrder
          : undefined,
    requestedIncludeDraftOverlay:
      task ? false : typeof args.includeDraftOverlay === "boolean" ? args.includeDraftOverlay : undefined,
    requestedRevealSpoilers:
      typeof args.revealSpoilers === "boolean" ? args.revealSpoilers : undefined
  });

  return {
    task,
    role: normalized.role,
    allowSpoilers: normalized.allowSpoilers,
    revealSpoilers: normalized.revealSpoilers,
    sessionMaxOrder: normalized.sessionMaxOrder,
    effectiveBoundary: normalized.effectiveBoundary,
    includeDraftOverlay: task ? false : normalized.includeDraftOverlay,
    catalog: normalized.sortedCatalog
  };
}

const PLAN_SEMANTIC_ATOM_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    subjectEntityId: { type: "string" },
    predicateId: { type: "string" },
    objectEntityId: { type: "string" },
    objectValue: { type: "string" },
    qualifiers: { type: "object" },
    temporal: { type: "object" }
  },
  required: ["predicateId"]
} as const;

const PLAN_VOLUME_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" }, bookId: { type: "string" }, volumeNumber: { type: "number" }, title: { type: "string" },
    theme: { type: "string" }, entryCondition: { type: "string" }, exitCondition: { type: "string" },
    milestones: { type: "array", items: { type: "string" } }, targetChapterRange: { type: "object" }, hardConstraints: { type: "array", items: { type: "object" } }
  },
  required: ["id", "bookId", "volumeNumber", "title"]
} as const;

const PLAN_ARC_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" }, arcType: { type: "string" }, title: { type: "string" }, goal: { type: "string" },
    entryConditions: { type: "array", items: { type: "string" } }, exitConditions: { type: "array", items: { type: "string" } },
    entityIds: { type: "array", items: { type: "string" } }, plotNodeIds: { type: "array", items: { type: "string" } }, status: { type: "string" }
  },
  required: ["id", "arcType", "title", "goal", "plotNodeIds"]
} as const;

const PLAN_PLOT_NODE_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" }, arcId: { type: "string" }, title: { type: "string" }, intent: { type: "string" },
    preconditions: { type: "array", items: { type: "string" } }, expectedEffects: { type: "array", items: { type: "string" } },
    requiredOutcomes: { type: "array", items: { type: "string" } }, forbiddenOutcomes: { type: "array", items: { type: "string" } },
    conditions: { type: "array", items: PLAN_SEMANTIC_ATOM_SCHEMA }, effects: { type: "array", items: PLAN_SEMANTIC_ATOM_SCHEMA },
    outcomes: { type: "array", items: PLAN_SEMANTIC_ATOM_SCHEMA }, forbiddenOutcomeAtoms: { type: "array", items: PLAN_SEMANTIC_ATOM_SCHEMA },
    dependencies: { type: "array", items: { type: "string" } }, unlocks: { type: "array", items: { type: "string" } }, chapterPlacement: { type: "object" }
  },
  required: ["id", "arcId", "title", "intent", "dependencies", "unlocks"]
} as const;

const PLAN_CHAPTER_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" }, chapterNumber: { type: "number" }, primaryArcId: { type: "string" },
    supportingArcIds: { type: "array", items: { type: "string" } }, plotNodeIds: { type: "array", items: { type: "string" } },
    povCharacterEntityId: { type: "string" }, chapterGoal: { type: "string" }, progressionAmount: { type: "number" }, stoppingPoint: { type: "string" }, scenes: { type: "array", items: { type: "object" } }
  },
  required: ["id", "chapterNumber", "primaryArcId", "plotNodeIds", "chapterGoal"]
} as const;

function executeIdempotent<T>(
  ctx: ToolExecutionContext | undefined,
  opId: string,
  toolName: string,
  args: Record<string, any>,
  action: () => Promise<T>
): Promise<T> {
  if (!ctx?.idempotentExecutor) {
    return action();
  }
  const key =
    args.idempotencyKey ??
    args.toolCallId ??
    ctx.toolCallId ??
    `${opId}:${toolName}:${JSON.stringify(args, Object.keys(args).sort())}`;
  return ctx.idempotentExecutor.execute(String(key), opId, toolName, action, args);
}

export function createNarrativeTools(
  kernel: NarrativeKernel,
  ctx?: ToolExecutionContext
): Map<string, NarrativeToolDefinition> {
  const defaultActor: Actor = ctx?.actor ?? { kind: "agent", id: "narrative-agent-1" };
  const getOpId = (argsOpId?: string) => argsOpId ?? ctx?.operationId ?? `op-${Date.now()}`;
  const requireTask = (): NarrativeTaskBinding => {
    const task = ctx?.getTaskBinding?.();
    if (!task) throw new Error("TASK_BINDING_REQUIRED: narrative read/write tools require a formal task binding.");
    return task;
  };
  const requireSourceKind = (task: NarrativeTaskBinding, kind: NarrativeTaskBinding["visibility"]["allowedSourceKinds"][number]) => {
    if (!task.visibility.allowedSourceKinds.includes(kind)) {
      throw new Error(`VISIBILITY_DENIED: Task '${task.taskId}' cannot read '${kind}'.`);
    }
  };
  const requireBoundScope = (task: NarrativeTaskBinding, scope: { projectId?: string; branchId?: string; chapterId?: string }) => {
    if (scope.projectId !== task.projectId || scope.branchId !== task.branchId || (task.input.chapterId && scope.chapterId && scope.chapterId !== task.input.chapterId)) {
      throw new Error("TASK_BOUNDARY_VIOLATION: requested scope is outside the formal TaskBinding.");
    }
  };

  const isPastNarrativeBoundary = (task: NarrativeTaskBinding, chapterId?: string | null): boolean => {
    const boundaryChapterId = task.visibility.narrativeBoundary.chapterId;
    if (!boundaryChapterId || !chapterId) return false;
    const catalog = kernel.listChapterCatalog({ projectId: task.projectId, branchId: task.branchId });
    const getOrder = (cid: string): number => {
      const entry = catalog.find((c) => c.chapterId === cid);
      if (entry) return entry.narrativeOrder;
      const digits = cid.replace(/\D/g, "");
      return digits.length > 0 ? parseInt(digits, 10) : 999999;
    };
    return getOrder(chapterId) > getOrder(boundaryChapterId);
  };

  const tools = new Map<string, NarrativeToolDefinition>();

  // 1. narrative_explore (CodeGraph-style hybrid NovelGraph explore in DISCUSSION; formal explore in BOUND_TASK)
  tools.set("narrative_explore", {
    name: "narrative_explore",
    description: "像 CodeGraph 一样一次性检索小说设定、跨章状态卡（人数/位置/道具）、相关线索专题与带 Ch#P 编号的前文原文切片",
    capability: "common:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词、人物名、物品名或自然语言问题" },
        boundaryChapterId: { type: "string" },
        boundaryChapterOrder: { type: "integer", minimum: 1 },
        includeDraftOverlay: { type: "boolean" },
        maxParagraphs: { type: "integer", minimum: 1, maximum: 20 },
        includeBlastRadius: { type: "boolean" },
        detailMode: { type: "string", enum: ["FULL", "COMPACT", "POINTER"] },
        focusEntityIds: { type: "array", items: { type: "string" } },
        focusArcIds: { type: "array", items: { type: "string" } },
        budget: { type: "object" },
        request: { type: "object" }
      },
      required: []
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      if (task) {
        requireSourceKind(task, "SOURCE");
        const query = args.request ?? args;
        const projectId = task?.projectId;
        const branchId = task?.branchId;
        if (!projectId || !branchId) throw new Error("TASK_BINDING_REQUIRED: narrative_explore requires a bound project and branch.");
        return kernel.narrativeExplore.explore({
          projectId,
          branchId,
          query: query.query ?? "",
          boundary: task?.visibility.narrativeBoundary ?? { kind: "PLAN_HEAD" },
          ...(task?.visibility.contextProfile ? { profile: task.visibility.contextProfile } : {}),
          ...(query.detailMode ? { detailMode: query.detailMode } : {}),
          ...(query.focusEntityIds ? { focusEntityIds: query.focusEntityIds } : {}),
          ...(query.focusArcIds ? { focusArcIds: query.focusArcIds } : {}),
          ...(task?.visibility.povCharacterEntityId ? { povCharacterEntityId: task.visibility.povCharacterEntityId } : {}),
          ...(query.budget ? { budget: query.budget } : {})
        });
      }

      const projectId = String(args.projectId ?? args.scope?.projectId ?? ctx?.scope?.projectId ?? "");
      const branchId = String(args.branchId ?? args.scope?.branchId ?? ctx?.scope?.branchId ?? "main");
      if (!projectId) throw new Error("SCOPE_REQUIRED: projectId is required for narrative_explore.");
      const policy = resolveReadPolicy(ctx, kernel, { projectId, branchId }, args);

      return kernel.novelGraph.explore({
        projectId,
        branchId,
        query: String(args.query ?? args.request?.query ?? "").trim(),
        boundaryChapterOrder: policy.effectiveBoundary,
        includeDraftOverlay: policy.includeDraftOverlay,
        revealSpoilers: policy.revealSpoilers,
        ...(typeof args.maxParagraphs === "number" ? { maxParagraphs: args.maxParagraphs } : {}),
        includeBlastRadius: policy.role !== "WRITER" && Boolean(args.includeBlastRadius),
        role: policy.role
      });
    }
  });

  // 1b. narrative_state (CodeGraph-style current state slice)
  tools.set("narrative_state", {
    name: "narrative_state",
    description: "Read the current Narrative State slice (hard state, character knowledge, arcs, plot threads, voice profile) at a chapter boundary",
    capability: "common:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        chapterId: { type: "string" },
        includeKnowledge: { type: "boolean" },
        recentCanonLimit: { type: "number" }
      }
    },
    execute: async (args) => {
      const task = requireTask();
      const scope = { projectId: task.projectId, branchId: task.branchId };
      const boundaryChapterId = typeof args.chapterId === "string"
        ? args.chapterId
        : task.input.chapterId ?? task.visibility.narrativeBoundary.chapterId;
      return kernel.getNarrativeState(scope, {
        ...(boundaryChapterId ? { boundaryChapterId } : {}),
        ...(typeof args.includeKnowledge === "boolean" ? { includeKnowledge: args.includeKnowledge } : {}),
        ...(typeof args.recentCanonLimit === "number" ? { recentCanonLimit: args.recentCanonLimit } : {})
      });
    }
  });

  // 2. source_read
  tools.set("source_read", {
    name: "source_read",
    description: "Read accepted source revisions by revision ID or narrative scope",
    capability: "common:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        sourceRevisionId: { type: "string" },
        scope: { type: "object" }
      }
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "SOURCE");
      if (args.sourceRevisionId) {
        const revision = kernel.getReadBoundary().getSourceRevision(args.sourceRevisionId);
        if (revision) {
          requireBoundScope(task, revision);
          if (task.input.chapterId && revision.chapterId !== task.input.chapterId) {
            throw new Error("TASK_BOUNDARY_VIOLATION: source_read attempted to cross the bound chapter.");
          }
          if (isPastNarrativeBoundary(task, revision.chapterId)) {
            throw new Error(`BOUNDARY_DENIED: Source revision belongs to future chapter '${revision.chapterId}'.`);
          }
        }
        return revision;
      }
      if (args.scope) {
        if (task && (args.scope.projectId !== task.projectId || args.scope.branchId !== task.branchId || (task.input.chapterId && args.scope.chapterId !== task.input.chapterId))) {
          throw new Error("TASK_BOUNDARY_VIOLATION: source_read scope is outside the TaskBinding.");
        }
        if (args.scope.chapterId && isPastNarrativeBoundary(task, args.scope.chapterId)) {
          throw new Error(`BOUNDARY_DENIED: Requested chapter '${args.scope.chapterId}' is beyond narrative boundary.`);
        }
        return kernel.getCurrentAcceptedSourceRevision(args.scope);
      }
      return null;
    }
  });

  // 3. entity_read
  tools.set("entity_read", {
    name: "entity_read",
    description: "Read entity information by entity ID",
    capability: "common:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        entityId: { type: "string" }
      },
      required: ["entityId"]
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "DESIGN");
      const entity = kernel.getReadBoundary().getEntity(args.entityId);
      if (entity) {
        requireBoundScope(task, entity);
        if (!task.visibility.allowAuthorOnlySecrets && (entity as any).secretMetadata?.visibilityLevel === "AUTHOR_ONLY") {
          throw new Error(`VISIBILITY_DENIED: Entity '${args.entityId}' contains author-only secrets.`);
        }
      }
      return entity;
    }
  });

  // 4. evidence_read
  tools.set("evidence_read", {
    name: "evidence_read",
    description: "Read evidence anchor by ID",
    capability: "common:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        evidenceAnchorId: { type: "string" }
      },
      required: ["evidenceAnchorId"]
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "EVIDENCE");
      const evidence = kernel.getReadBoundary().getEvidenceAnchor(args.evidenceAnchorId);
      if (evidence) {
        const source = kernel.getReadBoundary().getSourceRevision(evidence.sourceRevisionId);
        if (source) {
          requireBoundScope(task, source);
          if (isPastNarrativeBoundary(task, source.chapterId)) {
            throw new Error(`BOUNDARY_DENIED: Evidence anchor belongs to future chapter '${source.chapterId}'.`);
          }
        }
      }
      return evidence && task.role === "WRITER" ? { ...evidence, quotedText: "", visibilityRedacted: true } : evidence;
    }
  });

  // 5. workspace_read
  tools.set("workspace_read", {
    name: "workspace_read",
    description: "Read a workspace / research artifact by ID",
    capability: "workspace:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        artifactId: { type: "string" }
      },
      required: ["artifactId"]
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "WORKING_CONTEXT");
      const artifact = kernel.workspace.getArtifact(args.artifactId);
      if (artifact) requireBoundScope(task, artifact);
      return artifact;
    }
  });

  // 6. workspace_create
  tools.set("workspace_create", {
    name: "workspace_create",
    description: "Create a workspace / research artifact",
    capability: "workspace:write",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        branchId: { type: "string" },
        artifactType: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        tags: { type: "array", items: { type: "string" } }
      },
      required: ["projectId", "branchId", "title", "content"]
    },
    execute: async (args): Promise<WorkspaceArtifact> => {
      const opId = getOpId(args.operationId);
      return executeIdempotent(ctx, opId, "workspace_create", args, async () => {
        return kernel.workspace.createArtifact({
          projectId: args.projectId,
          branchId: args.branchId,
          type: args.artifactType ?? "RESEARCH",
          title: args.title,
          content: args.content,
          tags: args.tags ?? [],
          actor: defaultActor,
          operationId: opId,
          ...(args.state ? { state: args.state } : { state: "ACTIVE" })
        });
      });
    }
  });

  // 7. design_read
  tools.set("design_read", {
    name: "design_read",
    description: "Read accepted design revision or design proposal",
    capability: "design:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        proposalId: { type: "string" },
        scope: { type: "object" }
      }
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "DESIGN");
      if (args.proposalId) {
        const proposal = kernel.getDesignProposal(args.proposalId);
        if (proposal) requireBoundScope(task, proposal);
        return proposal;
      }
      if (args.scope) {
        requireBoundScope(task, args.scope);
        const design = kernel.design.getCurrentAcceptedDesignRevision(args.scope);
        if (!design) return null;
        if (!task.visibility.allowAuthorOnlySecrets) {
          return {
            ...design,
            artifacts: design.artifacts.filter((a) => {
              if (a.domain === "SECRET" || a.secretMetadata?.visibilityLevel === "AUTHOR_ONLY") return false;
              if (a.secretMetadata?.allowedRoles && !a.secretMetadata.allowedRoles.includes(task.role)) return false;
              return true;
            })
          };
        }
        return design;
      }
      return null;
    }
  });

  // 8. design_propose_change
  tools.set("design_propose_change", {
    name: "design_propose_change",
    description: "Propose a design change (creates a DesignProposal, never directly accepted)",
    capability: "design:propose",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        branchId: { type: "string" },
        baseRevisionId: { type: ["string", "null"] },
        changeSet: {
          type: "object",
          properties: {
            baseRevisionId: { type: ["string", "null"] },
            added: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  domain: {
                    type: "string",
                    enum: [...DESIGN_DOMAINS]
                  },
                  naturalLanguageDesc: { type: "string" },
                  structuredPayload: { type: "object" },
                  constraints: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        description: { type: "string" },
                        type: { type: "string", enum: ["HARD_CONSTRAINT", "SOFT_PREFERENCE"] },
                        targetDomain: { type: "string", enum: [...DESIGN_DOMAINS] },
                        targetEntityId: { type: "string" },
                        expression: { type: "string" }
                      },
                      required: ["id", "description", "type", "targetDomain"]
                    }
                  },
                  secretMetadata: {
                    type: "object",
                      properties: {
                        secretId: { type: "string" },
                        ownerEntityId: { type: "string" },
                        visibilityLevel: { type: "string", enum: ["AUTHOR_ONLY", "ROLE_SCOPED", "PUBLIC_REVEALED"] },
                        allowedRoles: { type: "array", items: { type: "string" } },
                        revealedAtChapterId: { type: "string" },
                        safeBehaviorPrompt: { type: "string" }
                      },
                      required: ["secretId", "visibilityLevel", "allowedRoles"]
                  }
                },
                required: ["id", "name", "domain"]
              }
            },
            updated: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  domain: { type: "string", enum: [...DESIGN_DOMAINS] },
                  naturalLanguageDesc: { type: "string" },
                  structuredPayload: { type: "object" },
                  constraints: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        type: { type: "string", enum: ["HARD_CONSTRAINT", "SOFT_PREFERENCE"] },
                        description: { type: "string" },
                        expression: { type: "string" },
                        targetDomain: { type: "string", enum: [...DESIGN_DOMAINS] },
                        targetEntityId: { type: "string" }
                      },
                      required: ["id", "type", "description", "targetDomain"]
                    }
                  },
                  secretMetadata: {
                    type: "object",
                    properties: {
                      secretId: { type: "string" },
                      ownerEntityId: { type: "string" },
                      visibilityLevel: { type: "string", enum: ["AUTHOR_ONLY", "ROLE_SCOPED", "PUBLIC_REVEALED"] },
                      allowedRoles: { type: "array", items: { type: "string" } },
                      revealedAtChapterId: { type: "string" },
                      safeBehaviorPrompt: { type: "string" }
                    },
                    required: ["secretId", "visibilityLevel", "allowedRoles"]
                  }
                },
                required: ["id"]
              }
            },
            removed: {
              type: "array",
              items: { type: "string" }
            }
          },
          required: ["baseRevisionId"]
        }
      },
      required: ["projectId", "branchId", "changeSet"]
    },
    execute: async (args): Promise<DesignProposal> => {
      const opId = getOpId(args.operationId);
      const cs = args.changeSet;
      if (!cs || typeof cs !== "object") {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Design proposal requires a valid changeSet object");
      }
      const addedCount = Array.isArray(cs.added) ? cs.added.length : 0;
      const updatedCount = Array.isArray(cs.updated) ? cs.updated.length : 0;
      const removedCount = Array.isArray(cs.removed) ? cs.removed.length : 0;
      if (addedCount === 0 && updatedCount === 0 && removedCount === 0) {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Design proposal changeSet cannot be empty (no added, updated, or removed items)");
      }
      if (Array.isArray(cs.added)) {
        for (const item of cs.added) {
          if (!item.id || !item.name || !item.domain) {
            throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Added design artifact must specify id, name, and domain");
          }
        }
      }

      return executeIdempotent(ctx, opId, "design_propose_change", args, async () => {
        const res = kernel.design.proposeDesignChange({
          projectId: args.projectId,
          branchId: args.branchId,
          baseRevisionId: args.baseRevisionId ?? null,
          changeSet: {
            baseRevisionId: cs.baseRevisionId ?? args.baseRevisionId ?? null,
            added: Array.isArray(cs.added) ? cs.added : [],
            updated: Array.isArray(cs.updated) ? cs.updated : [],
            removed: Array.isArray(cs.removed) ? cs.removed : []
          },
          actor: defaultActor,
          operationId: opId
        });
        return res.proposal;
      });
    }
  });

  // 9. plan_read
  tools.set("plan_read", {
    name: "plan_read",
    description: "Read accepted plan revision",
    capability: "plan:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        scope: { type: "object" }
      },
      required: ["scope"]
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "PLAN");
      requireBoundScope(task, args.scope);
      return kernel.plan.getCurrentAcceptedPlanRevision(args.scope);
    }
  });

  // 10. plan_propose_change
  tools.set("plan_propose_change", {
    name: "plan_propose_change",
    description: "Propose a plan change. Supply baseRevisionId once at the top level; changeSet.baseRevisionId is optional and, if supplied, must match. Creates a PlanProposal that is never directly accepted.",
    capability: "plan:propose",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        branchId: { type: "string" },
        baseRevisionId: {
          type: ["string", "null"],
          description: "Accepted Plan revision this proposal is based on, or null when no Plan is accepted. Required."
        },
        changeSet: {
          type: "object",
          properties: {
            baseRevisionId: {
              type: ["string", "null"],
              description: "Optional compatibility mirror of the top-level baseRevisionId; omit it unless needed, and if supplied it must match."
            },
            bookContract: {
              type: "object",
              properties: {
                title: { type: "string" },
                premise: { type: "string" },
                theme: { type: "string" },
                targetWordCount: { type: "number" }
              }
            },
            addedVolumes: { type: "array", items: PLAN_VOLUME_SCHEMA },
            updatedVolumes: { type: "array", items: PLAN_VOLUME_SCHEMA },
            removedVolumeIds: { type: "array", items: { type: "string" } },
            addedArcs: { type: "array", items: PLAN_ARC_SCHEMA },
            updatedArcs: { type: "array", items: PLAN_ARC_SCHEMA },
            removedArcIds: { type: "array", items: { type: "string" } },
            addedPlotNodes: { type: "array", items: PLAN_PLOT_NODE_SCHEMA },
            updatedPlotNodes: { type: "array", items: PLAN_PLOT_NODE_SCHEMA },
            removedPlotNodeIds: { type: "array", items: { type: "string" } },
            addedChapterContracts: { type: "array", items: PLAN_CHAPTER_SCHEMA },
            updatedChapterContracts: { type: "array", items: PLAN_CHAPTER_SCHEMA },
            removedChapterContractIds: { type: "array", items: { type: "string" } },
            maturity: {
              type: "string",
              enum: [...PLAN_MATURITY_STATES]
            }
          },
          required: []
        }
      },
      required: ["projectId", "branchId", "baseRevisionId", "changeSet"]
    },
    execute: async (args): Promise<PlanProposal> => {
      const opId = getOpId(args.operationId);
      const cs = args.changeSet;
      if (!cs || typeof cs !== "object") {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Plan proposal requires a valid changeSet object");
      }
      if (!Object.hasOwn(args, "baseRevisionId") || (args.baseRevisionId !== null && typeof args.baseRevisionId !== "string")) {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Plan proposal requires a top-level baseRevisionId string or null");
      }
      const baseRevisionId: string | null = args.baseRevisionId;
      if (cs.baseRevisionId !== undefined && cs.baseRevisionId !== baseRevisionId) {
        throw new NarrativeAuthorityError(
          "BASE_REVISION_MISMATCH",
          "Plan proposal baseRevisionId values must match",
          { topLevelBaseRevisionId: baseRevisionId, changeSetBaseRevisionId: cs.baseRevisionId }
        );
      }
      const normalizedChangeSet = { ...cs, baseRevisionId };
      const normalizedArgs = { ...args, baseRevisionId, changeSet: normalizedChangeSet };
      const hasBook = !!cs.bookContract && typeof cs.bookContract === "object" && Object.keys(cs.bookContract).length > 0;
      const hasMaturity = !!cs.maturity;
      const addedVolumes = Array.isArray(cs.addedVolumes) ? cs.addedVolumes.length : 0;
      const updatedVolumes = Array.isArray(cs.updatedVolumes) ? cs.updatedVolumes.length : 0;
      const removedVolumes = Array.isArray(cs.removedVolumeIds) ? cs.removedVolumeIds.length : 0;
      const addedArcs = Array.isArray(cs.addedArcs) ? cs.addedArcs.length : 0;
      const updatedArcs = Array.isArray(cs.updatedArcs) ? cs.updatedArcs.length : 0;
      const removedArcs = Array.isArray(cs.removedArcIds) ? cs.removedArcIds.length : 0;
      const addedNodes = Array.isArray(cs.addedPlotNodes) ? cs.addedPlotNodes.length : 0;
      const updatedNodes = Array.isArray(cs.updatedPlotNodes) ? cs.updatedPlotNodes.length : 0;
      const removedNodes = Array.isArray(cs.removedPlotNodeIds) ? cs.removedPlotNodeIds.length : 0;
      const addedContracts = Array.isArray(cs.addedChapterContracts) ? cs.addedChapterContracts.length : 0;
      const updatedContracts = Array.isArray(cs.updatedChapterContracts) ? cs.updatedChapterContracts.length : 0;
      const removedContracts = Array.isArray(cs.removedChapterContractIds) ? cs.removedChapterContractIds.length : 0;

      const totalChanges = addedVolumes + updatedVolumes + removedVolumes +
        addedArcs + updatedArcs + removedArcs +
        addedNodes + updatedNodes + removedNodes +
        addedContracts + updatedContracts + removedContracts;

      if (!hasBook && !hasMaturity && totalChanges === 0) {
        throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Plan proposal changeSet cannot be empty (no plan changes detected)");
      }

      return executeIdempotent(ctx, opId, "plan_propose_change", normalizedArgs, async () => {
        const res = kernel.plan.proposePlanChange({
          projectId: args.projectId,
          branchId: args.branchId,
          baseRevisionId,
          changeSet: normalizedChangeSet,
          actor: defaultActor,
          operationId: opId
        });
        return res.proposal;
      });
    }
  });

  // 11. alternative_replan_propose
  tools.set("alternative_replan_propose", {
    name: "alternative_replan_propose",
    description: "Propose an alternative narrative branch/arc plan",
    capability: "plan:propose",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        projectId: { type: "string" },
        branchId: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        basePlanRevisionId: { type: "string" },
        overlayChangeSet: { type: "object" }
      },
      required: ["projectId", "branchId", "title", "description", "basePlanRevisionId"]
    },
    execute: async (args): Promise<PlanAlternative> => {
      const opId = getOpId(args.operationId);
      return executeIdempotent(ctx, opId, "alternative_replan_propose", args, async () => {
        return kernel.plan.createAlternative({
          projectId: args.projectId,
          branchId: args.branchId,
          title: args.title,
          description: args.description,
          basePlanRevisionId: args.basePlanRevisionId,
          overlayChangeSet: args.overlayChangeSet ?? { baseRevisionId: args.basePlanRevisionId },
          actor: defaultActor,
          operationId: opId
        });
      });
    }
  });

  // 12. manuscript_read (usable in both BOUND_TASK and DISCUSSION modes with strict chapter boundary guard)
  tools.set("manuscript_read", {
    name: "manuscript_read",
    description: "读取指定章节的工作草稿或已入典正文全文（按 chapterId 或 chapterOrder；受当前章界保护，不可偷看未来章节）",
    capability: "manuscript:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        chapterId: { type: "string" },
        chapterOrder: { type: "integer", minimum: 1 },
        scope: { type: "object" }
      },
      required: []
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      if (task) {
        requireSourceKind(task, "WORKING_CONTEXT");
        const scopeArg = args.scope ?? {
          projectId: task.projectId,
          branchId: task.branchId,
          ...(args.chapterId ? { chapterId: args.chapterId } : {})
        };
        requireBoundScope(task, scopeArg);
        if (scopeArg.chapterId && isPastNarrativeBoundary(task, scopeArg.chapterId)) {
          throw new Error(`BOUNDARY_DENIED: Manuscript chapter '${scopeArg.chapterId}' is beyond narrative boundary.`);
        }
        const draft = kernel.getWorkingDraft(scopeArg);
        if (draft) return draft;
        return kernel.getCurrentAcceptedSourceRevision(scopeArg);
      }

      const projectId = String(args.scope?.projectId ?? args.projectId ?? ctx?.scope?.projectId ?? "");
      const branchId = String(args.scope?.branchId ?? args.branchId ?? ctx?.scope?.branchId ?? "main");
      if (!projectId) throw new Error("SCOPE_REQUIRED: projectId is required for manuscript_read.");

      const policy = resolveReadPolicy(ctx, kernel, { projectId, branchId }, args);
      let chapterId = String(args.scope?.chapterId ?? args.chapterId ?? "").trim();
      if (!chapterId && typeof args.chapterOrder === "number") {
        chapterId = policy.catalog.find((c) => c.narrativeOrder === args.chapterOrder)?.chapterId ?? "";
      }
      if (!chapterId) {
        throw new Error("CHAPTER_REQUIRED: Provide chapterId or chapterOrder for manuscript_read.");
      }

      const targetEntry = policy.catalog.find((c) => c.chapterId === chapterId);
      if (targetEntry && targetEntry.narrativeOrder > policy.sessionMaxOrder) {
        throw new Error(
          `BOUNDARY_DENIED: Manuscript chapter '${chapterId}' (#${targetEntry.narrativeOrder}) is beyond current boundary #${policy.sessionMaxOrder}.`
        );
      }

      if (policy.includeDraftOverlay) {
        const draft = kernel.getWorkingDraft({ projectId, branchId, chapterId });
        if (draft) return draft;
      }
      return kernel.getCurrentAcceptedSourceRevision({ projectId, branchId, chapterId });
    }
  });

  // 13. leak_evaluate
  tools.set("leak_evaluate", {
    name: "leak_evaluate",
    description: "Evaluate epistemic knowledge leak or continuity issue",
    capability: "review:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        input: { type: "object" }
      },
      required: ["input"]
    },
    execute: async (args) => {
      const input: EvaluateKnowledgeLeakInput = args.input ?? {
        projectId: args.projectId,
        branchId: args.branchId,
        canonRevisionId: args.canonRevisionId,
        boundaryChapterId: args.boundaryChapterId,
        povCharacterEntityId: args.povCharacterEntityId,
        propositionId: args.propositionId
      };
      return kernel.leakEvaluator.evaluateLeak(input);
    }
  });

  // 15. finding_create
  tools.set("finding_create", {
    name: "finding_create",
    description: "Record a review finding (never directly modifies authority)",
    capability: "review:propose",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        role: { type: "string" },
        severity: { type: "string" },
        category: { type: "string" },
        message: { type: "string" },
        evidenceAnchorIds: { type: "array", items: { type: "string" } },
        targetScope: { type: "string" }
      },
      required: ["role", "severity", "category", "message"]
    },
    execute: async (args): Promise<ReviewFinding> => {
      const opId = getOpId(args.operationId);
      return executeIdempotent(ctx, opId, "finding_create", args, async () => {
        const finding: ReviewFinding = {
          id: `finding-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: args.role,
          severity: args.severity ?? "WARNING",
          category: args.category,
          message: args.message,
          evidenceAnchorIds: args.evidenceAnchorIds ?? [],
          targetScope: args.targetScope,
          createdAt: Date.now()
        };
        return finding;
      });
    }
  });

  // 16. impact_preview
  tools.set("impact_preview", {
    name: "impact_preview",
    description: "Preview semantic and dependency impact of a proposed change",
    capability: "review:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        proposal: { type: "object" }
      },
      required: ["proposal"]
    },
    execute: async (args) => {
      return kernel.previewImpact(args.proposal);
    }
  });

  // 17. revision_proposal_create
  tools.set("revision_proposal_create", {
    name: "revision_proposal_create",
    description: "Create a revision/repair proposal to resolve drift or issues",
    capability: "review:propose",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        role: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        affectedArtifacts: { type: "array", items: { type: "string" } },
        recommendedAction: { type: "string" },
        proposedChanges: { type: "object" }
      },
      required: ["role", "title", "summary", "affectedArtifacts", "recommendedAction"]
    },
    execute: async (args): Promise<RevisionProposal> => {
      const opId = getOpId(args.operationId);
      return executeIdempotent(ctx, opId, "revision_proposal_create", args, async () => {
        const proposal: RevisionProposal = {
          id: `rev-proposal-${Date.now()}`,
          operationId: opId,
          role: args.role,
          title: args.title,
          summary: args.summary,
          affectedArtifacts: args.affectedArtifacts,
          recommendedAction: args.recommendedAction,
          proposedChanges: args.proposedChanges ?? {},
          createdAt: Date.now()
        };
        return proposal;
      });
    }
  });

  // 18. routing_decision_create
  tools.set("routing_decision_create", {
    name: "routing_decision_create",
    description: "Create a routing decision directing workflow to the next role/task",
    capability: "director:route",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        chosenRole: { type: "string" },
        nextTask: { type: "string" },
        inputArtifactId: { type: "string" },
        rationale: { type: "string" }
      },
      required: ["chosenRole", "nextTask", "rationale"]
    },
    execute: async (args): Promise<RoutingDecision> => {
      const opId = getOpId(args.operationId);
      return executeIdempotent(ctx, opId, "routing_decision_create", args, async () => {
        const decision: RoutingDecision = {
          decisionId: `route-${Date.now()}`,
          operationId: opId,
          chosenRole: args.chosenRole,
          nextTask: args.nextTask,
          inputArtifactId: args.inputArtifactId,
          rationale: args.rationale
        };
        return decision;
      });
    }
  });

  // 19. candidate_bundle_create
  tools.set("candidate_bundle_create", {
    name: "candidate_bundle_create",
    description: "Create an extracted candidate bundle (never directly commits canon)",
    capability: "review:propose",
    isSideEffect: true,
    schema: {
      type: "object",
      properties: {
        sourceRevisionId: { type: ["string", "null"] },
        hardCanonCandidates: { type: "array" },
        softSemanticAssertions: { type: "array" }
      }
    },
    execute: async (args): Promise<CandidateBundle> => {
      const opId = getOpId(args.operationId);
      return executeIdempotent(ctx, opId, "candidate_bundle_create", args, async () => {
        const bundle: CandidateBundle = {
          id: `bundle-${Date.now()}`,
          compileOperationId: opId,
          sourceRevisionId: args.sourceRevisionId ?? null,
          isPreview: true,
          lifecycleState: "COMPILING",
          mentions: [],
          entities: [],
          hardCanonCandidates: args.hardCanonCandidates ?? [],
          softSemanticAssertions: args.softSemanticAssertions ?? [],
          knowledgeCandidates: [],
          temporalCandidates: [],
          findings: [],
          provenance: {
            compilerVersion: "0.1.0",
            extractorVersion: "pi-extractor-0.1.0",
            createdAt: Date.now()
          },
          createdAt: Date.now()
        };
        return bundle;
      });
    }
  });

  // 20. Pseudo-tools for forbidden authority operations (so gate can explicitly block them)
  const forbiddenMutations = [
    { name: "activate_proposal", capability: "common:read" as const },
    { name: "accept_source_revision", capability: "manuscript:write" as const },
    { name: "accept_design_proposal", capability: "design:propose" as const },
    { name: "accept_plan_proposal", capability: "plan:propose" as const },
    { name: "create_retcon_decision", capability: "review:propose" as const }
  ];

  for (const fm of forbiddenMutations) {
    tools.set(fm.name, {
      name: fm.name,
      description: `[FORBIDDEN AUTHORITY OPERATION] ${fm.name}`,
      capability: fm.capability,
      isSideEffect: true,
      isAuthorityMutation: true,
      schema: { type: "object" },
      execute: async () => {
        throw new Error(`Execution of authority mutation '${fm.name}' is strictly forbidden for Agents.`);
      }
    });
  }

  // 21. narrative_current (Wave 05 - W5-L02)
  tools.set("narrative_current", {
    name: "narrative_current",
    description: "查看当前工作区草稿/工作拷贝及正典基线。明确区分非权威的工作拷贝与已接受的正典。",
    capability: "common:read",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        includeSummary: { type: "boolean" },
        includeSelection: { type: "boolean" }
      },
      additionalProperties: false
    },
    execute: async (args) => {
      const task = requireTask();
      requireSourceKind(task, "WORKING_CONTEXT");
      const projectId = task.projectId;
      const branchId = task.branchId;
      const scope = { projectId, branchId };
      const currentCanon = kernel.getActiveNarrativeRevision(scope);
      const currentDesign = kernel.design?.getCurrentAcceptedDesignRevision(scope);
      const currentPlan = kernel.plan?.getCurrentAcceptedPlanRevision(scope);
      const currentSource = task.input.chapterId
        ? kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId: task.input.chapterId })?.id ?? null
        : null;

      const workingCopy = ctx?.getBoundWorkingContextSnapshot
        ? ctx.getBoundWorkingContextSnapshot()
        : null;

      return {
        _notice: "WORKING COPY / NON_AUTHORITY is uncommitted author draft state and NEVER accepted Narrative Authority.",
        taskId: task?.taskId ?? null,
        projectId: task.projectId,
        branchId: task.branchId,
        mode: task.mode,
        role: task.role,
        boundSnapshotId: task?.input.primarySnapshotId ?? null,
        target: task.target ?? null,
        selection: task.input.selection ?? null,
        chapterId: task.input.chapterId ?? null,
        acceptedBaseline: {
          canonRevisionId: currentCanon?.activeRevisionId ?? null,
          designRevisionId: currentDesign?.id ?? null,
          planRevisionId: currentPlan?.id ?? null,
          sourceRevisionId: currentSource
        },
        baseRevisions: task.baseRevisions,
        workingCopy
      };
    }
  });

  // Read-only Temporal Wiki & Story Digest tools (also unlocked in DISCUSSION mode)
  tools.set("wiki_search", {
    name: "wiki_search",
    description: "按关键词、别名或分类检索当前作品的 Temporal Wiki 设定目录（L0 概览与词条 ID）。只读，可用于构思讨论。",
    capability: "common:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词（人物名、地点、规则或伏笔关键词）" },
        category: { type: "string", enum: ["CHARACTER", "WORLD_RULE", "LOCATION_FACTION", "SECRET_FORESHADOW"] },
        includeDraftOverlay: { type: "boolean" }
      },
      additionalProperties: false
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      const targetScope = task
        ? { projectId: task.projectId, branchId: task.branchId }
        : {
            projectId: String(args.projectId ?? ctx?.scope?.projectId ?? ""),
            branchId: String(args.branchId ?? ctx?.scope?.branchId ?? "main")
          };
      if (!targetScope.projectId) {
        throw new Error("SCOPE_REQUIRED: projectId is required for wiki_search.");
      }
      const policy = resolveReadPolicy(ctx, kernel, targetScope, args);
      const allEntries = kernel.listTemporalWikiEntries({
        projectId: targetScope.projectId,
        branchId: targetScope.branchId,
        ...(args.category ? { category: args.category } : {}),
        includeDraftOverlay: policy.includeDraftOverlay
      });
      const q = String(args.query ?? "").trim().toLowerCase();
      const matched = allEntries.filter((entry) => {
        const isSpoiler =
          entry.visibility === "SPOILER_HIDDEN" &&
          !policy.allowSpoilers &&
          (entry.revealChapterOrder === undefined || entry.revealChapterOrder > policy.effectiveBoundary);
        if (!q) return !isSpoiler;
        if (isSpoiler) {
          const safeText = entry.safeSummaryPrompt?.trim().toLowerCase() ?? "";
          return Boolean(safeText && safeText.includes(q));
        }
        return (
          entry.title.toLowerCase().includes(q) ||
          entry.aliases.some((a) => a.toLowerCase().includes(q)) ||
          entry.summaryL0.toLowerCase().includes(q) ||
          entry.contentMarkdown.toLowerCase().includes(q)
        );
      });
      return matched.slice(0, 25).map((entry) => {
        const isSpoiler =
          entry.visibility === "SPOILER_HIDDEN" &&
          !policy.allowSpoilers &&
          (entry.revealChapterOrder === undefined || entry.revealChapterOrder > policy.effectiveBoundary);
        return {
          id: entry.id,
          category: entry.category,
          title: isSpoiler ? "[未揭示设定]" : entry.title,
          aliases: isSpoiler ? [] : entry.aliases,
          visibility: entry.visibility,
          authorityTier: entry.authorityTier,
          summaryL0: isSpoiler
            ? entry.safeSummaryPrompt || "（防剧透隐藏词条：按表层线索处理）"
            : entry.summaryL0,
          progressionCount: isSpoiler
            ? 0
            : entry.progressions.filter((p) => p.chapterOrder <= policy.effectiveBoundary).length
        };
      });
    }
  });

  tools.set("wiki_read", {
    name: "wiki_read",
    description: "读取指定 Temporal Wiki 词条的 L2 完整 Markdown 设定、反向引用与按章节边界裁剪后的演进时间线。",
    capability: "common:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        entryId: { type: "string" },
        title: { type: "string" },
        boundaryChapterOrder: { type: "integer", minimum: 1 },
        includeDraftOverlay: { type: "boolean" }
      },
      additionalProperties: false
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      const targetScope = task
        ? { projectId: task.projectId, branchId: task.branchId }
        : {
            projectId: String(args.projectId ?? ctx?.scope?.projectId ?? ""),
            branchId: String(args.branchId ?? ctx?.scope?.branchId ?? "main")
          };
      if (!targetScope.projectId) {
        throw new Error("SCOPE_REQUIRED: projectId is required for wiki_read.");
      }
      const policy = resolveReadPolicy(ctx, kernel, targetScope, args);
      const all = kernel.listTemporalWikiEntries({
        projectId: targetScope.projectId,
        branchId: targetScope.branchId,
        includeDraftOverlay: policy.includeDraftOverlay,
        boundaryChapterOrder: policy.effectiveBoundary,
        revealSpoilers: policy.revealSpoilers
      });
      const entry = args.entryId
        ? all.find((item) => item.id === String(args.entryId))
        : args.title
          ? all.find((item) => item.title === String(args.title) || item.aliases.includes(String(args.title)))
          : undefined;
      if (!entry) {
        return { found: false, entry: null };
      }
      const isSpoiler =
        entry.visibility === "SPOILER_HIDDEN" &&
        !policy.allowSpoilers &&
        (entry.revealChapterOrder === undefined || entry.revealChapterOrder > policy.effectiveBoundary);

      if (isSpoiler) {
        return {
          found: true,
          redacted: true,
          id: entry.id,
          category: entry.category,
          title: "[未揭示设定]",
          visibility: entry.visibility,
          safeSummaryPrompt: entry.safeSummaryPrompt || "（尚未到揭晓章节，隐藏剧透详情）"
        };
      }
      return {
        found: true,
        redacted: false,
        ...entry,
        backlinks: (entry.backlinks ?? []).filter(
          (b) => b.sourceType !== "CHAPTER" || b.chapterOrder === undefined || b.chapterOrder <= policy.effectiveBoundary
        ),
        progressions: entry.progressions.filter((p) => p.chapterOrder <= policy.effectiveBoundary)
      };
    }
  });

  tools.set("chapter_digest_read", {
    name: "chapter_digest_read",
    description: "读取前情摘要卡（L0/L1，区分已入典定稿与前文初稿暂定衔接）及当前全书进度台账。",
    capability: "common:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        chapterId: { type: "string" },
        boundaryChapterOrder: { type: "integer", minimum: 1 },
        includeDraftOverlay: { type: "boolean" }
      },
      additionalProperties: false
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      const targetScope = task
        ? { projectId: task.projectId, branchId: task.branchId }
        : {
            projectId: String(args.projectId ?? ctx?.scope?.projectId ?? ""),
            branchId: String(args.branchId ?? ctx?.scope?.branchId ?? "main")
          };
      if (!targetScope.projectId) {
        throw new Error("SCOPE_REQUIRED: projectId is required for chapter_digest_read.");
      }
      const policy = resolveReadPolicy(ctx, kernel, targetScope, args);
      if (args.chapterId) {
        const requestedOrder = policy.catalog.find((c) => c.chapterId === String(args.chapterId))?.narrativeOrder;
        if (requestedOrder !== undefined && requestedOrder > policy.sessionMaxOrder) {
          throw new Error(
            `BOUNDARY_DENIED: Chapter digest '${String(args.chapterId)}' (#${requestedOrder}) is beyond current boundary #${policy.sessionMaxOrder}.`
          );
        }
        const digest = kernel.getChapterDigest(
          targetScope,
          String(args.chapterId),
          policy.includeDraftOverlay ? undefined : "CANON"
        );
        return { chapterId: String(args.chapterId), digest };
      }
      return kernel.getStoryProgressLedger(targetScope, {
        boundaryChapterOrder: policy.effectiveBoundary,
        includeDraftOverlay: policy.includeDraftOverlay
      });
    }
  });

  tools.set("wiki_thread_read", {
    name: "wiki_thread_read",
    description: "读取 Novel DeepWiki 跨章线索专题页（含实绩脉络、Mermaid 图、作者批注与章内引证）。遵循视角与剧透边界。",
    capability: "common:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        title: { type: "string" },
        boundaryChapterOrder: { type: "integer", minimum: 1 }
      },
      additionalProperties: false
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      const targetScope = task
        ? { projectId: task.projectId, branchId: task.branchId }
        : {
            projectId: String(args.projectId ?? ctx?.scope?.projectId ?? ""),
            branchId: String(args.branchId ?? ctx?.scope?.branchId ?? "main")
          };
      if (!targetScope.projectId) {
        throw new Error("SCOPE_REQUIRED: projectId is required for wiki_thread_read.");
      }
      const policy = resolveReadPolicy(ctx, kernel, targetScope, args);
      const all = kernel.listWikiThreadPages({ ...targetScope, lens: "STORY_STATE" });
      const hideFutureBlueprint = !policy.allowSpoilers;
      const boundary = policy.effectiveBoundary;
      const visibleThreads = hideFutureBlueprint
        ? all.filter((t) => t.chapterRangeStart === undefined || t.chapterRangeStart <= boundary)
        : all;

      if (!args.threadId && !args.title) {
        return visibleThreads.map((t) => {
          const visibleCitations = t.citations.filter(
            (c) => c.chapterOrder <= boundary && (policy.includeDraftOverlay || c.authorityTier === "CANON")
          );
          return {
            id: t.id,
            title: t.title,
            summaryL0: hideFutureBlueprint
              ? visibleCitations[0]?.quote || "（已写线索专题，规划摘要已按角色边界隐藏）"
              : !policy.includeDraftOverlay && t.citations.length > 0 && visibleCitations.length === 0
                ? "（草稿专题，当前未开启衔接初稿）"
                : t.summaryL0,
            isStale: t.isStale,
            staleChapterCount: t.staleChapterCount
          };
        });
      }

      const found = args.threadId
        ? visibleThreads.find((t) => t.id === String(args.threadId))
        : visibleThreads.find((t) => t.title === String(args.title) || t.title.includes(String(args.title)));
      if (!found) return { found: false, thread: null };

      const visibleCitations = found.citations.filter(
        (c) => c.chapterOrder <= boundary && (policy.includeDraftOverlay || c.authorityTier === "CANON")
      );
      return {
        found: true,
        id: found.id,
        title: found.title,
        summaryL0: hideFutureBlueprint
          ? visibleCitations[0]?.quote || "（已写线索专题，规划摘要已按角色边界隐藏）"
          : found.summaryL0,
        ...(hideFutureBlueprint
          ? { authorNotesRedacted: true, plannedBlueprintRedacted: true }
          : {
              authorNotes: found.authorNotes,
              plannedBlueprintMarkdown: found.plannedBlueprintMarkdown
            }),
        compiledActualMarkdown: hideFutureBlueprint
          ? visibleCitations.map((c) => `- [Ch${c.chapterOrder}] ${c.quote}`).join("\n")
          : found.compiledActualMarkdown,
        ...(!hideFutureBlueprint && found.mermaidDiagram ? { mermaidDiagram: found.mermaidDiagram } : {}),
        citations: visibleCitations,
        isStale: found.isStale
      };
    }
  });

  tools.set("chapter_blast_radius", {
    name: "chapter_blast_radius",
    description: "改稿影响半径分析（Blast Radius）：给定某源章（如第15章或第27章）及修改关键词，查找后续所有引用相关角色、道具或伏笔的精确段落（Ch#P），辅助无损改稿。",
    capability: "common:read",
    isSideEffect: false,
    allowInDiscussion: true,
    schema: {
      type: "object",
      properties: {
        chapterId: { type: "string" },
        chapterOrder: { type: "integer", minimum: 1 },
        terms: { type: "array", items: { type: "string" } },
        includeDraftOverlay: { type: "boolean" }
      },
      required: []
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      const projectId = task ? task.projectId : String(args.projectId ?? ctx?.scope?.projectId ?? "");
      const branchId = task ? task.branchId : String(args.branchId ?? ctx?.scope?.branchId ?? "main");
      if (!projectId) throw new Error("SCOPE_REQUIRED: projectId is required for chapter_blast_radius.");
      const policy = resolveReadPolicy(ctx, kernel, { projectId, branchId }, args);
      let chapterId = String(args.chapterId ?? "").trim();
      if (!chapterId && typeof args.chapterOrder === "number") {
        chapterId = policy.catalog.find((c) => c.narrativeOrder === args.chapterOrder)?.chapterId ?? "";
      }
      if (!chapterId) {
        throw new Error("CHAPTER_REQUIRED: Provide chapterId or chapterOrder for chapter_blast_radius.");
      }
      const targetOrder = policy.catalog.find((c) => c.chapterId === chapterId)?.narrativeOrder;
      if (targetOrder !== undefined && targetOrder > policy.sessionMaxOrder) {
        throw new Error(`BOUNDARY_DENIED: Chapter '${chapterId}' (#${targetOrder}) is beyond current boundary #${policy.sessionMaxOrder}.`);
      }
      const terms = Array.isArray(args.terms) ? args.terms.map((t) => String(t)) : undefined;
      const blast = kernel.novelGraph.computeBlastRadius(
        { projectId, branchId },
        chapterId,
        terms,
        policy.includeDraftOverlay
      );
      if (policy.allowSpoilers) return blast;
      return {
        ...blast,
        hits: blast.hits.filter((h) => h.chapterOrder <= policy.sessionMaxOrder),
        chapterImpacts: blast.chapterImpacts?.filter((c) => c.chapterOrder <= policy.sessionMaxOrder)
      };
    }
  });

  // Writer output is always a candidate. It is intentionally not a draft mutation.
  tools.set("manuscript_patch_propose", {
    name: "manuscript_patch_propose",
    description: "提出正文候选补丁；不会直接写入 WorkingDraft，作者必须在 Studio 中查看并应用。",
    capability: "manuscript:write",
    isSideEffect: false,
    schema: {
      type: "object",
      properties: {
        targetDraftId: { type: "string" },
        baseSnapshotId: { type: "string" },
        baseWorkingVersion: { type: "integer", minimum: 0 },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["REPLACE_RANGE", "INSERT", "REPLACE_WHOLE"] },
              startOffset: { type: "integer", minimum: 0 },
              endOffset: { type: "integer", minimum: 0 },
              offset: { type: "integer", minimum: 0 },
              expectedTextHash: { type: "string" },
              replacement: { type: "string" },
              text: { type: "string" },
              content: { type: "string" }
            },
            required: ["kind"],
            additionalProperties: false
          }
        }
      },
      required: ["edits"],
      additionalProperties: false
    },
    execute: async (args) => {
      const task = ctx?.getTaskBinding?.();
      if (!task) throw new Error("TASK_BINDING_REQUIRED: manuscript patches require a formal task binding.");
      if (!Array.isArray(args.edits) || args.edits.length === 0) {
        throw new Error("EMPTY_PROPOSAL: manuscript candidate must contain at least one edit.");
      }
      if (args.baseSnapshotId && args.baseSnapshotId !== task.input.primarySnapshotId) {
        throw new Error("TASK_BINDING_SNAPSHOT_MISMATCH: candidate base snapshot does not match the task.");
      }
      if (args.baseWorkingVersion !== undefined && args.baseWorkingVersion !== task.target?.expectedWorkingVersion) {
        throw new Error("TASK_BINDING_VERSION_MISMATCH: candidate base version does not match the task.");
      }
      if (args.targetDraftId && task.target?.objectId && args.targetDraftId !== task.target.objectId) {
        throw new Error("TASK_BINDING_TARGET_MISMATCH: candidate target does not match the task.");
      }
      for (const edit of args.edits) {
        if (!edit || typeof edit !== "object" || !["REPLACE_RANGE", "INSERT", "REPLACE_WHOLE"].includes(edit.kind)) {
          throw new Error("INVALID_STRUCTURED_OUTPUT: manuscript candidate contains an invalid edit.");
        }
        if (edit.kind !== "REPLACE_WHOLE" && typeof edit.expectedTextHash !== "string") {
          throw new Error("INVALID_STRUCTURED_OUTPUT: range edits require expectedTextHash.");
        }
        const selection = task.input.selection;
        if (selection && (edit.kind !== "REPLACE_RANGE" ||
          edit.startOffset !== selection.startOffset || edit.endOffset !== selection.endOffset ||
          edit.expectedTextHash !== selection.selectedTextHash)) {
          throw new Error("TASK_SELECTION_MISMATCH: replace only the bound selection using its exact offsets and selectedTextHash from narrative_current.");
        }
      }
      return {
        kind: "WORKING_DRAFT_CANDIDATE",
        title: "Writer 正文候选补丁",
        targetDraftId: args.targetDraftId ?? task.target?.objectId ?? null,
        baseSnapshotId: task.input.primarySnapshotId ?? null,
        baseWorkingVersion: task.target?.expectedWorkingVersion ?? null,
        edits: Array.isArray(args.edits) ? args.edits : [],
        provenance: { taskId: task.taskId, baseRevisions: task.baseRevisions }
      };
    }
  });

  return tools;
}
