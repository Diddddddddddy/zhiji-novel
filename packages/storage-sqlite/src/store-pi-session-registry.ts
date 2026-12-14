import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PiSessionRecord } from "@narrative-os/contracts";

export interface CreatePiSessionInput {
  sessionId?: string | undefined;
  piSessionRef?: string | undefined;
  projectId?: string | null | undefined;
  branchId?: string | null | undefined;
  title?: string | undefined;
  defaultRole?: string | null | undefined;
  modelProfileId?: string | null | undefined;
  resourceRoot?: string | null | undefined;
}

export interface UpdatePiSessionInput {
  title?: string | undefined;
  defaultRole?: string | null | undefined;
  modelProfileId?: string | null | undefined;
  resourceRoot?: string | null | undefined;
}

export class SqlitePiSessionRegistryStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  createSession(input: CreatePiSessionInput): PiSessionRecord {
    const now = Date.now();
    const sessionId = input.sessionId ?? randomUUID();
    const piSessionRef = input.piSessionRef ?? `pi-${sessionId}`;
    const title = input.title?.trim() || "New Pi Session";
    const projectId = input.projectId ?? null;
    const branchId = input.branchId ?? null;
    const defaultRole = input.defaultRole ?? null;
    const modelProfileId = input.modelProfileId ?? null;
    const resourceRoot = input.resourceRoot ?? null;

    this.#db.prepare(`
      INSERT INTO pi_session_registry (
        session_id, pi_session_ref, project_id, branch_id, title,
        default_role, model_profile_id, resource_root, created_at, updated_at, last_opened_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      piSessionRef,
      projectId,
      branchId,
      title,
      defaultRole,
      modelProfileId,
      resourceRoot,
      now,
      now,
      now
    );

    return {
      sessionId,
      piSessionRef,
      projectId,
      branchId,
      title,
      defaultRole,
      modelProfileId,
      resourceRoot,
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now
    };
  }

  getSession(sessionId: string): PiSessionRecord | null {
    const row = this.#db.prepare(
      "SELECT * FROM pi_session_registry WHERE session_id = ?"
    ).get(sessionId) as any;
    return row ? this.#mapRow(row) : null;
  }

  getSessionByRef(piSessionRef: string): PiSessionRecord | null {
    const row = this.#db.prepare(
      "SELECT * FROM pi_session_registry WHERE pi_session_ref = ?"
    ).get(piSessionRef) as any;
    return row ? this.#mapRow(row) : null;
  }

  listSessions(scope?: { projectId?: string | undefined; branchId?: string | undefined }): readonly PiSessionRecord[] {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (scope?.projectId) {
      conditions.push("project_id = ?");
      params.push(scope.projectId);
    }
    if (scope?.branchId) {
      conditions.push("branch_id = ?");
      params.push(scope.branchId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT * FROM pi_session_registry ${whereClause} ORDER BY updated_at DESC`;
    const rows = (this.#db.prepare(sql).all as any)(...params) as any[];
    return rows.map((r) => this.#mapRow(r));
  }

  updateSession(sessionId: string, updates: UpdatePiSessionInput): PiSessionRecord | null {
    const existing = this.getSession(sessionId);
    if (!existing) return null;

    const title = updates.title !== undefined ? updates.title.trim() : existing.title;
    const defaultRole = updates.defaultRole !== undefined ? updates.defaultRole : existing.defaultRole;
    const modelProfileId = updates.modelProfileId !== undefined ? updates.modelProfileId : existing.modelProfileId;
    const resourceRoot = updates.resourceRoot !== undefined ? updates.resourceRoot : existing.resourceRoot;
    const now = Date.now();

    this.#db.prepare(`
      UPDATE pi_session_registry
      SET title = ?, default_role = ?, model_profile_id = ?, resource_root = ?, updated_at = ?
      WHERE session_id = ?
    `).run(title, defaultRole, modelProfileId, resourceRoot, now, sessionId);

    return {
      ...existing,
      title,
      defaultRole,
      modelProfileId,
      resourceRoot,
      updatedAt: now
    };
  }

  touchSession(sessionId: string): void {
    const now = Date.now();
    this.#db.prepare(
      "UPDATE pi_session_registry SET last_opened_at = ?, updated_at = ? WHERE session_id = ?"
    ).run(now, now, sessionId);
  }

  deleteSession(sessionId: string): boolean {
    const info = this.#db.prepare("DELETE FROM pi_session_registry WHERE session_id = ?").run(sessionId) as any;
    return (info?.changes ?? 0) > 0;
  }

  #mapRow(row: any): PiSessionRecord {
    return {
      sessionId: String(row.session_id),
      piSessionRef: String(row.pi_session_ref),
      projectId: row.project_id ? String(row.project_id) : null,
      branchId: row.branch_id ? String(row.branch_id) : null,
      title: String(row.title),
      defaultRole: row.default_role ? String(row.default_role) : null,
      modelProfileId: row.model_profile_id ? String(row.model_profile_id) : null,
      resourceRoot: row.resource_root ? String(row.resource_root) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      lastOpenedAt: row.last_opened_at ? Number(row.last_opened_at) : null
    };
  }
}
