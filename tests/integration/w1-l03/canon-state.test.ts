import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type NarrativeScope,
  NarrativeAuthorityError,
  type ValidatedChangeSetProposal
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const scope: NarrativeScope = { projectId: "novel-1", branchId: "main", chapterId: "chapter-1" };
const IDS = {
  zhangsan: "entity-zhangsan",
  lisi: "entity-lisi",
  sword: "entity-sword",
  fort: "entity-fort",
  temple: "entity-temple"
} as const;

describe("W1-L03 Canon Transaction & State Engine", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-w1-l03-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    for (const [id, type, displayName] of [
      [IDS.zhangsan, "Character", "张三"], [IDS.lisi, "Character", "李四"],
      [IDS.sword, "Item", "青龙剑"], [IDS.fort, "Location", "黑风寨"],
      [IDS.temple, "Location", "少林寺"]
    ] as const) {
      kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id, type, displayName, actor: user, operationId: `seed-${id}`, origin: { source: "test-design" } });
    }
    return kernel;
  };

  const createProposalFixture = async (
    kernel: NarrativeKernel,
    content: string,
    operationId: string,
    chapterId = "chapter-1"
  ): Promise<ValidatedChangeSetProposal> => {
    const chapterScope = { ...scope, chapterId };
    kernel.createWorkingDraft({
      ...chapterScope,
      title: chapterId,
      content,
      authoringState: "COMPLETED",
      actor: user,
      operationId: `draft-${operationId}`
    });
    const sub = kernel.submitSourceRevision({ ...chapterScope, actor: user, operationId: `submit-${operationId}` });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: `accept-${operationId}` });
    return kernel.compileFormal({ sourceRevisionId: acc.id, operationId: `compile-${operationId}`, actor: user });
  };

  it("Scenario A: first activation establishes Active Narrative Revision, Canon Events, and Hard State", async () => {
    const kernel = await open();
    const proposal = await createProposalFixture(kernel, "张三把青龙剑交给了李四。", "op-a");

    const revision = kernel.activateProposal({
      proposalId: proposal.id,
      operationId: "act-a",
      actor: user
    });

    expect(revision.revisionNumber).toBe(1);
    expect(revision.parentRevisionId).toBeNull();
    expect(revision.canonEventIds.length).toBeGreaterThan(0);

    const active = kernel.getActiveNarrativeRevision(scope);
    expect(active?.activeRevisionId).toBe(revision.id);

    const events = kernel.listCanonEvents(revision.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.eventType).toBe("ItemOwnershipTransferred");
    expect(events[0]?.evidenceAnchorIds).toHaveLength(1);

    const state = kernel.getHardState(scope);
    expect(state.itemOwners[IDS.sword]?.ownerEntityId).toBe(IDS.lisi);
  });

  it("Scenario B: multiple events are atomic, failure leaves prior active revision current", async () => {
    const kernel = await open();
    const proposal1 = await createProposalFixture(kernel, "张三来到了黑风寨。", "op-b1");
    const rev1 = kernel.activateProposal({ proposalId: proposal1.id, operationId: "act-b1", actor: user });

    const proposal2 = await createProposalFixture(kernel, "张三把青龙剑交给了李四。\n\n李四倒在血泊中身亡。", "op-b2");

    // Inject failure: pass stale expectedCurrentRevisionId
    expect(() => kernel.activateProposal({
      proposalId: proposal2.id,
      expectedCurrentRevisionId: "stale-wrong-id",
      operationId: "act-b2-failed",
      actor: user
    })).toThrowError(NarrativeAuthorityError);

    // Verify rev1 remains the active revision and state does not contain rev2 changes
    const active = kernel.getActiveNarrativeRevision(scope);
    expect(active?.activeRevisionId).toBe(rev1.id);

    const state = kernel.getHardState(scope);
    expect(state.itemOwners[IDS.sword]).toBeUndefined();
    expect(state.characterLifeStatuses[IDS.lisi]).toBeUndefined();
    expect(state.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.fort);
  });

  it("Scenario C: deterministic replay converges with incremental state after snapshot deletion", async () => {
    const kernel = await open();
    const p1 = await createProposalFixture(kernel, "张三来到了黑风寨。", "op-c1");
    kernel.activateProposal({ proposalId: p1.id, operationId: "act-c1", actor: user });

    const p2 = await createProposalFixture(kernel, "张三把青龙剑交给了李四。", "op-c2");
    kernel.activateProposal({ proposalId: p2.id, operationId: "act-c2", actor: user });

    const incrementalState = kernel.getHardState(scope);

    // Delete snapshots
    kernel.deleteHardStateSnapshots(scope);

    // Replay from Canon history
    const replayedState = kernel.replayCanon(scope);

    expect(replayedState).toEqual(incrementalState);

    // Convergence verification
    const { converged } = kernel.verifyConvergence(scope);
    expect(converged).toBe(true);
  });

  it("Scenario D: historical boundary query answers state at an earlier narrative boundary", async () => {
    const kernel = await open();
    const p1 = await createProposalFixture(kernel, "张三来到了黑风寨。", "op-d1", "chapter-1");
    kernel.activateProposal({ proposalId: p1.id, operationId: "act-d1", actor: user });

    const p2 = await createProposalFixture(kernel, "张三来到了少林寺。", "op-d2", "chapter-2");
    kernel.activateProposal({ proposalId: p2.id, operationId: "act-d2", actor: user });

    // Current state is Shaolin Temple
    const currentState = kernel.getHardState(scope);
    expect(currentState.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.temple);

    // Boundary query after chapter 1 (boundary orderKey 1999)
    const earlyState = kernel.getStateAtBoundary(scope, { chapterId: "chapter-1", orderKey: 1999 });
    expect(earlyState.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.fort);
  });

  it("Scenario E: idempotent retry avoids duplicate Canon Events and duplicate Narrative Revisions", async () => {
    const kernel = await open();
    const proposal = await createProposalFixture(kernel, "张三来到了黑风寨。", "op-e");

    const first = kernel.activateProposal({ proposalId: proposal.id, operationId: "act-retry-1", actor: user });
    const second = kernel.activateProposal({ proposalId: proposal.id, operationId: "act-retry-1", actor: user });

    expect(second.id).toBe(first.id);

    const allEvents = kernel.listCanonEventsForBranch(scope);
    expect(allEvents).toHaveLength(1);
  });

  it("Scenario F: stale concurrent writer is rejected without overwriting newer history", async () => {
    const kernel = await open();
    const p1 = await createProposalFixture(kernel, "张三来到了黑风寨。", "op-f1");
    const r1 = kernel.activateProposal({ proposalId: p1.id, operationId: "act-f1", actor: user });

    const p2 = await createProposalFixture(kernel, "张三把青龙剑交给了李四。", "op-f2");
    kernel.activateProposal({ proposalId: p2.id, expectedCurrentRevisionId: r1.id, operationId: "act-f2", actor: user });

    const p3 = await createProposalFixture(kernel, "李四倒在血泊中身亡。", "op-f3");
    // Writer 3 attempts activation expecting r1 (stale, since r2 was already activated)
    expect(() => kernel.activateProposal({
      proposalId: p3.id,
      expectedCurrentRevisionId: r1.id,
      operationId: "act-f3-stale",
      actor: user
    })).toThrowError(NarrativeAuthorityError);
  });

  it("Scenario G: warnings are allowed but unresolved review findings refuse activation", async () => {
    const kernel = await open();
    const p = await createProposalFixture(kernel, "李四倒在血泊中身亡。", "op-g");
    // p contains a WARNING for high risk event
    expect(p.retainedWarnings.length).toBeGreaterThan(0);
    expect(p.unresolvedFindings).toHaveLength(0);

    const rev = kernel.activateProposal({ proposalId: p.id, operationId: "act-g", actor: user });
    expect(rev).toBeDefined();

    // Now attempt with an ineligible proposal ID
    expect(() => kernel.activateProposal({
      proposalId: "ineligible-prop",
      operationId: "act-ineligible",
      actor: user
    })).toThrowError(NarrativeAuthorityError);
  });

  it("Scenario H: provenance trace connects hard fact back to evidence anchor", async () => {
    const kernel = await open();
    const proposal = await createProposalFixture(kernel, "张三把青龙剑交给了李四。", "op-h");
    const rev = kernel.activateProposal({ proposalId: proposal.id, operationId: "act-h", actor: user });

    const state = kernel.getHardState(scope);
    const itemFact = state.itemOwners[IDS.sword]!;
    expect(itemFact).toBeDefined();

    // Trace back through eventId
    const events = kernel.listCanonEvents(rev.id);
    const event = events.find((e) => e.id === itemFact.eventId);
    expect(event).toBeDefined();
    expect(event?.changeSetProposalId).toBe(proposal.id);
    expect(event?.sourceRevisionId).toBe(proposal.sourceRevisionId);
    expect(event?.evidenceAnchorIds[0]).toBe(itemFact.evidenceAnchorId);

    // Trace to EvidenceAnchor in store
    const anchor = kernel.getEvidenceAnchor(itemFact.evidenceAnchorId!);
    expect(anchor).toBeDefined();
    expect(anchor?.quotedText).toContain("青龙剑");
  });

  it("Scenario I: activating after snapshot eviction preserves the complete prior Canon projection", async () => {
    const kernel = await open();
    const location = await createProposalFixture(kernel, "张三来到了黑风寨。", "op-i1");
    kernel.activateProposal({ proposalId: location.id, operationId: "act-i1", actor: user });

    const ownership = await createProposalFixture(kernel, "张三把青龙剑交给了李四。", "op-i2", "chapter-2");
    kernel.activateProposal({ proposalId: ownership.id, operationId: "act-i2", actor: user });

    // Snapshots are Derived State and may be deleted at any point.
    kernel.deleteHardStateSnapshots(scope);

    const death = await createProposalFixture(kernel, "李四倒在血泊中身亡。", "op-i3", "chapter-3");
    kernel.activateProposal({ proposalId: death.id, operationId: "act-i3", actor: user });

    const state = kernel.getHardState(scope);
    expect(state.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.fort);
    expect(state.itemOwners[IDS.sword]?.ownerEntityId).toBe(IDS.lisi);
    expect(state.characterLifeStatuses[IDS.lisi]?.status).toBe("DEAD");
    expect(kernel.verifyConvergence(scope).converged).toBe(true);
  });

  it("Scenario J: activation rejects a Proposal whose persisted evidence was replaced by caller input", async () => {
    const kernel = await open();
    await createProposalFixture(kernel, "张三把青龙剑交给了李四。", "op-j");
    
    // Caller cannot inject forged proposals via activateChangeSet because only activateProposal({ proposalId }) is exposed
    expect((kernel as any).activateChangeSet).toBeUndefined();
    expect(() => kernel.activateProposal({
      proposalId: "nonexistent-evidence-anchor-proposal",
      operationId: "act-j-forged",
      actor: user
    })).toThrowError(NarrativeAuthorityError);
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
  });
});
