import type { DatabaseSync } from "node:sqlite";
import {
  NarrativeAuthorityError,
  DESIGN_DOMAINS,
  DESIGN_CONSTRAINT_TYPES,
  DESIGN_VISIBILITY_LEVELS,
  mergeDesignArtifacts,
  validateMergedDesignArtifacts,
  type WorkspaceArtifact,
  type CreateWorkspaceArtifactInput,
  type UpdateWorkspaceArtifactInput,
  type RejectWorkspaceArtifactInput,
  type ArchiveWorkspaceArtifactInput,
  type WorkspaceRelation,
  type PromotionProposal,
  type CreatePromotionProposalInput,
  type DesignProposal,
  type ProposeDesignChangeInput,
  type DesignRevision,
  type AcceptDesignProposalInput,
  type ProjectBranch,
  type WorkspaceArtifactType,
  type WorkspaceLifecycleState
} from "@narrative-os/contracts";
import { enqueueDerivedWork } from "./store-derived-work.js";

export class SqliteWorkspaceDesignStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  createWorkspaceArtifact(input: CreateWorkspaceArtifactInput): WorkspaceArtifact {
    const id = input.id ?? `art-${input.operationId}`;
    const now = Date.now();
    const existing = this.getWorkspaceArtifact(id);
    if (existing) {
      return existing;
    }

    this.#db.prepare(`
      INSERT INTO workspace_artifacts (
        id, project_id, branch_id, type, title, content, state,
        tags_json, entity_refs_json, research_source_json,
        rejection_reason, actor_kind, actor_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
    `).run(
      id,
      input.projectId,
      input.branchId,
      input.type,
      input.title,
      input.content,
      input.state ?? "DRAFT",
      JSON.stringify(input.tags ?? []),
      JSON.stringify(input.entityReferences ?? []),
      input.researchSource ? JSON.stringify(input.researchSource) : null,
      input.actor.kind,
      input.actor.id,
      now,
      now
    );

    return this.getWorkspaceArtifact(id)!;
  }

  updateWorkspaceArtifact(input: UpdateWorkspaceArtifactInput): WorkspaceArtifact {
    const existing = this.getWorkspaceArtifact(input.id);
    if (!existing) {
      throw new NarrativeAuthorityError("WORKSPACE_ARTIFACT_NOT_FOUND", `Workspace artifact '${input.id}' not found`);
    }

    const title = input.title ?? existing.title;
    const content = input.content ?? existing.content;
    const tags = input.tags ? JSON.stringify(input.tags) : JSON.stringify(existing.tags);
    const entityRefs = input.entityReferences ? JSON.stringify(input.entityReferences) : JSON.stringify(existing.entityReferences);
    const researchSource = input.researchSource !== undefined
      ? (input.researchSource ? JSON.stringify(input.researchSource) : null)
      : (existing.researchSource ? JSON.stringify(existing.researchSource) : null);
    const state = input.state ?? existing.state;
    const now = Date.now();

    this.#db.prepare(`
      UPDATE workspace_artifacts
      SET title = ?, content = ?, tags_json = ?, entity_refs_json = ?,
          research_source_json = ?, state = ?, updated_at = ?
      WHERE id = ?
    `).run(title, content, tags, entityRefs, researchSource, state, now, input.id);

    return this.getWorkspaceArtifact(input.id)!;
  }

  rejectWorkspaceArtifact(input: RejectWorkspaceArtifactInput): WorkspaceArtifact {
    const existing = this.getWorkspaceArtifact(input.id);
    if (!existing) {
      throw new NarrativeAuthorityError("WORKSPACE_ARTIFACT_NOT_FOUND", `Workspace artifact '${input.id}' not found`);
    }

    const now = Date.now();
    this.#db.prepare(`
      UPDATE workspace_artifacts
      SET state = 'REJECTED', rejection_reason = ?, updated_at = ?
      WHERE id = ?
    `).run(input.reason, now, input.id);

    return this.getWorkspaceArtifact(input.id)!;
  }

  archiveWorkspaceArtifact(input: ArchiveWorkspaceArtifactInput): WorkspaceArtifact {
    const existing = this.getWorkspaceArtifact(input.id);
    if (!existing) {
      throw new NarrativeAuthorityError("WORKSPACE_ARTIFACT_NOT_FOUND", `Workspace artifact '${input.id}' not found`);
    }

    const now = Date.now();
    this.#db.prepare(`
      UPDATE workspace_artifacts
      SET state = 'ARCHIVED', updated_at = ?
      WHERE id = ?
    `).run(now, input.id);

    return this.getWorkspaceArtifact(input.id)!;
  }

  getWorkspaceArtifact(id: string): WorkspaceArtifact | null {
    const row = this.#db.prepare(`
      SELECT * FROM workspace_artifacts WHERE id = ?
    `).get(id) as any;

    if (!row) return null;

    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      type: row.type,
      title: row.title,
      content: row.content,
      state: row.state,
      tags: JSON.parse(row.tags_json),
      entityReferences: JSON.parse(row.entity_refs_json),
      researchSource: row.research_source_json ? JSON.parse(row.research_source_json) : undefined,
      rejectionReason: row.rejection_reason ?? undefined,
      origin: { kind: row.actor_kind, id: row.actor_id },
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  listWorkspaceArtifacts(
    scope: ProjectBranch,
    filter?: { type?: WorkspaceArtifactType; state?: WorkspaceLifecycleState }
  ): WorkspaceArtifact[] {
    let sql = `SELECT * FROM workspace_artifacts WHERE project_id = ? AND branch_id = ?`;
    const params: any[] = [scope.projectId, scope.branchId];

    if (filter?.type) {
      sql += ` AND type = ?`;
      params.push(filter.type);
    }
    if (filter?.state) {
      sql += ` AND state = ?`;
      params.push(filter.state);
    }
    sql += ` ORDER BY created_at ASC`;

    const rows = this.#db.prepare(sql).all(...params) as any[];
    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      type: row.type,
      title: row.title,
      content: row.content,
      state: row.state,
      tags: JSON.parse(row.tags_json),
      entityReferences: JSON.parse(row.entity_refs_json),
      researchSource: row.research_source_json ? JSON.parse(row.research_source_json) : undefined,
      rejectionReason: row.rejection_reason ?? undefined,
      origin: { kind: row.actor_kind, id: row.actor_id },
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }));
  }

  createWorkspaceRelation(input: { fromArtifactId: string; toArtifactId: string; relationType: string }): WorkspaceRelation {
    const id = `wrel-${input.fromArtifactId}-${input.toArtifactId}-${input.relationType}`;
    const now = Date.now();

    this.#db.prepare(`
      INSERT OR IGNORE INTO workspace_relations (id, from_artifact_id, to_artifact_id, relation_type, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, input.fromArtifactId, input.toArtifactId, input.relationType, now);

    return {
      id,
      fromArtifactId: input.fromArtifactId,
      toArtifactId: input.toArtifactId,
      relationType: input.relationType,
      createdAt: now
    };
  }

  listWorkspaceRelations(artifactId: string): WorkspaceRelation[] {
    const rows = this.#db.prepare(`
      SELECT * FROM workspace_relations
      WHERE from_artifact_id = ? OR to_artifact_id = ?
      ORDER BY created_at ASC
    `).all(artifactId, artifactId) as any[];

    return rows.map((r) => ({
      id: r.id,
      fromArtifactId: r.from_artifact_id,
      toArtifactId: r.to_artifact_id,
      relationType: r.relation_type,
      createdAt: Number(r.created_at)
    }));
  }

  createPromotionProposal(input: CreatePromotionProposalInput): PromotionProposal {
    const id = `prop-${input.operationId}`;
    const existing = this.getPromotionProposal(id);
    if (existing) return existing;

    const now = Date.now();
    this.#db.prepare(`
      INSERT INTO promotion_proposals (
        id, project_id, branch_id, source_artifact_ids_json,
        target_domain, proposed_payload_json, validation_status,
        author_decision_id, actor_kind, actor_id, operation_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', NULL, ?, ?, ?, ?)
    `).run(
      id,
      input.projectId,
      input.branchId,
      JSON.stringify(input.sourceArtifactIds),
      input.targetDomain,
      JSON.stringify(input.proposedPayload),
      input.actor.kind,
      input.actor.id,
      input.operationId,
      now
    );

    return this.getPromotionProposal(id)!;
  }

  getPromotionProposal(id: string): PromotionProposal | null {
    const row = this.#db.prepare(`
      SELECT * FROM promotion_proposals WHERE id = ?
    `).get(id) as any;
    if (!row) return null;

    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      sourceArtifactIds: JSON.parse(row.source_artifact_ids_json),
      targetDomain: row.target_domain,
      proposedPayload: JSON.parse(row.proposed_payload_json),
      validationStatus: row.validation_status,
      validationFindings: row.validation_findings_json ? JSON.parse(row.validation_findings_json) : undefined,
      authorDecisionId: row.author_decision_id ?? undefined,
      actor: { kind: row.actor_kind, id: row.actor_id },
      operationId: row.operation_id,
      createdAt: Number(row.created_at)
    };
  }

  createDesignProposal(input: ProposeDesignChangeInput): DesignProposal {
    const id = `dprop-${input.operationId}`;
    const existing = this.getDesignProposal(id);
    if (existing) return existing;

    const now = Date.now();
    this.#db.prepare(`
      INSERT INTO design_proposals (
        id, project_id, branch_id, base_revision_id,
        change_set_json, actor_kind, actor_id, operation_id,
        status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PROPOSED', ?)
    `).run(
      id,
      input.projectId,
      input.branchId,
      input.baseRevisionId ?? null,
      JSON.stringify(input.changeSet),
      input.actor.kind,
      input.actor.id,
      input.operationId,
      now
    );

    return this.getDesignProposal(id)!;
  }

  getDesignProposal(id: string): DesignProposal | null {
    const row = this.#db.prepare(`
      SELECT * FROM design_proposals WHERE id = ?
    `).get(id) as any;
    if (!row) return null;

    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      baseRevisionId: row.base_revision_id,
      changeSet: JSON.parse(row.change_set_json),
      actor: { kind: row.actor_kind, id: row.actor_id },
      operationId: row.operation_id,
      status: row.status,
      createdAt: Number(row.created_at)
    };
  }

  acceptDesignProposal(input: AcceptDesignProposalInput): DesignRevision {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError("PERMISSION_DENIED", "Agent cannot accept design proposal; user acceptance required");
    }

    const proposal = this.getDesignProposal(input.proposalId);
    if (!proposal) {
      throw new NarrativeAuthorityError("PROPOSAL_NOT_FOUND", `Design proposal '${input.proposalId}' not found`);
    }

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      // Idempotency check inside transaction
      const existingRevision = this.#db.prepare(`
        SELECT * FROM design_revisions WHERE operation_id = ?
      `).get(input.operationId) as any;
      if (existingRevision) {
        this.#db.exec("COMMIT");
        return this.#rowToDesignRevision(existingRevision);
      }

      const scope: ProjectBranch = { projectId: proposal.projectId, branchId: proposal.branchId };
      const current = this.getCurrentAcceptedDesignRevision(scope);

      // Stale base check
      const expectedCurrentId = input.expectedCurrentRevisionId;
      const actualCurrentId = current?.id ?? null;
      if (expectedCurrentId !== actualCurrentId) {
        throw new NarrativeAuthorityError("STALE_BASE_REVISION", `Current accepted DesignRevision is '${actualCurrentId}', expected '${expectedCurrentId}'`);
      }

      // Base revision of the proposal must match actual current accepted revision
      if (proposal.baseRevisionId !== actualCurrentId) {
        throw new NarrativeAuthorityError("STALE_PROPOSAL_BASE", `Proposal baseRevisionId '${proposal.baseRevisionId}' does not match current accepted revision '${actualCurrentId}'`);
      }

      // Pure merge of artifacts
      const baseArtifacts = current?.artifacts ?? [];
      const mergeResult = mergeDesignArtifacts(baseArtifacts, proposal.changeSet);
      if (mergeResult.errors.length > 0) {
        throw new NarrativeAuthorityError("VALIDATION_FAILED", `Design changeSet merge failed: ${mergeResult.errors.map((e) => e.message).join("; ")}`, {
          findings: mergeResult.errors
        });
      }

      // Full validation on merged artifacts
      const validationFindings = validateMergedDesignArtifacts(mergeResult.merged);
      const errors = validationFindings.filter((f) => f.severity === "ERROR");
      if (errors.length > 0) {
        throw new NarrativeAuthorityError("VALIDATION_FAILED", `Merged design artifacts failed validation: ${errors.map((e) => e.message).join("; ")}`, {
          findings: errors
        });
      }

      const mergedArtifacts = mergeResult.merged;
      const newRevNumber = (current?.revisionNumber ?? 0) + 1;
      const newRevId = `drev-${proposal.projectId}-${proposal.branchId}-v${newRevNumber}`;
      const now = Date.now();

      // Unset existing current accepted
      this.#db.prepare(`
        UPDATE design_revisions
        SET is_current_accepted = 0
        WHERE project_id = ? AND branch_id = ? AND is_current_accepted = 1
      `).run(proposal.projectId, proposal.branchId);

      // Insert new revision
      this.#db.prepare(`
        INSERT INTO design_revisions (
          id, project_id, branch_id, revision_number, parent_revision_id,
          artifacts_json, actor_kind, actor_id, operation_id, created_at, is_current_accepted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        newRevId,
        proposal.projectId,
        proposal.branchId,
        newRevNumber,
        actualCurrentId,
        JSON.stringify(mergedArtifacts),
        input.actor.kind,
        input.actor.id,
        input.operationId,
        now
      );

      // Update proposal status
      this.#db.prepare(`
        UPDATE design_proposals SET status = 'ACCEPTED' WHERE id = ?
      `).run(proposal.id);

      // Enqueue derived work (context invalidation for new design revision)
      enqueueDerivedWork(
        this.#db,
        {
          projectId: proposal.projectId,
          branchId: proposal.branchId,
          narrativeRevisionId: newRevId,
          kinds: ["CONTEXT_INVALIDATION"]
        },
        () => now,
        () => Math.random().toString(36).slice(2, 10)
      );

      this.#db.exec("COMMIT");
      return this.getDesignRevision(newRevId)!;
    } catch (err) {
      try { this.#db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  }

  getDesignRevision(id: string): DesignRevision | null {
    if (!id) return null;
    const row = this.#db.prepare(`
      SELECT * FROM design_revisions WHERE id = ?
    `).get(id) as any;
    if (!row) return null;
    return this.#rowToDesignRevision(row);
  }

  getCurrentAcceptedDesignRevision(scope: ProjectBranch): DesignRevision | null {
    const row = this.#db.prepare(`
      SELECT * FROM design_revisions
      WHERE project_id = ? AND branch_id = ? AND is_current_accepted = 1
    `).get(scope.projectId, scope.branchId) as any;
    if (!row) return null;
    return this.#rowToDesignRevision(row);
  }

  listDesignRevisions(scope: ProjectBranch): DesignRevision[] {
    const rows = this.#db.prepare(`
      SELECT * FROM design_revisions
      WHERE project_id = ? AND branch_id = ?
      ORDER BY revision_number ASC
    `).all(scope.projectId, scope.branchId) as any[];

    return rows.map((r) => this.#rowToDesignRevision(r));
  }

  #rowToDesignRevision(row: any): DesignRevision {
    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      revisionNumber: Number(row.revision_number),
      parentRevisionId: row.parent_revision_id ?? null,
      artifacts: JSON.parse(row.artifacts_json),
      actor: { kind: row.actor_kind, id: row.actor_id },
      operationId: row.operation_id,
      createdAt: Number(row.created_at),
      isCurrentAccepted: Number(row.is_current_accepted) === 1
    };
  }
}
