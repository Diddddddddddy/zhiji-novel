import type { DatabaseSync } from "node:sqlite";
import type {
  ReviewItemRecord,
  ReviewDecisionRecord,
  ReviewStore,
  ReviewItemStatus,
  ReviewFinding,
  ProjectBranch
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

type Row = Record<string, unknown>;

const asString = (val: unknown): string => String(val ?? "");
const asNullableString = (val: unknown): string | null => (val === null || val === undefined ? null : String(val));
const asNumber = (val: unknown): number => Number(val ?? 0);

function parseJson<T>(val: unknown, fallback: T): T {
  if (typeof val !== "string" || !val.trim()) return fallback;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

export class SqliteReviewStore implements ReviewStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  createReviewItem(item: ReviewItemRecord): void {
    const existing = this.getReviewItem(item.id);
    if (existing) {
      if (existing.status !== "PENDING" && existing.status !== item.status) {
        throw new NarrativeAuthorityError(
          "IDEMPOTENCY_CONFLICT",
          `Review item ${item.id} already exists with status ${existing.status}`
        );
      }
      return;
    }

    const stmt = this.#db.prepare(`
      INSERT INTO review_items (
        id, type, target_id, project_id, branch_id, chapter_id,
        base_revision_id, operation_id, source_actor_kind, source_actor_id,
        source_role, title, semantic_summary, is_blocking,
        available_actions_json, findings_json, payload_json, status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      item.id,
      item.type,
      item.targetId,
      item.scope.projectId,
      item.scope.branchId,
      item.scope.chapterId ?? null,
      item.baseRevisionId ?? null,
      item.operationId ?? null,
      item.sourceActor.kind,
      item.sourceActor.id,
      item.sourceRole ?? null,
      item.title,
      item.semanticSummary,
      item.isBlocking ? 1 : 0,
      JSON.stringify(item.availableActions ?? ["ACCEPT", "REJECT"]),
      item.findings ? JSON.stringify(item.findings) : null,
      JSON.stringify(item.payload ?? {}),
      item.status,
      item.createdAt,
      item.updatedAt
    );
  }

  getReviewItem(id: string): ReviewItemRecord | null {
    const stmt = this.#db.prepare(`SELECT * FROM review_items WHERE id = ?`);
    const row = stmt.get(id) as Row | undefined;
    if (!row) return null;
    return this.#rowToItem(row);
  }

  listReviewItems(
    scope: ProjectBranch,
    filter?: { readonly status?: ReviewItemStatus | undefined }
  ): readonly ReviewItemRecord[] {
    let sql = `SELECT * FROM review_items WHERE project_id = ? AND branch_id = ?`;
    const params: (string | number)[] = [scope.projectId, scope.branchId];

    if (filter?.status) {
      sql += ` AND status = ?`;
      params.push(filter.status);
    }
    sql += ` ORDER BY created_at DESC`;

    const rows = this.#db.prepare(sql).all(...params) as Row[];
    return rows.map((r) => this.#rowToItem(r));
  }

  updateReviewItemStatus(id: string, status: ReviewItemStatus, updatedAt: number): void {
    const stmt = this.#db.prepare(`
      UPDATE review_items
      SET status = ?, updated_at = ?
      WHERE id = ?
    `);
    stmt.run(status, updatedAt, id);
  }

  updateReviewItemFindings(id: string, findings: readonly ReviewFinding[], updatedAt: number): void {
    const stmt = this.#db.prepare(`
      UPDATE review_items
      SET findings_json = ?, updated_at = ?
      WHERE id = ?
    `);
    stmt.run(JSON.stringify(findings), updatedAt, id);
  }

  recordDecision(decision: ReviewDecisionRecord): void {
    const stmt = this.#db.prepare(`
      INSERT INTO review_decisions (
        id, review_item_id, actor_kind, actor_id, action,
        status, reason, resolution_json, authority_result_id,
        operation_id, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        reason = excluded.reason,
        resolution_json = excluded.resolution_json,
        authority_result_id = excluded.authority_result_id,
        operation_id = excluded.operation_id,
        error = excluded.error,
        updated_at = excluded.updated_at
    `);

    stmt.run(
      decision.id,
      decision.reviewItemId,
      decision.actor.kind,
      decision.actor.id,
      decision.action,
      decision.status,
      decision.reason ?? null,
      decision.resolution ? JSON.stringify(decision.resolution) : null,
      decision.authorityResultId ?? null,
      decision.operationId ?? null,
      decision.error ?? null,
      decision.createdAt,
      decision.updatedAt
    );
  }

  updateDecision(id: string, update: Partial<ReviewDecisionRecord>): void {
    const existing = this.getDecision(id);
    if (!existing) {
      throw new NarrativeAuthorityError("NOT_FOUND", `Review decision ${id} not found`);
    }

    const merged: ReviewDecisionRecord = {
      ...existing,
      ...update,
      id: existing.id,
      reviewItemId: existing.reviewItemId,
      createdAt: existing.createdAt,
      updatedAt: update.updatedAt ?? Date.now()
    };
    this.recordDecision(merged);
  }

  getDecision(id: string): ReviewDecisionRecord | null {
    const stmt = this.#db.prepare(`SELECT * FROM review_decisions WHERE id = ?`);
    const row = stmt.get(id) as Row | undefined;
    if (!row) return null;
    return this.#rowToDecision(row);
  }

  getDecisionsForItem(reviewItemId: string): readonly ReviewDecisionRecord[] {
    const stmt = this.#db.prepare(`
      SELECT * FROM review_decisions
      WHERE review_item_id = ?
      ORDER BY created_at ASC
    `);
    const rows = stmt.all(reviewItemId) as Row[];
    return rows.map((r) => this.#rowToDecision(r));
  }

  #rowToItem(row: Row): ReviewItemRecord {
    return {
      id: asString(row.id),
      type: asString(row.type) as any,
      targetId: asString(row.target_id),
      scope: {
        projectId: asString(row.project_id),
        branchId: asString(row.branch_id),
        ...(row.chapter_id ? { chapterId: asString(row.chapter_id) } : {})
      },
      baseRevisionId: asNullableString(row.base_revision_id),
      operationId: asNullableString(row.operation_id) ?? undefined,
      sourceActor: {
        kind: asString(row.source_actor_kind) as "user" | "agent",
        id: asString(row.source_actor_id)
      },
      sourceRole: (asNullableString(row.source_role) as any) ?? undefined,
      title: asString(row.title),
      semanticSummary: asString(row.semantic_summary),
      isBlocking: asNumber(row.is_blocking) === 1,
      availableActions: parseJson(row.available_actions_json, ["ACCEPT", "REJECT"]),
      findings: parseJson(row.findings_json, undefined),
      payload: parseJson(row.payload_json, {}),
      status: asString(row.status) as any,
      createdAt: asNumber(row.created_at),
      updatedAt: asNumber(row.updated_at)
    };
  }

  #rowToDecision(row: Row): ReviewDecisionRecord {
    return {
      id: asString(row.id),
      reviewItemId: asString(row.review_item_id),
      actor: {
        kind: asString(row.actor_kind) as "user" | "agent",
        id: asString(row.actor_id)
      },
      action: asString(row.action) as any,
      status: asString(row.status) as any,
      reason: asNullableString(row.reason) ?? undefined,
      resolution: parseJson(row.resolution_json, undefined),
      authorityResultId: asNullableString(row.authority_result_id) ?? undefined,
      operationId: asNullableString(row.operation_id) ?? undefined,
      error: asNullableString(row.error) ?? undefined,
      createdAt: asNumber(row.created_at),
      updatedAt: asNumber(row.updated_at)
    };
  }
}
