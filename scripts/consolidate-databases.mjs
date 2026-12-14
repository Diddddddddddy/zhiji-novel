import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { migrateDatabase } from "../packages/storage-sqlite/dist/index.js";

const root = process.cwd();
const formalPath = resolve(root, "data/narrative.db");
const stage = process.argv.includes("--archive") ? "archive" : "prepare";
const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15);
const backupDir = resolve(root, "data/backups");
const backupPath = resolve(backupDir, `pre-db-consolidation-${stamp}.db`);
const reportPath = resolve(root, "data/backups", `db-consolidation-${stage}-${stamp}.json`);
const archiveRoot = resolve(root, "test-results/archive/2026-10-18/db-consolidation");

const sourceRoots = [
  "data/acceptance-data",
  "test-results/acceptance-evidence",
  "tests/fixtures/semantic-quality",
  ".tmp"
];

function walk(dir, out = [], depth = 8) {
  if (depth < 0) return out;
  let entries;
  try { entries = readdirSync(resolve(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "target", "resources", "screencast", "network", "playwright-artifacts-0"].includes(entry.name)) continue;
      walk(rel, out, depth - 1);
    } else if (entry.name.endsWith(".db")) out.push(rel);
  }
  return out;
}

const appDataRoot = process.env.APPDATA
  ? resolve(process.env.APPDATA, "io.narrativeos.studio", "acceptance-evidence")
  : null;

function repoSourceDatabases() {
  const files = [];
  for (const dir of sourceRoots) for (const file of walk(dir)) {
    if (file === "data/narrative.db" || file === "data/observability.db") continue;
    files.push(file);
  }
  return [...new Set(files)].sort();
}

function appDataSourceDatabases() {
  if (!appDataRoot || !existsSync(appDataRoot)) return [];
  return walk(appDataRoot).filter((file) => file.endsWith("narrative.db"));
}

function mergeSourceDatabases() {
  return [...new Set([...repoSourceDatabases(), ...appDataSourceDatabases()])].sort();
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function projectRows(path) {
  const db = new DatabaseSync(resolve(root, path), { readOnly: true });
  try {
    try {
      return db.prepare("SELECT project_id, name, created_at, updated_at FROM narrative_projects").all();
    } catch {
      return [];
    }
  } finally { db.close(); }
}

function labelFor(path) {
  const normalized = path.replaceAll("\\", "/");
  if (appDataRoot && normalized.startsWith(appDataRoot.replaceAll("\\", "/"))) {
    return normalized.slice(appDataRoot.replaceAll("\\", "/").length + 1).replace(/\/narrative\.db$/, "").replace(/[^a-zA-Z0-9._-]+/g, "-");
  }
  return normalized
    .replace(/\/narrative\.db$/, "")
    .replace(/^test-results\/acceptance-evidence\//, "")
    .replace(/^data\/acceptance-data\//, "acceptance/")
    .replace(/^tests\/fixtures\/semantic-quality\//, "fixture/")
    .replace(/^\.tmp\//, "tmp/")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info("${table}")`).all().map((column) => column.name);
}

function tableList(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
}

function quote(value) {
  return '"' + String(value).replaceAll('"', '""') + '"';
}

function insertRows(db, table, rows, targetColumns) {
  if (rows.length === 0) return 0;
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?").get(table)?.sql ?? "";
  const omitAutoSequence = /sequence\s+INTEGER PRIMARY KEY AUTOINCREMENT/i.test(tableSql);
  const sourceColumns = Object.keys(rows[0]);
  const columns = sourceColumns.filter((column) => targetColumns.has(column) && !(omitAutoSequence && column === "sequence"));
  if (columns.length === 0) return 0;
  const sql = `INSERT OR IGNORE INTO "${table}" (${columns.map(quote).join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
  const statement = db.prepare(sql);
  let inserted = 0;
  for (const row of rows) {
    const result = statement.run(...columns.map((column) => row[column]));
    if (Number(result.changes) > 0) inserted += 1;
  }
  return inserted;
}

function remember(store, table, rows) {
  const columns = new Map();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (value === null || value === undefined) continue;
      const set = columns.get(key) ?? new Set();
      set.add(value);
      columns.set(key, set);
    }
  }
  store.set(table, columns);
}

function valuesFor(store, table, column) {
  return store.get(table)?.get(column) ?? new Set();
}

function selectIn(db, table, column, values, limit = 400) {
  const list = [...values];
  if (list.length === 0) return [];
  const result = [];
  for (let i = 0; i < list.length; i += limit) {
    const chunk = list.slice(i, i + limit);
    const rows = db.prepare(`SELECT * FROM "${table}" WHERE "${column}" IN (${chunk.map(() => "?").join(",")})`).all(...chunk);
    result.push(...rows);
  }
  return result;
}

function prepare() {
  if (!existsSync(formalPath)) throw new Error("Formal database is missing");
  mkdirSync(backupDir, { recursive: true });
  if (existsSync(backupPath)) throw new Error("Backup already exists: " + backupPath);
  const before = new DatabaseSync(formalPath, { readOnly: true });
  const backup = new DatabaseSync(formalPath);
  try {
    const escaped = backupPath.replaceAll("'", "''");
    backup.exec(`VACUUM INTO '${escaped}'`);
    backup.exec("PRAGMA busy_timeout = 5000");
    migrateDatabase(backup);
  } finally {
    backup.close();
    before.close();
  }
  if (!existsSync(backupPath)) throw new Error("Backup was not created");
  const check = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const integrity = check.prepare("PRAGMA integrity_check").get();
    if (integrity?.integrity_check !== "ok") throw new Error("Backup integrity check failed");
  } finally { check.close(); }

  const db = new DatabaseSync(formalPath);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = OFF");
  const existing = new Set(db.prepare("SELECT project_id FROM narrative_projects").all().map((row) => row.project_id));
  const sources = mergeSourceDatabases();
  const sourceProjects = [];
  const seen = new Map();
  for (const source of sources) {
    for (const project of projectRows(source)) {
      if (existing.has(project.project_id)) continue;
      if (seen.has(project.project_id)) continue;
      seen.set(project.project_id, { source, project });
      sourceProjects.push({ source, project });
    }
  }
  const nameCounts = new Map();
  for (const row of db.prepare("SELECT name FROM narrative_projects").all()) nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
  for (const item of sourceProjects) nameCounts.set(item.project.name, (nameCounts.get(item.project.name) ?? 0) + 1);

  const imported = [];
  const report = { stage, backupPath, formalPath, sources, importedProjects: [], skippedDuplicateProjects: [], warnings: [], tableCounts: {} };
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of sourceProjects) {
      const sourcePath = resolve(root, item.source);
      const source = new DatabaseSync(sourcePath, { readOnly: true });
      try {
        if (source.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
          report.warnings.push("SOURCE_INTEGRITY_FAILED:" + item.source);
          continue;
        }
        const label = labelFor(item.source);
        const duplicateName = (nameCounts.get(item.project.name) ?? 0) > 1;
        const displayName = duplicateName ? `${item.project.name} · ${label}` : item.project.name;
        db.prepare("INSERT OR IGNORE INTO narrative_projects (project_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
          .run(item.project.project_id, displayName, item.project.created_at, item.project.updated_at);
        db.prepare("INSERT OR IGNORE INTO project_metadata (project_id, display_title, tags_json, lifecycle_status, updated_at, synopsis) VALUES (?, ?, ?, 'DRAFTING', ?, ?)")
          .run(item.project.project_id, displayName, JSON.stringify(["TEST_IMPORT", "source:" + label]), item.project.updated_at, "Imported test project from " + item.source);

        const tables = tableList(source);
        const skip = new Set(["schema_migrations", "sqlite_sequence", "narrative_projects", "prompt_revisions", "prompt_active_heads", "idempotency_keys", "idempotent_side_effects", "legacy_object_mappings", "runtime_command_results"]);
        const targetTables = new Set(tableList(db));
        const targetColumns = new Map([...targetTables].map((table) => [table, new Set(tableColumns(db, table))]));
        const remembered = new Map();
        const projectTables = tables.filter((table) => !skip.has(table) && !/fts/.test(table) && tableColumns(source, table).includes("project_id"));
        for (const table of projectTables) {
          const rows = source.prepare(`SELECT * FROM "${table}" WHERE project_id = ?`).all(item.project.project_id);
          const inserted = insertRows(db, table, rows, targetColumns.get(table) ?? new Set());
          if (rows.length > 0) remember(remembered, table, rows);
          report.tableCounts[table] = (report.tableCounts[table] ?? 0) + inserted;
        }

        const operationIds = valuesFor(remembered, "durable_operations", "operation_id");
        const sessionIds = new Set([
          ...valuesFor(remembered, "pi_session_registry", "session_id"),
          ...valuesFor(remembered, "agent_console_sessions", "session_id")
        ]);
        const artifactIds = new Set();

        const special = {
          narrative_artifacts: (row) => (sessionIds.has(row.session_id) || operationIds.has(row.operation_id)),
          operation_checkpoints: (row) => operationIds.has(row.operation_id),
          operation_events: (row) => operationIds.has(row.operation_id),
          idempotency_keys: (row) => operationIds.has(row.operation_id),
          idempotent_side_effects: (row) => operationIds.has(row.operation_id),
          artifact_apply_attempts: (row) => artifactIds.has(row.artifact_id),
          workspace_relations: (row) => artifactIds.has(row.from_artifact_id) || artifactIds.has(row.to_artifact_id)
        };

        let progress = true;
        while (progress) {
          progress = false;
          for (const table of tables) {
            if (skip.has(table) || table === "narrative_projects" || /fts/.test(table)) continue;
            if (projectTables.includes(table)) continue;
            if (remembered.has(table)) continue;
            const fks = source.prepare(`PRAGMA foreign_key_list("${table}")`).all();
            let rows = [];
            if (special[table]) {
              rows = source.prepare(`SELECT * FROM "${table}"`).all().filter(special[table]);
            } else {
              const filters = [];
              for (const fk of fks) {
                const values = valuesFor(remembered, fk.table, fk.to);
                if (values.size > 0) filters.push({ column: fk.from, values });
              }
              if (filters.length === 0) continue;
              const first = selectIn(source, table, filters[0].column, filters[0].values);
              rows = first.filter((row) => filters.slice(1).every((filter) => filter.values.has(row[filter.column])));
            }
            if (rows.length === 0) continue;
            const inserted = insertRows(db, table, rows, targetColumns.get(table) ?? new Set());
            remember(remembered, table, rows);
            report.tableCounts[table] = (report.tableCounts[table] ?? 0) + inserted;
            if (table === "narrative_artifacts") for (const row of rows) if (row.artifact_id) artifactIds.add(row.artifact_id);
            progress = true;
          }
        }

        imported.push({ projectId: item.project.project_id, source: item.source, displayName, originalName: item.project.name });
        report.importedProjects.push(imported[imported.length - 1]);
      } finally { source.close(); }
    }
    const fk = db.prepare("PRAGMA foreign_key_check").all();
    if (fk.length > 0) throw new Error("Foreign key check failed after merge: " + JSON.stringify(fk.slice(0, 10)));
    const integrity = db.prepare("PRAGMA integrity_check").get();
    if (integrity?.integrity_check !== "ok") throw new Error("Formal database integrity check failed after merge");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ stage, backupPath, reportPath, imported: imported.length, projects: imported.map((item) => item.displayName), tableCounts: report.tableCounts }, null, 2));
}

function archive() {
  if (!existsSync(archiveRoot)) mkdirSync(archiveRoot, { recursive: true });
  const files = repoSourceDatabases();
  const manifest = { stage: "archive", archivedAt: new Date().toISOString(), files: [] };
  for (const file of files) {
    const source = resolve(root, file);
    if (!existsSync(source)) continue;
    const target = resolve(archiveRoot, file);
    mkdirSync(dirname(target), { recursive: true });
    const digest = sha256(source);
    const size = statSync(source).size;
    try { renameSync(source, target); }
    catch { copyFileSync(source, target); }
    manifest.files.push({ path: file, archivedTo: relative(root, target), size, sha256: digest });
  }
  const oldBackup = "data/backups/wave04-stage0-20260910/narrative.db";
  const source = resolve(root, oldBackup);
  if (existsSync(source)) {
    const target = resolve(archiveRoot, oldBackup);
    mkdirSync(dirname(target), { recursive: true });
    const digest = sha256(source);
    const size = statSync(source).size;
    renameSync(source, target);
    manifest.files.push({ path: oldBackup, archivedTo: relative(root, target), size, sha256: digest });
  }
  writeFileSync(resolve(archiveRoot, "MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
  const reportPath = resolve(root, "data/backups", `db-consolidation-archive-${stamp}.json`);
  writeFileSync(reportPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log(JSON.stringify({ archived: manifest.files.length, archiveRoot, reportPath }, null, 2));
}

if (stage === "archive") archive();
else prepare();
