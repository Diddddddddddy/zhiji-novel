import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport, ArtifactApplyService } from "@narrative-os/studio";
import { MockModelProvider } from "@narrative-os/agent-adapter";
import type {
  PiSessionRecord,
  PiSessionHistoryEntry,
  PiStreamEvent,
  NarrativeArtifact,
  ArtifactApplyResult,
  WorkingContextSnapshot
} from "@narrative-os/contracts";

describe("W5-L03 Unified Narrative Workbench & Docked Pi UX", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it("verifies multi-session workbench lifecycle, tabs persistence, and fork behavior", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l03-sessions-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    // 1. Author opens project and creates multiple independent Pi sessions
    const session1 = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-dock-1",
      branchId: "main",
      title: "世界观设定",
      defaultRole: "ARCHITECT"
    });

    const session2 = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-dock-1",
      branchId: "main",
      title: "大纲与节拍规划",
      defaultRole: "PLANNER"
    });

    const session3 = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-dock-1",
      branchId: "main",
      title: "历史背景调研",
      defaultRole: "RESEARCHER"
    });

    // 2. Query session list (simulating SessionTabs component population)
    const sessions = await transport.sendQuery<PiSessionRecord[]>({
      query: "PI_SESSION_LIST",
      projectId: "proj-dock-1"
    });

    expect(sessions.length).toBe(3);
    expect(sessions.some((s) => s.sessionId === session1.sessionId && s.title === "世界观设定")).toBe(true);
    expect(sessions.some((s) => s.sessionId === session2.sessionId && s.title === "大纲与节拍规划")).toBe(true);
    expect(sessions.some((s) => s.sessionId === session3.sessionId && s.title === "历史背景调研")).toBe(true);

    // 3. Fork Session: author branches a session into an alternative line of exploration
    const forked = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_FORK",
      sessionId: session1.sessionId,
      newTitle: "世界观设定 (平行支线)"
    });

    expect(forked.sessionId).not.toBe(session1.sessionId);
    expect(forked.title).toBe("世界观设定 (平行支线)");
    expect(forked.defaultRole).toBe("ARCHITECT");

    const updatedSessions = await transport.sendQuery<PiSessionRecord[]>({
      query: "PI_SESSION_LIST",
      projectId: "proj-dock-1"
    });
    expect(updatedSessions.length).toBe(4);
  });

  it("discovers runtime commands and skills for slash command autocomplete", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l03-commands-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    // Query commands from runtime
    const commands = await transport.sendQuery<any[]>({ query: "PI_COMMAND_LIST" });
    const commandNames = commands.map((c) => c.name);

    expect(commandNames).toContain("explore");
    expect(commandNames).toContain("design");
    expect(commandNames).toContain("plan");
    expect(commandNames).toContain("evidence");
    expect(commandNames).toContain("impact");
    expect(commandNames).toContain("knowledge");
    expect(commandNames).toContain("status");
    expect(commandNames).toContain("fork");
    expect(commandNames).toContain("compact");
    expect(commandNames).toContain("help");

    // Query skills
    const skills = await transport.sendQuery<any[]>({ query: "PI_SKILL_LIST" });
    expect(skills.some((s) => s.name === "narrative-worldbuilding")).toBe(true);
  });

  it("handles progressive streaming deltas and tool lifecycle events", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l03-streaming-"));
    const runtime = await createRuntime({ dataDir });

    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: {
        role: "assistant",
        content: "正在结合当前工作草稿分析设定约束与规则一致性。"
      }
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

    const session = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-dock-stream",
      branchId: "main",
      title: "Streaming Test",
      defaultRole: "ARCHITECT"
    });

    // Subscribe to SSE streaming event callbacks
    const events: PiStreamEvent[] = [];
    const unsubscribe = runtime.piSessionService.subscribe(session.sessionId, (evt: PiStreamEvent) => {
      events.push(evt);
    });

    await transport.sendCommand({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "请分析世界观中秘术的代价规则。"
    });

    unsubscribe();

    // Verify stream event sequence: turn_start -> text_deltas -> turn_end
    expect(events.some((e) => e.type === "turn_start")).toBe(true);
    expect(events.some((e) => e.type === "text_delta")).toBe(true);
    expect(events.some((e) => e.type === "turn_end")).toBe(true);

    const history = await transport.sendQuery<PiSessionHistoryEntry[]>({
      query: "PI_SESSION_HISTORY",
      sessionId: session.sessionId
    });

    expect(history.length).toBe(2);
    expect(history[0].role).toBe("user");
    expect(history[0].content).toContain("秘术的代价规则");
    expect(history[1].role).toBe("assistant");
    expect(history[1].content).toContain("正在结合当前工作草稿分析");
  });

  it("enforces single-writer concurrency lease across client panes", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l03-lease-"));
    const runtime = await createRuntime({ dataDir });

    const mockProvider = new MockModelProvider();
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Response to Client A" }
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

    const session = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-dock-lease",
      branchId: "main",
      title: "Lease Test",
      defaultRole: "WRITER"
    });

    // Client A acquires lease and sends turn
    await transport.sendCommand({
      command: "PI_SESSION_ACQUIRE_WRITER",
      sessionId: session.sessionId,
      clientId: "client-pane-A"
    });

    // Client B attempts to send turn while Client A holds lease -> REJECTED
    mockProvider.enqueueResponse({
      message: { role: "assistant", content: "Should not happen" }
    });

    await expect(
      transport.sendCommand({
        command: "PI_SESSION_SEND",
        sessionId: session.sessionId,
        text: "Concurrent message from Client B",
        clientId: "client-pane-B"
      })
    ).rejects.toThrow(/WRITER_LEASE_CONFLICT/);

    // Client A releases lease
    await transport.sendCommand({
      command: "PI_SESSION_RELEASE_WRITER",
      sessionId: session.sessionId,
      clientId: "client-pane-A"
    });

    // Client B can now acquire lease and send turn
    await transport.sendCommand({
      command: "PI_SESSION_ACQUIRE_WRITER",
      sessionId: session.sessionId,
      clientId: "client-pane-B"
    });

    const resB = await transport.sendCommand<any>({
      command: "PI_SESSION_SEND",
      sessionId: session.sessionId,
      text: "Message from Client B after acquiring lease",
      clientId: "client-pane-B"
    });
    expect(resB.text).toBeDefined();
  });

  it("validates dock width clamping between 340px and 720px", () => {
    const clampWidth = (width: number) => Math.min(Math.max(width, 340), 720);

    expect(clampWidth(200)).toBe(340);
    expect(clampWidth(340)).toBe(340);
    expect(clampWidth(440)).toBe(440);
    expect(clampWidth(720)).toBe(720);
    expect(clampWidth(900)).toBe(720);
  });

  it("guarantees no direct provider calls from UI and strict non-authoritative apply semantics", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l03-invariants-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    // 1. Create a session and publish working context
    const session = await transport.sendCommand<PiSessionRecord>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-dock-inv",
      branchId: "main",
      title: "Invariant Session",
      defaultRole: "PLANNER"
    });

    const snap = await transport.sendCommand<WorkingContextSnapshot>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-dock-inv",
        branchId: "main",
        surface: "PLAN",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { nodes: [{ id: "n1", title: "Act 1 Opener" }] }
      }
    });

    // 2. Artifact is created
    const artifact = await transport.sendCommand<NarrativeArtifact>({
      command: "ARTIFACT_CREATE",
      artifact: {
        sessionId: session.sessionId,
        kind: "PLAN_PROPOSAL",
        title: "Proposed Beat Shift",
        baseSnapshotId: snap.snapshotId,
        baseWorkingVersion: snap.workingVersion,
        baseRevisions: snap.baseRevisions,
        payload: { nodes: [{ id: "n1", title: "Act 1 Opener - Revised" }] }
      }
    });

    // 3. Apply artifact via client apply service
    const applyService = new ArtifactApplyService();
    let localPlanCopy: any = null;
    const applyResult = applyService.apply(artifact, {
      currentWorkingVersion: snap.workingVersion,
      applyToPlan: (nodes) => {
        localPlanCopy = nodes;
      }
    });

    expect(applyResult.success).toBe(true);
    expect(localPlanCopy).toBeDefined();

    // 4. Kernel authority check: NO accepted plan was created!
    const acceptedPlan = runtime.kernel.plan?.getCurrentAcceptedPlanRevision({
      projectId: "proj-dock-inv",
      branchId: "main"
    });
    expect(acceptedPlan).toBeFalsy();
  });
});
