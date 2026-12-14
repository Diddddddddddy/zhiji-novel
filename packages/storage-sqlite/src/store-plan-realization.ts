import type { DatabaseSync } from "node:sqlite";
import {
  NarrativeAuthorityError,
  detectPlanCycles,
  evaluatePlanConstraint,
  validatePlotNodesAgainstDesign,
  type PlanProposal,
  type ProposePlanChangeInput,
  type PlanRevision,
  type AcceptPlanProposalInput,
  type PlanAlternative,
  type CreatePlanAlternativeInput,
  type RealizationReport,
  type PlanDriftReport,
  type ProjectBranch,
  type BookContract,
  type VolumeContract,
  type StoryArc,
  type PlotNode,
  type ChapterContract,
  type PlanMaturity
} from "@narrative-os/contracts";
import { enqueueDerivedWork } from "./store-derived-work.js";

export class SqlitePlanRealizationStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  createPlanProposal(input: ProposePlanChangeInput): PlanProposal {
    const id = `pprop-${input.operationId}`;
    const existing = this.getPlanProposal(id);
    if (existing) return existing;

    const now = Date.now();
    this.#db.prepare(`
      INSERT INTO plan_proposals (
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

    return this.getPlanProposal(id)!;
  }

  getPlanProposal(id: string): PlanProposal | null {
    const row = this.#db.prepare(`
      SELECT * FROM plan_proposals WHERE id = ?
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

  acceptPlanProposal(input: AcceptPlanProposalInput): PlanRevision {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError("PERMISSION_DENIED", "Agent cannot accept plan proposal; user acceptance required");
    }

    const proposal = this.getPlanProposal(input.proposalId);
    if (!proposal) {
      throw new NarrativeAuthorityError("PROPOSAL_NOT_FOUND", `Plan proposal '${input.proposalId}' not found`);
    }

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      // Idempotency check inside transaction
      const existingRevision = this.#db.prepare(`
        SELECT * FROM plan_revisions WHERE operation_id = ?
      `).get(input.operationId) as any;
      if (existingRevision) {
        this.#db.exec("COMMIT");
        return this.#rowToPlanRevision(existingRevision);
      }

      const scope: ProjectBranch = { projectId: proposal.projectId, branchId: proposal.branchId };
      const current = this.getCurrentAcceptedPlanRevision(scope);

      // Stale base check
      const expectedCurrentId = input.expectedCurrentRevisionId;
      const actualCurrentId = current?.id ?? null;
      if (expectedCurrentId !== actualCurrentId) {
        throw new NarrativeAuthorityError("STALE_BASE_REVISION", `Current accepted PlanRevision is '${actualCurrentId}', expected '${expectedCurrentId}'`);
      }

      if (proposal.baseRevisionId !== actualCurrentId) {
        throw new NarrativeAuthorityError("STALE_PROPOSAL_BASE", `Proposal baseRevisionId '${proposal.baseRevisionId}' does not match current accepted revision '${actualCurrentId}'`);
      }

      // Merge changes
      const bookContract: BookContract = proposal.changeSet.bookContract ?? current?.bookContract ?? {
        id: "book-default",
        title: "Untitled Book",
        premise: "",
        theme: "",
        targetVolumes: 1,
        hardConstraints: [],
        softPreferences: []
      };

      // Volumes
      const volMap = new Map((current?.volumeContracts ?? []).map((v) => [v.id, v]));
      for (const add of proposal.changeSet.addedVolumes ?? []) volMap.set(add.id, add);
      for (const upd of proposal.changeSet.updatedVolumes ?? []) volMap.set(upd.id, upd);
      for (const rem of proposal.changeSet.removedVolumeIds ?? []) volMap.delete(rem);

      // Arcs
      const arcMap = new Map((current?.storyArcs ?? []).map((a) => [a.id, a]));
      for (const add of proposal.changeSet.addedArcs ?? []) arcMap.set(add.id, add);
      for (const upd of proposal.changeSet.updatedArcs ?? []) arcMap.set(upd.id, upd);
      for (const rem of proposal.changeSet.removedArcIds ?? []) arcMap.delete(rem);

      // Plot nodes
      const plotMap = new Map((current?.plotNodes ?? []).map((p) => [p.id, p]));
      for (const add of proposal.changeSet.addedPlotNodes ?? []) plotMap.set(add.id, add);
      for (const upd of proposal.changeSet.updatedPlotNodes ?? []) plotMap.set(upd.id, upd);
      for (const rem of proposal.changeSet.removedPlotNodeIds ?? []) plotMap.delete(rem);

      // Chapter contracts
      const chapMap = new Map((current?.chapterContracts ?? []).map((c) => [c.id, c]));
      for (const add of proposal.changeSet.addedChapterContracts ?? []) chapMap.set(add.id, add);
      for (const upd of proposal.changeSet.updatedChapterContracts ?? []) chapMap.set(upd.id, upd);
      for (const rem of proposal.changeSet.removedChapterContractIds ?? []) chapMap.delete(rem);

      const maturity: PlanMaturity = proposal.changeSet.maturity ?? current?.maturity ?? "STRUCTURAL";
      const candidatePlotNodes = Array.from(plotMap.values());
      const candidateArcs = Array.from(arcMap.values());
      const candidateChapters = Array.from(chapMap.values());
      const candidateVolumes = Array.from(volMap.values());

      // 1. DAG Cycle Detection
      const cycle = detectPlanCycles(candidatePlotNodes);
      if (cycle && cycle.length > 0) {
        throw new NarrativeAuthorityError("VALIDATION_FAILED", `Dependency cycle detected in plan: ${cycle.join(" -> ")}`);
      }

      // 2. Missing dependencies
      for (const node of candidatePlotNodes) {
        for (const depId of node.dependencies) {
          if (!plotMap.has(depId)) {
            throw new NarrativeAuthorityError("VALIDATION_FAILED", `PlotNode '${node.id}' depends on non-existent PlotNode '${depId}'`);
          }
        }
      }

      // 3. Referential integrity
      if (candidateArcs.length > 0) {
        for (const node of candidatePlotNodes) {
          if (node.arcId && !arcMap.has(node.arcId)) {
            throw new NarrativeAuthorityError("VALIDATION_FAILED", `PlotNode '${node.id}' references non-existent Arc '${node.arcId}'`);
          }
        }
        for (const chap of candidateChapters) {
          if (chap.primaryArcId && !arcMap.has(chap.primaryArcId)) {
            throw new NarrativeAuthorityError("VALIDATION_FAILED", `ChapterContract '${chap.id}' references non-existent Arc '${chap.primaryArcId}'`);
          }
        }
      }
      if (candidatePlotNodes.length > 0) {
        for (const chap of candidateChapters) {
          for (const pId of chap.plotNodeIds) {
            if (!plotMap.has(pId)) {
              throw new NarrativeAuthorityError("VALIDATION_FAILED", `ChapterContract '${chap.id}' references non-existent PlotNode '${pId}'`);
            }
          }
        }
      }

      // 4. Validate against fresh accepted Design inside transaction
      const currentDesignRow = this.#db.prepare(`
        SELECT artifacts_json FROM design_revisions
        WHERE project_id = ? AND branch_id = ? AND is_current_accepted = 1
      `).get(proposal.projectId, proposal.branchId) as { artifacts_json: string } | undefined;

      if (currentDesignRow) {
        const designArtifacts = JSON.parse(currentDesignRow.artifacts_json) as any[];
        const designFindings = validatePlotNodesAgainstDesign(candidatePlotNodes, designArtifacts);
        const designErrors = designFindings.filter((f) => f.severity === "ERROR");
        if (designErrors.length > 0) {
          throw new NarrativeAuthorityError(
            "VALIDATION_FAILED",
            `Plan violates current accepted Design hard constraints: ${designErrors.map((e) => e.message).join("; ")}`,
            { findings: designErrors }
          );
        }
      }

      // 5. Structured PlanConstraint Evaluation
      if (bookContract?.hardConstraints) {
        for (const constraint of bookContract.hardConstraints) {
          const evalResult = evaluatePlanConstraint(constraint, candidatePlotNodes, candidateChapters, candidateVolumes);
          if (evalResult.status === "FAIL") {
            throw new NarrativeAuthorityError(
              "VALIDATION_FAILED",
              `Book hard constraint '${constraint.id}' failed: ${evalResult.reason ?? constraint.description}`
            );
          }
        }
      }
      for (const vol of candidateVolumes) {
        for (const constraint of vol.hardConstraints ?? []) {
          const evalResult = evaluatePlanConstraint(constraint, candidatePlotNodes, candidateChapters, candidateVolumes);
          if (evalResult.status === "FAIL") {
            throw new NarrativeAuthorityError(
              "VALIDATION_FAILED",
              `Volume '${vol.id}' hard constraint '${constraint.id}' failed: ${evalResult.reason ?? constraint.description}`
            );
          }
        }
      }

      const newRevNumber = (current?.revisionNumber ?? 0) + 1;
      const newRevId = `prev-${proposal.projectId}-${proposal.branchId}-v${newRevNumber}`;
      const now = Date.now();

      this.#db.prepare(`
        UPDATE plan_revisions
        SET is_current_accepted = 0
        WHERE project_id = ? AND branch_id = ? AND is_current_accepted = 1
      `).run(proposal.projectId, proposal.branchId);

      this.#db.prepare(`
        INSERT INTO plan_revisions (
          id, project_id, branch_id, revision_number, parent_revision_id,
          book_contract_json, volume_contracts_json, story_arcs_json,
          plot_nodes_json, chapter_contracts_json, maturity,
          actor_kind, actor_id, operation_id, created_at, is_current_accepted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        newRevId,
        proposal.projectId,
        proposal.branchId,
        newRevNumber,
        actualCurrentId,
        JSON.stringify(bookContract),
        JSON.stringify(Array.from(volMap.values())),
        JSON.stringify(Array.from(arcMap.values())),
        JSON.stringify(Array.from(plotMap.values())),
        JSON.stringify(Array.from(chapMap.values())),
        maturity,
        input.actor.kind,
        input.actor.id,
        input.operationId,
        now
      );

      this.#db.prepare(`
        UPDATE plan_proposals SET status = 'ACCEPTED' WHERE id = ?
      `).run(proposal.id);

      // Enqueue derived work for new plan revision
      enqueueDerivedWork(
        this.#db,
        {
          projectId: proposal.projectId,
          branchId: proposal.branchId,
          narrativeRevisionId: newRevId,
          kinds: ["REALIZATION", "CONTEXT_INVALIDATION"]
        },
        () => now,
        () => Math.random().toString(36).slice(2, 10)
      );

      this.#db.exec("COMMIT");
      return this.getPlanRevision(newRevId)!;
    } catch (err) {
      try { this.#db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  }

  getPlanRevision(id: string): PlanRevision | null {
    if (!id) return null;
    const row = this.#db.prepare(`
      SELECT * FROM plan_revisions WHERE id = ?
    `).get(id) as any;
    if (!row) return null;
    return this.#rowToPlanRevision(row);
  }

  getCurrentAcceptedPlanRevision(scope: ProjectBranch): PlanRevision | null {
    const row = this.#db.prepare(`
      SELECT * FROM plan_revisions
      WHERE project_id = ? AND branch_id = ? AND is_current_accepted = 1
    `).get(scope.projectId, scope.branchId) as any;
    if (!row) return null;
    return this.#rowToPlanRevision(row);
  }

  listPlanRevisions(scope: ProjectBranch): PlanRevision[] {
    const rows = this.#db.prepare(`
      SELECT * FROM plan_revisions
      WHERE project_id = ? AND branch_id = ?
      ORDER BY revision_number ASC
    `).all(scope.projectId, scope.branchId) as any[];

    return rows.map((r) => this.#rowToPlanRevision(r));
  }

  createPlanAlternative(input: CreatePlanAlternativeInput): PlanAlternative {
    const id = `alt-${input.operationId}`;
    const existing = this.getPlanAlternative(id);
    if (existing) return existing;

    const now = Date.now();
    this.#db.prepare(`
      INSERT INTO plan_alternatives (
        id, project_id, branch_id, base_plan_revision_id,
        title, description, overlay_change_set_json, status,
        actor_kind, actor_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)
    `).run(
      id,
      input.projectId,
      input.branchId,
      input.basePlanRevisionId,
      input.title,
      input.description,
      JSON.stringify(input.overlayChangeSet),
      input.actor.kind,
      input.actor.id,
      now
    );

    return this.getPlanAlternative(id)!;
  }

  getPlanAlternative(id: string): PlanAlternative | null {
    const row = this.#db.prepare(`
      SELECT * FROM plan_alternatives WHERE id = ?
    `).get(id) as any;
    if (!row) return null;

    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      basePlanRevisionId: row.base_plan_revision_id,
      title: row.title,
      description: row.description,
      overlayChangeSet: JSON.parse(row.overlay_change_set_json),
      status: row.status,
      actor: { kind: row.actor_kind, id: row.actor_id },
      createdAt: Number(row.created_at)
    };
  }

  listPlanAlternatives(scope: ProjectBranch): PlanAlternative[] {
    const rows = this.#db.prepare(`
      SELECT * FROM plan_alternatives
      WHERE project_id = ? AND branch_id = ?
      ORDER BY created_at ASC
    `).all(scope.projectId, scope.branchId) as any[];

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      branchId: r.branch_id,
      basePlanRevisionId: r.base_plan_revision_id,
      title: r.title,
      description: r.description,
      overlayChangeSet: JSON.parse(r.overlay_change_set_json),
      status: r.status,
      actor: { kind: r.actor_kind, id: r.actor_id },
      createdAt: Number(r.created_at)
    }));
  }

  saveRealizationReport(report: RealizationReport): void {
    this.#db.prepare(`
      INSERT OR REPLACE INTO realization_reports (
        id, project_id, branch_id, plan_revision_id, canon_revision_id,
        chapter_id, chapter_number, chapter_realizations_json,
        plot_realizations_json, arc_realizations_json,
        volume_realizations_json, book_realization_json, computed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      report.id,
      report.projectId,
      report.branchId,
      report.planRevisionId,
      report.canonRevisionId,
      report.chapterId,
      report.chapterNumber,
      JSON.stringify(report.chapterRealizations),
      JSON.stringify(report.plotRealizations),
      JSON.stringify(report.arcRealizations),
      JSON.stringify(report.volumeRealizations),
      JSON.stringify(report.bookRealization),
      report.computedAt
    );
  }

  getRealizationReport(
    scope: ProjectBranch,
    chapterId: string,
    revisions?: { planRevisionId?: string; canonRevisionId?: string }
  ): RealizationReport | null {
    let row: any;
    if (revisions?.planRevisionId && revisions?.canonRevisionId) {
      row = this.#db.prepare(`
        SELECT * FROM realization_reports
        WHERE project_id = ? AND branch_id = ? AND plan_revision_id = ? AND canon_revision_id = ? AND chapter_id = ?
        ORDER BY computed_at DESC LIMIT 1
      `).get(scope.projectId, scope.branchId, revisions.planRevisionId, revisions.canonRevisionId, chapterId);
    } else {
      row = this.#db.prepare(`
        SELECT * FROM realization_reports
        WHERE project_id = ? AND branch_id = ? AND chapter_id = ?
        ORDER BY computed_at DESC LIMIT 1
      `).get(scope.projectId, scope.branchId, chapterId);
    }
    if (!row) return null;

    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      planRevisionId: row.plan_revision_id,
      canonRevisionId: row.canon_revision_id,
      chapterId: row.chapter_id,
      chapterNumber: Number(row.chapter_number),
      chapterRealizations: JSON.parse(row.chapter_realizations_json),
      plotRealizations: JSON.parse(row.plot_realizations_json),
      arcRealizations: JSON.parse(row.arc_realizations_json),
      volumeRealizations: JSON.parse(row.volume_realizations_json),
      bookRealization: JSON.parse(row.book_realization_json),
      computedAt: Number(row.computed_at)
    };
  }

  #detectCycle(nodes: PlotNode[]): string[] | null {
    const adj = new Map<string, string[]>();
    for (const node of nodes) {
      adj.set(node.id, [...node.dependencies]);
    }

    const visited = new Set<string>();
    const inStack = new Set<string>();
    const path: string[] = [];

    const dfs = (curr: string): string[] | null => {
      visited.add(curr);
      inStack.add(curr);
      path.push(curr);

      for (const neighbor of adj.get(curr) ?? []) {
        if (!visited.has(neighbor)) {
          const res = dfs(neighbor);
          if (res) return res;
        } else if (inStack.has(neighbor)) {
          return [...path, neighbor];
        }
      }

      path.pop();
      inStack.delete(curr);
      return null;
    };

    for (const node of nodes) {
      if (!visited.has(node.id)) {
        const cycle = dfs(node.id);
        if (cycle) return cycle;
      }
    }

    return null;
  }

  savePlanDriftReport(report: PlanDriftReport): void {
    this.#db.prepare(`
      INSERT OR REPLACE INTO plan_drift_reports (
        id, project_id, branch_id, plan_revision_id, canon_revision_id,
        chapter_number, drift_status, diverged_plot_node_ids_json,
        unplanned_plot_node_ids_json, invalidated_future_plot_node_ids_json,
        affected_narrative_region_json, recommended_disposition,
        explanation, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      report.id,
      report.projectId,
      report.branchId,
      report.planRevisionId,
      report.canonRevisionId,
      report.chapterNumber,
      report.driftStatus,
      JSON.stringify(report.divergedPlotNodeIds),
      JSON.stringify(report.unplannedPlotNodeIds),
      JSON.stringify(report.invalidatedFuturePlotNodeIds),
      JSON.stringify(report.affectedNarrativeRegion),
      report.recommendedDisposition,
      report.explanation,
      report.createdAt
    );
  }

  getPlanDriftReport(id: string): PlanDriftReport | null {
    const row = this.#db.prepare(`
      SELECT * FROM plan_drift_reports WHERE id = ?
    `).get(id) as any;
    if (!row) return null;

    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      planRevisionId: row.plan_revision_id,
      canonRevisionId: row.canon_revision_id,
      chapterNumber: Number(row.chapter_number),
      driftStatus: row.drift_status,
      divergedPlotNodeIds: JSON.parse(row.diverged_plot_node_ids_json),
      unplannedPlotNodeIds: JSON.parse(row.unplanned_plot_node_ids_json),
      invalidatedFuturePlotNodeIds: JSON.parse(row.invalidated_future_plot_node_ids_json),
      affectedNarrativeRegion: JSON.parse(row.affected_narrative_region_json),
      recommendedDisposition: row.recommended_disposition,
      explanation: row.explanation,
      createdAt: Number(row.created_at)
    };
  }

  listPlanDriftReports(scope: ProjectBranch): PlanDriftReport[] {
    const rows = this.#db.prepare(`
      SELECT * FROM plan_drift_reports
      WHERE project_id = ? AND branch_id = ?
      ORDER BY created_at ASC
    `).all(scope.projectId, scope.branchId) as any[];

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      branchId: r.branch_id,
      planRevisionId: r.plan_revision_id,
      canonRevisionId: r.canon_revision_id,
      chapterNumber: Number(r.chapter_number),
      driftStatus: r.drift_status,
      divergedPlotNodeIds: JSON.parse(r.diverged_plot_node_ids_json),
      unplannedPlotNodeIds: JSON.parse(r.unplanned_plot_node_ids_json),
      invalidatedFuturePlotNodeIds: JSON.parse(r.invalidated_future_plot_node_ids_json),
      affectedNarrativeRegion: JSON.parse(r.affected_narrative_region_json),
      recommendedDisposition: r.recommended_disposition,
      explanation: r.explanation,
      createdAt: Number(r.created_at)
    }));
  }

  #rowToPlanRevision(row: any): PlanRevision {
    return {
      id: row.id,
      projectId: row.project_id,
      branchId: row.branch_id,
      revisionNumber: Number(row.revision_number),
      parentRevisionId: row.parent_revision_id ?? null,
      bookContract: JSON.parse(row.book_contract_json),
      volumeContracts: JSON.parse(row.volume_contracts_json),
      storyArcs: JSON.parse(row.story_arcs_json),
      plotNodes: JSON.parse(row.plot_nodes_json),
      chapterContracts: JSON.parse(row.chapter_contracts_json),
      maturity: row.maturity,
      actor: { kind: row.actor_kind, id: row.actor_id },
      operationId: row.operation_id,
      createdAt: Number(row.created_at),
      isCurrentAccepted: Number(row.is_current_accepted) === 1
    };
  }
}
