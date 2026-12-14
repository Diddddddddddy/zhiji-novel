import type { DatabaseSync } from "node:sqlite";
import type {
  DurableOperation,
  CreateOperationInput,
  OperationStatus,
  OperationEvent,
  OperationCheckpoint,
  RoleOutput,
  ProjectBranch,
  IdempotentSideEffectRecord
} from "@narrative-os/contracts";

export class SqliteOperationStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  runInTransaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // Preserve the original persistence error if SQLite already closed the transaction.
      }
      throw error;
    }
  }

  createOperation(input: CreateOperationInput): DurableOperation {
    const now = Date.now();
    const op: DurableOperation = {
      operationId: input.operationId,
      projectId: input.projectId,
      branchId: input.branchId,
      taskType: input.taskType,
      role: input.role,
      actor: input.actor,
      taskDescription: input.taskDescription,
      parentOperationId: input.parentOperationId,
      chapterId: input.chapterId,
      revisionBinding: input.revisionBinding,
      contextFingerprint: input.contextFingerprint,
      idempotencyKey: input.idempotencyKey,
      status: "QUEUED",
      createdAt: now,
      updatedAt: now
    };

    const stmt = this.#db.prepare(`
      INSERT INTO durable_operations (
        operation_id, project_id, branch_id, task_type, role,
        actor_kind, actor_id, task_description, parent_operation_id,
        canon_revision_id, design_revision_id, plan_revision_id, source_revision_id,
        chapter_id, context_fingerprint, idempotency_key, status, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?
      )
    `);

    stmt.run(
      op.operationId, op.projectId, op.branchId, op.taskType, op.role,
      op.actor.kind, op.actor.id, op.taskDescription, op.parentOperationId ?? null,
      op.revisionBinding.canonRevisionId ?? null,
      op.revisionBinding.designRevisionId ?? null,
      op.revisionBinding.planRevisionId ?? null,
      op.revisionBinding.sourceRevisionId ?? null,
      op.chapterId ?? null,
      op.contextFingerprint ?? null,
      op.idempotencyKey, op.status, op.createdAt, op.updatedAt
    );

    return op;
  }

  getOperation(operationId: string): DurableOperation | null {
    const row = this.#db.prepare("SELECT * FROM durable_operations WHERE operation_id = ?").get(operationId) as any;
    if (!row) return null;
    return this.#mapRowToOperation(row);
  }

  getOperationByIdempotencyKey(key: string): DurableOperation | null {
    const row = this.#db.prepare("SELECT * FROM durable_operations WHERE idempotency_key = ?").get(key) as any;
    if (!row) return null;
    return this.#mapRowToOperation(row);
  }

  updateOperationStatus(
    operationId: string,
    status: OperationStatus,
    options?: { finalOutput?: RoleOutput; failureReason?: string }
  ): DurableOperation {
    const now = Date.now();
    const finalOutputJson = options?.finalOutput ? JSON.stringify(options.finalOutput) : null;
    const failureReason = options?.failureReason ?? null;

    this.#db.prepare(`
      UPDATE durable_operations
      SET status = ?, final_output_json = COALESCE(?, final_output_json),
          failure_reason = COALESCE(?, failure_reason), updated_at = ?
      WHERE operation_id = ?
    `).run(status, finalOutputJson, failureReason, now, operationId);

    const updated = this.getOperation(operationId);
    if (!updated) throw new Error(`Operation ${operationId} not found after status update`);
    return updated;
  }

  listOperations(scope?: ProjectBranch, filter?: { status?: OperationStatus; role?: string }): DurableOperation[] {
    let sql = "SELECT * FROM durable_operations";
    const params: unknown[] = [];
    const where: string[] = [];

    if (scope && scope.projectId) {
      where.push("project_id = ?");
      params.push(scope.projectId);
      if (scope.branchId) {
        where.push("branch_id = ?");
        params.push(scope.branchId);
      }
    }

    if (filter?.status) {
      where.push("status = ?");
      params.push(filter.status);
    }
    if (filter?.role) {
      where.push("role = ?");
      params.push(filter.role);
    }
    if (where.length > 0) {
      sql += " WHERE " + where.join(" AND ");
    }
    sql += " ORDER BY created_at DESC";

    const rows = (this.#db.prepare(sql).all as any)(...params) as any[];
    return rows.map((r) => this.#mapRowToOperation(r));
  }

  appendOperationEvent(event: OperationEvent): void {
    this.#db.prepare(`
      INSERT INTO operation_events (
        operation_id, sequence, event_type, payload_json,
        related_artifact_id, related_tool_name, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.operationId,
      event.sequence,
      event.eventType,
      event.payload ? JSON.stringify(event.payload) : null,
      event.relatedArtifactId ?? null,
      event.relatedToolName ?? null,
      event.timestamp
    );
  }

  listOperationEvents(operationId: string, afterSequence = 0): OperationEvent[] {
    const rows = this.#db.prepare(`
      SELECT * FROM operation_events
      WHERE operation_id = ? AND sequence > ?
      ORDER BY sequence ASC
    `).all(operationId, afterSequence) as any[];

    return rows.map((r) => ({
      operationId: r.operation_id,
      sequence: Number(r.sequence),
      eventType: r.event_type,
      payload: r.payload_json ? JSON.parse(r.payload_json) : undefined,
      relatedArtifactId: r.related_artifact_id ?? undefined,
      relatedToolName: r.related_tool_name ?? undefined,
      timestamp: Number(r.timestamp)
    }));
  }

  saveCheckpoint(checkpoint: OperationCheckpoint): void {
    this.#db.prepare(`
      INSERT OR REPLACE INTO operation_checkpoints (
        checkpoint_id, operation_id, step_index, current_role,
        completed_effects_json, generated_artifacts_json, pending_tasks_json,
        pending_review_state_json, bound_revision_fingerprint, last_durable_event_sequence,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      checkpoint.checkpointId,
      checkpoint.operationId,
      checkpoint.stepIndex,
      checkpoint.currentRole,
      JSON.stringify(checkpoint.completedToolEffectIds),
      JSON.stringify(checkpoint.generatedArtifactIds),
      JSON.stringify(checkpoint.pendingChildTasks),
      checkpoint.pendingReviewState ? JSON.stringify(checkpoint.pendingReviewState) : null,
      checkpoint.boundRevisionFingerprint,
      checkpoint.lastDurableEventSequence,
      checkpoint.createdAt
    );
  }

  getLatestCheckpoint(operationId: string): OperationCheckpoint | null {
    const row = this.#db.prepare(`
      SELECT * FROM operation_checkpoints
      WHERE operation_id = ?
      ORDER BY step_index DESC, created_at DESC
      LIMIT 1
    `).get(operationId) as any;

    if (!row) return null;
    return {
      checkpointId: row.checkpoint_id,
      operationId: row.operation_id,
      stepIndex: Number(row.step_index),
      currentRole: row.current_role,
      completedToolEffectIds: JSON.parse(row.completed_effects_json),
      generatedArtifactIds: JSON.parse(row.generated_artifacts_json),
      pendingChildTasks: JSON.parse(row.pending_tasks_json),
      pendingReviewState: row.pending_review_state_json ? JSON.parse(row.pending_review_state_json) : undefined,
      boundRevisionFingerprint: row.bound_revision_fingerprint,
      lastDurableEventSequence: Number(row.last_durable_event_sequence),
      createdAt: Number(row.created_at)
    };
  }

  recordIdempotentSideEffect(
    key: string,
    operationId: string,
    toolName: string,
    result: unknown,
    options?: { requestJson?: string; artifactId?: string; status?: "RUNNING" | "COMMITTED" | "FAILED" }
  ): void {
    const status = options?.status ?? "COMMITTED";
    const requestJson = options?.requestJson ?? null;
    const artifactId = options?.artifactId ?? null;

    this.#db.prepare(`
      INSERT OR REPLACE INTO idempotent_side_effects (
        idempotency_key, operation_id, tool_name, result_json, request_json, artifact_id, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(key, operationId, toolName, JSON.stringify(result), requestJson, artifactId, status, Date.now());
  }

  getIdempotentSideEffect<T = unknown>(key: string): T | null {
    const row = this.#db.prepare("SELECT result_json FROM idempotent_side_effects WHERE idempotency_key = ?").get(key) as any;
    if (!row) return null;
    return JSON.parse(row.result_json) as T;
  }

  getIdempotentSideEffectRecord<T = unknown>(key: string): IdempotentSideEffectRecord<T> | null {
    const row = this.#db.prepare("SELECT * FROM idempotent_side_effects WHERE idempotency_key = ?").get(key) as any;
    if (!row) return null;
    return {
      idempotencyKey: row.idempotency_key,
      operationId: row.operation_id,
      toolName: row.tool_name,
      requestJson: row.request_json ?? undefined,
      artifactId: row.artifact_id ?? undefined,
      status: (row.status ?? "COMMITTED") as "RUNNING" | "COMMITTED" | "FAILED",
      result: JSON.parse(row.result_json) as T,
      createdAt: Number(row.created_at)
    };
  }

  listIdempotentSideEffects(operationId: string): readonly IdempotentSideEffectRecord[] {
    const rows = this.#db.prepare(`
      SELECT * FROM idempotent_side_effects
      WHERE operation_id = ?
      ORDER BY created_at ASC
    `).all(operationId) as any[];

    return rows.map((row) => ({
      idempotencyKey: row.idempotency_key,
      operationId: row.operation_id,
      toolName: row.tool_name,
      requestJson: row.request_json ?? undefined,
      artifactId: row.artifact_id ?? undefined,
      status: (row.status ?? "COMMITTED") as "RUNNING" | "COMMITTED" | "FAILED",
      result: JSON.parse(row.result_json),
      createdAt: Number(row.created_at)
    }));
  }

  #mapRowToOperation(row: any): DurableOperation {
    return {
      operationId: row.operation_id,
      projectId: row.project_id,
      branchId: row.branch_id,
      taskType: row.task_type,
      role: row.role,
      actor: { kind: row.actor_kind, id: row.actor_id },
      taskDescription: row.task_description,
      parentOperationId: row.parent_operation_id ?? undefined,
      chapterId: row.chapter_id ?? undefined,
      revisionBinding: {
        projectId: row.project_id,
        branchId: row.branch_id,
        canonRevisionId: row.canon_revision_id ?? null,
        designRevisionId: row.design_revision_id ?? null,
        planRevisionId: row.plan_revision_id ?? null,
        sourceRevisionId: row.source_revision_id ?? null
      },
      contextFingerprint: row.context_fingerprint ?? undefined,
      idempotencyKey: row.idempotency_key,
      status: row.status,
      finalOutput: row.final_output_json ? JSON.parse(row.final_output_json) : undefined,
      failureReason: row.failure_reason ?? undefined,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }
}
