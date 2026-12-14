import type { DatabaseSync } from "node:sqlite";
import type {
  DerivedWorkItem,
  DerivedWorkKind,
  DerivedWorkStatus,
  DerivedReadiness,
  EnqueueDerivedWorkInput,
  UpdateDerivedWorkStatusInput,
  ProjectBranch
} from "@narrative-os/contracts";
import { DERIVED_WORK_KINDS } from "@narrative-os/contracts";

export function enqueueDerivedWork(
  db: DatabaseSync,
  input: EnqueueDerivedWorkInput,
  now: () => number,
  idGen: () => string
): DerivedWorkItem[] {
  const kinds = input.kinds ?? [...DERIVED_WORK_KINDS];
  const timestamp = now();
  const results: DerivedWorkItem[] = [];

  const stmt = db.prepare(`
    INSERT INTO derived_work_items (
      id, project_id, branch_id, narrative_revision_id, kind, status, attempts, error, processed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 'QUEUED', 0, NULL, NULL, ?)
    ON CONFLICT (project_id, branch_id, narrative_revision_id, kind) DO NOTHING
  `);

  for (const kind of kinds) {
    const id = `dw-${idGen()}`;
    stmt.run(id, input.projectId, input.branchId, input.narrativeRevisionId, kind, timestamp);
  }

  return listDerivedWork(db, input, input.narrativeRevisionId);
}

export function listDerivedWork(
  db: DatabaseSync,
  scope: ProjectBranch,
  narrativeRevisionId?: string
): DerivedWorkItem[] {
  let rows: Record<string, unknown>[];
  if (narrativeRevisionId) {
    rows = db.prepare(`
      SELECT * FROM derived_work_items
      WHERE project_id = ? AND branch_id = ? AND narrative_revision_id = ?
      ORDER BY created_at ASC
    `).all(scope.projectId, scope.branchId, narrativeRevisionId) as Record<string, unknown>[];
  } else {
    rows = db.prepare(`
      SELECT * FROM derived_work_items
      WHERE project_id = ? AND branch_id = ?
      ORDER BY created_at ASC
    `).all(scope.projectId, scope.branchId) as Record<string, unknown>[];
  }

  return rows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    narrativeRevisionId: String(row.narrative_revision_id),
    kind: String(row.kind) as DerivedWorkKind,
    status: String(row.status) as DerivedWorkStatus,
    attempts: Number(row.attempts),
    error: row.error ? String(row.error) : null,
    processedAt: row.processed_at ? Number(row.processed_at) : null,
    createdAt: Number(row.created_at)
  }));
}

export function updateDerivedWorkStatus(
  db: DatabaseSync,
  input: UpdateDerivedWorkStatusInput,
  now: () => number
): DerivedWorkItem {
  const timestamp = now();
  const processedAt = input.status === "COMPLETED" ? timestamp : null;

  db.prepare(`
    UPDATE derived_work_items
    SET status = ?, error = ?, attempts = attempts + 1, processed_at = COALESCE(?, processed_at)
    WHERE id = ?
  `).run(input.status, input.error ?? null, processedAt, input.id);

  const row = db.prepare("SELECT * FROM derived_work_items WHERE id = ?").get(input.id) as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error(`Derived work item '${input.id}' not found`);
  }

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    narrativeRevisionId: String(row.narrative_revision_id),
    kind: String(row.kind) as DerivedWorkKind,
    status: String(row.status) as DerivedWorkStatus,
    attempts: Number(row.attempts),
    error: row.error ? String(row.error) : null,
    processedAt: row.processed_at ? Number(row.processed_at) : null,
    createdAt: Number(row.created_at)
  };
}

export function getDerivedReadiness(
  db: DatabaseSync,
  scope: ProjectBranch,
  narrativeRevisionId: string
): DerivedReadiness {
  const items = listDerivedWork(db, scope, narrativeRevisionId);
  if (items.length === 0) {
    return {
      narrativeRevisionId,
      status: "PENDING",
      items: []
    };
  }

  if (items.some((item) => item.status === "FAILED")) {
    return {
      narrativeRevisionId,
      status: "FAILED",
      items
    };
  }

  if (items.some((item) => item.status === "QUEUED" || item.status === "RUNNING")) {
    return {
      narrativeRevisionId,
      status: "PENDING",
      items
    };
  }

  return {
    narrativeRevisionId,
    status: "READY",
    items
  };
}
