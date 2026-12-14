import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRuntime, RuntimeHttpServer } from "../apps/runtime/dist/index.js";
import { HttpStudioTransport } from "../packages/studio/dist/index.js";
const [directory, resultPath] = process.argv.slice(2);
if (!directory || !resultPath || !resolve(directory).includes("acceptance-evidence")) throw new Error("ISOLATED_ACCEPTANCE_DIRECTORY_REQUIRED");
const dataDir = resolve(directory), fixture = JSON.parse(readFileSync(join(dataDir, "optimization-fixture.json"), "utf8"));
const db = new DatabaseSync(join(dataDir, "narrative.db"), { readOnly: true });
const tasks = db.prepare("SELECT * FROM pi_task_bindings").all();
const applied = db.prepare("SELECT * FROM narrative_artifacts WHERE state='APPLIED'").all();
db.close();
assert.ok(tasks.some(row => row.state === "COMPLETED" && JSON.parse(row.checkpoint_json).auditId));
assert.ok(tasks.some(row => row.state === "FAILED" && JSON.parse(row.checkpoint_json).terminalReason === "CANCELLED"));
assert.ok(applied.length > 0);
const runtime = await createRuntime({ dataDir });
const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
try {
  const transport = new HttpStudioTransport({ baseUrl: await server.start() });
  let restoredAudits = 0;
  for (const row of tasks) {
    const restored = runtime.piSessionService.taskExecutionService.getTaskRecord(row.task_id);
    assert.equal(restored.state, row.state);
    assert.equal(restored.checkpointJson, row.checkpoint_json);
    const checkpoint = JSON.parse(row.checkpoint_json);
    if (checkpoint.auditId) {
      const report = runtime.kernel.getChapterAuditRun(checkpoint.auditId)?.report;
      assert.equal(report?.auditId, checkpoint.auditId);
      assert.equal(report?.sourceTextHash, checkpoint.sourceTextHash);
      assert.equal(report?.request.draftSnapshotId, checkpoint.draftSnapshotId);
      restoredAudits++;
    }
  }
  const latest = await transport.sendQuery({ query: "CHAPTER_AUDIT_LATEST_GET", scope: {
    projectId: fixture.projectId, branchId: fixture.branchId }, chapterId: fixture.chapterId });
  assert.ok(latest?.report.auditId);
  const history = runtime.piSessionService.getHistory(fixture.sessionId);
  assert.ok(history.length > 0);
  for (const row of applied) assert.equal(runtime.artifactService.getArtifact(row.artifact_id)?.state, "APPLIED");
  const draft = runtime.kernel.getWorkingDraft({ projectId: fixture.projectId, branchId: fixture.branchId, chapterId: fixture.chapterId });
  assert.ok(draft?.content.includes("开头保留。"));
  assert.ok(draft?.content.includes("结尾保留。"));
  assert.ok(draft?.content.includes("守灯人抬头望向城门"));
  const result = { status: "PASS", pid: process.pid, verifiedAt: new Date().toISOString(), restoredAudits,
    restoredTaskCount: tasks.length, restoredAppliedArtifacts: applied.length, historyEntries: history.length,
    latestAuditId: latest.report.auditId, savedDraftContent: draft.content,
    boundary: "New Node process after Playwright Runtime exit; persisted task/checkpoint/report/Apply and saved draft read through restarted Runtime and HTTP query." };
  writeFileSync(resolve(resultPath), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally { await server.stop(); await runtime.close(); }
