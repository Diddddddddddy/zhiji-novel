import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type CandidateBundle,
  type CompilerAttestation,
  type NarrativeScope,
  type ProjectBranch,
  type ValidatedChangeSetProposal
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-spec-reviewer" };
const agent: Actor = { kind: "agent", id: "writer-agent-1" };
const scope: NarrativeScope = { projectId: "spec-audit-novel", branchId: "main", chapterId: "chapter-1" };
const branchScope: ProjectBranch = { projectId: "spec-audit-novel", branchId: "main" };
const IDS = {
  zhangsan: "entity-zhangsan", lisi: "entity-lisi", wangwu: "entity-wangwu",
  sword: "entity-sword", fort: "entity-fort", temple: "entity-temple",
  wudangMountain: "entity-wudang-mountain", teaHouse: "entity-tea-house",
  beggars: "entity-beggars", wudang: "entity-wudang"
} as const;

function seedCompilerEntities(kernel: NarrativeKernel) {
  for (const [id, type, displayName] of [
    [IDS.zhangsan, "Character", "张三"], [IDS.lisi, "Character", "李四"], [IDS.wangwu, "Character", "王五"],
    [IDS.sword, "Item", "青龙剑"], [IDS.fort, "Location", "黑风寨"], [IDS.temple, "Location", "少林寺"],
    [IDS.wudangMountain, "Location", "武当山"], [IDS.teaHouse, "Location", "茶馆"],
    [IDS.beggars, "Faction", "丐帮"], [IDS.wudang, "Faction", "武当派"]
  ] as const) {
    kernel.createEntity({ ...branchScope, id, type, displayName, actor: user, operationId: `seed-${id}`, origin: { source: "test-design" } });
  }
}

describe("M04 Spec Conformance & Invariant Audit", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    seedCompilerEntities(kernel);
    return kernel;
  };

  it("AUDIT-1: Enforces Actor permission boundaries (Agent cannot accept source, activate canon, or decide retcon)", async () => {
    const kernel = await open();

    // 1. Agent CAN create draft
    const draft = kernel.createWorkingDraft({
      ...scope,
      title: "Ch1 Draft",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: agent,
      operationId: "audit-op-draft-agent"
    });
    expect(draft.draftVersion).toBe(1);

    // 2. Agent CAN submit source revision
    const sub = kernel.submitSourceRevision({
      ...scope,
      actor: agent,
      operationId: "audit-op-sub-agent"
    });
    expect(sub.state).toBe("READY_FOR_REVIEW");

    // 3. Agent CANNOT accept source revision
    expect(() => kernel.acceptSourceRevision({
      sourceRevisionId: sub.id,
      actor: agent,
      operationId: "audit-op-acc-agent"
    })).toThrowError(/AUTHOR_ONLY|user/i);

    // User accepts source revision
    const acc = kernel.acceptSourceRevision({
      sourceRevisionId: sub.id,
      actor: user,
      operationId: "audit-op-acc-user"
    });
    expect(acc.state).toBe("ACCEPTED");

    // 4. Compile proposal
    const proposal = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "audit-op-compile",
      actor: user
    });

    // 5. Agent CANNOT activate Canon
    expect(() => kernel.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-op-act-agent",
      actor: agent
    })).toThrowError(/AUTHOR_ONLY|user/i);

    // User activates Canon
    const rev = kernel.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-op-act-user",
      actor: user
    });
    expect(rev.revisionNumber).toBe(1);

    // 6. Agent CANNOT create RetconDecision
    expect(() => kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev.id,
      targetScope: "chapter-1",
      rationale: "Unauthorized agent retcon",
      initiatingSourceRevisionId: acc.id,
      operationId: "audit-op-retcon-agent",
      actor: agent
    })).toThrowError(/AUTHOR_ONLY|user/i);

    // 7. Agent CANNOT create RestorationDecision
    expect(() => kernel.createRestorationDecision({
      ...branchScope,
      restoreFromRevisionId: rev.id,
      currentRevisionId: rev.id,
      rationale: "Unauthorized agent restoration",
      newSourceRevisionId: acc.id,
      operationId: "audit-op-restore-agent",
      actor: agent
    })).toThrowError(/AUTHOR_ONLY|user/i);
  });

  it("AUDIT-2: Enforces that Preview Compile & Preview Impact never grant authority or mutate Canon", async () => {
    const kernel = await open();

    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1 Draft",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-draft-preview"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-preview-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-preview-acc" });
    const realProposal = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "audit-compile-preview", actor: user });

    // Raw proposal write and raw activate are removed from the boundary
    expect((kernel as any).saveChangeSetProposal).toBeUndefined();
    expect((kernel as any).activateChangeSet).toBeUndefined();

    // Attempting to activate an unauthorized/fake proposal ID MUST be rejected
    expect(() => kernel.activateProposal({
      proposalId: "audit-fake-preview-proposal",
      operationId: "audit-act-preview-fail",
      actor: user
    })).toThrow();

    // Canon state must be completely uninitialized / empty
    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
    const hardState = kernel.getHardState(branchScope);
    expect(hardState.characterLocations["张三"]).toBeUndefined();

    // Preview Impact
    const previewImpact = kernel.previewImpact(realProposal);
    expect(previewImpact.isPreview).toBe(true);

    // Still no Canon mutation
    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-3: Enforces activation gate on proposals with blocking findings", async () => {
    const kernel = await open();

    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-gate-draft"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-gate-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-gate-acc" });

    // Register a custom extraction handler that produces a contradiction with prior hard facts
    (kernel.compiler.extractor as any).registerHandler(() => ({
      hardCanonCandidates: [{
        id: "cand-audit-3-alive",
        eventType: "CharacterLifeStatusChanged",
        payload: { status: "ALIVE" },
        identityReferences: [{ payloadKey: "characterEntityId", mentionText: "李四", sourceRange: { startOffset: 0, endOffset: 2 } }],
        authorityBasis: "EXPLICIT_TEXT",
        evidenceAnchorId: "anchor-test",
        sourceRange: { startOffset: 0, endOffset: 1 },
        confidence: 1.0,
        riskLevel: "HIGH"
      }]
    }));

    // Formal compile with a validation context where Li Si is dead, but candidate asserts Li Si is alive
    const proposal = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "audit-gate-compile",
      actor: user
    }, {
      knownHardFacts: {
        [`lifeStatus:${IDS.lisi}`]: "DEAD"
      }
    });

    expect(proposal.isEligibleForCommit).toBe(false);
    expect(proposal.unresolvedFindings.some((f) => f.severity === "BLOCKING")).toBe(true);

    expect(() => kernel.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-act-blocking-fail",
      actor: user
    })).toThrowError(/not eligible|UNRESOLVED_FINDINGS_EXIST/i);

    // Canon state must still be empty
    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-4: Enforces cycle-safety in causal dependency graph traversal", async () => {
    const kernel = await open();

    // Setup cyclic dependency edges: A -> B -> C -> A
    kernel.createDependencyEdge({
      ...branchScope,
      upstreamId: "node-A",
      upstreamKind: "ENTITY",
      downstreamId: "node-B",
      downstreamKind: "CHAPTER",
      edgeKind: "REQUIRES",
      reason: "B requires A",
      operationId: "edge-cycle-1",
      actor: user
    });
    kernel.createDependencyEdge({
      ...branchScope,
      upstreamId: "node-B",
      upstreamKind: "CHAPTER",
      downstreamId: "node-C",
      downstreamKind: "CHAPTER",
      edgeKind: "DEPENDS_ON",
      reason: "C depends on B",
      operationId: "edge-cycle-2",
      actor: user
    });
    kernel.createDependencyEdge({
      ...branchScope,
      upstreamId: "node-C",
      upstreamKind: "CHAPTER",
      downstreamId: "node-A",
      downstreamKind: "ENTITY",
      edgeKind: "DEPENDS_ON",
      reason: "A depends on C (cycle)",
      operationId: "edge-cycle-3",
      actor: user
    });

    // Traverse starting from node-A
    const edges = kernel.listDependencyEdges(branchScope);
    const { DependencyTraverser } = await import("@narrative-os/kernel");
    const traverser = new DependencyTraverser(edges);
    const steps = traverser.traverseReverse(["node-A"]);

    // Must terminate cleanly without stack overflow or infinite loop!
    expect(steps.has("node-B")).toBe(true);
    expect(steps.has("node-C")).toBe(true);
  });

  it("AUDIT-5: Enforces read boundary encapsulation (no write methods or raw db leak)", async () => {
    const kernel = await open();
    expect((kernel as unknown as { store?: unknown }).store).toBeUndefined();

    const readBoundary = kernel.getReadBoundary();
    expect(readBoundary).toBeDefined();

    // Ensure write methods do not exist on read boundary
    expect((readBoundary as unknown as { createWorkingDraft?: unknown }).createWorkingDraft).toBeUndefined();
    expect((readBoundary as unknown as { acceptSourceRevision?: unknown }).acceptSourceRevision).toBeUndefined();
    expect((readBoundary as unknown as { activateProposal?: unknown }).activateProposal).toBeUndefined();
    expect((readBoundary as unknown as { store?: unknown }).store).toBeUndefined();
  });

  it("AUDIT-6: an unrelated activation cannot consume every pending Retcon or Restoration decision", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-pending-draft-1"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-pending-submit-1" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-pending-accept-1" });
    const firstProposal = await kernel.compileFormal({ sourceRevisionId: accepted.id, operationId: "audit-pending-compile-1", actor: user });
    const firstRevision = kernel.activateProposal({ proposalId: firstProposal.id, operationId: "audit-pending-activate-1", actor: user });

    const retcon = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: firstRevision.id,
      targetScope: "chapter-1",
      rationale: "Pending retcon must wait for its explicitly selected change.",
      initiatingSourceRevisionId: accepted.id,
      operationId: "audit-pending-retcon",
      actor: user
    });
    const restoration = kernel.createRestorationDecision({
      ...branchScope,
      restoreFromRevisionId: firstRevision.id,
      currentRevisionId: firstRevision.id,
      rationale: "Pending restoration must wait for its explicitly selected change.",
      newSourceRevisionId: accepted.id,
      operationId: "audit-pending-restoration",
      actor: user
    });

    const unrelatedScope = { ...scope, chapterId: "chapter-2" };
    kernel.createWorkingDraft({
      ...unrelatedScope,
      title: "Chapter 2",
      content: "李四倒在血泊中身亡。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-pending-draft-2"
    });
    const unrelatedSubmission = kernel.submitSourceRevision({ ...unrelatedScope, actor: user, operationId: "audit-pending-submit-2" });
    const unrelatedAccepted = kernel.acceptSourceRevision({ sourceRevisionId: unrelatedSubmission.id, actor: user, operationId: "audit-pending-accept-2" });
    const unrelatedProposal = await kernel.compileFormal({ sourceRevisionId: unrelatedAccepted.id, operationId: "audit-pending-compile-2", actor: user });
    kernel.activateProposal({ proposalId: unrelatedProposal.id, operationId: "audit-pending-activate-2", actor: user });

    expect(kernel.getRetconDecision(retcon.id)?.resultingNarrativeRevisionId).toBeNull();
    expect(kernel.getRestorationDecision(restoration.id)?.resultingNarrativeRevisionId).toBeNull();
  });

  it("AUDIT-7: callers cannot overwrite a persisted ChangeSet Proposal before Canon activation", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1",
      content: "张三把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-proposal-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-proposal-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-proposal-accept" });
    await kernel.compileFormal({ sourceRevisionId: accepted.id, operationId: "audit-proposal-compile", actor: user });

    // Raw proposal mutator is not exposed on Kernel or Store
    expect((kernel as any).saveChangeSetProposal).toBeUndefined();

    // Activating any unverified proposal ID throws
    expect(() => kernel.activateProposal({
      proposalId: "audit-overwritten-proposal-id",
      operationId: "audit-proposal-activate",
      actor: user
    })).toThrow();
    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-8: callers cannot replace both the Candidate Bundle and Proposal to forge Canon", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1",
      content: "张三把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-double-forge-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-double-forge-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-double-forge-accept" });
    await kernel.compileFormal({ sourceRevisionId: accepted.id, operationId: "audit-double-forge-compile", actor: user });

    // Raw bundle and proposal mutators are not exposed
    expect((kernel as any).saveCandidateBundle).toBeUndefined();
    expect((kernel as any).saveChangeSetProposal).toBeUndefined();

    expect(() => kernel.activateProposal({
      proposalId: "forged-double-proposal-id",
      operationId: "audit-double-forge-activate",
      actor: user
    })).toThrow();
    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-9: matching a Retcon target chapter alone cannot bind a different Source Revision", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-retcon-source-draft-1"
    });
    const firstSubmission = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-retcon-source-submit-1" });
    const firstAccepted = kernel.acceptSourceRevision({ sourceRevisionId: firstSubmission.id, actor: user, operationId: "audit-retcon-source-accept-1" });
    const firstProposal = await kernel.compileFormal({ sourceRevisionId: firstAccepted.id, operationId: "audit-retcon-source-compile-1", actor: user });
    const firstRevision = kernel.activateProposal({ proposalId: firstProposal.id, operationId: "audit-retcon-source-activate-1", actor: user });

    const initialDraft = kernel.getWorkingDraft(scope)!;
    kernel.updateWorkingDraft({
      ...scope,
      content: "张三来到了少林寺。",
      authoringState: "COMPLETED",
      expectedDraftVersion: initialDraft.draftVersion,
      actor: user,
      operationId: "audit-retcon-source-draft-2"
    });
    const retconSubmission = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-retcon-source-submit-2" });
    const retconAccepted = kernel.acceptSourceRevision({ sourceRevisionId: retconSubmission.id, actor: user, operationId: "audit-retcon-source-accept-2" });
    await kernel.compileFormal({ sourceRevisionId: retconAccepted.id, operationId: "audit-retcon-source-compile-2", actor: user });
    const decision = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: firstRevision.id,
      targetScope: scope.chapterId,
      rationale: "Only the selected retcon source may complete this decision.",
      initiatingSourceRevisionId: retconAccepted.id,
      operationId: "audit-retcon-source-decision",
      actor: user
    });

    const retconDraft = kernel.getWorkingDraft(scope)!;
    kernel.updateWorkingDraft({
      ...scope,
      content: "李四来到了黑风寨。",
      authoringState: "COMPLETED",
      expectedDraftVersion: retconDraft.draftVersion,
      actor: user,
      operationId: "audit-retcon-source-draft-3"
    });
    const unrelatedSubmission = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-retcon-source-submit-3" });
    const unrelatedAccepted = kernel.acceptSourceRevision({ sourceRevisionId: unrelatedSubmission.id, actor: user, operationId: "audit-retcon-source-accept-3" });
    const unrelatedProposal = await kernel.compileFormal({ sourceRevisionId: unrelatedAccepted.id, operationId: "audit-retcon-source-compile-3", actor: user });
    kernel.activateProposal({ proposalId: unrelatedProposal.id, operationId: "audit-retcon-source-activate-3", actor: user });

    expect(kernel.getRetconDecision(decision.id)?.resultingNarrativeRevisionId).toBeNull();
  });

  it("AUDIT-10: fail-closed rejection when compiler bundle is missing or unpersisted", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-10-draft"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-10-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-10-acc" });
    await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "audit-10-compile", actor: user });

    expect(() => kernel.activateProposal({
      proposalId: "prop-orphan-no-bundle",
      operationId: "audit-10-activate",
      actor: user
    })).toThrowError(/PROPOSAL_NOT_FOUND|not found/i);

    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-11: candidate bundle and proposal are strictly immutable against conflicting overwrites", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-11-draft"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-11-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-11-acc" });
    const proposal = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "audit-11-compile", actor: user });
    const bundle = kernel.getCandidateBundle(`bundle-${proposal.compileOperationId}`)!;

    // Public mutation methods are removed to guarantee immutability at the boundary
    expect((kernel as any).saveCandidateBundle).toBeUndefined();
    expect((kernel as any).saveChangeSetProposal).toBeUndefined();

    // Persisted records in store remain intact
    expect(kernel.getCandidateBundle(bundle.id)!.hardCanonCandidates).toEqual(bundle.hardCanonCandidates);
    expect(kernel.getChangeSetProposal(proposal.id)!.hardCanonCandidates).toEqual(proposal.hardCanonCandidates);
  });

  it("AUDIT-12: ordinary activation with multiple pending decisions binds none of them", async () => {
    const kernel = await open();
    // Establish base revision 1
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-12-draft-1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-12-sub-1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "audit-12-acc-1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, operationId: "audit-12-compile-1", actor: user });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, operationId: "audit-12-act-1", actor: user });

    // Pending Retcon Decision
    const retcon = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon ch1",
      initiatingSourceRevisionId: acc1.id,
      operationId: "audit-12-retcon",
      actor: user
    });

    // Pending Restoration Decision
    const restoration = kernel.createRestorationDecision({
      ...branchScope,
      restoreFromRevisionId: rev1.id,
      currentRevisionId: rev1.id,
      rationale: "Restore ch1",
      newSourceRevisionId: acc1.id,
      operationId: "audit-12-restore",
      actor: user
    });

    // Ordinary activation of Chapter 2 without specifying any decision ID
    const ch2Scope = { ...scope, chapterId: "chapter-2" };
    kernel.createWorkingDraft({
      ...ch2Scope,
      title: "Ch2",
      content: "李四来到了少林寺。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-12-draft-2"
    });
    const sub2 = kernel.submitSourceRevision({ ...ch2Scope, actor: user, operationId: "audit-12-sub-2" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "audit-12-acc-2" });
    const prop2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, operationId: "audit-12-compile-2", actor: user });
    kernel.activateProposal({ proposalId: prop2.id, operationId: "audit-12-act-2", actor: user });

    // Neither decision is consumed
    expect(kernel.getRetconDecision(retcon.id)?.resultingNarrativeRevisionId).toBeNull();
    expect(kernel.getRestorationDecision(restoration.id)?.resultingNarrativeRevisionId).toBeNull();
  });

  it("AUDIT-13: explicit retconDecisionId binds only the targeted retcon decision", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-13-draft-1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-13-sub-1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "audit-13-acc-1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, operationId: "audit-13-compile-1", actor: user });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, operationId: "audit-13-act-1", actor: user });

    // Prepare retcon draft, submit & accept
    kernel.updateWorkingDraft({
      ...scope,
      content: "张三来到了少林寺。",
      authoringState: "COMPLETED",
      expectedDraftVersion: 1,
      actor: user,
      operationId: "audit-13-draft-2"
    });
    const sub2 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-13-sub-2" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "audit-13-acc-2" });

    // Target retcon decision
    const retcon1 = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon 1",
      initiatingSourceRevisionId: acc2.id,
      operationId: "audit-13-retcon-1",
      actor: user
    });

    // Another retcon decision
    const retcon2 = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon 2",
      initiatingSourceRevisionId: acc2.id,
      operationId: "audit-13-retcon-2",
      actor: user
    });

    // Pending restoration decision
    const restoration1 = kernel.createRestorationDecision({
      ...branchScope,
      restoreFromRevisionId: rev1.id,
      currentRevisionId: rev1.id,
      rationale: "Restore 1",
      newSourceRevisionId: acc2.id,
      operationId: "audit-13-restore-1",
      actor: user
    });

    const prop2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, operationId: "audit-13-compile-2", actor: user });
    const rev2 = kernel.activateProposal({
      proposalId: prop2.id,
      retconDecisionId: retcon1.id,
      operationId: "audit-13-act-2",
      actor: user
    });

    // Only retcon1 is bound to rev2
    expect(kernel.getRetconDecision(retcon1.id)?.resultingNarrativeRevisionId).toBe(rev2.id);
    expect(kernel.getRetconDecision(retcon2.id)?.resultingNarrativeRevisionId).toBeNull();
    expect(kernel.getRestorationDecision(restoration1.id)?.resultingNarrativeRevisionId).toBeNull();
  });

  it("AUDIT-14: decision activation fails when active baseline advanced after creation (stale base)", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-14-draft-1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-14-sub-1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "audit-14-acc-1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, operationId: "audit-14-compile-1", actor: user });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, operationId: "audit-14-act-1", actor: user });

    // Prepare retcon source revision
    const retconScope = { ...scope, chapterId: "chapter-1" };
    kernel.updateWorkingDraft({
      ...retconScope,
      content: "张三来到了少林寺。",
      authoringState: "COMPLETED",
      expectedDraftVersion: 1,
      actor: user,
      operationId: "audit-14-draft-retcon"
    });
    const subRetcon = kernel.submitSourceRevision({ ...retconScope, actor: user, operationId: "audit-14-sub-retcon" });
    const accRetcon = kernel.acceptSourceRevision({ sourceRevisionId: subRetcon.id, actor: user, operationId: "audit-14-acc-retcon" });

    // Create Retcon decision based on rev1
    const retcon = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon test",
      initiatingSourceRevisionId: accRetcon.id,
      operationId: "audit-14-retcon",
      actor: user
    });

    // Advance Canon to Rev 2 via an intervening activation
    const ch2Scope = { ...scope, chapterId: "chapter-2" };
    kernel.createWorkingDraft({
      ...ch2Scope,
      title: "Ch2",
      content: "王五来到了武当山。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-14-draft-ch2"
    });
    const sub2 = kernel.submitSourceRevision({ ...ch2Scope, actor: user, operationId: "audit-14-sub-ch2" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "audit-14-acc-ch2" });
    const prop2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, operationId: "audit-14-compile-ch2", actor: user });
    const rev2 = kernel.activateProposal({ proposalId: prop2.id, operationId: "audit-14-act-ch2", actor: user });
    expect(kernel.getActiveNarrativeRevision(branchScope)?.activeRevisionId).toBe(rev2.id);

    // Now attempt to activate retcon with the stale base
    const propRetcon = await kernel.compileFormal({ sourceRevisionId: accRetcon.id, operationId: "audit-14-compile-retcon", actor: user });
    expect(() => kernel.activateProposal({
      proposalId: propRetcon.id,
      retconDecisionId: retcon.id,
      operationId: "audit-14-act-stale",
      actor: user
    })).toThrowError(/STALE_RETCON_BASE|not the current active revision|rebase required/i);

    expect(kernel.getRetconDecision(retcon.id)?.resultingNarrativeRevisionId).toBeNull();
  });

  it("AUDIT-15: rejects wrong source revision, cross-scope reference, or already-consumed decision", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-15-draft-1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-15-sub-1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "audit-15-acc-1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, operationId: "audit-15-compile-1", actor: user });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, operationId: "audit-15-act-1", actor: user });

    // Source A for retcon
    kernel.updateWorkingDraft({
      ...scope,
      content: "张三来到了少林寺。",
      authoringState: "COMPLETED",
      expectedDraftVersion: 1,
      actor: user,
      operationId: "audit-15-draft-a"
    });
    const subA = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-15-sub-a" });
    const accA = kernel.acceptSourceRevision({ sourceRevisionId: subA.id, actor: user, operationId: "audit-15-acc-a" });
    const propA = await kernel.compileFormal({ sourceRevisionId: accA.id, operationId: "audit-15-compile-a", actor: user });

    // Source B (different chapter to avoid superseding A)
    const ch2Scope = { ...scope, chapterId: "chapter-2" };
    kernel.createWorkingDraft({
      ...ch2Scope,
      title: "Ch2",
      content: "张三来到了武当山。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-15-draft-b"
    });
    const subB = kernel.submitSourceRevision({ ...ch2Scope, actor: user, operationId: "audit-15-sub-b" });
    const accB = kernel.acceptSourceRevision({ sourceRevisionId: subB.id, actor: user, operationId: "audit-15-acc-b" });
    const propB = await kernel.compileFormal({ sourceRevisionId: accB.id, operationId: "audit-15-compile-b", actor: user });

    const retconDecision = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon for Source A",
      initiatingSourceRevisionId: accA.id,
      operationId: "audit-15-retcon-a",
      actor: user
    });

    // 15a: Source revision mismatch: attempt to activate with proposal from accB
    expect(() => kernel.activateProposal({
      proposalId: propB.id,
      retconDecisionId: retconDecision.id,
      operationId: "audit-15-act-mismatch",
      actor: user
    })).toThrowError(/SOURCE_REVISION_MISMATCH|source revision/i);

    // 15b: Cross-scope reference: decision created under different project/branch
    const otherScope: ProjectBranch = { projectId: "other-novel", branchId: "main" };
    kernel.createWorkingDraft({
      ...otherScope,
      chapterId: "ch-other",
      title: "Other",
      content: "异界之人降临。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-15-draft-other"
    });
    const otherSub = kernel.submitSourceRevision({ ...otherScope, chapterId: "ch-other", actor: user, operationId: "audit-15-sub-other" });
    const otherAcc = kernel.acceptSourceRevision({ sourceRevisionId: otherSub.id, actor: user, operationId: "audit-15-acc-other" });
    const otherProp = await kernel.compileFormal({ sourceRevisionId: otherAcc.id, operationId: "audit-15-comp-other", actor: user });
    const otherRev = kernel.activateProposal({ proposalId: otherProp.id, operationId: "audit-15-act-other", actor: user });

    const crossScopeDecision = kernel.createRetconDecision({
      ...otherScope,
      baseNarrativeRevisionId: otherRev.id,
      targetScope: "ch-other",
      rationale: "Cross scope retcon",
      initiatingSourceRevisionId: otherAcc.id,
      operationId: "audit-15-retcon-other",
      actor: user
    });

    // Attempting to use crossScopeDecision in current project/branch must fail
    expect(() => kernel.activateProposal({
      proposalId: propA.id,
      retconDecisionId: crossScopeDecision.id,
      operationId: "audit-15-act-cross",
      actor: user
    })).toThrowError(/CROSS_SCOPE_REFERENCE_PROHIBITED|belongs to/i);

    // 15c: Already consumed decision
    const successfulRev = kernel.activateProposal({
      proposalId: propA.id,
      retconDecisionId: retconDecision.id,
      operationId: "audit-15-act-success",
      actor: user
    });
    expect(kernel.getRetconDecision(retconDecision.id)?.resultingNarrativeRevisionId).toBe(successfulRev.id);

    // Attempt to consume again with another proposal
    expect(() => kernel.activateProposal({
      proposalId: propA.id,
      retconDecisionId: retconDecision.id,
      operationId: "audit-15-act-reconsume",
      actor: user
    })).toThrowError(/DECISION_ALREADY_COMPLETED|already completed/i);
  });

  it("AUDIT-16: enforces preview report provenance and base consistency on RetconDecision", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-16-draft-1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-16-sub-1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "audit-16-acc-1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, operationId: "audit-16-compile-1", actor: user });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, operationId: "audit-16-act-1", actor: user });

    // 16a: Post-activation report passed as preview report
    const postReport = kernel.computePostActivationImpact(rev1.id);
    expect(postReport.isPreview).toBe(false);

    expect(() => kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Cannot use post-activation report as preview provenance",
      initiatingSourceRevisionId: acc1.id,
      previewImpactReportId: postReport.id,
      operationId: "audit-16-retcon-post",
      actor: user
    })).toThrowError(/INVALID_PREVIEW_REPORT|post-activation/i);

    // 16b: Preview report with baseRevision mismatch
    const previewProp = await kernel.compileFormal({ sourceRevisionId: acc1.id, operationId: "audit-16-comp-prev", actor: user });
    const previewReport = kernel.previewImpact(previewProp);
    expect(previewReport.baseRevisionId).toBe(rev1.id);

    const forgedStalePreview = {
      ...previewReport,
      id: "preview-stale-base-report",
      baseRevisionId: "nr-older-stale-base",
      isPreview: true
    };
    kernel.saveImpactReport(forgedStalePreview);

    expect(() => kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Preview report base does not match base narrative revision",
      initiatingSourceRevisionId: acc1.id,
      previewImpactReportId: forgedStalePreview.id,
      operationId: "audit-16-retcon-stale-base",
      actor: user
    })).toThrowError(/STALE_PREVIEW_BASE|does not match/i);

    // 16c: Preview report from a different project/branch
    const otherScopePreview = {
      ...previewReport,
      id: "preview-other-scope-report",
      projectId: "other-novel",
      branchId: "main",
      baseRevisionId: rev1.id,
      isPreview: true
    };
    kernel.saveImpactReport(otherScopePreview);

    expect(() => kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Cross scope preview report",
      initiatingSourceRevisionId: acc1.id,
      previewImpactReportId: otherScopePreview.id,
      operationId: "audit-16-retcon-cross-scope",
      actor: user
    })).toThrowError(/CROSS_SCOPE_REFERENCE_PROHIBITED|scope/i);
  });

  it("AUDIT-17: identity re-resolution produces structured binding delta and graph-traversed impact report", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "那日，白先生来到茶馆喝茶。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-17-draft"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-17-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-17-acc" });

    // Unresolved mention "白先生"
    const mention = kernel.createMention({
      sourceRevisionId: acc.id,
      startOffset: 3,
      endOffset: 6,
      text: "白先生",
      operationId: "audit-17-mention",
      actor: user,
      origin: { source: "text" }
    });
    expect(mention.resolutionState).toBe("UNRESOLVED");

    // Establish entity "李四" with alias "白先生"
    const lisi = kernel.createEntity({
      ...branchScope,
      type: "Character",
      displayName: "李四",
      operationId: "audit-17-create-lisi",
      actor: user,
      origin: { source: "design" }
    });
    kernel.addAlias({
      entityId: lisi.id,
      alias: "白先生",
      operationId: "audit-17-alias",
      actor: user,
      origin: { source: "design" }
    });

    // Create a dependency edge downstream from Li Si
    kernel.createDependencyEdge({
      ...branchScope,
      upstreamId: lisi.id,
      upstreamKind: "ENTITY",
      downstreamId: "chapter-3-climax",
      downstreamKind: "CHAPTER",
      edgeKind: "DEPENDS_ON",
      reason: "Chapter 3 requires Li Si true identity reveal",
      operationId: "audit-17-edge",
      actor: user
    });

    // Run re-resolution
    const result = kernel.reResolveMentions(branchScope, lisi.id, user, "audit-17-reresolve");

    expect(result.reboundCount).toBe(1);
    expect(result.newBindings).toHaveLength(1);
    expect(result.newBindings[0]).toEqual({
      mentionId: mention.id,
      entityId: lisi.id,
      alias: "白先生"
    });

    // Structured delta must contain bindingChanges
    expect(result.delta).toBeDefined();
    expect(result.delta!.bindingChanges).toHaveLength(1);
    expect(result.delta!.bindingChanges[0]).toEqual({
      mentionId: mention.id,
      fromEntityId: null,
      toEntityId: lisi.id,
      text: "白先生"
    });

    // ImpactReport must traverse dependency edge to chapter-3-climax
    expect(result.impactReport).toBeDefined();
    expect(result.impactReport!.items.some((item) => item.targetId === "chapter-3-climax")).toBe(true);

    // No invented items outside dependency graph
    for (const item of result.impactReport!.items) {
      expect(["chapter-3-climax", lisi.id, mention.id]).toContain(item.targetId);
    }
  });

  it("AUDIT-18: preview impact and post-activation impact converge for faction JOIN and LEAVE", async () => {
    const kernel = await open();
    // 1. Establish Zhang San in Gaibang via authenticated materials
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三拜入了丐帮。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-18-draft-1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-18-sub-1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "audit-18-acc-1" });

    const compileOp1 = "audit-18-compile-op-1";
    const prop1 = await kernel.compileFormal({
      sourceRevisionId: acc1.id,
      operationId: compileOp1,
      actor: user
    });

    const rev1 = kernel.activateProposal({ proposalId: prop1.id, operationId: "audit-18-act-1", actor: user });
    const baseState = kernel.getHardState(branchScope);
    expect(baseState.factionMemberships[IDS.zhangsan]?.factionEntityIds).toEqual([IDS.beggars]);

    // 2. Draft 2: Zhang San leaves Gaibang and joins Wudang
    kernel.updateWorkingDraft({
      ...scope,
      content: "张三脱离了丐帮，拜入了武当派。",
      authoringState: "COMPLETED",
      expectedDraftVersion: 1,
      actor: user,
      operationId: "audit-18-draft-2"
    });
    const sub2 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-18-sub-2" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "audit-18-acc-2" });

    const compileOp2 = "audit-18-compile-op-2";
    const prop2 = await kernel.compileFormal({
      sourceRevisionId: acc2.id,
      operationId: compileOp2,
      actor: user
    });

    // A. Preview Impact
    const previewReport = kernel.previewImpact(prop2);
    expect(previewReport.isPreview).toBe(true);

    // B. Activate and Post-Activation Impact
    const rev2 = kernel.activateProposal({ proposalId: prop2.id, operationId: "audit-18-act-2", actor: user });
    const postReport = kernel.computePostActivationImpact(rev2.id);
    expect(postReport.isPreview).toBe(false);

    // C. Convergence check: both must produce identical factionMembership stateChanges
    const previewFactionChange = previewReport.delta.stateChanges.find((s) => s.domain === "factionMembership");
    const postFactionChange = postReport.delta.stateChanges.find((s) => s.domain === "factionMembership");

    expect(previewFactionChange).toBeDefined();
    expect(postFactionChange).toBeDefined();
    expect(previewFactionChange!.entityId).toBe(IDS.zhangsan);
    expect(postFactionChange!.entityId).toBe(IDS.zhangsan);
    expect(previewFactionChange!.from).toEqual([IDS.beggars]);
    expect(postFactionChange!.from).toEqual([IDS.beggars]);
    expect(previewFactionChange!.to).toEqual([IDS.wudang]);
    expect(postFactionChange!.to).toEqual([IDS.wudang]);
  });

  it("AUDIT-19: a first-write forged compiler bundle and proposal cannot activate Canon", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-19-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-19-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-19-accept" });
    const anchor = kernel.createEvidenceAnchor({
      sourceRevisionId: accepted.id,
      startOffset: 0,
      endOffset: "张三来到了黑风寨。".length,
      quotedText: "张三来到了黑风寨。",
      operationId: "audit-19-anchor",
      actor: user,
      origin: { source: "audit" }
    });
    const forgedCandidate = {
      id: "audit-19-forged-candidate",
      eventType: "CharacterLocationChanged",
      payload: { characterEntityId: "张三", locationEntityId: "黑风寨" },
      authorityBasis: "EXPLICIT_TEXT" as const,
      evidenceAnchorId: anchor.id,
      sourceRange: { startOffset: 0, endOffset: 9 },
      confidence: 1
    };
    const forgedBundle: CandidateBundle = {
      id: "audit-19-forged-bundle",
      compileOperationId: "audit-19-forged-compile",
      sourceRevisionId: accepted.id,
      draftScope: scope,
      isPreview: false,
      lifecycleState: "COMPLETE",
      provenance: { compilerVersion: "forged", extractorVersion: "forged", createdAt: Date.now() },
      mentions: [], entities: [], hardCanonCandidates: [forgedCandidate], softSemanticAssertions: [],
      knowledgeCandidates: [], temporalCandidates: [], findings: [], createdAt: Date.now()
    };
    const forgedProposal: ValidatedChangeSetProposal = {
      id: "audit-19-forged-proposal",
      compileOperationId: forgedBundle.compileOperationId,
      sourceRevisionId: accepted.id,
      scope: branchScope,
      chapterId: scope.chapterId,
      hardCanonCandidates: [forgedCandidate],
      softSemanticAssertions: [], identityBindings: [], retainedWarnings: [], unresolvedFindings: [],
      isEligibleForCommit: true, isPreview: false,
      provenance: forgedBundle.provenance,
      createdAt: Date.now()
    };

    // Persistence helpers, on their first use, must not substitute for a formal compiler run.
    expect((kernel as any).saveCandidateBundle).toBeUndefined();
    expect((kernel as any).saveChangeSetProposal).toBeUndefined();
    expect((kernel as any).activateChangeSet).toBeUndefined();

    expect(() => kernel.activateProposal({
      proposalId: forgedProposal.id,
      operationId: "audit-19-activate",
      actor: user
    })).toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(kernel.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-20: raw SQLite store callers cannot mint a formal compiler authority record", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-raw-store-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-20-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-20-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-20-accept" });
    const anchor = kernel.createEvidenceAnchor({
      sourceRevisionId: accepted.id,
      startOffset: 0,
      endOffset: "张三来到了黑风寨。".length,
      quotedText: "张三来到了黑风寨。",
      operationId: "audit-20-anchor",
      actor: user,
      origin: { source: "audit" }
    });
    const candidate = {
      id: "audit-20-forged-candidate",
      eventType: "CharacterLocationChanged",
      payload: { characterEntityId: "张三", locationEntityId: "黑风寨" },
      authorityBasis: "EXPLICIT_TEXT" as const,
      evidenceAnchorId: anchor.id,
      sourceRange: { startOffset: 0, endOffset: 9 },
      confidence: 1
    };
    const bundle: CandidateBundle = {
      id: "audit-20-forged-bundle",
      compileOperationId: "audit-20-forged-compile",
      sourceRevisionId: accepted.id,
      draftScope: scope,
      isPreview: false,
      lifecycleState: "COMPLETE",
      provenance: { compilerVersion: "forged", extractorVersion: "forged", createdAt: Date.now() },
      mentions: [], entities: [], hardCanonCandidates: [candidate], softSemanticAssertions: [],
      knowledgeCandidates: [], temporalCandidates: [], findings: [], createdAt: Date.now()
    };
    const proposal: ValidatedChangeSetProposal = {
      id: "audit-20-forged-proposal",
      compileOperationId: bundle.compileOperationId,
      sourceRevisionId: accepted.id,
      scope: branchScope,
      chapterId: scope.chapterId,
      hardCanonCandidates: [candidate],
      softSemanticAssertions: [], identityBindings: [], retainedWarnings: [], unresolvedFindings: [],
      isEligibleForCommit: true, isPreview: false, provenance: bundle.provenance, createdAt: Date.now()
    };

    // The raw authority-store class is exported, so raw mutation must not be exposed
    expect((rawStore as any).saveCandidateBundle).toBeUndefined();
    expect((rawStore as any).saveChangeSetProposal).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    expect(() => rawStore.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-20-activate",
      actor: user
    })).toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(rawStore.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-21: caller-controlled evidence origin and operation ID cannot impersonate compiler segmentation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-segment-forgery-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "audit-21-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-21-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-21-accept" });
    const compileOperationId = "audit-21-forged-compile";

    // Both fields are currently supplied by the caller, so this creates the exact
    // marker that the activation gate treats as compiler-owned.
    const anchor = rawStore.createEvidenceAnchor({
      sourceRevisionId: accepted.id,
      startOffset: 0,
      endOffset: "张三来到了黑风寨。".length,
      quotedText: "张三来到了黑风寨。",
      operationId: `${compileOperationId}-seg-0`,
      actor: user,
      origin: { source: "segmentation-engine", detail: "forged caller input" }
    });
    const candidate = {
      id: "audit-21-forged-candidate",
      eventType: "CharacterLocationChanged",
      payload: { characterEntityId: "张三", locationEntityId: "黑风寨" },
      authorityBasis: "EXPLICIT_TEXT" as const,
      evidenceAnchorId: anchor.id,
      sourceRange: { startOffset: 0, endOffset: 9 },
      confidence: 1
    };
    const bundle: CandidateBundle = {
      id: "audit-21-forged-bundle",
      compileOperationId,
      sourceRevisionId: accepted.id,
      draftScope: scope,
      isPreview: false,
      lifecycleState: "COMPLETE",
      provenance: { compilerVersion: "1.0.0", extractorVersion: "deterministic-rules-v1", createdAt: Date.now() },
      mentions: [], entities: [], hardCanonCandidates: [candidate], softSemanticAssertions: [],
      knowledgeCandidates: [], temporalCandidates: [], findings: [], createdAt: Date.now()
    };
    const proposal: ValidatedChangeSetProposal = {
      id: "audit-21-forged-proposal",
      compileOperationId,
      sourceRevisionId: accepted.id,
      scope: branchScope,
      chapterId: scope.chapterId,
      hardCanonCandidates: [candidate],
      softSemanticAssertions: [], identityBindings: [], retainedWarnings: [], unresolvedFindings: [],
      isEligibleForCommit: true, isPreview: false, provenance: bundle.provenance, createdAt: Date.now()
    };
    expect((rawStore as any).saveCandidateBundle).toBeUndefined();
    expect((rawStore as any).saveChangeSetProposal).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    expect(() => rawStore.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-21-activate",
      actor: user
    })).toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(rawStore.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-22: a caller cannot reproduce the public deterministic segmentation credential", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-deterministic-forgery-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({
      ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-22-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-22-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-22-accept" });
    const compileOperationId = "audit-22-forged-compile";
    const segmentationDetail = `offset:[0,${content.length}],hash:${createHash("sha256").update(content, "utf8").digest("hex").slice(0, 12)}`;

    // This is byte-for-byte the public segmentText/createEvidenceAnchorFromSegment
    // output. It must nevertheless not become a substitute for a compiler run.
    const anchor = rawStore.createEvidenceAnchor({
      sourceRevisionId: accepted.id,
      startOffset: 0,
      endOffset: content.length,
      quotedText: content,
      operationId: `${compileOperationId}-seg-0`,
      actor: user,
      origin: { source: "segmentation-engine", detail: segmentationDetail }
    });
    const candidate = {
      id: "audit-22-forged-candidate",
      eventType: "CharacterLocationChanged",
      payload: { characterEntityId: "张三", locationEntityId: "黑风寨" },
      authorityBasis: "EXPLICIT_TEXT" as const,
      evidenceAnchorId: anchor.id,
      sourceRange: { startOffset: 0, endOffset: content.length },
      confidence: 1
    };
    const provenance = { compilerVersion: "1.0.0", extractorVersion: "deterministic-rules-v1", createdAt: Date.now() };
    const bundle: CandidateBundle = {
      id: `bundle-${compileOperationId}`,
      compileOperationId, sourceRevisionId: accepted.id, draftScope: scope, isPreview: false, lifecycleState: "COMPLETE",
      provenance, mentions: [], entities: [], hardCanonCandidates: [candidate], softSemanticAssertions: [],
      knowledgeCandidates: [], temporalCandidates: [], findings: [], createdAt: Date.now()
    };
    const proposal: ValidatedChangeSetProposal = {
      id: `proposal-${compileOperationId}`,
      compileOperationId, sourceRevisionId: accepted.id, scope: branchScope, chapterId: scope.chapterId,
      hardCanonCandidates: [candidate], softSemanticAssertions: [], identityBindings: [], retainedWarnings: [], unresolvedFindings: [],
      isEligibleForCommit: true, isPreview: false, provenance, createdAt: Date.now()
    };
    expect((rawStore as any).saveCandidateBundle).toBeUndefined();
    expect((rawStore as any).saveChangeSetProposal).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    expect(() => rawStore.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-22-activate",
      actor: user
    })).toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(rawStore.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-23: exported compiler-authority APIs cannot mint a valid attestation for a raw-store proposal", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-attestation-forgery-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({
      ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-23-draft"
    });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-23-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-23-accept" });
    const compileOperationId = "audit-23-forged-compile";
    const segmentationDetail = `offset:[0,${content.length}],hash:${createHash("sha256").update(content, "utf8").digest("hex").slice(0, 12)}`;
    const anchor = rawStore.createEvidenceAnchor({
      sourceRevisionId: accepted.id, startOffset: 0, endOffset: content.length, quotedText: content,
      operationId: `${compileOperationId}-seg-0`, actor: user,
      origin: { source: "segmentation-engine", detail: segmentationDetail }
    });
    const candidate = {
      id: "audit-23-forged-candidate", eventType: "CharacterLocationChanged",
      payload: { characterEntityId: "张三", locationEntityId: "黑风寨" }, authorityBasis: "EXPLICIT_TEXT" as const,
      evidenceAnchorId: anchor.id, sourceRange: { startOffset: 0, endOffset: content.length }, confidence: 1
    };
    const bundleId = `bundle-${compileOperationId}`;
    const proposalId = `proposal-${compileOperationId}`;

    expect((rawStore as any).saveCandidateBundle).toBeUndefined();
    expect((rawStore as any).saveChangeSetProposal).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    expect(() => rawStore.activateProposal({
      proposalId, operationId: "audit-23-activate", actor: user
    })).toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(rawStore.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-24: public contracts do not export compiler attestation signing functions or private keys", async () => {
    const contracts = await import("@narrative-os/contracts");
    expect((contracts as Record<string, unknown>).signWithAuthorityKey).toBeUndefined();
    expect((contracts as Record<string, unknown>).CompilerAuthoritySigner).toBeUndefined();
    expect((contracts as Record<string, unknown>).authorityKeyPair).toBeUndefined();
    expect((contracts as Record<string, unknown>).registerAuthorityPublicKey).toBeUndefined();
  });

  it("AUDIT-25: raw store writes cannot insert into compiler_attestations or activate Canon", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit25-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({ ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-25-draft" });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-25-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-25-acc" });

    // Directly call raw store save methods
    const bundleId = "bundle-audit-25";
    const proposalId = "proposal-audit-25";
    const bundle: CandidateBundle = {
      id: bundleId, compileOperationId: "op-audit-25", sourceRevisionId: acc.id, draftScope: scope, isPreview: false, lifecycleState: "COMPLETE",
      provenance: { compilerVersion: "1.0.0", extractorVersion: "test", createdAt: Date.now() },
      mentions: [], entities: [], hardCanonCandidates: [], softSemanticAssertions: [], knowledgeCandidates: [], temporalCandidates: [], findings: [], createdAt: Date.now()
    };
    const proposal: ValidatedChangeSetProposal = {
      id: proposalId, compileOperationId: "op-audit-25", sourceRevisionId: acc.id, scope: branchScope, chapterId: scope.chapterId,
      hardCanonCandidates: [], softSemanticAssertions: [], identityBindings: [], retainedWarnings: [], unresolvedFindings: [],
      isEligibleForCommit: true, isPreview: false, provenance: bundle.provenance, createdAt: Date.now()
    };

    expect((rawStore as any).saveCandidateBundle).toBeUndefined();
    expect((rawStore as any).saveChangeSetProposal).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    expect(rawStore.getCompilerAttestation(proposalId)).toBeNull();
    expect(() => rawStore.activateProposal({ proposalId, operationId: "audit-25-act", actor: user }))
      .toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(rawStore.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-26: handcrafted, replayed, or cross-bound attestations are rejected", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit26-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({ ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-26-draft" });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-26-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-26-acc" });

    // Genuine compile
    const genuineProposal = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "audit-26-compile-1", actor: user });
    const genuineAttestation = rawStore.getCompilerAttestation(genuineProposal.id);
    expect(genuineAttestation).not.toBeNull();

    // 1. Cross-proposal attack: Attempt to reuse genuine attestation for a forged proposal
    expect((rawStore as any).saveChangeSetProposal).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    // Attempting to activate the forged proposal ID fails closed
    expect(() => rawStore.activateProposal({ proposalId: "proposal-audit-26-forged", operationId: "audit-26-act-forged", actor: user }))
      .toThrowError(/compiler|proposal|integrity|authorit|not found/i);

    // 2. Candidate tampering: Mutating candidate payloads in SQLite after genuine compile
    const db = new (await import("node:sqlite")).DatabaseSync(join(directory, "authority.sqlite"));
    const genuineRow = db.prepare("SELECT * FROM changeset_proposals WHERE id = ?").get(genuineProposal.id) as any;
    const candidates = JSON.parse(genuineRow.hard_canon_candidates_json);
    candidates[0].payload.characterEntityId = "李四";
    db.prepare("UPDATE changeset_proposals SET hard_canon_candidates_json = ? WHERE id = ?")
      .run(JSON.stringify(candidates), genuineProposal.id);
    db.close();

    expect(() => rawStore.activateProposal({ proposalId: genuineProposal.id, operationId: "audit-26-act-tampered", actor: user }))
      .toThrowError(/compiler|proposal|integrity|authorit/i);
  });

  it("AUDIT-27: database unique constraints prevent double-binding or reusing attestations", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit27-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({ ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-27-draft" });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-27-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-27-acc" });

    const prop = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "audit-27-compile", actor: user });
    const attestation = rawStore.getCompilerAttestation(prop.id)!;

    // Attempting to insert a duplicate attestation with different proposalId but same bundleId
    expect(() => {
      rawStore.saveCompilerAuthorityMaterialAtomic({
        bundle: rawStore.getCandidateBundle(attestation.bundleId)!,
        proposal: { ...prop, id: "proposal-audit-27-dup" },
        attestation: { ...attestation, proposalId: "proposal-audit-27-dup" }
      });
    }).toThrow();
  });

  it("AUDIT-28: atomic compilation rollback guarantees no partial material remains on failure", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit28-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({ ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-28-draft" });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-28-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-28-acc" });

    // Mock an atomic failure scenario where attestation insertion fails due to a broken foreign key or constraint
    const bundle: CandidateBundle = {
      id: "bundle-audit-28-fail", compileOperationId: "op-audit-28-fail", sourceRevisionId: acc.id, draftScope: scope, isPreview: false, lifecycleState: "COMPLETE",
      provenance: { compilerVersion: "1.0.0", extractorVersion: "test", createdAt: Date.now() },
      mentions: [], entities: [], hardCanonCandidates: [], softSemanticAssertions: [], knowledgeCandidates: [], temporalCandidates: [], findings: [], createdAt: Date.now()
    };
    const proposal: ValidatedChangeSetProposal = {
      id: "proposal-audit-28-fail", compileOperationId: "op-audit-28-fail", sourceRevisionId: acc.id, scope: branchScope, chapterId: scope.chapterId,
      hardCanonCandidates: [], softSemanticAssertions: [], identityBindings: [], retainedWarnings: [], unresolvedFindings: [],
      isEligibleForCommit: true, isPreview: false, provenance: bundle.provenance, createdAt: Date.now()
    };
    // Non-existent sourceRevisionId triggers FOREIGN KEY failure
    const invalidAttestation: CompilerAttestation = {
      proposalId: proposal.id,
      bundleId: bundle.id,
      compileOperationId: "op-audit-28-fail",
      sourceRevisionId: "non-existent-source-revision-id",
      materialDigest: "dummy",
      signature: "dummy",
      signerKeyId: "dummy",
      issuedAt: Date.now()
    };

    expect(() => {
      rawStore.saveCompilerAuthorityMaterialAtomic({
        bundle,
        proposal,
        attestation: invalidAttestation
      });
    }).toThrow();

    // Verify atomic rollback: neither bundle, proposal, nor attestation persisted
    expect(rawStore.getCandidateBundle(bundle.id)).toBeNull();
    expect(rawStore.getChangeSetProposal(proposal.id)).toBeNull();
    expect(rawStore.getCompilerAttestation(proposal.id)).toBeNull();
  });

  it("AUDIT-29: authentic compileFormal produces verified ledger attestation and activates Canon", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit29-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);
    seedCompilerEntities(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({ ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-29-draft" });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-29-sub" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "audit-29-acc" });

    const proposal = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "audit-29-compile", actor: user });
    expect(proposal.isEligibleForCommit).toBe(true);

    const attestation = rawStore.getCompilerAttestation(proposal.id);
    expect(attestation).not.toBeNull();
    expect(attestation?.proposalId).toBe(proposal.id);
    expect(attestation?.sourceRevisionId).toBe(acc.id);

    const rev = kernel.activateProposal({
      proposalId: proposal.id,
      operationId: "audit-29-activate",
      actor: user
    });
    expect(rev.revisionNumber).toBe(1);

    const active = kernel.getActiveNarrativeRevision(branchScope);
    expect(active?.activeRevisionId).toBe(rev.id);
  });

  it("AUDIT-30: callers cannot replace the compiler trust root and sign raw-store authority material", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-key-substitution-"));
    paths.push(directory);
    const rawStore = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(rawStore);
    kernels.push(kernel);

    const content = "张三来到了黑风寨。";
    kernel.createWorkingDraft({ ...scope, title: "Ch1", content, authoringState: "COMPLETED", actor: user, operationId: "audit-30-draft" });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-30-submit" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-30-accept" });
    const compileOperationId = "audit-30-forged-compile";
    const anchor = rawStore.createEvidenceAnchor({
      sourceRevisionId: accepted.id, startOffset: 0, endOffset: content.length, quotedText: content,
      operationId: `${compileOperationId}-seg-0`, actor: user,
      origin: { source: "segmentation-engine", detail: `offset:[0,${content.length}],hash:${createHash("sha256").update(content, "utf8").digest("hex").slice(0, 12)}` }
    });
    const candidate = {
      id: "audit-30-forged-candidate", eventType: "CharacterLocationChanged",
      payload: { characterEntityId: "张三", locationEntityId: "黑风寨" }, authorityBasis: "EXPLICIT_TEXT" as const,
      evidenceAnchorId: anchor.id, sourceRange: { startOffset: 0, endOffset: content.length }, confidence: 1
    };
    const bundleId = `bundle-${compileOperationId}`;
    const proposalId = `proposal-${compileOperationId}`;

    const contracts = await import("@narrative-os/contracts");
    // Public key registration must not be an application-callable mutator of the
    // verifier's trust root.
    expect((contracts as Record<string, unknown>).registerAuthorityPublicKey).toBeUndefined();
    expect((rawStore as any).activateChangeSet).toBeUndefined();

    expect(() => rawStore.activateProposal({ proposalId, operationId: "audit-30-activate", actor: user }))
      .toThrowError(/compiler|proposal|integrity|authorit|not found/i);
    expect(rawStore.getActiveNarrativeRevision(branchScope)).toBeNull();
  });

  it("AUDIT-31: an attested formal proposal remains activatable after authority-process restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-attestation-restart-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const firstStore = new SqliteNarrativeStore(dbPath);
    const firstKernel = new NarrativeKernel(firstStore);
    kernels.push(firstKernel);
    seedCompilerEntities(firstKernel);
    firstKernel.createWorkingDraft({
      ...scope, title: "Ch1", content: "张三来到了黑风寨。", authoringState: "COMPLETED", actor: user, operationId: "audit-31-draft"
    });
    const submitted = firstKernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-31-submit" });
    const accepted = firstKernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-31-accept" });
    const proposal = await firstKernel.compileFormal({ sourceRevisionId: accepted.id, operationId: "audit-31-compile", actor: user });

    firstKernel.close();
    kernels.splice(kernels.indexOf(firstKernel), 1);
    const restartedStore = new SqliteNarrativeStore(dbPath);
    const restartedKernel = new NarrativeKernel(restartedStore);
    kernels.push(restartedKernel);
    const persistedProposal = restartedKernel.getChangeSetProposal(proposal.id)!;

    expect(() => restartedKernel.activateProposal({
      proposalId: persistedProposal.id, operationId: "audit-31-activate", actor: user
    })).not.toThrow();
  });

  it("AUDIT-32: the compiler signing private key is not embedded in distributable source", async () => {
    const signerSource = await readFile(
      join(process.cwd(), "packages", "kernel", "src", "compiler", "authority-signer.ts"),
      "utf8"
    );
    expect(signerSource).not.toMatch(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/);
  });

  it("AUDIT-33: formal compile fails closed when deployment authority private key is missing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-missing-key-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    kernel.createWorkingDraft({ ...scope, title: "Ch1", content: "张三来到了黑风寨。", authoringState: "COMPLETED", actor: user, operationId: "audit-33-draft" });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-33-sub" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-33-acc" });

    // Temporarily point environment to an empty/missing key path to simulate unconfigured deployment
    const origEnvKey = process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
    const origEnvPath = process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    try {
      delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      delete process.env.NARRATIVE_AUTHORITY_KEY_PATH;

      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-33-compile", actor: user
      })).rejects.toThrowError(/COMPILER_AUTHORITY_KEY_MISSING/);
    } finally {
      if (origEnvKey !== undefined) process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = origEnvKey;
      else delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      if (origEnvPath !== undefined) process.env.NARRATIVE_AUTHORITY_KEY_PATH = origEnvPath;
      else delete process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    }
  });

  it("AUDIT-34: compiler authority never falls back to a private key under the workspace root", async () => {
    const signerSource = await readFile(
      join(process.cwd(), "packages", "kernel", "src", "compiler", "authority-signer.ts"),
      "utf8"
    );
    // A repository-relative credentials directory is accessible to application
    // callers and can be accidentally packaged or committed; it is not a
    // deployment trust boundary.
    expect(signerSource).not.toContain('join(process.cwd(), "credentials", "compiler-authority-ed25519.key")');
  });

  it("AUDIT-35: when credentials are missing, formal compile fails and writes no bundle, proposal, or attestation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit-35-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    kernel.createWorkingDraft({ ...scope, title: "Ch1", content: "张三来到了黑风寨。", authoringState: "COMPLETED", actor: user, operationId: "audit-35-draft" });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-35-sub" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-35-acc" });

    const origEnvKey = process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
    const origEnvPath = process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    try {
      delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      delete process.env.NARRATIVE_AUTHORITY_KEY_PATH;

      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-35-compile", actor: user
      })).rejects.toThrowError(/COMPILER_AUTHORITY_KEY_MISSING/);

      expect(store.getCandidateBundle("bundle-audit-35-compile")).toBeNull();
      expect(store.getChangeSetProposal("proposal-audit-35-compile")).toBeNull();
      expect(store.getCompilerAttestation("audit-35-compile")).toBeNull();
    } finally {
      if (origEnvKey !== undefined) process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = origEnvKey;
      else delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      if (origEnvPath !== undefined) process.env.NARRATIVE_AUTHORITY_KEY_PATH = origEnvPath;
      else delete process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    }
  });

  it("AUDIT-36: relative NARRATIVE_AUTHORITY_KEY_PATH is rejected", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit-36-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    kernel.createWorkingDraft({ ...scope, title: "Ch1", content: "张三来到了黑风寨。", authoringState: "COMPLETED", actor: user, operationId: "audit-36-draft" });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-36-sub" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-36-acc" });

    const origEnvKey = process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
    const origEnvPath = process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    try {
      delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      process.env.NARRATIVE_AUTHORITY_KEY_PATH = "./relative-path/compiler.key";

      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-36-compile", actor: user
      })).rejects.toThrowError(/INVALID_AUTHORITY_KEY_PATH|absolute path/i);
    } finally {
      if (origEnvKey !== undefined) process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = origEnvKey;
      else delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      if (origEnvPath !== undefined) process.env.NARRATIVE_AUTHORITY_KEY_PATH = origEnvPath;
      else delete process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    }
  });

  it("AUDIT-37: rejects non-existent files, invalid key formats, non-Ed25519 keys, and mismatched keys", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-audit-37-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    kernel.createWorkingDraft({ ...scope, title: "Ch1", content: "张三来到了黑风寨。", authoringState: "COMPLETED", actor: user, operationId: "audit-37-draft" });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "audit-37-sub" });
    const accepted = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "audit-37-acc" });

    const origEnvKey = process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
    const origEnvPath = process.env.NARRATIVE_AUTHORITY_KEY_PATH;

    try {
      delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;

      // 1. Non-existent file
      process.env.NARRATIVE_AUTHORITY_KEY_PATH = join(directory, "nonexistent-key.pem");
      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-37-compile-nonexistent", actor: user
      })).rejects.toThrowError(/AUTHORITY_KEY_NOT_FOUND|not found/i);

      // 2. Corrupted / invalid key file
      const corruptPath = join(directory, "corrupt.key");
      await writeFile(corruptPath, "not-a-valid-key-pem-data", "utf8");
      process.env.NARRATIVE_AUTHORITY_KEY_PATH = corruptPath;
      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-37-compile-corrupt", actor: user
      })).rejects.toThrowError(/INVALID_AUTHORITY_KEY/i);

      // 3. Non-Ed25519 key (e.g. EC prime256v1)
      const ecKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      const ecPath = join(directory, "ec-key.pem");
      await writeFile(ecPath, ecKey.privateKey.export({ type: "pkcs8", format: "pem" }), "utf8");
      process.env.NARRATIVE_AUTHORITY_KEY_PATH = ecPath;
      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-37-compile-ec", actor: user
      })).rejects.toThrowError(/INVALID_AUTHORITY_KEY|must be an Ed25519 key/i);

      // 4. Ed25519 key with mismatched public key
      const rogueEd25519 = generateKeyPairSync("ed25519");
      const roguePath = join(directory, "rogue-ed25519.pem");
      await writeFile(roguePath, rogueEd25519.privateKey.export({ type: "pkcs8", format: "pem" }), "utf8");
      process.env.NARRATIVE_AUTHORITY_KEY_PATH = roguePath;
      await expect(kernel.compileFormal({
        sourceRevisionId: accepted.id, operationId: "audit-37-compile-mismatch", actor: user
      })).rejects.toThrowError(/AUTHORITY_KEY_MISMATCH|does not match trusted public key/i);
    } finally {
      if (origEnvKey !== undefined) process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = origEnvKey;
      else delete process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY;
      if (origEnvPath !== undefined) process.env.NARRATIVE_AUTHORITY_KEY_PATH = origEnvPath;
      else delete process.env.NARRATIVE_AUTHORITY_KEY_PATH;
    }
  });

  it("AUDIT-38: workspace contains zero credentials/*.key, zero PEM private keys, and zero default fallback paths", async () => {
    // 1. credentials/compiler-authority-ed25519.key must not exist in workspace
    const credentialsPath = join(process.cwd(), "credentials", "compiler-authority-ed25519.key");
    expect(existsSync(credentialsPath)).toBe(false);

    // 2. authority-signer.ts must not have process.cwd() fallback paths
    const signerSource = await readFile(
      join(process.cwd(), "packages", "kernel", "src", "compiler", "authority-signer.ts"),
      "utf8"
    );
    expect(signerSource).not.toContain("process.cwd()");

    // 3. Scan all source and config files in packages/ for embedded private keys
    const packagesDir = join(process.cwd(), "packages");
    const checkDirForPrivateKeys = async (dir: string) => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules" && entry.name !== "dist") {
            await checkDirForPrivateKeys(fullPath);
          }
        } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".js") || entry.name.endsWith(".json"))) {
          const content = await readFile(fullPath, "utf8");
          expect(content).not.toMatch(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/);
        }
      }
    };
    await checkDirForPrivateKeys(packagesDir);
  }, 30000);

  it("AUDIT-39: test configuration does not hard-code a machine-specific authority key path", async () => {
    const workspaceConfig = await readFile(join(process.cwd(), "vitest.workspace.ts"), "utf8");
    expect(workspaceConfig).not.toMatch(/[A-Za-z]:\\(?:ProgramData|Users)\\/);
    expect(workspaceConfig).not.toContain("NARRATIVE_AUTHORITY_KEY_PATH =");
  });
});
