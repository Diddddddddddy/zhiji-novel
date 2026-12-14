import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import { MockModelProvider, MODEL_EXTRACTION_RECIPE_VERSION } from "@narrative-os/agent-adapter";
import { computeWorkingTextHash, type ChapterAuditReport, type PiSessionTurnResult, type PiStreamEvent } from "@narrative-os/contracts";

describe("chapter audit entry parity and cache identity", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { vi.restoreAllMocks(); while (cleanups.length) await cleanups.pop()!(); });
  async function fixture() {
    const dataDir = await mkdtemp(join(tmpdir(), "audit-entry-parity-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const transport = new HttpStudioTransport({ baseUrl: await server.start() });
    cleanups.push(async () => { await runtime.close(); await server.stop(); await rm(dataDir, { recursive: true, force: true }); });
    const scope = { projectId: "audit-book", branchId: "main" };
    const actor = { kind: "user" as const, id: "author" };
    const entity = runtime.kernel.createEntity({ ...scope, type: "Character", displayName: "甲", actor, operationId: "character" });
    const capture = (content: string) => runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER", focusedObjectId: "chapter-one",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null }, structuredState: { chapterDraft: { content } } });
    const snapshot = capture("甲位于黑塔。" );
    const request = { ...scope, chapterId: "chapter-one", draftSnapshotId: snapshot.snapshotId,
      draftContentHash: snapshot.contentHash, draftTextHash: computeWorkingTextHash("甲位于黑塔。"),
      draftWorkingVersion: snapshot.workingVersion, baseRevisions: snapshot.baseRevisions, mode: "FULL" as const, includeSoftDiagnostics: true };
    const json = JSON.stringify({ entities: [], claims: [{ id: "claim-location", subjectEntityRef: { kind: "ENTITY", entityId: entity.id },
      rawPredicate: "位于", object: { kind: "VALUE", value: "黑塔" }, rawQualifiers: {},
      assertion: { polarity: "POSITIVE", modality: "ASSERTED", narrativeLayer: "CURRENT_SCENE", certainty: "EXPLICIT" },
      sourceSpans: [{ quotedText: "甲位于黑塔。" }] }], events: [], knowledgeChanges: [], propositions: [],
      coverage: "FULL", schemaVersion: "semantic-ir-v1", recipeVersion: "untrusted-model-version" });
    const provider = new MockModelProvider("audit-fixture", "fixture").setDynamicHandler(() => ({ message: { role: "assistant", content: json } }));
    const generate = vi.spyOn(provider, "generate");
    runtime.providerFactory.getProvider = async () => provider;
    const session = runtime.piSessionService.createSession({ ...scope, defaultRole: "EXTRACTOR" });
    const chat = () => transport.sendCommand<PiSessionTurnResult>({ command: "PI_SESSION_SEND", sessionId: session.sessionId,
      text: "检查本章人物知道了什么", role: "EXTRACTOR", intent: "BOUND_TASK", taskMode: "CHAPTER_AUDIT", workingContextSnapshotId: snapshot.snapshotId });
    return { runtime, transport, scope, snapshot, request, provider, generate, session, chat, capture };
  }

  it("persists the same report semantics from chat and panel with one task each, and uses JSON mode", async () => {
    const { runtime, transport, scope, request, generate, session, chat } = await fixture();
    const events: PiStreamEvent[] = [];
    const unsubscribe = runtime.piSessionService.subscribe(session.sessionId, event => events.push(event));
    const chatResult = await chat();
    unsubscribe();
    expect(chatResult.chapterAudit).toBeDefined();
    const chatReport = runtime.kernel.getChapterAuditRun(chatResult.chapterAudit!.auditId)!.report;
    const panelReport = await transport.sendCommand<ChapterAuditReport>({ command: "CHAPTER_AUDIT_RUN", request });
    expect(panelReport.request).toEqual(chatReport.request);
    expect(panelReport.interpretation).toEqual(chatReport.interpretation);
    expect(panelReport.sourceTextHash).toBe(request.draftTextHash);
    expect(panelReport.interpretation.claims).toHaveLength(1);
    expect(panelReport.interpretation.recipeVersion).toBe(MODEL_EXTRACTION_RECIPE_VERSION);
    expect(panelReport.interpretation.claims[0]!.sourceSpans[0]).toMatchObject({ sourceId: request.draftSnapshotId, quotedText: "甲位于黑塔。" });
    expect(generate).toHaveBeenCalledTimes(1); // panel uses the same bound extraction cache
    expect(generate.mock.calls[0]![3]).toBeInstanceOf(AbortSignal);
    expect(generate.mock.calls[0]![4]).toEqual({ type: "json_object" });
    expect(generate.mock.calls[0]![2]).toEqual([]); // raw extraction has no write/propose tools
    expect(generate.mock.calls[0]![0]).toContain("semantic extraction");
    expect(generate.mock.calls[0]![1].some(message => message.content.includes("不生成 ChapterAuditReport"))).toBe(true);
    expect(events.find(event => event.type === "turn_start")!.turnId).toBe(chatResult.turnId);
    expect(events.find(event => event.type === "turn_end")!.turnId).toBe(chatResult.turnId);
    expect(events.filter(event => event.type === "chapter_audit_completed")).toHaveLength(1);
    const tasks = runtime.piSessionService.getHistory(session.sessionId).filter(entry => entry.role === "user");
    expect(tasks).toHaveLength(1);
    const record = runtime.piSessionService.taskExecutionService!.getTaskRecord(tasks[0]!.metadata!.taskId as string)!;
    expect(record).toMatchObject({ state: "COMPLETED", binding: { role: "EXTRACTOR", visibility: {
      contextProfile: "EXTRACTOR", narrativeBoundary: { kind: "CHAPTER", chapterId: request.chapterId } } } });
    expect(JSON.parse(record.checkpointJson!).auditId).toBe(chatResult.chapterAudit!.auditId);
    expect(runtime.kernel.listChapterAuditRuns(scope, request.chapterId)).toHaveLength(2);
  });

  it("re-extracts republished identical text with the new snapshot evidence identity", async () => {
    const { transport, chat, request, capture, generate } = await fixture();
    await chat();
    capture("中间改变的正文。" );
    const republished = capture("甲位于黑塔。" );
    expect(republished.snapshotId).not.toBe(request.draftSnapshotId);
    expect(republished.contentHash).toBe(request.draftContentHash);
    const report = await transport.sendCommand<ChapterAuditReport>({ command: "CHAPTER_AUDIT_RUN", request: { ...request,
      draftSnapshotId: republished.snapshotId, draftWorkingVersion: republished.workingVersion } });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(report.interpretation.claims[0]!.sourceSpans[0]!.sourceId).toBe(republished.snapshotId);
  });

  it("does not report completion when the domain report was not persisted", async () => {
    const { runtime, chat, session } = await fixture();
    vi.spyOn(runtime.narrativeStore, "saveChapterAuditRun").mockImplementation(() => {});
    await expect(chat()).rejects.toThrow("TASK_OUTPUT_CONTRACT_UNSATISFIED");
    const taskId = runtime.piSessionService.getHistory(session.sessionId).at(-1)!.metadata!.taskId as string;
    expect(runtime.piSessionService.taskExecutionService!.getTaskRecord(taskId)!.state).toBe("FAILED");
  });

  it("changes extraction identity for a frozen Skill update and changed author corrections", async () => {
    const { runtime, transport, chat, request, generate, scope } = await fixture();
    const first = await chat();
    const report = runtime.kernel.getChapterAuditRun(first.chapterAudit!.auditId)!.report;
    const claim = report.interpretation.claims[0]!;
    const sourceSpan = claim.sourceSpans[0]!;
    const override = { overrideId: "correction-one", ...scope, sourceContentHash: request.draftTextHash, sourceSpan,
      candidateKind: "CLAIM" as const, candidateFingerprint: runtime.kernel.semantic.candidateFingerprint("CLAIM", sourceSpan, claim.id),
      candidateId: claim.id, interpretationVersion: `semantic-ir-v1:${MODEL_EXTRACTION_RECIPE_VERSION}`,
      correction: { rawPredicate: "控制" }, createdAt: Date.now() };
    runtime.kernel.semantic.setOverride(override);
    const corrected = await transport.sendCommand<ChapterAuditReport>({ command: "CHAPTER_AUDIT_RUN", request });
    expect(corrected.interpretation.claims[0]!.rawPredicate).toBe("控制");
    runtime.kernel.semantic.setOverride({ ...override, correction: { rawPredicate: "管理" } });
    const correctedAgain = await transport.sendCommand<ChapterAuditReport>({ command: "CHAPTER_AUDIT_RUN", request });
    expect(correctedAgain.interpretation.claims[0]!.rawPredicate).toBe("管理");
    expect(generate).toHaveBeenCalledTimes(3);
    const getSkill = runtime.piResourceService.getSkill.bind(runtime.piResourceService);
    vi.spyOn(runtime.piResourceService, "getSkill").mockImplementation((...args) => {
      const skill = getSkill(...args);
      return skill ? { ...skill, rawContent: `${skill.rawContent}\n新增测试版抽取说明。` } : skill;
    });
    await transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request });
    expect(generate).toHaveBeenCalledTimes(4);
  });

  it("rejects the wrong surface, chapter, scope and revision vector", async () => {
    const { runtime, transport, request, scope } = await fixture();
    const design = runtime.workingContextService.putSnapshot({ ...scope, surface: "DESIGN", focusedObjectType: "DESIGN", focusedObjectId: "design",
      structuredState: { content: "甲位于黑塔。" } });
    await expect(transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request: { ...request, draftSnapshotId: design.snapshotId,
      draftContentHash: design.contentHash, draftWorkingVersion: design.workingVersion } })).rejects.toThrow("CHAPTER_AUDIT_CHAPTER_REQUIRED");
    await expect(transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request: { ...request, chapterId: "different" } })).rejects.toThrow("STALE_REVISION");
    await expect(transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request: { ...request, baseRevisions: { ...request.baseRevisions, planRevisionId: "wrong" } } })).rejects.toThrow("STALE_REVISION");
    const foreign = runtime.piSessionService.createSession({ projectId: "other-book", branchId: "main" });
    await expect(transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request, executionSessionId: foreign.sessionId })).rejects.toThrow("TASK_BINDING_SCOPE_MISMATCH");
  });

  it("FULL cancellation reaches the provider, skips repair and does not save cache or report", async () => {
    const { runtime, transport, request, provider, session } = await fixture();
    let ready!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>(resolve => { ready = resolve; });
    provider.generateStream = async function* (_system, _messages, _tools, signal) {
      ready(signal!);
      await new Promise<void>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
    };
    const cache = vi.spyOn(runtime.kernel, "saveSemanticAnalysisCache");
    const outcome = transport.sendCommand({ command: "CHAPTER_AUDIT_RUN", request, executionSessionId: session.sessionId }).catch(error => error);
    const signal = await started;
    await transport.sendCommand({ command: "PI_SESSION_ABORT", sessionId: session.sessionId });
    expect((await outcome).message).toContain("TASK_CANCELLED");
    expect(signal.aborted).toBe(true);
    expect(cache).not.toHaveBeenCalled();
    expect(runtime.kernel.listChapterAuditRuns({ projectId: request.projectId, branchId: request.branchId }, request.chapterId)).toHaveLength(0);
    const taskId = runtime.piSessionService.getHistory(session.sessionId).at(-1)!.metadata!.taskId as string;
    expect(JSON.parse(runtime.piSessionService.taskExecutionService!.getTaskRecord(taskId)!.checkpointJson!).phase).toBe("CANCELLED");
  });
});
