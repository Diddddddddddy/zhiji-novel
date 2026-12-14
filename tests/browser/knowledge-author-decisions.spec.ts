import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { recordDevTestingEvidence } from "../helpers/dev-testing-evidence.js";
const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR!;
const fixture = JSON.parse(readFileSync(join(dataDir, "optimization-fixture.json"), "utf8"));
test("K01 individual author decisions persist after reload and become stale on text changes", async ({ page, baseURL }) => {
  test.setTimeout(120000);
  const beforeDb = new DatabaseSync(join(dataDir, "narrative.db"), { readOnly: true });
  const decisionCount = Number((beforeDb.prepare("SELECT COUNT(*) AS count FROM knowledge_author_decisions").get() as any).count);
  beforeDb.close();
  recordDevTestingEvidence({
    testId: "K01 individual author decisions persist after reload and become stale on text changes",
    tag: "F04-knowledge-author-decisions",
    phase: "start",
    scope: { projectId: fixture.projectId, branchId: fixture.branchId, chapterId: fixture.chapterId },
    baseline: { decisionCount, canonEvents: 0 }
  });
  await page.addInitScript(() => sessionStorage.setItem("narrative_pi_client_id", "studio-optimizationacceptance"));
  await page.goto(baseURL!);
  await expect(page).toHaveURL(/\/projects(?:\?|$)/);
  await page.getByRole("article").filter({ has: page.getByRole("heading", { name: "优化隔离验收", exact: true }) }).getByRole("button", { name: "继续创作" }).click();
  await expect(page).toHaveURL(new RegExp(`/project/${fixture.projectId}/${fixture.branchId}`), { timeout: 20000 });
  await page.locator(".session-tab").filter({ hasText: "优化隔离会话" }).click();
  await page.getByRole("button", { name: /正文起草与入典/ }).click();
  await page.locator(".chapter-item-btn").first().click();
  const editor = page.locator(".writing-editor-core [contenteditable=true]");
  await expect(editor).toBeVisible(); await editor.click(); await page.keyboard.press("Control+a");
  await page.keyboard.insertText("知识测试作者角色原先不知自己在哪里，读信后确认自己位于西园。");
  await page.getByRole("button", { name: /保存草稿/ }).click();
  await page.getByRole("button", { name: "分析本章 / 审计" }).click();
  const panel = page.locator(".chapter-audit-panel");
  await panel.getByRole("button", { name: /深度分析本章/ }).click();
  const section = page.getByRole("region", { name: "知识候选逐条确认" });
  await expect(section).toContainText("待确认");
  await expect(section.getByText(/^知情角色：/)).toBeVisible();
  await section.getByText("核对命题与发生时间", { exact: true }).click();
  await expect(section.locator("pre")).toContainText('"predicateId": "location.at"');
  await expect(section.locator("pre")).toContainText(fixture.chapterId);
  await section.getByRole("button", { name: "暂缓", exact: true }).click(); await expect(section).toContainText("已暂缓");
  await section.getByRole("button", { name: "拒绝", exact: true }).click(); await expect(section).toContainText("已拒绝");
  await section.getByRole("button", { name: "确认知识变化", exact: true }).click(); await expect(section).toContainText("已确认");
  const db = new DatabaseSync(join(dataDir, "narrative.db"), { readOnly: true });
  try {
    expect(db.prepare("SELECT record_json FROM knowledge_author_decisions ORDER BY rowid").all().slice(decisionCount).map((row: any) => JSON.parse(row.record_json).action)).toEqual(["DEFER", "REJECT", "CONFIRM"]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM canon_events").get()).toEqual({ count: 0 });
  } finally { db.close(); }
  await page.reload(); await expect(editor).toBeVisible(); await page.getByRole("button", { name: "分析本章 / 审计" }).click();
  await expect(section).toContainText("已确认");
  const auditId = await panel.getAttribute("data-audit-id");
  await page.getByRole("button", { name: /隐藏审计面板/ }).click();
  const submissionResponse = page.waitForResponse(response => response.url().endsWith("/api/commands") && response.request().postDataJSON()?.payload?.command === "SOURCE_SUBMIT");
  await page.getByRole("button", { name: /提交本章/ }).click();
  const response = await submissionResponse;
  expect(response.request().postDataJSON().payload.semanticAnalysisRunId).toBe(auditId);
  expect((await response.json()).success).toBe(true);
  await page.getByRole("button", { name: "分析本章 / 审计" }).click();
  await expect(section).toContainText("已确认");
  await editor.click(); await page.keyboard.press("End"); await page.keyboard.insertText("正文已修改。");
  await expect(panel.getByRole("alert")).toContainText("旧 Working Context");
  await expect(section).toHaveCount(0);
  recordDevTestingEvidence({
    testId: "K01 individual author decisions persist after reload and become stale on text changes",
    tag: "F04-knowledge-author-decisions",
    phase: "finish",
    scope: { projectId: fixture.projectId, branchId: fixture.branchId, chapterId: fixture.chapterId },
    ids: {
      projectId: fixture.projectId,
      branchId: fixture.branchId,
      chapterId: fixture.chapterId,
      sessionId: fixture.sessionId,
      analysisRunId: auditId
    },
    observed: { decisionsAdded: 3, canonEvents: 0, staleOnTextChange: true }
  });
});
