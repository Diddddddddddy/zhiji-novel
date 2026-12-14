import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error Runtime is a Vitest-only alias; the browser app does not depend on it.
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import { applyDesignWorkingChanges, applyManuscriptWorkingChanges, applyPlanWorkingChanges } from "@narrative-os/studio/http";
import { configureNarrativeRuntime, narrativeOsClient } from "../services/narrative-os-client";
import { useWorkingContextBridge } from "../composables/useWorkingContextBridge";
import { usePiWorkbenchStore } from "./pi-workbench";
import { useWorkingContextStore } from "./working-context";

describe("W5-L02 Working Context local version", () => {
  beforeEach(() => { setActivePinia(createPinia()); });

  it("does not advance the version for an unchanged editor capture", () => {
    const store = useWorkingContextStore();
    store.updateWorkingCopy({ designDraft: { artifacts: [{ id: "character-1", name: "守灯人" }] } });
    expect(store.workingVersion).toBe(1);

    store.updateWorkingCopy({ designDraft: { artifacts: [{ id: "character-1", name: "守灯人" }] } });
    expect(store.workingVersion).toBe(1);

    store.updateWorkingCopy({ designDraft: { artifacts: [{ id: "character-1", name: "守灯人", desire: "查明停电" }] } });
    expect(store.workingVersion).toBe(2);
  });

  it("retains session artifacts when editor focus changes", () => {
    const store = useWorkingContextStore();
    store.setArtifacts([{ artifactId: "candidate-1", state: "OPEN" } as any]);
    store.setFocusedObject("DESIGN_ARTIFACT", "character-1");
    expect(store.artifacts.map((item) => item.artifactId)).toEqual(["candidate-1"]);
  });

  it("routes a prepared Design artifact to the focused editor reducer", () => {
    const store = useWorkingContextStore();
    store.setScope("project-1", "branch-1");
    store.setSurface("DESIGN");
    store.setFocusedObject("DESIGN_ARTIFACT", "character-1");
    store.workingVersion = 2;
    const unregister = store.registerReducer("DESIGN", () => ({ designDraft: { artifacts: [{ id: "rule-1" }], removedIds: [] } }), () => store.scopeKey);
    expect(store.applyPreparedArtifact({
      targetSurface: "DESIGN",
      targetObjectType: "DESIGN_ARTIFACT",
      targetObjectId: "character-1",
      expectedWorkingVersion: 2,
      appliedPayload: { changeSet: { added: [{ id: "rule-1" }], updated: [], removed: [] } }
    })).toBe(true);
    expect(store.workingVersion).toBe(3);
    unregister();
  });

  it("restores a persisted draft's focus and version on page reload", () => {
    const store = useWorkingContextStore();
    store.setScope("project-1", "branch-1");
    store.setSurface("DESIGN");
    const snapshot = {
      snapshotId: "snapshot-1", projectId: "project-1", branchId: "branch-1",
      surface: "DESIGN", focusedObjectType: "DESIGN_ARTIFACT", focusedObjectId: "character-1",
      baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
      workingVersion: 2, contentHash: "hash", structuredState: { designDraft: { artifacts: [], removedIds: [] } }, createdAt: 1
    } as any;
    expect(store.restoreSnapshot(snapshot)).toBe(true);
    expect(store.scopeKey).toContain("character-1");
    expect(store.workingVersion).toBe(2);
    expect(store.restoreSnapshot(snapshot)).toBe(false);
  });

  it("flushes the editor's last input and refuses a missing capture", async () => {
    const working = useWorkingContextStore();
    working.setScope("project-1", "branch-1");
    working.setSurface("DESIGN");
    working.setFocusedObject("DESIGN_ARTIFACT", "character-1");
    const bridge = useWorkingContextBridge();
    const scope = {
      projectId: "project-1", branchId: "branch-1",
      baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null }
    };
    await expect(bridge.flushPublish(scope)).rejects.toThrow("WORKING_CONTEXT_CAPTURE_MISSING");
    let latestName = "守灯人";
    const unregister = bridge.registerCapture(() => ({ designDraft: {
      artifacts: [{ id: "character-1", name: latestName }], removedIds: []
    } }));
    const published: any[] = [];
    const put = vi.spyOn(narrativeOsClient, "putWorkingContextSnapshot").mockImplementation(async (input: any) => {
      published.push(input);
      return {
        ...input, snapshotId: "snapshot-final", workingVersion: 1,
        contentHash: "hash", createdAt: Date.now()
      } as any;
    });
    try {
      latestName = "守灯人（查明停电）";
      const snapshot = await bridge.flushPublish(scope);
      expect(snapshot.snapshotId).toBe("snapshot-final");
      expect((published[0].structuredState as any).designDraft.artifacts[0].name).toBe(latestName);
    } finally {
      unregister();
      put.mockRestore();
    }
  });

  it("applies a Design artifact through the Studio reducer, durable receipt, and restart", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-studio-apply-"));
    let runtime = await createRuntime({ dataDir });
    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    try {
      const baseUrl = await server.start();
      configureNarrativeRuntime(baseUrl);
      const transport = new HttpStudioTransport({ baseUrl });
      const session = await transport.sendCommand<{ sessionId: string }>({
        command: "PI_SESSION_CREATE", projectId: "apply-project", branchId: "main", defaultRole: "ARCHITECT"
      });
      const existing = { id: "char-1", domain: "CHARACTER", name: "主角", naturalLanguageDesc: "尚未命名",
        structuredPayload: {}, constraints: [] };
      const added = { id: "rule-1", domain: "WORLD_RULE", name: "词条并非真理",
        naturalLanguageDesc: "词条是主角的判断，可能误判。", structuredPayload: {}, constraints: [] };
      const snap = await transport.sendCommand<any>({ command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        projectId: "apply-project", branchId: "main", surface: "DESIGN",
        focusedObjectType: "DESIGN_ARTIFACT", focusedObjectId: "char-1",
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: { designDraft: { artifacts: [existing], removedIds: [] } }
      } });
      const artifact = await transport.sendCommand<any>({ command: "ARTIFACT_CREATE", artifact: {
        sessionId: session.sessionId, kind: "DESIGN_PROPOSAL", title: "词条限制候选",
        baseSnapshotId: snap.snapshotId, baseWorkingVersion: snap.workingVersion,
        baseRevisions: snap.baseRevisions,
        payload: { changeSet: { baseRevisionId: null, added: [added], updated: [], removed: [] } }
      } });
      const working = useWorkingContextStore();
      working.setScope("apply-project", "main");
      working.setSurface("DESIGN");
      expect(working.restoreSnapshot(snap)).toBe(true);
      let leftDraft = structuredClone(snap.structuredState.designDraft);
      const unregister = working.registerReducer("DESIGN", (payload) => {
        leftDraft = applyDesignWorkingChanges(leftDraft, payload);
        return { designDraft: leftDraft };
      }, () => working.scopeKey);
      try {
        const result = await usePiWorkbenchStore().applyArtifact(artifact);
        expect(result.success).toBe(true);
        expect(leftDraft.artifacts.map((item: any) => item.id)).toEqual(["char-1", "rule-1"]);
        expect(working.currentSnapshot?.snapshotId).toBe(result.resultSnapshotId);
        expect(working.workingVersion).toBe(2);
        expect(runtime.kernel.design.getCurrentAcceptedDesignRevision({ projectId: "apply-project", branchId: "main" })).toBeNull();
      } finally {
        unregister();
      }
      await server.stop();
      await runtime.close();
      runtime = await createRuntime({ dataDir });
      server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      await server.start();
      const recovered = runtime.workingContextService.getCurrentSnapshot("apply-project", "main", "DESIGN", "DESIGN_ARTIFACT", "char-1");
      expect((recovered?.structuredState.designDraft as any).artifacts.map((item: any) => item.id)).toEqual(["char-1", "rule-1"]);
    } finally {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      surface: "PLAN", kind: "PLAN_PROPOSAL", focusType: "PLAN_NODE", focusId: "arc-1",
      base: { planDraft: { bookContract: {}, volumes: [], arcs: [], plotNodes: [], chapterContracts: [], maturity: "STRUCTURAL" } },
      payload: { changeSet: { bookContract: { title: "不选中的书名" }, addedArcs: [{ id: "arc-1", name: "停电调查" }, { id: "arc-2", name: "无关支线" }] } },
      selection: { bookContract: false, "addedArcs:arc-2": false },
      expected: (state: any) => {
        expect(state.planDraft.arcs.map((arc: any) => arc.id)).toEqual(["arc-1"]);
        expect(state.planDraft.bookContract).toEqual({});
      },
    },
    {
      surface: "MANUSCRIPT", kind: "WORKING_DRAFT_CANDIDATE", focusType: "CHAPTER", focusId: "chapter-1",
      base: { content: "守灯人推开门。" },
      payload: { edits: [{ id: "edit-1", kind: "REPLACE_WHOLE", content: "守灯人推开门，灯却先熄了。" }] },
      selection: undefined,
      expected: (state: any) => expect(state.content).toBe("守灯人推开门，灯却先熄了。"),
    },
  ] as const)("applies $surface changes through Studio, durable receipt, and restart", async ({ surface, kind, focusType, focusId, base, payload, selection, expected }) => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-studio-apply-"));
    let runtime = await createRuntime({ dataDir });
    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    try {
      const baseUrl = await server.start();
      configureNarrativeRuntime(baseUrl);
      const transport = new HttpStudioTransport({ baseUrl });
      const session = await transport.sendCommand<{ sessionId: string }>({
        command: "PI_SESSION_CREATE", projectId: "apply-project", branchId: "main", defaultRole: "PLANNER"
      });
      const snap = await transport.sendCommand<any>({ command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
        projectId: "apply-project", branchId: "main", surface,
        focusedObjectType: focusType, focusedObjectId: focusId,
        baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
        structuredState: base
      } });
      const artifact = await transport.sendCommand<any>({ command: "ARTIFACT_CREATE", artifact: {
        sessionId: session.sessionId, kind, title: "左侧草稿候选",
        baseSnapshotId: snap.snapshotId, baseWorkingVersion: snap.workingVersion,
        baseRevisions: snap.baseRevisions, payload
      } });
      const working = useWorkingContextStore();
      working.setScope("apply-project", "main");
      working.setSurface(surface as any);
      expect(working.restoreSnapshot(snap)).toBe(true);
      let leftDraft = structuredClone(base) as any;
      const unregister = working.registerReducer(surface as any, (appliedPayload) => {
        if (surface === "PLAN") {
          leftDraft.planDraft = applyPlanWorkingChanges(leftDraft.planDraft, appliedPayload);
        } else {
          leftDraft.content = applyManuscriptWorkingChanges(leftDraft.content, appliedPayload.edits as any[]);
        }
        return leftDraft;
      }, () => working.scopeKey);
      try {
        const result = await usePiWorkbenchStore().applyArtifact(artifact, selection);
        expect(result.success).toBe(true);
        expected(leftDraft);
        expect(working.currentSnapshot?.snapshotId).toBe(result.resultSnapshotId);
      } finally {
        unregister();
      }
      await server.stop();
      await runtime.close();
      runtime = await createRuntime({ dataDir });
      server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      await server.start();
      const recovered = runtime.workingContextService.getCurrentSnapshot("apply-project", "main", surface as any, focusType, focusId);
      expected(recovered?.structuredState);
      expect(runtime.kernel.design.getCurrentAcceptedDesignRevision({ projectId: "apply-project", branchId: "main" })).toBeNull();
    } finally {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
