import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { computeWorkingTextHash } from "@narrative-os/contracts";
import type {
  ChapterBeatCard,
  ChapterBeatCardStatus,
  ChapterConsolidationResult,
  ChapterDigestRecord,
  ChapterLifecycleState,
  ChapterOpenLoopItem,
  ChapterParagraphChunk,
  CommitCanonConsolidationInput,
  CommitChapterConsolidationInput,
  DecideWikiProposalInput,
  ListTemporalWikiQuery,
  ListWikiThreadPagesQuery,
  NarrativeStatePatch,
  OpenLoopOverrideEventRecord,
  OpenLoopOverrideRecord,
  OpenLoopOverrideStatus,
  ProjectBranch,
  SaveChapterBeatCardInput,
  SaveChapterDigestInput,
  SaveChapterParagraphChunkInput,
  TemporalWikiEntry,
  UpsertTemporalWikiEntryInput,
  UpsertWikiProgressionInput,
  UpsertWikiProposalInput,
  UpsertWikiThreadPageInput,
  WikiAuthorityTier,
  WikiBacklinkRef,
  WikiCategory,
  WikiCompilerLens,
  WikiEntityProposal,
  WikiProgressionEntry,
  WikiProposalEntityKind,
  WikiProposalEvidenceStatus,
  WikiProposalSignificance,
  WikiProposalStatus,
  WikiThreadCitation,
  WikiThreadOrigin,
  WikiThreadPage,
  WikiVisibility
} from "@narrative-os/contracts";

const WIKILINK_REGEX = /\[\[([^[\]|#\\]+?)(?:#[^[\]|\\]+)?(?:\|([^[\]]+?))?\]\]/g;

export function extractWikiOutboundLinks(markdown: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (const match of markdown.matchAll(WIKILINK_REGEX)) {
    const rawTarget = (match[1] ?? "").trim();
    if (!rawTarget || seen.has(rawTarget)) continue;
    seen.add(rawTarget);
    links.push(rawTarget);
  }
  return links;
}

export function deriveWikiSummaryL0(title: string, markdown: string, explicitSummary?: string): string {
  const trimmed = (explicitSummary ?? "").trim();
  if (trimmed) return trimmed;
  const plain = markdown
    .replace(/\[\[([^[\]|#\\]+?)(?:#[^[\]|\\]+)?(?:\|([^[\]]+?))?\]\]/g, (_m, target, alias) => String(alias ?? target ?? ""))
    .replace(/[#>*_`~\-\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return title;
  return plain.length <= 96 ? plain : `${plain.slice(0, 93).trim()}...`;
}

export interface TemporalWikiEntryLite {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly category: WikiCategory;
  readonly title: string;
  readonly aliases: readonly string[];
  readonly summaryL0: string;
  readonly visibility: WikiVisibility;
  readonly revealChapterOrder?: number | undefined;
  readonly safeSummaryPrompt?: string | undefined;
  readonly authorityTier: WikiAuthorityTier;
  readonly linkedDesignArtifactId?: string | undefined;
  readonly entityId?: string | undefined;
  readonly outboundLinks: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ChapterParagraphChunkMeta {
  readonly chapterId: string;
  readonly authorityTier: WikiAuthorityTier;
  readonly contentHash: string;
  readonly chunkCount: number;
}

export class SqliteTemporalWikiStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  #inTransaction<T>(fn: () => T): T {
    if (this.#db.isTransaction) {
      return fn();
    }
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // preserve original error
      }
      throw error;
    }
  }

  upsertEntry(input: UpsertTemporalWikiEntryInput): TemporalWikiEntry {
    return this.#inTransaction(() => {
      const now = Date.now();
      const id = input.id?.trim() || randomUUID();
      const existing = this.#db
        .prepare("SELECT created_at FROM temporal_wiki_entries WHERE id = ?")
        .get(id) as { created_at: number } | undefined;

      const createdAt = existing ? Number(existing.created_at) : now;
      const aliases = Array.from(
        new Set((input.aliases ?? []).map((item) => item.trim()).filter(Boolean))
      );
      const summaryL0 = deriveWikiSummaryL0(input.title, input.contentMarkdown, input.summaryL0);
      const visibility: WikiVisibility = input.visibility ?? "PUBLIC";
      const authorityTier: WikiAuthorityTier = input.authorityTier ?? "CANON";
      const outboundLinks = extractWikiOutboundLinks(input.contentMarkdown);

      this.#db
        .prepare(`
        INSERT INTO temporal_wiki_entries (
          id, project_id, branch_id, category, title, aliases_json,
          summary_l0, content_markdown, visibility, reveal_chapter_order,
          safe_summary_prompt, authority_tier, linked_design_artifact_id,
          entity_id, outbound_links_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          category = excluded.category,
          title = excluded.title,
          aliases_json = excluded.aliases_json,
          summary_l0 = excluded.summary_l0,
          content_markdown = excluded.content_markdown,
          visibility = excluded.visibility,
          reveal_chapter_order = excluded.reveal_chapter_order,
          safe_summary_prompt = excluded.safe_summary_prompt,
          authority_tier = excluded.authority_tier,
          linked_design_artifact_id = COALESCE(excluded.linked_design_artifact_id, temporal_wiki_entries.linked_design_artifact_id),
          entity_id = COALESCE(excluded.entity_id, temporal_wiki_entries.entity_id),
          outbound_links_json = excluded.outbound_links_json,
          updated_at = excluded.updated_at
      `)
        .run(
          id,
          input.projectId,
          input.branchId,
          input.category,
          input.title.trim(),
          JSON.stringify(aliases),
          summaryL0,
          input.contentMarkdown,
          visibility,
          input.revealChapterOrder ?? null,
          input.safeSummaryPrompt ?? null,
          authorityTier,
          input.linkedDesignArtifactId ?? null,
          input.entityId ?? null,
          JSON.stringify(outboundLinks),
          createdAt,
          now
        );

      if (input.progressions && input.progressions.length > 0) {
        const scope: ProjectBranch = { projectId: input.projectId, branchId: input.branchId };
        for (const prog of input.progressions) {
          this.appendProgression(id, scope, prog);
        }
      }

      const saved = this.getEntry(id);
      if (!saved) {
        throw new Error(`Failed to read back TemporalWikiEntry ${id}`);
      }
      return saved;
    });
  }

  hasAnyEntries(scope: ProjectBranch): boolean {
    const row = this.#db
      .prepare("SELECT 1 AS found FROM temporal_wiki_entries WHERE project_id = ? AND branch_id = ? LIMIT 1")
      .get(scope.projectId, scope.branchId) as { found?: number } | undefined;
    return Boolean(row?.found);
  }

  getEntry(entryId: string): TemporalWikiEntry | null {
    const row = this.#db
      .prepare("SELECT * FROM temporal_wiki_entries WHERE id = ?")
      .get(entryId) as Record<string, unknown> | undefined;
    if (!row) return null;

    const projectId = String(row.project_id);
    const branchId = String(row.branch_id);

    const progRows = this.#db
      .prepare(`
        SELECT * FROM temporal_wiki_progressions
        WHERE project_id = ? AND branch_id = ? AND entry_id = ?
        ORDER BY chapter_order ASC, authority_tier ASC, updated_at ASC
      `)
      .all(projectId, branchId, entryId) as Array<Record<string, unknown>>;
    const progressions = progRows.map((progRow) => this.#mapProgressionRow(progRow));

    const backlinks: WikiBacklinkRef[] = [];
    const normalizeKey = (value: string) => value.trim().toLowerCase();
    const targetKeys = new Set<string>();
    for (const k of [String(row.title), ...this.#parseStringArray(row.aliases_json)]) {
      const nk = normalizeKey(k);
      if (nk) targetKeys.add(nk);
    }

    if (targetKeys.size > 0) {
      const sourceRows = this.#db
        .prepare(`
          SELECT id, title, outbound_links_json
          FROM temporal_wiki_entries
          WHERE project_id = ? AND branch_id = ? AND id != ?
            AND outbound_links_json IS NOT NULL
            AND outbound_links_json != '[]'
            AND outbound_links_json != ''
        `)
        .all(projectId, branchId, entryId) as Array<Record<string, unknown>>;

      for (const source of sourceRows) {
        const sourceId = String(source.id);
        const sourceTitle = String(source.title);
        const links = this.#parseStringArray(source.outbound_links_json);
        for (const linkText of links) {
          if (!targetKeys.has(normalizeKey(linkText))) continue;
          if (!backlinks.some((b) => b.sourceType === "WIKI" && b.sourceId === sourceId && b.linkText === linkText)) {
            backlinks.push({
              sourceType: "WIKI",
              sourceId,
              sourceTitle,
              linkText
            });
          }
        }
      }
    }

    const digestRows = this.#db
      .prepare(`
        SELECT chapter_id, chapter_order, chapter_title, mentioned_wiki_ids_json
        FROM chapter_digest_overlays
        WHERE project_id = ? AND branch_id = ? AND INSTR(mentioned_wiki_ids_json, ?) > 0
        ORDER BY chapter_order ASC
      `)
      .all(projectId, branchId, entryId) as Array<Record<string, unknown>>;

    for (const digest of digestRows) {
      const mentioned = this.#parseStringArray(digest.mentioned_wiki_ids_json);
      if (!mentioned.includes(entryId)) continue;
      const chapterId = String(digest.chapter_id);
      if (!backlinks.some((b) => b.sourceType === "CHAPTER" && b.sourceId === chapterId)) {
        const chapterTitle = String(digest.chapter_title);
        backlinks.push({
          sourceType: "CHAPTER",
          sourceId: chapterId,
          sourceTitle: chapterTitle,
          chapterOrder: Number(digest.chapter_order),
          linkText: chapterTitle
        });
      }
    }

    return this.#mapEntryRow(row, progressions, backlinks);
  }

  listEntriesLite(query: ListTemporalWikiQuery): readonly TemporalWikiEntryLite[] {
    const includeDraft = query.includeDraftOverlay ?? true;
    const clauses: string[] = ["project_id = ?", "branch_id = ?"];
    const params: Array<string | number> = [query.projectId, query.branchId];

    if (query.category) {
      clauses.push("category = ?");
      params.push(query.category);
    }
    if (query.authorityTier) {
      clauses.push("authority_tier = ?");
      params.push(query.authorityTier);
    } else if (!includeDraft) {
      clauses.push("authority_tier = 'CANON'");
    }

    const rows = this.#db
      .prepare(`
        SELECT id, project_id, branch_id, category, title, aliases_json,
               summary_l0, visibility, reveal_chapter_order, safe_summary_prompt,
               authority_tier, linked_design_artifact_id, entity_id,
               outbound_links_json, created_at, updated_at
        FROM temporal_wiki_entries
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, title ASC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    const entries: TemporalWikiEntryLite[] = rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      category: String(row.category) as WikiCategory,
      title: String(row.title),
      aliases: this.#parseStringArray(row.aliases_json),
      summaryL0: String(row.summary_l0),
      visibility: String(row.visibility) as WikiVisibility,
      ...(row.reveal_chapter_order !== null && row.reveal_chapter_order !== undefined
        ? { revealChapterOrder: Number(row.reveal_chapter_order) }
        : {}),
      ...(row.safe_summary_prompt ? { safeSummaryPrompt: String(row.safe_summary_prompt) } : {}),
      authorityTier: String(row.authority_tier) as WikiAuthorityTier,
      ...(row.linked_design_artifact_id
        ? { linkedDesignArtifactId: String(row.linked_design_artifact_id) }
        : {}),
      ...(row.entity_id ? { entityId: String(row.entity_id) } : {}),
      outboundLinks: this.#parseStringArray(row.outbound_links_json),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    }));

    const search = query.searchText?.trim().toLowerCase() ?? "";
    if (!search) return entries;
    return entries.filter((entry) => {
      return (
        entry.title.toLowerCase().includes(search) ||
        entry.aliases.some((alias) => alias.toLowerCase().includes(search)) ||
        entry.summaryL0.toLowerCase().includes(search)
      );
    });
  }

  listEntries(query: ListTemporalWikiQuery): readonly TemporalWikiEntry[] {
    const includeDraft = query.includeDraftOverlay ?? true;
    const clauses: string[] = ["project_id = ?", "branch_id = ?"];
    const params: Array<string | number> = [query.projectId, query.branchId];

    if (query.category) {
      clauses.push("category = ?");
      params.push(query.category);
    }
    if (query.authorityTier) {
      clauses.push("authority_tier = ?");
      params.push(query.authorityTier);
    } else if (!includeDraft) {
      clauses.push("authority_tier = 'CANON'");
    }

    const rows = this.#db
      .prepare(`
        SELECT * FROM temporal_wiki_entries
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, title ASC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    const progClauses = ["project_id = ?", "branch_id = ?"];
    if (!includeDraft) {
      progClauses.push("authority_tier = 'CANON'");
    }
    const progRows = this.#db
      .prepare(`
        SELECT * FROM temporal_wiki_progressions
        WHERE ${progClauses.join(" AND ")}
        ORDER BY chapter_order ASC, authority_tier ASC, updated_at ASC
      `)
      .all(query.projectId, query.branchId) as Array<Record<string, unknown>>;

    const progressionsByEntry = new Map<string, WikiProgressionEntry[]>();
    for (const progRow of progRows) {
      const mapped = this.#mapProgressionRow(progRow);
      const bucket = progressionsByEntry.get(mapped.entryId) ?? [];
      bucket.push(mapped);
      progressionsByEntry.set(mapped.entryId, bucket);
    }

    // Build all scope rows first for accurate backlinks even when filtered by category/searchText
    const scopeClauses = ["project_id = ?", "branch_id = ?"];
    if (!includeDraft) {
      scopeClauses.push("authority_tier = 'CANON'");
    }
    const scopeRows = this.#db
      .prepare(`
        SELECT id, title, aliases_json, outbound_links_json, visibility, reveal_chapter_order
        FROM temporal_wiki_entries
        WHERE ${scopeClauses.join(" AND ")}
      `)
      .all(query.projectId, query.branchId) as Array<Record<string, unknown>>;

    const revealSpoilers = query.revealSpoilers ?? true;
    const boundaryOrder = query.boundaryChapterOrder;
    const visibleScopeRows = scopeRows.filter((item) => {
      if (revealSpoilers || boundaryOrder === undefined) return true;
      if (String(item.visibility ?? "PUBLIC") !== "SPOILER_HIDDEN") return true;
      const rev = item.reveal_chapter_order === null || item.reveal_chapter_order === undefined
        ? undefined
        : Number(item.reveal_chapter_order);
      return rev !== undefined && rev <= boundaryOrder;
    });

    const digestRows = this.#db
      .prepare(`
        SELECT chapter_id, chapter_order, chapter_title, authority_tier, mentioned_wiki_ids_json
        FROM chapter_digest_overlays
        WHERE project_id = ? AND branch_id = ?
        ORDER BY chapter_order ASC
      `)
      .all(query.projectId, query.branchId) as Array<Record<string, unknown>>;

    const backlinksById = new Map<string, WikiBacklinkRef[]>();
    const normalizeKey = (value: string) => value.trim().toLowerCase();
    const keyToTargetIds = new Map<string, string[]>();
    for (const item of scopeRows) {
      const itemId = String(item.id);
      const keys = [String(item.title), ...this.#parseStringArray(item.aliases_json)];
      for (const k of keys) {
        const nk = normalizeKey(k);
        if (!nk) continue;
        const list = keyToTargetIds.get(nk) ?? [];
        if (!list.includes(itemId)) list.push(itemId);
        keyToTargetIds.set(nk, list);
      }
    }

    for (const source of visibleScopeRows) {
      const sourceId = String(source.id);
      const sourceTitle = String(source.title);
      const links = this.#parseStringArray(source.outbound_links_json);
      for (const linkText of links) {
        const targetIds = keyToTargetIds.get(normalizeKey(linkText)) ?? [];
        for (const targetId of targetIds) {
          if (targetId === sourceId) continue;
          const bucket = backlinksById.get(targetId) ?? [];
          if (!bucket.some((b) => b.sourceType === "WIKI" && b.sourceId === sourceId && b.linkText === linkText)) {
            bucket.push({
              sourceType: "WIKI",
              sourceId,
              sourceTitle,
              linkText
            });
            backlinksById.set(targetId, bucket);
          }
        }
      }
    }

    for (const digest of digestRows) {
      if (!includeDraft && String(digest.authority_tier) !== "CANON") continue;
      const chapterId = String(digest.chapter_id);
      const chapterTitle = String(digest.chapter_title);
      const chapterOrder = Number(digest.chapter_order);
      if (boundaryOrder !== undefined && chapterOrder > boundaryOrder) continue;
      const mentioned = this.#parseStringArray(digest.mentioned_wiki_ids_json);
      for (const targetId of mentioned) {
        const bucket = backlinksById.get(targetId) ?? [];
        if (!bucket.some((b) => b.sourceType === "CHAPTER" && b.sourceId === chapterId)) {
          bucket.push({
            sourceType: "CHAPTER",
            sourceId: chapterId,
            sourceTitle: chapterTitle,
            chapterOrder,
            linkText: chapterTitle
          });
          backlinksById.set(targetId, bucket);
        }
      }
    }

    const search = query.searchText?.trim().toLowerCase() ?? "";
    const entries = rows.map((row) => {
      const entryId = String(row.id);
      return this.#mapEntryRow(
        row,
        progressionsByEntry.get(entryId) ?? [],
        backlinksById.get(entryId) ?? []
      );
    });

    if (!search) return entries;
    return entries.filter((entry) => {
      return (
        entry.title.toLowerCase().includes(search) ||
        entry.aliases.some((alias) => alias.toLowerCase().includes(search)) ||
        entry.summaryL0.toLowerCase().includes(search) ||
        entry.contentMarkdown.toLowerCase().includes(search)
      );
    });
  }

  deleteEntry(entryId: string): void {
    this.#db.prepare("DELETE FROM temporal_wiki_entries WHERE id = ?").run(entryId);
  }

  #verifyAcceptedCanonSource(
    scope: ProjectBranch,
    chapterId: string,
    opts?: {
      expectedRevisionId?: string | undefined;
      expectedSourceHash?: string | undefined;
      expectedChapterOrder?: number | undefined;
      evidenceQuote?: string | undefined;
      requireSourceHash?: boolean | undefined;
      requireEvidenceQuote?: boolean | undefined;
    }
  ): { revisionId: string; content: string; contentHash: string; chapterOrder: number } {
    const headRow = this.#db
      .prepare(`
        SELECT sr.id, sr.content, sr.content_hash, pc.narrative_order
        FROM accepted_source_heads h
        JOIN source_revisions sr ON sr.id = h.source_revision_id
        JOIN source_revision_events sre ON sre.event_id = h.accepted_event_id AND sre.state = 'ACCEPTED'
        JOIN project_chapters pc
          ON pc.project_id = h.project_id AND pc.branch_id = h.branch_id AND pc.chapter_id = h.chapter_id
        WHERE h.project_id = ? AND h.branch_id = ? AND h.chapter_id = ?
      `)
      .get(scope.projectId, scope.branchId, chapterId) as
      | { id: string; content: string; content_hash: string; narrative_order: number }
      | undefined;

    if (!headRow) {
      throw new Error(`CANON_SOURCE_REQUIRED: chapter '${chapterId}' has no accepted source head for CANON progression.`);
    }
    const actualHash = computeWorkingTextHash(headRow.content);
    if (headRow.content_hash !== actualHash) {
      throw new Error(`STALE_CANON_SOURCE: accepted source revision content hash mismatch for '${chapterId}'.`);
    }
    if (opts?.expectedRevisionId && headRow.id !== opts.expectedRevisionId) {
      throw new Error(`STALE_CANON_SOURCE: accepted source revision '${opts.expectedRevisionId}' is no longer current.`);
    }
    const catalogOrder = Number(headRow.narrative_order);
    if (opts?.expectedChapterOrder !== undefined && opts.expectedChapterOrder !== catalogOrder) {
      throw new Error(
        `INVALID_CANON_CHAPTER_ORDER: progression chapterOrder #${opts.expectedChapterOrder} does not match catalog order #${catalogOrder}.`
      );
    }
    if (opts?.requireSourceHash && !opts.expectedSourceHash?.trim()) {
      throw new Error(`STALE_CANON_SOURCE: CANON progression requires an explicit sourceHash matching accepted source.`);
    }
    if (opts?.expectedSourceHash !== undefined && opts.expectedSourceHash !== actualHash) {
      throw new Error(`STALE_CANON_SOURCE: progression sourceHash does not match accepted source head.`);
    }
    if (opts?.requireEvidenceQuote) {
      const normalizedQuote = (opts.evidenceQuote ?? "").replace(/\r\n/g, "\n").trim();
      const normalizedBody = headRow.content.replace(/\r\n/g, "\n");
      if (!normalizedQuote || !normalizedBody.includes(normalizedQuote)) {
        throw new Error(
          `CANON_PROGRESSION_EVIDENCE_MISMATCH: CANON progression evidenceQuote must be a verbatim substring of accepted chapter text.`
        );
      }
    }
    return { revisionId: headRow.id, content: headRow.content, contentHash: actualHash, chapterOrder: catalogOrder };
  }

  appendProgression(
    entryId: string,
    scope: ProjectBranch,
    input: UpsertWikiProgressionInput
  ): WikiProgressionEntry {
    const now = Date.now();
    const authorityTier: WikiAuthorityTier = input.authorityTier ?? "DRAFT";
    const id = input.id?.trim() || randomUUID();

    if (authorityTier === "CANON") {
      const targetEntry = this.#db
        .prepare("SELECT id, project_id, branch_id, authority_tier FROM temporal_wiki_entries WHERE id = ?")
        .get(entryId) as { id: string; project_id: string; branch_id: string; authority_tier: string } | undefined;
      if (
        !targetEntry ||
        targetEntry.project_id !== scope.projectId ||
        targetEntry.branch_id !== scope.branchId ||
        targetEntry.authority_tier !== "CANON"
      ) {
        throw new Error(`CANON_PROGRESSION_INVALID_TARGET: entry '${entryId}' is not a CANON entry in scope.`);
      }
      this.#verifyAcceptedCanonSource(scope, input.chapterId, {
        expectedSourceHash: input.sourceHash,
        expectedChapterOrder: input.chapterOrder,
        evidenceQuote: input.evidenceQuote,
        requireSourceHash: true,
        requireEvidenceQuote: true
      });
    }

    const origin = input.origin ?? "AUTHOR";

    this.#db
      .prepare(`
        INSERT INTO temporal_wiki_progressions (
          id, entry_id, project_id, branch_id, chapter_id, chapter_order,
          authority_tier, summary, evidence_quote, source_hash, origin, provenance_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VERIFIED', ?, ?)
        ON CONFLICT(entry_id, chapter_id, authority_tier) DO UPDATE SET
          chapter_order = excluded.chapter_order,
          summary = excluded.summary,
          evidence_quote = COALESCE(excluded.evidence_quote, temporal_wiki_progressions.evidence_quote),
          source_hash = COALESCE(excluded.source_hash, temporal_wiki_progressions.source_hash),
          origin = excluded.origin,
          provenance_status = 'VERIFIED',
          updated_at = excluded.updated_at
        WHERE temporal_wiki_progressions.origin != 'AUTHOR' OR excluded.origin = 'AUTHOR'
      `)
      .run(
        id,
        entryId,
        scope.projectId,
        scope.branchId,
        input.chapterId,
        input.chapterOrder,
        authorityTier,
        input.summary.trim(),
        input.evidenceQuote ?? null,
        input.sourceHash ?? null,
        origin,
        now,
        now
      );

    const row = this.#db
      .prepare(`
        SELECT * FROM temporal_wiki_progressions
        WHERE entry_id = ? AND chapter_id = ? AND authority_tier = ?
      `)
      .get(entryId, input.chapterId, authorityTier) as Record<string, unknown> | undefined;

    if (!row) {
      throw new Error(`Failed to persist progression for wiki entry ${entryId}`);
    }
    return this.#mapProgressionRow(row);
  }

  promoteProgressionsToCanon(scope: ProjectBranch, chapterId: string): number {
    const now = Date.now();
    const draftRows = this.#db
      .prepare(`
        SELECT * FROM temporal_wiki_progressions
        WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = 'DRAFT'
      `)
      .all(scope.projectId, scope.branchId, chapterId) as Array<Record<string, unknown>>;

    let promoted = 0;
    for (const draftRow of draftRows) {
      const entryId = String(draftRow.entry_id);
      this.#db
        .prepare(`
          INSERT INTO temporal_wiki_progressions (
            id, entry_id, project_id, branch_id, chapter_id, chapter_order,
            authority_tier, summary, evidence_quote, source_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'CANON', ?, ?, ?, ?, ?)
          ON CONFLICT(entry_id, chapter_id, authority_tier) DO UPDATE SET
            chapter_order = excluded.chapter_order,
            summary = excluded.summary,
            evidence_quote = excluded.evidence_quote,
            source_hash = excluded.source_hash,
            updated_at = excluded.updated_at
        `)
        .run(
          randomUUID(),
          entryId,
          scope.projectId,
          scope.branchId,
          chapterId,
          Number(draftRow.chapter_order),
          String(draftRow.summary),
          draftRow.evidence_quote ? String(draftRow.evidence_quote) : null,
          draftRow.source_hash ? String(draftRow.source_hash) : null,
          Number(draftRow.created_at),
          now
        );
      promoted += 1;
    }
    if (promoted > 0) {
      this.#db
        .prepare(`
          DELETE FROM temporal_wiki_progressions
          WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = 'DRAFT'
        `)
        .run(scope.projectId, scope.branchId, chapterId);
    }
    return promoted;
  }

  saveChapterDigest(input: SaveChapterDigestInput): ChapterDigestRecord {
    const now = Date.now();
    const existing = this.getChapterDigest(
      { projectId: input.projectId, branchId: input.branchId },
      input.chapterId,
      input.authorityTier
    );
    const manualOverrides =
      input.manualStateOverrides !== undefined
        ? input.manualStateOverrides
        : existing?.manualStateOverrides ?? [];

    this.#db
      .prepare(`
        INSERT INTO chapter_digest_overlays (
          project_id, branch_id, chapter_id, authority_tier,
          chapter_order, chapter_title, lifecycle_state,
          summary_l0, digest_l1, cliffhanger,
          open_loops_json, open_loop_items_json,
          resolved_loops_json, resolved_loop_ids_json,
          state_patches_json, manual_state_overrides_json,
          mentioned_wiki_ids_json, content_hash, revision_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, branch_id, chapter_id, authority_tier) DO UPDATE SET
          chapter_order = excluded.chapter_order,
          chapter_title = excluded.chapter_title,
          lifecycle_state = excluded.lifecycle_state,
          summary_l0 = excluded.summary_l0,
          digest_l1 = excluded.digest_l1,
          cliffhanger = excluded.cliffhanger,
          open_loops_json = excluded.open_loops_json,
          open_loop_items_json = excluded.open_loop_items_json,
          resolved_loops_json = excluded.resolved_loops_json,
          resolved_loop_ids_json = excluded.resolved_loop_ids_json,
          state_patches_json = excluded.state_patches_json,
          manual_state_overrides_json = excluded.manual_state_overrides_json,
          mentioned_wiki_ids_json = excluded.mentioned_wiki_ids_json,
          content_hash = excluded.content_hash,
          revision_id = COALESCE(excluded.revision_id, chapter_digest_overlays.revision_id),
          updated_at = excluded.updated_at
      `)
      .run(
        input.projectId,
        input.branchId,
        input.chapterId,
        input.authorityTier,
        input.chapterOrder,
        input.chapterTitle,
        input.lifecycleState,
        input.summaryL0.trim(),
        input.digestL1.trim(),
        input.cliffhanger ?? null,
        JSON.stringify(input.openLoops ?? []),
        JSON.stringify(input.openLoopItems ?? []),
        JSON.stringify(input.resolvedLoops ?? []),
        JSON.stringify(input.resolvedLoopIds ?? []),
        JSON.stringify(input.statePatches ?? []),
        JSON.stringify(manualOverrides),
        JSON.stringify(input.mentionedWikiIds ?? []),
        input.contentHash,
        input.revisionId ?? null,
        now
      );

    const saved = this.getChapterDigest(
      { projectId: input.projectId, branchId: input.branchId },
      input.chapterId,
      input.authorityTier
    );
    if (!saved) {
      throw new Error(`Failed to read back ChapterDigest ${input.chapterId} (${input.authorityTier})`);
    }
    return saved;
  }

  saveManualStateOverrides(
    scope: ProjectBranch,
    chapterId: string,
    patches: readonly NarrativeStatePatch[],
    fallbackOrder?: number,
    fallbackTitle?: string,
    manualResolvedLoopIds?: readonly string[]
  ): ChapterDigestRecord {
    const existing = this.getChapterDigest(scope, chapterId);
    const normalized = patches.map((p) => ({
      ...p,
      source: "MANUAL" as const
    }));
    const mergedResolvedLoopIds = Array.from(
      new Set([
        ...(existing?.resolvedLoopIds ?? []),
        ...(manualResolvedLoopIds ?? []).map((id) => id.trim()).filter(Boolean)
      ])
    );
    if (existing) {
      return this.saveChapterDigest({
        projectId: existing.projectId,
        branchId: existing.branchId,
        chapterId: existing.chapterId,
        chapterOrder: existing.chapterOrder,
        chapterTitle: existing.chapterTitle,
        authorityTier: existing.authorityTier,
        lifecycleState: existing.lifecycleState,
        summaryL0: existing.summaryL0,
        digestL1: existing.digestL1,
        ...(existing.cliffhanger ? { cliffhanger: existing.cliffhanger } : {}),
        openLoops: existing.openLoops,
        ...(existing.openLoopItems ? { openLoopItems: existing.openLoopItems } : {}),
        resolvedLoops: existing.resolvedLoops,
        ...(mergedResolvedLoopIds.length > 0 ? { resolvedLoopIds: mergedResolvedLoopIds } : {}),
        ...(existing.statePatches ? { statePatches: existing.statePatches } : {}),
        manualStateOverrides: normalized,
        mentionedWikiIds: existing.mentionedWikiIds,
        contentHash: existing.contentHash,
        ...(existing.revisionId ? { revisionId: existing.revisionId } : {})
      });
    }
    return this.saveChapterDigest({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId,
      chapterOrder: fallbackOrder ?? 1,
      chapterTitle: fallbackTitle ?? `第${fallbackOrder ?? 1}章`,
      authorityTier: "DRAFT",
      lifecycleState: "DRAFTING",
      summaryL0: `${fallbackTitle ?? `第${fallbackOrder ?? 1}章`}（人工状态标注）`,
      digestL1: `${fallbackTitle ?? `第${fallbackOrder ?? 1}章`} 包含作者手工校准的硬状态快照。`,
      openLoops: [],
      resolvedLoops: [],
      ...(mergedResolvedLoopIds.length > 0 ? { resolvedLoopIds: mergedResolvedLoopIds } : {}),
      manualStateOverrides: normalized,
      mentionedWikiIds: [],
      contentHash: ""
    });
  }

  replaceChapterParagraphChunks(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier: WikiAuthorityTier,
    chapterOrder: number,
    chapterTitle: string,
    contentHash: string,
    chunks: readonly SaveChapterParagraphChunkInput[]
  ): void {
    this.#inTransaction(() => {
      const now = Date.now();
      this.#db
        .prepare(`
          DELETE FROM chapter_paragraph_chunks
          WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?
        `)
        .run(scope.projectId, scope.branchId, chapterId, authorityTier);

      const insert = this.#db.prepare(`
        INSERT INTO chapter_paragraph_chunks (
          project_id, branch_id, chapter_id, authority_tier,
          chapter_order, chapter_title, paragraph_index,
          content_hash, text, entity_ids_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const chunk of chunks) {
        insert.run(
          scope.projectId,
          scope.branchId,
          chapterId,
          authorityTier,
          chapterOrder,
          chapterTitle,
          chunk.paragraphIndex,
          contentHash,
          chunk.text,
          JSON.stringify(chunk.entityIds ?? []),
          now
        );
      }
    });
  }

  getChapterParagraphChunkMeta(
    scope: ProjectBranch,
    chapterId: string,
    authorityTier: WikiAuthorityTier
  ): { readonly contentHash: string; readonly chunkCount: number } | null {
    const row = this.#db
      .prepare(`
        SELECT MAX(content_hash) AS content_hash, COUNT(*) AS chunk_count
        FROM chapter_paragraph_chunks
        WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?
      `)
      .get(scope.projectId, scope.branchId, chapterId, authorityTier) as
      | { content_hash?: string | null; chunk_count?: number }
      | undefined;
    const chunkCount = Number(row?.chunk_count ?? 0);
    if (chunkCount <= 0) return null;
    return {
      contentHash: String(row?.content_hash ?? ""),
      chunkCount
    };
  }

  listChapterParagraphChunkMeta(scope: ProjectBranch): readonly ChapterParagraphChunkMeta[] {
    const rows = this.#db
      .prepare(`
        SELECT chapter_id, authority_tier, MAX(content_hash) AS content_hash, COUNT(*) AS chunk_count
        FROM chapter_paragraph_chunks
        WHERE project_id = ? AND branch_id = ?
        GROUP BY chapter_id, authority_tier
      `)
      .all(scope.projectId, scope.branchId) as Array<{
      chapter_id: string;
      authority_tier: string;
      content_hash: string | null;
      chunk_count: number;
    }>;
    return rows.map((row) => ({
      chapterId: String(row.chapter_id),
      authorityTier: String(row.authority_tier) as WikiAuthorityTier,
      contentHash: String(row.content_hash ?? ""),
      chunkCount: Number(row.chunk_count)
    }));
  }

  listChapterParagraphChunks(
    scope: ProjectBranch,
    options?: {
      maxChapterOrder?: number | undefined;
      minChapterOrder?: number | undefined;
      includeDraftOverlay?: boolean | undefined;
    }
  ): readonly ChapterParagraphChunk[] {
    const includeDraft = options?.includeDraftOverlay !== false;
    const clauses: string[] = ["project_id = ?", "branch_id = ?"];
    const params: Array<string | number> = [scope.projectId, scope.branchId];
    if (!includeDraft) {
      clauses.push("authority_tier = 'CANON'");
    }
    if (options?.minChapterOrder !== undefined) {
      clauses.push("chapter_order >= ?");
      params.push(options.minChapterOrder);
    }
    if (options?.maxChapterOrder !== undefined) {
      clauses.push("chapter_order <= ?");
      params.push(options.maxChapterOrder);
    }

    const rows = this.#db
      .prepare(`
        SELECT * FROM chapter_paragraph_chunks
        WHERE ${clauses.join(" AND ")}
        ORDER BY chapter_order ASC, CASE authority_tier WHEN 'DRAFT' THEN 0 ELSE 1 END, paragraph_index ASC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    const workingHashByChapter = new Map<string, string>();
    if (includeDraft && rows.length > 0) {
      const draftChapterIds = Array.from(
        new Set(
          rows
            .filter((row) => String(row.authority_tier) === "DRAFT")
            .map((row) => String(row.chapter_id))
        )
      );
      if (draftChapterIds.length > 0) {
        const chunkSize = 400;
        for (let i = 0; i < draftChapterIds.length; i += chunkSize) {
          const slice = draftChapterIds.slice(i, i + chunkSize);
          const placeholders = slice.map(() => "?").join(", ");
          const draftRows = this.#db
            .prepare(
              `SELECT chapter_id, content FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id IN (${placeholders})`
            )
            .all(scope.projectId, scope.branchId, ...slice) as Array<{ chapter_id: string; content: string }>;
          for (const dr of draftRows) {
            workingHashByChapter.set(String(dr.chapter_id), computeWorkingTextHash(String(dr.content ?? "")));
          }
        }
      }
    }

    const activeRows = rows.filter((row) => {
      const cid = String(row.chapter_id);
      if (String(row.authority_tier) === "DRAFT") {
        const currentHash = workingHashByChapter.get(cid);
        if (currentHash !== undefined && String(row.content_hash ?? "") !== currentHash) {
          return false;
        }
      }
      return true;
    });

    // Deduplicate per chapterId: prefer DRAFT over CANON when includeDraftOverlay is true
    const chosenTierByChapter = new Map<string, string>();
    for (const row of activeRows) {
      const cid = String(row.chapter_id);
      if (!chosenTierByChapter.has(cid)) {
        chosenTierByChapter.set(cid, String(row.authority_tier));
      }
    }

    const results: ChapterParagraphChunk[] = [];
    for (const row of activeRows) {
      const cid = String(row.chapter_id);
      if (String(row.authority_tier) !== chosenTierByChapter.get(cid)) continue;
      results.push({
        projectId: String(row.project_id),
        branchId: String(row.branch_id),
        chapterId: cid,
        authorityTier: String(row.authority_tier) as WikiAuthorityTier,
        chapterOrder: Number(row.chapter_order),
        chapterTitle: String(row.chapter_title),
        paragraphIndex: Number(row.paragraph_index),
        contentHash: String(row.content_hash),
        text: String(row.text),
        entityIds: this.#parseStringArray(row.entity_ids_json),
        updatedAt: Number(row.updated_at)
      });
    }
    return results;
  }

  getChapterDigest(
    scope: ProjectBranch,
    chapterId: string,
    preferredTier?: WikiAuthorityTier
  ): ChapterDigestRecord | null {
    if (preferredTier) {
      const exact = this.#db
        .prepare(`
          SELECT * FROM chapter_digest_overlays
          WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?
        `)
        .get(scope.projectId, scope.branchId, chapterId, preferredTier) as Record<string, unknown> | undefined;
      return exact ? this.#mapDigestRow(exact) : null;
    }

    const row = this.#db
      .prepare(`
        SELECT * FROM chapter_digest_overlays
        WHERE project_id = ? AND branch_id = ? AND chapter_id = ?
        ORDER BY CASE authority_tier WHEN 'DRAFT' THEN 0 ELSE 1 END, updated_at DESC
        LIMIT 1
      `)
      .get(scope.projectId, scope.branchId, chapterId) as Record<string, unknown> | undefined;
    return row ? this.#mapDigestRow(row) : null;
  }

  listChapterDigests(
    scope: ProjectBranch,
    options?: { includeDraftOverlay?: boolean | undefined; authorityTier?: WikiAuthorityTier | undefined }
  ): readonly ChapterDigestRecord[] {
    const clauses: string[] = ["project_id = ?", "branch_id = ?"];
    const params: Array<string> = [scope.projectId, scope.branchId];
    if (options?.authorityTier) {
      clauses.push("authority_tier = ?");
      params.push(options.authorityTier);
    } else if (options?.includeDraftOverlay === false) {
      clauses.push("authority_tier = 'CANON'");
    }

    const rows = this.#db
      .prepare(`
        SELECT * FROM chapter_digest_overlays
        WHERE ${clauses.join(" AND ")}
        ORDER BY chapter_order ASC, CASE authority_tier WHEN 'CANON' THEN 0 ELSE 1 END
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((row) => this.#mapDigestRow(row));
  }

  deleteChapterDigest(scope: ProjectBranch, chapterId: string, authorityTier?: WikiAuthorityTier): void {
    if (authorityTier) {
      this.#db
        .prepare(`
          DELETE FROM chapter_digest_overlays
          WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?
        `)
        .run(scope.projectId, scope.branchId, chapterId, authorityTier);
      return;
    }
    this.#db
      .prepare(`
        DELETE FROM chapter_digest_overlays
        WHERE project_id = ? AND branch_id = ? AND chapter_id = ?
      `)
      .run(scope.projectId, scope.branchId, chapterId);
  }

  #mapEntryRow(
    row: Record<string, unknown>,
    progressions: readonly WikiProgressionEntry[],
    backlinks: readonly WikiBacklinkRef[]
  ): TemporalWikiEntry {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      category: String(row.category) as WikiCategory,
      title: String(row.title),
      aliases: this.#parseStringArray(row.aliases_json),
      summaryL0: String(row.summary_l0),
      contentMarkdown: String(row.content_markdown),
      visibility: String(row.visibility) as WikiVisibility,
      ...(row.reveal_chapter_order !== null && row.reveal_chapter_order !== undefined
        ? { revealChapterOrder: Number(row.reveal_chapter_order) }
        : {}),
      ...(row.safe_summary_prompt ? { safeSummaryPrompt: String(row.safe_summary_prompt) } : {}),
      authorityTier: String(row.authority_tier) as WikiAuthorityTier,
      ...(row.linked_design_artifact_id
        ? { linkedDesignArtifactId: String(row.linked_design_artifact_id) }
        : {}),
      ...(row.entity_id ? { entityId: String(row.entity_id) } : {}),
      outboundLinks: this.#parseStringArray(row.outbound_links_json),
      backlinks,
      progressions,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  #mapProgressionRow(row: Record<string, unknown>): WikiProgressionEntry {
    return {
      id: String(row.id),
      entryId: String(row.entry_id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      chapterId: String(row.chapter_id),
      chapterOrder: Number(row.chapter_order),
      authorityTier: String(row.authority_tier) as WikiAuthorityTier,
      summary: String(row.summary),
      ...(row.evidence_quote ? { evidenceQuote: String(row.evidence_quote) } : {}),
      ...(row.source_hash ? { sourceHash: String(row.source_hash) } : {}),
      ...(row.origin ? { origin: String(row.origin) as WikiProgressionEntry["origin"] } : {}),
      ...(row.provenance_status
        ? { provenanceStatus: String(row.provenance_status) as WikiProgressionEntry["provenanceStatus"] }
        : {}),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  #mapDigestRow(row: Record<string, unknown>): ChapterDigestRecord {
    const openLoopItems = this.#parseJsonObjects<ChapterOpenLoopItem>(row.open_loop_items_json);
    const resolvedLoopIds = this.#parseStringArray(row.resolved_loop_ids_json);
    const statePatches = this.#parseJsonObjects<NarrativeStatePatch>(row.state_patches_json);
    const manualStateOverrides = this.#parseJsonObjects<NarrativeStatePatch>(row.manual_state_overrides_json);

    return {
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      chapterId: String(row.chapter_id),
      chapterOrder: Number(row.chapter_order),
      chapterTitle: String(row.chapter_title),
      authorityTier: String(row.authority_tier) as WikiAuthorityTier,
      lifecycleState: String(row.lifecycle_state) as ChapterLifecycleState,
      summaryL0: String(row.summary_l0),
      digestL1: String(row.digest_l1),
      ...(row.cliffhanger ? { cliffhanger: String(row.cliffhanger) } : {}),
      openLoops: this.#parseStringArray(row.open_loops_json),
      ...(openLoopItems.length > 0 ? { openLoopItems } : {}),
      resolvedLoops: this.#parseStringArray(row.resolved_loops_json),
      ...(resolvedLoopIds.length > 0 ? { resolvedLoopIds } : {}),
      ...(statePatches.length > 0 ? { statePatches } : {}),
      ...(manualStateOverrides.length > 0 ? { manualStateOverrides } : {}),
      mentionedWikiIds: this.#parseStringArray(row.mentioned_wiki_ids_json),
      contentHash: String(row.content_hash),
      ...(row.revision_id ? { revisionId: String(row.revision_id) } : {}),
      ...(row.provenance_status
        ? { provenanceStatus: String(row.provenance_status) as ChapterDigestRecord["provenanceStatus"] }
        : {}),
      updatedAt: Number(row.updated_at)
    };
  }

  #parseJsonObjects<T>(raw: unknown): T[] {
    if (!raw || typeof raw !== "string") return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed.filter((x) => x && typeof x === "object") as T[]) : [];
    } catch {
      return [];
    }
  }

  #parseStringArray(raw: unknown): string[] {
    if (!raw || typeof raw !== "string") return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
    } catch {
      return [];
    }
  }

  // --- Wave 7: Novel DeepWiki Thread Pages ---

  upsertThreadPage(input: UpsertWikiThreadPageInput): WikiThreadPage {
    const now = Date.now();
    const id = input.id?.trim() || randomUUID();
    const existing = this.#db
      .prepare("SELECT * FROM wiki_thread_pages WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;

    const createdAt = existing ? Number(existing.created_at) : now;
    const lens: WikiCompilerLens =
      input.lens ?? (existing ? (String(existing.lens) as WikiCompilerLens) : "STORY_STATE");
    const title = input.title.trim();
    const summaryL0 = deriveWikiSummaryL0(
      title,
      input.compiledActualMarkdown || input.plannedBlueprintMarkdown || input.focusPrompt,
      input.summaryL0
    );
    const linkedWikiIds = Array.from(
      new Set((input.linkedWikiIds ?? (existing ? this.#parseStringArray(existing.linked_wiki_ids_json) : [])).filter(Boolean))
    );
    const authorNotes =
      input.authorNotes !== undefined
        ? input.authorNotes
        : existing
          ? String(existing.author_notes ?? "")
          : "";
    const plannedBlueprintMarkdown =
      input.plannedBlueprintMarkdown !== undefined
        ? input.plannedBlueprintMarkdown
        : existing
          ? String(existing.planned_blueprint_markdown ?? "")
          : "";
    const compiledActualMarkdown =
      input.compiledActualMarkdown !== undefined
        ? input.compiledActualMarkdown
        : existing
          ? String(existing.compiled_actual_markdown ?? "")
          : "";
    const mermaidDiagram =
      input.mermaidDiagram !== undefined
        ? input.mermaidDiagram
        : existing && existing.mermaid_diagram
          ? String(existing.mermaid_diagram)
          : undefined;
    const citations =
      input.citations !== undefined
        ? input.citations
        : existing
          ? this.#parseCitations(existing.citations_json)
          : [];
    const compiledSourceHash =
      input.compiledSourceHash !== undefined
        ? input.compiledSourceHash
        : existing
          ? String(existing.compiled_source_hash ?? "")
          : "";
    const origin: WikiThreadOrigin =
      input.origin ?? (existing ? (String(existing.origin) as WikiThreadOrigin) : "AUTHOR_CUSTOM");

    const rangeStart =
      input.chapterRangeStart !== undefined
        ? input.chapterRangeStart
        : existing?.chapter_range_start != null
          ? Number(existing.chapter_range_start)
          : null;
    const rangeEnd =
      input.chapterRangeEnd !== undefined
        ? input.chapterRangeEnd
        : existing?.chapter_range_end != null
          ? Number(existing.chapter_range_end)
          : null;

    this.#db
      .prepare(`
        INSERT INTO wiki_thread_pages (
          id, project_id, branch_id, lens, title, summary_l0, focus_prompt,
          linked_wiki_ids_json, chapter_range_start, chapter_range_end,
          author_notes, planned_blueprint_markdown, compiled_actual_markdown,
          mermaid_diagram, citations_json, compiled_source_hash, origin,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          lens = excluded.lens,
          title = excluded.title,
          summary_l0 = excluded.summary_l0,
          focus_prompt = excluded.focus_prompt,
          linked_wiki_ids_json = excluded.linked_wiki_ids_json,
          chapter_range_start = excluded.chapter_range_start,
          chapter_range_end = excluded.chapter_range_end,
          author_notes = excluded.author_notes,
          planned_blueprint_markdown = excluded.planned_blueprint_markdown,
          compiled_actual_markdown = excluded.compiled_actual_markdown,
          mermaid_diagram = excluded.mermaid_diagram,
          citations_json = excluded.citations_json,
          compiled_source_hash = excluded.compiled_source_hash,
          origin = excluded.origin,
          updated_at = excluded.updated_at
      `)
      .run(
        id,
        input.projectId,
        input.branchId,
        lens,
        title,
        summaryL0,
        input.focusPrompt,
        JSON.stringify(linkedWikiIds),
        rangeStart,
        rangeEnd,
        authorNotes,
        plannedBlueprintMarkdown,
        compiledActualMarkdown,
        mermaidDiagram ?? null,
        JSON.stringify(citations),
        compiledSourceHash,
        origin,
        createdAt,
        now
      );

    const saved = this.getThreadPage(id);
    if (!saved) throw new Error(`Failed to read back WikiThreadPage ${id}`);
    return saved;
  }

  #listEntryFingerprintMeta(
    scope: ProjectBranch
  ): readonly { readonly id: string; readonly updatedAt: number; readonly progressionCount: number }[] {
    const entryRows = this.#db
      .prepare("SELECT id, updated_at FROM temporal_wiki_entries WHERE project_id = ? AND branch_id = ?")
      .all(scope.projectId, scope.branchId) as Array<{ id: string; updated_at: number }>;
    const progCounts = this.#db
      .prepare(
        "SELECT entry_id, COUNT(*) AS cnt FROM temporal_wiki_progressions WHERE project_id = ? AND branch_id = ? GROUP BY entry_id"
      )
      .all(scope.projectId, scope.branchId) as Array<{ entry_id: string; cnt: number }>;
    const countByEntry = new Map<string, number>();
    for (const r of progCounts) {
      countByEntry.set(String(r.entry_id), Number(r.cnt));
    }
    return entryRows.map((r) => {
      const id = String(r.id);
      return {
        id,
        updatedAt: Number(r.updated_at),
        progressionCount: countByEntry.get(id) ?? 0
      };
    });
  }

  getThreadPage(threadId: string): WikiThreadPage | null {
    const row = this.#db
      .prepare("SELECT * FROM wiki_thread_pages WHERE id = ?")
      .get(threadId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const scope: ProjectBranch = {
      projectId: String(row.project_id),
      branchId: String(row.branch_id)
    };
    const digests = this.listChapterDigests(scope, { includeDraftOverlay: true });
    const entryMeta = this.#listEntryFingerprintMeta(scope);
    return this.#mapThreadRow(row, digests, entryMeta);
  }

  listThreadPages(query: ListWikiThreadPagesQuery): readonly WikiThreadPage[] {
    const clauses = ["project_id = ?", "branch_id = ?"];
    const params: string[] = [query.projectId, query.branchId];
    if (query.lens) {
      clauses.push("lens = ?");
      params.push(query.lens);
    }
    const rows = this.#db
      .prepare(`
        SELECT * FROM wiki_thread_pages
        WHERE ${clauses.join(" AND ")}
        ORDER BY updated_at DESC, title ASC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    if (rows.length === 0) return [];
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const digests = this.listChapterDigests(scope, { includeDraftOverlay: true });
    const entryMeta = this.#listEntryFingerprintMeta(scope);
    return rows.map((row) => this.#mapThreadRow(row, digests, entryMeta));
  }

  deleteThreadPage(threadId: string): void {
    this.#db.prepare("DELETE FROM wiki_thread_pages WHERE id = ?").run(threadId);
  }

  #mapThreadRow(
    row: Record<string, unknown>,
    digests: readonly ChapterDigestRecord[],
    entries: readonly { readonly id: string; readonly updatedAt: number; readonly progressionCount: number }[]
  ): WikiThreadPage {
    const linkedWikiIds = this.#parseStringArray(row.linked_wiki_ids_json);
    const chapterRangeStart =
      row.chapter_range_start !== null && row.chapter_range_start !== undefined
        ? Number(row.chapter_range_start)
        : undefined;
    const chapterRangeEnd =
      row.chapter_range_end !== null && row.chapter_range_end !== undefined
        ? Number(row.chapter_range_end)
        : undefined;
    const updatedAt = Number(row.updated_at);
    const compiledSourceHash = String(row.compiled_source_hash ?? "");
    const compiledActualMarkdown = String(row.compiled_actual_markdown ?? "");

    const linkedSet = new Set(linkedWikiIds);
    const byChapter = new Map<string, ChapterDigestRecord>();
    for (const d of digests) {
      if (chapterRangeStart !== undefined && d.chapterOrder < chapterRangeStart) continue;
      if (chapterRangeEnd !== undefined && d.chapterOrder > chapterRangeEnd) continue;
      const prev = byChapter.get(d.chapterId);
      if (!prev || d.authorityTier === "DRAFT") byChapter.set(d.chapterId, d);
    }
    const relevantDigests = Array.from(byChapter.values())
      .filter((d) => linkedSet.size === 0 || d.mentionedWikiIds.some((id) => linkedSet.has(id)))
      .sort((a, b) => a.chapterOrder - b.chapterOrder);
    const relevantEntries = entries
      .filter((e) => linkedSet.size === 0 || linkedSet.has(e.id))
      .sort((a, b) => a.id.localeCompare(b.id));

    const hash = createHash("sha256");
    for (const d of relevantDigests) {
      hash.update(`${d.chapterId}:${d.authorityTier}:${d.contentHash}:${d.updatedAt}\n`);
    }
    for (const e of relevantEntries) {
      hash.update(`wiki:${e.id}:${e.updatedAt}:${e.progressionCount}\n`);
    }
    const currentFingerprint = hash.digest("hex").slice(0, 16);

    const hasCompiled = Boolean(compiledSourceHash) && compiledActualMarkdown.trim().length > 0;
    const isStale = !hasCompiled ? relevantDigests.length > 0 : compiledSourceHash !== currentFingerprint;
    const staleChapterCount = !hasCompiled
      ? relevantDigests.length
      : isStale
        ? Math.max(1, relevantDigests.filter((d) => d.updatedAt > updatedAt).length)
        : 0;

    return {
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      lens: String(row.lens) as WikiCompilerLens,
      title: String(row.title),
      summaryL0: String(row.summary_l0 ?? ""),
      focusPrompt: String(row.focus_prompt ?? ""),
      linkedWikiIds,
      ...(chapterRangeStart !== undefined ? { chapterRangeStart } : {}),
      ...(chapterRangeEnd !== undefined ? { chapterRangeEnd } : {}),
      authorNotes: String(row.author_notes ?? ""),
      plannedBlueprintMarkdown: String(row.planned_blueprint_markdown ?? ""),
      compiledActualMarkdown,
      ...(row.mermaid_diagram ? { mermaidDiagram: String(row.mermaid_diagram) } : {}),
      citations: this.#parseCitations(row.citations_json),
      compiledSourceHash,
      isStale,
      staleChapterCount,
      origin: String(row.origin ?? "AUTHOR_CUSTOM") as WikiThreadOrigin,
      createdAt: Number(row.created_at),
      updatedAt
    };
  }

  #parseCitations(raw: unknown): WikiThreadCitation[] {
    if (!raw || typeof raw !== "string") return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map((c: any) => ({
        chapterId: String(c?.chapterId ?? ""),
        chapterOrder: Number(c?.chapterOrder ?? 1),
        chapterTitle: String(c?.chapterTitle ?? ""),
        quote: String(c?.quote ?? ""),
        authorityTier: (c?.authorityTier === "CANON" ? "CANON" : "DRAFT") as WikiAuthorityTier
      }));
    } catch {
      return [];
    }
  }

  // --- Wave 9: Wiki Entity Proposals, Open-Loop Overrides & Rolling Beat Cards ---

  beginConsolidationAttempt(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: WikiAuthorityTier;
    readonly sourceKey: string;
    readonly operationId?: string | undefined;
  }): {
    readonly requestSeq: number;
    readonly alreadyCompleted: boolean;
    readonly cachedResult?: ChapterConsolidationResult | undefined;
  } {
    return this.#inTransaction(() => {
      const now = Date.now();
      if (input.operationId) {
        const opRow = this.#db
          .prepare(
            `SELECT source_key, request_seq, result_json, status, receipt_version
             FROM chapter_consolidation_operations
             WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ? AND operation_id = ?`
          )
          .get(
            input.scope.projectId,
            input.scope.branchId,
            input.chapterId,
            input.authorityTier,
            input.operationId
          ) as
          | {
              source_key: string;
              request_seq: number;
              result_json: string;
              status?: string | null;
              receipt_version?: number | null;
            }
          | undefined;
        if (opRow) {
          if (opRow.source_key !== input.sourceKey) {
            throw new Error(
              `OPERATION_ID_CONFLICT: operationId '${input.operationId}' was already used for '${opRow.source_key}', cannot reuse for '${input.sourceKey}'.`
            );
          }
          if (opRow.status === "IN_PROGRESS") {
            throw new Error(
              `OPERATION_IN_PROGRESS: operationId '${input.operationId}' is already in progress; retry shortly.`
            );
          }
          const receiptVer = Number(opRow.receipt_version ?? 1);
          if (receiptVer < 2) {
            throw new Error(
              `LEGACY_OPERATION_RECEIPT_INCOMPLETE: legacy operationId '${input.operationId}' lacks complete v2 receipt.`
            );
          }
          try {
            const parsed = JSON.parse(opRow.result_json) as ChapterConsolidationResult;
            return { requestSeq: Number(opRow.request_seq), alreadyCompleted: true, cachedResult: parsed };
          } catch {
            throw new Error(
              `LEGACY_OPERATION_RECEIPT_INCOMPLETE: operationId '${input.operationId}' cached receipt is unreadable.`
            );
          }
        }
      }

      const row = this.#db
        .prepare(
          `SELECT last_seq, last_operation_id, last_source_key, last_result_json
           FROM chapter_consolidation_leases
           WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?`
        )
        .get(input.scope.projectId, input.scope.branchId, input.chapterId, input.authorityTier) as
        | {
            last_seq: number;
            last_operation_id: string | null;
            last_source_key: string | null;
            last_result_json: string | null;
          }
        | undefined;

      if (
        input.operationId &&
        row &&
        row.last_operation_id === input.operationId &&
        row.last_source_key &&
        row.last_source_key !== input.sourceKey
      ) {
        throw new Error(
          `OPERATION_ID_CONFLICT: operationId '${input.operationId}' was already used for '${row.last_source_key}', cannot reuse for '${input.sourceKey}'.`
        );
      }

      const nextSeq = (row ? Number(row.last_seq) : 0) + 1;
      this.#db
        .prepare(
          `INSERT INTO chapter_consolidation_leases (
             project_id, branch_id, chapter_id, authority_tier, last_seq, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, branch_id, chapter_id, authority_tier) DO UPDATE SET
             last_seq = excluded.last_seq,
             updated_at = excluded.updated_at`
        )
        .run(input.scope.projectId, input.scope.branchId, input.chapterId, input.authorityTier, nextSeq, now);

      if (input.operationId) {
        this.#db
          .prepare(
            `INSERT INTO chapter_consolidation_operations (
               project_id, branch_id, chapter_id, authority_tier, operation_id,
               source_key, request_seq, result_json, status, receipt_version, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'IN_PROGRESS', 2, ?)`
          )
          .run(
            input.scope.projectId,
            input.scope.branchId,
            input.chapterId,
            input.authorityTier,
            input.operationId,
            input.sourceKey,
            nextSeq,
            now
          );
      }

      return { requestSeq: nextSeq, alreadyCompleted: false };
    });
  }

  abortConsolidationAttempt(input: {
    readonly scope: ProjectBranch;
    readonly chapterId: string;
    readonly authorityTier: WikiAuthorityTier;
    readonly operationId?: string | undefined;
    readonly requestSeq: number;
  }): void {
    if (!input.operationId) return;
    this.#db
      .prepare(
        `DELETE FROM chapter_consolidation_operations
         WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?
           AND operation_id = ? AND request_seq = ? AND status = 'IN_PROGRESS'`
      )
      .run(
        input.scope.projectId,
        input.scope.branchId,
        input.chapterId,
        input.authorityTier,
        input.operationId,
        input.requestSeq
      );
  }

  #getCurrentChapterTextAndHash(scope: ProjectBranch, chapterId: string): { content: string; contentHash: string } {
    const draft = this.#db
      .prepare("SELECT content FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(scope.projectId, scope.branchId, chapterId) as { content: string } | undefined;
    if (draft) {
      return { content: draft.content, contentHash: computeWorkingTextHash(draft.content) };
    }
    const accepted = this.#db
      .prepare(
        `SELECT sr.content, sr.content_hash FROM accepted_source_heads h
         JOIN source_revisions sr ON sr.id = h.source_revision_id
         WHERE h.project_id = ? AND h.branch_id = ? AND h.chapter_id = ?`
      )
      .get(scope.projectId, scope.branchId, chapterId) as { content: string; content_hash: string } | undefined;
    if (accepted) {
      return { content: accepted.content, contentHash: accepted.content_hash };
    }
    return { content: "", contentHash: "" };
  }

  upsertWikiProposal(input: UpsertWikiProposalInput): WikiEntityProposal {
    return this.#inTransaction(() => {
      const now = Date.now();
      const cleanTitle = input.title.trim();
      const existingRows = this.#db
        .prepare(`
          SELECT * FROM wiki_entity_proposals
          WHERE project_id = ? AND branch_id = ? AND LOWER(TRIM(title)) = LOWER(?)
          ORDER BY updated_at DESC
          LIMIT 1
        `)
        .all(input.projectId, input.branchId, cleanTitle) as Array<Record<string, unknown>>;

      if (existingRows.length > 0) {
        const existing = existingRows[0]!;
        const id = String(existing.id);
        const existingStatus = String(existing.status);
        if (existingStatus !== "PENDING") {
          return this.#mapProposalRow(existing);
        }
        this.#db
          .prepare(`
            UPDATE wiki_entity_proposals
            SET entity_kind = ?,
                significance = ?,
                suggested_category = ?,
                summary = ?,
                evidence_quote = COALESCE(?, evidence_quote),
                source_chapter_id = ?,
                source_chapter_order = ?,
                source_draft_version = COALESCE(?, source_draft_version),
                source_content_hash = COALESCE(?, source_content_hash),
                evidence_status = 'VALID',
                updated_at = ?
            WHERE id = ? AND status = 'PENDING'
          `)
          .run(
            input.entityKind,
            input.significance,
            input.suggestedCategory,
            input.summary.trim() || String(existing.summary ?? ""),
            input.evidenceQuote?.trim() ?? null,
            input.sourceChapterId,
            input.sourceChapterOrder,
            input.sourceDraftVersion ?? null,
            input.sourceContentHash ?? null,
            now,
            id
          );
        const existingEv = this.#db
          .prepare("SELECT evidence_id, source_content_hash, summary, evidence_quote FROM wiki_proposal_evidences WHERE proposal_id = ? AND chapter_id = ?")
          .get(id, input.sourceChapterId) as
          | { evidence_id?: string | null; source_content_hash?: string | null; summary?: string | null; evidence_quote?: string | null }
          | undefined;
        const incomingHash = input.sourceContentHash ?? "";
        const incomingSummary = input.summary.trim();
        const incomingQuote = input.evidenceQuote?.trim() ?? null;
        const unchangedEvidence =
          existingEv &&
          existingEv.evidence_id &&
          String(existingEv.source_content_hash ?? "") === incomingHash &&
          String(existingEv.summary ?? "") === incomingSummary &&
          (existingEv.evidence_quote ?? null) === incomingQuote;
        const evidenceId = unchangedEvidence ? String(existingEv!.evidence_id) : `wpev-${randomUUID()}`;

        this.#db
          .prepare(`
            INSERT INTO wiki_proposal_evidences (
              proposal_id, project_id, branch_id, chapter_id, chapter_order,
              source_content_hash, source_draft_version, summary, evidence_quote, evidence_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(proposal_id, chapter_id) DO UPDATE SET
              chapter_order = excluded.chapter_order,
              source_content_hash = excluded.source_content_hash,
              source_draft_version = excluded.source_draft_version,
              summary = excluded.summary,
              evidence_quote = excluded.evidence_quote,
              evidence_id = excluded.evidence_id,
              updated_at = excluded.updated_at
          `)
          .run(
            id,
            input.projectId,
            input.branchId,
            input.sourceChapterId,
            input.sourceChapterOrder,
            incomingHash,
            input.sourceDraftVersion ?? 0,
            incomingSummary,
            incomingQuote,
            evidenceId,
            now
          );
        return this.getWikiProposal(id)!;
      }

      const id = `wprop-${randomUUID()}`;
      const evidenceId = `wpev-${randomUUID()}`;
      this.#db
        .prepare(`
          INSERT INTO wiki_entity_proposals (
            id, project_id, branch_id, title, entity_kind, significance,
            suggested_category, summary, evidence_quote, source_chapter_id,
            source_chapter_order, source_draft_version, source_content_hash, evidence_status,
            status, merged_into_entry_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VALID', 'PENDING', NULL, ?, ?)
        `)
        .run(
          id,
          input.projectId,
          input.branchId,
          cleanTitle,
          input.entityKind,
          input.significance,
          input.suggestedCategory,
          input.summary.trim(),
          input.evidenceQuote?.trim() ?? null,
          input.sourceChapterId,
          input.sourceChapterOrder,
          input.sourceDraftVersion ?? null,
          input.sourceContentHash ?? null,
          now,
          now
        );
      this.#db
        .prepare(`
          INSERT INTO wiki_proposal_evidences (
            proposal_id, project_id, branch_id, chapter_id, chapter_order,
            source_content_hash, source_draft_version, summary, evidence_quote, evidence_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          input.projectId,
          input.branchId,
          input.sourceChapterId,
          input.sourceChapterOrder,
          input.sourceContentHash ?? "",
          input.sourceDraftVersion ?? 0,
          input.summary.trim(),
          input.evidenceQuote?.trim() ?? null,
          evidenceId,
          now
        );
      return this.getWikiProposal(id)!;
    });
  }

  getWikiProposal(proposalId: string): WikiEntityProposal | null {
    const row = this.#db
      .prepare("SELECT * FROM wiki_entity_proposals WHERE id = ?")
      .get(proposalId) as Record<string, unknown> | undefined;
    return row ? this.#mapProposalRow(row) : null;
  }

  listWikiProposals(
    scope: ProjectBranch,
    status?: WikiProposalStatus,
    options?: { readonly chapterId?: string | undefined; readonly onlyValidEvidence?: boolean | undefined }
  ): readonly WikiEntityProposal[] {
    if (options?.chapterId) {
      const clauses = ["p.project_id = ?", "p.branch_id = ?", "e.chapter_id = ?"];
      const params: string[] = [scope.projectId, scope.branchId, options.chapterId];
      if (status) {
        clauses.push("p.status = ?");
        params.push(status);
      }
      if (options.onlyValidEvidence) {
        clauses.push("p.evidence_status = 'VALID'");
      }
      const rows = this.#db
        .prepare(`
          SELECT p.*, e.evidence_id AS ev_id, e.source_content_hash AS ev_hash, e.source_draft_version AS ev_draft_ver,
                 e.chapter_id AS ev_chapter_id, e.chapter_order AS ev_chapter_order,
                 e.summary AS ev_summary, e.evidence_quote AS ev_quote
          FROM wiki_entity_proposals p
          JOIN wiki_proposal_evidences e ON e.proposal_id = p.id
          WHERE ${clauses.join(" AND ")}
          ORDER BY p.updated_at DESC, p.created_at DESC
        `)
        .all(...params) as Array<Record<string, unknown>>;

      const currentChapter = options.onlyValidEvidence
        ? this.#getCurrentChapterTextAndHash(scope, options.chapterId)
        : null;
      return rows
        .filter((row) => {
          if (!options.onlyValidEvidence || !currentChapter) return true;
          const evHash = String(row.ev_hash ?? "");
          if (!currentChapter.content.trim() || !evHash || evHash !== currentChapter.contentHash) {
            return false;
          }
          const evQuote = row.ev_quote ? String(row.ev_quote) : "";
          return evQuote ? currentChapter.content.includes(evQuote) : currentChapter.content.includes(String(row.title ?? ""));
        })
        .map((row) => ({
          ...this.#mapProposalRow(row),
          ...(row.ev_id ? { evidenceId: String(row.ev_id) } : {}),
          ...(row.ev_chapter_id ? { sourceChapterId: String(row.ev_chapter_id) } : {}),
          ...(row.ev_chapter_order !== undefined ? { sourceChapterOrder: Number(row.ev_chapter_order) } : {}),
          ...(row.ev_hash ? { sourceContentHash: String(row.ev_hash) } : {}),
          ...(row.ev_draft_ver !== undefined ? { sourceDraftVersion: Number(row.ev_draft_ver) } : {}),
          ...(row.ev_summary ? { summary: String(row.ev_summary) } : {}),
          ...(row.ev_quote ? { evidenceQuote: String(row.ev_quote) } : {})
        }));
    }

    const clauses = ["p.project_id = ?", "p.branch_id = ?"];
    const params: string[] = [scope.projectId, scope.branchId];
    if (status) {
      clauses.push("p.status = ?");
      params.push(status);
    }
    if (options?.onlyValidEvidence) {
      clauses.push("p.evidence_status = 'VALID'");
    }
    const rows = this.#db
      .prepare(`
        SELECT p.*, e.evidence_id AS ev_id, e.source_content_hash AS ev_hash, e.source_draft_version AS ev_draft_ver,
               e.chapter_id AS ev_chapter_id, e.chapter_order AS ev_chapter_order,
               e.summary AS ev_summary, e.evidence_quote AS ev_quote
        FROM wiki_entity_proposals p
        LEFT JOIN wiki_proposal_evidences e
          ON e.proposal_id = p.id
         AND e.chapter_id = p.source_chapter_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY p.updated_at DESC, p.created_at DESC
      `)
      .all(...params) as Array<Record<string, unknown>>;
    const chapterCache = new Map<string, { content: string; contentHash: string }>();
    const filteredRows = options?.onlyValidEvidence
      ? rows.filter((row) => {
          const cid = row.ev_chapter_id ? String(row.ev_chapter_id) : String(row.source_chapter_id ?? "");
          if (!cid) return false;
          let current = chapterCache.get(cid);
          if (!current) {
            current = this.#getCurrentChapterTextAndHash(scope, cid);
            chapterCache.set(cid, current);
          }
          const evHash = String(row.ev_hash ?? row.source_content_hash ?? "");
          if (!current.content.trim() || !evHash || evHash !== current.contentHash) {
            return false;
          }
          const evQuote = row.ev_quote
            ? String(row.ev_quote)
            : row.evidence_quote
              ? String(row.evidence_quote)
              : "";
          return evQuote ? current.content.includes(evQuote) : current.content.includes(String(row.title ?? ""));
        })
      : rows;

    return filteredRows.map((row) => ({
      ...this.#mapProposalRow(row),
      ...(row.ev_id ? { evidenceId: String(row.ev_id) } : {}),
      ...(row.ev_chapter_id ? { sourceChapterId: String(row.ev_chapter_id) } : {}),
      ...(row.ev_chapter_order !== undefined && row.ev_chapter_order !== null ? { sourceChapterOrder: Number(row.ev_chapter_order) } : {}),
      ...(row.ev_hash ? { sourceContentHash: String(row.ev_hash) } : {}),
      ...(row.ev_draft_ver !== undefined && row.ev_draft_ver !== null ? { sourceDraftVersion: Number(row.ev_draft_ver) } : {}),
      ...(row.ev_summary ? { summary: String(row.ev_summary) } : {}),
      ...(row.ev_quote ? { evidenceQuote: String(row.ev_quote) } : {})
    }));
  }

  #selectVerifiedProposalEvidence(
    proposal: WikiEntityProposal,
    opts?: {
      readonly evidenceId?: string | undefined;
      readonly evidenceChapterId?: string | undefined;
      readonly expectedSourceContentHash?: string | undefined;
    }
  ): {
    readonly evidenceId: string;
    readonly chapterId: string;
    readonly chapterOrder: number;
    readonly summary: string;
    readonly evidenceQuote?: string | undefined;
    readonly sourceContentHash: string;
  } {
    if (proposal.evidenceStatus === "EXPIRED") {
      throw new Error(
        `PROPOSAL_EVIDENCE_EXPIRED: proposal '${proposal.id}' ('${proposal.title}') has no valid manuscript evidence.`
      );
    }
    const evRows = this.#db
      .prepare(
        opts?.evidenceChapterId
          ? "SELECT * FROM wiki_proposal_evidences WHERE proposal_id = ? AND chapter_id = ? ORDER BY updated_at DESC"
          : "SELECT * FROM wiki_proposal_evidences WHERE proposal_id = ? ORDER BY chapter_order DESC, updated_at DESC"
      )
      .all(...(opts?.evidenceChapterId ? [proposal.id, opts.evidenceChapterId] : [proposal.id])) as Array<
      Record<string, unknown>
    >;

    if (evRows.length === 0) {
      throw new Error(
        `PROPOSAL_EVIDENCE_EXPIRED: proposal '${proposal.id}' ('${proposal.title}') has no valid manuscript evidence.`
      );
    }

    const scope: ProjectBranch = { projectId: proposal.projectId, branchId: proposal.branchId };
    for (const ev of evRows) {
      const evId = String(ev.evidence_id ?? "");
      if (opts?.evidenceId && evId !== opts.evidenceId) {
        continue;
      }
      const chId = String(ev.chapter_id);
      const evHash = String(ev.source_content_hash ?? "").trim();
      const current = this.#getCurrentChapterTextAndHash(scope, chId);
      if (!current.content || !current.content.trim()) {
        continue;
      }
      if (opts?.expectedSourceContentHash && current.contentHash !== opts.expectedSourceContentHash) {
        continue;
      }
      if (!evHash || current.contentHash !== evHash) {
        continue;
      }
      const quote = ev.evidence_quote ? String(ev.evidence_quote) : "";
      const quoteValid = quote
        ? current.content.includes(quote)
        : current.content.includes(proposal.title);
      if (!quoteValid) {
        continue;
      }
      return {
        evidenceId: evId,
        chapterId: chId,
        chapterOrder: Number(ev.chapter_order),
        summary: String(ev.summary ?? "") || proposal.summary,
        ...(quote ? { evidenceQuote: quote } : {}),
        sourceContentHash: evHash
      };
    }

    throw new Error(
      `PROPOSAL_EVIDENCE_EXPIRED: proposal '${proposal.id}' ('${proposal.title}') evidence is stale or deleted from current manuscript.`
    );
  }

  decideWikiProposal(input: DecideWikiProposalInput): {
    readonly proposal: WikiEntityProposal;
    readonly entry?: TemporalWikiEntry | undefined;
  } {
    return this.#inTransaction(() => {
      const proposal = this.getWikiProposal(input.proposalId);
      if (!proposal) {
        throw new Error(`Wiki proposal not found: ${input.proposalId}`);
      }
      if (
        input.scope &&
        (proposal.projectId !== input.scope.projectId || proposal.branchId !== input.scope.branchId)
      ) {
        throw new Error(`PROPOSAL_SCOPE_MISMATCH: proposal '${input.proposalId}' does not belong to current project/branch.`);
      }
      if (proposal.status !== "PENDING") {
        throw new Error(`PROPOSAL_ALREADY_DECIDED: proposal '${input.proposalId}' is already ${proposal.status}.`);
      }

      const now = Date.now();
      const scope: ProjectBranch = { projectId: proposal.projectId, branchId: proposal.branchId };

      if (input.action === "ACCEPT") {
        const verified = this.#selectVerifiedProposalEvidence(proposal, {
          evidenceId: input.evidenceId,
          evidenceChapterId: input.evidenceChapterId,
          expectedSourceContentHash: input.expectedSourceContentHash
        });
        const targetCategory = input.category ?? proposal.suggestedCategory;
        const existingEntries = this.listEntriesLite({ ...scope, includeDraftOverlay: true });
        const normTitle = proposal.title.trim().toLowerCase();
        const matchedLite = existingEntries.find(
          (item) =>
            item.title.trim().toLowerCase() === normTitle ||
            item.aliases.some((alias) => alias.trim().toLowerCase() === normTitle)
        );
        const matched = matchedLite ? this.getEntry(matchedLite.id) : null;
        const entry = matched
          ? matched
          : this.upsertEntry({
              projectId: proposal.projectId,
              branchId: proposal.branchId,
              category: targetCategory,
              title: proposal.title,
              summaryL0: verified.summary.slice(0, 96),
              contentMarkdown:
                verified.summary + (verified.evidenceQuote ? `\n\n> 出处摘录：${verified.evidenceQuote}` : ""),
              visibility: "PUBLIC",
              authorityTier: "DRAFT"
            });
        this.appendProgression(entry.id, scope, {
          chapterId: verified.chapterId,
          chapterOrder: verified.chapterOrder,
          authorityTier: "DRAFT",
          summary: verified.summary,
          ...(verified.evidenceQuote ? { evidenceQuote: verified.evidenceQuote } : {}),
          sourceHash: verified.sourceContentHash
        });
        const upd = this.#db
          .prepare(
            "UPDATE wiki_entity_proposals SET status = 'ACCEPTED', merged_into_entry_id = ?, updated_at = ? WHERE id = ? AND status = 'PENDING'"
          )
          .run(entry.id, now, proposal.id);
        if (upd.changes !== 1) {
          throw new Error(`PROPOSAL_ALREADY_DECIDED: proposal '${proposal.id}' changed concurrently.`);
        }
        return { proposal: this.getWikiProposal(proposal.id)!, entry: this.getEntry(entry.id) ?? entry };
      }

      if (input.action === "MERGE_ALIAS") {
        if (!input.targetEntryId) {
          throw new Error("MERGE_ALIAS requires targetEntryId");
        }
        const target = this.getEntry(input.targetEntryId);
        if (!target) {
          throw new Error(`Target wiki entry not found: ${input.targetEntryId}`);
        }
        if (target.projectId !== proposal.projectId || target.branchId !== proposal.branchId) {
          throw new Error(`PROPOSAL_MERGE_SCOPE_MISMATCH: target entry '${target.id}' belongs to a different project/branch.`);
        }
        const verified = this.#selectVerifiedProposalEvidence(proposal, {
          evidenceId: input.evidenceId,
          evidenceChapterId: input.evidenceChapterId,
          expectedSourceContentHash: input.expectedSourceContentHash
        });
        const nextAliases = Array.from(new Set([...target.aliases, proposal.title.trim()]));
        this.#db
          .prepare("UPDATE temporal_wiki_entries SET aliases_json = ?, updated_at = ? WHERE id = ?")
          .run(JSON.stringify(nextAliases), now, target.id);
        this.appendProgression(target.id, scope, {
          chapterId: verified.chapterId,
          chapterOrder: verified.chapterOrder,
          authorityTier: "DRAFT",
          summary: `（以别名「${proposal.title}」出场）${verified.summary}`,
          ...(verified.evidenceQuote ? { evidenceQuote: verified.evidenceQuote } : {}),
          sourceHash: verified.sourceContentHash
        });
        const upd = this.#db
          .prepare(
            "UPDATE wiki_entity_proposals SET status = 'MERGED', merged_into_entry_id = ?, updated_at = ? WHERE id = ? AND status = 'PENDING'"
          )
          .run(target.id, now, proposal.id);
        if (upd.changes !== 1) {
          throw new Error(`PROPOSAL_ALREADY_DECIDED: proposal '${proposal.id}' changed concurrently.`);
        }
        return { proposal: this.getWikiProposal(proposal.id)!, entry: this.getEntry(target.id)! };
      }

      const upd = this.#db
        .prepare("UPDATE wiki_entity_proposals SET status = 'DISMISSED', updated_at = ? WHERE id = ? AND status = 'PENDING'")
        .run(now, proposal.id);
      if (upd.changes !== 1) {
        throw new Error(`PROPOSAL_ALREADY_DECIDED: proposal '${proposal.id}' changed concurrently.`);
      }
      return { proposal: this.getWikiProposal(proposal.id)! };
    });
  }

  #mapProposalRow(row: Record<string, unknown>): WikiEntityProposal {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      title: String(row.title),
      entityKind: String(row.entity_kind) as WikiProposalEntityKind,
      significance: String(row.significance) as WikiProposalSignificance,
      suggestedCategory: String(row.suggested_category) as WikiCategory,
      summary: String(row.summary ?? ""),
      ...(row.evidence_quote ? { evidenceQuote: String(row.evidence_quote) } : {}),
      sourceChapterId: String(row.source_chapter_id),
      sourceChapterOrder: Number(row.source_chapter_order),
      ...(row.source_draft_version !== null && row.source_draft_version !== undefined
        ? { sourceDraftVersion: Number(row.source_draft_version) }
        : {}),
      ...(row.source_content_hash ? { sourceContentHash: String(row.source_content_hash) } : {}),
      ...(row.evidence_status ? { evidenceStatus: String(row.evidence_status) as WikiProposalEvidenceStatus } : {}),
      status: String(row.status) as WikiProposalStatus,
      ...(row.merged_into_entry_id ? { mergedIntoEntryId: String(row.merged_into_entry_id) } : {}),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  setOpenLoopOverride(
    scope: ProjectBranch,
    loopId: string,
    status: OpenLoopOverrideStatus,
    options?: {
      effectiveChapterOrder?: number | undefined;
      resolvedChapterOrder?: number | undefined;
      note?: string | undefined;
    }
  ): OpenLoopOverrideRecord {
    return this.#inTransaction(() => {
      const now = Date.now();
      const cleanLoopId = loopId.trim();
      const effectiveOrder = options?.effectiveChapterOrder ?? options?.resolvedChapterOrder ?? 1;

      const seqRow = this.#db
        .prepare(
          `SELECT COALESCE(MAX(seq_in_chapter), 0) AS max_seq
           FROM open_loop_override_events
           WHERE project_id = ? AND branch_id = ? AND loop_id = ? AND effective_chapter_order = ?`
        )
        .get(scope.projectId, scope.branchId, cleanLoopId, effectiveOrder) as { max_seq?: number } | undefined;
      const nextSeq = Number(seqRow?.max_seq ?? 0) + 1;

      this.#db
        .prepare(`
          INSERT INTO open_loop_override_events (
            id, project_id, branch_id, loop_id, effective_chapter_order, seq_in_chapter,
            authority_tier, status, resolved_chapter_order, source_content_hash, note, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'AUTHOR', ?, ?, NULL, ?, ?)
        `)
        .run(
          `oloev-${randomUUID()}`,
          scope.projectId,
          scope.branchId,
          cleanLoopId,
          effectiveOrder,
          nextSeq,
          status,
          options?.resolvedChapterOrder ?? null,
          options?.note?.trim() ?? null,
          now
        );

      this.#db
        .prepare(`
          INSERT INTO open_loop_overrides (
            project_id, branch_id, loop_id, status, effective_chapter_order, resolved_chapter_order, review_status, note, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'CONFIRMED', ?, ?)
          ON CONFLICT(project_id, branch_id, loop_id) DO UPDATE SET
            status = excluded.status,
            effective_chapter_order = excluded.effective_chapter_order,
            resolved_chapter_order = excluded.resolved_chapter_order,
            review_status = 'CONFIRMED',
            note = excluded.note,
            updated_at = excluded.updated_at
        `)
        .run(
          scope.projectId,
          scope.branchId,
          cleanLoopId,
          status,
          effectiveOrder,
          options?.resolvedChapterOrder ?? null,
          options?.note?.trim() ?? null,
          now
        );
      this.#db
        .prepare(
          `UPDATE open_loop_override_events
           SET review_status = 'CONFIRMED'
           WHERE project_id = ? AND branch_id = ? AND loop_id = ? AND review_status = 'NEEDS_REVIEW'`
        )
        .run(scope.projectId, scope.branchId, cleanLoopId);
      const row = this.#db
        .prepare("SELECT * FROM open_loop_overrides WHERE project_id = ? AND branch_id = ? AND loop_id = ?")
        .get(scope.projectId, scope.branchId, cleanLoopId) as Record<string, unknown>;
      return {
        projectId: String(row.project_id),
        branchId: String(row.branch_id),
        loopId: String(row.loop_id),
        status: String(row.status) as OpenLoopOverrideStatus,
        effectiveChapterOrder: Number(row.effective_chapter_order ?? 1),
        ...(row.resolved_chapter_order !== null && row.resolved_chapter_order !== undefined
          ? { resolvedChapterOrder: Number(row.resolved_chapter_order) }
          : {}),
        reviewStatus: row.review_status === "NEEDS_REVIEW" ? "NEEDS_REVIEW" : "CONFIRMED",
        ...(row.note ? { note: String(row.note) } : {}),
        updatedAt: Number(row.updated_at)
      };
    });
  }

  listOpenLoopOverrideEvents(scope: ProjectBranch): readonly OpenLoopOverrideEventRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM open_loop_override_events
         WHERE project_id = ? AND branch_id = ?
         ORDER BY effective_chapter_order ASC, seq_in_chapter ASC, updated_at ASC`
      )
      .all(scope.projectId, scope.branchId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      loopId: String(row.loop_id),
      effectiveChapterOrder: Number(row.effective_chapter_order ?? 1),
      seqInChapter: Number(row.seq_in_chapter ?? 1),
      authorityTier: String(row.authority_tier ?? "AUTHOR") as OpenLoopOverrideEventRecord["authorityTier"],
      status: String(row.status) as OpenLoopOverrideStatus,
      ...(row.resolved_chapter_order !== null && row.resolved_chapter_order !== undefined
        ? { resolvedChapterOrder: Number(row.resolved_chapter_order) }
        : {}),
      ...(row.source_content_hash ? { sourceContentHash: String(row.source_content_hash) } : {}),
      reviewStatus: row.review_status === "NEEDS_REVIEW" ? "NEEDS_REVIEW" : "CONFIRMED",
      ...(row.note ? { note: String(row.note) } : {}),
      updatedAt: Number(row.updated_at)
    }));
  }

  listOpenLoopOverrides(scope: ProjectBranch): readonly OpenLoopOverrideRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM open_loop_overrides WHERE project_id = ? AND branch_id = ? ORDER BY updated_at DESC")
      .all(scope.projectId, scope.branchId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      loopId: String(row.loop_id),
      status: String(row.status) as OpenLoopOverrideStatus,
      effectiveChapterOrder: Number(row.effective_chapter_order ?? 1),
      ...(row.resolved_chapter_order !== null && row.resolved_chapter_order !== undefined
        ? { resolvedChapterOrder: Number(row.resolved_chapter_order) }
        : {}),
      ...(row.note ? { note: String(row.note) } : {}),
      updatedAt: Number(row.updated_at)
    }));
  }

  saveChapterBeatCard(input: SaveChapterBeatCardInput): ChapterBeatCard {
    return this.#inTransaction(() => {
      const existing = this.#db
        .prepare("SELECT card_version FROM chapter_beat_cards WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
        .get(input.projectId, input.branchId, input.chapterId) as { card_version?: number } | undefined;
      const currentVersion = existing ? Number(existing.card_version ?? 1) : 0;
      if (input.expectedCardVersion !== undefined && input.expectedCardVersion !== currentVersion) {
        throw new Error(
          `STALE_BEAT_CARD: expected cardVersion ${input.expectedCardVersion}, actual ${currentVersion}.`
        );
      }
      const nextVersion = currentVersion + 1;
      const now = Date.now();
      this.#db
        .prepare(`
          INSERT INTO chapter_beat_cards (
            project_id, branch_id, chapter_id, chapter_order, card_version, status, core_goal,
            beats_json, pov_choice_and_emotion, must_honor_rules_json,
            forbidden_spoilers_json, target_loop_ids_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(project_id, branch_id, chapter_id) DO UPDATE SET
            chapter_order = excluded.chapter_order,
            card_version = excluded.card_version,
            status = excluded.status,
            core_goal = excluded.core_goal,
            beats_json = excluded.beats_json,
            pov_choice_and_emotion = excluded.pov_choice_and_emotion,
            must_honor_rules_json = excluded.must_honor_rules_json,
            forbidden_spoilers_json = excluded.forbidden_spoilers_json,
            target_loop_ids_json = excluded.target_loop_ids_json,
            updated_at = excluded.updated_at
        `)
        .run(
          input.projectId,
          input.branchId,
          input.chapterId,
          input.chapterOrder,
          nextVersion,
          input.status,
          input.coreGoal.trim(),
          JSON.stringify(input.beats.map((s) => s.trim()).filter(Boolean)),
          input.povChoiceAndEmotion.trim(),
          JSON.stringify(input.mustHonorRules.map((s) => s.trim()).filter(Boolean)),
          JSON.stringify(input.forbiddenSpoilers.map((s) => s.trim()).filter(Boolean)),
          JSON.stringify(input.targetLoopIds.map((s) => s.trim()).filter(Boolean)),
          now
        );
      return this.getChapterBeatCard({ projectId: input.projectId, branchId: input.branchId }, input.chapterId)!;
    });
  }

  getChapterBeatCard(scope: ProjectBranch, chapterId: string): ChapterBeatCard | null {
    const row = this.#db
      .prepare("SELECT * FROM chapter_beat_cards WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(scope.projectId, scope.branchId, chapterId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      projectId: String(row.project_id),
      branchId: String(row.branch_id),
      chapterId: String(row.chapter_id),
      chapterOrder: Number(row.chapter_order),
      cardVersion: Number(row.card_version ?? 1),
      status: String(row.status) as ChapterBeatCardStatus,
      coreGoal: String(row.core_goal ?? ""),
      beats: this.#parseStringArray(row.beats_json),
      povChoiceAndEmotion: String(row.pov_choice_and_emotion ?? ""),
      mustHonorRules: this.#parseStringArray(row.must_honor_rules_json),
      forbiddenSpoilers: this.#parseStringArray(row.forbidden_spoilers_json),
      targetLoopIds: this.#parseStringArray(row.target_loop_ids_json),
      updatedAt: Number(row.updated_at)
    };
  }

  commitChapterConsolidation(input: CommitChapterConsolidationInput): ChapterConsolidationResult {
    return this.#inTransaction(() => {
      if (input.requestSeq !== undefined) {
        const leaseRow = this.#db
          .prepare(
            `SELECT last_seq FROM chapter_consolidation_leases
             WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = ?`
          )
          .get(input.scope.projectId, input.scope.branchId, input.chapterId, input.digest.authorityTier) as
          | { last_seq: number }
          | undefined;
        if (!leaseRow || Number(leaseRow.last_seq) !== input.requestSeq) {
          throw new Error(
            `STALE_CONSOLIDATION: superseded by newer consolidation request (expected seq ${input.requestSeq}, actual ${leaseRow?.last_seq ?? "none"}).`
          );
        }
      }

      const draftRow = this.#db
        .prepare(
          "SELECT draft_version, content FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?"
        )
        .get(input.scope.projectId, input.scope.branchId, input.chapterId) as
        | { draft_version: number; content: string }
        | undefined;
      const actualVersion = draftRow ? Number(draftRow.draft_version) : 0;
      if (actualVersion !== input.expectedDraftVersion) {
        throw new Error(
          `STALE_CONSOLIDATION: expected draftVersion ${input.expectedDraftVersion}, actual ${actualVersion}.`
        );
      }
      if (draftRow) {
        const actualHash = computeWorkingTextHash(draftRow.content);
        if (actualHash !== input.expectedContentHash) {
          throw new Error("STALE_CONSOLIDATION: working draft content changed while consolidation was running.");
        }
      } else if (input.expectedAcceptedRevisionId) {
        const headRow = this.#db
          .prepare(
            `SELECT sr.id, sr.content_hash FROM accepted_source_heads h
             JOIN source_revisions sr ON sr.id = h.source_revision_id
             WHERE h.project_id = ? AND h.branch_id = ? AND h.chapter_id = ?`
          )
          .get(input.scope.projectId, input.scope.branchId, input.chapterId) as
          | { id: string; content_hash: string }
          | undefined;
        if (!headRow || headRow.id !== input.expectedAcceptedRevisionId || headRow.content_hash !== input.expectedContentHash) {
          throw new Error("STALE_CONSOLIDATION: accepted fallback source changed while consolidation was running.");
        }
      }

      this.#db
        .prepare(
          "DELETE FROM temporal_wiki_progressions WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = 'DRAFT'"
        )
        .run(input.scope.projectId, input.scope.branchId, input.chapterId);

      const appliedProgressions: WikiProgressionEntry[] = [];
      for (const prog of input.progressions) {
        appliedProgressions.push(
          this.appendProgression(prog.entryId, input.scope, {
            chapterId: input.chapterId,
            chapterOrder: input.chapterOrder,
            authorityTier: "DRAFT",
            summary: prog.summary,
            ...(prog.evidenceQuote ? { evidenceQuote: prog.evidenceQuote } : {}),
            sourceHash: prog.sourceHash
          })
        );
      }

      // Sync chapter evidence for PENDING proposals: delete stale evidences from this chapter, upsert current ones
      const activeLowerTitles = new Set(input.proposals.map((p) => p.title.trim().toLowerCase()));
      const existingChEvidences = this.#db
        .prepare(
          `SELECT wpe.proposal_id, p.title, p.status
           FROM wiki_proposal_evidences wpe
           JOIN wiki_entity_proposals p ON p.id = wpe.proposal_id
           WHERE wpe.project_id = ? AND wpe.branch_id = ? AND wpe.chapter_id = ?`
        )
        .all(input.scope.projectId, input.scope.branchId, input.chapterId) as Array<{
          proposal_id: string;
          title: string;
          status: string;
        }>;

      const affectedProposalIds = new Set<string>();
      for (const ev of existingChEvidences) {
        if (!activeLowerTitles.has(ev.title.trim().toLowerCase())) {
          this.#db
            .prepare("DELETE FROM wiki_proposal_evidences WHERE proposal_id = ? AND chapter_id = ?")
            .run(ev.proposal_id, input.chapterId);
          if (ev.status === "PENDING") {
            affectedProposalIds.add(ev.proposal_id);
          }
        }
      }

      const createdProposals: WikiEntityProposal[] = [];
      for (const propInput of input.proposals) {
        const prop = this.upsertWikiProposal({
          ...propInput,
          sourceDraftVersion: propInput.sourceDraftVersion ?? input.expectedDraftVersion,
          sourceContentHash: propInput.sourceContentHash ?? input.expectedContentHash
        });
        if (prop.status === "PENDING") {
          createdProposals.push(prop);
        }
      }

      const now = Date.now();
      for (const propId of affectedProposalIds) {
        const surviving = this.#db
          .prepare(
            `SELECT * FROM wiki_proposal_evidences
             WHERE proposal_id = ?
             ORDER BY chapter_order DESC, updated_at DESC
             LIMIT 1`
          )
          .get(propId) as Record<string, unknown> | undefined;
        if (surviving) {
          this.#db
            .prepare(
              `UPDATE wiki_entity_proposals
               SET source_chapter_id = ?,
                   source_chapter_order = ?,
                   source_draft_version = ?,
                   source_content_hash = ?,
                   summary = COALESCE(NULLIF(?, ''), summary),
                   evidence_quote = ?,
                   evidence_status = 'VALID',
                   updated_at = ?
               WHERE id = ? AND status = 'PENDING'`
            )
            .run(
              String(surviving.chapter_id),
              Number(surviving.chapter_order),
              Number(surviving.source_draft_version ?? 0),
              String(surviving.source_content_hash ?? ""),
              String(surviving.summary ?? ""),
              surviving.evidence_quote ? String(surviving.evidence_quote) : null,
              now,
              propId
            );
        } else {
          this.#db
            .prepare(
              "UPDATE wiki_entity_proposals SET evidence_status = 'EXPIRED', updated_at = ? WHERE id = ? AND status = 'PENDING'"
            )
            .run(now, propId);
        }
      }

      const digest = this.saveChapterDigest(input.digest);
      this.replaceChapterParagraphChunks(
        input.scope,
        input.chapterId,
        "DRAFT",
        input.chapterOrder,
        input.chapterTitle,
        input.expectedContentHash,
        input.chunks
      );

      const fullResult: ChapterConsolidationResult = {
        digest,
        appliedProgressions,
        suggestedNewEntries: input.suggestedNewEntries ?? [],
        ...(input.skippedProgressions && input.skippedProgressions.length > 0
          ? { skippedProgressions: input.skippedProgressions }
          : {}),
        ...(createdProposals.length > 0 ? { createdProposals } : {}),
        usedLlm: input.usedLlm ?? false,
        promotedToCanon: input.promotedToCanon ?? input.digest.authorityTier === "CANON"
      };
      if (input.operationId) {
        const sourceKey =
          input.sourceKey ??
          (input.expectedAcceptedRevisionId && input.expectedDraftVersion === 0
            ? `draft-fallback:${input.scope.projectId}:${input.scope.branchId}:${input.chapterId}:${input.expectedAcceptedRevisionId}:${input.expectedContentHash}`
            : `draft:${input.scope.projectId}:${input.scope.branchId}:${input.chapterId}:v${input.expectedDraftVersion}:${input.expectedContentHash}`);
        const resultJson = JSON.stringify(fullResult);
        this.#db
          .prepare(
            `INSERT INTO chapter_consolidation_operations (
               project_id, branch_id, chapter_id, authority_tier, operation_id,
               source_key, request_seq, result_json, status, receipt_version, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', 2, ?)
             ON CONFLICT(project_id, branch_id, chapter_id, authority_tier, operation_id) DO UPDATE SET
               result_json = excluded.result_json,
               status = 'COMPLETED',
               receipt_version = 2`
          )
          .run(
            input.scope.projectId,
            input.scope.branchId,
            input.chapterId,
            input.digest.authorityTier,
            input.operationId,
            sourceKey,
            input.requestSeq ?? 1,
            resultJson,
            now
          );
        this.#db
          .prepare(
            `INSERT INTO chapter_consolidation_leases (
               project_id, branch_id, chapter_id, authority_tier, last_seq,
               last_operation_id, last_source_key, last_result_json, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(project_id, branch_id, chapter_id, authority_tier) DO UPDATE SET
               last_operation_id = excluded.last_operation_id,
               last_source_key = excluded.last_source_key,
               last_result_json = excluded.last_result_json,
               updated_at = excluded.updated_at`
          )
          .run(
            input.scope.projectId,
            input.scope.branchId,
            input.chapterId,
            input.digest.authorityTier,
            input.requestSeq ?? 1,
            input.operationId,
            sourceKey,
            resultJson,
            now
          );
      }

      return fullResult;
    });
  }

  commitCanonChapterConsolidation(input: CommitCanonConsolidationInput): ChapterConsolidationResult {
    return this.#inTransaction(() => {
      if (input.requestSeq !== undefined) {
        const leaseRow = this.#db
          .prepare(
            `SELECT last_seq FROM chapter_consolidation_leases
             WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = 'CANON'`
          )
          .get(input.scope.projectId, input.scope.branchId, input.chapterId) as
          | { last_seq: number }
          | undefined;
        if (!leaseRow || Number(leaseRow.last_seq) !== input.requestSeq) {
          throw new Error(
            `STALE_CANON_SOURCE: superseded by newer CANON consolidation request (expected seq ${input.requestSeq}, actual ${leaseRow?.last_seq ?? "none"}).`
          );
        }
      }

      if (
        input.digest.projectId !== input.scope.projectId ||
        input.digest.branchId !== input.scope.branchId ||
        input.digest.chapterId !== input.chapterId
      ) {
        throw new Error("CANON_DIGEST_SCOPE_MISMATCH: digest scope does not match commit scope.");
      }

      const sourceRow = this.#db
        .prepare(
          `SELECT sr.id, sr.content, sr.content_hash FROM accepted_source_heads h
           JOIN source_revisions sr ON sr.id = h.source_revision_id
           JOIN source_revision_events sre ON sre.event_id = h.accepted_event_id AND sre.state = 'ACCEPTED'
           WHERE h.project_id = ? AND h.branch_id = ? AND h.chapter_id = ?
           LIMIT 1`
        )
        .get(input.scope.projectId, input.scope.branchId, input.chapterId) as
        | { id: string; content: string; content_hash: string }
        | undefined;
      if (!sourceRow || sourceRow.id !== input.expectedAcceptedRevisionId) {
        throw new Error(
          `STALE_CANON_SOURCE: expected accepted revision '${input.expectedAcceptedRevisionId}', actual '${sourceRow?.id ?? "none"}'.`
        );
      }
      const actualHash = computeWorkingTextHash(sourceRow.content);
      if (actualHash !== sourceRow.content_hash || actualHash !== input.expectedContentHash) {
        throw new Error("STALE_CANON_SOURCE: accepted source content hash mismatch.");
      }

      // Validate chunks strictly against accepted source paragraphs & CANON entries in scope
      const expectedParagraphs = sourceRow.content
        .split(/\r?\n+/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      if (input.chunks.length !== expectedParagraphs.length) {
        throw new Error(
          `CANON_CHUNK_MISMATCH: expected ${expectedParagraphs.length} paragraphs from accepted source, got ${input.chunks.length}.`
        );
      }
      const canonEntryRows = this.#db
        .prepare("SELECT id FROM temporal_wiki_entries WHERE project_id = ? AND branch_id = ? AND authority_tier = 'CANON'")
        .all(input.scope.projectId, input.scope.branchId) as Array<{ id: string }>;
      const canonEntryIds = new Set(canonEntryRows.map((r) => String(r.id)));

      for (let i = 0; i < expectedParagraphs.length; i++) {
        const chunk = input.chunks[i]!;
        if (chunk.paragraphIndex !== i + 1 || chunk.text !== expectedParagraphs[i]) {
          throw new Error(`CANON_CHUNK_MISMATCH: paragraph #${i + 1} does not match accepted source text.`);
        }
        for (const eid of chunk.entityIds) {
          if (!canonEntryIds.has(eid)) {
            throw new Error(`CANON_CHUNK_MISMATCH: entity '${eid}' is not a CANON entry in scope.`);
          }
        }
      }

      for (const prog of input.progressions) {
        if (!canonEntryIds.has(prog.entryId)) {
          throw new Error(`CANON_PROGRESSION_INVALID_TARGET: entry '${prog.entryId}' is not a CANON entry in scope.`);
        }
        this.#verifyAcceptedCanonSource(input.scope, input.chapterId, {
          expectedRevisionId: input.expectedAcceptedRevisionId,
          expectedSourceHash: prog.sourceHash,
          expectedChapterOrder: input.chapterOrder,
          evidenceQuote: prog.evidenceQuote,
          requireSourceHash: true,
          requireEvidenceQuote: true
        });
      }

      this.#db
        .prepare(
          "DELETE FROM temporal_wiki_progressions WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = 'CANON' AND origin = 'CONSOLIDATION'"
        )
        .run(input.scope.projectId, input.scope.branchId, input.chapterId);

      const appliedProgressions: WikiProgressionEntry[] = [];
      for (const prog of input.progressions) {
        appliedProgressions.push(
          this.appendProgression(prog.entryId, input.scope, {
            chapterId: input.chapterId,
            chapterOrder: input.chapterOrder,
            authorityTier: "CANON",
            summary: prog.summary,
            ...(prog.evidenceQuote ? { evidenceQuote: prog.evidenceQuote } : {}),
            sourceHash: prog.sourceHash,
            origin: "CONSOLIDATION"
          })
        );
      }

      const digest = this.saveChapterDigest({
        ...input.digest,
        authorityTier: "CANON",
        lifecycleState: "CANON_LOCKED",
        revisionId: sourceRow.id,
        contentHash: actualHash
      });

      this.replaceChapterParagraphChunks(
        input.scope,
        input.chapterId,
        "CANON",
        input.chapterOrder,
        input.chapterTitle,
        actualHash,
        input.chunks
      );

      // Only remove DRAFT overlay if working_drafts does NOT hold a newer unaccepted draft
      const workingRow = this.#db
        .prepare("SELECT content FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
        .get(input.scope.projectId, input.scope.branchId, input.chapterId) as { content: string } | undefined;
      if (!workingRow || computeWorkingTextHash(workingRow.content) === actualHash) {
        this.#db
          .prepare(
            "DELETE FROM chapter_digest_overlays WHERE project_id = ? AND branch_id = ? AND chapter_id = ? AND authority_tier = 'DRAFT' AND content_hash = ?"
          )
          .run(input.scope.projectId, input.scope.branchId, input.chapterId, actualHash);
      }

      const fullCanonResult: ChapterConsolidationResult = {
        digest,
        appliedProgressions,
        suggestedNewEntries: input.suggestedNewEntries ?? [],
        ...(input.skippedProgressions && input.skippedProgressions.length > 0
          ? { skippedProgressions: input.skippedProgressions }
          : {}),
        usedLlm: input.usedLlm ?? false,
        promotedToCanon: true
      };

      if (input.operationId) {
        const now = Date.now();
        const sourceKey =
          input.sourceKey ?? `canon:${input.scope.projectId}:${input.scope.branchId}:${input.chapterId}:${sourceRow.id}:${actualHash}`;
        const resultJson = JSON.stringify(fullCanonResult);
        this.#db
          .prepare(
            `INSERT INTO chapter_consolidation_operations (
               project_id, branch_id, chapter_id, authority_tier, operation_id,
               source_key, request_seq, result_json, status, receipt_version, created_at
             ) VALUES (?, ?, ?, 'CANON', ?, ?, ?, ?, 'COMPLETED', 2, ?)
             ON CONFLICT(project_id, branch_id, chapter_id, authority_tier, operation_id) DO UPDATE SET
               result_json = excluded.result_json,
               status = 'COMPLETED',
               receipt_version = 2`
          )
          .run(
            input.scope.projectId,
            input.scope.branchId,
            input.chapterId,
            input.operationId,
            sourceKey,
            input.requestSeq ?? 1,
            resultJson,
            now
          );
        this.#db
          .prepare(
            `INSERT INTO chapter_consolidation_leases (
               project_id, branch_id, chapter_id, authority_tier, last_seq,
               last_operation_id, last_source_key, last_result_json, updated_at
             ) VALUES (?, ?, ?, 'CANON', ?, ?, ?, ?, ?)
             ON CONFLICT(project_id, branch_id, chapter_id, authority_tier) DO UPDATE SET
               last_operation_id = excluded.last_operation_id,
               last_source_key = excluded.last_source_key,
               last_result_json = excluded.last_result_json,
               updated_at = excluded.updated_at`
          )
          .run(
            input.scope.projectId,
            input.scope.branchId,
            input.chapterId,
            input.requestSeq ?? 1,
            input.operationId,
            sourceKey,
            resultJson,
            now
          );
      }

      return fullCanonResult;
    });
  }
}
