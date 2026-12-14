import { DatabaseSync } from "node:sqlite";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRuntime } from "../apps/runtime/dist/index.js";

const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
const evidenceDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const branchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
if (!dataDir || !evidenceDir || !resolve(dataDir).includes("acceptance-evidence")) {
  throw new Error("FIXED_BOOK_EVIDENCE_DIR_REQUIRED");
}
const dbPath = join(dataDir, "narrative.db");
const before = new DatabaseSync(dbPath, { readOnly: true });
const backupPath = join(evidenceDir, "fixed-book-before-review-recovery.db").replaceAll("\\", "/").replaceAll("'", "''");
before.exec(`VACUUM INTO '${backupPath}'`);
before.close();

const runtime = await createRuntime({ dataDir });
const result = { projectId, branchId, backup: "fixed-book-before-review-recovery.db" };
try {
  const scope = { projectId, branchId };
  const pending = runtime.reviewService.listReviewItems(scope);
  const rows = runtime.reviewService.store.listReviewItems(scope);
  const authorityTypes = new Set(["DESIGN_PROPOSAL", "PLAN_PROPOSAL", "MANUSCRIPT_SOURCE"]);
  const accepted = rows.filter((row) => authorityTypes.has(row.type) && row.status === "ACCEPTED");
  const stale = rows.filter((row) => authorityTypes.has(row.type) && row.status === "PENDING");
  result.acceptedReviewIds = accepted.map((row) => row.id);
  result.otherPendingIds = pending.map((row) => row.id);
  result.staleReviewIds = stale.map((row) => row.id);
  result.status = stale.length === 0 && accepted.length >= 3 ? "通过" : "失败";
  await writeFile(join(evidenceDir, "fixed-book-review-recovery.json"), JSON.stringify(result, null, 2));
  if (result.status !== "通过") throw new Error(`REVIEW_RECONCILIATION_FAILED: ${JSON.stringify(result)}`);
  console.log(JSON.stringify(result));
} finally {
  await runtime.close();
}
