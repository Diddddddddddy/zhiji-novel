import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";

const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
const evidenceDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const title = "织机验收｜AI伪无限流设定圣经";
if (process.platform !== "win32" || !dataDir?.includes("acceptance-evidence") || !evidenceDir) {
  throw new Error("DESKTOP_DEV_ACCEPTANCE_REQUIRES_FIXED_WINDOWS_DATA_AND_EVIDENCE");
}
const databasePath = path.join(dataDir, "narrative.db");
function projectIds() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare("SELECT project_id FROM narrative_projects ORDER BY project_id").all().map((row) => row.project_id);
  } finally { db.close(); }
}
const before = projectIds();
if (!before.includes(projectId)) throw new Error("FIXED_ACCEPTANCE_BOOK_MISSING");

const portServer = createServer();
await new Promise((resolve, reject) => portServer.listen(0, "127.0.0.1", resolve).once("error", reject));
const port = portServer.address().port;
await new Promise((resolve) => portServer.close(resolve));
const env = {
  ...process.env,
  NARRATIVE_DATA_DIR: dataDir,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  CI: "true"
};
const cli = path.resolve("apps/studio/node_modules/@tauri-apps/cli/tauri.js");
let startupLog = "";
function launch() {
  const processHandle = spawn(process.execPath, [cli, "dev", "--config", "src-tauri/tauri.dev.conf.json"], {
    cwd: path.resolve("apps/studio"), env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
  });
  processHandle.stdout.on("data", (chunk) => { startupLog += chunk.toString(); });
  processHandle.stderr.on("data", (chunk) => { startupLog += chunk.toString(); });
  return processHandle;
}
let child = launch();
async function stopProcessTree() {
  if (child.exitCode !== null || !child.pid) return;
  await new Promise((resolve, reject) => {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    killer.on("exit", resolve); killer.on("error", reject);
  });
}
let browser;
let page;
async function connect() {
  const deadline = Date.now() + 360_000;
  let webviewReady = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`TAURI_DEV_EXITED:${child.exitCode}\n${startupLog.slice(-3000)}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) { webviewReady = true; break; }
    } catch { /* Waiting for the dev WebView. */ }
    await delay(500);
  }
  if (!webviewReady) throw new Error(`DESKTOP_WEBVIEW_NOT_READY_WITHIN_360S\n${startupLog.slice(-3000)}`);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 20_000 });
  const context = browser.contexts()[0];
  page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 20_000 });
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
  await page.getByRole("heading", { name: "作品", level: 1, exact: true }).waitFor({ timeout: 60_000 });
  await page.getByText(/^Runtime：已连接/).waitFor({ timeout: 60_000 });
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await card.getByRole("button", { name: "继续创作" }).click();
  await page.getByRole("button", { name: /正文起草与入典/ }).click();
  await page.locator(".chapter-item-btn").first().click();
  return context;
}
try {
  const context = await connect();
  const editor = page.locator(".writing-editor-core [contenteditable='true']");
  await editor.waitFor({ timeout: 30_000 });
  const draftText = await editor.textContent();
  if (!draftText) throw new Error("FIXED_BOOK_DRAFT_EMPTY");
  const savedHtml = await editor.innerHTML();
  await page.getByRole("button", { name: "保存草稿" }).click();
  await page.getByRole("button", { name: "保存草稿" }).waitFor({ timeout: 30_000 });
  await page.screenshot({ path: path.join(evidenceDir, "desktop-dev-open.png"), fullPage: true });
  await page.reload();
  await editor.waitFor({ timeout: 30_000 });
  if (!(await editor.textContent())?.includes(draftText)) throw new Error("DESKTOP_DRAFT_NOT_RESTORED_AFTER_RELOAD");
  await page.screenshot({ path: path.join(evidenceDir, "desktop-dev-reopened.png"), fullPage: true });
  await context.tracing.stop({ path: path.join(evidenceDir, "desktop-dev.trace.zip") });
  const firstPid = child.pid;
  await browser.close();
  await stopProcessTree();
  // Wait for this launch's debugging endpoint to disappear before restarting.
  const closeDeadline = Date.now() + 20_000;
  while (Date.now() < closeDeadline) {
    try { await fetch(`http://127.0.0.1:${port}/json/version`); }
    catch { break; }
    await delay(200);
  }
  child = launch();
  const reopenedContext = await connect();
  const reopenedEditor = page.locator(".writing-editor-core [contenteditable='true']");
  await reopenedEditor.waitFor({ timeout: 30_000 });
  if (await reopenedEditor.innerHTML() !== savedHtml) throw new Error("DESKTOP_DRAFT_RICHTEXT_NOT_RESTORED_AFTER_PROCESS_RESTART");
  await page.screenshot({ path: path.join(evidenceDir, "desktop-dev-process-restarted.png"), fullPage: true });
  await reopenedContext.tracing.stop({ path: path.join(evidenceDir, "desktop-dev-process-restart.trace.zip") });
  const after = projectIds();
  if (JSON.stringify(after) !== JSON.stringify(before)) throw new Error("DESKTOP_DEV_CREATED_OR_REMOVED_PROJECT");
  await fs.writeFile(path.join(evidenceDir, "desktop-dev-result.json"), JSON.stringify({ dataDir, projectId, projectIdsUnchanged: true, draftText, savedHtml,
    firstPid, restartedPid: child.pid, processRestartVerified: true, url: page.url() }, null, 2), { flag: "wx" });
  console.log("DESKTOP_DEV_FIXED_BOOK_PASS");
} catch (error) {
  if (page) await page.screenshot({ path: path.join(evidenceDir, "desktop-dev-failure.png"), fullPage: true }).catch(() => {});
  await fs.writeFile(path.join(evidenceDir, "desktop-dev-startup.log"), startupLog, { flag: "wx" });
  throw error;
} finally {
  await browser?.close().catch(() => {});
  await stopProcessTree();
}
