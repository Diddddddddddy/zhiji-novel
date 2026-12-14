import { expect, test } from "@playwright/test";

const title = "织机验收｜AI伪无限流设定圣经";

test("固定书三阶段在两种桌面尺寸、深浅主题与 200% 缩放下可操作", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const bootstrap = new URL(testInfo.project.use.baseURL!).searchParams.get("bootstrap");
  await page.goto(`/?bootstrap=${encodeURIComponent(bootstrap!)}`);
  await expect(page.getByText(/^Runtime：已连接/)).toBeVisible();
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await card.getByRole("button", { name: "继续创作" }).click();
  await expect(page).toHaveURL(/\/project\//, { timeout: 30_000 });

  for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    for (const stage of [
      { label: /世界观与设定集/, selector: ".narrative-design-studio", name: "design" },
      { label: /大纲与故事线网络/, selector: ".narrative-plan-studio", name: "plan" },
      { label: /正文起草与入典/, selector: ".stage-writing", name: "writing" }
    ]) {
      await page.getByRole("button", { name: stage.label }).click();
      await expect(page.locator(stage.selector)).toBeVisible();
      await expect(page.locator(".nos-pi-dock")).toBeAttached();
      await page.screenshot({ path: testInfo.outputPath(`${viewport.width}x${viewport.height}-${stage.name}-light.png`), fullPage: true });
    }
  }

  const themeButton = page.locator(".header-right .theme-btn").last();
  await themeButton.click();
  await page.getByText("织机 · 夜墨深灰", { exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/theme-dark/);
  await expect(page.locator(".page-title")).toHaveCSS("color", "rgb(245, 245, 244)");
  await page.screenshot({ path: testInfo.outputPath("1440x900-writing-dark.png"), fullPage: true });

  // Browser 200% zoom reduces the CSS viewport to roughly half the device pixels.
  await page.setViewportSize({ width: 720, height: 450 });
  await expect(page.locator(".stage-writing")).toBeVisible();
  await expect(page.locator(".nos-pi-dock")).toHaveClass(/collapsed/);
  const editorBox = await page.locator(".writing-editor-core").boundingBox();
  expect(editorBox).not.toBeNull();
  expect(editorBox!.x + editorBox!.width).toBeLessThanOrEqual(720);
  await page.screenshot({ path: testInfo.outputPath("1440x900-equivalent-200percent.png"), fullPage: true });
});
