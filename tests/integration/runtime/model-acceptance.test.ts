import { afterEach, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import { computeWorkingTextHash } from "@narrative-os/contracts";

const acceptanceDataDir = process.env.NARRATIVE_ACCEPTANCE_DATA_DIR;
const acceptanceBiblePath = process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD;
const modelProfileId = "studio-1789024494971";
const acceptanceProjectId = "prj-3c5ccddb-b84c-4322-8ac6-beaa7388c306";
const acceptanceBranchId = "br-ce1f6f9f-5e1b-431a-82b0-c4701f2bd156";
const acceptanceChapterId = "ch-27fabad5-7e7a-4f69-bbaf-17226d71cb01";
const acceptanceSessionId = "7b545db6-5627-4a40-aca1-ccbd45657395";
const acceptanceAttachmentId = "zhiji-acceptance-bible-md-20260925";
const styleSkillId = "zhiji-acceptance-style";

async function retainScenario(scenario: string, files: Record<string, string>): Promise<void> {
  const runRoot = process.env.NARRATIVE_ACCEPTANCE_RUN_DIR;
  if (!runRoot) throw new Error("ACCEPTANCE_RUN_DIR_REQUIRED: model outputs must be retained");
  const target = path.join(runRoot, scenario);
  await mkdir(target, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(target, name), content, { flag: "wx" });
  }
}

async function configureAcceptanceModel(runtime: Awaited<ReturnType<typeof createRuntime>>): Promise<void> {
  if (!acceptanceDataDir || !acceptanceBiblePath) throw new Error("ACCEPTANCE_INPUT_REQUIRED: fixed data directory and original Bible path are required");
  if (process.env.NARRATIVE_ACCEPTANCE_API_KEY || process.env.NARRATIVE_ACCEPTANCE_MODEL_ID ||
      process.env.NARRATIVE_ACCEPTANCE_MODEL_BASE_URL ||
      (process.env.NARRATIVE_ACCEPTANCE_MODEL_PROFILE_ID && process.env.NARRATIVE_ACCEPTANCE_MODEL_PROFILE_ID !== modelProfileId)) {
    throw new Error("ACCEPTANCE_MODEL_OVERRIDE_FORBIDDEN: use the existing DeepSeek profile and vault");
  }
  if (runtime.dataDir !== acceptanceDataDir) throw new Error("ACCEPTANCE_DATA_DIR_MISMATCH");
  if (!runtime.directory.getProject(acceptanceProjectId) ||
      !runtime.directory.getBranch({ projectId: acceptanceProjectId, branchId: acceptanceBranchId }) ||
      !runtime.directory.listChapters({ projectId: acceptanceProjectId, branchId: acceptanceBranchId })
        .some((chapter) => chapter.chapterId === acceptanceChapterId)) {
    throw new Error("ACCEPTANCE_FIXED_BOOK_MISSING");
  }
  const profile = await runtime.settings.getProfile(modelProfileId);
  if (!profile || profile.providerId !== "deepseek" || profile.modelId !== "deepseek-flash" ||
      !profile.isDefault || !profile.isEnabled || !profile.hasCredential) {
    throw new Error("ACCEPTANCE_DEEPSEEK_NOT_READY: verify fixed profile and encrypted credential in the fixed data directory");
  }
}

const emptyRevisions = {
  canonRevisionId: null,
  designRevisionId: null,
  planRevisionId: null,
  sourceRevisionId: null
} as const;

function collectPiTaskEvidence(sessionId: string) {
  const evidenceDb = new DatabaseSync(path.join(acceptanceDataDir!, "narrative.db"), { readOnly: true });
  try {
    const rows = evidenceDb.prepare(`
      SELECT task_id, state, binding_json, checkpoint_json
      FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at ASC
    `).all(sessionId) as Array<{ task_id: string; state: string; binding_json: string; checkpoint_json: string | null }>;
    return {
      sessionId,
      tasks: rows.map((row) => {
        const binding = JSON.parse(row.binding_json) as Record<string, any>;
        const checkpoint = row.checkpoint_json ? JSON.parse(row.checkpoint_json) as Record<string, any> : {};
        return {
          taskId: row.task_id,
          state: row.state,
          role: binding.role,
          mode: binding.mode,
          selectedSkillId: binding.selectedSkillId ?? null,
          skillVersion: binding.skillVersion ?? null,
          snapshotId: binding.input?.primarySnapshotId ?? null,
          usage: checkpoint.usage ?? null,
          toolCount: checkpoint.toolCount ?? null,
          errorCode: typeof checkpoint.error === "string"
            ? checkpoint.error.match(/^[A-Z][A-Z0-9_]+/)?.[0] ?? "OTHER"
            : null
        };
      })
    };
  } finally {
    evidenceDb.close();
  }
}

describe("production model acceptance boundary", () => {
  const resources: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (resources.length > 0) {
      await resources.pop()?.close();
    }
  }, 30_000);

  it("runs real worldbuilding, 20-chapter planning and Writer tasks through Pi from the supplied Bible", async () => {
    if (!acceptanceDataDir || !acceptanceBiblePath) throw new Error("ACCEPTANCE_INPUT_REQUIRED");
    const runtime = await createRuntime({ dataDir: acceptanceDataDir! });
    await configureAcceptanceModel(runtime);
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    resources.push({
      close: async () => {
        await server.stop();
        await runtime.close();
      }
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const session = runtime.piSessionService.getSession(acceptanceSessionId);
    expect(session).toMatchObject({ sessionId: acceptanceSessionId, projectId: acceptanceProjectId, branchId: acceptanceBranchId });

    const rawBible = await readFile(acceptanceBiblePath!, "utf8");
    const attachment = runtime.piAttachmentService.getAttachment(acceptanceAttachmentId);
    expect(attachment).toMatchObject({ attachmentId: acceptanceAttachmentId, projectId: acceptanceProjectId, sessionId: acceptanceSessionId });
    expect(attachment!.normalizedContent).toBe(rawBible.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
    const existingStyleSkill = runtime.piResourceService.getSkill(styleSkillId, "project", acceptanceProjectId);
    if (!existingStyleSkill) runtime.piResourceService.saveSkill({
      name: styleSkillId, scope: "project", projectId: acceptanceProjectId,
      description: "克制的正文润色风格：保留事实和人物口吻，减少多余情绪化修辞",
      markdownBody: "# 克制润色\n只润色用户选中的正文。保留事实、人物口吻、视角和未触及段落；不添加新行动。"
    });

    const designSnapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: acceptanceProjectId, branchId: acceptanceBranchId, surface: "DESIGN",
        focusedObjectType: "DESIGN", focusedObjectId: `${acceptanceProjectId}:design`,
        baseRevisions: emptyRevisions,
        structuredState: { designDraft: { artifacts: [], removedIds: [] } },
        summary: "根据已附设定文档整理世界规则的 Design 工作副本"
      }
    });
    const planSnapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: acceptanceProjectId, branchId: acceptanceBranchId, surface: "PLAN",
        focusedObjectType: "PLAN", focusedObjectId: `${acceptanceProjectId}:plan`,
        baseRevisions: emptyRevisions,
        structuredState: { planDraft: { bookContract: {}, volumes: [], arcs: [], plotNodes: [], chapterContracts: [], maturity: "STRUCTURAL" } },
        summary: "根据已附设定文档规划二十章的 Plan 工作副本"
      }
    });

    const manuscriptContent = "守灯人把湿透的袖口拧干，抬眼看见城门上挂着一盏没点亮的灯。";
    const manuscriptSnapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: acceptanceProjectId, branchId: acceptanceBranchId, surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER", focusedObjectId: acceptanceChapterId,
        baseRevisions: emptyRevisions,
        structuredState: { content: manuscriptContent, chapterId: acceptanceChapterId },
        summary: "待润色的一句正文，事实和视角保持不变"
      }
    });

    const tasks = [
      {
        scenario: "worldbuilding",
        role: "ARCHITECT",
        taskMode: "WORLD_BUILDING_STRUCTURING",
        kind: "DESIGN_PROPOSAL",
        snapshotId: designSnapshot.snapshotId,
        attachmentIds: [attachment!.attachmentId],
        text: "帮我把这份设定整理成可继续写作的世界规则，分清已经确定的事实、规则限制和仍需我决定的问题。第一章不要剧透幕后真相，整理结果请作为候选留给我审阅。"
      },
      {
        scenario: "twenty_chapter_outline",
        role: "PLANNER",
        taskMode: "CHAPTER_PLANNING",
        kind: "PLAN_PROPOSAL",
        snapshotId: planSnapshot.snapshotId,
        attachmentIds: [attachment!.attachmentId],
        text: "按这份设定排二十章大纲，每章写清本章目标、关键事件、人物当时知道什么，以及留给下一章的问题。前几章只推进可见线索，不提前揭开幕后真相。"
      },
      {
        scenario: "writer_polish",
        role: "WRITER",
        taskMode: "MANUSCRIPT_REWRITE",
        kind: "WORKING_DRAFT_CANDIDATE",
        snapshotId: manuscriptSnapshot.snapshotId,
        attachmentIds: [],
        text: `把这段写得自然些，语气克制一点，但别改事实和人物口吻，也别添加新行动：${manuscriptContent}`
      }
    ] as const;
    const failures: Array<{ scenario: string; message: string }> = [];
    for (const task of tasks) {
      if (process.env.NARRATIVE_ACCEPTANCE_SCENARIO && task.scenario !== process.env.NARRATIVE_ACCEPTANCE_SCENARIO) continue;
      console.info("MODEL_ACCEPTANCE_PROMPT", JSON.stringify({ scenario: task.scenario, prompt: task.text }));
      const started = performance.now();
      try {
        const preview = task.scenario === "writer_polish"
          ? await transport.sendQuery<{ skillName?: string }>({ query: "PI_INTENT_PREVIEW", text: task.text, projectId: acceptanceProjectId })
          : null;
        if (preview) expect(preview.skillName).toBe(styleSkillId);
        const result = await transport.sendCommand<{ text: string; turnId: string }>({
          command: "PI_SESSION_SEND", sessionId: session!.sessionId,
          intent: "BOUND_TASK", role: task.role, taskMode: task.taskMode,
          workingContextSnapshotId: task.snapshotId,
          attachmentIds: task.attachmentIds,
          ...(preview?.skillName ? { selectedSkillId: preview.skillName } : {}),
          text: task.text
        });
        expect(result.text.trim().length).toBeGreaterThan(0);
        expect(result.turnId).toBeTruthy();
        const artifacts = await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session!.sessionId });
        const artifact = artifacts.find((item) => item.kind === task.kind && item.state === "OPEN");
        expect(artifact, `${task.role} should create a reviewable ${task.kind} from the natural-language request`).toBeTruthy();
        if (task.scenario === "twenty_chapter_outline") {
          const proposal = artifact.payload as { changeSet?: { addedChapterContracts?: unknown[] } };
          expect(proposal.changeSet?.addedChapterContracts).toHaveLength(20);
        }
        if (task.scenario === "writer_polish") {
          const evidence = collectPiTaskEvidence(session!.sessionId);
          expect(evidence.tasks.at(-1)?.selectedSkillId).toBe(styleSkillId);
          expect(evidence.tasks.at(-1)?.skillVersion).toMatch(/^1\.0\.0:[a-f0-9]{64}$/);
        }
        await retainScenario(task.scenario, {
          "input.json": JSON.stringify({ projectId: acceptanceProjectId, branchId: acceptanceBranchId,
            sessionId: session!.sessionId, attachmentIds: task.attachmentIds,
            snapshotId: task.snapshotId, prompt: task.text, modelProfileId }, null, 2),
          "output.md": result.text,
          "artifacts.json": JSON.stringify(artifact, null, 2)
        });
        console.info("MODEL_ACCEPTANCE_RESULT", JSON.stringify({
          scenario: task.scenario,
          modelProfileId,
          artifactId: artifact.artifactId,
          turnId: result.turnId,
          durationMs: Math.round(performance.now() - started),
          responseChars: result.text.length
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await retainScenario(task.scenario, {
          "input.json": JSON.stringify({ projectId: acceptanceProjectId, branchId: acceptanceBranchId,
            sessionId: session!.sessionId, attachmentIds: task.attachmentIds,
            snapshotId: task.snapshotId, prompt: task.text, modelProfileId }, null, 2),
          "failure.md": `# ${task.scenario}\n\n- Expected: ${task.kind} from the fixed DeepSeek profile\n- Actual: ${message}\n- Session: ${session!.sessionId}\n- Task evidence: ${JSON.stringify(collectPiTaskEvidence(session!.sessionId))}\n`
        });
        failures.push({ scenario: task.scenario, message });
        console.error("MODEL_ACCEPTANCE_CASE_FAILURE", JSON.stringify({
          scenario: task.scenario, durationMs: Math.round(performance.now() - started), message
        }));
      } finally {
        console.info("MODEL_ACCEPTANCE_PI_TASKS", JSON.stringify(collectPiTaskEvidence(session!.sessionId)));
      }
    }
    expect(failures).toEqual([]);
  }, 600_000);

  it.skipIf(process.env.NARRATIVE_ACCEPTANCE_SCENARIO === "writer_polish")("runs FULL chapter audit against the configured model", async () => {
    if (!acceptanceDataDir || !acceptanceBiblePath) throw new Error("ACCEPTANCE_INPUT_REQUIRED");
    const runtime = await createRuntime({ dataDir: acceptanceDataDir! });
    await configureAcceptanceModel(runtime);
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    resources.push({ close: async () => { await server.stop(); await runtime.close(); } });
    const keeperId = "acceptance-character-keeper";
    const existingKeeper = runtime.kernel.getEntity(keeperId);
    if (existingKeeper) {
      expect(existingKeeper).toMatchObject({ projectId: acceptanceProjectId, branchId: acceptanceBranchId, type: "Character", displayName: "守灯人" });
    } else {
      runtime.kernel.createEntity({
        projectId: acceptanceProjectId,
        branchId: acceptanceBranchId,
        id: keeperId,
        type: "Character",
        displayName: "守灯人",
        actor: { kind: "user", id: "model-acceptance" },
        operationId: "acceptance-full-audit-character",
        origin: { source: "model-acceptance-fixture" }
      });
    }
    const content = "守灯人把湿透的袖口拧干，抬眼看见城门上挂着一盏没点亮的灯。他不知道这盏灯为什么会出现在那里。";
    const snapshot = runtime.workingContextService.putSnapshot({
      projectId: acceptanceProjectId, branchId: acceptanceBranchId, surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER", focusedObjectId: acceptanceChapterId,
      baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
      structuredState: { content }, summary: "FULL audit acceptance input"
    });
    const transport = new HttpStudioTransport({ baseUrl });
    console.info("MODEL_ACCEPTANCE_PROMPT", JSON.stringify({
      scenario: "full_chapter_audit",
      prompt: "看看这一章有没有人知道了不该知道的事，以及事实、因果或视角是否前后矛盾。",
      chapterTextHash: computeWorkingTextHash(content)
    }));
    const started = performance.now();
    const report = await transport.sendCommand<{ auditId: string; interpretation?: unknown }>({
      command: "CHAPTER_AUDIT_RUN", modelProfileId,
      request: {
        projectId: acceptanceProjectId, branchId: acceptanceBranchId, chapterId: acceptanceChapterId,
        draftSnapshotId: snapshot.snapshotId, draftContentHash: snapshot.contentHash,
        draftTextHash: computeWorkingTextHash(content), draftWorkingVersion: snapshot.workingVersion,
        baseRevisions: snapshot.baseRevisions, mode: "FULL", includeSoftDiagnostics: true
      }
    });
    expect(report.auditId).toBeTruthy();
    expect(report.interpretation).toBeTruthy();
    const auditSession = runtime.piSessionService.listSessions({ projectId: acceptanceProjectId, branchId: acceptanceBranchId })
      .find((item) => item.title === `FULL 章节审计｜${acceptanceChapterId}`);
    expect(auditSession).toBeTruthy();
    await retainScenario("full_chapter_audit", {
      "input.json": JSON.stringify({ projectId: acceptanceProjectId, branchId: acceptanceBranchId,
        chapterId: acceptanceChapterId, snapshotId: snapshot.snapshotId, modelProfileId,
        prompt: "看看这一章有没有人知道了不该知道的事，以及事实、因果或视角是否前后矛盾。" }, null, 2),
      "output.md": JSON.stringify(report, null, 2)
    });
    console.info("MODEL_ACCEPTANCE_RESULT", JSON.stringify({
      scenario: "full_chapter_audit",
      modelProfileId,
      auditId: report.auditId,
      durationMs: Math.round(performance.now() - started),
      interpretationPresent: Boolean(report.interpretation)
    }));
    console.info("MODEL_ACCEPTANCE_PI_TASKS", JSON.stringify(collectPiTaskEvidence(auditSession!.sessionId)));
  }, 240_000);
});
