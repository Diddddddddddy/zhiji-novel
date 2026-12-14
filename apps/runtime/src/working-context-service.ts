import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  computeWorkingContentHash,
  type StudioSurface,
  type WorkingContextCaptureInput,
  type WorkingContextSnapshot
} from "@narrative-os/contracts";

type SnapshotRow = {
  snapshot_id: string;
  project_id: string;
  branch_id: string;
  surface: string;
  focused_object_type?: string | null;
  focused_object_id?: string | null;
  base_revisions_json: string;
  working_version: number;
  content_hash: string;
  structured_state_json: string;
  summary?: string | null;
  created_at: number;
};

/** Durable, non-authoritative Studio working context. */
export class WorkingContextService {
  readonly #db?: DatabaseSync | undefined;
  readonly #snapshotsById = new Map<string, WorkingContextSnapshot>();
  readonly #currentByScope = new Map<string, WorkingContextSnapshot>();
  readonly #versionByScope = new Map<string, number>();

  constructor(db?: DatabaseSync) {
    this.#db = db;
  }

  #scopeKey(projectId: string, branchId: string, surface: StudioSurface, focusedObjectType?: string | null, focusedObjectId?: string | null): string {
    return `${projectId}:${branchId}:${surface}:${focusedObjectType ?? ""}:${focusedObjectId ?? ""}`;
  }

  #clone<T>(value: T): T {
    return structuredClone(value);
  }

  #fromRow(row: SnapshotRow): WorkingContextSnapshot {
    return {
      snapshotId: row.snapshot_id,
      projectId: row.project_id,
      branchId: row.branch_id,
      surface: row.surface as StudioSurface,
      ...(row.focused_object_type ? { focusedObjectType: row.focused_object_type } : {}),
      ...(row.focused_object_id ? { focusedObjectId: row.focused_object_id } : {}),
      baseRevisions: this.#clone(JSON.parse(row.base_revisions_json)),
      workingVersion: Number(row.working_version),
      contentHash: row.content_hash,
      structuredState: this.#clone(JSON.parse(row.structured_state_json)),
      ...(row.summary ? { summary: row.summary } : {}),
      createdAt: Number(row.created_at)
    };
  }

  #cache(snapshot: WorkingContextSnapshot): WorkingContextSnapshot {
    const immutable = this.#clone(snapshot);
    const key = this.#scopeKey(snapshot.projectId, snapshot.branchId, snapshot.surface, snapshot.focusedObjectType, snapshot.focusedObjectId);
    this.#snapshotsById.set(snapshot.snapshotId, immutable);
    const current = this.#currentByScope.get(key);
    if (!current || immutable.createdAt > current.createdAt || immutable.workingVersion >= current.workingVersion) {
      this.#currentByScope.set(key, immutable);
    }
    this.#versionByScope.set(key, Math.max(this.#versionByScope.get(key) ?? 0, immutable.workingVersion));
    return this.#clone(immutable);
  }

  #loadCurrent(projectId: string, branchId: string, surface?: StudioSurface, focusedObjectType?: string | null, focusedObjectId?: string | null): WorkingContextSnapshot | null {
    if (!this.#db) return null;
    const hasFocusedTarget = focusedObjectType !== undefined || focusedObjectId !== undefined;
    const row = (surface && hasFocusedTarget
      ? this.#db.prepare(`
          SELECT * FROM working_context_snapshots
          WHERE project_id = ? AND branch_id = ? AND surface = ?
            AND focused_object_type IS ? AND focused_object_id IS ?
          ORDER BY working_version DESC, created_at DESC LIMIT 1
        `).get(projectId, branchId, surface, focusedObjectType ?? null, focusedObjectId ?? null)
      : surface
        ? this.#db.prepare(`
          SELECT * FROM working_context_snapshots
          WHERE project_id = ? AND branch_id = ? AND surface = ?
          ORDER BY created_at DESC, working_version DESC LIMIT 1
        `).get(projectId, branchId, surface)
      : this.#db.prepare(`
          SELECT * FROM working_context_snapshots
          WHERE project_id = ? AND branch_id = ?
          ORDER BY created_at DESC, working_version DESC LIMIT 1
        `).get(projectId, branchId)) as SnapshotRow | undefined;
    return row ? this.#cache(this.#fromRow(row)) : null;
  }

  putSnapshot(input: WorkingContextCaptureInput): WorkingContextSnapshot {
    const key = this.#scopeKey(input.projectId, input.branchId, input.surface, input.focusedObjectType, input.focusedObjectId);
    const existingCurrent = this.#currentByScope.get(key) ?? this.#loadCurrent(input.projectId, input.branchId, input.surface, input.focusedObjectType, input.focusedObjectId);
    const contentHash = computeWorkingContentHash(input.structuredState);

    if (input.snapshotId) {
      const existing = this.getSnapshot(input.snapshotId);
      if (existing) {
        if (
          existing.projectId !== input.projectId ||
          existing.branchId !== input.branchId ||
          existing.surface !== input.surface ||
          existing.contentHash !== contentHash
        ) {
          throw new Error(`SNAPSHOT_IMMUTABLE: snapshot '${input.snapshotId}' already exists with different scope or content.`);
        }
        return existing;
      }
    }

    if (
      existingCurrent &&
      existingCurrent.contentHash === contentHash &&
      existingCurrent.focusedObjectType === input.focusedObjectType &&
      existingCurrent.focusedObjectId === input.focusedObjectId &&
      existingCurrent.baseRevisions.canonRevisionId === (input.baseRevisions?.canonRevisionId ?? null) &&
      existingCurrent.baseRevisions.designRevisionId === (input.baseRevisions?.designRevisionId ?? null) &&
      existingCurrent.baseRevisions.planRevisionId === (input.baseRevisions?.planRevisionId ?? null) &&
      existingCurrent.baseRevisions.sourceRevisionId === (input.baseRevisions?.sourceRevisionId ?? null)
    ) {
      return existingCurrent;
    }

    const currentVersion = this.#versionByScope.get(key) ?? this.getWorkingVersion(input.projectId, input.branchId, input.surface, input.focusedObjectType, input.focusedObjectId);
    const snapshot: WorkingContextSnapshot = {
      snapshotId: input.snapshotId ?? randomUUID(),
      projectId: input.projectId,
      branchId: input.branchId,
      surface: input.surface,
      ...(input.focusedObjectType ? { focusedObjectType: input.focusedObjectType } : {}),
      ...(input.focusedObjectId ? { focusedObjectId: input.focusedObjectId } : {}),
      baseRevisions: input.baseRevisions ? this.#clone(input.baseRevisions) : { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
      workingVersion: input.workingVersion !== undefined ? input.workingVersion : currentVersion + 1,
      contentHash,
      structuredState: this.#clone(input.structuredState),
      ...(input.summary ? { summary: input.summary } : {}),
      createdAt: Date.now()
    };

    if (this.#db) {
      this.#db.prepare(`
        INSERT INTO working_context_snapshots
          (snapshot_id, project_id, branch_id, surface, focused_object_type, focused_object_id,
           base_revisions_json, working_version, content_hash, structured_state_json, summary, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        snapshot.snapshotId,
        snapshot.projectId,
        snapshot.branchId,
        snapshot.surface,
        snapshot.focusedObjectType ?? null,
        snapshot.focusedObjectId ?? null,
        JSON.stringify(snapshot.baseRevisions),
        snapshot.workingVersion,
        snapshot.contentHash,
        JSON.stringify(snapshot.structuredState),
        snapshot.summary ?? null,
        snapshot.createdAt
      );
    }
    return this.#cache(snapshot);
  }

  getSnapshot(snapshotId: string, expectedProjectId?: string): WorkingContextSnapshot | null {
    let snapshot = this.#snapshotsById.get(snapshotId) ?? null;
    if (!snapshot && this.#db) {
      const row = this.#db.prepare("SELECT * FROM working_context_snapshots WHERE snapshot_id = ?").get(snapshotId) as SnapshotRow | undefined;
      snapshot = row ? this.#cache(this.#fromRow(row)) : null;
    }
    if (snapshot && expectedProjectId && snapshot.projectId !== expectedProjectId) {
      throw new Error(`ACCESS_DENIED: Snapshot '${snapshotId}' belongs to project '${snapshot.projectId}', not '${expectedProjectId}'.`);
    }
    return snapshot ? this.#clone(snapshot) : null;
  }

  /** Drop an in-memory snapshot whose enclosing SQLite transaction rolled back. */
  forgetRolledBackSnapshot(snapshotId: string): void {
    const snapshot = this.#snapshotsById.get(snapshotId);
    if (!snapshot) return;
    this.#snapshotsById.delete(snapshotId);
    const key = this.#scopeKey(snapshot.projectId, snapshot.branchId, snapshot.surface,
      snapshot.focusedObjectType, snapshot.focusedObjectId);
    if (this.#currentByScope.get(key)?.snapshotId === snapshotId) this.#currentByScope.delete(key);
    this.#versionByScope.delete(key);
  }

  getCurrentSnapshot(projectId: string, branchId: string, surface?: StudioSurface, focusedObjectType?: string | null, focusedObjectId?: string | null): WorkingContextSnapshot | null {
    const cached = surface && (focusedObjectType !== undefined || focusedObjectId !== undefined)
      ? this.#currentByScope.get(this.#scopeKey(projectId, branchId, surface, focusedObjectType, focusedObjectId))
      : surface
        ? [...this.#currentByScope.values()]
          .filter((snap) => snap.projectId === projectId && snap.branchId === branchId && snap.surface === surface)
          .sort((a, b) => b.createdAt - a.createdAt)[0]
      : [...this.#currentByScope.values()].filter((snap) => snap.projectId === projectId && snap.branchId === branchId)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
    return cached ?? this.#loadCurrent(projectId, branchId, surface, focusedObjectType, focusedObjectId);
  }

  getWorkingVersion(projectId: string, branchId: string, surface: StudioSurface, focusedObjectType?: string | null, focusedObjectId?: string | null): number {
    const key = this.#scopeKey(projectId, branchId, surface, focusedObjectType, focusedObjectId);
    const cached = this.#versionByScope.get(key);
    if (cached !== undefined) return cached;
    const row = this.#db?.prepare(`
      SELECT COALESCE(MAX(working_version), 0) AS version
      FROM working_context_snapshots WHERE project_id = ? AND branch_id = ? AND surface = ?
        AND focused_object_type IS ? AND focused_object_id IS ?
    `).get(projectId, branchId, surface, focusedObjectType ?? null, focusedObjectId ?? null) as { version?: number } | undefined;
    const version = Number(row?.version ?? 0);
    this.#versionByScope.set(key, version);
    return version;
  }
}
