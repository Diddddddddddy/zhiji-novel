/**
 * T4 共享 helper：仅抽取各固定书 spec 确实重复的逻辑 ——
 * 固定书打开、只读 SQL、证据写入、场景选择门禁、项目集合断言。
 * 不引入新的 Runtime / 资源注册表 / 数据库。
 */
import { expect, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";

export const FIXED_PROJECT_ID = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
export const FIXED_BRANCH_ID = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
export const FIXED_CHAPTER_ID = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
export const FIXED_SESSION_ID = "4a68e92c-ca1d-48ca-b172-c30b5c98f0dc";
export const FIXED_TITLE = "织机验收｜AI伪无限流设定圣经";

export function readSql<T = any>(sql: string, ...args: any[]): T[] {
  const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
  if (!dataDir) throw new Error("NARRATIVE_ACCEPTANCE_DATA_DIR_REQUIRED");
  const db = new DatabaseSync(path.join(dataDir, "narrative.db"), { readOnly: true });
  try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); }
}

export function readSqlOne<T = any>(sql: string, ...args: any[]): T | undefined {
  return readSql<T>(sql, ...args)[0];
}

export function projectIds(): string[] {
  return readSql<{ project_id: string }>("SELECT project_id FROM narrative_projects ORDER BY project_id")
    .map((row) => row.project_id);
}

export async function retain(name: string, value: unknown): Promise<void> {
  const runDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
  if (!runDir) throw new Error("EVIDENCE_DIRECTORY_REQUIRED");
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(path.join(runDir, `${name}.json`), JSON.stringify(value, null, 2), { flag: "wx" });
}

/** 打开固定书并进入“验收固定浏览器会话”。 */
export async function openFixedBook(page: Page, baseURL: string): Promise<void> {
  await page.goto(baseURL);
  await expect(page.getByText(/^Runtime：已连接/)).toBeVisible({ timeout: 30_000 });
  const book = page.getByRole("article").filter({ has: page.getByRole("heading", { name: FIXED_TITLE, exact: true }) });
  await book.getByRole("button", { name: "继续创作" }).click();
  const session = page.locator(".session-tab").filter({ hasText: "验收固定浏览器会话" });
  await session.click({ timeout: 30_000 });
}

/**
 * T1/T4 场景选择门禁：真实模型文件必须显式选择场景才运行，
 * 防止整文件误触发付费任务。scenario 名以分号分隔。
 */
export function scenarioSelected(title: string): boolean {
  const selected = (process.env.NARRATIVE_ACCEPTANCE_SCENARIO ?? "")
    .split(";").map((item) => item.trim()).filter(Boolean);
  return selected.includes("ALL") || selected.includes(title);
}

export const SCENARIO_SKIP_MESSAGE =
  "EXPLICIT_SCENARIO_REQUIRED: set NARRATIVE_ACCEPTANCE_SCENARIO=<title|ALL> with NARRATIVE_ACCEPTANCE_REAL_MODEL=1";
