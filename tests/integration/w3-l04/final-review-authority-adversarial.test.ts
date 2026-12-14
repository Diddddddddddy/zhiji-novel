import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NarrativeKernel } from "@narrative-os/kernel";
import { SqliteNarrativeStore, SqliteOperationStore } from "@narrative-os/storage-sqlite";
import type { Actor, AuthorReviewItem } from "@narrative-os/contracts";
import { OperationManager } from "@narrative-os/agent-adapter";
import { createStudioServiceClient } from "@narrative-os/studio";

const scope = { projectId: "w3-final-review", branchId: "main" };
const author: Actor = { kind: "user", id: "author-final-audit" };
const agent: Actor = { kind: "agent", id: "agent-final-audit" };

describe("W3-L04 final review and authority adversarial review", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setup() {
    const directory = await mkdtemp(join(tmpdir(), "narrative-w3-final-review-"));
    const dbPath = join(directory, "narrative.db");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    const db = new DatabaseSync(dbPath);
    const manager = new OperationManager({
      store: new SqliteOperationStore(db),
      kernel
    });
    const client = createStudioServiceClient({ kernel, operationManager: manager });
    cleanups.push(async () => {
      kernel.close();
      db.close();
      await rm(directory, { recursive: true, force: true });
    });
    return { kernel, manager, client };
  }

  it("links an accepted review decision back to the durable operation lifecycle", async () => {
    const { kernel, manager, client } = await setup();
    const { proposal } = kernel.design.proposeDesignChange({
      ...scope,
      baseRevisionId: null,
      changeSet: { baseRevisionId: null, added: [], updated: [], removed: [] },
      actor: agent,
      operationId: "agent-design-proposal"
    });
    manager.createOperation({
      operationId: "agent-design-proposal",
      ...scope,
      taskType: "design_proposal",
      role: "ARCHITECT",
      actor: agent,
      taskDescription: "Propose design",
      revisionBinding: {
        ...scope,
        canonRevisionId: null,
        designRevisionId: null,
        planRevisionId: null,
        sourceRevisionId: null
      },
      idempotencyKey: "agent-design-proposal"
    });
    await manager.startOperation("agent-design-proposal");
    await manager.setWaitingForReview("agent-design-proposal");

    const item: AuthorReviewItem = {
      id: "review-design-proposal",
      type: "DESIGN_PROPOSAL",
      operationId: "agent-design-proposal",
      sourceActor: agent,
      sourceRole: "ARCHITECT",
      scope,
      baseRevisionId: null,
      title: "Design proposal",
      semanticSummary: "Empty proposal for lifecycle audit",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: { proposalId: proposal.id },
      createdAt: Date.now()
    };
    client.addReviewItem(item);
    await client.acceptReviewItem({
      itemId: item.id,
      actor: author,
      operationId: "author-accept-design"
    });

    expect(manager.getOperation("agent-design-proposal")?.status).not.toBe("WAITING_FOR_REVIEW");
  });

  it("routes Retcon proposal acceptance through the formal Kernel Retcon authority path", async () => {
    const { kernel, client } = await setup();
    const chapterScope = { ...scope, chapterId: "chapter-1" };
    const draft = kernel.createWorkingDraft({
      ...chapterScope,
      title: "Retcon source",
      content: "The original event happened.",
      actor: author,
      operationId: "retcon-review-draft"
    });
    const source = kernel.submitSourceRevision({
      ...chapterScope,
      actor: author,
      operationId: "retcon-review-submit",
      draftVersion: draft.draftVersion
    });
    const acceptedSource = kernel.acceptSourceRevision({
      sourceRevisionId: source.id,
      actor: author,
      operationId: "retcon-review-accept-source"
    });
    const proposal = await kernel.compileFormal({
      sourceRevisionId: acceptedSource.id,
      actor: author,
      operationId: "retcon-review-compile"
    });
    const active = kernel.activateProposal({
      proposalId: proposal.id,
      actor: author,
      operationId: "retcon-review-activate"
    });
    const createRetconDecision = vi.spyOn(kernel, "createRetconDecision");
    const item: AuthorReviewItem = {
      id: "review-retcon-proposal",
      type: "RETCON_PROPOSAL",
      operationId: "agent-retcon-proposal",
      sourceActor: agent,
      sourceRole: "REVISION_ANALYST",
      scope: chapterScope,
      baseRevisionId: active.id,
      title: "Retcon proposal",
      semanticSummary: "Retcon must enter the formal authority path",
      isBlocking: false,
      availableActions: ["ACCEPT", "REJECT"],
      payload: {
        baseNarrativeRevisionId: active.id,
        targetScope: chapterScope.chapterId,
        rationale: "The author confirmed the historical correction.",
        initiatingSourceRevisionId: acceptedSource.id
      },
      createdAt: Date.now()
    };
    client.addReviewItem(item);
    await client.acceptReviewItem({
      itemId: item.id,
      actor: author,
      operationId: "author-confirm-retcon"
    });

    expect(createRetconDecision).toHaveBeenCalledOnce();
  });
});
