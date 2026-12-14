import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { expect, test } from "@playwright/test";

const projectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const branchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const ch1Id = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
const ch2Id = "ch-2496585b-7679-48e6-9ba7-65ec2837ace4";

function readDraftRow(chapterId: string) {
  const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR!;
  const db = new DatabaseSync(path.join(dataDir, "narrative.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT content, draft_version FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(projectId, branchId, chapterId) as { content: string; draft_version: number } | undefined;
  } finally {
    db.close();
  }
}

function readConsolidationCounts(chapterId: string) {
  const dataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR!;
  const db = new DatabaseSync(path.join(dataDir, "narrative.db"), { readOnly: true });
  try {
    const digests = db
      .prepare("SELECT COUNT(*) AS cnt FROM chapter_digest_overlays WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(projectId, branchId, chapterId) as { cnt: number };
    const chunks = db
      .prepare("SELECT COUNT(*) AS cnt FROM chapter_paragraph_chunks WHERE project_id = ? AND branch_id = ? AND chapter_id = ?")
      .get(projectId, branchId, chapterId) as { cnt: number };
    return { digests: digests.cnt, chunks: chunks.cnt };
  } finally {
    db.close();
  }
}

test.describe("Wave 9.5 Writing Loop Browser Gate (Isolated Synthetic)", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    page.on("pageerror", (err) => console.error("[BROWSER PAGEERROR]", err.message));
    const baseUrl = testInfo.project.use.baseURL!;
    await page.goto(baseUrl);
    await expect(page.getByRole("heading", { name: "作品", level: 1, exact: true })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/^Runtime：已连接/)).toBeVisible({ timeout: 20000 });
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "织机验收｜AI伪无限流设定圣经", exact: true }) });
    await card.getByRole("button", { name: "继续创作" }).click();
    await expect(page).toHaveURL(/\/project\//, { timeout: 20000 });
    await page.getByRole("button", { name: /正文起草与入典/ }).click();
    await expect(page.locator(".stage-writing")).toBeVisible({ timeout: 20000 });
    await page.getByText(/第1章|灰雾站台/).first().click();
    await expect(page.locator(".chapter-title-input")).toBeVisible({ timeout: 20000 });
  });

  test("H4.1 & H4.2: scoped undo across actual Ch2 click, cancel zero-write, in-flight DRAFT_SAVE barrier + Ch2 switch, and reload retry", async ({ page }) => {
    const ch2Initial = readDraftRow(ch2Id);
    expect(ch2Initial?.draft_version).toBe(1);

    // --- H4.1: Normal append on Ch1 -> actual click to Ch2 -> Undo hidden & Ch2 DB untouched ---
    await page.evaluate(
      async ({ projectId, branchId, ch1Id }) => {
        const { useWorkbenchDeliveryStore } = await import("/src/stores/workbench-delivery.ts");
        useWorkbenchDeliveryStore().enqueueDelivery({
          target: "editor_append_chapter",
          text: "“别回头。”江渡低声说。",
          projectId,
          branchId,
          chapterId: ch1Id
        });
      },
      { projectId, branchId, ch1Id }
    );
    const undoBtn = page.getByRole("button", { name: /撤回投送/ });
    await expect(undoBtn).toBeVisible({ timeout: 10000 });

    // Actually click Chapter 2
    await page.getByText(/第2章|铁轨回声/).first().click();
    await expect(page.locator(".ProseMirror")).toContainText("第二章铁轨回声初始正文", { timeout: 10000 });
    await expect(undoBtn).toBeHidden();
    expect(readDraftRow(ch2Id)?.draft_version).toBe(1);
    expect(readDraftRow(ch2Id)?.content).toContain("第二章铁轨回声初始正文");

    // Click back to Chapter 1 -> Undo reappears; manual edit triggers conflict + 放弃撤回
    await page.getByText(/第1章|灰雾站台/).first().click();
    await expect(undoBtn).toBeVisible({ timeout: 10000 });
    const editor = page.locator(".ProseMirror");
    await editor.click();
    await editor.type("人工手改一行");
    await undoBtn.click();
    await expect(page.getByRole("button", { name: /放弃撤回/ })).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: /放弃撤回/ }).click();
    await expect(undoBtn).toBeHidden();

    // --- H4.2: Queue Ch1 & Ch2, cancel preview -> zero DRAFT_SAVE writes ---
    const commandCalls: Array<{ command: string; chapterId?: string; payload: any }> = [];
    let holdDraftSave = false;
    let releaseDraftSave!: () => void;
    let draftSaveInFlight!: () => void;
    let failNextConsolidate = false;

    await page.route("**/api/commands", async (route) => {
      const postData = route.request().postDataJSON() as any;
      const payload = postData?.payload;
      if (payload?.command) {
        commandCalls.push({
          command: payload.command,
          chapterId: payload.chapterId ?? payload.scope?.chapterId ?? payload.input?.chapterId,
          payload
        });
      }
      if (payload?.command === "DRAFT_SAVE" && holdDraftSave) {
        holdDraftSave = false;
        draftSaveInFlight();
        await new Promise<void>((resolve) => {
          releaseDraftSave = resolve;
        });
      }
      if (payload?.command === "CHAPTER_CONSOLIDATE_DRAFT" && failNextConsolidate) {
        failNextConsolidate = false;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ success: false, error: { code: "CONSOLIDATE_TRANSIENT", message: "Simulated consolidation failure" } })
        });
        return;
      }
      await route.continue();
    });

    const twoSceneText = "第一幕：雪夜站台\n“信号灯灭了。”她停步。\n\n---\n\n第二幕：黎明铁轨\n寒铁钎在掌心发烫。";
    const ch1BeforeCancel = readDraftRow(ch1Id);

    await page.evaluate(
      async ({ projectId, branchId, ch1Id, ch2Id, twoSceneText }) => {
        const { useWorkbenchDeliveryStore } = await import("/src/stores/workbench-delivery.ts");
        const store = useWorkbenchDeliveryStore();
        store.enqueueDelivery({
          target: "editor_replace_chapter_and_consolidate",
          text: twoSceneText,
          projectId,
          branchId,
          chapterId: ch1Id
        });
        store.enqueueDelivery({
          target: "editor_replace_chapter_and_consolidate",
          text: "第二章不应被误写入",
          projectId,
          branchId,
          chapterId: ch2Id
        });
      },
      { projectId, branchId, ch1Id, ch2Id, twoSceneText }
    );

    const dialog = page.locator(".el-dialog").filter({ hasText: "确认整章入稿与差异预览" });
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    expect(commandCalls.some((c) => c.command === "DRAFT_SAVE")).toBe(false);
    expect(readDraftRow(ch1Id)?.draft_version).toBe(ch1BeforeCancel?.draft_version);

    // Clear Ch2 queued item so clicking Ch2 doesn't pop Ch2's preview during mid-flight test
    await page.evaluate(
      async ({ projectId, branchId, ch2Id }) => {
        const { useWorkbenchDeliveryStore } = await import("/src/stores/workbench-delivery.ts");
        useWorkbenchDeliveryStore().consumeDeliveriesFor(
          ["editor_replace_chapter_and_consolidate"],
          { projectId, branchId, chapterId: ch2Id }
        );
      },
      { projectId, branchId, ch2Id }
    );

    // --- H4.2: Hold DRAFT_SAVE behind barrier, confirm Ch1, ACTUALLY CLICK Ch2 while DRAFT_SAVE is suspended ---
    commandCalls.length = 0;
    holdDraftSave = true;
    const inFlightPromise = new Promise<void>((resolve) => {
      draftSaveInFlight = resolve;
    });

    await page.evaluate(
      async ({ projectId, branchId, ch1Id, twoSceneText }) => {
        const { useWorkbenchDeliveryStore } = await import("/src/stores/workbench-delivery.ts");
        useWorkbenchDeliveryStore().enqueueDelivery({
          target: "editor_replace_chapter_and_consolidate",
          text: twoSceneText,
          projectId,
          branchId,
          chapterId: ch1Id
        });
      },
      { projectId, branchId, ch1Id, twoSceneText }
    );
    await expect(dialog).toBeVisible({ timeout: 10000 });
    await dialog.getByRole("button", { name: "确认替换并更新记忆" }).click();

    await inFlightPromise;
    // Actually switch to Ch2 WHILE Ch1's DRAFT_SAVE is in-flight!
    await page.getByText(/第2章|铁轨回声/).first().click();
    await expect(page.locator(".ProseMirror")).toContainText("第二章铁轨回声初始正文", { timeout: 10000 });

    // Release Ch1 DRAFT_SAVE barrier and wait for CHAPTER_CONSOLIDATE_DRAFT
    releaseDraftSave();
    await expect.poll(
      () => commandCalls.filter((c) => c.command === "CHAPTER_CONSOLIDATE_DRAFT").length,
      { timeout: 15000 }
    ).toBeGreaterThan(0);

    const draftSaves = commandCalls.filter((c) => c.command === "DRAFT_SAVE");
    const consCalls = commandCalls.filter((c) => c.command === "CHAPTER_CONSOLIDATE_DRAFT");
    expect(draftSaves.every((c) => c.chapterId === ch1Id)).toBe(true);
    expect(consCalls.every((c) => c.chapterId === ch1Id)).toBe(true);

    // Verify Ch2 UI & SQLite untouched, Ch1 SQLite updated with 2-scene text + digest + chunks
    expect(readDraftRow(ch2Id)?.draft_version).toBe(1);
    expect(readDraftRow(ch2Id)?.content).toContain("第二章铁轨回声初始正文");
    const ch1AfterReplace = readDraftRow(ch1Id);
    expect(ch1AfterReplace?.content).toContain("第一幕：雪夜站台");
    expect(ch1AfterReplace?.content).toContain("第二幕：黎明铁轨");
    const ch1Counts = readConsolidationCounts(ch1Id);
    expect(ch1Counts.digests).toBeGreaterThan(0);
    expect(ch1Counts.chunks).toBeGreaterThan(0);

    // --- H4.2: Two-stage Undo fails consolidation -> reload -> retry ONLY sends CHAPTER_CONSOLIDATE_DRAFT ---
    await page.getByText(/第1章|灰雾站台/).first().click();
    await expect(undoBtn).toBeVisible({ timeout: 10000 });
    failNextConsolidate = true;
    const savesBeforeUndo = commandCalls.filter((c) => c.command === "DRAFT_SAVE").length;
    await undoBtn.click();
    await expect(page.locator(".error")).toBeVisible({ timeout: 10000 });
    expect(commandCalls.filter((c) => c.command === "DRAFT_SAVE").length).toBe(savesBeforeUndo + 1);

    // Reload browser and confirm Stage 2 recovery survives reload without re-saving manuscript
    await page.reload();
    await expect(page.locator(".stage-writing")).toBeVisible({ timeout: 20000 });
    await page.getByText(/第1章|灰雾站台/).first().click();
    const retryBtn = page.getByRole("button", { name: /重试提炼|撤回投送/ }).first();
    await expect(retryBtn).toBeVisible({ timeout: 10000 });
    const savesBeforeRetry = commandCalls.filter((c) => c.command === "DRAFT_SAVE").length;
    const consBeforeRetry = commandCalls.filter((c) => c.command === "CHAPTER_CONSOLIDATE_DRAFT").length;
    await retryBtn.click();
    await expect.poll(
      () => commandCalls.filter((c) => c.command === "CHAPTER_CONSOLIDATE_DRAFT").length,
      { timeout: 15000 }
    ).toBeGreaterThan(consBeforeRetry);
    expect(commandCalls.filter((c) => c.command === "DRAFT_SAVE").length).toBe(savesBeforeRetry);
  });

  test("H5 & M2: dirty beat card invalidates drift, wrap-up overlay toggle race & unconditional Explore error + retry", async ({ page }, testInfo) => {
    // 1. H5: Lock BeatCard -> drift check -> dirty edit -> stale
    await page.route("**/api/commands", async (route) => {
      const postData = route.request().postDataJSON() as any;
      if (postData?.payload?.command === "CHAPTER_BEAT_DRIFT_CHECK") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            data: {
              chapterId: ch1Id,
              chapterOrder: 1,
              hasBeatCard: true,
              beatCardStatus: "LOCKED",
              aligned: true,
              usedLlm: true,
              verificationMode: "FULL_LLM",
              checkedContentHash: "any",
              checkedCardVersion: 1,
              evaluatedChars: 10,
              totalChars: 10,
              truncated: false,
              summary: "正文与细纲完全对齐",
              findings: [],
              checkedAt: Date.now()
            }
          })
        });
        return;
      }
      await route.continue();
    });

    await page.locator(".beat-card-bar .bar-left").click();
    const goalInput = page.locator(".beat-card-panel input.ink-input").first();
    await goalInput.fill("江渡取得寒铁钎");
    await page.getByRole("button", { name: /锁定本张细纲契约|解锁修改/ }).click();
    await page.getByRole("button", { name: /防跑偏快检/ }).click();
    const driftBox = page.locator(".drift-result-box");
    await expect(driftBox).toBeVisible({ timeout: 10000 });
    await goalInput.fill("江渡取得寒铁钎（未保存修改）");
    await expect(driftBox).toContainText("已过期");

    // 2. M2: Wrap-up drawer overlay toggle race (slow DRAFT response must NEVER appear under CANON-only header)
    await page.route("**/api/queries", async (route) => {
      const postData = route.request().postDataJSON() as any;
      const payload = postData?.payload;
      if (payload?.query === "CHAPTER_HANDOFF_PREVIEW_GET" && payload?.includeDraftOverlay === true) {
        await new Promise((r) => setTimeout(r, 400));
      }
      await route.continue();
    });

    await page.getByRole("button", { name: /本章收尾/ }).click();
    const drawer = page.locator(".el-drawer");
    await expect(drawer).toBeVisible({ timeout: 10000 });
    await page.evaluate(async () => {
      const { usePiWorkbenchStore } = await import("/src/stores/pi-workbench.ts");
      usePiWorkbenchStore().includeDraftOverlay = false;
    });
    await page.waitForTimeout(550);
    await expect(drawer).toContainText("仅正式入典 CANON");
    await expect(drawer).not.toContainText("初稿暂定 DRAFT");

    // 3. M2: Explore unconditional error + retry recovery
    let failBlastOnce = true;
    let failExploreOnce = true;
    await page.unroute("**/api/queries");
    await page.route("**/api/queries", async (route) => {
      const postData = route.request().postDataJSON() as any;
      const payload = postData?.payload;
      if (payload?.query === "CHAPTER_IMPACT_BLAST_RADIUS" && failBlastOnce) {
        failBlastOnce = false;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated Blast Radius Failure" }) });
        return;
      }
      if (payload?.query === "NOVEL_GRAPH_EXPLORE" && failExploreOnce) {
        failExploreOnce = false;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated Explore Failure" }) });
        return;
      }
      await route.continue();
    });

    const query = new URL(testInfo.project.use.baseURL!).search;
    await page.goto(`/project/${projectId}/${branchId}/explore${query}`);
    const ngPanel = page.locator(".novelgraph-panel");
    await expect(ngPanel).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".ng-error-banner")).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "重试加载" }).click();
    await expect(page.locator(".ng-error-banner")).toBeHidden({ timeout: 10000 });

    const blastBtn = page.getByRole("button", { name: "分析当前章改稿影响" });
    await expect(blastBtn).toBeVisible({ timeout: 10000 });
    await blastBtn.click();
    const retryBlastBtn = ngPanel.getByRole("button", { name: "重试", exact: true });
    await expect(retryBlastBtn).toBeVisible({ timeout: 10000 });
    await retryBlastBtn.click();
    await expect(retryBlastBtn).toBeHidden({ timeout: 10000 });
  });
});
