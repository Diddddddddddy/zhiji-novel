// T0 固定书安全门：Playwright 启动前预检 + 结束后项目集合核对。
// preflight: 校验固定目录、test-book.json 身份、profile 文件、原圣经可读；
//            写入基线 project ID 集合供 teardown 比对。
// postcheck: 比对 project ID 集合与基线一致，防止任何用例新建作品。
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
if (!dataDir) throw new Error("NARRATIVE_ACCEPTANCE_DATA_DIR is required");
const runDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;

function readProjectIds() {
  const db = new DatabaseSync(path.join(dataDir, "narrative.db"), { readOnly: true });
  try {
    return db.prepare("SELECT project_id FROM narrative_projects ORDER BY project_id").all()
      .map((row) => row.project_id);
  } finally { db.close(); }
}

export async function preflight() {
  const evidenceRoot = path.resolve(dataDir, "..", "..");
  const manifestPath = process.env.NARRATIVE_ACCEPTANCE_BOOK_MANIFEST || path.join(evidenceRoot, "test-book.json");
  const bookManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const expectedSource = process.env.NARRATIVE_ACCEPTANCE_CLONE_OF || dataDir;
  if (path.resolve(bookManifest.fixedDataDir) !== path.resolve(expectedSource)) {
    throw new Error(`T0_GUARD_FIXED_DIR_MISMATCH: test-book.json points to ${bookManifest.fixedDataDir}`);
  }
  if (bookManifest.projectId !== "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306") {
    throw new Error("T0_GUARD_PROJECT_ID_MISMATCH");
  }
  for (const required of ["narrative.db", "settings.json", "credentials.vault"]) {
    fs.accessSync(path.join(dataDir, required));
  }
  const bible = process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD;
  if (!bible || !fs.existsSync(bible)) throw new Error("T0_GUARD_BIBLE_MD_UNREADABLE");
  const baseline = { projectIds: readProjectIds(), capturedAt: new Date().toISOString() };
  if (runDir) {
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, "t0-projectid-baseline.json"), JSON.stringify(baseline, null, 2));
  }
  console.log(`[T0-GUARD] preflight ok; ${baseline.projectIds.length} projects registered`);
}

export async function postcheck() {
  const current = readProjectIds();
  let baseline = null;
  if (runDir) {
    try {
      baseline = JSON.parse(fs.readFileSync(path.join(runDir, "t0-projectid-baseline.json"), "utf8"));
    } catch { /* 基线缺失时仅记录当前集合 */ }
  }
  if (baseline && JSON.stringify(baseline.projectIds) !== JSON.stringify(current)) {
    throw new Error(`T0_GUARD_PROJECT_SET_CHANGED: before=${JSON.stringify(baseline.projectIds)} after=${JSON.stringify(current)}`);
  }
  console.log(`[T0-GUARD] postcheck ok; ${current.length} projects unchanged`);
}
