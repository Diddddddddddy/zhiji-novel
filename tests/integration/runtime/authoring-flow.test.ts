import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it, afterEach } from "vitest";
import { createRuntime, RuntimeHttpServer, AuthoringService, EasyWritingImporter } from "@narrative-os/runtime";
import { HttpStudioTransport, createStudioServiceClient, NarrativeWritingStorage } from "@narrative-os/studio";
import type { NarrativeScope, Actor, ProjectBranch } from "@narrative-os/contracts";

const authorActor: Actor = { kind: "user", id: "author-alice" };

describe("Phase P6 Easy-Writing UI Reuse, Authoring Flow & End-to-End Loop", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("submits only the saved draft version and text bound by the author", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-submit-binding-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const transport = new HttpStudioTransport({ baseUrl: await server.start() });
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const scope: NarrativeScope = { projectId: "submit-binding", branchId: "main", chapterId: "chapter-1" };
    const first = await transport.sendCommand<any>({ command: "DRAFT_SAVE", scope, title: "开场", content: "守灯人推开门。", expectedDraftVersion: 0 });
    const second = await transport.sendCommand<any>({ command: "DRAFT_SAVE", scope, title: "开场", content: "守灯人推开门，灯熄了。", expectedDraftVersion: first.draftVersion });
    const firstHash = createHash("sha256").update("守灯人推开门。").digest("hex");
    await expect(transport.sendCommand({ command: "SOURCE_SUBMIT", scope,
      expectedDraftVersion: first.draftVersion, expectedContentHash: firstHash
    })).rejects.toThrow("STALE_DRAFT");
    await expect(transport.sendCommand({ command: "SOURCE_SUBMIT", scope,
      expectedDraftVersion: second.draftVersion, expectedContentHash: firstHash
    })).rejects.toThrow("STALE_DRAFT");
    const source = await transport.sendCommand<any>({ command: "SOURCE_SUBMIT", scope,
      expectedDraftVersion: second.draftVersion,
      expectedContentHash: createHash("sha256").update("守灯人推开门，灯熄了。").digest("hex")
    });
    expect(source.content).toBe("守灯人推开门，灯熄了。");
  });

  it("P6.2: EasyWritingImporter maps book/chapter identity, preserves TipTap JSON, and imports idempotently as non-Canon draft", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p6-import-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const importer = new EasyWritingImporter(runtime.kernel);
    const tipTapDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Lin Sen stood before the Planetary Defense Council." }]
        }
      ]
    };

    // 1. Initial import
    const result1 = await importer.importChapter({
      bookId: 101,
      chapterId: 1,
      title: "Chapter 1: The Council",
      textContent: "Lin Sen stood before the Planetary Defense Council.",
      contentJson: tipTapDoc,
      actor: authorActor
    });

    expect(result1.isNew).toBe(true);
    expect(result1.hasRichContent).toBe(true);
    expect(result1.draft.title).toBe("Chapter 1: The Council");
    expect(result1.draft.origin).toBe("import");

    // Invariant: Imported draft is strictly WorkingDraft; never automatically accepted or Canon
    const acceptedSource = runtime.kernel.getReadBoundary().getCurrentAcceptedSourceRevision(result1.scope);
    expect(acceptedSource).toBeNull();
    const activeCanon = runtime.kernel.getActiveNarrativeRevision({
      projectId: result1.scope.projectId,
      branchId: result1.scope.branchId
    });
    expect(activeCanon).toBeNull();

    // Verify TipTap document is preserved
    const retrievedDoc = importer.getEditorDocJson(result1.scope);
    expect(retrievedDoc).toEqual(tipTapDoc);

    // 2. Idempotent re-import
    const result2 = await importer.importChapter({
      bookId: 101,
      chapterId: 1,
      title: "Chapter 1: The Council",
      textContent: "Lin Sen stood before the Planetary Defense Council.",
      contentJson: tipTapDoc,
      actor: authorActor
    });

    expect(result2.isNew).toBe(false);
    expect(result2.draft.draftVersion).toBe(result1.draft.draftVersion);
  });

  it("P6.1: NarrativeWritingStorage integrates with Studio client and protects local draft buffer on version conflict", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p6-storage-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const client = createStudioServiceClient({ transport });

    const storage = new NarrativeWritingStorage({
      client,
      defaultBookId: "book-test",
      actor: authorActor
    });

    // 1. Initial save via storage
    const saved = await storage.saveChapterLocal({
      userId: authorActor.id,
      bookId: "book-test",
      chapterId: 1,
      title: "Initial Draft",
      textContent: "Original text from TipTap editor.",
      contentJson: { type: "doc" },
      localVersion: 0,
      remoteVersion: 0,
      baseRemoteVersion: 0,
      baseTitle: "Initial Draft",
      baseTextContent: "Original text from TipTap editor.",
      baseContentJson: { type: "doc" },
      dirty: true,
      conflict: false,
      localOnly: false,
      updatedAt: Date.now()
    });

    expect(saved.dirty).toBe(false);
    expect(saved.conflict).toBe(false);
    expect(saved.remoteVersion).toBe(1);

    // 2. Query chapter back
    const loaded = await storage.getChapter(1);
    expect(loaded).not.toBeNull();
    expect(loaded?.textContent).toBe("Original text from TipTap editor.");
    expect(loaded?.remoteVersion).toBe(1);

    // 3. Stale writer collision: attempt to save with remoteVersion 0 (outdated)
    const conflictResult = await storage.saveChapterLocal({
      userId: authorActor.id,
      bookId: "book-test",
      chapterId: 1,
      title: "Stale Edit",
      textContent: "Conflicting text that must not overwrite newer version.",
      contentJson: { type: "doc" },
      localVersion: 2,
      remoteVersion: 0, // Stale!
      baseRemoteVersion: 0,
      baseTitle: "Initial Draft",
      baseTextContent: "Original text from TipTap editor.",
      baseContentJson: { type: "doc" },
      dirty: true,
      conflict: false,
      localOnly: false,
      updatedAt: Date.now()
    });

    // Author's local buffer is protected and flagged with conflict: true
    expect(conflictResult.conflict).toBe(true);
    expect(conflictResult.dirty).toBe(true);

    // Verify the server draft was NOT overwritten by the stale writer
    const current = await storage.getChapter(1);
    expect(current?.textContent).toBe("Original text from TipTap editor.");
  });

  it("P6.3: Full End-to-End Authoring Loop: Draft -> Submit -> Formal Compile -> Validation Gate -> Atomic Canon -> Derived Work", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p6-e2e-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const scope: NarrativeScope = {
      projectId: "e2e-novel",
      branchId: "main",
      chapterId: "ch-1"
    };

    // Pre-register known entities in this narrative scope
    runtime.kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-lin-sen",
      type: "Character",
      displayName: "Lin Sen",
      actor: authorActor,
      operationId: "create-ent-lin"
    });
    runtime.kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-trident",
      type: "Location",
      displayName: "Trident Station",
      actor: authorActor,
      operationId: "create-ent-trident"
    });

    // Step 1: Save Draft
    const draft = await transport.sendCommand<any>({
      command: "DRAFT_SAVE",
      scope,
      title: "Chapter 1: Arrival at Trident",
      content: "Lin Sen arrived at Trident Station.",
      expectedDraftVersion: 0
    });
    expect(draft.draftVersion).toBe(1);

    // Step 2: Submit Source Revision
    const sourceRev = await transport.sendCommand<any>({
      command: "SOURCE_SUBMIT",
      scope,
      expectedDraftVersion: draft.draftVersion,
      expectedContentHash: createHash("sha256").update("Lin Sen arrived at Trident Station.").digest("hex")
    });
    expect(sourceRev.id).toBeDefined();
    expect(sourceRev.versionNumber).toBe(1);
    expect(sourceRev.state).toBe("READY_FOR_REVIEW");

    // Step 3: Accept and Formal Compile with Auto-Activation via Authoring Service
    const pipelineResult = await transport.sendCommand<any>({
      command: "SOURCE_ACCEPT_COMPILE",
      scope,
      sourceRevisionId: sourceRev.id,
      autoActivate: true
    });

    expect(pipelineResult.stage).toBe("ACTIVATED");
    expect(pipelineResult.acceptedSourceRevision.state).toBe("ACCEPTED");
    expect(runtime.reviewService.listReviewItems({ projectId: scope.projectId, branchId: scope.branchId })
      .some((item) => item.type === "MANUSCRIPT_SOURCE" && item.payload?.sourceRevisionId === sourceRev.id)).toBe(false);
    expect(pipelineResult.compileResult).toBeDefined();
    expect(pipelineResult.compileResult.isEligibleForCommit).toBe(true);
    expect(pipelineResult.activatedRevision).toBeDefined();
    expect(pipelineResult.activatedRevision.revisionNumber).toBe(1);

    // Step 4: Verify Atomic Canon Activation
    const activeCanon = await transport.sendQuery<any>({
      query: "HARD_STATE_GET",
      scope: { projectId: scope.projectId, branchId: scope.branchId }
    });
    expect(activeCanon).toBeDefined();

    // Step 5: Verify Context Package compilation after activation
    const contextPkg = await transport.sendQuery<any>({
      query: "CONTEXT_COMPILE",
      scope: { projectId: scope.projectId, branchId: scope.branchId },
      profile: "WRITER",
      boundaryChapterId: scope.chapterId
    });
    expect(contextPkg).toBeDefined();
    expect(contextPkg.spine).toBeDefined();
    expect(contextPkg.items).toBeDefined();

    // Step 6: Verify Revision History
    const history = await transport.sendQuery<any[]>({
      query: "REVISION_HISTORY_GET",
      scope: { projectId: scope.projectId, branchId: scope.branchId }
    });
    const canonRev = history.find((h) => h.revisionType === "CANON");
    expect(canonRev).toBeDefined();
    expect(canonRev.revisionNumber).toBe(1);
    expect(canonRev.isActive).toBe(true);
  });

  it("P6.3 & P6.4: Reboot persistence recovers authoring and Canon state intact", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p6-reboot-"));
    const scope: NarrativeScope = {
      projectId: "reboot-authoring",
      branchId: "main",
      chapterId: "ch-1"
    };

    // Phase 1: Create, Submit, Compile, and Activate
    {
      const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
      const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      const baseUrl = await server.start();

      const transport = new HttpStudioTransport({ baseUrl });

      await transport.sendCommand<any>({
        command: "DRAFT_SAVE",
        scope,
        title: "Reboot Chapter",
        content: "Zhang Beihai stood upon the bridge of Natural Selection.",
        expectedDraftVersion: 0
      });

      const sourceRev = await transport.sendCommand<any>({
        command: "SOURCE_SUBMIT",
        scope
      });

      const res = await transport.sendCommand<any>({
        command: "SOURCE_ACCEPT_COMPILE",
        scope,
        sourceRevisionId: sourceRev.id,
        autoActivate: true
      });
      expect(res.stage).toBe("ACTIVATED");

      await server.stop();
      await runtime.close();
    }

    // Phase 2: Restart from same dataDir and verify full state recovery
    {
      const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
      const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      const baseUrl = await server.start();

      cleanups.push(async () => {
        await server.stop();
        await runtime.close();
        await rm(dataDir, { recursive: true, force: true });
      });

      const transport = new HttpStudioTransport({ baseUrl });

      // Verify draft survives
      const draft = await transport.sendQuery<any>({
        query: "DRAFT_GET",
        scope
      });
      expect(draft.title).toBe("Reboot Chapter");
      expect(draft.content).toContain("Zhang Beihai");

      // Verify source revision survives
      const revisions = await transport.sendQuery<any[]>({
        query: "SOURCE_REVISIONS_LIST",
        scope
      });
      expect(revisions.length).toBe(1);
      expect(revisions[0].state).toBe("ACCEPTED");

      // Verify Canon revision survives and is active
      const history = await transport.sendQuery<any[]>({
        query: "REVISION_HISTORY_GET",
        scope: { projectId: scope.projectId, branchId: scope.branchId }
      });
      const canonRev = history.find((h) => h.revisionType === "CANON");
      expect(canonRev).toBeDefined();
      expect(canonRev.revisionNumber).toBe(1);
      expect(canonRev.isActive).toBe(true);
    }
  });

  it("P6.3: Validation Gate halts on unresolved identity and requires author review without contaminating Canon", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p6-gate-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const scope: NarrativeScope = {
      projectId: "gate-novel",
      branchId: "main",
      chapterId: "ch-1"
    };

    // Unknown character mention with a location transition
    await transport.sendCommand<any>({
      command: "DRAFT_SAVE",
      scope,
      title: "Unknown Traveler",
      content: "Mysterious Stranger arrived at Ancient Ruins.",
      expectedDraftVersion: 0
    });

    const sourceRev = await transport.sendCommand<any>({
      command: "SOURCE_SUBMIT",
      scope
    });

    // Accept and compile: should halt at REVIEW_REQUIRED because identity is unresolved
    const res = await transport.sendCommand<any>({
      command: "SOURCE_ACCEPT_COMPILE",
      scope,
      sourceRevisionId: sourceRev.id,
      autoActivate: true
    });

    expect(res.stage).toBe("REVIEW_REQUIRED");
    expect(res.acceptedSourceRevision.state).toBe("ACCEPTED");
    expect(res.activatedRevision).toBeNull();

    // Invariant: Canon was NOT activated or contaminated
    const canon = await transport.sendQuery<any>({
      query: "HARD_STATE_GET",
      scope: { projectId: scope.projectId, branchId: scope.branchId }
    });
    expect(canon.characterLocations["Mysterious Stranger"]).toBeUndefined();
  });

  it("Phase 6: SOURCE_SUBMIT automatically creates MANUSCRIPT_SOURCE in ReviewService and author ACCEPT completes Canon activation", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p6-review-loop-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });
    const scope: NarrativeScope = {
      projectId: "proj-review-loop",
      branchId: "main",
      chapterId: "ch-real-77"
    };

    // Pre-create known entity
    runtime.kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-hero-bob",
      type: "Character",
      displayName: "Bob",
      actor: authorActor,
      operationId: "create-ent-bob"
    });

    // 1. Save draft for non-default chapter "ch-real-77"
    await transport.sendCommand<any>({
      command: "DRAFT_SAVE",
      scope,
      title: "Chapter 77: The Return",
      content: "Bob walked into the room.",
      expectedDraftVersion: 0
    });

    // 2. Submit source revision
    const sourceRev = await transport.sendCommand<any>({
      command: "SOURCE_SUBMIT",
      scope
    });
    expect(sourceRev.id).toBeDefined();

    // 3. Verify ReviewService has registered MANUSCRIPT_SOURCE review item
    const reviewItems = runtime.reviewService.listReviewItems({
      projectId: scope.projectId,
      branchId: scope.branchId
    });
    const manuscriptItem = reviewItems.find((item) => item.type === "MANUSCRIPT_SOURCE" && item.payload?.sourceRevisionId === sourceRev.id);
    expect(manuscriptItem).toBeDefined();
    expect(manuscriptItem!.scope.chapterId).toBe("ch-real-77");

    // Authority (Canon) is NOT yet changed
    const canonBefore = runtime.kernel.getActiveNarrativeRevision({
      projectId: scope.projectId,
      branchId: scope.branchId
    });
    expect(canonBefore).toBeNull();

    // 4. Accept the review item via transport REVIEW_ACCEPT
    const acceptResult = await transport.sendCommand<any>({
      command: "REVIEW_ACCEPT",
      itemId: manuscriptItem!.id
    });
    expect(acceptResult.status).toBe("FINALIZED");

    // 5. Canon is now activated!
    const canonAfter = runtime.kernel.getActiveNarrativeRevision({
      projectId: scope.projectId,
      branchId: scope.branchId
    });
    expect(canonAfter).not.toBeNull();
    expect(canonAfter!.activeRevisionId).toBeDefined();
    const fullCanonRev = runtime.kernel.getNarrativeRevision(canonAfter!.activeRevisionId);
    expect(fullCanonRev).not.toBeNull();
    expect(fullCanonRev!.revisionNumber).toBe(1);

    // 6. Verify missing chapterId in review item fails with INVALID_REVIEW_SCOPE
    const invalidReviewItem = runtime.reviewService.registerReviewItem({
      id: "rev-invalid-scope",
      type: "MANUSCRIPT_SOURCE",
      targetId: "some-id",
      scope: { projectId: scope.projectId, branchId: scope.branchId } as any,
      operationId: "op-invalid",
      sourceActor: authorActor,
      title: "Invalid scope",
      semanticSummary: "Test invalid scope",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {}
    });

    await expect(
      runtime.reviewService.acceptReviewItem({
        itemId: invalidReviewItem.id,
        actor: authorActor
      })
    ).rejects.toMatchObject({ code: "INVALID_REVIEW_SCOPE" });
  });
});
