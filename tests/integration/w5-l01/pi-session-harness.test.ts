import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import { MockModelProvider, NarrativeExtension } from "@narrative-os/agent-adapter";
import type { PiStreamEvent } from "@narrative-os/contracts";

describe("W5-L01 Pi Session Runtime & Resource Harness", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it("handshakes with a real stdio MCP process, discovers and calls a read-only tool, then disables it", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-mcp-live-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const id = "research-fixture";
    runtime.piResourceService.saveMcpServer({ id, name: "Research fixture", transport: "stdio",
      command: process.execPath, args: [fileURLToPath(new URL("../../fixtures/mcp-readonly-server.mjs", import.meta.url))],
      enabled: true, scope: "project", projectId: "fixed-book" });
    const handshake = await runtime.piResourceService.testMcpServer(id);
    expect(handshake).toMatchObject({ success: true, toolsCount: 1, readToolNames: ["lookup_note"] });
    expect(await runtime.piResourceService.getResearchTools("other-book")).toHaveLength(0);
    expect(await runtime.piResourceService.getResearchTools("fixed-book")).toHaveLength(0);
    runtime.piResourceService.saveMcpServer({ id, name: "Research fixture", transport: "stdio",
      command: process.execPath, args: [fileURLToPath(new URL("../../fixtures/mcp-readonly-server.mjs", import.meta.url))],
      enabled: true, scope: "project", projectId: "fixed-book", approvedReadTools: ["lookup_note"] });
    const tools = await runtime.piResourceService.getResearchTools("fixed-book");
    expect(tools).toHaveLength(1);
    const result = await tools[0]!.execute({ topic: "chapter one" });
    expect(JSON.stringify(result)).toContain("Research note: chapter one");
    runtime.piResourceService.toggleMcpServer(id, false);
    await expect(tools[0]!.execute({ topic: "blocked" })).rejects.toThrow("MCP_SERVER_DISABLED");
  });

  it("routes an ordinary research request to a bound Pi task and calls an approved MCP read tool", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-mcp-pi-research-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider().setDynamicHandler((_system, messages, tools) => {
      const tool = tools.find((entry) => entry.name.includes("lookup_note"));
      if (!tool) return { message: { role: "assistant", content: "MCP tool was not advertised" } };
      if (messages.some((message) => message.role === "tool")) {
        return { message: { role: "assistant", content: "查到的资料已经给作者核对，不写入正文。" } };
      }
      return { message: { role: "assistant", content: "", toolCalls: [{ id: "mcp-call-1", name: tool.name,
        arguments: { topic: "城门建筑参考" } }] } };
    });
    runtime.providerFactory.getProvider = async () => provider;
    runtime.piResourceService.saveMcpServer({ id: "research-fixture", name: "Research fixture", transport: "stdio",
      command: process.execPath, args: [fileURLToPath(new URL("../../fixtures/mcp-readonly-server.mjs", import.meta.url))],
      enabled: true, scope: "project", projectId: "research-book", approvedReadTools: ["lookup_note"] });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const prompt = "帮我查一下城门建筑的参考资料，给我来源线索，先别改正文。";
    const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: prompt, projectId: "research-book" });
    expect(preview).toMatchObject({ intent: "BOUND_TASK", taskMode: "RESEARCH_TO_WORKSPACE", role: "RESEARCHER" });
    const session = await transport.sendCommand<{ sessionId: string }>({ command: "PI_SESSION_CREATE",
      projectId: "research-book", branchId: "main", defaultRole: "RESEARCHER" });
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({ command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: { projectId: "research-book", branchId: "main", surface: "DESIGN",
        focusedObjectType: "DESIGN", focusedObjectId: "design",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { researchBrief: "城门建筑参考" } } });
    const turn = await transport.sendCommand<{ text: string }>({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "RESEARCHER", intent: "BOUND_TASK", taskMode: "RESEARCH_TO_WORKSPACE",
      workingContextSnapshotId: snapshot.snapshotId, text: prompt });
    expect(turn.text).toContain("给作者核对");
    expect(provider.callHistory.some((call) => call.tools.some((name) => name.includes("lookup_note")))).toBe(true);
    expect(provider.callHistory.some((call) => call.messages.some((message) => message.role === "tool" &&
      message.content.includes("Research note: 城门建筑参考")))).toBe(true);
  });

  it.skipIf(!process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD)("sends the complete author's setting bible as a frozen attachment using a natural discussion prompt", async () => {
    const source = await readFile(process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD!, "utf8");
    const dataDir = await mkdtemp(join(tmpdir(), "w5-bible-input-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider();
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "bible-acceptance", branchId: "main", defaultRole: "RESEARCHER"
    });
    const attachment = await transport.sendCommand<{ attachmentId: string }>({
      command: "ATTACHMENT_CREATE",
      input: { projectId: "bible-acceptance", branchId: "main", sessionId: session.sessionId,
        fileName: basename(process.env.NARRATIVE_ACCEPTANCE_BIBLE_MD!), rawContent: source }
    });
    await transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, role: "RESEARCHER", intent: "DISCUSSION",
      text: "先读这份设定，告诉我第一卷开写前最需要定下来的三件事，哪些地方还没定不要替我拍板。",
      attachmentIds: [attachment.attachmentId]
    });
    const modelInput = provider.callHistory.at(-1)?.messages.map((message) => message.content).join("\n") ?? "";
    const attachmentStart = modelInput.indexOf('[{"attachmentId":');
    const attachmentEnd = modelInput.indexOf("\n[/附件原文]", attachmentStart);
    expect(attachmentStart).toBeGreaterThanOrEqual(0);
    expect(attachmentEnd).toBeGreaterThan(attachmentStart);
    const modelAttachments = JSON.parse(modelInput.slice(attachmentStart, attachmentEnd)) as Array<{ content: string }>;
    expect(modelAttachments[0]?.content === source.replace(/\r\n/g, "\n").replace(/\r/g, "\n")).toBe(true);
    expect(modelInput).toContain("哪些地方还没定不要替我拍板");
    expect(await transport.sendQuery({ query: "ARTIFACT_LIST", sessionId: session.sessionId })).toEqual([]);
  });

  it("does not report an untested MCP configuration as connected across restarts", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-mcp-status-"));
    let runtime = await createRuntime({ dataDir });
    cleanups.push(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const saved = runtime.piResourceService.saveMcpServer({ id: "example", name: "Example", transport: "http", url: "http://127.0.0.1:1/mcp", enabled: true, scope: "global", lastStatus: "connected", toolsCount: 12 });
    expect(saved.lastStatus).toBe("disconnected");
    expect(saved.toolsCount).toBeUndefined();
    const checked = await runtime.piResourceService.testMcpServer("example");
    expect(checked.success).toBe(false);
    await runtime.close();
    runtime = await createRuntime({ dataDir });
    const servers = runtime.piResourceService.listMcpServers();
    expect(servers[0]?.lastStatus).toBe("disconnected");
  });

  it("suggests formal routes for ordinary author requests but leaves ambiguous text as discussion", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-intent-preview-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const cases = [
      ["帮我把这份设定整理成世界规则，第一章不要剧透幕后真相。", "WORLD_BUILDING_STRUCTURING", "ARCHITECT"],
      ["按这个设定排二十章大纲，每章写目标和变化。", "OUTLINE_GENERATION", "PLANNER"],
      ["把这段写得自然些，但别改事实和人物口吻。", "MANUSCRIPT_REWRITE", "WRITER"],
      ["帮我看看这一章有没有人知道了不该知道的事。", "CHAPTER_AUDIT", "EXTRACTOR"]
    ] as const;
    for (const [text, taskMode, role] of cases) {
      const preview = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text });
      expect(preview.intent).toBe("BOUND_TASK");
      expect(preview.taskMode).toBe(taskMode);
      expect(preview.role).toBe(role);
      expect(preview.requiresConfirmation).toBe(true);
    }
    const ambiguous = await transport.sendQuery<any>({ query: "PI_INTENT_PREVIEW", text: "这本书接下来怎么办？" });
    expect(ambiguous.intent).toBe("DISCUSSION");
    expect(ambiguous.requiresConfirmation).toBe(false);
  });

  it("fails after one forced proposal-tool retry when the model still omits the required tool", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-formal-output-contract-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider().setDynamicHandler(() => ({
      message: { role: "assistant", content: "我已整理好世界规则。" }
    }));
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const scope = { projectId: "formal-output-contract", branchId: "main" };
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "ARCHITECT"
    });
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        ...scope, surface: "DESIGN", focusedObjectType: "DESIGN", focusedObjectId: "design",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { designDraft: { artifacts: [], removedIds: [] } }
      }
    });

    await expect(transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, intent: "BOUND_TASK", role: "ARCHITECT",
      taskMode: "WORLD_BUILDING_STRUCTURING", workingContextSnapshotId: snapshot.snapshotId,
      text: "帮我把设定整理成世界规则，未定的内容先标出来。"
    })).rejects.toThrow("MODEL_PROTOCOL_INVALID_TOOL_CHOICE: response omitted required tool 'design_propose_change'");

    expect(provider.callHistory.at(-1)?.systemPrompt).toContain("必须先读取绑定范围内的 Design 基线，再调用 design_propose_change");
    expect(provider.callHistory).toHaveLength(2);
    expect(provider.callHistory.at(-1)?.messages.some((message) => message.role === "user" && message.content.includes("交付校验"))).toBe(true);
    expect(await transport.sendQuery({ query: "ARTIFACT_LIST", sessionId: session.sessionId })).toEqual([]);
    const evidenceDb = new DatabaseSync(join(dataDir, "narrative.db"));
    try {
      const row = evidenceDb.prepare(`
        SELECT state, json_extract(checkpoint_json, '$.error') AS error,
          json_extract(checkpoint_json, '$.artifactRetryCount') AS retry_count
        FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC LIMIT 1
      `).get(session.sessionId) as { state: string; error: string; retry_count: number };
      expect(row.state).toBe("FAILED");
      expect(row.error).toContain("MODEL_PROTOCOL_INVALID_TOOL_CHOICE");
      expect(Number(row.retry_count)).toBe(1);
    } finally {
      evidenceDb.close();
    }
  });

  it("recovers a text-only formal worldbuilding answer with one forced proposal-tool retry", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-formal-output-success-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider().setDynamicHandler((_systemPrompt, _messages, _tools, toolChoice) => {
      if (!toolChoice) return { message: { role: "assistant", content: "我已整理好世界规则。" } };
      return {
        message: {
          role: "assistant",
          content: "",
          toolCalls: [{
            id: "bounded-design-retry",
            name: toolChoice.name,
            arguments: {
              projectId: scope.projectId,
              branchId: scope.branchId,
              baseRevisionId: null,
              changeSet: {
                baseRevisionId: null,
                added: [{
                  id: "retry-world-rule",
                  name: "验收世界规则",
                  domain: "WORLD_RULE",
                  naturalLanguageDesc: "只有明确由来源支持的规则进入候选。",
                  structuredPayload: { unresolved: true },
                  constraints: []
                }],
                updated: [],
                removed: []
              }
            }
          }]
        }
      };
    });
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const scope = { projectId: "formal-output-success", branchId: "main" };
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", ...scope, defaultRole: "ARCHITECT"
    });
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        ...scope, surface: "DESIGN", focusedObjectType: "DESIGN", focusedObjectId: "design",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { designDraft: { artifacts: [], removedIds: [] } }
      }
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, intent: "BOUND_TASK", role: "ARCHITECT",
      taskMode: "WORLD_BUILDING_STRUCTURING", workingContextSnapshotId: snapshot.snapshotId,
      text: "帮我把设定整理成世界规则，未定的内容先标出来。"
    });

    expect(provider.callHistory.at(-1)?.systemPrompt).toContain("必须先读取绑定范围内的 Design 基线，再调用 design_propose_change");
    expect(provider.callHistory.some((call) => call.toolChoice?.name === "design_propose_change")).toBe(true);
    expect(await transport.sendQuery<any[]>({ query: "ARTIFACT_LIST", sessionId: session.sessionId }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ kind: "DESIGN_PROPOSAL", state: "OPEN" })]));
    const evidenceDb = new DatabaseSync(join(dataDir, "narrative.db"));
    try {
      const row = evidenceDb.prepare(`
        SELECT state, json_extract(checkpoint_json, '$.artifactRetryCount') AS retry_count
        FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC LIMIT 1
      `).get(session.sessionId) as { state: string; retry_count: number };
      expect(row.state).toBe("COMPLETED");
      expect(Number(row.retry_count)).toBe(1);
    } finally {
      evidenceDb.close();
    }
  });

  it("keeps an Architect discussion secret out of a Writer formal task while preserving the discussion", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-role-isolation-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider().setDynamicHandler((_systemPrompt, messages, tools) => {
      if (messages.at(-1)?.role === "tool") {
        return { message: { role: "assistant", content: "候选补丁已创建，等待作者审阅。" } };
      }
      if (tools.some((tool) => tool.name === "manuscript_patch_propose")) {
        return { message: {
          role: "assistant",
          content: "我保留青年尚不理解词条来源的视角。",
          toolCalls: [{
            id: "writer-isolation-patch",
            name: "manuscript_patch_propose",
            arguments: { edits: [{ kind: "REPLACE_WHOLE", content: "黑潮逼近城门，青年第一次看见词条。" }] }
          }]
        } };
      }
      return { message: { role: "assistant", content: "我会遵守当前设定的可见边界。" } };
    });
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "role-isolation", branchId: "main", defaultRole: "ARCHITECT"
    });
    const secret = "主角真实身份是实验中的高级长期 Agent";
    await transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, role: "ARCHITECT", intent: "DISCUSSION",
      text: `先记住这个幕后设定，但不要让开篇角色知道：${secret}。`
    });
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        projectId: "role-isolation", branchId: "main", surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { chapterId: "chapter-1", content: "黑潮逼近城门，青年第一次看见词条。" }
      }
    });
    await transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, role: "WRITER", intent: "BOUND_TASK",
      workingContextSnapshotId: snapshot.snapshotId,
      text: "把开场写得更紧张，保留主角暂时不明白词条来源的视角。"
    });
    const writerCall = provider.callHistory.at(-1)!;
    expect(writerCall.systemPrompt).toContain("WRITER");
    expect(writerCall.tools).not.toContain("design_propose_change");
    expect(JSON.stringify(writerCall.messages)).not.toContain(secret);
    await transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, role: "ARCHITECT", intent: "DISCUSSION",
      text: "刚才我们讨论的幕后设定，应该在哪一卷才揭露？"
    });
    const resumedDiscussion = provider.callHistory.at(-1)!;
    expect(JSON.stringify(resumedDiscussion.messages)).toContain(secret);
    expect(JSON.stringify(resumedDiscussion.messages)).not.toContain("把开场写得更紧张");
  });

  it("expands a selected native Skill into the model's real input and rejects missing skills", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-skill-execution-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider().setDynamicHandler((_systemPrompt, messages, tools) => {
      if (messages.at(-1)?.role === "tool") {
        return { message: { role: "assistant", content: "正文候选已经创建。" } };
      }
      if (tools.some((tool) => tool.name === "manuscript_patch_propose")) {
        return { message: {
          role: "assistant",
          content: "已按所选 Skill 生成修改候选。",
          toolCalls: [{
            id: "writer-skill-patch",
            name: "manuscript_patch_propose",
            arguments: { edits: [{ kind: "REPLACE_WHOLE", content: "黑潮压向城门，青年握紧了手里的笔。" }] }
          }]
        } };
      }
      return { message: { role: "assistant", content: "我会先确认语气和事实边界。" } };
    });
    runtime.providerFactory.getProvider = async () => provider;
    expect(runtime.piResourceService.getEnabledSkillPaths("skill-effect").some((path) => path.includes("zhiji-line-edit"))).toBe(true);
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "skill-effect", branchId: "main", defaultRole: "WRITER"
    });
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "这段开场读起来太平了，你会怎么调整节奏？" });
    const ordinaryInput = JSON.stringify(provider.callHistory.at(-1)?.messages ?? []);
    expect(ordinaryInput).not.toContain("正式任务必须调用 manuscript_patch_propose");
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:zhiji-line-edit 把这段开场写得更紧张，保留角色原有的说话方式。" });
    const skilledInput = JSON.stringify(provider.callHistory.at(-1)?.messages ?? []);
    expect(skilledInput).toContain("正式任务必须调用 manuscript_patch_propose");
    expect(skilledInput).toContain("把这段开场写得更紧张");
    await transport.sendCommand({ command: "PI_SKILL_TOGGLE", input: {
      id: "skill-bundled-zhiji-line-edit", enabled: false, scope: "global"
    } });
    await expect(transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:zhiji-line-edit 再轻改一次" }))
      .rejects.toThrow("SKILL_NOT_AVAILABLE");
    await transport.sendCommand({ command: "PI_SKILL_TOGGLE", input: {
      id: "skill-bundled-zhiji-line-edit", enabled: true, scope: "global"
    } });
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:zhiji-line-edit 把最后一句再改得更自然。" });
    expect(JSON.stringify(provider.callHistory.at(-1)?.messages ?? [])).toContain("正式任务必须调用 manuscript_patch_propose");
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        projectId: "skill-effect", branchId: "main", surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { chapterId: "chapter-1", content: "黑潮逼近城门。" }
      }
    });
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "BOUND_TASK", workingContextSnapshotId: snapshot.snapshotId,
      text: "/skill:zhiji-line-edit 把这一句改得更紧张，事实不要变。" });
    const taskInput = JSON.stringify(provider.callHistory.at(-1)?.messages ?? []);
    expect(taskInput).toContain("正式任务必须调用 manuscript_patch_propose");
    expect(taskInput).toContain("FORMAL_TASK");
    await expect(transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:does-not-exist 继续润色" }))
      .rejects.toThrow("SKILL_NOT_AVAILABLE");
  });

  it("loads a project Skill only in its own project and survives a Runtime restart", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-project-skill-"));
    let runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider();
    runtime.providerFactory.getProvider = async () => provider;
    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    let baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    let transport = new HttpStudioTransport({ baseUrl });
    await transport.sendCommand({ command: "PI_SKILL_SAVE", input: {
      name: "black-tide-style", description: "黑潮篇文体约束", scope: "project", projectId: "project-alpha",
      markdownBody: "# 黑潮篇文体\n保留词条可能误判这一重要限制，不提前揭露身份。"
    } });
    const ownSkills = await transport.sendQuery<Array<{ name: string }>>({ query: "PI_SKILL_LIST", projectId: "project-alpha" });
    const otherSkills = await transport.sendQuery<Array<{ name: string }>>({ query: "PI_SKILL_LIST", projectId: "project-beta" });
    expect(ownSkills.some((skill) => skill.name === "black-tide-style")).toBe(true);
    expect(otherSkills.some((skill) => skill.name === "black-tide-style")).toBe(false);
    const ownSession = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "project-alpha", branchId: "main", defaultRole: "WRITER"
    });
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: ownSession.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:black-tide-style 帮我调整开篇节奏。" });
    expect(JSON.stringify(provider.callHistory.at(-1)?.messages ?? [])).toContain("保留词条可能误判");
    const otherSession = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "project-beta", branchId: "main", defaultRole: "WRITER"
    });
    await expect(transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: otherSession.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:black-tide-style 帮我调整开篇节奏。" }))
      .rejects.toThrow("SKILL_NOT_AVAILABLE");
    await server.stop();
    await runtime.close();
    runtime = await createRuntime({ dataDir });
    runtime.providerFactory.getProvider = async () => provider;
    server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    baseUrl = await server.start();
    transport = new HttpStudioTransport({ baseUrl });
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: ownSession.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "/skill:black-tide-style 这一句也按同样的文体改。" });
    expect(JSON.stringify(provider.callHistory.at(-1)?.messages ?? [])).toContain("保留词条可能误判");
  });

  it("binds the exact persisted Markdown attachment to the model turn and rejects another project's file", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-attachment-input-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider();
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "attachment-project", branchId: "main", defaultRole: "ARCHITECT"
    });
    const attachment = await transport.sendCommand<{ attachmentId: string }>({
      command: "ATTACHMENT_CREATE",
      input: { projectId: "attachment-project", branchId: "main", sessionId: session.sessionId,
        fileName: "设定.md", rawContent: "# 世界观\n黑塔在旧皇城地下。" }
    });
    await transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, intent: "DISCUSSION",
      text: "请阅读附件", attachmentIds: [attachment.attachmentId]
    });
    expect(provider.callHistory.at(-1)?.messages.some((item) => item.content.includes("黑塔在旧皇城地下。"))).toBe(true);
    const otherSession = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "another-project", branchId: "main", defaultRole: "ARCHITECT"
    });
    await expect(transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: otherSession.sessionId, intent: "DISCUSSION",
      text: "读取别人的设定", attachmentIds: [attachment.attachmentId]
    })).rejects.toThrow("ATTACHMENT_SCOPE_MISMATCH");
  });

  it("fails closed when a Writer tries to read an unclassified setting attachment", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-writer-attachment-"));
    const runtime = await createRuntime({ dataDir });
    const provider = new MockModelProvider();
    runtime.providerFactory.getProvider = async () => provider;
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<{ sessionId: string }>({
      command: "PI_SESSION_CREATE", projectId: "secret-project", branchId: "main", defaultRole: "ARCHITECT"
    });
    const attachment = await transport.sendCommand<{ attachmentId: string }>({
      command: "ATTACHMENT_CREATE", input: {
        projectId: "secret-project", branchId: "main", sessionId: session.sessionId,
        fileName: "设定圣经.md", rawContent: "# 幕后真相\n主角真实身份是高级长期 Agent。"
      }
    });
    await expect(transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "DISCUSSION", text: "按这份设定写开篇，不要剧透。",
      attachmentIds: [attachment.attachmentId]
    })).rejects.toThrow("ATTACHMENT_VISIBILITY_UNCLASSIFIED");
    const snapshot = await transport.sendCommand<{ snapshotId: string }>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        projectId: "secret-project", branchId: "main", surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { chapterId: "chapter-1", content: "主角走进黑塔。" }
      }
    });
    await expect(transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "WRITER", intent: "BOUND_TASK", workingContextSnapshotId: snapshot.snapshotId,
      text: "按这份设定润色开篇，不要剧透。", attachmentIds: [attachment.attachmentId]
    })).rejects.toThrow("ATTACHMENT_VISIBILITY_UNCLASSIFIED");
    expect(provider.callHistory).toHaveLength(0);
    await transport.sendCommand({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      role: "ARCHITECT", intent: "DISCUSSION", workingContextSnapshotId: snapshot.snapshotId,
      text: "这份设定里有哪些尚未定论？", attachmentIds: [attachment.attachmentId]
    });
    expect(JSON.stringify(provider.callHistory.at(-1)?.messages)).toContain("主角真实身份是高级长期 Agent");
  });

  it("satisfies full Pi persistent session lifecycle: create, stream, resume across restarts, fork, abort, lease, and resources", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-pi-harness-"));
    let runtime = await createRuntime({ dataDir });

    const mockProvider = new MockModelProvider();
    // Enqueue a chunked streaming response for first turn
    mockProvider.enqueueResponse({
      message: {
        role: "assistant",
        content: "Hello from persistent Pi runtime! Analyzing world design."
      }
    });

    runtime.providerFactory.getProvider = async () => mockProvider;

    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    let baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    let transport = new HttpStudioTransport({ baseUrl });

    // 1. Session Create
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-alpha",
      branchId: "main",
      title: "Worldbuilding Session",
      defaultRole: "ARCHITECT",
      modelProfileId: "mock-profile-1"
    });

    expect(session.sessionId).toBeDefined();
    expect(session.title).toBe("Worldbuilding Session");
    expect(session.defaultRole).toBe("ARCHITECT");
    expect(session.modelProfileId).toBe("mock-profile-1");

    // 2. Query Pi Session List & Get
    const sessionsList = await transport.sendQuery<any[]>({
      query: "PI_SESSION_LIST",
      projectId: "proj-alpha"
    });
    expect(sessionsList.some((s) => s.sessionId === session.sessionId)).toBe(true);

    const sessionGet = await transport.sendQuery<any>({
      query: "PI_SESSION_GET",
      sessionId: session.sessionId
    });
    expect(sessionGet.title).toBe("Worldbuilding Session");

    // 3. Resource & Command Discovery
    const commands = await transport.sendQuery<any[]>({ query: "PI_COMMAND_LIST" });
    expect(commands.some((c) => c.name === "design")).toBe(true);
    expect(commands.some((c) => c.name === "plan")).toBe(true);
    expect(commands.some((c) => c.name === "fork")).toBe(true);
    expect(commands.some((c) => c.name === "compact")).toBe(true);

    const skills = await transport.sendQuery<any[]>({ query: "PI_SKILL_LIST" });
    expect(Array.isArray(skills)).toBe(true);
    expect(skills.some((s) => s.name === "narrative-worldbuilding")).toBe(true);

    const extensions = await transport.sendQuery<any[]>({ query: "PI_EXTENSION_LIST" });
    expect(Array.isArray(extensions)).toBe(true);
    expect(extensions.some((e) => e.name === "narrative-domain-extension")).toBe(true);

    // 4. Resource Reload
    const reloadResult = await transport.sendCommand<any>({ command: "PI_RESOURCE_RELOAD" });
    expect(reloadResult.success).toBe(true);

    // 5. Send Turn & Streaming Order
    const capturedDeltas: string[] = [];
    const unsubscribe = runtime.piSessionService.subscribe(session.sessionId, (event: PiStreamEvent) => {
      if (event.type === "text_delta") {
        capturedDeltas.push(event.text);
      }
    });

    const turnResult = await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Can you analyze the magic system?",
      clientId: "client-author-1"
    });

    expect(turnResult.text).toContain("Hello from persistent Pi runtime!");
    expect(capturedDeltas.length).toBeGreaterThan(0);
    // Joining deltas matches the complete output
    expect(capturedDeltas.join("")).toBe(turnResult.text);

    unsubscribe();

    // 6. Pi Session History
    const history = await transport.sendQuery<any[]>({
      query: "PI_SESSION_HISTORY",
      sessionId: session.sessionId
    });
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history[0].role).toBe("user");
    expect(history[0].content).toBe("Can you analyze the magic system?");
    expect(history[1].role).toBe("assistant");
    expect(history[1].content).toContain("Hello from persistent Pi runtime!");

    // 7. Writer Lease Conflict
    // Client 1 holds the lease; Client 2 attempts to send a turn without a lease
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Should not be called" }
    });

    await expect(
      transport.sendCommand<any>({
        command: "PI_SESSION_SEND",
        sessionId: session.sessionId,
        text: "Concurrent message from client 2",
        clientId: "client-author-2"
      })
    ).rejects.toThrow(/WRITER_LEASE_CONFLICT/);

    // Release lease from Client 1
    const releaseRes = await transport.sendCommand<any>({
      command: "PI_SESSION_RELEASE_WRITER",
      sessionId: session.sessionId,
      clientId: "client-author-1"
    });
    expect(releaseRes.success).toBe(true);

    // Now Client 2 acquires writer lease
    const acquireRes = await transport.sendCommand<any>({
      command: "PI_SESSION_ACQUIRE_WRITER",
      sessionId: session.sessionId,
      clientId: "client-author-2"
    });
    expect(acquireRes.success).toBe(true);

    // 8. Session Fork
    const forkedSession = await transport.sendCommand<any>({
      command: "PI_SESSION_FORK",
      sessionId: session.sessionId,
      newTitle: "Magic System Alternative"
    });
    expect(forkedSession.sessionId).not.toBe(session.sessionId);
    expect(forkedSession.title).toBe("Magic System Alternative");

    // History was copied to forked session
    const forkedHistory = await transport.sendQuery<any[]>({
      query: "PI_SESSION_HISTORY",
      sessionId: forkedSession.sessionId
    });
    expect(forkedHistory.length).toBe(history.length);
    expect(forkedHistory[0].content).toBe(history[0].content);

    // 9. Session Resume Across Runtime Restart
    await server.stop();
    await runtime.close();

    // Reopen runtime with the exact same dataDir
    runtime = await createRuntime({ dataDir });
    runtime.providerFactory.getProvider = async () => mockProvider;
    server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    baseUrl = await server.start();
    transport = new HttpStudioTransport({ baseUrl });

    // Session survives restart in registry
    const resumedSession = await transport.sendQuery<any>({
      query: "PI_SESSION_GET",
      sessionId: session.sessionId
    });
    expect(resumedSession).toBeDefined();
    expect(resumedSession.sessionId).toBe(session.sessionId);
    expect(resumedSession.title).toBe("Worldbuilding Session");

    // 10. Authority Gate Defense: NarrativeExtension prevents direct authority mutation
    const narrativeExtension = new NarrativeExtension({
      kernel: runtime.kernel,
      defaultRole: "ARCHITECT"
    });

    const forbiddenCalls = [
      "narrative_accept_design",
      "narrative_accept_plan",
      "narrative_accept_source",
      "narrative_activate_canon",
      "narrative_accept_retcon"
    ];

    for (const forbidden of forbiddenCalls) {
      expect(() => narrativeExtension.assertToolAllowed(forbidden)).toThrow(
        /AUTHORITY_GATE_VIOLATION/
      );
    }
  });

  // The provider intentionally waits while the request is in flight. Keep a
  // bounded, explicit timeout for this crash/abort boundary so full-suite
  // process contention cannot turn a valid abort into a false test failure.
  it("handles abort during session execution", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-pi-abort-"));
    const runtime = await createRuntime({ dataDir });

    const hangingProvider = new MockModelProvider();
    hangingProvider.generateStream = async function* (_sysPrompt, _msgs, _tools, signal) {
      yield { type: "text_delta", text: "Starting..." };
      // Simulate delay waiting for signal
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 5000);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("Operation aborted by client"));
        });
      });
      yield { type: "done", message: { role: "assistant", content: "Finished" } };
    };

    runtime.providerFactory.getProvider = async () => hangingProvider;

    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-abort",
      branchId: "main",
      title: "Abortable Session"
    });

    // Start sending in background and trigger abort
    const sendPromise = transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Please generate a very long treatise"
    });

    // Wait a brief tick then abort
    await new Promise((r) => setTimeout(r, 50));
    const abortResult = await transport.sendCommand<any>({
      command: "PI_SESSION_ABORT",
      sessionId: session.sessionId
    });
    expect(abortResult.success).toBe(true);

    await expect(sendPromise).rejects.toThrow(/aborted/i);
  }, 15000);

  it("strictly validates conversation continuity across turns (model history receives prior turns)", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-continuity-"));
    const runtime = await createRuntime({ dataDir });
    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Noted marker." }
    });
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Found marker." }
    });
    runtime.providerFactory.getProvider = async () => mockProvider;

    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-alpha",
      branchId: "main",
      title: "Continuity Session"
    });

    // Turn 1: User gives unique unguessable token
    const markerToken = "PROJECT_SECRET_MARKER_X7Q9";
    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: `Remember this token: ${markerToken}`
    });

    // Turn 2: Ask about the token
    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "What was the token I gave you?"
    });

    // The second call to the model MUST contain the conversation history from turn 1
    expect(mockProvider.callHistory.length).toBeGreaterThanOrEqual(2);
    const turn2Messages = mockProvider.callHistory[1].messages;
    const historyContainsMarker = turn2Messages.some(
      (m) => m.content.includes(markerToken)
    );
    expect(historyContainsMarker).toBe(true);
  });

  it("persists conversation history across runtime restarts", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-restart-history-"));
    let runtime = await createRuntime({ dataDir });
    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Response to turn 1" }
    });
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Response to turn 2" }
    });
    runtime.providerFactory.getProvider = async () => mockProvider;

    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    let baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    let transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-beta",
      branchId: "main",
      title: "Restart History Session"
    });

    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Turn 1 message"
    });

    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Turn 2 message"
    });

    // Verify history before restart has at least 4 entries
    const preHistory = await transport.sendQuery<any[]>({
      query: "PI_SESSION_HISTORY",
      sessionId: session.sessionId
    });
    expect(preHistory.length).toBeGreaterThanOrEqual(4);

    // Restart runtime
    await server.stop();
    await runtime.close();

    runtime = await createRuntime({ dataDir });
    runtime.providerFactory.getProvider = async () => mockProvider;
    server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    baseUrl = await server.start();
    transport = new HttpStudioTransport({ baseUrl });

    // History MUST survive restart
    const postHistory = await transport.sendQuery<any[]>({
      query: "PI_SESSION_HISTORY",
      sessionId: session.sessionId
    });
    expect(postHistory.length).toBe(preHistory.length);
    expect(postHistory[0].content).toBe("Turn 1 message");
    expect(postHistory[1].content).toBe("Response to turn 1");
    expect(postHistory[2].content).toBe("Turn 2 message");
    expect(postHistory[3].content).toBe("Response to turn 2");
  });

  it("keeps formal task execution isolated and preserves its original binding across restarts", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-task-binding-restart-"));
    let runtime = await createRuntime({ dataDir });
    const mockProvider = new MockModelProvider().setDynamicHandler((_systemPrompt, messages, tools) => {
      if (messages.at(-1)?.role === "tool") {
        return { message: { role: "assistant", content: "正文候选已保存。" } };
      }
      if (tools.some((tool) => tool.name === "manuscript_patch_propose")) {
        return { message: {
          role: "assistant",
          content: "我会只提交当前绑定章节的修改候选。",
          toolCalls: [{
            id: "writer-restart-patch",
            name: "manuscript_patch_propose",
            arguments: { edits: [{ kind: "REPLACE_WHOLE", content: "Initial chapter text (revised)" }] }
          }]
        } };
      }
      return { message: { role: "assistant", content: "Continued from the same session after restart." } };
    });
    runtime.providerFactory.getProvider = async () => mockProvider;

    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    let baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    let transport = new HttpStudioTransport({ baseUrl });
    const snapshot = await transport.sendCommand<any>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-task-binding",
        branchId: "main",
        surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER",
        focusedObjectId: "chapter-1",
        baseRevisions: {
          canonRevisionId: null,
          designRevisionId: null,
          planRevisionId: null,
          sourceRevisionId: null
        },
        structuredState: { content: "Initial chapter text", chapterId: "chapter-1" },
        summary: "Formal manuscript task input"
      }
    });
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-task-binding",
      branchId: "main",
      title: "Formal Task Binding Recovery",
      defaultRole: "WRITER"
    });

    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "WRITER",
      intent: "BOUND_TASK",
      workingContextSnapshotId: snapshot.snapshotId,
      text: "Rewrite the selected chapter excerpt."
    });

    const firstDb = new DatabaseSync(join(dataDir, "narrative.db"));
    const firstBinding = firstDb.prepare(
      "SELECT task_id, state FROM pi_task_bindings WHERE session_id = ? ORDER BY created_at DESC LIMIT 1"
    ).get(session.sessionId) as { task_id?: string; state?: string } | undefined;
    firstDb.close();
    expect(firstBinding?.task_id).toBeDefined();
    expect(firstBinding?.state).toBe("COMPLETED");
    expect(mockProvider.callHistory[0]?.messages.some((message) => message.content.includes("Initial chapter text"))).toBe(false);

    await server.stop();
    await runtime.close();

    runtime = await createRuntime({ dataDir });
    runtime.providerFactory.getProvider = async () => mockProvider;
    server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    baseUrl = await server.start();
    transport = new HttpStudioTransport({ baseUrl });

    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      role: "WRITER",
      intent: "DISCUSSION",
      text: "Continue the same formal task after restart."
    });

    const secondDb = new DatabaseSync(join(dataDir, "narrative.db"));
    const activeBindings = secondDb.prepare(
      "SELECT task_id FROM pi_task_bindings WHERE session_id = ? ORDER BY updated_at DESC"
    ).all(session.sessionId) as Array<{ task_id?: string }>;
    secondDb.close();
    expect(activeBindings).toHaveLength(1);
    expect(activeBindings[0]?.task_id).toBe(firstBinding?.task_id);
    expect(mockProvider.callHistory.at(-1)?.messages.some((message) => message.content.includes("Rewrite the selected chapter excerpt"))).toBe(false);
    await expect(transport.sendCommand({
      command: "PI_SESSION_SEND", sessionId: session.sessionId, role: "WRITER",
      intent: "BOUND_TASK", resumeTaskId: firstBinding!.task_id,
      text: "Attempt to rerun completed task"
    })).rejects.toThrow("TASK_ALREADY_COMPLETED");
  });

  it("compact is a native lifecycle action and exposes too-small sessions instead of faking success", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-compact-"));
    const runtime = await createRuntime({ dataDir });
    const mockProvider = new MockModelProvider();
    for (let i = 0; i < 6; i++) {
      mockProvider.enqueueResponse({
        message: { role: "assistant", content: `Response ${i}` }
      });
    }
    runtime.providerFactory.getProvider = async () => mockProvider;

    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-compact",
      branchId: "main",
      title: "Compact Session"
    });

    // Send a turn
    await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Initial message before compaction"
    });

    // Compact via lifecycle command
    await expect(transport.sendCommand<any>({
      command: "PI_SESSION_COMPACT",
      sessionId: session.sessionId
    })).rejects.toThrow(/Nothing to compact/i);

    // Provider should NEVER have received literal text "/compact" as a user message
    for (const call of mockProvider.callHistory) {
      for (const msg of call.messages) {
        expect(msg.content.trim()).not.toBe("/compact");
      }
    }
  });

  it("streams multiple incremental text deltas during generation", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-stream-deltas-"));
    const runtime = await createRuntime({ dataDir });
    const mockProvider = new MockModelProvider();
    mockProvider.generateStream = async function* () {
      yield { type: "text_delta", text: "Chunk 1: " };
      yield { type: "text_delta", text: "Chunk 2: " };
      yield { type: "text_delta", text: "Chunk 3: done" };
      yield {
        type: "done",
        message: { role: "assistant", content: "Chunk 1: Chunk 2: Chunk 3: done" }
      };
    };
    runtime.providerFactory.getProvider = async () => mockProvider;

    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-stream",
      branchId: "main",
      title: "Streaming Deltas Session"
    });

    const deltas: string[] = [];
    runtime.piSessionService.subscribe(session.sessionId, (event) => {
      if (event.type === "text_delta") {
        deltas.push(event.text);
      }
    });

    const result = await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Stream please"
    });

    expect(result.text).toBe("Chunk 1: Chunk 2: Chunk 3: done");
    // Must receive at least 3 distinct deltas, not just 1 accumulated delta at the end
    expect(deltas.length).toBeGreaterThanOrEqual(3);
    expect(deltas[0]).toBe("Chunk 1: ");
  });

  it("authenticates SSE stream via query param sessionId and supports workspace-default without projectId", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l01-sse-auth-"));
    const capability = "w5-l01-sse-bootstrap-cap";
    const runtime = await createRuntime({ dataDir, bootstrapCapability: capability });
    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "你好！我是 Pi 助手，很高兴为你提供帮助。" }
    });
    runtime.providerFactory.getProvider = async () => mockProvider;

    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: false });
    const baseUrl = await server.start();
    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const sessionInfo = await transport.exchangeBootstrapCapability(capability);

    // Create session without explicit projectId
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      title: "Default Workspace Session"
    });
    expect(session.sessionId).toBeDefined();

    // 1. Unauthenticated SSE without token must be 401
    const unauthRes = await fetch(`${baseUrl}/api/pi/sessions/${session.sessionId}/events`);
    expect(unauthRes.status).toBe(401);

    // 2. Authenticated SSE with query parameter ?sessionId=... must be 200 text/event-stream
    const authRes = await fetch(`${baseUrl}/api/pi/sessions/${session.sessionId}/events?sessionId=${sessionInfo.sessionId}`);
    expect(authRes.status).toBe(200);
    expect(authRes.headers.get("content-type")).toContain("text/event-stream");
    // close reader so connection is not left hanging
    void authRes.body?.cancel();

    // 3. Send turn with null projectId succeeds and produces expected answer
    const turnResult = await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "你好"
    });
    expect(turnResult.text).toContain("你好！我是 Pi 助手");
  });
});
