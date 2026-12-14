import type { DatabaseSync } from "node:sqlite";
import type {
  TemporalEvent,
  CharacterKnowledge,
  ReaderKnowledge,
  ProjectBranch
} from "@narrative-os/contracts";
import { getChapterNarrativeOrder, listEffectiveCanonEvents } from "./store-canon.js";

export class SqliteTemporalKnowledgeStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_projection_versions (
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, branch_id)
      );
    `);
  }

  #bumpKnowledgeVersion(scope: ProjectBranch): void {
    const now = Date.now();
    this.#db.prepare(`
      INSERT INTO knowledge_projection_versions (project_id, branch_id, version, updated_at)
      VALUES (?, ?, 2, ?)
      ON CONFLICT(project_id, branch_id) DO UPDATE SET
        version = version + 1,
        updated_at = excluded.updated_at
    `).run(scope.projectId, scope.branchId, now);
  }

  getKnowledgeVersion(scope: ProjectBranch): number {
    const row = this.#db.prepare(`
      SELECT version FROM knowledge_projection_versions WHERE project_id = ? AND branch_id = ?
    `).get(scope.projectId, scope.branchId) as { version: number } | undefined;
    return row?.version ?? 1;
  }

  saveTemporalEvent(event: TemporalEvent): void {
    this.#db.prepare(`
      INSERT OR REPLACE INTO temporal_events (
        event_id, project_id, branch_id, canon_revision_id,
        precision, time_value, label, relative_anchor_event_id,
        offset_relation, disclosure_chapter_id, disclosure_offset
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.eventId,
      event.projectId,
      event.branchId,
      event.canonRevisionId,
      event.storyTime.precision,
      event.storyTime.timeValue !== undefined ? String(event.storyTime.timeValue) : null,
      event.storyTime.label ?? null,
      event.storyTime.relativeAnchorEventId ?? null,
      event.storyTime.offsetRelation ?? null,
      event.disclosureChapterId,
      event.disclosureOffset
    );
    this.#bumpKnowledgeVersion({ projectId: event.projectId, branchId: event.branchId });
  }

  getTemporalEvent(eventId: string): TemporalEvent | null {
    const row = this.#db.prepare(`
      SELECT * FROM temporal_events WHERE event_id = ?
    `).get(eventId) as any;
    if (!row) return null;

    return {
      eventId: row.event_id,
      projectId: row.project_id,
      branchId: row.branch_id,
      canonRevisionId: row.canon_revision_id,
      storyTime: {
        precision: row.precision,
        timeValue: row.time_value ?? undefined,
        label: row.label ?? undefined,
        relativeAnchorEventId: row.relative_anchor_event_id ?? undefined,
        offsetRelation: row.offset_relation ?? undefined
      },
      disclosureChapterId: row.disclosure_chapter_id,
      disclosureOffset: Number(row.disclosure_offset)
    };
  }

  listTemporalEvents(scope: ProjectBranch): TemporalEvent[] {
    const rows = this.#db.prepare(`
      SELECT * FROM temporal_events
      WHERE project_id = ? AND branch_id = ?
    `).all(scope.projectId, scope.branchId) as any[];

    return rows.map((r) => ({
      eventId: r.event_id,
      projectId: r.project_id,
      branchId: r.branch_id,
      canonRevisionId: r.canon_revision_id,
      storyTime: {
        precision: r.precision,
        timeValue: r.time_value ?? undefined,
        label: r.label ?? undefined,
        relativeAnchorEventId: r.relative_anchor_event_id ?? undefined,
        offsetRelation: r.offset_relation ?? undefined
      },
      disclosureChapterId: r.disclosure_chapter_id,
      disclosureOffset: Number(r.disclosure_offset)
    }));
  }

  saveCharacterKnowledge(record: CharacterKnowledge): void {
    const id = record.provenance?.materialVersion === 3 ? record.id : `${record.canonRevisionId}:${record.characterEntityId}:${record.propositionId}`;
    this.#db.prepare(`
      INSERT OR REPLACE INTO character_knowledge_projections (
        id, project_id, branch_id, canon_revision_id,
        character_entity_id, proposition_id, state,
        effective_chapter_id, source_canon_event_id, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      record.projectId,
      record.branchId,
      record.canonRevisionId,
      record.characterEntityId,
      record.propositionId,
      record.state,
      record.effectiveChapterId ?? null,
      record.sourceCanonEventId ?? null,
      record.provenance ? JSON.stringify(record.provenance) : null
    );
    this.#bumpKnowledgeVersion({ projectId: record.projectId, branchId: record.branchId });
  }

  getCharacterKnowledge(
    scope: ProjectBranch,
    characterEntityId: string,
    propositionId: string,
    boundary?: { canonRevisionId?: string; boundaryChapterId?: string; boundaryOrderKey?: number }
  ): CharacterKnowledge | null {
    // Historical revision reads cannot rely on a current-only projection after
    // retcon/rebuild. Replay the immutable effective ledger for a real revision.
    if (boundary?.canonRevisionId && boundary.canonRevisionId !== "none" && this.#db.prepare(
      "SELECT id FROM narrative_revisions WHERE id = ? AND project_id = ? AND branch_id = ?"
    ).get(boundary.canonRevisionId, scope.projectId, scope.branchId)) {
      const events = listEffectiveCanonEvents(this.#db, scope, boundary.canonRevisionId,
        { ...(boundary.boundaryChapterId ? { kind: "CHAPTER", chapterId: boundary.boundaryChapterId } : {}), ...(boundary.boundaryOrderKey !== undefined ? { orderKey: boundary.boundaryOrderKey } : {}) });
      const matching = events.filter(event => event.payload.characterEntityId === characterEntityId && event.payload.propositionId === propositionId);
      matching.sort((a, b) => getChapterNarrativeOrder(this.#db, scope, a.narrativeBoundary.chapterId ?? "START_OF_STORY") - getChapterNarrativeOrder(this.#db, scope, b.narrativeBoundary.chapterId ?? "START_OF_STORY")
        || (a.narrativeBoundary.orderKey ?? 0) - (b.narrativeBoundary.orderKey ?? 0));
      const event = matching.at(-1);
      if (!event) return null;
      const revisionId = event.narrativeRevisionId;
      const payload = event.payload;
      return { id: Number(payload.materialVersion) === 3 ? `${revisionId}:${event.id}:${characterEntityId}:${propositionId}` : `${revisionId}:${characterEntityId}:${propositionId}`,
        ...scope, canonRevisionId: revisionId, characterEntityId, propositionId,
        state: (payload.epistemicState as CharacterKnowledge["state"]) ?? "UNKNOWN",
        effectiveChapterId: event.narrativeBoundary.chapterId ?? "START_OF_STORY", sourceCanonEventId: event.id,
        provenance: { ...payload, eventType: event.eventType, boundary: event.narrativeBoundary } };
    }
    const rows = this.#db.prepare(`
      SELECT * FROM character_knowledge_projections
      WHERE project_id = ? AND branch_id = ? AND character_entity_id = ? AND proposition_id = ?
      ORDER BY rowid DESC
    `).all(scope.projectId, scope.branchId, characterEntityId, propositionId) as any[];

    if (rows.length === 0) return null;

    rows.sort((left, right) => {
      const chapterDifference = getChapterNarrativeOrder(this.#db, scope, String(right.effective_chapter_id ?? "START_OF_STORY")) - getChapterNarrativeOrder(this.#db, scope, String(left.effective_chapter_id ?? "START_OF_STORY"));
      if (chapterDifference) return chapterDifference;
      const order = (row: any) => row.provenance_json ? Number(JSON.parse(row.provenance_json).boundary?.orderKey ?? 0) : 0;
      return order(right) - order(left);
    });

    const boundaryChapterOrder = boundary?.boundaryChapterId
      ? getChapterNarrativeOrder(this.#db, scope, boundary.boundaryChapterId)
      : 999999;

    let allowedRevisionIds: Set<string> | null = null;
    if (boundary?.canonRevisionId && boundary.canonRevisionId !== "none") {
      const revRows = this.#db.prepare(`
        WITH RECURSIVE revision_chain(id, parent_revision_id) AS (
          SELECT id, parent_revision_id FROM narrative_revisions
          WHERE id = ? AND project_id = ? AND branch_id = ?
          UNION ALL
          SELECT nr.id, nr.parent_revision_id FROM narrative_revisions nr
          JOIN revision_chain rc ON nr.id = rc.parent_revision_id
        )
        SELECT id FROM revision_chain
      `).all(boundary.canonRevisionId, scope.projectId, scope.branchId) as { id: string }[];
      allowedRevisionIds = new Set(revRows.map((r) => r.id));
      if (revRows.length === 0) {
        allowedRevisionIds.add(boundary.canonRevisionId);
      }
    }

    for (const row of rows) {
      if (boundary?.boundaryOrderKey !== undefined && row.provenance_json) {
        const provenance = JSON.parse(row.provenance_json);
        if (provenance.boundary?.chapterId === boundary.boundaryChapterId &&
          Number(provenance.boundary?.orderKey ?? 0) > boundary.boundaryOrderKey) continue;
      }
      if (allowedRevisionIds && row.canon_revision_id && !allowedRevisionIds.has(row.canon_revision_id)) {
        continue;
      }
      if (row.effective_chapter_id) {
        const chapterOrder = getChapterNarrativeOrder(this.#db, scope, String(row.effective_chapter_id));
        if (chapterOrder > boundaryChapterOrder) {
          continue;
        }
      }
      return {
        id: row.id,
        projectId: row.project_id,
        branchId: row.branch_id,
        canonRevisionId: row.canon_revision_id,
        characterEntityId: row.character_entity_id,
        propositionId: row.proposition_id,
        state: row.state,
        effectiveChapterId: row.effective_chapter_id,
        sourceCanonEventId: row.source_canon_event_id,
        provenance: row.provenance_json ? JSON.parse(row.provenance_json) : undefined
      };
    }
    return null;
  }

  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): CharacterKnowledge[] {
    const rows = this.#db.prepare(`
      SELECT * FROM character_knowledge_projections
      WHERE project_id = ? AND branch_id = ? AND character_entity_id = ?
    `).all(scope.projectId, scope.branchId, characterEntityId) as any[];

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      branchId: r.branch_id,
      canonRevisionId: r.canon_revision_id,
      characterEntityId: r.character_entity_id,
      propositionId: r.proposition_id,
      state: r.state,
      effectiveChapterId: r.effective_chapter_id,
      sourceCanonEventId: r.source_canon_event_id,
      provenance: r.provenance_json ? JSON.parse(r.provenance_json) : undefined
    }));
  }

  saveReaderKnowledge(record: ReaderKnowledge): void {
    const id = `${record.canonRevisionId}:${record.propositionId}`;
    this.#db.prepare(`
      INSERT OR REPLACE INTO reader_knowledge_projections (
        id, project_id, branch_id, canon_revision_id,
        proposition_id, state, disclosed_at_chapter_id,
        evidence_anchor_id, provenance_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      record.projectId,
      record.branchId,
      record.canonRevisionId,
      record.propositionId,
      record.state,
      record.disclosedAtChapterId,
      record.evidenceAnchorId ?? null,
      record.provenance ? JSON.stringify(record.provenance) : null
    );
    this.#bumpKnowledgeVersion({ projectId: record.projectId, branchId: record.branchId });
  }

  getReaderKnowledge(
    scope: ProjectBranch,
    propositionId: string,
    boundary?: { canonRevisionId?: string; boundaryChapterId?: string }
  ): ReaderKnowledge | null {
    const rows = this.#db.prepare(`
      SELECT * FROM reader_knowledge_projections
      WHERE project_id = ? AND branch_id = ? AND proposition_id = ?
      ORDER BY rowid DESC
    `).all(scope.projectId, scope.branchId, propositionId) as any[];

    if (rows.length === 0) return null;

    const boundaryChapterOrder = boundary?.boundaryChapterId
      ? getChapterNarrativeOrder(this.#db, scope, boundary.boundaryChapterId)
      : 999999;

    let allowedRevisionIds: Set<string> | null = null;
    if (boundary?.canonRevisionId && boundary.canonRevisionId !== "none") {
      const revRows = this.#db.prepare(`
        WITH RECURSIVE revision_chain(id, parent_revision_id) AS (
          SELECT id, parent_revision_id FROM narrative_revisions
          WHERE id = ? AND project_id = ? AND branch_id = ?
          UNION ALL
          SELECT nr.id, nr.parent_revision_id FROM narrative_revisions nr
          JOIN revision_chain rc ON nr.id = rc.parent_revision_id
        )
        SELECT id FROM revision_chain
      `).all(boundary.canonRevisionId, scope.projectId, scope.branchId) as { id: string }[];
      allowedRevisionIds = new Set(revRows.map((r) => r.id));
      if (revRows.length === 0) {
        allowedRevisionIds.add(boundary.canonRevisionId);
      }
    }

    for (const row of rows) {
      if (allowedRevisionIds && row.canon_revision_id && !allowedRevisionIds.has(row.canon_revision_id)) {
        continue;
      }
      if (row.disclosed_at_chapter_id) {
        const chapterOrder = getChapterNarrativeOrder(this.#db, scope, String(row.disclosed_at_chapter_id));
        if (chapterOrder > boundaryChapterOrder) {
          continue;
        }
      }
      return {
        id: row.id,
        projectId: row.project_id,
        branchId: row.branch_id,
        canonRevisionId: row.canon_revision_id,
        propositionId: row.proposition_id,
        state: row.state,
        disclosedAtChapterId: row.disclosed_at_chapter_id,
        evidenceAnchorId: row.evidence_anchor_id ?? undefined,
        provenance: row.provenance_json ? JSON.parse(row.provenance_json) : undefined
      };
    }
    return null;
  }

  listReaderKnowledge(scope: ProjectBranch): ReaderKnowledge[] {
    const rows = this.#db.prepare(`
      SELECT * FROM reader_knowledge_projections
      WHERE project_id = ? AND branch_id = ?
    `).all(scope.projectId, scope.branchId) as any[];

    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      branchId: r.branch_id,
      canonRevisionId: r.canon_revision_id,
      propositionId: r.proposition_id,
      state: r.state,
      disclosedAtChapterId: r.disclosed_at_chapter_id,
      evidenceAnchorId: r.evidence_anchor_id ?? undefined,
      provenance: r.provenance_json ? JSON.parse(r.provenance_json) : undefined
    }));
  }

  deleteKnowledgeProjections(scope: ProjectBranch): void {
    this.#db.prepare(`
      DELETE FROM character_knowledge_projections WHERE project_id = ? AND branch_id = ?
    `).run(scope.projectId, scope.branchId);

    this.#db.prepare(`
      DELETE FROM reader_knowledge_projections WHERE project_id = ? AND branch_id = ?
    `).run(scope.projectId, scope.branchId);

    this.#bumpKnowledgeVersion(scope);
  }

  replaceKnowledgeProjections(
    scope: ProjectBranch,
    characterRecords: readonly CharacterKnowledge[],
    readerRecords: readonly ReaderKnowledge[]
  ): void {
    this.#db.exec("BEGIN");
    try {
      this.#db.prepare(`
        DELETE FROM character_knowledge_projections WHERE project_id = ? AND branch_id = ?
      `).run(scope.projectId, scope.branchId);

      this.#db.prepare(`
        DELETE FROM reader_knowledge_projections WHERE project_id = ? AND branch_id = ?
      `).run(scope.projectId, scope.branchId);

      for (const record of characterRecords) {
        this.saveCharacterKnowledge(record);
      }
      for (const record of readerRecords) {
        this.saveReaderKnowledge(record);
      }
      this.#bumpKnowledgeVersion(scope);
      this.#db.exec("COMMIT");
    } catch (err) {
      this.#db.exec("ROLLBACK");
      throw err;
    }
  }
}
