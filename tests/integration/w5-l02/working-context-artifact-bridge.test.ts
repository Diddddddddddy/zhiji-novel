import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport, ArtifactApplyService } from "@narrative-os/studio";
import { MockModelProvider, createNarrativeTools } from "@narrative-os/agent-adapter";
import { computeWorkingTextHash } from "@narrative-os/contracts";
import type {
  WorkingContextSnapshot,
  NarrativeArtifact,
  ArtifactApplyResult,
  ArtifactApplyPreparation
  ,NarrativeTaskBinding
} from "@narrative-os/contracts";

describe("W5-L02 Working Context & Artifact Bridge", () => {
  it("rejects a whole-chapter patch when the author bound a text selection", async () => {
    const selectedText = "第二次出现的句子";
    const selectedTextHash = computeWorkingTextHash(selectedText);
    const binding = {
      taskId: "task-selected-text", projectId: "book", branchId: "main", role: "WRITER",
      mode: "MANUSCRIPT_REWRITE", input: { primarySnapshotId: "snap-selected", selection: {
        snapshotId: "snap-selected", startOffset: 20, endOffset: 20 + selectedText.length, selectedTextHash
      } }, target: { objectId: "chapter", expectedWorkingVersion: 1 }
    } as NarrativeTaskBinding;
    const tool = createNarrativeTools({} as any, { getTaskBinding: () => binding }).get("manuscript_patch_propose")!;
    await expect(tool.execute({ edits: [{ kind: "REPLACE_WHOLE", content: "覆盖全章" }] }))
      .rejects.toThrow("TASK_SELECTION_MISMATCH");
    await expect(tool.execute({ edits: [{ kind: "REPLACE_RANGE", startOffset: 0,
      endOffset: selectedText.length, expectedTextHash: selectedTextHash, replacement: "改写" }] }))
      .rejects.toThrow("TASK_SELECTION_MISMATCH");
    const candidate = await tool.execute({ edits: [{ kind: "REPLACE_RANGE", startOffset: 20,
      endOffset: 20 + selectedText.length, expectedTextHash: selectedTextHash, replacement: "改写" }] });
    expect(candidate).toMatchObject({ kind: "WORKING_DRAFT_CANDIDATE" });
  });

  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it("prepares and validates selected manuscript Apply using the chapter page's chapterDraft shape", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-chapter-shape-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const scope = { projectId: "chapter-shape", branchId: "main" };
    const session = runtime.piSessionService.createSession(scope);
    const text = "开头\n旧句\n结尾", result = "开头\n新句\n结尾";
    const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
      baseRevisions: { canonRevisionId: null, sourceRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { chapterDraft: { chapterId: "chapter-1", content: text } } });
    const artifact = runtime.artifactService.createArtifact({ sessionId: session.sessionId, kind: "WORKING_DRAFT_CANDIDATE",
      title: "局部改写", baseSnapshotId: snapshot.snapshotId, baseWorkingVersion: snapshot.workingVersion,
      baseRevisions: snapshot.baseRevisions, payload: { targetDraftId: "chapter-1", edits: [{ kind: "REPLACE_RANGE",
        startOffset: 3, endOffset: 5, expectedTextHash: computeWorkingTextHash("旧句"), replacement: "新句" }] } });
    const preparation = runtime.artifactService.prepareArtifactApply(artifact.artifactId);
    expect(preparation.expectedResultTextHash).toBe(computeWorkingTextHash(result));
    expect(() => runtime.artifactService.saveApplyResult(preparation.applyId, { chapterDraft: { content: "覆盖全章" } }))
      .toThrow("APPLY_EXPECTED_RESULT_MISMATCH");
    const receipt = runtime.artifactService.saveApplyResult(preparation.applyId, { chapterDraft: { chapterId: "chapter-1", content: result } });
    expect(receipt.resultContentHash).toBe(runtime.workingContextService.getSnapshot(receipt.resultSnapshotId, scope.projectId)?.contentHash);
    expect(runtime.workingContextService.getSnapshot(receipt.resultSnapshotId, scope.projectId)?.structuredState.chapterDraft)
      .toEqual({ chapterId: "chapter-1", content: result });
  });

  it("restores the latest focused Design draft after a Runtime restart", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-restart-"));
    cleanups.push(async () => { await rm(dataDir, { recursive: true, force: true }); });
    const first = await createRuntime({ dataDir });
    const saved = first.workingContextService.putSnapshot({
      projectId: "proj-restart", branchId: "main", surface: "DESIGN",
      focusedObjectType: "DESIGN_ARTIFACT", focusedObjectId: "character-1",
      baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
      structuredState: { designDraft: { artifacts: [{ id: "character-1", name: "守灯人" }], removedIds: [] } },
      summary: "unsaved Design draft"
    });
    await first.close();

    const restarted = await createRuntime({ dataDir });
    try {
      expect(restarted.workingContextService.getCurrentSnapshot("proj-restart", "main", "DESIGN")?.snapshotId).toBe(saved.snapshotId);
      expect(restarted.workingContextService.getCurrentSnapshot("proj-restart", "main", "DESIGN", "DESIGN_ARTIFACT", "character-1")?.snapshotId).toBe(saved.snapshotId);
    } finally {
      await restarted.close();
    }
  });

  it("recovers a saved apply receipt after Runtime restart without applying twice", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-ack-restart-"));
    let runtime = await createRuntime({ dataDir });
    let server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    try {
      let transport = new HttpStudioTransport({ baseUrl: await server.start() });
      const session = await transport.sendCommand<{ sessionId: string }>({
        command: "PI_SESSION_CREATE", projectId: "proj-ack", branchId: "main", defaultRole: "ARCHITECT"
      });
      const base = await transport.sendCommand<WorkingContextSnapshot>({
        command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
          projectId: "proj-ack", branchId: "main", surface: "DESIGN",
          focusedObjectType: "DESIGN_ARTIFACT", focusedObjectId: "character-1",
          baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
          structuredState: { designDraft: { artifacts: [{ id: "character-1", name: "守灯人" }], removedIds: [] } }
        }
      });
      const artifact = await transport.sendCommand<NarrativeArtifact>({
        command: "ARTIFACT_CREATE", artifact: {
          sessionId: session.sessionId, kind: "DESIGN_PROPOSAL", title: "补充规则",
          baseSnapshotId: base.snapshotId, baseWorkingVersion: base.workingVersion, baseRevisions: base.baseRevisions,
          payload: { changeSet: { added: [{ id: "rule-1", name: "词条会误导" }], updated: [], removed: [] } }
        }
      });
      const preparation = await transport.sendCommand<ArtifactApplyPreparation>({
        command: "ARTIFACT_PREPARE_APPLY", artifactId: artifact.artifactId
      });
      await server.stop();
      await runtime.close();
      runtime = await createRuntime({ dataDir });
      server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      transport = new HttpStudioTransport({ baseUrl: await server.start() });
      const recoveredPreparation = await transport.sendCommand<ArtifactApplyPreparation>({
        command: "ARTIFACT_PREPARE_APPLY", artifactId: artifact.artifactId
      });
      expect(recoveredPreparation.applyId).toBe(preparation.applyId);
      const resultDTO = { designDraft: { artifacts: [
        { id: "character-1", name: "守灯人" }, { id: "rule-1", name: "词条会误导" }
      ], removedIds: [] } };
      const receipt = await transport.sendCommand<any>({
        command: "ARTIFACT_SAVE_APPLY_RESULT", applyId: preparation.applyId,
        expectedWorkingVersion: preparation.expectedWorkingVersion, resultDTO
      });
      await server.stop();
      await runtime.close();

      runtime = await createRuntime({ dataDir });
      server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
      transport = new HttpStudioTransport({ baseUrl: await server.start() });
      const pending = await transport.sendQuery<any>({ query: "ARTIFACT_APPLY_ATTEMPT_GET", applyId: preparation.applyId });
      expect(pending.state).toBe("APPLYING");
      expect(pending.resultSnapshotId).toBe(receipt.resultSnapshotId);
      const repeated = await transport.sendCommand<any>({
        command: "ARTIFACT_SAVE_APPLY_RESULT", applyId: preparation.applyId,
        expectedWorkingVersion: preparation.expectedWorkingVersion, resultDTO
      });
      expect(repeated.receiptId).toBe(receipt.receiptId);
      const applied = await transport.sendCommand<NarrativeArtifact>({
        command: "ARTIFACT_ACK_APPLY", applyId: preparation.applyId, receiptId: receipt.receiptId,
        resultSnapshotId: receipt.resultSnapshotId, resultWorkingVersion: receipt.resultWorkingVersion,
        resultContentHash: receipt.resultContentHash
      });
      expect(applied.state).toBe("APPLIED");
      const repeatedAck = await transport.sendCommand<NarrativeArtifact>({
        command: "ARTIFACT_ACK_APPLY", applyId: preparation.applyId, receiptId: receipt.receiptId,
        resultSnapshotId: receipt.resultSnapshotId, resultWorkingVersion: receipt.resultWorkingVersion,
        resultContentHash: receipt.resultContentHash
      });
      expect(repeatedAck.artifactId).toBe(applied.artifactId);
      const current = runtime.workingContextService.getCurrentSnapshot("proj-ack", "main", "DESIGN", "DESIGN_ARTIFACT", "character-1");
      expect(current?.snapshotId).toBe(receipt.resultSnapshotId);
      expect((current?.structuredState.designDraft as any).artifacts).toHaveLength(2);
    } finally {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("does not issue a receipt at prepare and can fail an unsaved attempt", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-unsaved-apply-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    try {
      const transport = new HttpStudioTransport({ baseUrl: await server.start() });
      const session = await transport.sendCommand<{ sessionId: string }>({
        command: "PI_SESSION_CREATE", projectId: "proj-unsaved", branchId: "main", defaultRole: "ARCHITECT"
      });
      const base = await transport.sendCommand<WorkingContextSnapshot>({
        command: "WORKING_CONTEXT_SNAPSHOT_PUT", snapshot: {
          projectId: "proj-unsaved", branchId: "main", surface: "DESIGN",
          focusedObjectType: "DESIGN_ARTIFACT", focusedObjectId: "character-1",
          baseRevisions: { canonRevisionId: null, designRevisionId: null, planRevisionId: null, sourceRevisionId: null },
          structuredState: { designDraft: { artifacts: [{ id: "character-1", name: "守灯人" }], removedIds: [] } }
        }
      });
      const artifact = await transport.sendCommand<NarrativeArtifact>({
        command: "ARTIFACT_CREATE", artifact: {
          sessionId: session.sessionId, kind: "DESIGN_PROPOSAL", title: "补充规则",
          baseSnapshotId: base.snapshotId, baseWorkingVersion: base.workingVersion, baseRevisions: base.baseRevisions,
          payload: { changeSet: { added: [{ id: "rule-1", name: "词条会误导" }], updated: [], removed: [] } }
        }
      });
      const preparation = await transport.sendCommand<ArtifactApplyPreparation>({
        command: "ARTIFACT_PREPARE_APPLY", artifactId: artifact.artifactId
      });
      expect("receiptId" in preparation).toBe(false);
      const pending = await transport.sendQuery<any>({ query: "ARTIFACT_APPLY_ATTEMPT_GET", applyId: preparation.applyId });
      expect(pending.state).toBe("PREPARED");
      expect(pending.receiptId).toBeNull();
      await expect(transport.sendCommand({ command: "ARTIFACT_ACK_APPLY",
        applyId: preparation.applyId, receiptId: "forged" })).rejects.toThrow("APPLY_RESULT_MISSING");
      const failed = await transport.sendCommand<NarrativeArtifact>({
        command: "ARTIFACT_FAIL_APPLY", applyId: preparation.applyId, message: "reducer did not complete"
      });
      expect(failed.state).toBe("FAILED");
      const after = await transport.sendQuery<any>({ query: "ARTIFACT_APPLY_ATTEMPT_GET", applyId: preparation.applyId });
      expect(after.state).toBe("FAILED");
      expect(after.receiptId).toBeNull();
      expect(runtime.workingContextService.getCurrentSnapshot("proj-unsaved", "main", "DESIGN")?.snapshotId).toBe(base.snapshotId);
    } finally {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("satisfies working context snapshot publication, content hash deduplication, and cross-project access check", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-ctx-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    // 1. Studio publishes Working Context Snapshot for Plan surface
    const snap1 = await transport.sendCommand<WorkingContextSnapshot>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-alpha",
        branchId: "main",
        surface: "PLAN",
        focusedObjectType: "PLOT_NODE",
        focusedObjectId: "node-101",
        baseRevisions: {
          canonRevisionId: null,
          designRevisionId: null,
          planRevisionId: null,
          sourceRevisionId: null
        },
        structuredState: {
          nodes: [{ id: "node-101", title: "Opening scene at dock", act: 1 }],
          draftNotes: "Make sure water reflections emphasize mood"
        },
        summary: "Editing plot node 101"
      }
    });

    expect(snap1.snapshotId).toBeDefined();
    expect(snap1.workingVersion).toBe(1);
    expect(snap1.contentHash).toBeDefined();

    // 2. Publish identical snapshot -> same contentHash should return existing snapshot without incrementing version
    const snap1Duplicate = await transport.sendCommand<WorkingContextSnapshot>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-alpha",
        branchId: "main",
        surface: "PLAN",
        focusedObjectType: "PLOT_NODE",
        focusedObjectId: "node-101",
        baseRevisions: {
          canonRevisionId: null,
          designRevisionId: null,
          planRevisionId: null,
          sourceRevisionId: null
        },
        structuredState: {
          nodes: [{ id: "node-101", title: "Opening scene at dock", act: 1 }],
          draftNotes: "Make sure water reflections emphasize mood"
        },
        summary: "Editing plot node 101"
      }
    });

    expect(snap1Duplicate.snapshotId).toBe(snap1.snapshotId);
    expect(snap1Duplicate.workingVersion).toBe(1);
    expect(snap1Duplicate.contentHash).toBe(snap1.contentHash);

    // 3. Edit plan content -> publishing new snapshot increments workingVersion
    const snap2 = await transport.sendCommand<WorkingContextSnapshot>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-alpha",
        branchId: "main",
        surface: "PLAN",
        focusedObjectType: "PLOT_NODE",
        focusedObjectId: "node-101",
        baseRevisions: {
          canonRevisionId: null,
          designRevisionId: null,
          planRevisionId: null,
          sourceRevisionId: null
        },
        structuredState: {
          nodes: [
            { id: "node-101", title: "Opening scene at dock", act: 1 },
            { id: "node-102", title: "Confrontation with captain", act: 1 }
          ],
          draftNotes: "Captain holds ancient coin"
        },
        summary: "Added confrontation node"
      }
    });

    expect(snap2.workingVersion).toBe(2);
    expect(snap2.contentHash).not.toBe(snap1.contentHash);

    // 4. Query current snapshot
    const currentPlan = await transport.sendQuery<WorkingContextSnapshot>({
      query: "WORKING_CONTEXT_CURRENT_GET",
      projectId: "proj-alpha",
      branchId: "main",
      surface: "PLAN"
    });
    expect(currentPlan.workingVersion).toBe(2);
    expect(currentPlan.focusedObjectId).toBe("node-101");

    // 5. Cross-project snapshot access rejection
    await expect(
      transport.sendQuery({
        query: "WORKING_CONTEXT_SNAPSHOT_GET",
        snapshotId: snap2.snapshotId,
        expectedProjectId: "proj-beta"
      })
    ).rejects.toThrow(/ACCESS_DENIED/);

    // Same-project snapshot lookup succeeds
    const snapshotRetrieved = await transport.sendQuery<WorkingContextSnapshot>({
      query: "WORKING_CONTEXT_SNAPSHOT_GET",
      snapshotId: snap2.snapshotId,
      expectedProjectId: "proj-alpha"
    });
    expect(snapshotRetrieved.snapshotId).toBe(snap2.snapshotId);
    expect(snapshotRetrieved.workingVersion).toBe(2);
  });

  it("exposes narrative_current tool separating ACCEPTED BASELINE from WORKING COPY / NON_AUTHORITY", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-narrative-current-"));
    const runtime = await createRuntime({ dataDir });

    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    // 1. Put uncommitted author draft for Design
    const designSnapshot = runtime.workingContextService.putSnapshot({
      projectId: "proj-alpha",
      branchId: "main",
      surface: "DESIGN",
      focusedObjectType: "CHARACTER",
      focusedObjectId: "char-elena",
      baseRevisions: {
        canonRevisionId: null,
        designRevisionId: null,
        planRevisionId: null,
        sourceRevisionId: null
      },
      structuredState: {
        characterName: "Elena Vane",
        traits: ["Cartographer", "Memory-bound"],
        uncommittedNotes: "Has secret map hidden in coat lining"
      },
      summary: "Drafting Elena Vane"
    });

    // 2. Obtain tools with context provider
    const tools = createNarrativeTools(runtime.kernel, {
      getWorkingContextSnapshot: (projectId, branchId, surface) =>
        runtime.workingContextService.getCurrentSnapshot(projectId, branchId, surface as any),
      getTaskBinding: (): NarrativeTaskBinding => ({
        taskId: "task-w5-l02-current",
        projectId: "proj-alpha",
        branchId: "main",
        mode: "DISCUSSION",
        role: "ARCHITECT",
        input: { snapshotIds: [designSnapshot.snapshotId], primarySnapshotId: designSnapshot.snapshotId },
        baseRevisions: designSnapshot.baseRevisions,
        visibility: {
          contextProfile: "ARCHITECT",
          narrativeBoundary: { kind: "PLAN_HEAD" },
          allowAuthorOnlySecrets: false,
          allowedSourceKinds: ["WORKING_CONTEXT"]
        },
        createdAt: Date.now()
      }),
      getBoundWorkingContextSnapshot: () => runtime.workingContextService.getSnapshot(designSnapshot.snapshotId)
    });

    const narrativeCurrent = tools.get("narrative_current");
    expect(narrativeCurrent).toBeDefined();

    const result = await narrativeCurrent!.execute({
      projectId: "proj-alpha",
      branchId: "main",
      surface: "DESIGN"
    });

    // Verify invariant: Working Copy is labeled as NON_AUTHORITY and distinct from Accepted Baseline
    expect(result._notice).toContain("WORKING COPY / NON_AUTHORITY");
    expect(result.acceptedBaseline).toBeDefined();
    expect(result.workingCopy).toBeDefined();
    expect(result.workingCopy.focusedObjectId).toBe("char-elena");
    expect(result.workingCopy.structuredState.characterName).toBe("Elena Vane");
    expect(result.workingCopy.structuredState.uncommittedNotes).toContain("secret map");
  });

  it("enforces stale protection on artifacts and guarantees non-authoritative apply semantics", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w5-l02-artifact-bridge-"));
    const runtime = await createRuntime({ dataDir });
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true });
    const baseUrl = await server.start();

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const transport = new HttpStudioTransport({ baseUrl });

    // 1. Create a Pi session
    const session = await transport.sendCommand<any>({
      command: "PI_SESSION_CREATE",
      projectId: "proj-gamma",
      branchId: "main",
      title: "Manuscript Polishing",
      defaultRole: "WRITER"
    });

    // 2. Publish initial working draft snapshot (version 1)
    const snap1 = await transport.sendCommand<WorkingContextSnapshot>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-gamma",
        branchId: "main",
        surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER",
        focusedObjectId: "ch-01",
        baseRevisions: {
          canonRevisionId: null,
          designRevisionId: null,
          planRevisionId: null,
          sourceRevisionId: null
        },
        structuredState: {
          content: "The rain pounded on the cobbles of the lower quarter."
        },
        summary: "Opening paragraph draft"
      }
    });
    expect(snap1.workingVersion).toBe(1);

    // 3. Pi generates a WORKING_DRAFT_CANDIDATE artifact based on workingVersion: 1
    const artifact1 = await transport.sendCommand<NarrativeArtifact>({
      command: "ARTIFACT_CREATE",
      artifact: {
        sessionId: session.sessionId,
        kind: "WORKING_DRAFT_CANDIDATE",
        title: "Polished Opening Paragraph",
        baseSnapshotId: snap1.snapshotId,
        baseWorkingVersion: 1,
        baseRevisions: snap1.baseRevisions,
        payload: {
          content: "Torrential rain lashed the slick cobblestones of the lower harbor quarter."
        }
      }
    });
    expect(artifact1.state).toBe("OPEN");
    expect(artifact1.baseWorkingVersion).toBe(1);

    // 4. In the meantime, the author types newer edits in Studio (workingVersion bumped to 2)
    const snap2 = await transport.sendCommand<WorkingContextSnapshot>({
      command: "WORKING_CONTEXT_SNAPSHOT_PUT",
      snapshot: {
        projectId: "proj-gamma",
        branchId: "main",
        surface: "MANUSCRIPT",
        focusedObjectType: "CHAPTER",
        focusedObjectId: "ch-01",
        baseRevisions: snap1.baseRevisions,
        structuredState: {
          content: "The midnight rain pounded relentlessly on the cobbles, muffling footsteps."
        },
        summary: "Author added muffling footsteps detail"
      }
    });
    expect(snap2.workingVersion).toBe(2);

    // 5. Attempt to apply artifact1 (which was based on version 1)
    // Stale protection MUST block silent apply!
    await expect(transport.sendCommand({
      command: "ARTIFACT_PREPARE_APPLY",
      artifactId: artifact1.artifactId
    })).rejects.toThrow("STALE_ARTIFACT");

    // Check artifact state was updated to STALE
    const artifact1After = await transport.sendQuery<NarrativeArtifact>({
      query: "ARTIFACT_GET",
      artifactId: artifact1.artifactId
    });
    expect(artifact1After.state).toBe("STALE");

    // 6. Client-side ArtifactApplyService also rejects stale artifact
    const clientApplyService = new ArtifactApplyService();
    let localManuscriptDraft = "The midnight rain pounded relentlessly on the cobbles, muffling footsteps.";
    const clientResult = clientApplyService.apply(artifact1, {
      currentWorkingVersion: 2,
      applyToManuscript: (newContent) => {
        localManuscriptDraft = newContent;
      }
    });
    expect(clientResult.success).toBe(false);
    expect(clientResult.isStale).toBe(true);
    // Draft was NOT overwritten
    expect(localManuscriptDraft).toContain("muffling footsteps");

    // 7. Author requests fresh proposal or rebase; Pi generates artifact2 based on workingVersion: 2
    const artifact2 = await transport.sendCommand<NarrativeArtifact>({
      command: "ARTIFACT_CREATE",
      artifact: {
        sessionId: session.sessionId,
        kind: "WORKING_DRAFT_CANDIDATE",
        title: "Rebased Polished Opening",
        baseSnapshotId: snap2.snapshotId,
        baseWorkingVersion: 2,
        baseRevisions: snap2.baseRevisions,
        payload: {
          content: "Torrential midnight rain lashed the slick cobblestones, thoroughly muffling the scout's footsteps."
        }
      }
    });

    // 8. Apply fresh artifact2
    await expect(transport.sendCommand({
      command: "ARTIFACT_PREPARE_APPLY",
      artifactId: artifact2.artifactId,
      selectedChanges: { "unknown:key": true }
    })).rejects.toThrow("UNKNOWN_SELECTION");
    await expect(transport.sendCommand({
      command: "ARTIFACT_PREPARE_APPLY",
      artifactId: artifact2.artifactId,
      selectedChanges: { content: false }
    })).rejects.toThrow("EMPTY_SELECTION");
    const preparation = await transport.sendCommand<ArtifactApplyPreparation>({
      command: "ARTIFACT_PREPARE_APPLY",
      artifactId: artifact2.artifactId
    });

    const preparedAttempt = await transport.sendQuery<any>({
      query: "ARTIFACT_APPLY_ATTEMPT_GET",
      applyId: preparation.applyId
    });
    expect(preparedAttempt.state).toBe("PREPARED");
    expect(preparedAttempt.receiptId).toBeNull();
    expect(preparedAttempt.preparation.targetObjectType).toBe("CHAPTER");

    expect(preparation.appliedPayload.content).toContain("scout's footsteps");
    await expect(transport.sendCommand({
      command: "ARTIFACT_ACK_APPLY",
      applyId: preparation.applyId,
      receiptId: "forged-receipt",
      resultSnapshotId: "missing-result",
      resultWorkingVersion: 3,
      resultContentHash: "forged-hash"
    })).rejects.toThrow("APPLY_RESULT_MISSING");
    await expect(transport.sendCommand({
      command: "ARTIFACT_ACK_APPLY",
      applyId: preparation.applyId,
      receiptId: "receipt-not-yet-issued",
      resultSnapshotId: "fabricated-result",
      resultWorkingVersion: 3,
      resultContentHash: "fabricated-hash"
    })).rejects.toThrow("APPLY_RESULT_MISSING");
    const receipt = await transport.sendCommand<{
      receiptId: string; resultSnapshotId: string; resultWorkingVersion: number; resultContentHash: string
    }>({
      command: "ARTIFACT_SAVE_APPLY_RESULT",
      applyId: preparation.applyId,
      expectedWorkingVersion: preparation.expectedWorkingVersion,
      resultDTO: {
        content: "Torrential midnight rain lashed the slick cobblestones, thoroughly muffling the scout's footsteps."
      }
    });
    const repeatedSave = await transport.sendCommand<typeof receipt>({
      command: "ARTIFACT_SAVE_APPLY_RESULT",
      applyId: preparation.applyId,
      expectedWorkingVersion: preparation.expectedWorkingVersion,
      resultDTO: {
        content: "Torrential midnight rain lashed the slick cobblestones, thoroughly muffling the scout's footsteps."
      }
    });
    expect(repeatedSave).toEqual(receipt);
    await expect(transport.sendCommand({
      command: "ARTIFACT_FAIL_APPLY", applyId: preparation.applyId, message: "lost response"
    })).rejects.toThrow("APPLY_RESULT_DURABLE");
    await expect(transport.sendCommand({
      command: "ARTIFACT_ACK_APPLY",
      applyId: preparation.applyId,
      receiptId: receipt.receiptId,
      resultSnapshotId: "fabricated-result"
    })).rejects.toThrow("APPLY_RECEIPT_MISMATCH");
    const appliedArtifact = await transport.sendCommand({
      command: "ARTIFACT_ACK_APPLY",
      applyId: preparation.applyId,
      receiptId: receipt.receiptId,
      resultSnapshotId: receipt.resultSnapshotId,
      resultWorkingVersion: receipt.resultWorkingVersion,
      resultContentHash: receipt.resultContentHash
    });

    const appliedAttempt = await transport.sendQuery<any>({
      query: "ARTIFACT_APPLY_ATTEMPT_GET",
      applyId: preparation.applyId
    });
    expect(appliedAttempt.state).toBe("APPLIED");
    expect(appliedAttempt.resultSnapshotId).toBe(receipt.resultSnapshotId);
    const repeatedAck = await transport.sendCommand({
      command: "ARTIFACT_ACK_APPLY",
      applyId: preparation.applyId,
      receiptId: receipt.receiptId,
      resultSnapshotId: receipt.resultSnapshotId,
      resultWorkingVersion: receipt.resultWorkingVersion,
      resultContentHash: receipt.resultContentHash
    });
    expect(repeatedAck.state).toBe("APPLIED");

    const artifact2After = await transport.sendQuery<NarrativeArtifact>({
      query: "ARTIFACT_GET",
      artifactId: artifact2.artifactId
    });
    expect(appliedArtifact.state).toBe("APPLIED");
    expect(artifact2After.state).toBe("APPLIED");

    // Client-side apply updates local working copy
    const clientFreshResult = clientApplyService.apply(artifact2, {
      currentWorkingVersion: 2,
      applyToManuscript: (newContent) => {
        localManuscriptDraft = newContent;
      }
    });
    expect(clientFreshResult.success).toBe(true);
    expect(localManuscriptDraft).toContain("scout's footsteps");

    // 9. AUTHORITY INVARIANT CHECK:
    // Applying an artifact must NEVER commit to Kernel Authority!
    // No accepted source, design, plan, or canon revision was created by the apply operation.
    const acceptedPlan = runtime.kernel.plan?.getCurrentAcceptedPlanRevision({
      projectId: "proj-gamma",
      branchId: "main"
    });
    expect(acceptedPlan).toBeFalsy();

    const acceptedDesign = runtime.kernel.design?.getCurrentAcceptedDesignRevision({
      projectId: "proj-gamma",
      branchId: "main"
    });
    expect(acceptedDesign).toBeFalsy();

    // 10. Explicit author save creates normal authority revision later
    await transport.sendCommand({
      command: "PROJECT_REGISTER",
      projectId: "proj-gamma",
      name: "Gamma Project"
    });
    await transport.sendCommand({
      command: "BRANCH_REGISTER",
      projectId: "proj-gamma",
      branchId: "main",
      name: "main",
      isDefault: true
    });
    await transport.sendCommand({
      command: "CHAPTER_REGISTER",
      scope: { projectId: "proj-gamma", branchId: "main", chapterId: "ch-01" },
      title: "Chapter 1",
      narrativeOrder: 1
    });

    // Save draft via standard DRAFT_SAVE command
    const savedDraft = await transport.sendCommand<any>({
      command: "DRAFT_SAVE",
      scope: { projectId: "proj-gamma", branchId: "main", chapterId: "ch-01" },
      title: "Chapter 1",
      content: localManuscriptDraft,
      expectedDraftVersion: 0
    });
    expect(savedDraft.content).toBe(localManuscriptDraft);

    // 11. Artifact Dismissal lifecycle
    const artifactToDismiss = await transport.sendCommand<NarrativeArtifact>({
      command: "ARTIFACT_CREATE",
      artifact: {
        sessionId: session.sessionId,
        kind: "RESEARCH_ARTIFACT",
        title: "Discarded research note",
        baseRevisions: snap2.baseRevisions,
        payload: { note: "Historical maritime laws" }
      }
    });

    const dismissed = await transport.sendCommand<NarrativeArtifact>({
      command: "ARTIFACT_STATE_UPDATE",
      artifactId: artifactToDismiss.artifactId,
      state: "DISMISSED"
    });
    expect(dismissed.state).toBe("DISMISSED");

    const dismissedList = await transport.sendQuery<NarrativeArtifact[]>({
      query: "ARTIFACT_LIST",
      sessionId: session.sessionId,
      state: "DISMISSED"
    });
    expect(dismissedList.some((a) => a.artifactId === artifactToDismiss.artifactId)).toBe(true);
  });
});
