import type { DatabaseSync } from "node:sqlite";
import {
  NarrativeAuthorityError,
  type CreateDependencyEdgeInput,
  type CreateRestorationDecisionInput,
  type CreateRetconDecisionInput,
  type DependencyEdge,
  type ImpactReport,
  type Mention,
  type ProjectBranch,
  type RestorationDecision,
  type RetconDecision
} from "@narrative-os/contracts";

export function createDependencyEdge(
  db: DatabaseSync,
  input: CreateDependencyEdgeInput,
  now: () => number,
  idGen: () => string
): DependencyEdge {
  if (input.operationId) {
    const existingKey = db.prepare("SELECT result_json FROM idempotency_keys WHERE operation_id = ?").get(input.operationId) as { result_json: string } | undefined;
    if (existingKey) {
      return JSON.parse(existingKey.result_json) as DependencyEdge;
    }
  }

  const timestamp = now();
  const edge: DependencyEdge = {
    id: input.id ?? `edge-${idGen()}`,
    projectId: input.projectId,
    branchId: input.branchId,
    upstreamId: input.upstreamId,
    upstreamKind: input.upstreamKind,
    downstreamId: input.downstreamId,
    downstreamKind: input.downstreamKind,
    edgeKind: input.edgeKind,
    reason: input.reason,
    scope: input.scope ?? "default",
    createdAt: timestamp
  };

  db.prepare(`
    INSERT INTO dependency_edges (
      id, project_id, branch_id, upstream_id, upstream_kind, downstream_id,
      downstream_kind, edge_kind, reason, scope, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    edge.id,
    edge.projectId,
    edge.branchId,
    edge.upstreamId,
    edge.upstreamKind,
    edge.downstreamId,
    edge.downstreamKind,
    edge.edgeKind,
    edge.reason,
    edge.scope,
    edge.createdAt
  );

  if (input.operationId) {
    db.prepare(`
      INSERT INTO idempotency_keys (
        operation_id, operation_kind, request_hash, result_json, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(input.operationId, "dependency_edge.create", edge.id, JSON.stringify(edge), timestamp);
  }

  return edge;
}

export function listDependencyEdges(db: DatabaseSync, scope: ProjectBranch): DependencyEdge[] {
  const rows = db.prepare(`
    SELECT * FROM dependency_edges WHERE project_id = ? AND branch_id = ?
  `).all(scope.projectId, scope.branchId) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    upstreamId: String(row.upstream_id),
    upstreamKind: String(row.upstream_kind),
    downstreamId: String(row.downstream_id),
    downstreamKind: String(row.downstream_kind),
    edgeKind: row.edge_kind as DependencyEdge["edgeKind"],
    reason: String(row.reason),
    scope: String(row.scope),
    createdAt: Number(row.created_at)
  }));
}

export function saveImpactReport(db: DatabaseSync, report: ImpactReport): ImpactReport {
  db.prepare(`
    INSERT OR REPLACE INTO impact_reports (
      id, project_id, branch_id, base_revision_id, target_revision_id,
      is_preview, delta_json, items_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    report.id,
    report.projectId,
    report.branchId,
    report.baseRevisionId ?? null,
    report.targetRevisionId,
    report.isPreview ? 1 : 0,
    JSON.stringify(report.delta),
    JSON.stringify(report.items),
    report.createdAt
  );

  return report;
}

export function getImpactReport(db: DatabaseSync, id: string): ImpactReport | null {
  const row = db.prepare(`
    SELECT * FROM impact_reports WHERE id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    baseRevisionId: row.base_revision_id ? String(row.base_revision_id) : null,
    targetRevisionId: String(row.target_revision_id),
    isPreview: Number(row.is_preview) === 1,
    delta: JSON.parse(String(row.delta_json)),
    items: JSON.parse(String(row.items_json)),
    createdAt: Number(row.created_at)
  };
}

export function createRetconDecision(
  db: DatabaseSync,
  input: CreateRetconDecisionInput,
  now: () => number,
  idGen: () => string
): RetconDecision {
  const existingKey = db.prepare("SELECT result_json FROM idempotency_keys WHERE operation_id = ?").get(input.operationId) as { result_json: string } | undefined;
  if (existingKey) {
    return JSON.parse(existingKey.result_json) as RetconDecision;
  }

  // L04-N: Check cross-scope reference
  const baseRev = db.prepare("SELECT project_id, branch_id FROM narrative_revisions WHERE id = ?").get(input.baseNarrativeRevisionId) as { project_id: string; branch_id: string } | undefined;
  if (!baseRev) {
    throw new NarrativeAuthorityError("REVISION_NOT_FOUND", `Base narrative revision '${input.baseNarrativeRevisionId}' not found`);
  }
  if (baseRev.project_id !== input.projectId || baseRev.branch_id !== input.branchId) {
    throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Base narrative revision '${input.baseNarrativeRevisionId}' belongs to '${baseRev.project_id}/${baseRev.branch_id}', not '${input.projectId}/${input.branchId}'`);
  }

  const sourceRev = db.prepare("SELECT project_id, branch_id FROM source_revisions WHERE id = ?").get(input.initiatingSourceRevisionId) as { project_id: string; branch_id: string } | undefined;
  if (!sourceRev) {
    throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", `Initiating source revision '${input.initiatingSourceRevisionId}' not found`);
  }
  if (sourceRev.project_id !== input.projectId || sourceRev.branch_id !== input.branchId) {
    throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Initiating source revision '${input.initiatingSourceRevisionId}' belongs to '${sourceRev.project_id}/${sourceRev.branch_id}', not '${input.projectId}/${input.branchId}'`);
  }

  if (input.previewImpactReportId) {
    const report = db.prepare("SELECT project_id, branch_id, is_preview, base_revision_id FROM impact_reports WHERE id = ?").get(input.previewImpactReportId) as { project_id: string; branch_id: string; is_preview: number; base_revision_id: string | null } | undefined;
    if (!report) {
      throw new NarrativeAuthorityError("IMPACT_REPORT_NOT_FOUND", `Preview impact report '${input.previewImpactReportId}' not found`);
    }
    if (report.project_id !== input.projectId || report.branch_id !== input.branchId) {
      throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Preview impact report '${input.previewImpactReportId}' does not belong to '${input.projectId}/${input.branchId}'`);
    }
    if (Number(report.is_preview) !== 1) {
      throw new NarrativeAuthorityError("INVALID_PREVIEW_REPORT", "Preview impact report must have isPreview = true; post-activation reports cannot be used as preview provenance");
    }
    if (report.base_revision_id !== input.baseNarrativeRevisionId) {
      throw new NarrativeAuthorityError("STALE_PREVIEW_BASE", `Preview impact report base revision '${report.base_revision_id}' does not match retcon decision base revision '${input.baseNarrativeRevisionId}'`);
    }
  }

  // L04-L: Check active base revision
  const currentActiveRow = db.prepare(`
    SELECT active_revision_id FROM active_narrative_revisions
    WHERE project_id = ? AND branch_id = ?
  `).get(input.projectId, input.branchId) as { active_revision_id: string } | undefined;

  if (!currentActiveRow || currentActiveRow.active_revision_id !== input.baseNarrativeRevisionId) {
    throw new NarrativeAuthorityError(
      "STALE_RETCON_BASE",
      `Base narrative revision '${input.baseNarrativeRevisionId}' is not the current active revision (active: '${currentActiveRow?.active_revision_id ?? "none"}')`
    );
  }

  const timestamp = now();
  const decision: RetconDecision = {
    id: `retcon-${idGen()}`,
    projectId: input.projectId,
    branchId: input.branchId,
    baseNarrativeRevisionId: input.baseNarrativeRevisionId,
    targetScope: input.targetScope,
    rationale: input.rationale,
    initiatingSourceRevisionId: input.initiatingSourceRevisionId,
    previewImpactReportId: input.previewImpactReportId ?? null,
    resultingNarrativeRevisionId: null,
    actor: input.actor,
    createdAt: timestamp
  };

  db.prepare(`
    INSERT INTO retcon_decisions (
      id, project_id, branch_id, base_narrative_revision_id, target_scope,
      rationale, initiating_source_revision_id, preview_impact_report_id,
      resulting_narrative_revision_id, actor_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    decision.id,
    decision.projectId,
    decision.branchId,
    decision.baseNarrativeRevisionId,
    decision.targetScope,
    decision.rationale,
    decision.initiatingSourceRevisionId,
    decision.previewImpactReportId,
    decision.resultingNarrativeRevisionId,
    JSON.stringify(decision.actor),
    decision.createdAt
  );

  db.prepare(`
    INSERT INTO idempotency_keys (
      operation_id, operation_kind, request_hash, result_json, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `).run(input.operationId, "retcon.decision", decision.id, JSON.stringify(decision), timestamp);

  return decision;
}

export function getRetconDecision(db: DatabaseSync, id: string): RetconDecision | null {
  const row = db.prepare(`
    SELECT * FROM retcon_decisions WHERE id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    baseNarrativeRevisionId: String(row.base_narrative_revision_id),
    targetScope: String(row.target_scope),
    rationale: String(row.rationale),
    initiatingSourceRevisionId: String(row.initiating_source_revision_id),
    previewImpactReportId: row.preview_impact_report_id ? String(row.preview_impact_report_id) : null,
    resultingNarrativeRevisionId: row.resulting_narrative_revision_id ? String(row.resulting_narrative_revision_id) : null,
    actor: JSON.parse(String(row.actor_json)),
    createdAt: Number(row.created_at)
  };
}

export function createRestorationDecision(
  db: DatabaseSync,
  input: CreateRestorationDecisionInput,
  now: () => number,
  idGen: () => string
): RestorationDecision {
  const existingKey = db.prepare("SELECT result_json FROM idempotency_keys WHERE operation_id = ?").get(input.operationId) as { result_json: string } | undefined;
  if (existingKey) {
    return JSON.parse(existingKey.result_json) as RestorationDecision;
  }

  // Validate cross-scope references
  const restoreRev = db.prepare("SELECT project_id, branch_id FROM narrative_revisions WHERE id = ?").get(input.restoreFromRevisionId) as { project_id: string; branch_id: string } | undefined;
  if (!restoreRev) {
    throw new NarrativeAuthorityError("REVISION_NOT_FOUND", `Restore-from narrative revision '${input.restoreFromRevisionId}' not found`);
  }
  if (restoreRev.project_id !== input.projectId || restoreRev.branch_id !== input.branchId) {
    throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Restore-from narrative revision '${input.restoreFromRevisionId}' belongs to '${restoreRev.project_id}/${restoreRev.branch_id}', not '${input.projectId}/${input.branchId}'`);
  }

  const currentRev = db.prepare("SELECT project_id, branch_id FROM narrative_revisions WHERE id = ?").get(input.currentRevisionId) as { project_id: string; branch_id: string } | undefined;
  if (!currentRev) {
    throw new NarrativeAuthorityError("REVISION_NOT_FOUND", `Current narrative revision '${input.currentRevisionId}' not found`);
  }
  if (currentRev.project_id !== input.projectId || currentRev.branch_id !== input.branchId) {
    throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `Current narrative revision '${input.currentRevisionId}' belongs to '${currentRev.project_id}/${currentRev.branch_id}', not '${input.projectId}/${input.branchId}'`);
  }

  const sourceRev = db.prepare("SELECT project_id, branch_id FROM source_revisions WHERE id = ?").get(input.newSourceRevisionId) as { project_id: string; branch_id: string } | undefined;
  if (!sourceRev) {
    throw new NarrativeAuthorityError("SOURCE_REVISION_NOT_FOUND", `New source revision '${input.newSourceRevisionId}' not found`);
  }
  if (sourceRev.project_id !== input.projectId || sourceRev.branch_id !== input.branchId) {
    throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", `New source revision '${input.newSourceRevisionId}' belongs to '${sourceRev.project_id}/${sourceRev.branch_id}', not '${input.projectId}/${input.branchId}'`);
  }

  const currentActiveRow = db.prepare(`
    SELECT active_revision_id FROM active_narrative_revisions
    WHERE project_id = ? AND branch_id = ?
  `).get(input.projectId, input.branchId) as { active_revision_id: string } | undefined;

  if (!currentActiveRow || currentActiveRow.active_revision_id !== input.currentRevisionId) {
    throw new NarrativeAuthorityError(
      "STALE_RESTORATION_BASE",
      `Current narrative revision '${input.currentRevisionId}' is not active on '${input.projectId}/${input.branchId}' (active: '${currentActiveRow?.active_revision_id ?? "none"}')`
    );
  }

  const timestamp = now();
  const decision: RestorationDecision = {
    id: `restore-${idGen()}`,
    projectId: input.projectId,
    branchId: input.branchId,
    restoreFromRevisionId: input.restoreFromRevisionId,
    currentRevisionId: input.currentRevisionId,
    rationale: input.rationale,
    newSourceRevisionId: input.newSourceRevisionId,
    resultingNarrativeRevisionId: null,
    actor: input.actor,
    createdAt: timestamp
  };

  db.prepare(`
    INSERT INTO restoration_decisions (
      id, project_id, branch_id, restore_from_revision_id, current_revision_id,
      rationale, new_source_revision_id, resulting_narrative_revision_id,
      actor_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    decision.id,
    decision.projectId,
    decision.branchId,
    decision.restoreFromRevisionId,
    decision.currentRevisionId,
    decision.rationale,
    decision.newSourceRevisionId,
    decision.resultingNarrativeRevisionId,
    JSON.stringify(decision.actor),
    decision.createdAt
  );

  db.prepare(`
    INSERT INTO idempotency_keys (
      operation_id, operation_kind, request_hash, result_json, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `).run(input.operationId, "restoration.decision", decision.id, JSON.stringify(decision), timestamp);

  return decision;
}

export function getRestorationDecision(db: DatabaseSync, id: string): RestorationDecision | null {
  const row = db.prepare(`
    SELECT * FROM restoration_decisions WHERE id = ?
  `).get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    restoreFromRevisionId: String(row.restore_from_revision_id),
    currentRevisionId: String(row.current_revision_id),
    rationale: String(row.rationale),
    newSourceRevisionId: String(row.new_source_revision_id),
    resultingNarrativeRevisionId: row.resulting_narrative_revision_id ? String(row.resulting_narrative_revision_id) : null,
    actor: JSON.parse(String(row.actor_json)),
    createdAt: Number(row.created_at)
  };
}

export function listUnresolvedMentions(db: DatabaseSync, scope: ProjectBranch): Mention[] {
  const rows = db.prepare(`
    SELECT m.*, mb.state AS binding_state, mb.entity_id AS bound_entity_id
    FROM mentions m
    LEFT JOIN (
      SELECT mention_id, state, entity_id, MAX(sequence)
      FROM mention_binding_events
      GROUP BY mention_id
    ) mb ON m.id = mb.mention_id
    WHERE m.project_id = ? AND m.branch_id = ?
      AND (mb.state IS NULL OR mb.state = 'UNRESOLVED' OR mb.state = 'INVALIDATED' OR mb.entity_id IS NULL)
  `).all(scope.projectId, scope.branchId) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: String(row.id),
    projectId: String(row.project_id),
    branchId: String(row.branch_id),
    chapterId: String(row.chapter_id),
    sourceRevisionId: String(row.source_revision_id),
    startOffset: Number(row.start_offset),
    endOffset: Number(row.end_offset),
    text: String(row.text),
    resolutionState: "UNRESOLVED",
    entityId: null,
    origin: JSON.parse(String(row.origin_json)),
    createdAt: Number(row.created_at)
  }));
}
