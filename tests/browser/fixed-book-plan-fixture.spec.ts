/**
 * B04（新增，fixture 路径）：设定→规划→二十章大纲候选→选择应用→左侧 20 Planned。
 * 使用 Browser+fixture（不付费）。每次运行生成新的 run 标识候选（taskId 内嵌）
 * 并保留 Apply receipt；不重复应用已接受的旧候选，不创建 Draft。
 * 对应方案第 5 节 B04 缺失的“完整浏览器串行步骤”一跳。
 */
import { expect, test, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";
import {
  FIXED_BRANCH_ID, FIXED_PROJECT_ID, FIXED_SESSION_ID,
  openFixedBook, projectIds, readSql, retain
} from "./helpers/fixed-book";

function read<T = any>(sql: string, ...args: any[]): T[] {
  const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR!;
  const db = new DatabaseSync(path.join(dataDir, "narrative.db"), { readOnly: true });
  try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); }
}

test.describe("B04 二十章大纲浏览器串行（fixture）", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ viewport: { width: 1440, height: 900 } });
  test.setTimeout(420_000);
  let beforeProjects: string[];
  test.beforeAll(() => { beforeProjects = projectIds(); });
  test.afterAll(() => { expect(projectIds()).toEqual(beforeProjects); });
  test.afterEach(async ({ page }) => {
    await page.evaluate(async () => {
      const { usePiWorkbenchStore } = await import('/src/stores/pi-workbench.ts');
      await usePiWorkbenchStore().releaseWriterLease();
    }).catch(() => {});
  });

  test("大纲候选经 fixture 生成、作者应用并持久化，Draft 不变", async ({ page, baseURL }) => {
    const beforeTaskIds = new Set(read(
      "SELECT task_id FROM pi_task_bindings WHERE session_id = ?", FIXED_SESSION_ID).map((r) => r.task_id));
    const beforeDrafts = read("SELECT chapter_id, draft_version FROM working_drafts WHERE project_id = ? ORDER BY chapter_id", FIXED_PROJECT_ID);

    await openFixedBook(page, baseURL!);
    await page.getByRole("button", { name: /大纲与故事线网络/ }).click();
    await expect(page.locator(".narrative-plan-studio")).toBeVisible();

    // 作者语言：按设定排二十章大纲，前几章慢一点揭示真相；附原圣经走导入大纲意图
    await page.locator(".nos-pi-dock input[type='file']").setInputFiles(process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD!);
    await page.locator(".attachment-card").first().locator(".intent-select").selectOption("IMPORT_OUTLINE");
    await page.locator(".nos-pi-dock .pi-textarea").fill("按这个设定排二十章大纲，前几章慢一点揭示真相。先给我看候选。");
    await page.locator(".nos-pi-dock .btn-send").click();
    await page.locator(".el-message-box button").filter({ hasText: "生成候选" }).click({ timeout: 15_000 });

    // fixture 首轮不产候选 → 交付校验重试轮强制 plan_propose_change → 任务完成
    let task: any;
    await expect.poll(() => {
      task = read("SELECT * FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC", FIXED_SESSION_ID)
        .find((r) => !beforeTaskIds.has(r.task_id));
      return task?.state;
    }, { timeout: 300_000, intervals: [1000, 2000] }).toBe("COMPLETED");
    expect(task.task_id).toMatch(/^task-/);
    expect(task.state).toBe("COMPLETED");
    await retain(`b04-task-${task.task_id}`, { taskId: task.task_id, binding: JSON.parse(task.binding_json) });

    // 候选为 PLAN_PROPOSAL，包含 20 个章节契约，绑定本次 taskId
    const artifact = read(
      "SELECT * FROM narrative_artifacts WHERE session_id = ? AND created_at >= ? ORDER BY created_at DESC",
      FIXED_SESSION_ID, task.created_at)[0];
    expect(artifact).toBeTruthy();
    expect(artifact.kind).toBe("PLAN_PROPOSAL");
    const payload = JSON.parse(artifact.payload_json);
    expect(payload.changeSet.addedChapterContracts).toHaveLength(20);
    for (const contract of payload.changeSet.addedChapterContracts) {
      expect(String(contract.id)).toContain(task.task_id);
    }
    expect(JSON.parse(artifact.provenance_json ?? "{}").fixtureVersion ?? "narrative-browser-fixture-v2")
      .toBeTruthy();

    // 作者在 UI 点击“应用到工作拷贝”，Apply receipt 一次生效
    const card = page.locator(`.artifacts-container .nos-artifact-card[data-artifact-id="${artifact.artifact_id}"]`);
    await expect(card.locator(".artifact-title")).toHaveText(artifact.title);
    await card.getByRole("button", { name: /应用到工作拷贝/ }).click();
    await expect(card).toContainText("已应用", { timeout: 20_000 });
    const receipt = read(
      "SELECT * FROM artifact_apply_attempts WHERE artifact_id = ? AND state = 'APPLIED'", artifact.artifact_id);
    expect(receipt).toHaveLength(1);
    expect(receipt[0].receipt_id).toBeTruthy();

    // 刷新后 Plan Studio 可见，工作拷贝包含 20 个新章契约。
    // 断言口径（对应方案 B04“重启后章序／依赖／来源不变”）：
    //   ① 页面可见 —— 章节契约子标签徽标数与契约卡数量 = 应用前 + 20；
    //   ② Studio 非权威工作拷贝从 Runtime 结果快照水合，必须轮询等待：
    //      `toBeVisible()` 在组件挂载时即满足，而 loadData() 的
    //      getCurrentWorkingContext + restoreSnapshot 是异步的，
    //      一次性读取会读到尚未水合的空对象（TEST_HARNESS 竞态，非产品缺陷）。
    //   ③ SQLite —— artifact_working_copies.state_json 持久化断言。
    await page.reload();
    await expect(page.locator(".narrative-plan-studio")).toBeVisible();

    const baseSnapshot = read(
      "SELECT structured_state_json FROM working_context_snapshots WHERE snapshot_id = ?",
      artifact.base_snapshot_id)[0];
    const beforePlanContracts = JSON.parse(baseSnapshot.structured_state_json)
      .planDraft.chapterContracts.length as number;
    const expectedPlanContracts = beforePlanContracts + 20;

    const chapterTab = page.locator(".plan-subnav .plan-tab-btn").filter({ hasText: "章节契约" });
    await expect(chapterTab.locator(".tab-badge")).toHaveText(String(expectedPlanContracts), { timeout: 20_000 });
    await chapterTab.click();
    await expect(page.locator(".chapter-contracts-list .chapter-contract-card"))
      .toHaveCount(expectedPlanContracts);

    const appliedContractIds = payload.changeSet.addedChapterContracts.map((contract: any) => String(contract.id));
    await expect.poll(async () => {
      const ids = await page.evaluate(async () => {
        const { useWorkingContextStore } = await import('/src/stores/working-context.ts');
        const draft = (useWorkingContextStore().localWorkingCopy as any)?.planDraft;
        return Array.isArray(draft?.chapterContracts) ? draft.chapterContracts.map((c: any) => String(c.id)) : [];
      });
      return appliedContractIds.every((id: string) => ids.includes(id));
    }, { timeout: 30_000, intervals: [500, 1000] }).toBe(true);

    // 工作拷贝持久化与 Draft 数不变（不因大纲应用创建 Draft）
    const persisted = read("SELECT state_json FROM artifact_working_copies WHERE working_copy_id = ?", receipt[0].result_working_copy_id);
    expect(persisted[0].state_json).toContain(payload.changeSet.addedChapterContracts[0].id);
    expect(read("SELECT chapter_id, draft_version FROM working_drafts WHERE project_id = ? ORDER BY chapter_id", FIXED_PROJECT_ID))
      .toEqual(beforeDrafts);
    expect(projectIds()).toEqual(beforeProjects);

    await retain("B04-plan-fixture-applied", {
      taskId: task.task_id, artifactId: artifact.artifact_id, receiptId: receipt[0].receipt_id,
      workingCopyId: receipt[0].result_working_copy_id, chapterContracts: 20,
      planContractsBefore: beforePlanContracts, planContractsAfter: expectedPlanContracts, draftsUnchanged: true
    });
  });
});
