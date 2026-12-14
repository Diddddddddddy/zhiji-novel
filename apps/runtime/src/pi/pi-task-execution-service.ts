import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  LogicalRole,
  NarrativeArtifact,
  NarrativeTaskBinding,
  NarrativeTaskMode,
  PiSessionHistoryEntry,
  PiStreamEvent,
  RevisionVector,
  ChapterAuditRequest,
  ChapterAuditReport,
  PiSessionTurnResult
} from "@narrative-os/contracts";
import { computeWorkingTextHash, isNarrativeTaskBinding } from "@narrative-os/contracts";
import type { SqlitePromptStore } from "@narrative-os/storage-sqlite";
import type { NarrativeKernel } from "@narrative-os/kernel";
import {
  createNarrativePiRuntime,
  type NarrativePiSendResult,
  buildPiSessionSystemPrompt,
  DEFAULT_BASE_SYSTEM_PROMPT,
  DEFAULT_ROLE_OVERLAYS,
  getRoleDefinition,
  renderContextPackage,
  renderLayeredNarrativeContextSplit
} from "@narrative-os/agent-adapter";
import { buildWriterHandoffProjection } from "./writer-handoff.js";
import type { ModelProviderFactory } from "../provider-factory.js";
import type { WorkingContextService } from "../working-context-service.js";
import type { ArtifactService } from "../artifact-service.js";
import { PiArtifactBridge } from "./pi-artifact-bridge.js";
import { toChapterAuditRequest, type ChapterAuditModelRunner } from "../chapter-audit-service.js";
import type { PiResourceService } from "./pi-resource-service.js";

export interface ExecuteTaskInput {
  readonly auditRequest?: ChapterAuditRequest | undefined;
  readonly turnId?: string | undefined;
  readonly parentSessionId: string;
  readonly brief: string;
  readonly role: LogicalRole;
  readonly taskMode?: NarrativeTaskMode | undefined;
  readonly workingContextSnapshotId?: string | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  readonly taskBinding?: NarrativeTaskBinding | undefined;
  readonly resumeTaskId?: string | undefined;
  readonly modelProfileId?: string | null | undefined;
  readonly selectedSkillId?: string | null | undefined;
  readonly skillVersion?: string | null | undefined;
  readonly onStreamEvent?: ((event: PiStreamEvent) => void) | undefined;
}

export interface TaskRecord {
  readonly taskId: string;
  readonly sessionId: string;
  readonly state: "ACTIVE" | "COMPLETED" | "FAILED";
  readonly executionId?: string | null;
  readonly checkpointJson?: string | null;
  readonly binding: NarrativeTaskBinding;
  readonly createdAt: number;
  readonly updatedAt: number;
}

function requiredArtifactKind(mode: NarrativeTaskMode): NarrativeArtifact["kind"] | null {
  switch (mode) {
    case "WORLD_BUILDING_STRUCTURING": return "DESIGN_PROPOSAL";
    case "OUTLINE_GENERATION":
    case "CHAPTER_PLANNING": return "PLAN_PROPOSAL";
    case "MANUSCRIPT_REWRITE": return "WORKING_DRAFT_CANDIDATE";
    default: return null;
  }
}

type ChapterAuditTaskHandler = (request: ChapterAuditRequest, modelProfileId: string | undefined,
  options: { signal: AbortSignal; runModel: ChapterAuditModelRunner; skillVersion?: string | null | undefined }) => Promise<ChapterAuditReport>;

interface ActiveTaskControl {
  readonly taskId: string;
  readonly parentSessionId: string;
  readonly controller: AbortController;
  runtime?: Awaited<ReturnType<typeof createNarrativePiRuntime>>;
  settled: boolean;
  readonly completion: Promise<void>;
}

export class PiTaskExecutionService {
  readonly #db: DatabaseSync;
  readonly #kernel: NarrativeKernel;
  readonly #providerFactory: ModelProviderFactory;
  readonly #workingContextService?: WorkingContextService | undefined;
  readonly #artifactBridge?: PiArtifactBridge | undefined;
  readonly #dataDir: string;
  readonly #resourceService?: PiResourceService | undefined;
  readonly #promptStore?: SqlitePromptStore | undefined;
  readonly #activeTasks = new Map<string, ActiveTaskControl>();
  #chapterAuditHandler?: ChapterAuditTaskHandler;

  constructor(options: {
    db: DatabaseSync;
    kernel: NarrativeKernel;
    providerFactory: ModelProviderFactory;
    workingContextService?: WorkingContextService | undefined;
    artifactService?: ArtifactService | undefined;
    dataDir: string;
    resourceService?: PiResourceService | undefined;
    promptStore?: SqlitePromptStore | undefined;
  }) {
    this.#db = options.db;
    this.#kernel = options.kernel;
    this.#providerFactory = options.providerFactory;
    this.#workingContextService = options.workingContextService;
    this.#dataDir = options.dataDir;
    this.#resourceService = options.resourceService;
    this.#promptStore = options.promptStore;
    if (options.artifactService) {
      this.#artifactBridge = new PiArtifactBridge(
        options.artifactService,
        options.kernel,
        options.workingContextService
      );
    }
  }

  registerChapterAuditHandler(handler: ChapterAuditTaskHandler): void {
    if (this.#chapterAuditHandler) throw new Error("CHAPTER_AUDIT_HANDLER_ALREADY_REGISTERED");
    this.#chapterAuditHandler = handler;
  }

  hasActiveTasks(parentSessionId?: string): boolean {
    return [...this.#activeTasks.values()].some((item) => !item.settled &&
      (parentSessionId === undefined || item.parentSessionId === parentSessionId));
  }

  requestAbort(parentSessionId?: string): readonly string[] {
    const taskIds: string[] = [];
    for (const item of this.#activeTasks.values()) {
      if (item.settled || (parentSessionId !== undefined && item.parentSessionId !== parentSessionId)) continue;
      taskIds.push(item.taskId);
      item.controller.abort();
    }
    return taskIds;
  }

  async waitForIdle(parentSessionId?: string): Promise<void> {
    await Promise.all([...this.#activeTasks.values()]
      .filter((item) => parentSessionId === undefined || item.parentSessionId === parentSessionId)
      .map((item) => item.completion));
  }

  getTaskBinding(taskId: string): NarrativeTaskBinding | null {
    const row = this.#db.prepare(`
      SELECT binding_json FROM pi_task_bindings WHERE task_id = ?
    `).get(taskId) as { binding_json?: string } | undefined;
    if (!row?.binding_json) return null;
    try {
      const parsed: unknown = JSON.parse(row.binding_json);
      if (!isNarrativeTaskBinding(parsed)) {
        throw new Error(`PERSISTED_TASK_BINDING_INVALID: Task '${taskId}' failed schema validation.`);
      }
      return parsed;
    } catch (err: any) {
      throw new Error(`PERSISTED_TASK_BINDING_CORRUPTED: ${err?.message ?? 'invalid JSON'}`);
    }
  }

  getTaskRecord(taskId: string): TaskRecord | null {
    const row = this.#db.prepare(`
      SELECT task_id, session_id, binding_json, state, execution_id, checkpoint_json, created_at, updated_at
      FROM pi_task_bindings WHERE task_id = ?
    `).get(taskId) as {
      task_id: string; session_id: string; binding_json: string;
      state: TaskRecord["state"]; execution_id: string | null;
      checkpoint_json: string | null; created_at: number; updated_at: number
    } | undefined;
    if (!row) return null;
    return {
      taskId: row.task_id, sessionId: row.session_id, state: row.state,
      executionId: row.execution_id, checkpointJson: row.checkpoint_json,
      binding: this.getTaskBinding(taskId)!, createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  getTaskHistoryForSession(sessionId: string): readonly PiSessionHistoryEntry[] {
    const rows = this.#db.prepare(`
      SELECT task_id, binding_json, checkpoint_json, state, created_at, updated_at
      FROM pi_task_bindings WHERE session_id = ?
      ORDER BY created_at ASC
    `).all(sessionId) as Array<{
      task_id: string; binding_json: string; checkpoint_json: string | null;
      state: string; created_at: number; updated_at: number
    }>;
    return rows.flatMap((row) => {
      const checkpoint = row.checkpoint_json ? JSON.parse(row.checkpoint_json) as Record<string, unknown> : {};
      if (typeof checkpoint.brief !== "string") return [];
      const binding = JSON.parse(row.binding_json) as NarrativeTaskBinding;
      const entries: PiSessionHistoryEntry[] = [
        { id: `${row.task_id}:input`, role: "user" as const, content: checkpoint.brief,
          timestamp: row.created_at, metadata: { taskId: row.task_id, role: binding.role, lane: "BOUND_TASK" } }
      ];
      if (row.state === "COMPLETED" && typeof checkpoint.responseText === "string") {
        entries.push({
          id: `${row.task_id}:result`, role: "assistant" as const, content: checkpoint.responseText,
          timestamp: row.updated_at, metadata: { taskId: row.task_id, role: binding.role, lane: "BOUND_TASK" }
        });
      } else if (row.state === "FAILED") {
        entries.push({
          id: `${row.task_id}:error`, role: "assistant" as const,
          content: [typeof checkpoint.responseText === "string" ? checkpoint.responseText : "",
            `⚠️ ${checkpoint.terminalReason === "CANCELLED" ? "任务已取消" : "任务执行失败"}: ${typeof checkpoint.error === "string" ? checkpoint.error : "未知错误"}`].filter(Boolean).join("\n\n"),
          timestamp: row.updated_at, metadata: { taskId: row.task_id, role: binding.role, lane: "BOUND_TASK" }
        });
      }
      return entries;
    });
  }

  getActiveTaskForSession(sessionId: string): TaskRecord | null {
    const row = this.#db.prepare(`
      SELECT task_id, session_id, binding_json, state, execution_id, checkpoint_json, created_at, updated_at
      FROM pi_task_bindings
      WHERE session_id = ? AND state = 'ACTIVE'
      ORDER BY updated_at DESC LIMIT 1
    `).get(sessionId) as {
      task_id: string;
      session_id: string;
      binding_json: string;
      state: "ACTIVE" | "COMPLETED" | "FAILED";
      execution_id?: string | null;
      checkpoint_json?: string | null;
      created_at: number;
      updated_at: number;
    } | undefined;
    if (!row) return null;
    return {
      taskId: row.task_id,
      sessionId: row.session_id,
      state: row.state,
      executionId: row.execution_id ?? null,
      checkpointJson: row.checkpoint_json ?? null,
      binding: JSON.parse(row.binding_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  saveTaskBinding(
    sessionId: string,
    binding: NarrativeTaskBinding,
    options?: {
      executionId?: string | null;
      checkpoint?: unknown;
      state?: "ACTIVE" | "COMPLETED" | "FAILED";
    }
  ): void {
    const now = Date.now();
    const state = options?.state ?? "ACTIVE";
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.#db.prepare(
        "SELECT binding_json, session_id FROM pi_task_bindings WHERE task_id = ?"
      ).get(binding.taskId) as { binding_json?: string; session_id?: string } | undefined;
      if (existing && existing.session_id !== sessionId) {
        throw new Error("TASK_BINDING_ID_REUSED: task identity is already bound to another Pi session.");
      }
      if (existing?.binding_json && existing.binding_json !== JSON.stringify(binding)) {
        throw new Error("TASK_BINDING_IMMUTABLE: an existing task binding cannot be rebound to different input or visibility.");
      }

      this.#db.prepare(`
        INSERT INTO pi_task_bindings (
          task_id, session_id, binding_json, state, execution_id, checkpoint_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          state = excluded.state,
          execution_id = COALESCE(excluded.execution_id, pi_task_bindings.execution_id),
          checkpoint_json = COALESCE(excluded.checkpoint_json, pi_task_bindings.checkpoint_json),
          updated_at = excluded.updated_at
      `).run(
        binding.taskId,
        sessionId,
        JSON.stringify(binding),
        state,
        options?.executionId ?? null,
        options?.checkpoint ? JSON.stringify(options.checkpoint) : null,
        binding.createdAt,
        now
      );
      this.#db.exec("COMMIT");
    } catch (error) {
      try { this.#db.exec("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  updateTaskState(
    taskId: string,
    state: "ACTIVE" | "COMPLETED" | "FAILED",
    checkpoint?: unknown
  ): void {
    const now = Date.now();
    const existing = this.#db.prepare("SELECT checkpoint_json FROM pi_task_bindings WHERE task_id = ?")
      .get(taskId) as { checkpoint_json: string | null } | undefined;
    const previous = existing?.checkpoint_json ? JSON.parse(existing.checkpoint_json) as Record<string, unknown> : {};
    this.#db.prepare(`
      UPDATE pi_task_bindings
      SET state = ?, checkpoint_json = COALESCE(?, checkpoint_json), updated_at = ?
      WHERE task_id = ? AND state = 'ACTIVE'
    `).run(state, checkpoint ? JSON.stringify({ ...previous, ...(checkpoint as Record<string, unknown>) }) : null, now, taskId);
  }

  buildTaskBinding(input: {
    parentSessionId: string;
    projectId: string;
    branchId: string;
    role: LogicalRole;
    taskMode?: NarrativeTaskMode | undefined;
    workingContextSnapshotId?: string | undefined;
    attachmentIds?: readonly string[] | undefined;
    taskId?: string | undefined;
    selectedSkillId?: string | null | undefined;
    skillVersion?: string | null | undefined;
  }): NarrativeTaskBinding {
    const snapshotId = input.workingContextSnapshotId;
    let boundSnapshot: any = null;
    if (snapshotId) {
      boundSnapshot = this.#workingContextService?.getSnapshot(snapshotId, input.projectId);
      if (!boundSnapshot) {
        throw new Error(`WORKING_CONTEXT_SNAPSHOT_NOT_FOUND: snapshot '${snapshotId}' not found.`);
      }
      if (boundSnapshot.projectId !== input.projectId || boundSnapshot.branchId !== input.branchId) {
        throw new Error("TASK_BINDING_SCOPE_MISMATCH: snapshot scope does not match task project/branch.");
      }
    }

    const boundChapterId = boundSnapshot?.focusedObjectType === "CHAPTER" ? boundSnapshot.focusedObjectId
      : boundSnapshot?.structuredState?.chapterId ?? boundSnapshot?.chapterId ?? null;
    const scope = { projectId: input.projectId, branchId: input.branchId };
    const currentRevisions: RevisionVector = {
      canonRevisionId: this.#kernel.getActiveNarrativeRevision(scope)?.activeRevisionId ?? null,
      designRevisionId: this.#kernel.design.getCurrentAcceptedDesignRevision(scope)?.id ?? null,
      planRevisionId: this.#kernel.plan.getCurrentAcceptedPlanRevision(scope)?.id ?? null,
      sourceRevisionId: boundChapterId
        ? this.#kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId: boundChapterId })?.id ?? null
        : null
    };

    const baseRevisions: RevisionVector = boundSnapshot?.baseRevisions ?? currentRevisions;
    const mode: NarrativeTaskMode = input.taskMode ?? (
      input.role === "RESEARCHER"
        ? "RESEARCH_TO_WORKSPACE"
        : input.role === "WRITER"
        ? "MANUSCRIPT_REWRITE"
        : input.role === "PLANNER"
          ? "CHAPTER_PLANNING"
          : input.role === "ARCHITECT"
            ? "WORLD_BUILDING_STRUCTURING"
            : "DISCUSSION"
    );

    const plan = baseRevisions.planRevisionId ? this.#kernel.getReadBoundary().getPlanRevision(baseRevisions.planRevisionId) : null;
    const chapterOrder = boundChapterId ? this.#kernel.listChapterCatalog(scope).find(chapter => chapter.chapterId === boundChapterId)?.narrativeOrder : undefined;
    const povCharacterEntityId = plan?.chapterContracts.find(contract => contract.id === boundChapterId || contract.chapterNumber === chapterOrder)?.povCharacterEntityId;
    const povEntity = povCharacterEntityId ? this.#kernel.getReadBoundary().getEntity(povCharacterEntityId) : null;
    if (povEntity && (povEntity.projectId !== scope.projectId || povEntity.branchId !== scope.branchId)) throw new Error("TASK_BINDING_POV_SCOPE_MISMATCH");
    const taskId = input.taskId ?? `task-${Date.now()}-${randomUUID().slice(0, 8)}`;

    const binding: NarrativeTaskBinding = {
      taskId,
      projectId: input.projectId,
      branchId: input.branchId,
      mode,
      role: input.role,
      input: {
        snapshotIds: snapshotId ? [snapshotId] : [],
        ...(input.attachmentIds?.length ? { attachmentIds: [...input.attachmentIds] } : {}),
        primarySnapshotId: snapshotId ?? null,
        chapterId: boundChapterId,
        ...(boundSnapshot?.structuredState.selection &&
          typeof boundSnapshot.structuredState.selection === "object" &&
          typeof (boundSnapshot.structuredState.selection as Record<string, unknown>).startOffset === "number" &&
          typeof (boundSnapshot.structuredState.selection as Record<string, unknown>).endOffset === "number" &&
          typeof (boundSnapshot.structuredState.selection as Record<string, unknown>).selectedText === "string"
          ? { selection: {
            snapshotId: boundSnapshot.snapshotId,
            startOffset: (boundSnapshot.structuredState.selection as { startOffset: number }).startOffset,
            endOffset: (boundSnapshot.structuredState.selection as { endOffset: number }).endOffset,
            selectedTextHash: computeWorkingTextHash((boundSnapshot.structuredState.selection as { selectedText: string }).selectedText)
          } } : {})
      },
      target: boundSnapshot ? {
        surface: boundSnapshot.surface,
        objectType: boundSnapshot.focusedObjectType,
        objectId: boundSnapshot.focusedObjectId,
        expectedWorkingVersion: boundSnapshot.workingVersion,
        expectedContentHash: boundSnapshot.contentHash
      } : undefined,
      baseRevisions,
      visibility: {
        contextProfile: getRoleDefinition(input.role).defaultContextProfile,
        ...(povEntity ? { povCharacterEntityId: povEntity.id } : {}),
        narrativeBoundary: boundChapterId
          ? { kind: "CHAPTER", chapterId: boundChapterId }
          : { kind: "PLAN_HEAD" },
        allowAuthorOnlySecrets: input.role === "ARCHITECT" || input.role === "RESEARCHER",
        allowedSourceKinds: input.role === "WRITER"
          ? ["WORKING_CONTEXT", "CANON", "PLAN", "DESIGN", "EVIDENCE"]
          : ["WORKING_CONTEXT", "CANON", "PLAN", "DESIGN", "KNOWLEDGE", "EVIDENCE", "SOURCE"]
      },
      selectedSkillId: input.selectedSkillId ?? undefined,
      skillVersion: input.skillVersion ?? undefined,
      createdAt: Date.now()
    };

    return binding;
  }

  async executeTask(input: ExecuteTaskInput): Promise<PiSessionTurnResult> {
    let binding = input.taskBinding;
    let resumeRecord: TaskRecord | null = null;
    let selectedSkillRaw: string | undefined;
    if (!binding && input.resumeTaskId) {
      resumeRecord = this.getTaskRecord(input.resumeTaskId);
      if (!resumeRecord) {
        throw new Error(`TASK_NOT_FOUND: resume task '${input.resumeTaskId}' does not exist.`);
      }
      if (resumeRecord.sessionId !== input.parentSessionId || resumeRecord.binding.role !== input.role ||
        (input.workingContextSnapshotId && resumeRecord.binding.input.primarySnapshotId !== input.workingContextSnapshotId)) {
        throw new Error("TASK_RESUME_MISMATCH: task identity, role or input snapshot differs from the original binding.");
      }
      if (resumeRecord.state === "COMPLETED") throw new Error("TASK_ALREADY_COMPLETED: completed tasks cannot be run again.");
      binding = resumeRecord.binding;
    }

    if (!binding) {
      // Resolve project & branch from parent session registry
      const sessionRow = this.#db.prepare(`
        SELECT project_id, branch_id FROM pi_session_registry WHERE session_id = ?
      `).get(input.parentSessionId) as { project_id?: string; branch_id?: string } | undefined;
      const projectId = sessionRow?.project_id || "workspace-default";
      const branchId = sessionRow?.branch_id || "main";
      const selectedSkillId = input.selectedSkillId ?? (input.taskMode === "CHAPTER_AUDIT" ? "chapter-audit" : undefined);
      const selectedSkill = selectedSkillId
        ? this.#resourceService?.getSkill(selectedSkillId, undefined, projectId)
        : null;
      if (selectedSkillId && (!selectedSkill || !selectedSkill.enabled)) {
        throw new Error("TASK_SKILL_UNAVAILABLE: selected skill is missing, disabled or outside this project");
      }
      selectedSkillRaw = selectedSkill?.rawContent;
      const skillVersion = selectedSkill
        ? `${selectedSkill.version}:${createHash("sha256").update(selectedSkill.rawContent).digest("hex")}`
        : undefined;

      binding = this.buildTaskBinding({
        parentSessionId: input.parentSessionId,
        projectId,
        branchId,
        role: input.role,
        taskMode: input.taskMode,
        workingContextSnapshotId: input.workingContextSnapshotId,
        attachmentIds: input.attachmentIds,
        selectedSkillId: selectedSkill?.name,
        skillVersion
      });
    }
    if (!/^task-[a-zA-Z0-9-]+$/.test(binding.taskId)) {
      throw new Error("TASK_ID_INVALID: task identifier cannot be used as a filesystem path.");
    }
    const resumeCheckpoint = resumeRecord?.checkpointJson
      ? JSON.parse(resumeRecord.checkpointJson) as Record<string, unknown>
      : null;
    const resumeSessionRef = resumeCheckpoint?.piSessionRef;
    if (resumeRecord && typeof resumeSessionRef === "string" && !existsSync(resumeSessionRef)) {
      throw new Error("TASK_RESUME_CHECKPOINT_MISSING: original Pi execution session is unavailable.");
    }

    if (this.#activeTasks.has(binding.taskId)) throw new Error("TASK_ALREADY_RUNNING");
    let resolveCompletion!: () => void;
    const control: ActiveTaskControl = {
      taskId: binding.taskId, parentSessionId: input.parentSessionId,
      controller: new AbortController(), settled: false,
      completion: new Promise<void>((resolve) => { resolveCompletion = resolve; })
    };
    this.#activeTasks.set(binding.taskId, control);
    const signal = control.controller.signal;
    let artifactRetryCount = 0;
    try {
      // Always persist task binding before execution begins
      const executionId = `exec-${binding.taskId}`;
      this.saveTaskBinding(input.parentSessionId, binding, {
        executionId,
        checkpoint: { ...resumeCheckpoint, phase: "INITIALIZING", taskId: binding.taskId, brief: input.brief, startedAt: Date.now() },
        state: "ACTIVE"
      });

      // Create ISOLATED Pi runtime execution session.
      // This session starts with fresh messages containing ONLY the task brief and authorized context.
      // It DOES NOT inherit the continuous discussion messages from parentSessionId (no Architect secret leakage).
      const taskWorkspaceCwd = join(this.#dataDir, "tasks", binding.taskId);
      if (!existsSync(taskWorkspaceCwd)) {
        mkdirSync(taskWorkspaceCwd, { recursive: true });
      }
      const taskSessionDir = join(taskWorkspaceCwd, "sessions");
      if (!existsSync(taskSessionDir)) {
        mkdirSync(taskSessionDir, { recursive: true });
      }
      let skillPaths = this.#resourceService?.getEnabledSkillPaths(binding.projectId);
      if (binding.selectedSkillId) {
        if (!/^[a-z0-9-]{2,64}$/.test(binding.selectedSkillId)) throw new Error("TASK_SKILL_ID_INVALID");
        const frozenRoot = join(taskWorkspaceCwd, "skills", binding.selectedSkillId);
        const frozenPath = join(frozenRoot, "SKILL.md");
        if (!existsSync(frozenPath)) {
          if (resumeRecord) throw new Error("TASK_SKILL_SNAPSHOT_MISSING: selected skill cannot be recovered");
          if (!selectedSkillRaw) throw new Error("TASK_SKILL_SNAPSHOT_MISSING");
          mkdirSync(frozenRoot, { recursive: true });
          writeFileSync(frozenPath, selectedSkillRaw, { encoding: "utf-8", flag: "wx" });
        }
        const raw = readFileSync(frozenPath, "utf-8");
        const frozenVersion = `${binding.skillVersion?.split(":")[0]}:${createHash("sha256").update(raw).digest("hex")}`;
        if (frozenVersion !== binding.skillVersion) throw new Error("TASK_SKILL_SNAPSHOT_MISMATCH");
        skillPaths = [frozenPath];
      }

      const onSkillsLoaded = this.#resourceService?.captureSkillLoad(binding.projectId, executionId, skillPaths ?? [],
        binding.selectedSkillId && binding.skillVersion ? { name: binding.selectedSkillId, hash: binding.skillVersion.split(":")[1]! } : undefined);
      const createdArtifactKinds = new Set<NarrativeArtifact["kind"]>();
      const getRuntime = async (provider?: Parameters<ChapterAuditModelRunner>[0]["provider"]) => {
        if (control.runtime) return control.runtime;
        const externalReadTools = binding.role === "RESEARCHER"
        ? await this.#resourceService?.getResearchTools(binding.projectId) : undefined;
        signal.throwIfAborted();
        const isolatedRuntime = await createNarrativePiRuntime({
          sessionId: executionId,
          ...(typeof resumeSessionRef === "string" ? { piSessionRef: resumeSessionRef } : {}),
          projectId: binding.projectId,
          branchId: binding.branchId,
          workspaceCwd: taskWorkspaceCwd,
          sessionDir: taskSessionDir,
          defaultRole: binding.role,
          modelProfileId: input.modelProfileId,
          skillPaths,
          onSkillsLoaded,
          reviewedExtensionPaths: this.#resourceService?.getReviewedExtensionPaths(),
          onExtensionsLoaded: (paths, errors) => this.#resourceService?.recordExtensionLoad(paths, errors),
          externalReadTools,
          kernel: this.#kernel,
          provider: () =>
            provider
              ? Promise.resolve(provider)
              : this.#providerFactory.getProviderForRole(binding.role, input.modelProfileId ?? undefined),
          initialTaskBinding: binding,
          getWorkingContextSnapshot: (p, b, s) => this.#workingContextService?.getCurrentSnapshot(p, b, s as any),
          getWorkingContextSnapshotById: (sId) => this.#workingContextService?.getSnapshot(sId, binding?.projectId),
          onToolExecuted: (toolName, toolCallId, args, result) => {
            if (control.settled || signal.aborted) return;
            this.updateTaskState(binding!.taskId, "ACTIVE", {
              phase: "TOOL_EXECUTED",
              toolName,
              toolCallId,
              timestamp: Date.now()
            });
            if (this.#artifactBridge) {
              const artifact = this.#artifactBridge.handleToolExecution(
                input.parentSessionId,
                toolName,
                toolCallId,
                args,
                result,
                binding!.input.primarySnapshotId ?? undefined
              );
              if (artifact) {
                createdArtifactKinds.add(artifact.kind);
                input.onStreamEvent?.({ type: "artifact_created", artifact } as any);
              }
            }
          }
        });
        control.runtime = isolatedRuntime;
        signal.throwIfAborted();
        this.updateTaskState(binding.taskId, "ACTIVE", {
          phase: "READY", piSessionRef: isolatedRuntime.piSessionRef
        });

        return isolatedRuntime;
      };

      // Build the isolated input text
      let taskText = input.brief;
      const skillCommand = /^(\/skill:[^\s]+)(?:\s+|$)/.exec(input.brief)?.[1]
        || (binding.selectedSkillId ? `/skill:${binding.selectedSkillId}` : null);
      const cleanBrief = input.brief.replace(/^(\/skill:[^\s]+)(?:\s+|$)/, "").trimStart();

      if (binding.input.primarySnapshotId) {
        const notice = `[FORMAL_TASK: taskId=${binding.taskId}, role=${binding.role}, mode=${binding.mode}, snapshotId=${binding.input.primarySnapshotId}]\n`;
        taskText = skillCommand
          ? `${skillCommand} ${notice}${cleanBrief}`
          : `${notice}${cleanBrief}`;
      } else if (skillCommand) {
        taskText = `${skillCommand} ${cleanBrief}`;
      }

      this.updateTaskState(binding.taskId, "ACTIVE", {
        phase: "RUNNING",
        startedAt: Date.now()
      });

      if (binding.mode === "CHAPTER_AUDIT") {
        if (!this.#chapterAuditHandler) throw new Error("CHAPTER_AUDIT_HANDLER_UNAVAILABLE");
        if (binding.role !== "EXTRACTOR") throw new Error("CHAPTER_AUDIT_ROLE_REQUIRED");
        const snapshot = binding.input.primarySnapshotId
          ? this.#workingContextService?.getSnapshot(binding.input.primarySnapshotId, binding.projectId) : null;
        if (!snapshot) throw new Error("CHAPTER_AUDIT_SNAPSHOT_REQUIRED");
        const request = toChapterAuditRequest(snapshot, binding, input.auditRequest);
        const modelTurns: NarrativePiSendResult[] = [];
        const runModel: ChapterAuditModelRunner = async (modelInput) => {
          signal.throwIfAborted();
          const runtime = await getRuntime(modelInput.provider);
          signal.throwIfAborted();
          const result = await runtime.send({ text: `${skillCommand ? skillCommand + " " : ""}${modelInput.messages.map((message) => `[${message.role.toUpperCase()}]\n${message.content}`).join("\n\n")}`,
            role: binding!.role, taskBinding: binding, workingContextSnapshotId: binding!.input.primarySnapshotId ?? undefined,
            signal, systemPromptSupplement: modelInput.systemPrompt, responseFormat: modelInput.responseFormat,
            executionToolNames: [],
            onDelta: (text, partialText) => input.onStreamEvent?.({ type: "text_delta", text, partialText }) });
          modelTurns.push(result);
          signal.throwIfAborted();
          return { message: { role: "assistant", content: result.text }, ...(result.usage ? { usage: result.usage } : {}) };
        };
        const report = await this.#chapterAuditHandler(request, input.modelProfileId ?? undefined,
          { signal, runModel, skillVersion: binding.skillVersion });
        signal.throwIfAborted();
        const saved = this.#kernel.getReadBoundary().getChapterAuditRun?.(report.auditId);
        if (!saved || saved.projectId !== binding.projectId || saved.branchId !== binding.branchId || saved.chapterId !== request.chapterId) {
          throw new Error("TASK_OUTPUT_CONTRACT_UNSATISFIED: audit report was not persisted in the bound scope.");
        }
        toChapterAuditRequest(snapshot, binding, saved.report.request);
        if (saved.report.auditId !== report.auditId || saved.report.sourceTextHash !== request.draftTextHash) {
          throw new Error("TASK_OUTPUT_CONTRACT_UNSATISFIED: persisted audit evidence differs from task input.");
        }
        const text = `章节审计已完成。发现 ${report.findings.length} 项，覆盖范围 ${report.coverage}。请在章节审计面板核对证据。`;
        const result: PiSessionTurnResult = { turnId: input.turnId ?? randomUUID(), text,
          toolCalls: modelTurns.flatMap((turn) => [...turn.toolCalls]),
          ...(modelTurns.some((turn) => turn.usage) ? { usage: modelTurns.reduce((total, turn) => ({
            inputTokens: total.inputTokens + (turn.usage?.inputTokens ?? 0), outputTokens: total.outputTokens + (turn.usage?.outputTokens ?? 0)
          }), { inputTokens: 0, outputTokens: 0 }) } : {}),
          chapterAudit: { auditId: report.auditId, chapterId: request.chapterId, draftSnapshotId: request.draftSnapshotId } };
        this.updateTaskState(binding.taskId, "COMPLETED", { phase: "COMPLETED", terminalReason: "COMPLETED", completedAt: Date.now(),
          turnId: result.turnId, responseText: text, ...(result.usage ? { usage: result.usage } : {}),
          auditId: report.auditId, chapterId: request.chapterId, draftSnapshotId: request.draftSnapshotId, sourceTextHash: report.sourceTextHash });
        control.settled = true;
        input.onStreamEvent?.({ type: "chapter_audit_completed", projectId: binding.projectId, branchId: binding.branchId,
          chapterId: request.chapterId, auditId: report.auditId, draftSnapshotId: request.draftSnapshotId });
        return result;
      }
      const isolatedRuntime = await getRuntime();
      const taskContext = this.#kernel.contextCompiler.compile({
        projectId: binding.projectId, branchId: binding.branchId,
        canonRevisionId: binding.baseRevisions.canonRevisionId ?? "none",
        designRevisionId: binding.baseRevisions.designRevisionId ?? "none",
        planRevisionId: binding.baseRevisions.planRevisionId ?? "none",
        profile: binding.visibility.contextProfile, boundary: binding.visibility.narrativeBoundary,
        ...(binding.visibility.povCharacterEntityId ? { povCharacterEntityId: binding.visibility.povCharacterEntityId } : {}),
        budget: { detailTier: "FULL", maxCharacters: 24000 }
      });

      // Inject customized PromptStudio role overlay + auto-injected Skills + Wave 6-9 TemporalWiki/LiveState
      // so BOUND_TASK execution is no longer blind to modern memory & style rules.
      const customPromptBlocks: string[] = [];
      if (this.#promptStore) {
        try {
          const activeBase = this.#promptStore.getActive("base-system");
          if (activeBase?.content?.trim() && activeBase.content.trim() !== DEFAULT_BASE_SYSTEM_PROMPT.trim()) {
            customPromptBlocks.push(`【作者自定义基础提示词（优先生效，仍须遵守硬策略）】\n${activeBase.content.trim()}`);
          }
          const activeRole = this.#promptStore.getActive(`role-${binding.role.toLowerCase()}`);
          const defaultRole = (DEFAULT_ROLE_OVERLAYS[binding.role] ?? "").trim();
          if (activeRole?.content?.trim() && activeRole.content.trim() !== defaultRole) {
            customPromptBlocks.push(`【作者自定义角色覆盖规范 - ${binding.role}（优先生效，覆盖默认角色覆盖，仍须遵守硬策略）】\n${activeRole.content.trim()}`);
          }
        } catch {
          // Non-fatal fallback to default role overlays
        }
      }

      const resolvedTaskSkills = this.#resourceService
        ? this.#resourceService.resolveAutoInjectSkills({
            projectId: binding.projectId,
            role: binding.role,
            selectedSkillId: binding.selectedSkillId ?? undefined
          })
        : { renderedBlock: "", receipts: [] as const };

      let taskWikiStableBlock = "";
      let taskWikiVolatileBlock = "";
      try {
        const taskScope = { projectId: binding.projectId, branchId: binding.branchId };
        const revealSpoilers = binding.visibility.allowAuthorOnlySecrets;
        const includeDraftOverlay = binding.visibility.allowedSourceKinds.includes("WORKING_CONTEXT");
        const handoff = buildWriterHandoffProjection(this.#kernel, taskScope, {
          ...(binding.input.chapterId ? { targetChapterId: binding.input.chapterId } : {}),
          includeDraftOverlay,
          revealSpoilers
        });
        const triggeredWiki = this.#kernel.temporalWiki.previewTriggers({
          ...taskScope,
          boundaryChapterOrder: handoff.ledger.boundaryChapterOrder,
          scanText: [cleanBrief, handoff.previousChapterTail?.tailText ?? ""].filter(Boolean).join("\n\n"),
          includeDraftOverlay,
          tokenBudget: 2000,
          revealSpoilers,
          includeAuthorOnlyTruth: revealSpoilers || binding.role === "CRITIC"
        });
        const hasWave69Memory =
          handoff.ledger.allChapters.length > 0 ||
          handoff.ledger.wikiIndexL0.length > 0 ||
          triggeredWiki.triggered.length > 0;
        if (hasWave69Memory) {
          const split = renderLayeredNarrativeContextSplit({
            projectId: binding.projectId,
            branchId: binding.branchId,
            role: binding.role,
            ledger: handoff.ledger,
            triggeredWiki,
            previousChapterTail: handoff.previousChapterTail,
            workingFocus: null
          });
          taskWikiStableBlock = [split.stableSystemPrefix, split.chapterSessionPrefix].filter(Boolean).join("\n\n");
          if (triggeredWiki.triggered.length > 0) {
            taskWikiVolatileBlock = split.turnVolatileContext;
          }
        }
      } catch {
        // Non-fatal fallback if scope has no TemporalWiki/Ledger metadata yet
      }

      const systemPromptSupplement = [
        ...customPromptBlocks,
        resolvedTaskSkills.renderedBlock,
        renderContextPackage(taskContext),
        taskWikiStableBlock
      ]
        .filter(Boolean)
        .join("\n\n");

      const effectiveTaskText = taskWikiVolatileBlock
        ? `${taskText}\n\n<turn_narrative_context>\n${taskWikiVolatileBlock}\n</turn_narrative_context>`
        : taskText;

      let result = await isolatedRuntime.send({
        systemPromptSupplement,
        signal,
        text: effectiveTaskText,
        role: binding.role,
        taskBinding: binding,
        workingContextSnapshotId: binding.input.primarySnapshotId ?? undefined,
        onDelta: (delta, accumulated) => {
          input.onStreamEvent?.({ type: "text_delta", text: delta, partialText: accumulated });
        },
        onToolStart: (toolName, toolCallId, args) => {
          input.onStreamEvent?.({ type: "tool_start", toolName, toolCallId, args });
        },
        onToolEnd: (toolName, toolCallId, success, res) => {
          input.onStreamEvent?.({ type: "tool_end", toolName, toolCallId, success, result: res });
        }
      });

      signal.throwIfAborted();
      const expectedArtifactKind = requiredArtifactKind(binding.mode);
      if (expectedArtifactKind && !createdArtifactKinds.has(expectedArtifactKind)) {
        artifactRetryCount = 1;
        this.updateTaskState(binding.taskId, "ACTIVE", {
          phase: "ARTIFACT_RETRY",
          expectedArtifactKind,
          artifactRetryCount,
          responseText: result.text,
          ...(result.usage ? { usage: result.usage } : {}),
          retryStartedAt: Date.now()
        });
        const retryText = expectedArtifactKind === "DESIGN_PROPOSAL"
          ? `[交付校验] 上一轮没有创建可审阅的 DesignProposal，因此任务尚未完成。请基于刚才已读取的来源，立即调用 design_propose_change 创建非空、字段符合工具 schema 的候选；保留来源与不确定性，不要接受提案。若无法做到，请说明具体缺少的信息。`
          : expectedArtifactKind === "PLAN_PROPOSAL"
            ? `[交付校验] 上一轮没有创建可审阅的 PlanProposal，因此任务尚未完成。请基于已读取的 Plan 和来源，立即调用 plan_propose_change 创建候选；严格满足用户要求的章节数量，每章需填目标、事件、人物当时可知信息和承接问题。若无法做到，请说明具体缺少的信息。`
            : `[交付校验] 上一轮没有创建正文修改候选，因此任务尚未完成。请立即调用 manuscript_patch_propose 提交符合事实、口吻和视角限制的局部编辑。若无法做到，请说明具体缺少的信息。`;
        const requiredToolName = expectedArtifactKind === "DESIGN_PROPOSAL"
          ? "design_propose_change"
          : expectedArtifactKind === "PLAN_PROPOSAL"
            ? "plan_propose_change"
            : "manuscript_patch_propose";
        signal.throwIfAborted();
        const retry = await isolatedRuntime.send({
          systemPromptSupplement,
          signal,
          text: retryText,
          role: binding.role,
          taskBinding: binding,
          requiredToolName,
          workingContextSnapshotId: binding.input.primarySnapshotId ?? undefined,
          onDelta: (delta, accumulated) => {
            input.onStreamEvent?.({ type: "text_delta", text: delta, partialText: accumulated });
          },
          onToolStart: (toolName, toolCallId, args) => {
            input.onStreamEvent?.({ type: "tool_start", toolName, toolCallId, args });
          },
          onToolEnd: (toolName, toolCallId, success, res) => {
            input.onStreamEvent?.({ type: "tool_end", toolName, toolCallId, success, result: res });
          }
        });
        result = {
          ...retry,
          text: [result.text, retry.text].filter(Boolean).join("\n\n"),
          toolCalls: [...result.toolCalls, ...retry.toolCalls],
          ...((result.usage || retry.usage) ? {
            usage: {
              inputTokens: (result.usage?.inputTokens ?? 0) + (retry.usage?.inputTokens ?? 0),
              outputTokens: (result.usage?.outputTokens ?? 0) + (retry.usage?.outputTokens ?? 0)
            }
          } : {})
        };
      }
      signal.throwIfAborted();
      if (expectedArtifactKind && !createdArtifactKinds.has(expectedArtifactKind)) {
        const toolNames = result.toolCalls.map((call) => call.name);
        const toolTrace = toolNames.length > 0 ? toolNames.join(", ") : "none";
        throw new Error(`TASK_OUTPUT_CONTRACT_UNSATISFIED: mode '${binding.mode}' did not create ${expectedArtifactKind} after one bounded artifact retry (taskId=${binding.taskId}; artifactRetryCount=${artifactRetryCount}; toolCalls=${toolTrace}).`);
      }

      result = {
        ...result,
        turnId: input.turnId ?? result.turnId,
        ...(resolvedTaskSkills.receipts.length > 0 ? { injectedSkills: resolvedTaskSkills.receipts } : {})
      };
      // Mark completed
      this.updateTaskState(binding.taskId, "COMPLETED", {
        phase: "COMPLETED",
        terminalReason: "COMPLETED",
        completedAt: Date.now(),
        artifactRetryCount,
        turnId: result.turnId,
        responseText: result.text,
        ...(result.usage ? { usage: result.usage } : {}),
        brief: input.brief,
        toolCount: result.toolCalls.length
      });

      control.settled = true;
      return result;
    } catch (err: any) {
      this.updateTaskState(binding.taskId, "FAILED", {
        phase: signal.aborted ? "CANCELLED" : "FAILED",
        terminalReason: signal.aborted ? "CANCELLED" : "FAILED",
        failedAt: Date.now(),
        artifactRetryCount,
        error: signal.aborted ? "TASK_CANCELLED" : err?.message || String(err)
      });
      throw signal.aborted ? new Error("TASK_CANCELLED", { cause: err }) : err;
    } finally {
      control.settled = true;
      try { control.runtime?.dispose(); }
      finally {
        this.#activeTasks.delete(control.taskId);
        resolveCompletion();
      }
    }
  }
}
