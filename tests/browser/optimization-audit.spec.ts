import { expect, test, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR!;
const fixture = JSON.parse(readFileSync(join(dataDir, "optimization-fixture.json"), "utf8"));
function read(sql: string, ...args: any[]): any[] {
  const db = new DatabaseSync(join(dataDir, "narrative.db"), { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}
async function open(page: Page, url: string) {
  await page.goto(url);
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "优化隔离验收", exact: true }) });
  await expect(page).toHaveURL(/\/projects(?:\?|$)/);
  await card.getByRole("button", { name: "继续创作" }).click();
  await expect(page).toHaveURL(new RegExp(`/project/${fixture.projectId}/${fixture.branchId}`));
  await page.locator(".session-tab").filter({ hasText: "优化隔离会话" }).click();
  await page.getByRole("button", { name: /正文起草与入典/ }).click();
  await page.locator(".chapter-item-btn").first().click();
  await expect(page.locator(".writing-editor-core [contenteditable=true]")).toBeVisible();
}
async function edit(page: Page, text: string) {
  const editor = page.locator(".writing-editor-core [contenteditable=true]");
  await editor.click(); await page.keyboard.press("Control+a");
  for (const [index, line] of text.split("\n").entries()) {
    if (index) await page.keyboard.press("Enter");
    await page.keyboard.insertText(line);
  }
  await expect.poll(async () => (await editor.innerText()).replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
}
async function send(page: Page, text: string) {
  await page.locator(".nos-pi-dock .pi-textarea").fill(text);
  await page.locator(".nos-pi-dock .btn-send").click();
  await page.locator(".el-message-box button").filter({ hasText: "按建议执行" }).click();
}
test.describe("S01-S06 isolated author workflow", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ viewport: { width: 1440, height: 900 } });
  // These serial cases continue one author's session across fresh test pages.
  test.beforeEach(async ({ page }) => {
    page.on("pageerror", error => console.error(`UI page error: ${error.message}`));
    await page.addInitScript(() => sessionStorage.setItem("narrative_pi_client_id", "studio-optimizationacceptance"));
  });
  test.beforeAll(() => { expect(read("SELECT project_id FROM narrative_projects").map(row => row.project_id)).toEqual([fixture.projectId]); });
  test.afterAll(() => { expect(read("SELECT project_id FROM narrative_projects").map(row => row.project_id)).toEqual([fixture.projectId]); });
  test("chat audits unsaved content, panel observes same ID, saved audit restores and changed content becomes stale", async ({ page, baseURL }) => {
    await open(page, baseURL!);
    const text = "守灯人走到了城门前面，抬头看见了一盏没有点亮的灯。\n他对门后的秘密仍一无所知。";
    await edit(page, text);
    await page.getByRole("button", { name: "分析本章 / 审计" }).click();
    const beforeTasks = new Set(read("SELECT task_id FROM pi_task_bindings").map(row => row.task_id));
    await send(page, "看看这一章有没有人知道了不该知道的事");
    let task: any;
    await expect.poll(() => {
      task = read("SELECT * FROM pi_task_bindings WHERE session_id=? ORDER BY created_at DESC", fixture.sessionId).find(row => !beforeTasks.has(row.task_id));
      return task?.state;
    }).toBe("COMPLETED");
    const checkpoint = JSON.parse(task.checkpoint_json), binding = JSON.parse(task.binding_json);
    const snapshot = read("SELECT structured_state_json FROM working_context_snapshots WHERE snapshot_id=?", binding.input.primarySnapshotId)[0];
    expect(snapshot.structured_state_json).toContain("他对门后的秘密仍一无所知");
    const panel = page.locator(".chapter-audit-panel");
    await expect(panel).toHaveAttribute("data-audit-id", checkpoint.auditId);
    expect(JSON.parse(read("SELECT report_json FROM chapter_audit_runs WHERE audit_id=?", checkpoint.auditId)[0].report_json).interpretation.entities.length).toBeGreaterThan(0);
    await page.getByRole("button", { name: /保存草稿/ }).click();
    await expect(page.getByRole("button", { name: /保存草稿/ })).toBeEnabled();
    await panel.getByRole("button", { name: /深度分析本章/ }).click();
    await expect(panel).toHaveAttribute("data-audit-id", /.+/);
    await expect(panel.getByRole("button", { name: /深度分析本章/ })).toBeEnabled();
    const savedAuditId = await panel.getAttribute("data-audit-id");
    await page.reload();
    await expect(page.locator(".writing-editor-core [contenteditable=true]")).toBeVisible();
    await page.getByRole("button", { name: "分析本章 / 审计" }).click();
    await expect(panel).toHaveAttribute("data-audit-id", savedAuditId!);
    await edit(page, `${text}\n新修改使旧报告失效。`);
    await expect(panel.getByRole("alert")).toContainText("旧 Working Context");
    await expect(panel).not.toHaveAttribute("data-audit-id", /.+/);
  });
  test("panel cancellation reaches an active model and publishes no report", async ({ page, baseURL }) => {
    await open(page, baseURL!);
    await edit(page, "CANCEL_FIXTURE：守灯人暂时没有得到消息。" );
    await page.getByRole("button", { name: "分析本章 / 审计" }).click();
    const before = read("SELECT audit_id FROM chapter_audit_runs");
    const tasks = new Set(read("SELECT task_id FROM pi_task_bindings").map(row => row.task_id));
    await page.getByRole("button", { name: /深度分析本章/ }).click();
    let task: any;
    await expect.poll(() => {
      task = read("SELECT * FROM pi_task_bindings ORDER BY created_at DESC").find(row => !tasks.has(row.task_id));
      return task && existsSync(join(process.env.NARRATIVE_ACCEPTANCE_RUN_DIR!, `${task.task_id}.model-ready`));
    }).toBe(true);
    await page.getByRole("button", { name: /取消分析/ }).click();
    await expect(page.locator(".chapter-audit-panel [role=alert]")).toContainText("已取消");
    task = read("SELECT * FROM pi_task_bindings WHERE task_id=?", task.task_id)[0];
    expect(task.state).toBe("FAILED");
    expect(JSON.parse(task.checkpoint_json).terminalReason).toBe("CANCELLED");
    expect(read("SELECT audit_id FROM chapter_audit_runs")).toEqual(before);
    expect(read("SELECT * FROM narrative_artifacts WHERE created_at>=?", task.created_at)).toEqual([]);
  });
  test("selected rewrite creates a candidate, Apply/save preserves surrounding paragraphs and survives reload", async ({ page, baseURL }) => {
    await open(page, baseURL!);
    const first = "开头保留。", middle = "守灯人走到了城门前面，抬头看见了一盏没有点亮的灯。", last = "结尾保留。";
    await edit(page, `${first}\n${middle}\n${last}`);
    await page.getByRole("button", { name: /保存草稿/ }).click();
    await expect(page.getByRole("button", { name: /保存草稿/ })).toBeEnabled();
    const editor = page.locator(".writing-editor-core [contenteditable=true]");
    await editor.locator("p").nth(1).evaluate(p => { const range=document.createRange();range.selectNodeContents(p);const selection=window.getSelection()!;selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event("selectionchange")); });
    await editor.dispatchEvent("mouseup");
    await page.getByRole("button", { name: /AI 润色 \/ 提问/ }).click();
    const before = new Set(read("SELECT artifact_id FROM narrative_artifacts").map(row => row.artifact_id));
    await send(page, "把选中的这一段润色得自然些，保持前后段落。" );
    let artifact: any;
    await expect.poll(() => { artifact = read("SELECT * FROM narrative_artifacts ORDER BY created_at DESC").find(row => !before.has(row.artifact_id));return artifact?.kind; }).toBe("WORKING_DRAFT_CANDIDATE");
    const payload = JSON.parse(artifact.payload_json);
    expect(payload.edits[0].kind).toBe("REPLACE_RANGE");
    const card = page.locator(`.artifacts-container [data-artifact-id="${artifact.artifact_id}"]`);
    await card.getByRole("button", { name: /应用到工作拷贝/ }).click();
    await expect(card).toContainText("已应用");
    await expect(editor.locator("p").first()).toHaveText(first);
    await expect(editor.locator("p").nth(2)).toHaveText(last);
    await expect(editor.locator("p").nth(1)).not.toHaveText(middle);
    const html = await editor.innerHTML();
    await page.getByRole("button", { name: /保存草稿/ }).click();
    await expect(page.getByRole("button", { name: /保存草稿/ })).toBeEnabled();
    await page.reload();
    await expect(editor).toHaveJSProperty("innerHTML", html);
  });
});
