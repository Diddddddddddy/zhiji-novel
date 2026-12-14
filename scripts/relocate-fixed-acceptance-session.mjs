import { DatabaseSync } from "node:sqlite";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const formalRoot = path.resolve(process.env.APPDATA ?? "", "io.narrativeos.studio");
const fixedRoot = path.resolve(formalRoot, "acceptance-evidence", "dev-runs", "run-20260926060843620-15948");
const sessionId = "7b545db6-5627-4a40-aca1-ccbd45657395";
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
if (!process.env.APPDATA || !fixedRoot.startsWith(formalRoot + path.sep)) throw new Error("ACCEPTANCE_ROOT_INVALID");

const dbPath = path.join(fixedRoot, "narrative.db");
const db = new DatabaseSync(dbPath);
try {
  const row = db.prepare("SELECT project_id, pi_session_ref, resource_root FROM pi_session_registry WHERE session_id = ?")
    .get(sessionId);
  if (!row || row.project_id !== projectId) throw new Error("FIXED_SESSION_NOT_FOUND");
  const originalRef = path.resolve(String(row.pi_session_ref));
  const oldWorkspace = path.resolve(formalRoot, "projects", projectId, "pi-workspace");
  if (!originalRef.startsWith(oldWorkspace + path.sep)) throw new Error("SESSION_REF_NOT_IN_FORMAL_WORKSPACE");
  const relative = path.relative(oldWorkspace, originalRef);
  if (!relative.startsWith("sessions" + path.sep) || relative.includes("..")) throw new Error("SESSION_REF_INVALID");
  const newWorkspace = path.join(fixedRoot, "projects", projectId, "pi-workspace");
  const newRef = path.join(newWorkspace, relative);
  if (path.resolve(String(row.pi_session_ref)) === newRef) {
    console.log(JSON.stringify({ result: "already-relocated", sessionId, newRef }));
    process.exit(0);
  }

  await stat(originalRef);
  await mkdir(path.dirname(newRef), { recursive: true });
  await copyFile(originalRef, newRef, constants.COPYFILE_EXCL);
  if (!Buffer.from(await readFile(originalRef)).equals(Buffer.from(await readFile(newRef)))) {
    throw new Error("SESSION_COPY_MISMATCH");
  }

  const backupPath = path.join(fixedRoot, "fixed-session-relocation-before.sqlite");
  const escapedBackup = backupPath.replaceAll("'", "''").replaceAll("\\", "/");
  db.exec(`VACUUM INTO '${escapedBackup}'`);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE pi_session_registry SET pi_session_ref = ?, resource_root = ? WHERE session_id = ? AND pi_session_ref = ?")
      .run(newRef, newWorkspace, sessionId, row.pi_session_ref);
    const updated = db.prepare("SELECT pi_session_ref, resource_root FROM pi_session_registry WHERE session_id = ?").get(sessionId);
    if (updated.pi_session_ref !== newRef || updated.resource_root !== newWorkspace) throw new Error("SESSION_RELOCATION_UPDATE_FAILED");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  console.log(JSON.stringify({ result: "relocated", sessionId, newRef, backupPath }));
} finally {
  db.close();
}
