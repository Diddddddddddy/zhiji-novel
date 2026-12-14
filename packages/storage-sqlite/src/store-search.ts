import type { DatabaseSync } from "node:sqlite";
import type {
  NarrativeSearchDocument,
  NarrativeSearchQuery,
  NarrativeSearchResult,
  ProjectBranch,
  SearchIndexStats,
  SearchNamespace
} from "@narrative-os/contracts";

export class SqliteSearchStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  replaceNamespace(
    scope: ProjectBranch,
    namespace: SearchNamespace,
    docs: NarrativeSearchDocument[],
    options?: { validateBeforeCommit?: () => void; saveBuildState?: () => void }
  ): { inserted: number; updated: number; skipped: number } {
    for (const doc of docs) {
      if (doc.projectId !== scope.projectId || doc.branchId !== scope.branchId) {
        throw new Error(`SEARCH_DOC_SCOPE_MISMATCH: document ${doc.id} scope (${doc.projectId}, ${doc.branchId}) does not match expected (${scope.projectId}, ${scope.branchId})`);
      }
      if (doc.namespace !== namespace) {
        throw new Error(`SEARCH_DOC_NAMESPACE_MISMATCH: document ${doc.id} namespace '${doc.namespace}' does not match expected '${namespace}'`);
      }
    }

    const docIds = new Set<string>();
    for (const doc of docs) {
      if (docIds.has(doc.id)) {
        throw new Error(`SEARCH_DUPLICATE_DOC_ID: duplicate document id '${doc.id}' in search documents`);
      }
      docIds.add(doc.id);
    }

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      options?.validateBeforeCommit?.();
      this.deleteSearchDocuments(scope, { namespace });
      const result = this.upsertSearchDocuments(docs);
      options?.saveBuildState?.();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try { this.#db.exec("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  upsertSearchDocuments(docs: NarrativeSearchDocument[]): { inserted: number; updated: number; skipped: number } {
    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    const checkStmt = this.#db.prepare(`
      SELECT content_hash FROM narrative_search_documents WHERE id = ?
    `);

    const insertDocStmt = this.#db.prepare(`
      INSERT INTO narrative_search_documents (
        id, project_id, branch_id, namespace, authority_id, revision_id,
        chapter_id, order_key, entity_ids_json, arc_ids_json, plot_ids_json,
        evidence_anchor_ids_json, visibility_metadata_json, content_hash,
        title, summary, body, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateDocStmt = this.#db.prepare(`
      UPDATE narrative_search_documents SET
        project_id = ?, branch_id = ?, namespace = ?, authority_id = ?,
        revision_id = ?, chapter_id = ?, order_key = ?, entity_ids_json = ?,
        arc_ids_json = ?, plot_ids_json = ?, evidence_anchor_ids_json = ?,
        visibility_metadata_json = ?, content_hash = ?, title = ?,
        summary = ?, body = ?, updated_at = ?
      WHERE id = ?
    `);

    const deleteFtsStmt = this.#db.prepare(`
      DELETE FROM narrative_search_fts WHERE document_id = ?
    `);

    const insertFtsStmt = this.#db.prepare(`
      INSERT INTO narrative_search_fts (document_id, title, summary, body)
      VALUES (?, ?, ?, ?)
    `);

    for (const doc of docs) {
      const existing = checkStmt.get(doc.id) as { content_hash: string } | undefined;
      if (existing) {
        if (existing.content_hash === doc.contentHash) {
          skipped++;
          continue;
        }
        // Hash differs: update doc and refresh FTS
        updateDocStmt.run(
          doc.projectId,
          doc.branchId,
          doc.namespace,
          doc.authorityId ?? "",
          doc.revisionId ?? null,
          doc.chapterId ?? null,
          doc.orderKey ?? null,
          JSON.stringify(doc.entityIds ?? []),
          JSON.stringify(doc.arcIds ?? []),
          JSON.stringify(doc.plotIds ?? []),
          JSON.stringify(doc.evidenceAnchorIds ?? []),
          doc.visibilityMetadata ? JSON.stringify(doc.visibilityMetadata) : null,
          doc.contentHash,
          doc.title,
          doc.summary,
          doc.body,
          doc.updatedAt,
          doc.id
        );
        deleteFtsStmt.run(doc.id);
        insertFtsStmt.run(doc.id, doc.title, doc.summary, doc.body);
        updated++;
      } else {
        // New document
        insertDocStmt.run(
          doc.id,
          doc.projectId,
          doc.branchId,
          doc.namespace,
          doc.authorityId ?? "",
          doc.revisionId ?? null,
          doc.chapterId ?? null,
          doc.orderKey ?? null,
          JSON.stringify(doc.entityIds ?? []),
          JSON.stringify(doc.arcIds ?? []),
          JSON.stringify(doc.plotIds ?? []),
          JSON.stringify(doc.evidenceAnchorIds ?? []),
          doc.visibilityMetadata ? JSON.stringify(doc.visibilityMetadata) : null,
          doc.contentHash,
          doc.title,
          doc.summary,
          doc.body,
          doc.createdAt,
          doc.updatedAt
        );
        insertFtsStmt.run(doc.id, doc.title, doc.summary, doc.body);
        inserted++;
      }
    }

    return { inserted, updated, skipped };
  }

  deleteSearchDocuments(
    scope: ProjectBranch,
    filter?: { namespace?: SearchNamespace | undefined; authorityId?: string | undefined; id?: string | undefined }
  ): number {
    let sql = "SELECT id FROM narrative_search_documents WHERE project_id = ? AND branch_id = ?";
    const params: (string | number | null)[] = [scope.projectId, scope.branchId];

    if (filter?.id) {
      sql += " AND id = ?";
      params.push(filter.id);
    }
    if (filter?.namespace) {
      sql += " AND namespace = ?";
      params.push(filter.namespace);
    }
    if (filter?.authorityId) {
      sql += " AND authority_id = ?";
      params.push(filter.authorityId);
    }

    const rows = this.#db.prepare(sql).all(...params) as Array<{ id: string }>;
    if (rows.length === 0) return 0;

    const delFts = this.#db.prepare("DELETE FROM narrative_search_fts WHERE document_id = ?");
    const delDoc = this.#db.prepare("DELETE FROM narrative_search_documents WHERE id = ?");

    for (const r of rows) {
      delFts.run(r.id);
      delDoc.run(r.id);
    }

    return rows.length;
  }

  getSearchDocument(id: string): NarrativeSearchDocument | null {
    const row = this.#db.prepare(`
      SELECT * FROM narrative_search_documents WHERE id = ?
    `).get(id) as Record<string, unknown> | undefined;

    if (!row) return null;
    return this.#mapDocument(row);
  }

  listSearchDocuments(
    scope: ProjectBranch,
    filter?: { namespace?: SearchNamespace | undefined; revisionId?: string | undefined }
  ): NarrativeSearchDocument[] {
    let sql = "SELECT * FROM narrative_search_documents WHERE project_id = ? AND branch_id = ?";
    const params: (string | number | null)[] = [scope.projectId, scope.branchId];

    if (filter?.namespace) {
      sql += " AND namespace = ?";
      params.push(filter.namespace);
    }
    if (filter?.revisionId) {
      sql += " AND revision_id = ?";
      params.push(filter.revisionId);
    }

    sql += " ORDER BY updated_at DESC";
    const rows = this.#db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.#mapDocument(r));
  }

  search(query: NarrativeSearchQuery): NarrativeSearchResult[] {
    const rawQuery = query.query.trim();
    if (rawQuery.length === 0) return [];

    const candidates = new Map<string, { doc: NarrativeSearchDocument; score: number; reasons: Set<string> }>();

    const addCandidate = (doc: NarrativeSearchDocument, score: number, reason: string) => {
      const existing = candidates.get(doc.id);
      if (existing) {
        existing.score = Math.max(existing.score, score) + (score > 10 ? 5 : 0);
        existing.reasons.add(reason);
      } else {
        candidates.set(doc.id, { doc, score, reasons: new Set([reason]) });
      }
    };

    // 1. Exact Entity & Alias Resolution
    // Check if query matches any entity canonical name or alias in the project
    const entityMatches = this.#findMatchingEntities(query.projectId, query.branchId, rawQuery);
    for (const em of entityMatches) {
      const matchingDocs = this.#findDocsByEntityId(query.projectId, query.branchId, em.entityId);
      for (const d of matchingDocs) {
        addCandidate(d, 100, em.isAlias ? "EXACT_ALIAS" : "EXACT_ENTITY");
      }
    }

    // 2. Exact Authority ID or Document ID lookup
    const idDocs = this.#db.prepare(`
      SELECT * FROM narrative_search_documents
      WHERE project_id = ? AND branch_id = ? AND (id = ? OR authority_id = ?)
    `).all(query.projectId, query.branchId, rawQuery, rawQuery) as Array<Record<string, unknown>>;
    for (const row of idDocs) {
      addCandidate(this.#mapDocument(row), 120, "EXACT_ID");
    }

    // 3. FTS5 Trigram Matching (if query length >= 3)
    const queryLower = rawQuery.toLowerCase();
    let ftsSucceeded = false;
    if (rawQuery.length >= 3) {
      try {
        // Escape special FTS5 characters: quotes, parentheses, stars
        const escaped = rawQuery.replace(/['"()*:]/g, " ").trim();
        if (escaped.length >= 3) {
          const ftsRows = this.#db.prepare(`
            SELECT d.*, bm25(f) AS bm25_rank
            FROM narrative_search_fts f
            JOIN narrative_search_documents d ON d.id = f.document_id
            WHERE narrative_search_fts MATCH ?
              AND d.project_id = ? AND d.branch_id = ?
            LIMIT 50
          `).all(escaped, query.projectId, query.branchId) as Array<Record<string, unknown> & { bm25_rank: number }>;

          const ftsAuthoritative =
            ftsRows.length > 0 ||
            (escaped === rawQuery &&
              !/[-+^]/.test(escaped) &&
              escaped.split(/\s+/).every((token) => token.length >= 3));
          if (ftsAuthoritative) {
            ftsSucceeded = true;
          }

          for (const row of ftsRows) {
            const doc = this.#mapDocument(row);
            // Lower bm25 is better match in sqlite fts5; convert to positive score
            const rankScore = Math.max(10, Math.round(50 - (Number(row.bm25_rank) || 0) * 5));
            addCandidate(doc, rankScore, "FTS_MATCH");
            if (doc.title.toLowerCase().includes(queryLower)) {
              addCandidate(doc, 60, "TITLE_MATCH");
            }
          }
        }
      } catch {
        // FTS syntax error fallback
      }
    }

    // 4. Substring & Title LIKE Matching (fallback when FTS5 did not run/succeed, e.g. < 3 chars)
    if (!ftsSucceeded) {
      const likeParam = `%${rawQuery}%`;
      const likeRows = this.#db.prepare(`
        SELECT * FROM narrative_search_documents
        WHERE project_id = ? AND branch_id = ?
          AND (title LIKE ? OR summary LIKE ? OR body LIKE ?)
        LIMIT 50
      `).all(query.projectId, query.branchId, likeParam, likeParam, likeParam) as Array<Record<string, unknown>>;

      for (const row of likeRows) {
        const doc = this.#mapDocument(row);
        const isTitleMatch = doc.title.toLowerCase().includes(queryLower);
        addCandidate(doc, isTitleMatch ? 60 : 30, isTitleMatch ? "TITLE_MATCH" : "SUBSTRING_MATCH");
      }
    }

    // 5. Post-Filtering (Namespaces, Revision, Chapter, Entity IDs)
    let filteredCandidates = Array.from(candidates.values());

    if (query.namespaces && query.namespaces.length > 0) {
      const allowedNs = new Set(query.namespaces);
      filteredCandidates = filteredCandidates.filter((c) => allowedNs.has(c.doc.namespace));
    }

    if (query.revisionId) {
      filteredCandidates = filteredCandidates.filter((c) => !c.doc.revisionId || c.doc.revisionId === query.revisionId);
    }

    if (query.boundaryChapterId) {
      filteredCandidates = filteredCandidates.filter((c) => !c.doc.chapterId || c.doc.chapterId === query.boundaryChapterId);
    }

    if (query.entityIds && query.entityIds.length > 0) {
      const targetEntities = new Set(query.entityIds);
      filteredCandidates = filteredCandidates.filter((c) => c.doc.entityIds.some((id) => targetEntities.has(id)));
    }

    // Resolve active revisions at most once per namespace for this search scope
    const activeRevisions = this.#createActiveRevisionResolver(query.projectId, query.branchId);
    const results: NarrativeSearchResult[] = filteredCandidates.map(({ doc, score, reasons }) => ({
      document: doc,
      score,
      matchReason: Array.from(reasons).join(", "),
      stale: this.#isDocumentStale(doc, activeRevisions)
    }));

    // Sort by score DESC, then by updated_at DESC
    results.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.document.updatedAt - a.document.updatedAt;
    });

    const limit = query.limit ?? 20;
    return results.slice(0, limit);
  }

  optimizeFtsIndex(): void {
    this.#db.prepare("INSERT INTO narrative_search_fts(narrative_search_fts) VALUES('optimize')").run();
  }

  getSearchIndexStats(scope: ProjectBranch): SearchIndexStats {
    const rows = this.#db.prepare(`
      SELECT namespace, COUNT(*) as cnt, MAX(updated_at) as max_updated
      FROM narrative_search_documents
      WHERE project_id = ? AND branch_id = ?
      GROUP BY namespace
    `).all(scope.projectId, scope.branchId) as Array<{ namespace: SearchNamespace; cnt: number; max_updated: number | null }>;

    const byNamespace: Record<SearchNamespace, number> = {
      WORKSPACE: 0,
      RESEARCH: 0,
      DESIGN: 0,
      PLAN: 0,
      SOURCE: 0,
      CANON: 0
    };

    let total = 0;
    let lastRebuiltAt: number | undefined;

    for (const r of rows) {
      const count = Number(r.cnt);
      byNamespace[r.namespace] = count;
      total += count;
      if (r.max_updated && (!lastRebuiltAt || Number(r.max_updated) > lastRebuiltAt)) {
        lastRebuiltAt = Number(r.max_updated);
      }
    }

    return {
      totalDocuments: total,
      byNamespace,
      ...(lastRebuiltAt ? { lastRebuiltAt } : {})
    };
  }

  #findMatchingEntities(
    projectId: string,
    branchId: string,
    term: string
  ): Array<{ entityId: string; isAlias: boolean }> {
    const matches: Array<{ entityId: string; isAlias: boolean }> = [];
    const termLower = term.toLowerCase();

    // Direct name match on entities
    const directRows = this.#db.prepare(`
      SELECT e.id, i.display_name
      FROM entities e
      JOIN entity_identity_events i ON i.entity_id = e.id
      WHERE e.project_id = ? AND e.branch_id = ?
    `).all(projectId, branchId) as Array<{ id: string; display_name: string }>;

    for (const row of directRows) {
      if (row.display_name.toLowerCase() === termLower) {
        matches.push({ entityId: row.id, isAlias: false });
      }
    }

    // Alias match
    const aliasRows = this.#db.prepare(`
      SELECT a.entity_id, a.alias
      FROM entity_aliases a
      JOIN entities e ON a.entity_id = e.id
      WHERE e.project_id = ? AND e.branch_id = ?
    `).all(projectId, branchId) as Array<{ entity_id: string; alias: string }>;

    for (const row of aliasRows) {
      if (row.alias.toLowerCase() === termLower) {
        if (!matches.some((m) => m.entityId === row.entity_id)) {
          matches.push({ entityId: row.entity_id, isAlias: true });
        }
      }
    }

    return matches;
  }

  #findDocsByEntityId(projectId: string, branchId: string, entityId: string): NarrativeSearchDocument[] {
    const pattern = `%"${entityId}"%`;
    const rows = this.#db.prepare(`
      SELECT * FROM narrative_search_documents
      WHERE project_id = ? AND branch_id = ? AND entity_ids_json LIKE ?
    `).all(projectId, branchId, pattern) as Array<Record<string, unknown>>;

    return rows.map((r) => this.#mapDocument(r));
  }

  #createActiveRevisionResolver(
    projectId: string,
    branchId: string
  ): (namespace: "DESIGN" | "PLAN" | "CANON") => string | null {
    const cache: Partial<Record<"DESIGN" | "PLAN" | "CANON", string | null>> = {};
    return (namespace) => {
      if (namespace in cache) {
        return cache[namespace] ?? null;
      }
      let activeId: string | null = null;
      if (namespace === "DESIGN") {
        const active = this.#db.prepare(`
          SELECT id FROM design_revisions WHERE project_id = ? AND branch_id = ? ORDER BY revision_number DESC LIMIT 1
        `).get(projectId, branchId) as { id: string } | undefined;
        activeId = active?.id ?? null;
      } else if (namespace === "PLAN") {
        const active = this.#db.prepare(`
          SELECT id FROM plan_revisions WHERE project_id = ? AND branch_id = ? ORDER BY revision_number DESC LIMIT 1
        `).get(projectId, branchId) as { id: string } | undefined;
        activeId = active?.id ?? null;
      } else if (namespace === "CANON") {
        const active = this.#db.prepare(`
          SELECT active_revision_id FROM active_narrative_revisions WHERE project_id = ? AND branch_id = ?
        `).get(projectId, branchId) as { active_revision_id: string } | undefined;
        activeId = active?.active_revision_id ?? null;
      }
      cache[namespace] = activeId;
      return activeId;
    };
  }

  #isDocumentStale(
    doc: NarrativeSearchDocument,
    getActiveRevisionId: (namespace: "DESIGN" | "PLAN" | "CANON") => string | null
  ): boolean {
    if (!doc.revisionId) return false;
    // Check if doc belongs to a superseded revision
    if (doc.namespace === "DESIGN" || doc.namespace === "PLAN" || doc.namespace === "CANON") {
      const activeId = getActiveRevisionId(doc.namespace);
      return activeId !== null ? activeId !== doc.revisionId : false;
    }
    return false;
  }

  #mapDocument(row: Record<string, unknown>): NarrativeSearchDocument {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      namespace: String(row.namespace) as SearchNamespace,
      authorityId: String(row.authority_id),
      revisionId: row.revision_id ? String(row.revision_id) : null,
      chapterId: row.chapter_id ? String(row.chapter_id) : null,
      orderKey: row.order_key != null ? Number(row.order_key) : null,
      entityIds: JSON.parse(String(row.entity_ids_json ?? "[]")),
      arcIds: JSON.parse(String(row.arc_ids_json ?? "[]")),
      plotIds: JSON.parse(String(row.plot_ids_json ?? "[]")),
      evidenceAnchorIds: JSON.parse(String(row.evidence_anchor_ids_json ?? "[]")),
      visibilityMetadata: row.visibility_metadata_json ? JSON.parse(String(row.visibility_metadata_json)) : null,
      contentHash: String(row.content_hash),
      title: String(row.title),
      summary: String(row.summary),
      body: String(row.body),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }
}
