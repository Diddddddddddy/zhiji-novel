import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  NarrativeAuthorityError,
  type BranchRecord,
  type ChapterRecord,
  type LegacyObjectMapping,
  type NarrativeScope,
  type ProjectBranch,
  type ProjectRecord
  , type ProjectMetadata
} from "@narrative-os/contracts";

type Row = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "");
const number = (value: unknown) => Number(value ?? 0);

export interface ProjectDirectorySummaryBase {
  readonly project: ProjectRecord;
  readonly metadata: ProjectMetadata;
  readonly defaultBranchId: string;
  readonly chapterCount: number;
  readonly workingWordCount: number;
  readonly acceptedWordCount: number;
  readonly lastEditedAt: number;
}

export class SqliteProjectDirectoryStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  createProject(requestId: string, name: string, defaultBranchName = "main"): { project: ProjectRecord; branch: BranchRecord } {
    const normalizedName = name.trim();
    if (!normalizedName) throw new NarrativeAuthorityError("VALIDATION_FAILED", "Project name is required");
    const request = JSON.stringify({ name: normalizedName, defaultBranchName });
    const prior = this.#db.prepare(`SELECT command_kind, request_json, result_json FROM runtime_command_results WHERE request_id = ?`)
      .get(requestId) as Row | undefined;
    if (prior) {
      if (prior.command_kind !== "PROJECT_CREATE" || prior.request_json !== request) {
        throw new NarrativeAuthorityError("IDEMPOTENCY_CONFLICT", "Request ID was already used with different project input");
      }
      return JSON.parse(text(prior.result_json)) as { project: ProjectRecord; branch: BranchRecord };
    }
    const projectId = `prj-${randomUUID()}`;
    const branchId = `br-${randomUUID()}`;
    const now = Date.now();
    let result: { project: ProjectRecord; branch: BranchRecord };
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db.prepare(`INSERT INTO narrative_projects(project_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`)
        .run(projectId, normalizedName, now, now);
      this.#db.prepare(`INSERT INTO narrative_branches(project_id, branch_id, name, is_default, created_at) VALUES (?, ?, ?, 1, ?)`)
        .run(projectId, branchId, defaultBranchName.trim() || "main", now);
      this.#db.prepare(`INSERT INTO project_metadata(project_id, display_title, tags_json, lifecycle_status, updated_at) VALUES (?, ?, '[]', 'DRAFTING', ?)`)
        .run(projectId, normalizedName, now);
      result = {
        project: { projectId, name: normalizedName, createdAt: now, updatedAt: now },
        branch: { projectId, branchId, name: defaultBranchName.trim() || "main", isDefault: true, createdAt: now }
      };
      this.#db.prepare(`INSERT INTO runtime_command_results(request_id, command_kind, request_json, result_json, created_at) VALUES (?, 'PROJECT_CREATE', ?, ?, ?)`)
        .run(requestId, request, JSON.stringify(result), now);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return result!;
  }

  registerProject(projectId: string, name: string): ProjectRecord {
    const now = Date.now();
    const existing = this.getProject(projectId);
    if (existing) {
      if (existing.name !== name) throw new NarrativeAuthorityError("IDEMPOTENCY_CONFLICT", "Project ID is already registered with different metadata");
      return existing;
    }
    this.#db.prepare(`INSERT INTO narrative_projects(project_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`)
      .run(projectId, name, now, now);
    return { projectId, name, createdAt: now, updatedAt: now };
  }

  registerBranch(input: { projectId: string; branchId: string; name: string; isDefault?: boolean }): BranchRecord {
    if (!this.getProject(input.projectId)) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", "Project is not registered");
    const existing = this.getBranch(input);
    if (existing) {
      if (existing.name !== input.name || (input.isDefault !== undefined && existing.isDefault !== input.isDefault)) {
        throw new NarrativeAuthorityError("IDEMPOTENCY_CONFLICT", "Branch ID is already registered with different metadata");
      }
      return existing;
    }
    const now = Date.now();
    const makeDefault = input.isDefault ?? this.listBranches(input.projectId).length === 0;
    if (makeDefault) {
      this.#db.prepare(`UPDATE narrative_branches SET is_default = 0 WHERE project_id = ?`).run(input.projectId);
    }
    this.#db.prepare(`INSERT INTO narrative_branches(project_id, branch_id, name, is_default, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(input.projectId, input.branchId, input.name, makeDefault ? 1 : 0, now);
    return { ...input, isDefault: makeDefault, createdAt: now };
  }

  registerChapter(input: NarrativeScope & { title: string; narrativeOrder?: number }): ChapterRecord {
    if (!this.getBranch(input)) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", "Branch is not registered");
    const existing = this.#db.prepare(`SELECT * FROM project_chapters WHERE project_id = ? AND branch_id = ? AND chapter_id = ?`)
      .get(input.projectId, input.branchId, input.chapterId) as Row | undefined;
    if (existing) return this.#chapter(existing);
    const order = input.narrativeOrder ?? this.nextChapterOrder(input);
    const now = Date.now();
    this.#db.prepare(`INSERT INTO project_chapters(project_id, branch_id, chapter_id, narrative_order, title, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(input.projectId, input.branchId, input.chapterId, order, input.title, now);
    return { ...input, narrativeOrder: order, createdAt: now };
  }

  updateChapterTitle(scope: NarrativeScope, title: string): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    this.#db
      .prepare(`UPDATE project_chapters SET title = ? WHERE project_id = ? AND branch_id = ? AND chapter_id = ?`)
      .run(trimmed, scope.projectId, scope.branchId, scope.chapterId);
  }

  createChapter(requestId: string, input: ProjectBranch & { title: string; narrativeOrder?: number }): ChapterRecord {
    const request = JSON.stringify(input);
    const prior = this.#db.prepare(`SELECT command_kind, request_json, result_json FROM runtime_command_results WHERE request_id = ?`)
      .get(requestId) as Row | undefined;
    if (prior) {
      if (prior.command_kind !== "CHAPTER_CREATE" || prior.request_json !== request) {
        throw new NarrativeAuthorityError("IDEMPOTENCY_CONFLICT", "Request ID was already used with different chapter input");
      }
      return JSON.parse(text(prior.result_json)) as ChapterRecord;
    }
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const chapter = this.registerChapter({
        ...input,
        chapterId: `ch-${randomUUID()}`
      });
      this.#db.prepare(`INSERT INTO runtime_command_results(request_id, command_kind, request_json, result_json, created_at) VALUES (?, 'CHAPTER_CREATE', ?, ?, ?)`)
        .run(requestId, request, JSON.stringify(chapter), Date.now());
      this.#db.exec("COMMIT");
      return chapter;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  putLegacyMapping(input: Omit<LegacyObjectMapping, "createdAt">): LegacyObjectMapping {
    const existing = this.getLegacyMapping(input.sourceSystem, input.externalType, input.externalId, input.sourceVersion);
    if (existing) {
      if (existing.targetType !== input.targetType || existing.targetId !== input.targetId || JSON.stringify(existing.metadata) !== JSON.stringify(input.metadata)) {
        throw new NarrativeAuthorityError("IDEMPOTENCY_CONFLICT", "Legacy identity is already mapped to a different target");
      }
      return existing;
    }
    const createdAt = Date.now();
    this.#db.prepare(`INSERT INTO legacy_object_mappings
      (source_system, external_type, external_id, target_type, target_id, source_version, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.sourceSystem, input.externalType, input.externalId, input.targetType, input.targetId, input.sourceVersion, JSON.stringify(input.metadata), createdAt);
    return { ...input, createdAt };
  }

  getLegacyMapping(sourceSystem: string, externalType: string, externalId: string, sourceVersion = ""): LegacyObjectMapping | null {
    const row = this.#db.prepare(`SELECT * FROM legacy_object_mappings
      WHERE source_system = ? AND external_type = ? AND external_id = ? AND source_version = ?`)
      .get(sourceSystem, externalType, externalId, sourceVersion) as Row | undefined;
    if (!row) return null;
    return {
      sourceSystem: text(row.source_system),
      externalType: text(row.external_type),
      externalId: text(row.external_id),
      sourceVersion: text(row.source_version),
      targetType: text(row.target_type) as LegacyObjectMapping["targetType"],
      targetId: text(row.target_id),
      metadata: JSON.parse(text(row.metadata_json)) as Record<string, unknown>,
      createdAt: number(row.created_at)
    };
  }

  listProjects(): ProjectRecord[] {
    return (this.#db.prepare(`SELECT * FROM narrative_projects ORDER BY updated_at DESC, project_id`).all() as Row[]).map(this.#project);
  }

  updateProjectMetadata(input: Omit<ProjectMetadata, "updatedAt">): ProjectMetadata {
    if (!this.getProject(input.projectId)) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", "Project is not registered");
    if (!input.displayTitle.trim()) throw new NarrativeAuthorityError("VALIDATION_FAILED", "Project display title is required");
    if (input.targetWordCount !== null && (!Number.isInteger(input.targetWordCount) || input.targetWordCount < 0)) {
      throw new NarrativeAuthorityError("VALIDATION_FAILED", "Target word count must be a non-negative integer");
    }
    const now = Date.now();
    this.#db.prepare(`INSERT INTO project_metadata(project_id, display_title, cover_asset_ref, genre, tags_json, synopsis, target_word_count, lifecycle_status, last_opened_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET display_title=excluded.display_title, cover_asset_ref=excluded.cover_asset_ref,
      genre=excluded.genre, tags_json=excluded.tags_json, synopsis=excluded.synopsis, target_word_count=excluded.target_word_count,
      lifecycle_status=excluded.lifecycle_status, last_opened_at=excluded.last_opened_at, updated_at=excluded.updated_at`)
      .run(input.projectId, input.displayTitle.trim(), input.coverAssetRef, input.genre, JSON.stringify([...input.tags]), input.synopsis,
        input.targetWordCount, input.lifecycleStatus, input.lastOpenedAt, now);
    this.#db.prepare(`UPDATE narrative_projects SET updated_at = ? WHERE project_id = ?`).run(now, input.projectId);
    return { ...input, displayTitle: input.displayTitle.trim(), tags: [...input.tags], updatedAt: now };
  }

  /** Directory-owned data only. Runtime composes review, drift, and revisions. */
  getProjectSummaryBase(projectId: string): ProjectDirectorySummaryBase | null {
    const project = this.getProject(projectId);
    if (!project) return null;
    const metadataRow = this.#db.prepare(`SELECT * FROM project_metadata WHERE project_id = ?`).get(projectId) as Row | undefined;
    const defaultBranch = this.#db.prepare(`SELECT branch_id FROM narrative_branches WHERE project_id = ? AND is_default = 1`).get(projectId) as Row | undefined;
    if (!defaultBranch) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", "Project default branch is missing");
    const defaultBranchId = text(defaultBranch.branch_id);
    const counts = this.#db.prepare(`SELECT
      (SELECT COUNT(*) FROM project_chapters WHERE project_id = ? AND branch_id = ?) AS chapter_count,
      (SELECT COALESCE(SUM(LENGTH(content)), 0) FROM working_drafts WHERE project_id = ? AND branch_id = ?) AS working_words,
      (SELECT COALESCE(SUM(LENGTH(source.content)), 0)
         FROM accepted_source_heads head
         JOIN source_revisions source ON source.id = head.source_revision_id
        WHERE head.project_id = ? AND head.branch_id = ?) AS accepted_words,
      (SELECT COALESCE(MAX(updated_at), 0) FROM working_drafts WHERE project_id = ? AND branch_id = ?) AS draft_edited_at,
      (SELECT COALESCE(MAX(accepted_at), 0) FROM accepted_source_heads WHERE project_id = ? AND branch_id = ?) AS accepted_edited_at`)
      .get(projectId, defaultBranchId, projectId, defaultBranchId, projectId, defaultBranchId,
        projectId, defaultBranchId, projectId, defaultBranchId) as Row;
    const metadata = metadataRow ? this.#metadata(metadataRow) : { projectId, displayTitle: project.name, coverAssetRef: null, genre: null, tags: [], synopsis: null, targetWordCount: null, lifecycleStatus: "DRAFTING" as const, lastOpenedAt: null, updatedAt: project.updatedAt };
    return {
      project, metadata, defaultBranchId,
      chapterCount: number(counts.chapter_count), workingWordCount: number(counts.working_words),
      acceptedWordCount: number(counts.accepted_words),
      lastEditedAt: Math.max(project.updatedAt, metadata.updatedAt, number(counts.draft_edited_at), number(counts.accepted_edited_at))
    };
  }

  listBranches(projectId: string): BranchRecord[] {
    return (this.#db.prepare(`SELECT * FROM narrative_branches WHERE project_id = ? ORDER BY is_default DESC, created_at, branch_id`).all(projectId) as Row[])
      .map(this.#branch);
  }

  listChapters(scope: ProjectBranch): ChapterRecord[] {
    return (this.#db.prepare(`SELECT * FROM project_chapters WHERE project_id = ? AND branch_id = ? ORDER BY narrative_order, chapter_id`)
      .all(scope.projectId, scope.branchId) as Row[]).map(this.#chapter);
  }

  getProject(projectId: string): ProjectRecord | null {
    const row = this.#db.prepare(`SELECT * FROM narrative_projects WHERE project_id = ?`).get(projectId) as Row | undefined;
    return row ? this.#project(row) : null;
  }

  getBranch(scope: ProjectBranch): BranchRecord | null {
    const row = this.#db.prepare(`SELECT * FROM narrative_branches WHERE project_id = ? AND branch_id = ?`)
      .get(scope.projectId, scope.branchId) as Row | undefined;
    return row ? this.#branch(row) : null;
  }

  readonly #project = (row: Row): ProjectRecord => ({
    projectId: text(row.project_id), name: text(row.name), createdAt: number(row.created_at), updatedAt: number(row.updated_at)
  });
  readonly #metadata = (row: Row): ProjectMetadata => ({
    projectId: text(row.project_id), displayTitle: text(row.display_title), coverAssetRef: row.cover_asset_ref ? text(row.cover_asset_ref) : null,
    genre: row.genre ? text(row.genre) : null, tags: JSON.parse(text(row.tags_json)) as string[], synopsis: row.synopsis ? text(row.synopsis) : null,
    targetWordCount: row.target_word_count === null ? null : number(row.target_word_count), lifecycleStatus: text(row.lifecycle_status) as ProjectMetadata["lifecycleStatus"],
    lastOpenedAt: row.last_opened_at === null ? null : number(row.last_opened_at), updatedAt: number(row.updated_at)
  });
  readonly #branch = (row: Row): BranchRecord => ({
    projectId: text(row.project_id), branchId: text(row.branch_id), name: text(row.name), isDefault: number(row.is_default) === 1, createdAt: number(row.created_at)
  });
  readonly #chapter = (row: Row): ChapterRecord => ({
    projectId: text(row.project_id), branchId: text(row.branch_id), chapterId: text(row.chapter_id), title: text(row.title), narrativeOrder: number(row.narrative_order), createdAt: number(row.created_at)
  });

  nextChapterOrder(scope: ProjectBranch): number {
    const row = this.#db.prepare(`SELECT COALESCE(MAX(narrative_order), 0) + 1 AS next_order FROM project_chapters WHERE project_id = ? AND branch_id = ?`)
      .get(scope.projectId, scope.branchId) as Row;
    return number(row.next_order);
  }
}
