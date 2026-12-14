import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { createRuntime, RuntimeHttpServer } from "@narrative-os/runtime";
import { HttpStudioTransport } from "@narrative-os/studio";
import type { Actor, ProjectBranch, AuthorReviewItem } from "@narrative-os/contracts";

const authorActor: Actor = { kind: "user", id: "author-kelvin" };
const agentActor: Actor = { kind: "agent", id: "agent-writer" };

describe("Phase P7.1: Review Persistence, Durable Commands & Crash Recovery", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("P7.1: Human author enforcement, durable commands, and query via Bridge", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p7-review-"));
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

    const scope: ProjectBranch = {
      projectId: "proj-rev-1",
      branchId: "main"
    };

    // 1. Propose a Design change in Kernel
    const { proposal: designProposal } = runtime.kernel.design.proposeDesignChange({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "char-1",
            name: "Lin Sen",
            domain: "CHARACTER",
            content: { role: "Wallfacer successor" }
          }
        ],
        updated: [],
        removed: []
      },
      actor: agentActor,
      operationId: "op-design-1"
    });

    // 2. Register review item in ReviewStore
    runtime.reviewService.registerReviewItem({
      id: "rev-item-1",
      type: "DESIGN_PROPOSAL",
      targetId: designProposal.id,
      scope,
      baseRevisionId: null,
      operationId: "op-design-1",
      sourceActor: agentActor,
      sourceRole: "ARCHITECT",
      title: "Review Character Lin Sen",
      semanticSummary: "Proposes Lin Sen character design artifact",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: { proposalId: designProposal.id },
      status: "PENDING",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // 3. Query review items via Transport
    const items = await transport.invoke<AuthorReviewItem[]>("listReviewItems", scope);
    expect(items.length).toBe(1);
    expect(items[0]!.id).toBe("rev-item-1");
    expect(items[0]!.type).toBe("DESIGN_PROPOSAL");

    // 4. Agent cannot accept review item
    const agentSession = runtime.sessionManager.createSession(agentActor, ["http://127.0.0.1"]);
    const agentTransport = new HttpStudioTransport({ baseUrl, sessionId: agentSession.sessionId });
    await expect(
      agentTransport.sendCommand({
        command: "REVIEW_ACCEPT",
        itemId: "rev-item-1",
        decisionOperationId: "dec-agent-1"
      })
    ).rejects.toThrow();

    // 5. Author accepts review item
    await transport.invoke("acceptReviewItem", {
      itemId: "rev-item-1",
      actor: authorActor,
      operationId: "dec-author-1"
    });

    // 6. Verify Design Revision was formally accepted in Kernel
    const acceptedDesign = runtime.kernel.design.getCurrentAcceptedDesignRevision(scope);
    expect(acceptedDesign).toBeDefined();
    expect(acceptedDesign?.artifacts.length).toBe(1);
    expect(acceptedDesign?.artifacts[0]!.name).toBe("Lin Sen");

    // 7. Verify Review Item is no longer in pending inbox
    const pendingAfter = await transport.invoke<AuthorReviewItem[]>("listReviewItems", scope);
    expect(pendingAfter.length).toBe(0);

    // 8. Verify Decision is recorded with status FINALIZED
    const decision = runtime.reviewStore.getDecision("dec-author-1");
    expect(decision).toBeDefined();
    expect(decision?.status).toBe("FINALIZED");
    expect(decision?.authorityResultId).toBe(acceptedDesign?.id);
  });

  it("P7.1: Blocking findings barrier prevents acceptance until resolved", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p7-barrier-"));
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

    const scope: ProjectBranch = {
      projectId: "proj-barrier",
      branchId: "main"
    };

    // Register review item with a blocking finding
    runtime.reviewService.registerReviewItem({
      id: "rev-barrier-1",
      type: "CRITIC_FINDING",
      targetId: "prop-barrier-1",
      scope,
      baseRevisionId: null,
      sourceActor: agentActor,
      title: "Ambiguous Character Trait",
      semanticSummary: "Design has conflicting personality traits",
      isBlocking: true,
      findings: [
        {
          id: "find-1",
          category: "AMBIGUITY",
          severity: "BLOCKING",
          message: "Personality trait is ambiguous"
        }
      ],
      availableActions: ["ACCEPT", "REJECT", "REVISE"],
      payload: {},
      status: "PENDING",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // 1. Acceptance must fail because blocking finding is unresolved
    await expect(
      transport.invoke("acceptReviewItem", {
        itemId: "rev-barrier-1",
        actor: authorActor,
        operationId: "dec-barrier-1"
      })
    ).rejects.toThrow(/BLOCKING_FINDINGS_PRESENT/);

    // 2. Author resolves finding with clarification
    await transport.invoke("resolveFinding", {
      reviewItemId: "rev-barrier-1",
      findingId: "find-1",
      scope,
      operationId: "resolve-op-1",
      resolutionType: "AUTHOR_DECISION",
      actor: authorActor,
      note: "Lin Sen is stoic under pressure"
    });

    // 3. Now acceptance succeeds
    await transport.invoke("acceptReviewItem", {
      itemId: "rev-barrier-1",
      actor: authorActor,
      operationId: "dec-barrier-2"
    });

    const dec = runtime.reviewStore.getDecision("dec-barrier-2");
    expect(dec).toBeDefined();
    expect(dec?.status).toBe("FINALIZED");
  });

  it("P7.1 & P7.2: Crash recovery window - pre-crash APPLIED decision completes without duplicate revision", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p7-crash-"));
    const scope: ProjectBranch = {
      projectId: "proj-crash-recovery",
      branchId: "main"
    };

    let acceptedDesignRevisionId: string;

    // --- Session 1: Pre-crash state where authority write succeeded (status = APPLIED) ---
    {
      const runtime1 = await createRuntime({ dataDir, defaultActor: authorActor });

      const { proposal } = runtime1.kernel.design.proposeDesignChange({
        projectId: scope.projectId,
        branchId: scope.branchId,
        baseRevisionId: null,
        changeSet: {
          baseRevisionId: null,
          added: [
            {
              id: "loc-1",
              name: "Trident Station",
              domain: "LOCATION",
              content: { orbit: "Jupiter" }
            }
          ],
          updated: [],
          removed: []
        },
        actor: agentActor,
        operationId: "op-loc-1"
      });

      runtime1.reviewService.registerReviewItem({
        id: "rev-crash-1",
        type: "DESIGN_PROPOSAL",
        targetId: proposal.id,
        scope,
        baseRevisionId: null,
        sourceActor: agentActor,
        title: "Review Trident Station",
        semanticSummary: "Location design proposal",
        isBlocking: false,
        availableActions: ["ACCEPT", "REJECT"],
        payload: { proposalId: proposal.id },
        status: "PENDING",
        createdAt: Date.now(),
        updatedAt: Date.now()
      });

      // Simulate step 4 completed (Kernel accepted proposal), but crash happened before step 5 (finalization)
      const res = runtime1.kernel.design.acceptDesignProposal({
        proposalId: proposal.id,
        actor: authorActor,
        operationId: "dec-crash-op-1",
        expectedCurrentRevisionId: null
      });
      acceptedDesignRevisionId = res.id;

      // Decision is in APPLIED state
      runtime1.reviewStore.recordDecision({
        id: "dec-crash-op-1",
        reviewItemId: "rev-crash-1",
        actor: authorActor,
        action: "ACCEPT",
        status: "APPLIED",
        authorityResultId: acceptedDesignRevisionId,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });

      // "Crash": close without finalizing
      await runtime1.close();
    }

    // --- Session 2: Server reboot, retry acceptReviewItem ---
    {
      const runtime2 = await createRuntime({ dataDir, defaultActor: authorActor });
      cleanups.push(async () => {
        await runtime2.close();
        await rm(dataDir, { recursive: true, force: true });
      });

      // Verification: Authority revision already exists from Session 1
      const initialDesign = runtime2.kernel.design.getCurrentAcceptedDesignRevision(scope);
      expect(initialDesign?.id).toBe(acceptedDesignRevisionId);
      expect(initialDesign?.revisionNumber).toBe(1);

      // Re-invoking acceptReviewItem with the same decision ID recovers and finalizes without duplicate
      const recoveryResult = await runtime2.reviewService.acceptReviewItem({
        itemId: "rev-crash-1",
        actor: authorActor,
        decisionOperationId: "dec-crash-op-1"
      });

      expect(recoveryResult.status).toBe("FINALIZED");
      expect(recoveryResult.authorityResultId).toBe(acceptedDesignRevisionId);

      // Verify no duplicate revision was created! Still Revision #1
      const designAfterRecovery = runtime2.kernel.design.getCurrentAcceptedDesignRevision(scope);
      expect(designAfterRecovery?.id).toBe(acceptedDesignRevisionId);
      expect(designAfterRecovery?.revisionNumber).toBe(1);

      // Verify decision is now FINALIZED in store
      const dec = runtime2.reviewStore.getDecision("dec-crash-op-1");
      expect(dec?.status).toBe("FINALIZED");

      // Verify review item status is ACCEPTED
      const item = runtime2.reviewStore.getReviewItem("rev-crash-1");
      expect(item?.status).toBe("ACCEPTED");
    }
  });

  it("P7.1: Rejection updates decision and cancels/fails linked operation", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "narrative-p7-reject-"));
    const runtime = await createRuntime({ dataDir, defaultActor: authorActor });

    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope: ProjectBranch = {
      projectId: "proj-reject",
      branchId: "main"
    };

    // Create a durable operation in WAITING_FOR_REVIEW
    const binding = runtime.manager.revisionGuard.getCurrentBinding(scope);
    const op = runtime.manager.createOperation({
      operationId: "op-review-gated",
      projectId: scope.projectId,
      branchId: scope.branchId,
      taskType: "draft_chapter",
      role: "WRITER",
      actor: agentActor,
      taskDescription: "Drafting chapter 1",
      revisionBinding: binding,
      idempotencyKey: "op-review-gated"
    });
    await runtime.manager.startOperation(op.operationId);
    await runtime.manager.setWaitingForReview(op.operationId, { step: "review" });

    // Register review item linked to operation
    runtime.reviewService.registerReviewItem({
      id: "rev-reject-1",
      type: "REVISION_PROPOSAL",
      targetId: "prop-1",
      scope,
      baseRevisionId: null,
      operationId: op.operationId,
      sourceActor: agentActor,
      title: "Review chapter draft",
      semanticSummary: "Draft chapter 1 review",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {},
      status: "PENDING",
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // Author rejects
    const result = await runtime.reviewService.rejectReviewItem({
      itemId: "rev-reject-1",
      actor: authorActor,
      reason: "Needs more dramatic tension"
    });

    expect(result.status).toBe("REJECTED");

    // Operation should now be CANCELLED
    const opAfter = runtime.manager.getOperation(op.operationId);
    expect(opAfter?.status).toBe("CANCELLED");
    expect(opAfter?.failureReason).toBe("Needs more dramatic tension");

    // Item should be REJECTED
    const item = runtime.reviewStore.getReviewItem("rev-reject-1");
    expect(item?.status).toBe("REJECTED");
  });
});
