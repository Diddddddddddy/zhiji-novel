import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import type {
  Actor,
  AuthorReviewItem,
  NarrativeScope,
  ProjectBranch
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

const authorActor: Actor = { kind: "user", id: "author-kelvin" };
const agentActor: Actor = { kind: "agent", id: "agent-assistant" };

describe("Phase P7.2: Retcon & Non-Destructive Restoration Workflow", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("P7.2: Retcon proposal review, atomic activation, context invalidation, and non-destructive forward restoration", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p7-retcon-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });
    const server = new RuntimeHttpServer({
      runtime,
      host: "127.0.0.1",
      port: 0,
      allowUnauthenticatedRequests: true
    });
    const baseUrl = await server.start();
    const transport = new HttpStudioTransport({ baseUrl });

    cleanups.push(async () => {
      await server.stop();
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const projectBranch: ProjectBranch = {
      projectId: "proj-retcon-restore",
      branchId: "main"
    };
    const scopeCh1: NarrativeScope = {
      ...projectBranch,
      chapterId: "1"
    };
    const scopeCh2: NarrativeScope = {
      ...projectBranch,
      chapterId: "2"
    };

    // Step 1: Register chapter catalog and entities
    runtime.kernel.registerChapterOrder({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      chapterId: "1",
      narrativeOrder: 1,
      title: "Chapter 1: The Departure",
      createdAt: Date.now()
    });
    runtime.kernel.registerChapterOrder({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      chapterId: "2",
      narrativeOrder: 2,
      title: "Chapter 2: The Stronghold",
      createdAt: Date.now()
    });

    runtime.kernel.createEntity({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      id: "ent-alice",
      type: "Character",
      displayName: "爱丽丝",
      actor: authorActor,
      operationId: "seed-alice",
      origin: { source: "test" }
    });
    runtime.kernel.createEntity({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      id: "ent-bob",
      type: "Character",
      displayName: "李四",
      actor: authorActor,
      operationId: "seed-bob",
      origin: { source: "test" }
    });
    runtime.kernel.createEntity({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      id: "ent-sword",
      type: "Item",
      displayName: "青龙剑",
      actor: authorActor,
      operationId: "seed-sword",
      origin: { source: "test" }
    });
    runtime.kernel.createEntity({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      id: "ent-temple",
      type: "Location",
      displayName: "少林寺",
      actor: authorActor,
      operationId: "seed-temple",
      origin: { source: "test" }
    });
    runtime.kernel.createEntity({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      id: "ent-fortress",
      type: "Location",
      displayName: "黑风寨",
      actor: authorActor,
      operationId: "seed-fortress",
      origin: { source: "test" }
    });

    // Step 2: Establish Chapter 1 (Alice arrives at Temple, transfers sword to Bob) -> Rev 1
    runtime.kernel.createWorkingDraft({
      ...scopeCh1,
      title: "Chapter 1: The Departure",
      content: "爱丽丝来到了少林寺。\n\n爱丽丝把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      actor: authorActor,
      operationId: "draft-ch1-v1"
    });
    const sub1 = runtime.kernel.submitSourceRevision({ ...scopeCh1, actor: authorActor, operationId: "sub-ch1-v1" });
    const acc1 = runtime.kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: authorActor, operationId: "acc-ch1-v1" });
    const prop1 = await runtime.kernel.compileFormal({ sourceRevisionId: acc1.id, actor: authorActor, operationId: "comp-ch1-v1" });
    const rev1 = runtime.kernel.activateProposal({ proposalId: prop1.id, actor: authorActor, operationId: "act-ch1-v1" });
    await runtime.derivedWorker.drainPending(projectBranch);

    expect(rev1.revisionNumber).toBe(1);

    // Step 3: Establish Chapter 2 (Alice arrives at Fortress) -> Rev 2
    runtime.kernel.createWorkingDraft({
      ...scopeCh2,
      title: "Chapter 2: The Stronghold",
      content: "爱丽丝来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: authorActor,
      operationId: "draft-ch2-v1"
    });
    const sub2 = runtime.kernel.submitSourceRevision({ ...scopeCh2, actor: authorActor, operationId: "sub-ch2-v1" });
    const acc2 = runtime.kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: authorActor, operationId: "acc-ch2-v1" });
    const prop2 = await runtime.kernel.compileFormal({ sourceRevisionId: acc2.id, actor: authorActor, operationId: "comp-ch2-v1" });
    const rev2 = runtime.kernel.activateProposal({ proposalId: prop2.id, actor: authorActor, operationId: "act-ch2-v1" });
    await runtime.derivedWorker.drainPending(projectBranch);

    expect(rev2.revisionNumber).toBe(2);

    // Check Chapter 2 context compiled at rev 2
    const ctxAct1Rev2 = runtime.kernel.contextCompiler.compile({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      canonRevisionId: rev2.id,
      boundaryChapterId: "2",
      profile: "WRITER"
    });
    expect(ctxAct1Rev2.items.some((i) => i.summary.includes("ItemOwnershipTransferred") || i.detail.includes("ent-sword"))).toBe(true);
    expect(ctxAct1Rev2.items.some((i) => i.detail.includes("ent-fortress"))).toBe(true);

    // Step 4: RETCON Chapter 1: Alice never gave sword to Bob
    const draftCh1 = runtime.kernel.getWorkingDraft(scopeCh1)!;
    runtime.kernel.updateWorkingDraft({
      ...scopeCh1,
      title: "Chapter 1: The Departure (Retconned)",
      content: "爱丽丝来到了少林寺。", // Sword transfer removed!
      authoringState: "COMPLETED",
      expectedDraftVersion: draftCh1.draftVersion,
      actor: authorActor,
      operationId: "draft-ch1-retcon"
    });
    const subRetcon = runtime.kernel.submitSourceRevision({ ...scopeCh1, actor: authorActor, operationId: "sub-ch1-retcon" });
    const accRetcon = runtime.kernel.acceptSourceRevision({ sourceRevisionId: subRetcon.id, actor: authorActor, operationId: "acc-ch1-retcon" });
    const propRetcon = await runtime.kernel.compileFormal({ sourceRevisionId: accRetcon.id, actor: authorActor, operationId: "comp-ch1-retcon" });
    const previewImpact = runtime.kernel.previewImpact(propRetcon);

    // Step 5: Register Retcon Review Item
    runtime.reviewService.registerReviewItem({
      id: "rev-retcon-ch1",
      type: "RETCON_PROPOSAL",
      targetId: propRetcon.id,
      scope: scopeCh1,
      baseRevisionId: rev2.id,
      sourceActor: agentActor,
      sourceRole: "CRITIC",
      title: "Retcon Proposal: Alice kept the sword in Chapter 1",
      semanticSummary: "Purges sword transfer to Bob from Chapter 1 canon events",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {
        baseNarrativeRevisionId: rev2.id,
        initiatingSourceRevisionId: accRetcon.id,
        targetScope: "1",
        previewImpactReportId: previewImpact.id,
        rationale: "Alice kept the sword in Chapter 1"
      },
      status: "PENDING",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // Step 6: Verify Agent cannot accept retcon review item
    const agentSession = runtime.sessionManager.createSession(agentActor);
    const agentTransport = new HttpStudioTransport({ baseUrl, sessionId: agentSession.sessionId });
    await expect(
      agentTransport.sendCommand({
        command: "REVIEW_ACCEPT",
        itemId: "rev-retcon-ch1",
        decisionOperationId: "agent-illegal-accept-retcon"
      })
    ).rejects.toThrow();

    // Step 7: Author accepts retcon review item via Studio transport
    const acceptRetconRes = await transport.invoke<{ authorityResultId: string }>("acceptReviewItem", {
      itemId: "rev-retcon-ch1",
      actor: authorActor,
      operationId: "dec-accept-retcon-ch1"
    });
    expect(acceptRetconRes.authorityResultId).toBeDefined();

    // Verify RetconDecision was created in Kernel
    const retconDecision = runtime.kernel.getRetconDecision(acceptRetconRes.authorityResultId);
    expect(retconDecision).toBeDefined();
    expect(retconDecision?.baseNarrativeRevisionId).toBe(rev2.id);

    // Step 8: Activate Retcon Proposal with formal retconDecisionId binding -> Rev 3
    const rev3 = runtime.kernel.activateProposal({
      proposalId: propRetcon.id,
      retconDecisionId: retconDecision!.id,
      actor: authorActor,
      operationId: "act-ch1-retcon"
    });
    await runtime.derivedWorker.drainPending(projectBranch);

    expect(rev3.revisionNumber).toBe(3);
    const updatedRetcon = runtime.kernel.getRetconDecision(retconDecision!.id);
    expect(updatedRetcon?.resultingNarrativeRevisionId).toBe(rev3.id);

    // Step 9: Invariant Verification: Context compiler for Chapter 2 at Rev 3 has purged the sword transfer
    const ctxAct1Rev3 = runtime.kernel.contextCompiler.compile({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      canonRevisionId: rev3.id,
      boundaryChapterId: "2",
      profile: "WRITER"
    });
    expect(ctxAct1Rev3.items.some((i) => i.summary.includes("ItemOwnershipTransferred") || i.detail.includes("ent-sword"))).toBe(false);
    expect(ctxAct1Rev3.items.some((i) => i.detail.includes("ent-fortress"))).toBe(true);

    // Historical rev 1 context remains immutable
    const ctxHistRev1 = runtime.kernel.contextCompiler.compile({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      canonRevisionId: rev1.id,
      boundaryChapterId: "1",
      profile: "WRITER"
    });
    expect(ctxHistRev1.items.some((i) => i.summary.includes("ItemOwnershipTransferred") || i.detail.includes("ent-sword"))).toBe(true);

    // Step 10: Non-Destructive Restoration Workflow
    // Restore sword transfer by compiling restored Chapter 1 text -> Rev 4
    const draftCh1Rev3 = runtime.kernel.getWorkingDraft(scopeCh1)!;
    runtime.kernel.updateWorkingDraft({
      ...scopeCh1,
      title: "Chapter 1: The Departure (Restored)",
      content: "爱丽丝来到了少林寺。\n\n爱丽丝把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      expectedDraftVersion: draftCh1Rev3.draftVersion,
      actor: authorActor,
      operationId: "draft-ch1-restore"
    });
    const subRestore = runtime.kernel.submitSourceRevision({ ...scopeCh1, actor: authorActor, operationId: "sub-ch1-restore" });
    const accRestore = runtime.kernel.acceptSourceRevision({ sourceRevisionId: subRestore.id, actor: authorActor, operationId: "acc-ch1-restore" });
    const propRestore = await runtime.kernel.compileFormal({ sourceRevisionId: accRestore.id, actor: authorActor, operationId: "comp-ch1-restore" });

    // Register RESTORATION Review Item
    runtime.reviewService.registerReviewItem({
      id: "rev-restore-ch1",
      type: "RESTORATION",
      targetId: rev2.id,
      scope: scopeCh1,
      baseRevisionId: rev3.id,
      sourceActor: authorActor,
      sourceRole: "AUTHOR",
      title: "Restoration: Restore sword transfer from Revision 2",
      semanticSummary: "Restores sword transfer from past revision 2 into new forward revision",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {
        restoreFromRevisionId: rev2.id,
        currentRevisionId: rev3.id,
        newSourceRevisionId: accRestore.id,
        rationale: "Restore sword transfer to Bob"
      },
      status: "PENDING",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // Author accepts restoration review item
    const acceptRestoreRes = await transport.invoke<{ authorityResultId: string }>("acceptReviewItem", {
      itemId: "rev-restore-ch1",
      actor: authorActor,
      operationId: "dec-accept-restore-ch1"
    });
    expect(acceptRestoreRes.authorityResultId).toBeDefined();

    const restorationDecision = runtime.kernel.getRestorationDecision(acceptRestoreRes.authorityResultId);
    expect(restorationDecision).toBeDefined();
    expect(restorationDecision?.restoreFromRevisionId).toBe(rev2.id);

    // Step 11: Activate Restoration -> Rev 4
    const rev4 = runtime.kernel.activateProposal({
      proposalId: propRestore.id,
      restorationDecisionId: restorationDecision!.id,
      actor: authorActor,
      operationId: "act-ch1-restore"
    });
    await runtime.derivedWorker.drainPending(projectBranch);

    // Invariant: Rev 4 is a forward revision; revisions 1, 2, 3 were never deleted
    expect(rev4.revisionNumber).toBe(4);
    const updatedRestore = runtime.kernel.getRestorationDecision(restorationDecision!.id);
    expect(updatedRestore?.resultingNarrativeRevisionId).toBe(rev4.id);

    // Chapter 2 context compiled at rev 4 has sword transfer restored
    const ctxAct1Rev4 = runtime.kernel.contextCompiler.compile({
      projectId: projectBranch.projectId,
      branchId: projectBranch.branchId,
      canonRevisionId: rev4.id,
      boundaryChapterId: "2",
      profile: "WRITER"
    });
    expect(ctxAct1Rev4.items.some((i) => i.summary.includes("ItemOwnershipTransferred") || i.detail.includes("ent-sword"))).toBe(true);
    expect(ctxAct1Rev4.items.some((i) => i.detail.includes("ent-fortress"))).toBe(true);

    // Invariant: Verify complete revision history via Studio transport
    const history = await transport.invoke<any[]>("getRevisionHistory", projectBranch);
    const canonRevs = history.filter((h) => h.revisionType === "CANON");
    expect(canonRevs.length).toBe(4);
    expect(canonRevs.map((r) => r.revisionNumber)).toEqual([4, 3, 2, 1]);
  }, 60000);
});
