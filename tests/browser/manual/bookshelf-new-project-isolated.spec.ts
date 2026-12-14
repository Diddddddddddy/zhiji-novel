/**
 * 【手动隔离用例】真实浏览器新建作品并保存草稿 —— 不计入固定书验收。
 *
 * 本用例每次运行都会创建新作品，违反固定作品规则。只允许在完全独立的
 * 一次性隔离库上手动运行，绝不与固定目录共用：
 *
 *   1) node scripts/prepare-acceptance-env.mjs          # 生成新的隔离克隆
 *   2) NARRATIVE_ACCEPTANCE_DATA_DIR=<上一步输出的 targetDir> \
 *      NARRATIVE_ACCEPTANCE_BIBLE_MD=<任一可读 md> \
 *      NARRATIVE_ACCEPTANCE_INCLUDE_MANUAL=1 \
 *      npx playwright test --config playwright.config.ts tests/browser/manual/bookshelf-new-project-isolated.spec.ts
 *
 * 默认 pnpm test:ui 不收集本目录（见 playwright.config.ts testIgnore）。
 */
import { expect, test } from "@playwright/test";

test("real browser creates and reopens an acceptance work on Runtime SQLite", async ({ page }, testInfo) => {
  test.skip(process.env.NARRATIVE_ACCEPTANCE_INCLUDE_MANUAL !== "1",
    "MANUAL_ISOLATED_LIBRARY_ONLY: set NARRATIVE_ACCEPTANCE_INCLUDE_MANUAL=1 and an isolated clone");
  const browserErrors: string[] = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  const title = `验收样本｜浏览器书架 ${Date.now()}`;
  const bootstrap = new URL(testInfo.project.use.baseURL!).searchParams.get("bootstrap");
  await page.goto(`/?bootstrap=${encodeURIComponent(bootstrap!)}`);
  await expect(page.getByRole("heading", { name: "作品", level: 1, exact: true })).toBeVisible();
  await expect(page.getByText(/^Runtime：已连接/)).toBeVisible();
  await page.getByLabel("新作品").fill(title);
  await page.getByRole("button", { name: "创建作品" }).click();
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
  await expect(card).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const reopenedCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title }) });
  await reopenedCard.getByRole("button", { name: "继续创作" }).click();
  await expect(page, `browser errors: ${browserErrors.join(" | ")}`).toHaveURL(/\/project\//);
  await page.getByRole("button", { name: /正文起草与入典/ }).click();
  await page.getByRole("button", { name: "新建章节" }).click();
  await expect(page.locator(".chapter-title-input")).toBeVisible();
  await page.locator(".chapter-title-input").fill("验收样本｜第一章");
  const editor = page.locator(".writing-editor-core [contenteditable='true']");
  await editor.fill("林遥在雨夜拾到一枚没有刻字的铜钥匙。她还不知道钥匙属于谁。");
  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(page.locator(".draft-version-pill")).toContainText("v1");
  await page.reload();
  await expect(page.locator(".chapter-title-input")).toHaveValue("验收样本｜第一章");
  await expect(editor).toContainText("林遥在雨夜拾到一枚没有刻字的铜钥匙");
});
