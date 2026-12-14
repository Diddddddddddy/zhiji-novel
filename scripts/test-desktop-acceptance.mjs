import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evidenceDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
const appData = process.env.APPDATA;
const executable = process.env.NARRATIVE_DESKTOP_EXECUTABLE;
if (process.platform !== "win32") throw new Error("DESKTOP_ACCEPTANCE_REQUIRES_WINDOWS");
if (!evidenceDir) throw new Error("NARRATIVE_ACCEPTANCE_RUN_DIR_MISSING");
if (!appData) throw new Error("APPDATA_MISSING");
if (!executable || !path.isAbsolute(executable)) throw new Error("NARRATIVE_DESKTOP_EXECUTABLE must be an absolute installed-app path");
await fs.access(executable);

const dataDir = path.resolve(appData, "io.narrativeos.studio");
const databasePath = path.join(dataDir, "narrative.db");
await fs.access(databasePath);
const runId = path.basename(path.dirname(evidenceDir));
const projectTitle = `验收样本｜桌面书架 ${runId}`;
const chapterTitle = `验收样本｜关闭重开章节 ${runId.slice(-8)}`;
const draftText = `验收样本 ${runId}：林遥在雨夜拾到一枚没有刻字的铜钥匙。她还不知道钥匙属于谁。`;
const startedAt = new Date().toISOString();
const stageResults = [];
let child;
let browser;
let page;
let activeContext;
let activePort;

const assert = (condition, message) => { if (!condition) throw new Error(message); };

function readBookshelfSnapshot() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get();
    const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
    return {
      integrity: integrity?.integrity_check ?? null,
      foreignKeyViolations: foreignKeys.length,
      projectIds: db.prepare("SELECT project_id FROM narrative_projects ORDER BY project_id").all().map(row => row.project_id),
      chapterCount: Number(db.prepare("SELECT COUNT(*) AS count FROM project_chapters").get().count),
      draftCount: Number(db.prepare("SELECT COUNT(*) AS count FROM working_drafts").get().count)
    };
  } finally { db.close(); }
}

const baselineDatabase = readBookshelfSnapshot();
assert(baselineDatabase.integrity === "ok", "DESKTOP_FORMAL_DB_BASELINE_INTEGRITY_FAILED");
assert(baselineDatabase.foreignKeyViolations === 0, `DESKTOP_FORMAL_DB_BASELINE_FOREIGN_KEY_VIOLATIONS:${baselineDatabase.foreignKeyViolations}`);

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to reserve loopback debug port");
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

async function launchDesktop() {
  activePort = await reservePort();
  const childEnv = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${activePort}` };
  delete childEnv.NARRATIVE_DATA_DIR;
  delete childEnv.NARRATIVE_ACCEPTANCE_DATA_DIR;
  delete childEnv.NARRATIVE_ACCEPTANCE_API_KEY;
  delete childEnv.DASHSCOPE_API_KEY;
  delete childEnv.OPENAI_API_KEY;
  child = spawn(executable, [], { cwd: repositoryRoot, env: childEnv, stdio: "ignore", windowsHide: false });
  child.once("error", error => { child.spawnFailure = error; });
  const endpoint = `http://127.0.0.1:${activePort}/json/version`;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`DESKTOP_EXITED_DURING_STARTUP:${child.exitCode}`);
    if (child.spawnFailure) throw child.spawnFailure;
    try {
      const response = await fetch(endpoint);
      if (response.ok) {
        const metadata = await response.json();
        if (typeof metadata.Browser === "string") return;
      }
    } catch { /* WebView2 has not opened its loopback CDP endpoint yet. */ }
    await delay(250);
  }
  throw new Error(`WEBVIEW2_CDP_STARTUP_TIMEOUT:${activePort}`);
}

async function connectDesktop() {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${activePort}`, { timeout: 20_000 });
  const contexts = browser.contexts();
  assert(contexts.length > 0, "DESKTOP_WEBVIEW_CONTEXT_MISSING");
  activeContext = contexts[0];
  page = activeContext.pages()[0] ?? await activeContext.waitForEvent("page", { timeout: 20_000 });
  page.on("pageerror", error => stageResults.push({ type: "pageerror", message: error.message }));
  await page.getByRole("heading", { name: "作品", level: 1, exact: true }).waitFor({ state: "visible", timeout: 60_000 });
  await page.getByText(/^Runtime：已连接/).waitFor({ state: "visible", timeout: 60_000 });
}

async function closeDesktopThroughUi() {
  assert(page, "DESKTOP_PAGE_NOT_CONNECTED");
  await page.getByTitle("关闭", { exact: true }).click();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && child?.exitCode === null) await delay(200);
  assert(child?.exitCode !== null, "DESKTOP_UI_CLOSE_DID_NOT_EXIT_PROCESS");
  if (browser) {
    try { await browser.close(); } catch { /* The Tauri window already ended the CDP connection. */ }
  }
  browser = undefined;
  page = undefined;
  activeContext = undefined;
  child = undefined;
}

async function performAuthorJourney() {
  await connectDesktop();
  const editorErrors = stageResults.filter(item => item.type === "pageerror");
  assert(editorErrors.length === 0, `DESKTOP_PAGE_ERRORS_BEFORE_INPUT:${editorErrors.map(item => item.message).join(" | ")}`);

  await activeContext.tracing.start({ screenshots: true, snapshots: true, sources: true });
  await page.getByLabel("新作品").fill(projectTitle);
  await page.getByRole("button", { name: "创建作品" }).click();
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: projectTitle, exact: true }) });
  await card.waitFor({ state: "visible", timeout: 20_000 });
  await page.reload();
  await page.getByRole("heading", { name: projectTitle, exact: true }).waitFor({ state: "visible", timeout: 30_000 });
  const reopenedCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: projectTitle, exact: true }) });
  await reopenedCard.getByRole("button", { name: "继续创作" }).click();
  await page.getByRole("button", { name: /正文起草与入典/ }).click();
  await page.getByRole("button", { name: "新建章节" }).click();
  await page.locator(".chapter-title-input").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(".chapter-title-input").fill(chapterTitle);
  const editor = page.locator(".writing-editor-core [contenteditable='true']");
  await editor.fill(draftText);
  await page.getByRole("button", { name: "保存草稿" }).click();
  await page.locator(".draft-version-pill").getByText("v1", { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
  await page.reload();
  await page.locator(".chapter-title-input").waitFor({ state: "visible", timeout: 30_000 });
  await page.locator(".chapter-title-input").waitFor({ state: "attached" });
  await page.locator(".chapter-title-input").evaluate((element, title) => {
    if (element.value !== title) throw new Error(`DRAFT_TITLE_NOT_RESTORED:${element.value}`);
  }, chapterTitle);
  await page.locator(".writing-editor-core [contenteditable='true']").getByText("林遥在雨夜拾到一枚没有刻字的铜钥匙").waitFor({ state: "visible", timeout: 20_000 });
  await page.screenshot({ path: path.join(evidenceDir, "desktop-before-close.png"), fullPage: true });
  await activeContext.tracing.stop({ path: path.join(evidenceDir, "desktop-author-journey.trace.zip") });
  stageResults.push({
    stage: "create-reload-edit-save-reload",
    projectTitle,
    chapterTitle,
    draftTextHash: createHash("sha256").update(draftText).digest("hex")
  });
  await closeDesktopThroughUi();
}

async function reopenAndVerify() {
  await launchDesktop();
  await connectDesktop();
  await activeContext.tracing.start({ screenshots: true, snapshots: true, sources: true });
  await page.getByRole("heading", { name: projectTitle, exact: true }).waitFor({ state: "visible", timeout: 30_000 });
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: projectTitle, exact: true }) });
  await card.getByRole("button", { name: "继续创作" }).click();
  await page.getByRole("button", { name: /正文起草与入典/ }).click();
  await page.locator(".chapter-title-input").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(".chapter-title-input").evaluate((element, title) => {
    if (element.value !== title) throw new Error(`RESTART_TITLE_NOT_RESTORED:${element.value}`);
  }, chapterTitle);
  await page.locator(".writing-editor-core [contenteditable='true']").getByText("林遥在雨夜拾到一枚没有刻字的铜钥匙").waitFor({ state: "visible", timeout: 20_000 });
  await page.screenshot({ path: path.join(evidenceDir, "desktop-after-reopen.png"), fullPage: true });
  await activeContext.tracing.stop({ path: path.join(evidenceDir, "desktop-restart.trace.zip") });
  const errors = stageResults.filter(item => item.type === "pageerror");
  assert(errors.length === 0, `DESKTOP_PAGE_ERRORS:${errors.map(item => item.message).join(" | ")}`);
  stageResults.push({ stage: "closed-process-reopened-and-restored", pageErrors: errors.length });
  await closeDesktopThroughUi();
}

function inspectDatabase() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get();
    const foreignKeys = db.prepare("PRAGMA foreign_key_check").all();
    const project = db.prepare("SELECT project_id,name FROM narrative_projects WHERE name=?").get(projectTitle);
    assert(project, "DESKTOP_PROJECT_NOT_PERSISTED");
    const branch = db.prepare("SELECT branch_id,name FROM narrative_branches WHERE project_id=? ORDER BY is_default DESC LIMIT 1").get(project.project_id);
    assert(branch, "DESKTOP_DEFAULT_BRANCH_NOT_PERSISTED");
    const chapter = db.prepare("SELECT chapter_id,title FROM project_chapters WHERE project_id=? AND branch_id=? AND title=?").get(project.project_id, branch.branch_id, chapterTitle);
    assert(chapter, "DESKTOP_CHAPTER_NOT_PERSISTED");
    const draft = db.prepare("SELECT draft_version,authoring_state,content FROM working_drafts WHERE project_id=? AND branch_id=? AND chapter_id=?").get(project.project_id, branch.branch_id, chapter.chapter_id);
    assert(draft && draft.content.includes(draftText), "DESKTOP_DRAFT_NOT_PERSISTED");
    assert(String(integrity?.integrity_check ?? "") === "ok", "DESKTOP_FORMAL_DB_INTEGRITY_FAILED");
    assert(foreignKeys.length === 0, `DESKTOP_FORMAL_DB_FOREIGN_KEY_VIOLATIONS:${foreignKeys.length}`);
    const projectIds = db.prepare("SELECT project_id FROM narrative_projects ORDER BY project_id").all().map(row => row.project_id);
    const chapterCount = Number(db.prepare("SELECT COUNT(*) AS count FROM project_chapters").get().count);
    const draftCount = Number(db.prepare("SELECT COUNT(*) AS count FROM working_drafts").get().count);
    const missingPriorProjects = baselineDatabase.projectIds.filter(projectId => !projectIds.includes(projectId));
    assert(missingPriorProjects.length === 0, `DESKTOP_PRIOR_PROJECTS_MISSING:${missingPriorProjects.join(",")}`);
    assert(projectIds.length === baselineDatabase.projectIds.length + 1, "DESKTOP_PROJECT_COUNT_DELTA_MISMATCH");
    assert(chapterCount === baselineDatabase.chapterCount + 1, "DESKTOP_CHAPTER_COUNT_DELTA_MISMATCH");
    assert(draftCount === baselineDatabase.draftCount + 1, "DESKTOP_DRAFT_COUNT_DELTA_MISMATCH");
    return {
      dataDir, databasePath, integrity: integrity.integrity_check, foreignKeyViolations: foreignKeys.length,
      baseline: {
        projectCount: baselineDatabase.projectIds.length,
        chapterCount: baselineDatabase.chapterCount,
        draftCount: baselineDatabase.draftCount
      },
      after: { projectCount: projectIds.length, chapterCount, draftCount },
      priorProjectsPreserved: true,
      projectId: project.project_id, projectName: project.name,
      branchId: branch.branch_id, chapterId: chapter.chapter_id, chapterTitle: chapter.title,
      draftVersion: draft.draft_version, authoringState: draft.authoring_state,
      draftMatches: draft.content.includes(draftText)
    };
  } finally { db.close(); }
}

let finalError;
try {
  await fs.mkdir(evidenceDir, { recursive: true });
  assert(path.resolve(dataDir) === path.resolve(appData, "io.narrativeos.studio"), "DESKTOP_DATA_DIR_MISMATCH");
  await launchDesktop();
  await performAuthorJourney();
  await reopenAndVerify();
  const database = inspectDatabase();
  const result = { runId, startedAt, finishedAt: new Date().toISOString(), executable, dataDir, database, stageResults };
  await fs.writeFile(path.join(evidenceDir, "desktop-result.json"), `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
  console.log(JSON.stringify(result));
} catch (error) {
  finalError = error instanceof Error ? error : new Error(String(error));
  if (page) {
    try { await page.screenshot({ path: path.join(evidenceDir, "desktop-failure.png"), fullPage: true }); } catch { /* Preserve original failure. */ }
  }
  const failurePath = path.join(evidenceDir, "desktop-failure-detail.md");
  const failure = [
    `# Desktop acceptance failure ${runId}`,
    "",
    `- Executable: ${executable}`,
    `- Data directory: ${dataDir}`,
    `- Stage: ${JSON.stringify(stageResults)}`,
    `- Error: ${finalError.stack ?? finalError.message}`,
    "- No acceptance project, chapter, or evidence was deleted.",
    ""
  ].join("\n");
  await fs.writeFile(failurePath, failure, { flag: "wx" });
} finally {
  if (browser) {
    try { await browser.close(); } catch { /* App may already have exited. */ }
  }
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), delay(5_000)]);
  }
}

if (finalError) throw finalError;
