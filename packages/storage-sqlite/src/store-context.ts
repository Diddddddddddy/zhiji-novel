import type { DatabaseSync } from "node:sqlite";
import type {
  ContextPackage,
  ProjectBranch
} from "@narrative-os/contracts";

export class SqliteContextStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  saveContextPackage(pkg: ContextPackage): void {
    const cacheKey = pkg.requestId;
    const now = Date.now();

    const parts = cacheKey.split(":");
    const projectId = pkg.projectId ?? parts[0] ?? "";
    const branchId = pkg.branchId ?? parts[1] ?? "";

    this.#db.prepare(`
      INSERT OR REPLACE INTO context_cache (
        cache_key, project_id, branch_id, canon_revision_id,
        design_revision_id, plan_revision_id, knowledge_version,
        boundary_chapter_id, profile, package_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cacheKey,
      projectId,
      branchId,
      pkg.revisionsUsed.canonRevisionId ?? null,
      pkg.revisionsUsed.designRevisionId ?? null,
      pkg.revisionsUsed.planRevisionId ?? null,
      pkg.revisionsUsed.knowledgeVersion ?? null,
      pkg.boundaryChapterId,
      pkg.profile,
      JSON.stringify(pkg),
      now
    );
  }

  getContextPackage(cacheKey: string): ContextPackage | null {
    const row = this.#db.prepare(`
      SELECT package_json FROM context_cache WHERE cache_key = ?
    `).get(cacheKey) as any;
    if (!row) return null;

    return JSON.parse(row.package_json);
  }

  invalidateContextCache(
    scope: ProjectBranch,
    filter?: { canonRevisionId?: string; designRevisionId?: string; planRevisionId?: string }
  ): void {
    if (filter?.canonRevisionId) {
      this.#db.prepare(`
        DELETE FROM context_cache
        WHERE project_id = ? AND branch_id = ? AND canon_revision_id = ?
      `).run(scope.projectId, scope.branchId, filter.canonRevisionId);
    } else if (filter?.designRevisionId) {
      this.#db.prepare(`
        DELETE FROM context_cache
        WHERE project_id = ? AND branch_id = ? AND design_revision_id = ?
      `).run(scope.projectId, scope.branchId, filter.designRevisionId);
    } else if (filter?.planRevisionId) {
      this.#db.prepare(`
        DELETE FROM context_cache
        WHERE project_id = ? AND branch_id = ? AND plan_revision_id = ?
      `).run(scope.projectId, scope.branchId, filter.planRevisionId);
    } else {
      this.#db.prepare(`
        DELETE FROM context_cache
        WHERE project_id = ? AND branch_id = ?
      `).run(scope.projectId, scope.branchId);
    }
  }
}
