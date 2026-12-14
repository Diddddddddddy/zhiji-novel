import type { DatabaseSync } from "node:sqlite";

export interface ArtifactWorkingCopyRecord {
  readonly workingCopyId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly surface: string;
  readonly targetObjectType: string;
  readonly targetObjectId: string;
  readonly workingVersion: number;
  readonly contentHash: string;
  readonly state: Record<string, unknown>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export class SQLiteArtifactWorkingCopyStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  saveWorkingCopy(record: ArtifactWorkingCopyRecord): void {
    this.#db.prepare(`
      INSERT INTO artifact_working_copies (
        working_copy_id,
        project_id,
        branch_id,
        surface,
        target_object_type,
        target_object_id,
        working_version,
        content_hash,
        state_json,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, branch_id, surface, target_object_type, target_object_id, working_version)
      DO UPDATE SET
        working_copy_id = excluded.working_copy_id,
        content_hash = excluded.content_hash,
        state_json = excluded.state_json,
        updated_at = excluded.updated_at
    `).run(
      record.workingCopyId,
      record.projectId,
      record.branchId,
      record.surface,
      record.targetObjectType,
      record.targetObjectId,
      record.workingVersion,
      record.contentHash,
      JSON.stringify(record.state),
      record.createdAt,
      record.updatedAt
    );
  }

  getLatestWorkingCopy(
    projectId: string,
    branchId: string,
    surface: string,
    targetObjectId: string
  ): ArtifactWorkingCopyRecord | null {
    const row = this.#db.prepare(`
      SELECT * FROM artifact_working_copies
      WHERE project_id = ? AND branch_id = ? AND surface = ? AND target_object_id = ?
      ORDER BY working_version DESC, updated_at DESC
      LIMIT 1
    `).get(projectId, branchId, surface, targetObjectId) as any;

    if (!row) return null;
    return this.#mapRow(row);
  }

  getWorkingCopy(workingCopyId: string): ArtifactWorkingCopyRecord | null {
    const row = this.#db.prepare(`
      SELECT * FROM artifact_working_copies
      WHERE working_copy_id = ?
    `).get(workingCopyId) as any;

    if (!row) return null;
    return this.#mapRow(row);
  }

  listWorkingCopies(
    projectId: string,
    branchId: string,
    surface?: string
  ): ArtifactWorkingCopyRecord[] {
    let rows: any[];
    if (surface) {
      rows = this.#db.prepare(`
        SELECT * FROM artifact_working_copies
        WHERE project_id = ? AND branch_id = ? AND surface = ?
        ORDER BY updated_at DESC
      `).all(projectId, branchId, surface) as any[];
    } else {
      rows = this.#db.prepare(`
        SELECT * FROM artifact_working_copies
        WHERE project_id = ? AND branch_id = ?
        ORDER BY updated_at DESC
      `).all(projectId, branchId) as any[];
    }
    return rows.map((r) => this.#mapRow(r));
  }

  #mapRow(row: any): ArtifactWorkingCopyRecord {
    return {
      workingCopyId: String(row.working_copy_id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      surface: String(row.surface),
      targetObjectType: String(row.target_object_type),
      targetObjectId: String(row.target_object_id),
      workingVersion: Number(row.working_version),
      contentHash: String(row.content_hash),
      state: JSON.parse(String(row.state_json)),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }
}
