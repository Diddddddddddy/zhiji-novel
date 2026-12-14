import { expect, test, type Page } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import path from "node:path";

const fixedProjectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const fixedBranchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const fixedChapterId = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
const fixedBrowserSessionId = "4a68e92c-ca1d-48ca-b172-c30b5c98f0dc";
const fixedTitle = "织机验收｜AI伪无限流设定圣经";
const referenceTitle = "作品B_隔离目标_1790403009841";

function projectIds(): string[] {
  const db = getAcceptanceDb();
  try {
    return (db.prepare("SELECT project_id FROM narrative_projects ORDER BY project_id").all() as Array<{ project_id: string }>)
      .map((row) => row.project_id);
  } finally { db.close(); }
}

async function openBook(page: Page, title = fixedTitle) {
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "继续创作" }).click();
  await expect(page).toHaveURL(/\/project\//, { timeout: 30000 });
  if (title === fixedTitle) {
    const sessionTab = page.locator(".session-tab").filter({ hasText: "验收固定浏览器会话" });
    await expect(sessionTab).toBeVisible({ timeout: 15000 });
    await sessionTab.click();
    await expect(sessionTab).toHaveClass(/active/);
  }
}

function getAcceptanceDb() {
  const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
  if (!dataDir) throw new Error("NARRATIVE_ACCEPTANCE_DATA_DIR is required.");
  const dbPath = path.join(dataDir, "narrative.db");
  return new DatabaseSync(dbPath, { readOnly: true });
}

async function recordObservation(testInfo: any, caseId: string, observations: Record<string, unknown>) {
  const runDir = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
  if (runDir) {
    const caseDir = path.join(runDir, caseId);
    await fs.mkdir(caseDir, { recursive: true });
    await fs.writeFile(path.join(caseDir, "observations.json"), JSON.stringify(observations, null, 2), "utf8");
  }
}

async function ensurePiDock(page: Page) {
  const dock = page.locator(".nos-pi-dock");
  await expect(dock).toBeAttached({ timeout: 10000 });
  const isCollapsed = await page.locator(".nos-pi-dock.collapsed").isVisible().catch(() => false);
  if (isCollapsed) {
    const toggleBtn = page.locator(".pi-toggle-rail");
    if (await toggleBtn.isVisible().catch(() => false)) {
      await toggleBtn.click();
    }
  }
  const textarea = page.locator(".nos-pi-dock .pi-textarea");
  await expect(textarea).toBeVisible({ timeout: 10000 });
  return textarea;
}

async function sendPiMessage(page: Page, text: string) {
  const textarea = await ensurePiDock(page);
  await textarea.fill(text);
  const sendBtn = page.locator(".nos-pi-dock .btn-send");
  await expect(sendBtn).toBeEnabled({ timeout: 10000 });
  await sendBtn.click();
}

test.describe("Phase A: Pi 与左侧交互纵向矩阵 (3.1)", () => {
  test.describe.configure({ mode: "serial" });
  let initialProjectIds: string[];
  test.beforeAll(() => { initialProjectIds = projectIds(); });
  test.afterAll(() => { expect(projectIds()).toEqual(initialProjectIds); });
  test.beforeEach(async ({ page }, testInfo) => {
    const bootstrap = new URL(testInfo.project.use.baseURL!).searchParams.get("bootstrap");
    await page.goto(`/?bootstrap=${encodeURIComponent(bootstrap!)}`);
    await expect(page.getByRole("heading", { name: "作品", level: 1, exact: true })).toBeVisible();
    await expect(page.getByText(/^Runtime：已连接/)).toBeVisible();
  });
  test.afterEach(async ({ page }) => {
    if (page.isClosed()) return;
    await page.evaluate(async () => {
      const { usePiWorkbenchStore } = await import('/src/stores/pi-workbench.ts');
      await usePiWorkbenchStore().releaseWriterLease();
    }).catch(() => {});
  });

  test("Scene 1: 设定页编辑末尾字立即发送，Pi 绑定当前编辑版本与 Design 目标", async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    const browserErrors: string[] = [];
    page.on("pageerror", err => browserErrors.push(err.message));

    // 1. 进入或新建作品 A
    const titleA = fixedTitle;
    await openBook(page);

    // 2. 切到设定页 (阶段 1)
    await page.getByRole("button", { name: /世界观与设定集/ }).click();
    await expect(page.locator(".narrative-design-studio")).toBeVisible();

    // 3. 点击新建设定条目并编辑最后一个字
    await page.locator(".domain-list-header .add-btn").click();
    const nameInput = page.locator(".artifact-form input.large-input");
    await expect(nameInput).toBeVisible();
    const editedValue = "旧皇城地下黑塔核心秘密_终";
    await nameInput.fill(editedValue);
    const beforeTaskDb = getAcceptanceDb();
    const taskCountBefore = (beforeTaskDb.prepare("SELECT COUNT(*) AS n FROM pi_task_bindings WHERE session_id = ?").get(fixedBrowserSessionId) as { n: number }).n;
    beforeTaskDb.close();

    // 4. 立即向 Pi 发送指令（不手动点保存），核对捕获与目标
    await sendPiMessage(page, "帮我整理一下这几条设定，第一章先别揭露幕后原因");

    // 若触发意图建议弹窗，核对建议详情后点击确认
    const confirmBox = page.locator(".el-message-box");
    if (await confirmBox.isVisible({ timeout: 3000 }).catch(() => false)) {
      await expect(confirmBox).toContainText("建议作为正式任务");
      await page.locator(".el-message-box button").filter({ hasText: /按建议执行/ }).click();
    }

    // 5. 断言 SQLite 快照与任务绑定
    await expect.poll(() => {
      const taskDb = getAcceptanceDb();
      try {
        const row = taskDb.prepare("SELECT COUNT(*) AS n FROM pi_task_bindings WHERE session_id = ?").get(fixedBrowserSessionId) as { n: number };
        return row.n;
      } finally { taskDb.close(); }
    }, { timeout: 150_000 }).toBeGreaterThan(taskCountBefore);
    await expect.poll(() => {
      const taskDb = getAcceptanceDb();
      try {
        const row = taskDb.prepare("SELECT state FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC LIMIT 1")
          .get(fixedBrowserSessionId) as { state: string };
        return row.state;
      } finally { taskDb.close(); }
    }, { timeout: 150_000 }).toBe("COMPLETED");
    const db = getAcceptanceDb();
    const snapshots = db.prepare(`
      SELECT snapshot_id, surface, structured_state_json, working_version
      FROM working_context_snapshots
      WHERE surface = 'DESIGN' AND project_id = ? AND branch_id = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(fixedProjectId, fixedBranchId) as any;

    expect(snapshots).toBeDefined();
    expect(snapshots.surface).toBe("DESIGN");
    expect(snapshots.structured_state_json).toContain("旧皇城地下黑塔核心秘密_终");
    expect(browserErrors).toEqual([]);
    db.close();

    await recordObservation(testInfo, "Scene1-DesignSnapshot", {
      url: page.url(),
      titleA,
      snapshotId: snapshots.snapshot_id,
      surface: snapshots.surface,
      workingVersion: snapshots.working_version,
      browserErrors
    });
  });

  test("Scene 2: 从设定切规划再切第3章，Pi 作用域提示更新且草稿重定位", async ({ page }, testInfo) => {
    const browserErrors: string[] = [];
    page.on("pageerror", err => browserErrors.push(err.message));

    await openBook(page);

    // 1. 位于设定页时输入未发送草稿
    await page.getByRole("button", { name: /世界观与设定集/ }).click();
    const piInput = await ensurePiDock(page);
    await piInput.fill("草稿未发送文本：整理设定");

    // 2. 切到规划页
    await page.getByRole("button", { name: /大纲与故事线网络/ }).click();
    await expect(page.locator(".narrative-plan-studio")).toBeVisible();
    // Pi 输入草稿应保留，不被清空
    await expect(piInput).toHaveValue("草稿未发送文本：整理设定");

    // 3. 切到既有的固定章节
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    const chapterButtons = page.locator(".chapter-item-btn");
    await expect(chapterButtons.first()).toBeVisible();
    await chapterButtons.first().click();

    // 4. 核对当前作用域与目标不可落到旧页面/旧章节
    await sendPiMessage(page, "检查本章节奏");

    const confirmBox = page.locator(".el-message-box");
    if (await confirmBox.isVisible({ timeout: 2500 }).catch(() => false)) {
      await page.locator(".el-message-box button").filter({ hasText: /按建议执行/ }).click();
    }

    // 验证当前工作上下文作用域
    await page.waitForTimeout(2000);
    const db = getAcceptanceDb();
    const latestSnapshot = db.prepare(`
      SELECT surface, focused_object_type, focused_object_id
      FROM working_context_snapshots
      WHERE surface = 'MANUSCRIPT' AND project_id = ? AND branch_id = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(fixedProjectId, fixedBranchId) as any;

    expect(latestSnapshot).toBeDefined();
    expect(latestSnapshot.surface).toBe("MANUSCRIPT");
    expect(latestSnapshot.focused_object_type).toBe("CHAPTER");
    expect(latestSnapshot.focused_object_id).toBe(fixedChapterId);
    expect(browserErrors).toEqual([]);
    db.close();

    await recordObservation(testInfo, "Scene2-ScopeRetargeting", {
      url: page.url(),
      surface: latestSnapshot.surface,
      focusedObjectType: latestSnapshot.focused_object_type,
      focusedObjectId: latestSnapshot.focused_object_id,
      browserErrors
    });
  });

  test("Scene 3: Pi 响应流式进行中切作品 B 再切回 A，会话与产物不污染", async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const browserErrors: string[] = [];
    page.on("pageerror", err => browserErrors.push(err.message));

    // 创建作品 A
    const titleA = fixedTitle;
    const titleB = referenceTitle;

    // 进入作品 A 发送请求
    await openBook(page);
    await sendPiMessage(page, "聊聊这本书的主线节奏，先不要修改内容");

    const confirmBox = page.locator(".el-message-box");
    if (await confirmBox.isVisible({ timeout: 2500 }).catch(() => false)) {
      await page.locator(".el-message-box button").filter({ hasText: /按建议执行/ }).click();
    }
    const transcriptInit = page.locator(".pi-transcript-scroll");
    await expect(transcriptInit).toContainText("聊聊这本书的主线节奏", { timeout: 30000 });

    // 立即通过导航退回书架并切入作品 B
    await page.locator(".back-link-btn").click();
    await expect(page.getByRole("heading", { name: "作品", level: 1 })).toBeVisible();
    await openBook(page, referenceTitle);

    // 作品 B 的 Pi 会话不应包含作品 A 的流式消息或产物
    await ensurePiDock(page);
    const transcriptB = page.locator(".pi-transcript-scroll");
    await expect(transcriptB).not.toContainText("聊聊这本书的主线节奏");

    // 切回作品 A，会话完整且正常归属
    await page.locator(".back-link-btn").click();
    await expect(page.getByRole("heading", { name: "作品", level: 1 })).toBeVisible();
    await openBook(page);
    await ensurePiDock(page);
    const transcriptA = page.locator(".pi-transcript-scroll");
    await expect(transcriptA).toContainText("聊聊这本书的主线节奏", { timeout: 30000 });
    expect(browserErrors).toEqual([]);

    await recordObservation(testInfo, "Scene3-CrossProjectIsolation", {
      url: page.url(),
      titleA,
      titleB,
      browserErrors
    });
  });

  test("Scene 4: 正文局部候选卡生成、局部 Apply、富文本变化及重启持久化", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const browserErrors: string[] = [];
    page.on("pageerror", err => browserErrors.push(err.message));

    const title = fixedTitle;
    await openBook(page);

    // 1. 进入既有正文测试章节
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    await expect(page.locator(".chapter-item-btn").first()).toBeVisible();
    await page.locator(".chapter-item-btn").first().click();
    const editor = page.locator(".writing-editor-core [contenteditable='true']");
    await expect(editor).toBeVisible({ timeout: 10000 });

    const originalText = "林默推开沉重的石门。风从廊道尽头吹来，带着一丝刺鼻的硫磺味。他握紧了腰间的短刃。";
    await editor.fill(originalText);
    await page.getByRole("button", { name: "保存草稿" }).click();
    await expect(page.locator(".draft-version-pill")).toContainText(/v\d+/);

    // 2. 发送润色指令
    await sendPiMessage(page, "把这段写得自然一点，事实和人物口吻别动");

    // 若有意图确认框则确认
    const confirmBox4 = page.locator(".el-message-box");
    if (await confirmBox4.isVisible({ timeout: 2500 }).catch(() => false)) {
      await page.locator(".el-message-box button").filter({ hasText: /按建议执行/ }).click();
    }

    // 3. 观察候选卡卡片出现并进行局部 Apply
    // 等待提案卡片渲染
    const artifactCard = page.locator(".artifacts-container .nos-artifact-card").first();
    await expect(artifactCard).toBeVisible({ timeout: 60000 });
    const applyBtn = artifactCard.getByRole("button", { name: /应用到工作拷贝/ });
    await expect(applyBtn).toBeEnabled();
    await applyBtn.click();
    await expect(artifactCard).toContainText("已应用");

    // 保存草稿并重启页面检验
    await page.getByRole("button", { name: "保存草稿" }).click();
    await page.reload();
    await expect(editor).toBeVisible({ timeout: 10000 });
    const persistentText = await editor.textContent();
    expect(persistentText).toBeTruthy();
    expect(persistentText).not.toBe(originalText);
    const db = getAcceptanceDb();
    expect((db.prepare("SELECT COUNT(*) AS n FROM artifact_apply_attempts WHERE state = 'APPLIED' AND receipt_id IS NOT NULL").get() as { n: number }).n).toBeGreaterThan(0);
    db.close();
    expect(browserErrors).toEqual([]);

    await recordObservation(testInfo, "Scene4-CandidateApplyPersistence", {
      url: page.url(),
      title,
      persistentText,
      browserErrors
    });
  });

  test("Scene 5: 意图建议取消不丢输入，讨论请求不自动改写正文", async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const browserErrors: string[] = [];
    page.on("pageerror", err => browserErrors.push(err.message));

    const title = fixedTitle;
    await openBook(page);
    const beforeDb = getAcceptanceDb();
    const taskCountBefore = (beforeDb.prepare("SELECT COUNT(*) AS n FROM pi_task_bindings").get() as { n: number }).n;
    const draftCountBefore = (beforeDb.prepare("SELECT COUNT(*) AS n FROM working_drafts").get() as { n: number }).n;
    beforeDb.close();

    // 1. 发送讨论性质内容：“我想聊聊这一章的节奏，还不急着改”
    const discussText = "我想聊聊这一章的节奏，还不急着改";
    const piInput = await ensurePiDock(page);
    await piInput.fill(discussText);
    const sendBtn = page.locator(".nos-pi-dock .btn-send");
    await sendBtn.click();

    // 讨论不应弹正式任务确认框，或者若是弹出作者点击取消
    const confirmBox = page.locator(".el-message-box");
    if (await confirmBox.isVisible({ timeout: 2000 }).catch(() => false)) {
      // 点击取消/留在输入框
      await page.locator(".el-message-box button").filter({ hasText: /留在输入框/ }).click();
      // 输入框内容必须完整保留！
      await expect(piInput).toHaveValue(discussText);
    } else {
      await expect(page.locator(".pi-transcript-scroll")).toContainText(discussText, { timeout: 30000 });
    }
    const afterDb = getAcceptanceDb();
    expect((afterDb.prepare("SELECT COUNT(*) AS n FROM pi_task_bindings").get() as { n: number }).n).toBe(taskCountBefore);
    expect((afterDb.prepare("SELECT COUNT(*) AS n FROM working_drafts").get() as { n: number }).n).toBe(draftCountBefore);
    afterDb.close();
    expect(browserErrors).toEqual([]);

    await recordObservation(testInfo, "Scene5-DiscussionRetain", {
      url: page.url(),
      title,
      discussText,
      browserErrors
    });
  });

  test("Scene 6: 原始 Markdown 附件经确认生成世界观候选并保留来源", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await openBook(page);
    const biblePath = process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD;
    if (!biblePath) throw new Error("NARRATIVE_ACCEPTANCE_BIBLE_MD is required");
    const dbBefore = getAcceptanceDb();
    const countBefore = (dbBefore.prepare("SELECT COUNT(*) AS n FROM pi_task_bindings WHERE session_id = ?").get(fixedBrowserSessionId) as { n: number }).n;
    dbBefore.close();
    await page.locator(".nos-pi-dock input[type='file']").setInputFiles(biblePath);
    const attachment = page.locator(".attachment-card").first();
    await expect(attachment).toContainText("AI伪无限流_项目设定圣经_v0.1.md");
    await attachment.locator(".intent-select").selectOption("EXTRACT_WORLD");
    const input = await ensurePiDock(page);
    await input.fill("帮我把这份设定整理成世界规则，第一章不要剧透幕后真相，先给我看候选");
    await page.locator(".nos-pi-dock .btn-send").click();
    await expect(page.locator(".el-message-box")).toContainText("带来源的世界观候选");
    await page.locator(".el-message-box button").filter({ hasText: "生成候选" }).click();
    await expect.poll(() => {
      const db = getAcceptanceDb();
      try {
        return (db.prepare("SELECT COUNT(*) AS n FROM pi_task_bindings WHERE session_id = ?").get(fixedBrowserSessionId) as { n: number }).n;
      } finally { db.close(); }
    }, { timeout: 90_000 }).toBeGreaterThan(countBefore);
    await expect.poll(() => {
      const db = getAcceptanceDb();
      try {
        return (db.prepare("SELECT state FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC LIMIT 1").get(fixedBrowserSessionId) as { state: string }).state;
      } finally { db.close(); }
    }, { timeout: 90_000 }).toBe("COMPLETED");
    const artifact = page.locator(".artifacts-container .nos-artifact-card").first();
    await expect(artifact).toBeVisible({ timeout: 30_000 });
    const db = getAcceptanceDb();
    const task = db.prepare("SELECT task_id,binding_json FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(fixedBrowserSessionId) as { task_id: string; binding_json: string };
    const binding = JSON.parse(task.binding_json) as { input: { attachmentIds?: string[] } };
    const attachmentId = binding.input.attachmentIds?.[0];
    expect(attachmentId).toBeTruthy();
    const attachmentRow = db.prepare("SELECT canonical_text_hash,normalized_content FROM pi_attachments WHERE attachment_id = ?")
      .get(attachmentId) as { canonical_text_hash: string; normalized_content: string };
    expect(attachmentRow.normalized_content).toContain("# 《伪无限流 AI 主角》项目设定圣经 v0.1");
    const proposal = db.prepare("SELECT artifact_id,payload_json FROM narrative_artifacts WHERE session_id = ? AND kind = 'DESIGN_PROPOSAL' ORDER BY created_at DESC LIMIT 1")
      .get(fixedBrowserSessionId) as { artifact_id: string; payload_json: string };
    expect(proposal.payload_json).toContain(attachmentId);
    db.close();
    await recordObservation(testInfo, "Scene6-BibleAttachmentCandidate", { prompt: "帮我把这份设定整理成世界规则，第一章不要剧透幕后真相，先给我看候选", biblePath, projectId: fixedProjectId, taskId: task.task_id, attachmentId, attachmentHash: attachmentRow.canonical_text_hash, artifactId: proposal.artifact_id });
  });
});
