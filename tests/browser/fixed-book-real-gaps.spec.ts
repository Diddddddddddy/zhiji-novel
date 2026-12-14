import { expect, test, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";
import { SCENARIO_SKIP_MESSAGE, scenarioSelected } from "./helpers/fixed-book";

// T1 分层：只读恢复用例已移入 fixed-book-recovery.spec.ts。
// 本文件所有场景都依赖真实 DeepSeek（付费），必须同时满足：
//   1. NARRATIVE_ACCEPTANCE_REAL_MODEL=1
//   2. NARRATIVE_ACCEPTANCE_SCENARIO 显式列出要运行的场景标题（或 ALL）
// 否则一律跳过，绝不因整文件运行而重复调用模型或重复应用旧候选。

const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const sessionId = "4a68e92c-ca1d-48ca-b172-c30b5c98f0dc";
const chapterId = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
function read<T = any>(sql: string, ...args: any[]): T[] {
  const db = new DatabaseSync(path.join(process.env.NARRATIVE_ACCEPTANCE_DATA_DIR!, "narrative.db"), { readOnly: true });
  try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); }
}
async function retain(name: string, value: unknown) {
  if (!process.env.NARRATIVE_ACCEPTANCE_RUN_DIR) throw new Error("EVIDENCE_DIRECTORY_REQUIRED");
  await fs.writeFile(path.join(process.env.NARRATIVE_ACCEPTANCE_RUN_DIR, `${name}.json`), JSON.stringify(value, null, 2), { flag: "wx" });
}
async function open(page: Page, baseURL: string) {
  await page.goto(baseURL);
  await expect(page.getByText(/^Runtime：已连接/)).toBeVisible({ timeout: 30_000 });
  const book = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "织机验收｜AI伪无限流设定圣经", exact: true }) });
  await book.getByRole("button", { name: "继续创作" }).click();
  const session = page.locator(".session-tab").filter({ hasText: "验收固定浏览器会话" });
  await session.click({ timeout: 30_000 });
}
async function send(page: Page, prompt: string, attachmentIntent?: string) {
  const before = new Set(read("SELECT task_id FROM pi_task_bindings WHERE session_id = ?", sessionId).map(r => r.task_id));
  if (attachmentIntent) {
    await page.locator(".nos-pi-dock input[type='file']").setInputFiles(process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD!);
    await page.locator(".attachment-card").first().locator(".intent-select").selectOption(attachmentIntent);
  }
  await page.locator(".nos-pi-dock .pi-textarea").fill(prompt);
  await page.locator(".nos-pi-dock .btn-send").click();
  await page.locator(".el-message-box button").filter({ hasText: attachmentIntent ? "生成候选" : "按建议执行" }).click({ timeout: 15_000 });
  let task: any;
  await expect.poll(() => {
    task = read("SELECT * FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC", sessionId).find(r => !before.has(r.task_id));
    return task?.state;
  }, { timeout: 300_000, intervals: [1000, 2000] }).toMatch(/COMPLETED|FAILED/);
  const checkpoint = JSON.parse(task.checkpoint_json);
  await retain(task.task_id, { prompt, task, checkpoint, piSession: await fs.readFile(checkpoint.piSessionRef, "utf8") });
  expect(task.state, checkpoint.error).toBe("COMPLETED");
  const binding = JSON.parse(task.binding_json);
  const messages = (await fs.readFile(checkpoint.piSessionRef, "utf8")).split("\n").filter(Boolean).map(x => JSON.parse(x));
  const assistants = messages.filter(x => x.message?.role === "assistant");
  expect(assistants.length).toBeGreaterThan(0);
  expect(assistants.every(x => x.message.provider === "deepseek" && x.message.model === "deepseek-flash")).toBe(true);
  const artifact = read("SELECT * FROM narrative_artifacts WHERE session_id = ? AND created_at >= ? ORDER BY created_at DESC", sessionId, task.created_at)[0];
  expect(artifact).toBeTruthy();
  return { task, binding, artifact, payload: JSON.parse(artifact.payload_json) };
}
async function apply(page: Page, artifact: any) {
  const card = page.locator(`.artifacts-container .nos-artifact-card[data-artifact-id="${artifact.artifact_id}"]`);
  await expect(card.locator(".artifact-title")).toHaveText(artifact.title);
  await card.getByRole("button", { name: /应用到工作拷贝/ }).click();
  await expect(card).toContainText("已应用", { timeout: 20_000 });
  const receipt = read("SELECT * FROM artifact_apply_attempts WHERE artifact_id = ? AND state = 'APPLIED'", artifact.artifact_id);
  expect(receipt).toHaveLength(1);
  expect(receipt[0].receipt_id).toBeTruthy();
  await retain(`${artifact.artifact_id}-apply`, { artifact, receipt });
  return receipt[0];
}

test.describe("固定书真实 DeepSeek 缺口验收", () => {
  test.setTimeout(420_000);
  test.use({ viewport: { width: 1440, height: 900 } });
  let beforeProjects: unknown[];
  test.beforeAll(() => {
    if (process.env.NARRATIVE_ACCEPTANCE_REAL_MODEL !== "1") return; // 由各用例 skip 处理
    beforeProjects = read("SELECT project_id FROM narrative_projects ORDER BY project_id");
  });
  test.afterAll(() => {
    if (!beforeProjects) return;
    expect(read("SELECT project_id FROM narrative_projects ORDER BY project_id")).toEqual(beforeProjects);
  });
  test.afterEach(async ({ page }) => {
    await page.evaluate(async () => {
      const { usePiWorkbenchStore } = await import('/src/stores/pi-workbench.ts');
      await usePiWorkbenchStore().releaseWriterLease();
    }).catch(() => {});
  });

  // T1 分层：“正式设定规划和入典章节在浏览器重启后可读”已移入
  // fixed-book-recovery.spec.ts —— 它是只读用例，不应要求真实模型。

  for (const scene of [
    { name: "世界观候选接受与刷新", stage: /世界观与设定集/, intent: "EXTRACT_WORLD", surface: "DESIGN", kind: "DESIGN_PROPOSAL",
      prompt: "帮我把附件里与第一章有关的两条世界规则整理进设定，标清来源和还没定下来的地方，第一章不要剧透幕后真相。先给我看候选。" },
    { name: "二十章大纲导入接受与刷新", stage: /大纲与故事线网络/, intent: "IMPORT_OUTLINE", surface: "PLAN", kind: "PLAN_PROPOSAL",
      prompt: "按附件里的设定排二十章大纲，每章写清目标、关键事件、人物当时知道什么和下一章的悬念。前几章只给线索，别提前揭开幕后真相。先给我看候选。" }
  ]) {
    test(scene.name, async ({ page, baseURL }) => {
      test.skip(!scenarioSelected(scene.name), SCENARIO_SKIP_MESSAGE);
      await open(page, baseURL!);
      await page.getByRole("button", { name: scene.stage }).click();
      const draftIds = read("SELECT chapter_id FROM working_drafts WHERE project_id = ? ORDER BY chapter_id", projectId);
      const reuseId = scene.surface === "DESIGN" ? process.env.NARRATIVE_ACCEPTANCE_REUSE_DESIGN_ARTIFACT
        : process.env.NARRATIVE_ACCEPTANCE_REUSE_PLAN_ARTIFACT;
      const existing = reuseId ? read("SELECT * FROM narrative_artifacts WHERE artifact_id = ? AND session_id = ?", reuseId, sessionId)[0] : null;
      const output = existing ? { artifact: existing, payload: JSON.parse(existing.payload_json) }
        : await send(page, scene.prompt, scene.intent);
      expect(output.artifact.kind).toBe(scene.kind);
      if (scene.surface === "PLAN") expect(output.payload.changeSet.addedChapterContracts).toHaveLength(20);
      const receipt = await apply(page, output.artifact);
      const persisted = read("SELECT state_json FROM artifact_working_copies WHERE working_copy_id = ?", receipt.result_working_copy_id);
      await page.reload();
      await expect(page.locator(scene.surface === "DESIGN" ? ".narrative-design-studio" : ".narrative-plan-studio")).toBeVisible();
      const working = await page.evaluate(async () => {
        const { useWorkingContextStore } = await import('/src/stores/working-context.ts');
        return useWorkingContextStore().localWorkingCopy;
      });
      const items = scene.surface === "DESIGN" ? output.payload.changeSet.added : output.payload.changeSet.addedChapterContracts;
      for (const item of items) expect(JSON.stringify(working)).toContain(item.id);
      expect(read("SELECT chapter_id FROM working_drafts WHERE project_id = ? ORDER BY chapter_id", projectId)).toEqual(draftIds);
      await retain(`${scene.surface}-restored`, { working, persisted, draftIdsUnchanged: true, receiptId: receipt.receipt_id });
    });
  }

  test("只润色第二处重复句并保留富文本与重开结果", async ({ page, baseURL }) => {
    test.skip(!scenarioSelected("只润色第二处重复句并保留富文本与重开结果"), SCENARIO_SKIP_MESSAGE);
    await open(page, baseURL!);
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    await page.locator(".chapter-item-btn").first().click();
    const editor = page.locator(".writing-editor-core [contenteditable=true]");
    const sentence = "守灯人走到了城门前面，抬头看见了一盏没有点亮的灯。";
    await editor.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+b");
    await page.keyboard.insertText(sentence);
    await page.keyboard.press("Control+b");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(sentence);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+i");
    await page.keyboard.insertText("他还不知道这盏灯为什么会在那里。");
    await page.keyboard.press("Control+i");
    await page.getByRole("button", { name: "保存草稿" }).click();
    const beforeHtml = await editor.innerHTML();
    const beforeFirst = await editor.locator("p").nth(0).innerHTML();
    const beforeLast = await editor.locator("p").nth(2).innerHTML();
    await editor.locator("p").nth(1).evaluate((p) => {
      const range = document.createRange(); range.selectNodeContents(p);
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await expect.poll(() => editor.evaluate(() => window.getSelection()?.toString())).toBe(sentence);
    await editor.dispatchEvent("mouseup");
    await page.getByRole("button", { name: "AI 润色 / 提问" }).click();
    const output = await send(page, "把选中的第二段写得自然些，语气克制一点，但别改事实和人物口吻。只改选中的地方，前后段落和格式都保留。");
    expect(output.binding.input.chapterId).toBe(chapterId);
    expect(output.binding.input.selection.startOffset).toBe(sentence.length + 2);
    expect(output.payload.edits.every((e: any) => e.kind === "REPLACE_RANGE")).toBe(true);
    expect(output.binding.selectedSkillId).toBe("zhiji-acceptance-style");
    expect(output.binding.skillVersion).toMatch(/^1\.0\.0:[a-f0-9]{64}$/);
    await apply(page, output.artifact);
    await expect(editor.locator("p").nth(1)).not.toHaveText(sentence);
    expect(await editor.locator("p").nth(0).innerHTML()).toBe(beforeFirst);
    expect(await editor.locator("p").nth(2).innerHTML()).toBe(beforeLast);
    const afterHtml = await editor.innerHTML();
    await page.getByRole("button", { name: "保存草稿" }).click();
    await expect(page.getByRole("button", { name: "保存草稿" })).toBeEnabled();
    await page.reload();
    await expect(editor).toBeVisible();
    await expect.poll(() => editor.innerHTML()).toBe(afterHtml);
    await retain("selection-richtext", { beforeHtml, afterHtml, binding: output.binding, artifactId: output.artifact.artifact_id });
  });
});
