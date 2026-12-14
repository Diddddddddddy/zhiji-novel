import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";

async function main() {
  const fixedArgIndex = process.argv.indexOf("--fixed-dir");
  if (fixedArgIndex >= 0) {
    const supplied = process.argv[fixedArgIndex + 1];
    if (!supplied) throw new Error("--fixed-dir requires an existing absolute path");
    const fixedDir = path.resolve(supplied);
    if (!path.isAbsolute(supplied) || !fixedDir.includes("acceptance-evidence")) throw new Error("FIXED_ACCEPTANCE_DIR_INVALID");
    await fs.access(path.join(fixedDir, "narrative.db"));
    await fs.access(path.join(fixedDir, "settings.json"));
    await fs.access(path.join(fixedDir, "credentials.vault"));
    const db = new DatabaseSync(path.join(fixedDir, "narrative.db"), { readOnly: true });
    try {
      const project = db.prepare("SELECT project_id FROM narrative_projects WHERE project_id = ?")
        .get("prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306");
      if (!project) throw new Error("FIXED_ACCEPTANCE_BOOK_MISSING");
      const integrity = db.prepare("PRAGMA integrity_check").get();
      if (integrity?.integrity_check !== "ok") throw new Error("FIXED_ACCEPTANCE_DB_INTEGRITY_FAILED");
      console.log(JSON.stringify({ fixedDir, projectId: project.project_id, integrity: "ok", modelFilesPresent: true }));
      return;
    } finally { db.close(); }
  }
  const sourceArgIndex = process.argv.indexOf("--source-dir");
  const targetArgIndex = process.argv.indexOf("--target-root");
  const sourceDir = sourceArgIndex < 0 ? path.resolve("data") : path.resolve(process.argv[sourceArgIndex + 1] ?? "");
  const acceptanceRoot = targetArgIndex < 0 ? path.resolve("data/acceptance-data") : path.resolve(process.argv[targetArgIndex + 1] ?? "");
  if ((sourceArgIndex >= 0 && !process.argv[sourceArgIndex + 1]) ||
      (targetArgIndex >= 0 && !process.argv[targetArgIndex + 1])) {
    throw new Error("--source-dir and --target-root require explicit paths.");
  }
  const sourceDb = path.join(sourceDir, "narrative.db");
  await fs.access(sourceDb);
  await fs.mkdir(acceptanceRoot, { recursive: true });
  const targetDir = path.join(acceptanceRoot, `run-${new Date().toISOString().replace(/[-:.TZ]/g, "")}-${process.pid}`);
  try {
    await fs.mkdir(targetDir);
  } catch (error) {
    throw new Error(`Acceptance target already exists or cannot be created: ${targetDir}`, { cause: error });
  }
  const targetDb = path.join(targetDir, "narrative.db");

  // Open the user's database read-only. The acceptance copy must never checkpoint,
  // mutate, or implicitly create the production database.
  const db = new DatabaseSync(sourceDb, { readOnly: true });
  const safeTarget = targetDb.replace(/\\/g, "/").replaceAll("'", "''");
  db.exec(`VACUUM INTO '${safeTarget}'`);
  db.close();

  // Reopen the target database directly to perform integrity, foreign key and migration checks
  const targetDbSync = new DatabaseSync(targetDb, { readOnly: true });
  const integrity = targetDbSync.prepare("PRAGMA integrity_check").get();
  if (String(integrity?.integrity_check ?? "") !== "ok") {
    targetDbSync.close();
    throw new Error(`Target database integrity check failed: ${String(integrity?.integrity_check ?? "unknown")}`);
  }
  const fkCheck = targetDbSync.prepare("PRAGMA foreign_key_check").all();
  if (fkCheck && fkCheck.length > 0) {
    targetDbSync.close();
    throw new Error(`Target database foreign key check failed with ${fkCheck.length} violations`);
  }

  const migrationRow = targetDbSync.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get();
  const schemaMigrationVersion = Number(migrationRow?.version ?? 0);

  const recordCounts = {};
  for (const table of [
    "narrative_projects",
    "narrative_branches",
    "project_chapters",
    "working_drafts",
    "model_profiles",
    "pi_session_registry",
  ]) {
    const exists = targetDbSync.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!exists) {
      recordCounts[table] = null;
      continue;
    }
    const row = targetDbSync.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
    recordCounts[table] = Number(row?.count ?? 0);
  }
  targetDbSync.close();

  const settingsPath = path.join(sourceDir, "settings.json");
  try {
    await fs.copyFile(settingsPath, path.join(targetDir, "settings.json"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const credentialsPath = path.join(sourceDir, "credentials.vault");
  try {
    await fs.copyFile(credentialsPath, path.join(targetDir, "credentials.vault"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw new Error(`Credentials copy failed for ${credentialsPath}`, { cause: error });
    }
    console.warn("Credentials file not found; the clone contains no stored model credential. Process-only credentials may still be supplied for acceptance.");
  }
  const manifest = { sourceDir, targetDir, schemaMigrationVersion, recordCounts,
    sourceDbBytes: (await fs.stat(sourceDb)).size, targetDbBytes: (await fs.stat(targetDb)).size,
    createdAt: new Date().toISOString(), integrity: "ok", foreignKeys: "ok" };
  await fs.writeFile(path.join(targetDir, "backup-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify(manifest));
}

main().catch((err) => {
  console.error("Backup failed:", err);
  process.exit(1);
});
