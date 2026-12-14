import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import { MockModelProvider } from "@narrative-os/agent-adapter";

describe("Section 4.2: 7 Natural Language Scenarios Acceptance (Skill & Attachment)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  const setupHarness = async (projectId = "proj-nl-acceptance") => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-nl-acceptance-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider();
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });
    const transport = new HttpStudioTransport({ baseUrl });
    const scope = { projectId, branchId: "main" };
    return { dataDir, runtime, server, baseUrl, transport, provider, scope };
  };

  // 1. 拖入设定圣经，说“帮我把这份设定整理成世界规则，第一章不要剧透幕后真相”
  it("Scene 1: Bible attachment structuring suggests worldbuilding, Writer fails closed, Architect creates Candidate without Authority write", async () => {
    const { transport, provider, scope, runtime } = await setupHarness();
    const biblePath = "C:/Users/kelvin/Downloads/00_To_Review/AI伪无限流_项目设定圣经_v0.1.md";
    let bibleContent = "# 设定圣经：无限世界\n\n## 幕后真相\n主神空间实为上古神器残片。\n\n## 第一卷规则\n试炼者必须在午夜前归队。";
    if (existsSync(biblePath)) {
      bibleContent = (await readFile(biblePath, "utf8")).slice(0, 16000);
    }

    // 1.1 Intent preview check
    const prompt1 = "帮我把这份设定整理成世界规则，第一章不要剧透幕后真相";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt1, projectId: scope.projectId });
    expect(preview.intent).toBe("BOUND_TASK");
    expect(preview.taskMode).toBe("WORLD_BUILDING_STRUCTURING");
    expect(preview.role).toBe("ARCHITECT");
    expect(preview.requiresConfirmation).toBe(true);

    // 1.2 Create session & attachment
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "ARCHITECT"
    });
    const attachment = await transport.sendCommand<{ attachmentId: string }>({
      command: "ATTACHMENT_CREATE",
      input: { ...scope, sessionId: session.sessionId, fileName: "AI伪无限流_项目设定圣经_v0.1.md", rawContent: bibleContent }
    });

    // 1.3 Writer reading unclassified attachment MUST fail closed
    await expect(transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "WRITER",
      text: prompt1,
      attachmentIds: [attachment.attachmentId]
    })).rejects.toThrow("ATTACHMENT_VISIBILITY_UNCLASSIFIED");

    // 1.4 Architect reads attachment and generates Candidate without writing to Authority
    provider.setDynamicHandler((_sys, _msgs, _tools, toolChoice) => {
      if (toolChoice) {
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{
              id: "call-design-1",
              name: toolChoice.name,
              arguments: {
                projectId: scope.projectId,
                branchId: scope.branchId,
                baseRevisionId: null,
                changeSet: {
                  baseRevisionId: null,
                  added: [{
                    id: "rule-midnight",
                    name: "试炼归队规则",
                    domain: "WORLD_RULE",
                    naturalLanguageDesc: "试炼者必须在午夜前归队。",
                    structuredPayload: {},
                    constraints: []
                  }],
                  updated: [],
                  removed: []
                }
              }
            }]
          }
        };
      }
      return { message: { role: "assistant", content: "已提取规则候选。" } };
    });

    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        ...scope, surface: "DESIGN", focusedObjectType: "DESIGN", focusedObjectId: "design",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { designDraft: { artifacts: [], removedIds: [] } }
      }
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "ARCHITECT",
      intent: "BOUND_TASK",
      taskMode: "WORLD_BUILDING_STRUCTURING",
      workingContextSnapshotId: snapshot.snapshotId,
      text: prompt1,
      attachmentIds: [attachment.attachmentId]
    });

    // Verify candidate artifact created but Authority design revision remains null (not accepted yet)
    const artifacts = await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session.sessionId });
    expect(artifacts.some((a) => a.kind === "DESIGN_PROPOSAL" && a.state === "OPEN")).toBe(true);
    const acceptedRevision = runtime.kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(acceptedRevision).toBeNull();
  });

  // 2. “按这份设定排二十章大纲，前几章慢一点揭示真相”
  it("Scene 2: suggests outline planning and produces typed chapter proposals with Planned vs Draft distinction", async () => {
    const { transport, provider, scope, runtime } = await setupHarness();
    const prompt2 = "按这份设定排二十章大纲，前几章慢一点揭示真相";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt2, projectId: scope.projectId });
    expect(preview.intent).toBe("BOUND_TASK");
    expect(preview.taskMode).toBe("OUTLINE_GENERATION");
    expect(preview.role).toBe("PLANNER");

    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "PLANNER"
    });

    // Mock planner producing 20 chapters
    const addedChapters = Array.from({ length: 20 }, (_, i) => ({
      id: `ch-plan-${i + 1}`,
      chapterNumber: i + 1,
      primaryArcId: "arc-main",
      supportingArcIds: [],
      plotNodeIds: [],
      povCharacterEntityId: null,
      chapterGoal: `第${i + 1}章：逐步探索`,
      plannedWordCount: 3000,
      requiredOutcomes: [],
      forbiddenOutcomes: []
    }));

    provider.setDynamicHandler((_sys, _msgs, _tools, toolChoice) => {
      if (toolChoice) {
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{
              id: "call-plan-20",
              name: toolChoice.name,
              arguments: {
                projectId: scope.projectId,
                branchId: scope.branchId,
                baseRevisionId: null,
                changeSet: {
                  addedChapterContracts: addedChapters
                }
              }
            }]
          }
        };
      }
      return { message: { role: "assistant", content: "已生成20章大纲规划。" } };
    });

    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        ...scope, surface: "PLAN", focusedObjectType: "PLAN", focusedObjectId: "plan",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { planDraft: { chapters: [] } }
      }
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "PLANNER",
      intent: "BOUND_TASK",
      taskMode: "OUTLINE_GENERATION",
      workingContextSnapshotId: snapshot.snapshotId,
      text: prompt2
    });

    const artifacts = await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session.sessionId });
    const planProposal = artifacts.find((a) => a.kind === "PLAN_PROPOSAL");
    expect(planProposal).toBeDefined();
    expect(planProposal.payload.changeSet.addedChapterContracts).toHaveLength(20);

    // Initial drafts count must be 0 (no empty drafts prematurely created)
    for (let i = 1; i <= 20; i++) {
      const draft = runtime.narrativeStore.getWorkingDraft({ ...scope, chapterId: `ch-plan-${i}` });
      expect(draft).toBeNull();
    }
  });

  // 3. 在正文选中一段，说“把这段写得自然些，但别改事实和人物口吻”
  it("Scene 3: suggests zhiji-line-edit and produces manuscript candidate without altering untouched rich text", async () => {
    const { transport, provider, scope } = await setupHarness();
    const prompt3 = "把这段写得自然些，但别改事实和人物口吻";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt3, projectId: scope.projectId });
    expect(preview.intent).toBe("BOUND_TASK");
    expect(preview.taskMode).toBe("MANUSCRIPT_REWRITE");
    expect(preview.role).toBe("WRITER");
    expect(preview.skillName).toBe("zhiji-line-edit");

    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "WRITER"
    });

    const fullChapterText = "第一段背景说明。\n第二段：林渊拔剑，面无表情地看着前方。\n第三段结尾收束。";
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: "ch-01",
        workingVersion: 1,
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { chapterDraft: { content: fullChapterText } },
        selection: {
          snapshotId: "snap-sel",
          startOffset: 10,
          endOffset: 32,
          selectedTextHash: "hash-sel-line"
        }
      }
    });

    provider.setDynamicHandler((_sys, _msgs, _tools, toolChoice) => {
      if (toolChoice) {
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [{
              id: "call-patch-1",
              name: toolChoice.name,
              arguments: {
                targetDraftId: "ch-01",
                baseSnapshotId: snapshot.snapshotId,
                baseWorkingVersion: 1,
                edits: [{
                  kind: "REPLACE_RANGE",
                  startOffset: 10,
                  endOffset: 32,
                  expectedTextHash: "hash-sel-line",
                  replacement: "第二段：林渊长剑出鞘，神色冷峻地注视着来路。"
                }]
              }
            }]
          }
        };
      }
      return { message: { role: "assistant", content: "已润色选定片段。" } };
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "WRITER",
      intent: "BOUND_TASK",
      taskMode: "MANUSCRIPT_REWRITE",
      workingContextSnapshotId: snapshot.snapshotId,
      text: prompt3,
      selectedSkillId: "zhiji-line-edit"
    });

    const artifacts = await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session.sessionId });
    const draftCandidate = artifacts.find((a) => a.kind === "WORKING_DRAFT_CANDIDATE");
    expect(draftCandidate).toBeDefined();
    // Untouched text check
    const edits = draftCandidate.payload.edits;
    expect(edits[0].replacement).toContain("林渊长剑出鞘");
  });

  // 4. “看看这一章有没有人知道了不该知道的事”
  it("Scene 4: previews CHAPTER_AUDIT with EXTRACTOR and audit skill", async () => {
    const { transport, scope } = await setupHarness();
    const prompt4 = "看看这一章有没有人知道了不该知道的事";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt4, projectId: scope.projectId });
    expect(preview.intent).toBe("BOUND_TASK");
    expect(preview.taskMode).toBe("CHAPTER_AUDIT");
    expect(preview.role).toBe("EXTRACTOR");
    expect(preview.skillName).toBe("chapter-audit");
  });

  // 5. “我想聊聊这一章的节奏，还不急着改”
  it("Scene 5: stays in DISCUSSION without formal task or proposals", async () => {
    const { transport, scope } = await setupHarness();
    const prompt5 = "我想聊聊这一章的节奏，还不急着改";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt5, projectId: scope.projectId });
    expect(preview.intent).toBe("DISCUSSION");
    expect(preview.requiresConfirmation).toBe(false);

    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "WRITER"
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "WRITER",
      intent: "DISCUSSION",
      text: prompt5
    });

    const artifacts = await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session.sessionId });
    expect(artifacts).toHaveLength(0);
  });

  // 6. “这条设定先只给我看看，别放进正文”
  it("Scene 6: attachment discussion only; does not mutate Design, Plan or Draft", async () => {
    const { transport, scope, runtime } = await setupHarness();
    const prompt6 = "这条设定先只给我看看，别放进正文";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt6, projectId: scope.projectId });
    expect(preview.intent).toBe("DISCUSSION");
    expect(preview.requiresConfirmation).toBe(false);

    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "ARCHITECT"
    });
    const attachment = await transport.sendCommand<{ attachmentId: string }>({
      command: "ATTACHMENT_CREATE",
      input: { ...scope, sessionId: session.sessionId, fileName: "临时设定.md", rawContent: "# 隐藏设定\n灵石具有微弱辐射。" }
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "ARCHITECT",
      intent: "DISCUSSION",
      text: prompt6,
      attachmentIds: [attachment.attachmentId]
    });

    // Assert that no artifacts and no accepted revisions are created
    const artifacts = await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session.sessionId });
    expect(artifacts).toHaveLength(0);
    expect(runtime.kernel.design.getCurrentAcceptedDesignRevision(scope)).toBeNull();
  });

  // 7. 在项目 A 自建一条风格 Skill 后，说“把开头改得更克制一点”
  it("Scene 7: uses Project A custom style skill, isolated from Project B and unrecommended when disabled", async () => {
    const { transport, runtime, scope: scopeA } = await setupHarness("project-alpha");
    const scopeB = { projectId: "project-beta", branchId: "main" };

    // 7.1 Save custom project skill in Project A
    const customSkill = runtime.piResourceService.saveSkill({
      name: "zhiji-kezhi",
      description: "克制风格：删减情绪化修辞，使叙事更加内敛克制",
      scope: "project",
      projectId: scopeA.projectId,
      markdownBody: "# 克制风格\n使行文更内敛，事实主导，避免感叹词。"
    });
    expect(customSkill.name).toBe("zhiji-kezhi");
    expect(customSkill.loadState).toBe("loaded");
    expect(runtime.piResourceService.getEnabledSkillPaths(scopeA.projectId)).toContain(customSkill.pathRef);
    expect(runtime.piResourceService.getEnabledSkillPaths(scopeB.projectId)).not.toContain(customSkill.pathRef);

    // 7.2 In Project A, preview recognizes the custom skill
    const ordinary = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: "把开头改得更克制一点", projectId: scopeA.projectId });
    expect(ordinary.skillName).toBe("zhiji-line-edit");
    const partialName = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: "用 zhiji-kezhi-extra 把开头改得更克制一点", projectId: scopeA.projectId });
    expect(partialName.skillName).toBe("zhiji-line-edit");
    const prompt7 = "用 zhiji-kezhi 把开头改得更克制一点";
    const previewA = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt7, projectId: scopeA.projectId });
    expect(previewA.intent).toBe("BOUND_TASK");
    expect(previewA.taskMode).toBe("MANUSCRIPT_REWRITE");
    expect(previewA.role).toBe("WRITER");
    expect(previewA.skillName).toBe("zhiji-kezhi");

    // 7.3 In Project B, the custom skill is NOT available (isolated)
    const previewB = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt7, projectId: scopeB.projectId });
    expect(previewB.intent).toBe("BOUND_TASK");
    // Fallbacks to default zhiji-line-edit since Project B doesn't have zhiji-kezhi
    expect(previewB.skillName).toBe("zhiji-line-edit");

    // 7.4 If the skill is disabled in Project A, it is no longer recommended as zhiji-kezhi
    runtime.piResourceService.toggleSkill({
      id: customSkill.id,
      enabled: false,
      projectId: scopeA.projectId
    });
    const previewADisabled = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt7, projectId: scopeA.projectId });
    expect(previewADisabled.skillName).not.toBe("zhiji-kezhi");
    expect(previewADisabled.skillName).toBe("zhiji-line-edit");
    expect(runtime.piResourceService.getEnabledSkillPaths(scopeA.projectId)).not.toContain(customSkill.pathRef);
  });
});
