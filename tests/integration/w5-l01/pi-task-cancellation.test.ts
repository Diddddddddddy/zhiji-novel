import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime, type RuntimeInstance } from "@narrative-os/runtime";
import { MockModelProvider, ToolPermissionGate, adaptNarrativeToolToPi } from "@narrative-os/agent-adapter";

function barrier<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("formal Pi task cancellation", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanups.length) await cleanups.pop()!();
  });

  async function fixture() {
    const dataDir = await mkdtemp(join(tmpdir(), "pi-task-cancel-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const scope = { projectId: "cancel-book", branchId: "main" };
    const session = runtime.piSessionService.createSession({ ...scope, defaultRole: "RESEARCHER" });
    const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER", focusedObjectId: "chapter-one",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { chapterDraft: { content: "甲站在门外。" } } });
    const input = { sessionId: session.sessionId, text: "检查来源", role: "RESEARCHER" as const,
      intent: "BOUND_TASK" as const, taskMode: "RESEARCH_TO_WORKSPACE" as const,
      workingContextSnapshotId: snapshot.snapshotId };
    return { runtime, session, input, scope };
  }

  function hangingProvider(runtime: RuntimeInstance) {
    const started = barrier<AbortSignal>();
    const provider = new MockModelProvider();
    provider.generateStream = async function* (_system, _messages, _tools, signal) {
      signal!.throwIfAborted();
      started.resolve(signal!);
      yield { type: "text_delta", text: "正在分析" };
      await new Promise<void>((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
        if (signal!.aborted) reject(signal!.reason);
      });
    };
    runtime.providerFactory.getProvider = async () => provider;
    return { provider, started };
  }

  it("cancels the isolated provider, retains binding, and prevents a late ACTIVE checkpoint", async () => {
    const { runtime, session, input } = await fixture();
    const { started } = hangingProvider(runtime);
    const outcome = runtime.piSessionService.send(input).catch((error) => error);
    const signal = await started.promise;
    const tasks = runtime.piSessionService.taskExecutionService!;
    const task = tasks.getActiveTaskForSession(session.sessionId)!;
    expect(tasks.hasActiveTasks(session.sessionId)).toBe(true);
    expect(() => runtime.piSessionService.reloadResources()).toThrow("RESOURCE_RELOAD_BUSY");
    await runtime.piSessionService.abort(session.sessionId);
    expect(signal.aborted).toBe(true);
    expect((await outcome).message).toContain("TASK_CANCELLED");
    const cancelled = tasks.getTaskRecord(task.taskId)!;
    expect(cancelled.state).toBe("FAILED");
    expect(JSON.parse(cancelled.checkpointJson!)).toMatchObject({ phase: "CANCELLED", terminalReason: "CANCELLED" });
    expect(cancelled.binding).toEqual(task.binding);
    tasks.updateTaskState(task.taskId, "ACTIVE", { phase: "LATE_CALLBACK" });
    expect(tasks.getTaskRecord(task.taskId)!.state).toBe("FAILED");
    expect(tasks.hasActiveTasks()).toBe(false);
    expect(runtime.artifactService.listArtifacts({ sessionId: session.sessionId })).toHaveLength(0);
    expect(runtime.piSessionService.getHistory(session.sessionId).at(-1)?.content).toContain("任务已取消");
    expect(() => runtime.piSessionService.reloadResources()).not.toThrow();

    runtime.providerFactory.getProvider = async () => new MockModelProvider().setDynamicHandler(() =>
      ({ message: { role: "assistant", content: "恢复后分析完成" } }));
    await runtime.piSessionService.send({ ...input, resumeTaskId: task.taskId });
    expect(tasks.getTaskRecord(task.taskId)!.state).toBe("COMPLETED");
    expect(tasks.getTaskRecord(task.taskId)!.binding).toEqual(task.binding);
  });

  it("cancels during research-tool initialization without starting a model", async () => {
    const { runtime, session, input } = await fixture();
    const entered = barrier();
    const release = barrier<[]>();
    vi.spyOn(runtime.piResourceService, "getResearchTools").mockImplementation(async () => {
      entered.resolve(); return release.promise;
    });
    const getProvider = vi.spyOn(runtime.providerFactory, "getProvider");
    const outcome = runtime.piSessionService.send(input).catch((error) => error);
    await entered.promise;
    const task = runtime.piSessionService.taskExecutionService!.getActiveTaskForSession(session.sessionId)!;
    await runtime.piSessionService.abort(session.sessionId);
    release.resolve([]);
    expect((await outcome).message).toContain("TASK_CANCELLED");
    expect(getProvider).not.toHaveBeenCalled();
    expect(JSON.parse(runtime.piSessionService.taskExecutionService!.getTaskRecord(task.taskId)!.checkpointJson!).phase).toBe("CANCELLED");
  });

  it("records initialization failure and can resume before a Pi checkpoint exists", async () => {
    const { runtime, session, input } = await fixture();
    const tools = vi.spyOn(runtime.piResourceService, "getResearchTools").mockRejectedValue(new Error("TOOLS_INIT_FAILED"));
    await expect(runtime.piSessionService.send(input)).rejects.toThrow("TOOLS_INIT_FAILED");
    expect(runtime.piSessionService.taskExecutionService!.hasActiveTasks()).toBe(false);
    const history = runtime.piSessionService.getHistory(session.sessionId);
    const taskId = history.at(-1)!.metadata!.taskId as string;
    const record = runtime.piSessionService.taskExecutionService!.getTaskRecord(taskId)!;
    expect(record.state).toBe("FAILED");
    expect(JSON.parse(record.checkpointJson!).piSessionRef).toBeUndefined();
    tools.mockResolvedValue([]);
    runtime.providerFactory.getProvider = async () => new MockModelProvider().setDynamicHandler(() =>
      ({ message: { role: "assistant", content: "完成" } }));
    await runtime.piSessionService.send({ ...input, resumeTaskId: taskId });
    expect(runtime.piSessionService.taskExecutionService!.getTaskRecord(taskId)!.state).toBe("COMPLETED");
  });

  it("rejects concurrent resume of a task without creating another execution", async () => {
    const { runtime, session, input } = await fixture();
    const { started } = hangingProvider(runtime);
    const outcome = runtime.piSessionService.send(input).catch((error) => error);
    await started.promise;
    const task = runtime.piSessionService.taskExecutionService!.getActiveTaskForSession(session.sessionId)!;
    await expect(runtime.piSessionService.send({ ...input, resumeTaskId: task.taskId })).rejects.toThrow("TASK_ALREADY_RUNNING");
    await runtime.piSessionService.abort(session.sessionId);
    await outcome;
  });

  it("does not run the proposal retry after cancellation at model completion", async () => {
    const { runtime, session, input } = await fixture();
    const provider = new MockModelProvider();
    let requests = 0;
    provider.generateStream = async function* () {
      requests++;
      yield { type: "done", response: { message: { role: "assistant", content: "只有说明" } } };
      runtime.piSessionService.taskExecutionService!.requestAbort(session.sessionId);
    };
    runtime.providerFactory.getProvider = async () => provider;
    await expect(runtime.piSessionService.send({ ...input, role: "ARCHITECT", taskMode: "WORLD_BUILDING_STRUCTURING" })).rejects.toThrow("TASK_CANCELLED");
    expect(requests).toBe(1);
    expect(runtime.artifactService.listArtifacts({ sessionId: session.sessionId })).toHaveLength(0);
  });

  it("close waits for cancellation to settle and leaves no active execution", async () => {
    const { runtime, session, input } = await fixture();
    const { started } = hangingProvider(runtime);
    const outcome = runtime.piSessionService.send(input).catch((error) => error);
    await started.promise;
    runtime.piSessionService.acquireWriterLease(session.sessionId, "closing-client");
    await runtime.piSessionService.close(session.sessionId);
    expect((await outcome).message).toContain("TASK_CANCELLED");
    expect(runtime.piSessionService.taskExecutionService!.hasActiveTasks()).toBe(false);
    expect(runtime.piSessionService.acquireWriterLease(session.sessionId, "next-client").success).toBe(true);
  });

  it("rejects late tool delivery and callbacks after abort", async () => {
    const { runtime, scope, session, input } = await fixture();
    const tasks = runtime.piSessionService.taskExecutionService!;
    const binding = tasks.buildTaskBinding({ ...scope, parentSessionId: session.sessionId,
      role: "RESEARCHER", workingContextSnapshotId: input.workingContextSnapshotId });
    const entered = barrier();
    const release = barrier<string>();
    const delivered = vi.fn();
    const tool = adaptNarrativeToolToPi({ name: "workspace_read", description: "fixture", capability: "workspace:read",
      isSideEffect: false, schema: { type: "object", properties: {} },
      execute: async () => { entered.resolve(); return release.promise; } },
      scope, runtime.kernel, new ToolPermissionGate(runtime.kernel), { getCurrentTaskBinding: () => binding }, delivered);
    const controller = new AbortController();
    const outcome = tool.execute("late-tool", {}, controller.signal).catch((error: unknown) => error);
    await entered.promise;
    controller.abort();
    release.resolve("late result");
    expect((await outcome) as Error).toHaveProperty("name", "AbortError");
    expect(delivered).not.toHaveBeenCalled();
  });
});
