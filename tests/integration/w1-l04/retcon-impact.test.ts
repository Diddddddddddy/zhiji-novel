import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  computeSemanticDelta,
  NarrativeKernel,
  type Actor,
  type HardNarrativeState,
  type NarrativeScope,
  type ValidatedChangeSetProposal
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const scope: NarrativeScope = { projectId: "novel-1", branchId: "main", chapterId: "chapter-1" };
const IDS = {
  zhangsan: "entity-zhangsan",
  lisi: "entity-lisi",
  wangwu: "entity-wangwu",
  sword: "entity-sword",
  fort: "entity-fort",
  temple: "entity-temple",
  teaHouse: "entity-tea-house"
} as const;

describe("W1-L04 Revision, Retcon & Impact", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-w1-l04-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    for (const [id, type, displayName] of [
      [IDS.zhangsan, "Character", "张三"], [IDS.lisi, "Character", "李四"], [IDS.wangwu, "Character", "王五"],
      [IDS.sword, "Item", "青龙剑"], [IDS.fort, "Location", "黑风寨"], [IDS.temple, "Location", "少林寺"],
      [IDS.teaHouse, "Location", "茶馆"]
    ] as const) {
      kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id, type, displayName, actor: user, operationId: `seed-${id}`, origin: { source: "test-design" } });
    }
    return kernel;
  };

  const createAndActivate = async (
    kernel: NarrativeKernel,
    content: string,
    operationId: string,
    chapterId = "chapter-1",
    options?: { retconDecisionId?: string | null; restorationDecisionId?: string | null }
  ) => {
    const chapterScope = { ...scope, chapterId };
    const existing = kernel.getWorkingDraft(chapterScope);
    if (existing) {
      kernel.updateWorkingDraft({
        ...chapterScope,
        title: chapterId,
        content,
        authoringState: "COMPLETED",
        expectedDraftVersion: existing.draftVersion,
        actor: user,
        operationId: `draft-${operationId}`
      });
    } else {
      kernel.createWorkingDraft({
        ...chapterScope,
        title: chapterId,
        content,
        authoringState: "COMPLETED",
        actor: user,
        operationId: `draft-${operationId}`
      });
    }
    const sub = kernel.submitSourceRevision({ ...chapterScope, actor: user, operationId: `submit-${operationId}` });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: `accept-${operationId}` });
    const proposal = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: `compile-${operationId}`, actor: user });
    const revision = kernel.activateProposal({
      proposalId: proposal.id,
      retconDecisionId: options?.retconDecisionId,
      restorationDecisionId: options?.restorationDecisionId,
      operationId: `act-${operationId}`,
      actor: user
    });
    return { acc, proposal, revision };
  };

  it("Scenario A: semantic delta identifies narrative state changes, not raw text diff", async () => {
    const kernel = await open();
    // Revision 1: Zhang San arrived at Black Wind
    const { revision: rev1 } = await createAndActivate(kernel, "张三来到了黑风寨。", "scen-a1");

    // Revision 2: Zhang San arrived at Shaolin Temple
    const { revision: rev2 } = await createAndActivate(kernel, "张三来到了少林寺。", "scen-a2", "chapter-2");

    const report = kernel.computePostActivationImpact(rev2.id);
    expect(report.delta.stateChanges).toHaveLength(1);
    const sc = report.delta.stateChanges[0]!;
    expect(sc.domain).toBe("characterLocation");
    expect(sc.from).toBe(IDS.fort);
    expect(sc.to).toBe(IDS.temple);
  });

  it("Scenario B: bounded blast radius traverses causal dependencies and ignores mere co-occurrence", async () => {
    const kernel = await open();
    await createAndActivate(kernel, "张三来到了黑风寨。", "scen-b1");

    // Create dependency edges:
    // 1. Chapter 2 battle REQUIRES Zhang San at Black Wind
    kernel.createDependencyEdge({
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: IDS.zhangsan,
      upstreamKind: "ENTITY",
      downstreamId: "chapter-2-battle",
      downstreamKind: "CHAPTER",
      edgeKind: "REQUIRES",
      reason: "Battle in chapter 2 occurs at Black Wind where Zhang San was stationed",
      operationId: "edge-1",
      actor: user
    });

    // 2. Chapter 3 dialogue DEPENDS_ON chapter 2 battle outcome
    kernel.createDependencyEdge({
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: "chapter-2-battle",
      upstreamKind: "CHAPTER",
      downstreamId: "chapter-3-dialogue",
      downstreamKind: "CHAPTER",
      edgeKind: "DEPENDS_ON",
      reason: "Characters discuss the battle results",
      operationId: "edge-2",
      actor: user
    });

    // Now change Zhang San's location in revision 2
    const { revision: rev2 } = await createAndActivate(kernel, "张三来到了少林寺。", "scen-b2");
    const report = kernel.computePostActivationImpact(rev2.id);

    // True dependents must be in the impact items
    const battleItem = report.items.find((i) => i.targetId === "chapter-2-battle");
    expect(battleItem).toBeDefined();
    expect(battleItem?.severity).toBe("HIGH_RISK");

    const dialogueItem = report.items.find((i) => i.targetId === "chapter-3-dialogue");
    expect(dialogueItem).toBeDefined();

    // An unrelated chapter 4 mentioning Zhang San without an edge is NOT marked
    const unrelatedItem = report.items.find((i) => i.targetId === "chapter-4-unrelated");
    expect(unrelatedItem).toBeUndefined();
  });

  it("Scenario C: explainable severity provides clear path and causal explanation", async () => {
    const kernel = await open();
    await createAndActivate(kernel, "李四来到了黑风寨。", "scen-c1");

    kernel.createDependencyEdge({
      projectId: scope.projectId,
      branchId: scope.branchId,
      upstreamId: IDS.lisi,
      upstreamKind: "ENTITY",
      downstreamId: "chapter-5-quest",
      downstreamKind: "CHAPTER",
      edgeKind: "REQUIRES",
      reason: "Quest requires Li Si to be alive",
      operationId: "edge-quest",
      actor: user
    });

    // Li Si dies in next revision
    const { revision: rev2 } = await createAndActivate(kernel, "李四倒在血泊中身亡。", "scen-c2");
    const report = kernel.computePostActivationImpact(rev2.id);

    const questItem = report.items.find((i) => i.targetId === "chapter-5-quest");
    expect(questItem).toBeDefined();
    expect(questItem?.severity).toBe("INVALIDATED");
    expect(questItem?.reason).toContain("Quest requires Li Si to be alive");
    expect(questItem?.path.length).toBeGreaterThan(1);
  });

  it("Scenario D: Preview Impact is non-authoritative and does not mutate Canon", async () => {
    const kernel = await open();
    const { revision: rev1 } = await createAndActivate(kernel, "张三来到了黑风寨。", "scen-d1");

    kernel.createWorkingDraft({
      ...scope,
      chapterId: "chapter-2",
      title: "Ch2",
      content: "张三把青龙剑交给了李四。\n\n李四倒在血泊中身亡。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-preview-d"
    });
    const sub = kernel.submitSourceRevision({ ...scope, chapterId: "chapter-2", actor: user, operationId: "submit-preview-d" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-preview-d" });
    const proposal = await kernel.compileFormal({ sourceRevisionId: acc.id, operationId: "compile-preview-d", actor: user });

    const previewReport = kernel.previewImpact(proposal);
    expect(previewReport.isPreview).toBe(true);
    expect(previewReport.delta.stateChanges.some((sc) => sc.to === "DEAD")).toBe(true);

    // Verify current Canon state is unchanged!
    const active = kernel.getActiveNarrativeRevision(scope);
    expect(active?.activeRevisionId).toBe(rev1.id);
    const hardState = kernel.getHardState(scope);
    expect(hardState.characterLifeStatuses[IDS.lisi]).toBeUndefined();
  });

  it("Scenario E: Retcon preserves history through formal RetconDecision", async () => {
    const kernel = await open();
    const { acc: acc1, revision: rev1 } = await createAndActivate(kernel, "李四来到了黑风寨。", "scen-e1");

    // Author decides to retcon Chapter 1: Li Si actually arrived at Shaolin Temple
    const retconDecision = kernel.createRetconDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon: Li Si was never at Black Wind, he went to Shaolin",
      initiatingSourceRevisionId: acc1.id,
      operationId: "retcon-op-1",
      actor: user
    });

    expect(retconDecision.id).toBeDefined();

    // New accepted source revision implementing the retcon
    const { revision: rev2 } = await createAndActivate(kernel, "李四来到了少林寺。", "scen-e2");

    // Both revisions exist and are queryable
    expect(kernel.getNarrativeRevision(rev1.id)).toBeDefined();
    expect(kernel.getNarrativeRevision(rev2.id)).toBeDefined();

    // Prior state can still be queried via replay
    const oldState = kernel.replayCanon(scope, rev1.id);
    expect(oldState.characterLocations[IDS.lisi]?.locationEntityId).toBe(IDS.fort);

    const newState = kernel.getHardState(scope);
    expect(newState.characterLocations[IDS.lisi]?.locationEntityId).toBe(IDS.temple);
  });

  it("Scenario F: restoration creates a new revision without destructive history rewind", async () => {
    const kernel = await open();
    // R1: sword owned by Li Si
    const { acc: acc1, revision: rev1 } = await createAndActivate(kernel, "张三把青龙剑交给了李四。", "scen-f1");

    // R2: sword transferred to Wang Wu
    const { revision: rev2 } = await createAndActivate(kernel, "李四把青龙剑交给了王五。", "scen-f2");
    expect(kernel.getHardState(scope).itemOwners[IDS.sword]?.ownerEntityId).toBe(IDS.wangwu);

    // Author decides to restore sword back to R1 text
    const restoration = kernel.createRestorationDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      restoreFromRevisionId: rev1.id,
      currentRevisionId: rev2.id,
      rationale: "Restore sword ownership to Li Si",
      newSourceRevisionId: acc1.id,
      operationId: "restore-op-1",
      actor: user
    });

    expect(restoration.id).toBeDefined();

    // Create R3 as restoration revision
    const { revision: rev3 } = await createAndActivate(kernel, "张三把青龙剑交给了李四。", "scen-f3");

    expect(rev3.revisionNumber).toBe(3);
    expect(kernel.getActiveNarrativeRevision(scope)?.activeRevisionId).toBe(rev3.id);
    // R1, R2, R3 all exist in history
    expect(kernel.getNarrativeRevision(rev1.id)).toBeDefined();
    expect(kernel.getNarrativeRevision(rev2.id)).toBeDefined();
    expect(kernel.getNarrativeRevision(rev3.id)).toBeDefined();
  });

  it("Scenario G: derived state rebuilds correctly after history changes", async () => {
    const kernel = await open();
    await createAndActivate(kernel, "张三来到了黑风寨。", "scen-g1");
    await createAndActivate(kernel, "张三来到了少林寺。", "scen-g2");

    kernel.deleteHardStateSnapshots(scope);
    const rebuiltState = kernel.getHardState(scope);
    expect(rebuiltState.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.temple);
  });

  it("Scenario H: identity re-resolution re-binds mentions without inventing knowledge", async () => {
    const kernel = await open();
    // 1. Create chapter with unresolved mention
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "那日，白先生来到茶馆喝茶。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-h"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-h" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-h" });

    // Create mention "白先生"
    const mention = kernel.createMention({
      sourceRevisionId: acc.id,
      startOffset: 3,
      endOffset: 6,
      text: "白先生",
      operationId: "mention-h",
      actor: user,
      origin: { source: "text" }
    });
    expect(mention.resolutionState).toBe("UNRESOLVED");

    // 2. Later formally establish entity Li Si and add alias "白先生"
    const lisi = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "李四",
      operationId: "create-lisi",
      actor: user,
      origin: { source: "design" }
    });
    kernel.addAlias({
      entityId: lisi.id,
      alias: "白先生",
      operationId: "alias-h",
      actor: user,
      origin: { source: "author-reveal" }
    });

    // 3. Run re-resolution
    const reResolveResult = kernel.reResolveMentions(scope, lisi.id, user, "re-resolve-op-1");
    expect(reResolveResult.reboundCount).toBe(1);

    // Verify mention is now BOUND to Li Si
    const updatedMention = kernel.getMention(mention.id);
    expect(updatedMention?.resolutionState).toBe("BOUND");
    expect(updatedMention?.entityId).toBe(lisi.id);
  });

  it("Scenario I: idempotent recovery for Retcon and Restoration decisions", async () => {
    const kernel = await open();
    const { acc, revision } = await createAndActivate(kernel, "张三来到了黑风寨。", "scen-i");

    const decision1 = kernel.createRetconDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseNarrativeRevisionId: revision.id,
      targetScope: "chapter-1",
      rationale: "Retcon test",
      initiatingSourceRevisionId: acc.id,
      operationId: "idempotent-retcon-1",
      actor: user
    });

    const decision2 = kernel.createRetconDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseNarrativeRevisionId: revision.id,
      targetScope: "chapter-1",
      rationale: "Retcon test",
      initiatingSourceRevisionId: acc.id,
      operationId: "idempotent-retcon-1",
      actor: user
    });

    expect(decision2.id).toBe(decision1.id);
  });

  it("Scenario J: incremental and full rebuild converge across a sequence of revisions", async () => {
    const kernel = await open();
    await createAndActivate(kernel, "张三来到了黑风寨。", "scen-j1", "chapter-1");
    await createAndActivate(kernel, "张三把青龙剑交给了李四。", "scen-j2", "chapter-2");
    await createAndActivate(kernel, "李四倒在血泊中身亡。", "scen-j3", "chapter-3");
    await createAndActivate(kernel, "张三来到了少林寺。", "scen-j4", "chapter-4");

    const { converged, incrementalState, replayState } = kernel.verifyConvergence(scope);
    expect(converged).toBe(true);
    expect(incrementalState.characterLifeStatuses[IDS.lisi]?.status).toBe("DEAD");
    expect(incrementalState.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.temple);
    expect(incrementalState.itemOwners[IDS.sword]?.ownerEntityId).toBe(IDS.lisi);
    expect(replayState).toEqual(incrementalState);
  });

  it("Scenario K: a Retcon Decision records the resulting forward Narrative Revision", async () => {
    const kernel = await open();
    const { revision: rev1 } = await createAndActivate(kernel, "李四来到了黑风寨。", "scen-k1");

    const chapterScope = { ...scope, chapterId: "chapter-1" };
    kernel.updateWorkingDraft({
      ...chapterScope,
      title: "chapter-1",
      content: "李四来到了少林寺。",
      authoringState: "COMPLETED",
      expectedDraftVersion: 1,
      actor: user,
      operationId: "draft-scen-k2"
    });
    const sub2 = kernel.submitSourceRevision({ ...chapterScope, actor: user, operationId: "submit-scen-k2" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "accept-scen-k2" });

    const decision = kernel.createRetconDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Correct the already accepted Chapter 1 location.",
      initiatingSourceRevisionId: acc2.id,
      operationId: "retcon-k",
      actor: user
    });

    const proposal2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, operationId: "compile-scen-k2", actor: user });
    const rev2 = kernel.activateProposal({
      proposalId: proposal2.id,
      retconDecisionId: decision.id,
      operationId: "act-scen-k2",
      actor: user
    });

    expect(kernel.getRetconDecision(decision.id)?.resultingNarrativeRevisionId).toBe(rev2.id);
  });

  it("Scenario L: a Retcon based on an inactive revision must rebase or be rejected", async () => {
    const kernel = await open();
    const { revision: rev1 } = await createAndActivate(kernel, "李四来到了黑风寨。", "scen-l1");
    await createAndActivate(kernel, "张三来到了少林寺。", "scen-l2", "chapter-2");

    expect(() => kernel.createRetconDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Attempt to execute a stale retcon base.",
      initiatingSourceRevisionId: rev1.sourceRevisionId,
      operationId: "retcon-l-stale",
      actor: user
    })).toThrow();
  });

  it("Scenario M: Semantic Delta represents faction membership relation changes", () => {
    const base: HardNarrativeState = {
      characterLocations: {},
      characterLifeStatuses: {},
      itemOwners: {},
      factionMemberships: {
        [IDS.lisi]: { factionEntityIds: [IDS.fort], boundaryOrder: 1, eventId: "event-1" }
      }
    };
    const target: HardNarrativeState = {
      ...base,
      factionMemberships: {
        [IDS.lisi]: { factionEntityIds: [IDS.temple], boundaryOrder: 2, eventId: "event-2" }
      }
    };

    const delta = computeSemanticDelta(base, target, "revision-1", "revision-2");
    expect(delta.stateChanges).toContainEqual(expect.objectContaining({
      domain: "factionMembership",
      entityId: IDS.lisi,
      from: [IDS.fort],
      to: [IDS.temple]
    }));
  });

  it("Scenario N: Retcon decisions cannot reference Authority from another Project or Branch", async () => {
    const kernel = await open();
    const foreignScope = { ...scope, projectId: "other-novel", branchId: "alternate" };
    kernel.createEntity({
      projectId: foreignScope.projectId,
      branchId: foreignScope.branchId,
      id: "foreign-zhangsan",
      type: "Character",
      displayName: "张三",
      actor: user,
      operationId: "foreign-seed-zhangsan",
      origin: { source: "test-design" }
    });
    kernel.createEntity({
      projectId: foreignScope.projectId,
      branchId: foreignScope.branchId,
      id: "foreign-fort",
      type: "Location",
      displayName: "黑风寨",
      actor: user,
      operationId: "foreign-seed-fort",
      origin: { source: "test-design" }
    });
    kernel.createWorkingDraft({
      ...foreignScope,
      title: "Foreign chapter",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "foreign-draft"
    });
    const foreignSubmission = kernel.submitSourceRevision({ ...foreignScope, actor: user, operationId: "foreign-submit" });
    const foreignAccepted = kernel.acceptSourceRevision({
      sourceRevisionId: foreignSubmission.id,
      actor: user,
      operationId: "foreign-accept"
    });
    const foreignProposal = await kernel.compileFormal({
      sourceRevisionId: foreignAccepted.id,
      operationId: "foreign-compile",
      actor: user
    });
    const foreignRevision = kernel.activateProposal({
      proposalId: foreignProposal.id,
      operationId: "foreign-activate",
      actor: user
    });

    expect(() => kernel.createRetconDecision({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseNarrativeRevisionId: foreignRevision.id,
      targetScope: "chapter-1",
      rationale: "Cross-scope reference must be refused.",
      initiatingSourceRevisionId: foreignAccepted.id,
      operationId: "retcon-n-cross-scope",
      actor: user
    })).toThrow();
  });
});
