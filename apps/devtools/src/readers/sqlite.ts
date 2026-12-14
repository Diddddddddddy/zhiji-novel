import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { CorrelationRef, DecisionSummary, LinkBasis, WorkspaceChange } from "@narrative-os/contracts/dev-testing";

export interface CorrelationScope {
  readonly projectId: string | null;
  readonly branchId: string | null;
  readonly chapterId: string | null;
}

export interface CorrelationQuery {
  readonly dataDir: string;
  readonly scope?: CorrelationScope | null;
  readonly since?: number | null;
  readonly until?: number | null;
}

export interface CorrelationReadResult {
  readonly refs: readonly CorrelationRef[];
  readonly decisions: readonly DecisionSummary[];
  readonly workspaceChanges: readonly WorkspaceChange[];
  readonly warnings: readonly string[];
  readonly resolvedScope: CorrelationScope | null;
}

export interface PiSessionRow {
  readonly sessionId: string;
  readonly path: string;
  readonly projectId: string | null;
  readonly branchId: string | null;
  readonly title: string | null;
  readonly createdAt: number | null;
  readonly linkBasis: LinkBasis;
}

interface ScopedQuery {
  readonly where: string;
  readonly params: (string | number)[];
  readonly linkBasis: LinkBasis;
  readonly scope: CorrelationScope | null;
}

export function readCorrelationEvidence(query: CorrelationQuery): CorrelationReadResult {
  const warnings: string[] = [];
  const dbPath = query.dataDir + "/narrative.db";
  if (!existsSync(dbPath)) {
    return { refs: [], decisions: [], workspaceChanges: [], warnings: ["DATABASE_UNAVAILABLE"], resolvedScope: null };
  }
  let db: DatabaseSync;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); }
  catch (error) {
    return { refs: [], decisions: [], workspaceChanges: [], warnings: ["DATABASE_OPEN_FAILED: " + (error instanceof Error ? error.message : String(error))], resolvedScope: null };
  }
  try {
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((row) => row.name));
    const scoped = resolveScope(db, tables, query);
    const refs: CorrelationRef[] = [];
    const decisions: DecisionSummary[] = [];
    const workspaceChanges: WorkspaceChange[] = [];
    if (!scoped || scoped.linkBasis === "UNAVAILABLE") {
      warnings.push("CORRELATION_SCOPE_UNAVAILABLE");
      return { refs, decisions, workspaceChanges, warnings, resolvedScope: scoped?.scope ?? null };
    }
    if (scoped.scope?.projectId) {
      refs.push(makeRef("PROJECT", scoped.scope.projectId, "Project", scoped.linkBasis, scoped.scope, null));
      if (scoped.scope.branchId) refs.push(makeRef("BRANCH", scoped.scope.branchId, "Branch", scoped.linkBasis, scoped.scope, null));
      if (scoped.scope.chapterId) refs.push(makeRef("CHAPTER", scoped.scope.chapterId, "Chapter", scoped.linkBasis, scoped.scope, null));
    }

    const pushRows = (table: string, kind: CorrelationRef["kind"], idColumn: string, labelColumn: string | null, limit = 50): void => {
      if (!tables.has(table)) { warnings.push("TABLE_MISSING:" + table); return; }
      const sql = "SELECT * FROM " + table + " " + scoped.where + " ORDER BY rowid DESC LIMIT " + limit;
      let rows: Record<string, unknown>[] = [];
      try { rows = db.prepare(sql).all(...scoped.params) as Record<string, unknown>[]; }
      catch { warnings.push("QUERY_FAILED:" + table); return; }
      for (const row of rows) {
        const id = String(row[idColumn] ?? "");
        if (!id) continue;
        const label = labelColumn && row[labelColumn] ? String(row[labelColumn]) : kind;
        refs.push(makeRef(kind, id, label, scoped.linkBasis, scoped.scope, row));
      }
    };

    pushRows("chapter_audit_runs", "AUDIT_RUN", "audit_id", null);
    pushRows("working_context_snapshots", "SNAPSHOT", "snapshot_id", "summary");
    pushRows("narrative_artifacts", "ARTIFACT", "artifact_id", "title");
    pushRows("artifact_apply_attempts", "APPLY_ATTEMPT", "apply_id", "state");
    pushRows("source_revisions", "SOURCE_REVISION", "id", "title");
    pushRows("authority_proposals", "PROPOSAL", "id", "kind");
    pushRows("canon_events", "CANON_EVENT", "id", "event_type");
    pushRows("review_items", "REVIEW_ITEM", "id", "title");
    pushRows("review_decisions", "REVIEW_DECISION", "id", "action");
    pushRows("evidence_anchors", "EVIDENCE_ANCHOR", "id", "quoted_text");

    const sessionRows = readPiSessionRows(db, tables, scoped);
    for (const session of sessionRows) {
      refs.push({
        kind: "PI_SESSION",
        id: session.sessionId,
        label: session.title ?? "Pi session " + session.sessionId.slice(0, 8),
        linkBasis: session.linkBasis,
        scope: { projectId: session.projectId, branchId: session.branchId, chapterId: null },
        artifactId: null,
        detail: session.path
      });
    }
    if (tables.has("pi_task_bindings")) {
      let rows: Record<string, unknown>[] = [];
      try { rows = db.prepare("SELECT * FROM pi_task_bindings ORDER BY rowid DESC LIMIT 100").all() as Record<string, unknown>[]; }
      catch { warnings.push("QUERY_FAILED:pi_task_bindings"); }
      const projectId = scoped.scope?.projectId ?? null;
      for (const row of rows) {
        const binding = safeJson(String(row.binding_json ?? "{}"));
        if (projectId && binding.projectId !== undefined && binding.projectId !== projectId) continue;
        const createdAt = typeof row.created_at === "number" ? row.created_at : null;
        if (query.since && createdAt !== null && createdAt < query.since) continue;
        if (query.until && createdAt !== null && createdAt > query.until) continue;
        const taskId = String(row.task_id ?? "");
        if (!taskId) continue;
        refs.push(makeRef("PI_TASK", taskId, "Task " + taskId, "SCOPED_QUERY", scoped.scope, row));
        const checkpoint = safeJson(String(row.checkpoint_json ?? "{}"));
        const sessionPath = typeof checkpoint.piSessionRef === "string" ? checkpoint.piSessionRef : null;
        if (!sessionPath) continue;
        const executionId = typeof row.execution_id === "string" ? row.execution_id : taskId;
        refs.push({
          kind: "PI_SESSION",
          id: executionId,
          label: "Task session · " + taskId,
          linkBasis: "SCOPED_QUERY",
          scope: scoped.scope,
          artifactId: null,
          detail: JSON.stringify({ path: sessionPath, taskId })
        });
      }
    }

    if (tables.has("knowledge_author_decisions")) {
      let rows: Record<string, unknown>[] = [];
      try { rows = db.prepare("SELECT * FROM knowledge_author_decisions " + scoped.where + " ORDER BY created_at DESC LIMIT 200").all(...scoped.params) as Record<string, unknown>[]; }
      catch { warnings.push("QUERY_FAILED:knowledge_author_decisions"); }
      for (const row of rows) {
        const record = safeJson(String(row.record_json ?? "{}"));
        const id = String(row.id ?? "");
        const decision = typeof record.action === "string" ? record.action : typeof record.decision === "string" ? record.decision : typeof record.outcome === "string" ? record.outcome : "UNKNOWN";
        const actor = record.actor && typeof record.actor === "object" && typeof (record.actor as Record<string, unknown>).id === "string"
          ? String((record.actor as Record<string, unknown>).id)
          : typeof record.actor === "string" ? record.actor : typeof record.decidedBy === "string" ? record.decidedBy : null;
        decisions.push({
          decisionId: id,
          candidateId: typeof row.candidate_id === "string" ? row.candidate_id : null,
          outcome: decision,
          projectId: typeof row.project_id === "string" ? row.project_id : null,
          branchId: typeof row.branch_id === "string" ? row.branch_id : null,
          actor,
          createdAt: typeof row.created_at === "number" ? new Date(row.created_at).toISOString() : null,
          linkBasis: "EXPLICIT_ID",
          summary: summarizeDecision(record)
        });
      }
    }

    if (tables.has("working_context_snapshots")) {
      let rows: Record<string, unknown>[] = [];
      try { rows = db.prepare("SELECT * FROM working_context_snapshots " + scoped.where + " ORDER BY created_at DESC LIMIT 40").all(...scoped.params) as Record<string, unknown>[]; }
      catch { warnings.push("QUERY_FAILED:working_context_snapshots"); }
      for (const row of rows) {
        workspaceChanges.push({
          snapshotId: String(row.snapshot_id ?? ""),
          surface: String(row.surface ?? "UNKNOWN"),
          workingVersion: typeof row.working_version === "number" ? row.working_version : null,
          contentHash: typeof row.content_hash === "string" ? row.content_hash : null,
          createdAt: typeof row.created_at === "number" ? new Date(row.created_at).toISOString() : "",
          summary: String(row.summary ?? "")
        });
      }
    }
    return { refs: dedupe(refs), decisions, workspaceChanges, warnings: Array.from(new Set(warnings)), resolvedScope: scoped.scope };
  } finally {
    db.close();
  }
}

function resolveScope(db: DatabaseSync, tables: Set<string>, query: CorrelationQuery): ScopedQuery | null {
  const requested = query.scope;
  if (requested?.projectId) {
    const clauses = ["project_id = ?"];
    const params: (string | number)[] = [requested.projectId];
    if (requested.branchId) { clauses.push("branch_id = ?"); params.push(requested.branchId); }
    if (requested.chapterId && tables.has("chapter_audit_runs")) { clauses.push("chapter_id = ?"); params.push(requested.chapterId); }
    if (query.since) { clauses.push("created_at >= ?"); params.push(query.since); }
    if (query.until) { clauses.push("created_at <= ?"); params.push(query.until); }
    return { where: "WHERE " + clauses.join(" AND "), params, linkBasis: "EXPLICIT_ID", scope: requested };
  }
  if (tables.has("narrative_projects")) {
    const projects = db.prepare("SELECT project_id FROM narrative_projects ORDER BY project_id").all() as { project_id: string }[];
    if (projects.length === 1 && projects[0]) {
      const clauses = ["project_id = ?"];
      const params: (string | number)[] = [projects[0].project_id];
      if (query.since) { clauses.push("created_at >= ?"); params.push(query.since); }
      if (query.until) { clauses.push("created_at <= ?"); params.push(query.until); }
      return { where: "WHERE " + clauses.join(" AND "), params, linkBasis: "SCOPED_QUERY", scope: { projectId: projects[0].project_id, branchId: null, chapterId: null } };
    }
  }
  if (query.since || query.until) {
    const clauses: string[] = [];
    const params: number[] = [];
    if (query.since) { clauses.push("created_at >= ?"); params.push(query.since); }
    if (query.until) { clauses.push("created_at <= ?"); params.push(query.until); }
    return { where: "WHERE " + clauses.join(" AND "), params, linkBasis: "SCOPED_QUERY", scope: null };
  }
  return { where: "WHERE 1 = 0", params: [], linkBasis: "UNAVAILABLE", scope: null };
}

export function readPiSessionRows(db: DatabaseSync, tables: Set<string>, scoped: ScopedQuery): PiSessionRow[] {
  if (!tables.has("pi_session_registry")) return [];
  let rows: Record<string, unknown>[] = [];
  try { rows = db.prepare("SELECT * FROM pi_session_registry " + scoped.where + " ORDER BY created_at DESC LIMIT 100").all(...scoped.params) as Record<string, unknown>[]; }
  catch { return []; }
  const result: PiSessionRow[] = [];
  for (const row of rows) {
    const sessionId = String(row.session_id ?? "");
    const path = typeof row.pi_session_ref === "string" ? row.pi_session_ref : "";
    if (!sessionId || !path) continue;
    result.push({
      sessionId,
      path,
      projectId: typeof row.project_id === "string" ? row.project_id : null,
      branchId: typeof row.branch_id === "string" ? row.branch_id : null,
      title: typeof row.title === "string" ? row.title : null,
      createdAt: typeof row.created_at === "number" ? row.created_at : null,
      linkBasis: row.project_id ? "EXPLICIT_ID" : "SCOPED_QUERY"
    });
  }
  return result;
}

function makeRef(kind: CorrelationRef["kind"], id: string, label: string, linkBasis: LinkBasis, scope: CorrelationScope | null, row: Record<string, unknown> | null): CorrelationRef {
  return {
    kind,
    id,
    label,
    linkBasis,
    scope,
    artifactId: null,
    detail: row ? JSON.stringify(row).slice(0, 1000) : null
  };
}

function dedupe(refs: readonly CorrelationRef[]): CorrelationRef[] {
  const seen = new Set<string>();
  const result: CorrelationRef[] = [];
  for (const item of refs) {
    const key = item.kind + "|" + item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

function summarizeDecision(record: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ["candidateId", "propositionId", "knowledgeId", "fromState", "toState", "action", "decision", "outcome", "chapterId"]) {
    if (record[key] !== undefined) parts.push(key + "=" + String(record[key]));
  }
  return parts.join(", ") || "Knowledge decision";
}
