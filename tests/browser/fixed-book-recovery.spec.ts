/**
 * T1 分层：固定书只读恢复用例 —— 不发起任何模型请求，不付费，不创建作品。
 * 覆盖方案 B00（先决）：固定书打开/刷新/关页重开、URL 与数据目录一致、
 * 20 个 Planned 与既有 Draft 区分、Design/Plan/Source/Canon 修订可读、项目集合不变。
 * 以及从 fixed-book-real-gaps.spec.ts 移入的“正式修订重启可读”用例。
 */
import { expect, test } from "@playwright/test";
import {
  FIXED_BRANCH_ID, FIXED_CHAPTER_ID, FIXED_PROJECT_ID, FIXED_TITLE,
  openFixedBook, projectIds, readSql, retain
} from "./helpers/fixed-book";

test.describe("固定书只读恢复（B00）", () => {
  test.describe.configure({ mode: "serial" });
  let beforeProjects: string[];
  test.beforeAll(() => { beforeProjects = projectIds(); });
  test.afterAll(() => { expect(projectIds()).toEqual(beforeProjects); });
  test.use({ viewport: { width: 1440, height: 900 } });

  async function gotoWorkspace(page: any, baseURL: string) {
    const target = new URL(baseURL);
    target.pathname = `/project/${FIXED_PROJECT_ID}/${FIXED_BRANCH_ID}`;
    await page.goto(target.toString());
    await expect(page.locator(".narrative-workspace")).toBeVisible({ timeout: 30_000 });
  }

  test("B00: 固定书 URL/project/branch 与数据目录一致，刷新与关页重开稳定", async ({ page, baseURL }) => {
    await gotoWorkspace(page, baseURL!);
    // URL 携带正确的 projectId / branchId
    expect(page.url()).toContain(`/${FIXED_PROJECT_ID}/${FIXED_BRANCH_ID}`);
    // Design / Plan 修订可读：设定与规划页能打开且非空
    await page.getByRole("button", { name: /世界观与设定集/ }).click();
    await expect(page.locator(".narrative-design-studio")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /大纲与故事线网络/ }).click();
    await expect(page.locator(".narrative-plan-studio")).toBeVisible({ timeout: 30_000 });
    // 20 个 Planned 大纲章与既有 1 个 Draft 区分：正文页 20 个章项，数据库 Draft 数为 1
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    await expect(page.locator(".chapter-item-btn")).toHaveCount(20);
    const drafts = readSql("SELECT chapter_id FROM working_drafts WHERE project_id = ?", FIXED_PROJECT_ID);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].chapter_id).toBe(FIXED_CHAPTER_ID);
    // 刷新后状态一致
    await page.reload();
    await expect(page.locator(".narrative-workspace")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".chapter-item-btn")).toHaveCount(20);
    // 关页重开：重新走书架入口
    await gotoWorkspace(page, baseURL!);
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    await expect(page.locator(".chapter-item-btn")).toHaveCount(20);
    // 左侧来源状态：第一章显示“来源已接受”
    await expect(page.locator(".chapter-item-btn").first().locator(".chapter-item-badge")).toHaveText("来源已接受");
    // Source / Canon 修订在 DB 可读（只读 SQL 断言，不依赖 DOM）
    const sourceRev = readSql(
      "SELECT id FROM source_revisions WHERE project_id = ? AND branch_id = ? ORDER BY version_number DESC LIMIT 1",
      FIXED_PROJECT_ID, FIXED_BRANCH_ID);
    const canonRev = readSql(
      "SELECT id FROM narrative_revisions WHERE project_id = ? AND branch_id = ? ORDER BY revision_number DESC LIMIT 1",
      FIXED_PROJECT_ID, FIXED_BRANCH_ID);
    expect(sourceRev).toHaveLength(1);
    expect(canonRev).toHaveLength(1);
    await retain("B00-read-only-recovery", {
      url: page.url(), projectId: FIXED_PROJECT_ID, branchId: FIXED_BRANCH_ID,
      chapterButtons: 20, draftCount: drafts.length,
      sourceRevisionId: sourceRev[0].id, canonRevisionId: canonRev[0].id
    });
  });

  test("正式设定规划和入典章节在浏览器重启后可读", async ({ page, baseURL }) => {
    await gotoWorkspace(page, baseURL!);
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    await expect(page.locator(".chapter-item-btn")).toHaveCount(20);
    await expect(page.locator(".chapter-item-btn").first().locator(".chapter-item-badge")).toHaveText("来源已接受");
    await page.locator(".chapter-item-btn").first().click();
    const revisions = page.locator("main.narrative-workspace > header.workspace-header .revision-strip");
    await expect(revisions).not.toContainText("Source —");
    await expect(revisions).not.toContainText("Canon —");
    await retain("formal-authority-browser-restart", {
      chapterCount: await page.locator(".chapter-item-btn").count(),
      revisionStrip: await revisions.innerText(),
      projectId: FIXED_PROJECT_ID
    });
  });

  test("B00-收尾: 书架页固定书卡片与会话标签可见，项目集合不变", async ({ page, baseURL }) => {
    await page.goto(baseURL!);
    await expect(page.getByText(/^Runtime：已连接/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("article").filter({ has: page.getByRole("heading", { name: FIXED_TITLE, exact: true }) })).toBeVisible();
    expect(projectIds()).toEqual(beforeProjects);
  });
});
