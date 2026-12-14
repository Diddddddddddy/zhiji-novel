import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const projectId = process.argv[process.argv.indexOf("--project-id") + 1];
if (!projectId) throw new Error("Missing --project-id");
if (!process.argv.includes("--apply")) throw new Error("Pass --apply");
const root = process.cwd();
const dbPath = resolve(root, "data/narrative.db");
const backupDir = resolve(root, "data/backups");
mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15);
const backupPath = resolve(backupDir, `pre-single-book-${stamp}.db`);

const source = new DatabaseSync(dbPath, { readOnly: true });
const backup = new DatabaseSync(dbPath);
try {
  backup.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
} finally { backup.close(); source.close(); }
if (!existsSync(backupPath)) throw new Error("Backup failed");

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000");
db.exec("PRAGMA foreign_keys = OFF");
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
const projectTables = [];
for (const table of tables) {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((column) => column.name);
  if (columns.includes("project_id")) projectTables.push(table);
}
const report = { projectId, backupPath, projectTables: projectTables.length, deleted: {}, orphanDeletes: {}, ftsCleared: false };
db.exec("BEGIN IMMEDIATE");
try {
  const immutable = new Set(["knowledge_author_decisions"]);
  for (const table of projectTables) {
    if (table === "narrative_projects" || immutable.has(table)) continue;
    const result = db.prepare(`DELETE FROM "${table}" WHERE project_id <> ?`).run(projectId);
    if (Number(result.changes) > 0) report.deleted[table] = Number(result.changes);
  }
  report.immutableRetained = ["knowledge_author_decisions"];
  const projects = db.prepare("DELETE FROM narrative_projects WHERE project_id <> ?").run(projectId);
  report.deleted.narrative_projects = Number(projects.changes);
  let rounds = 0;
  while (rounds < 20) {
    const orphans = db.prepare("PRAGMA foreign_key_check").all();
    if (orphans.length === 0) break;
    for (const orphan of orphans) {
      const table = orphan.table;
      const rowid = orphan.rowid;
      if (!table || rowid === undefined) continue;
      const result = db.prepare(`DELETE FROM "${table}" WHERE rowid = ?`).run(rowid);
      if (Number(result.changes) > 0) report.orphanDeletes[table] = (report.orphanDeletes[table] ?? 0) + Number(result.changes);
    }
    rounds += 1;
  }
  const sessions = new Set(db.prepare("SELECT session_id FROM pi_session_registry WHERE project_id = ?").all(projectId).map((row) => row.session_id));
  const operations = new Set(db.prepare("SELECT operation_id FROM durable_operations WHERE project_id = ?").all(projectId).map((row) => row.operation_id));
  const artifacts = db.prepare("SELECT artifact_id, session_id, operation_id FROM narrative_artifacts").all();
  const removeArtifact = db.prepare("DELETE FROM narrative_artifacts WHERE artifact_id = ?");
  let removedArtifacts = 0;
  for (const artifact of artifacts) {
    if ((artifact.session_id && !sessions.has(artifact.session_id)) && (artifact.operation_id && !operations.has(artifact.operation_id))) {
      removedArtifacts += Number(removeArtifact.run(artifact.artifact_id).changes);
    }
  }
  report.orphanDeletes.narrative_artifacts = removedArtifacts;
  let cleanupRounds = 0;
  while (cleanupRounds < 20) {
    const orphans = db.prepare("PRAGMA foreign_key_check").all();
    if (orphans.length === 0) break;
    for (const orphan of orphans) {
      const table = orphan.table;
      const rowid = orphan.rowid;
      if (!table || rowid === undefined) continue;
      const result = db.prepare(`DELETE FROM "${table}" WHERE rowid = ?`).run(rowid);
      if (Number(result.changes) > 0) report.orphanDeletes[table] = (report.orphanDeletes[table] ?? 0) + Number(result.changes);
    }
    cleanupRounds += 1;
  }
  try { db.exec("DELETE FROM narrative_search_fts"); report.ftsCleared = true; } catch { report.ftsCleared = false; }
  const fk = db.prepare("PRAGMA foreign_key_check").all();
  if (fk.length > 0) throw new Error("FOREIGN_KEY_CHECK_FAILED: " + JSON.stringify(fk.slice(0, 10)));
  const integrity = db.prepare("PRAGMA integrity_check").get();
  if (integrity?.integrity_check !== "ok") throw new Error("INTEGRITY_CHECK_FAILED");
  db.exec("COMMIT");
  db.exec("VACUUM");
} catch (error) {
  try { db.exec("ROLLBACK"); } catch { /* already rolled back */ }
  throw error;
} finally { db.close(); }

report.projectsRemaining = (() => { const check = new DatabaseSync(dbPath, { readOnly: true }); try { return check.prepare("SELECT COUNT(*) c FROM narrative_projects").get().c; } finally { check.close(); } })();
report.sessionsRemaining = (() => { const check = new DatabaseSync(dbPath, { readOnly: true }); try { return check.prepare("SELECT COUNT(*) c FROM pi_session_registry").get().c; } finally { check.close(); } })();
report.size = statSync(dbPath).size;
const reportPath = resolve(backupDir, `single-book-${stamp}.json`);
writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ ...report, reportPath }, null, 2));
