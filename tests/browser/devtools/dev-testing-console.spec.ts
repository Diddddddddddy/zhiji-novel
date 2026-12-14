import { expect, test } from "@playwright/test";

test("dev testing console loads catalog, host status and run list without business Runtime", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const token = process.env.DEV_TESTING_TOKEN ?? "devtools-ui-token";
  await page.goto(`/devtools.html?token=${encodeURIComponent(token)}#/testing/catalog`);
  await expect(page.locator("h1")).toContainText("开发测试台");
  await expect(page.getByText("执行服务在线")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".local-badge")).toContainText("本地开发测试");
  await expect(page.locator("h2").first()).toContainText("测试目录");

  const cards = page.locator("article.suite-card");
  await expect.poll(async () => cards.count(), { timeout: 150_000 }).toBeGreaterThan(50);
  await expect(page.locator(".discovery-counts")).toContainText("登记套件");
  await expect(page.locator(".discovery-counts")).toContainText("发现案例");

  await page.getByRole("link", { name: "运行与历史" }).click();
  await expect(page.locator("h2").first()).toContainText("运行与历史");
  const runRows = page.locator(".run-row:not(.run-head)");
  if (await runRows.count() === 0) {
    await page.getByRole("button", { name: "导入历史来源" }).click();
  }
  await expect.poll(async () => runRows.count(), { timeout: 120_000 }).toBeGreaterThan(0);

  await page.locator(".run-row:not(.run-head)").first().click();
  await expect(page.locator("h2").first()).toBeVisible();
  await expect(page.getByText("计划与实际阶段")).toBeVisible();
  expect(pageErrors).toEqual([]);
});
