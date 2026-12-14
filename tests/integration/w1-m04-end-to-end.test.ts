import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type NarrativeScope,
  type ProjectBranch
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-kelvin" };
const scope: NarrativeScope = { projectId: "novel-m04", branchId: "main", chapterId: "chapter-1" };
const branchScope: ProjectBranch = { projectId: "novel-m04", branchId: "main" };
const IDS = {
  zhangsan: "entity-zhangsan",
  lisi: "entity-lisi",
  wangwu: "entity-wangwu",
  sword: "entity-sword",
  fort: "entity-fort",
  temple: "entity-temple"
} as const;

describe("M04 End-to-End Authority Loop (W1-L01 through W1-L04)", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-m04-e2e-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    return kernel;
  };

  it("executes the full authoring -> compile -> canon -> retcon/restoration -> convergence cycle", async () => {
    const kernel = await open();

    // =========================================================================
    // STEP 1: W1-L01 - Working Draft & Accepted Source Revision
    // =========================================================================
    // Chapter 1: Zhang San arrives at Black Wind with the Dragon Sword
    const draft1 = kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1: Arrival at Black Wind",
      content: "张三来到了黑风寨。\n\n张三手握青龙剑，立于山门前。",
      authoringState: "IN_PROGRESS",
      actor: user,
      operationId: "e2e-draft-1"
    });
    expect(draft1.draftVersion).toBe(1);

    const updatedDraft1 = kernel.updateWorkingDraft({
      ...scope,
      content: "张三来到了黑风寨。\n\n张三把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      expectedDraftVersion: 1,
      actor: user,
      operationId: "e2e-draft-update-1"
    });
    expect(updatedDraft1.draftVersion).toBe(2);

    const sub1 = kernel.submitSourceRevision({
      ...scope,
      draftVersion: 2,
      actor: user,
      operationId: "e2e-submit-1"
    });
    expect(sub1.state).toBe("READY_FOR_REVIEW");

    const acc1 = kernel.acceptSourceRevision({
      sourceRevisionId: sub1.id,
      actor: user,
      operationId: "e2e-accept-1"
    });
    expect(acc1.state).toBe("ACCEPTED");

    // Stable Entities and Mentions
    const charZhang = kernel.createEntity({
      ...branchScope,
      id: IDS.zhangsan,
      type: "Character",
      displayName: "张三",
      operationId: "create-ent-zhang",
      actor: user
    });
    const charLi = kernel.createEntity({
      ...branchScope,
      id: IDS.lisi,
      type: "Character",
      displayName: "李四",
      operationId: "create-ent-li",
      actor: user
    });
    const itemSword = kernel.createEntity({
      ...branchScope,
      id: IDS.sword,
      type: "Item",
      displayName: "青龙剑",
      operationId: "create-ent-sword",
      actor: user
    });
    const fort = kernel.createEntity({ ...branchScope, id: IDS.fort, type: "Location", displayName: "黑风寨", operationId: "create-ent-fort", actor: user });
    const temple = kernel.createEntity({ ...branchScope, id: IDS.temple, type: "Location", displayName: "少林寺", operationId: "create-ent-temple", actor: user });
    const charWang = kernel.createEntity({ ...branchScope, id: IDS.wangwu, type: "Character", displayName: "王五", operationId: "create-ent-wang", actor: user });
    expect(fort.id).toBe(IDS.fort);
    expect(temple.id).toBe(IDS.temple);
    expect(charWang.id).toBe(IDS.wangwu);
    expect(charZhang.id).toBeDefined();
    expect(charLi.id).toBeDefined();
    expect(itemSword.id).toBeDefined();

    // =========================================================================
    // STEP 2: W1-L02 - Deterministic Compilation & Strict Validation
    // =========================================================================
    const proposal1 = await kernel.compileFormal({
      sourceRevisionId: acc1.id,
      operationId: "e2e-compile-1",
      actor: user
    });

    expect(proposal1.sourceRevisionId).toBe(acc1.id);
    expect(proposal1.isEligibleForCommit).toBe(true);
    expect(proposal1.hardCanonCandidates.length).toBeGreaterThanOrEqual(2);
    // Candidates should include Location and Item transfer
    expect(proposal1.hardCanonCandidates.some((c) => c.eventType === "CharacterLocationChanged")).toBe(true);
    expect(proposal1.hardCanonCandidates.some((c) => c.eventType === "ItemOwnershipTransferred")).toBe(true);

    // Verify Read Boundary encapsulation: write-capable store is not exposed
    expect((kernel as unknown as { store?: unknown }).store).toBeUndefined();
    const readBoundary = kernel.getReadBoundary();
    expect(readBoundary.getWorkingDraft(scope)?.draftVersion).toBe(2);

    // =========================================================================
    // STEP 3: W1-L03 - Canon Activation & Deterministic Hard State
    // =========================================================================
    const rev1 = kernel.activateProposal({
      proposalId: proposal1.id,
      operationId: "e2e-activate-1",
      actor: user
    });
    expect(rev1.revisionNumber).toBe(1);

    const active1 = kernel.getActiveNarrativeRevision(branchScope);
    expect(active1?.activeRevisionId).toBe(rev1.id);

    // Verify State Projection from Canon Events
    const state1 = kernel.getHardState(branchScope);
    expect(state1.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.fort);
    expect(state1.itemOwners[IDS.sword]?.ownerEntityId).toBe(IDS.lisi);

    // Verify Canon Events are immutable
    const events1 = kernel.listCanonEvents(rev1.id);
    expect(events1.length).toBe(proposal1.hardCanonCandidates.length);

    // =========================================================================
    // STEP 4: W1-L04 - Causal Dependency Edges & Downstream Chapter
    // =========================================================================
    // Chapter 2: Li Si falls in battle
    const ch2Scope = { ...scope, chapterId: "chapter-2" };
    kernel.createWorkingDraft({
      ...ch2Scope,
      title: "Chapter 2: Ambush",
      content: "李四倒在血泊中身亡。\n\n李四把青龙剑交给了王五。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "e2e-draft-2"
    });
    const sub2 = kernel.submitSourceRevision({ ...ch2Scope, actor: user, operationId: "e2e-submit-2" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "e2e-accept-2" });
    const proposal2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, operationId: "e2e-compile-2", actor: user });
    const rev2 = kernel.activateProposal({ proposalId: proposal2.id, operationId: "e2e-activate-2", actor: user });
    expect(rev2.revisionNumber).toBe(2);

    // Create Causal Dependency Edges:
    // 1. Chapter 3 depends on Li Si being alive
    kernel.createDependencyEdge({
      ...branchScope,
      upstreamId: IDS.lisi,
      upstreamKind: "ENTITY",
      downstreamId: "chapter-3-quest",
      downstreamKind: "CHAPTER",
      edgeKind: "REQUIRES",
      reason: "Li Si must be alive to guide the party through the forest",
      operationId: "edge-lisi-quest",
      actor: user
    });

    // 2. Chapter 4 climax depends on Chapter 3 quest
    kernel.createDependencyEdge({
      ...branchScope,
      upstreamId: "chapter-3-quest",
      upstreamKind: "CHAPTER",
      downstreamId: "chapter-4-climax",
      downstreamKind: "CHAPTER",
      edgeKind: "DEPENDS_ON",
      reason: "Climax occurs at the secret cave revealed in quest",
      operationId: "edge-quest-climax",
      actor: user
    });

    // Post-activation impact of Rev 2 (Li Si's death)
    const impact2 = kernel.computePostActivationImpact(rev2.id);
    expect(impact2.isPreview).toBe(false);
    expect(impact2.delta.stateChanges.some((s) => s.to === "DEAD")).toBe(true);

    // Blast radius: chapter-3-quest must be INVALIDATED because it REQUIRES Li Si
    const questItem = impact2.items.find((i) => i.targetId === "chapter-3-quest");
    expect(questItem).toBeDefined();
    expect(questItem?.severity).toBe("INVALIDATED");

    // chapter-4-climax must be HIGH_RISK because it DEPENDS_ON an invalidated chapter
    const climaxItem = impact2.items.find((i) => i.targetId === "chapter-4-climax");
    expect(climaxItem).toBeDefined();
    expect(climaxItem?.severity).toBe("RECHECK");

    // =========================================================================
    // STEP 5: W1-L04 - Preview Impact of Proposed Retcon (Non-Authoritative)
    // =========================================================================
    // Author explores retconning Chapter 1: Zhang San arrived at Shaolin Temple instead of Black Wind
    const ch1Draft = kernel.getWorkingDraft(scope)!;
    kernel.updateWorkingDraft({
      ...scope,
      title: "Chapter 1: Shaolin Path",
      content: "张三来到了少林寺。\n\n张三把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      expectedDraftVersion: ch1Draft.draftVersion,
      actor: user,
      operationId: "e2e-draft-preview"
    });
    const subPreview = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "e2e-submit-preview" });
    const accPreview = kernel.acceptSourceRevision({ sourceRevisionId: subPreview.id, actor: user, operationId: "e2e-accept-preview" });
    const previewProposal = await kernel.compileFormal({ sourceRevisionId: accPreview.id, operationId: "e2e-compile-preview", actor: user });

    const previewReport = kernel.previewImpact(previewProposal);
    expect(previewReport.isPreview).toBe(true);
    expect(previewReport.delta.stateChanges.some((sc) => sc.domain === "characterLocation" && sc.to === IDS.temple)).toBe(true);

    // Invariant: Canon state and active revision remain unchanged by preview!
    expect(kernel.getActiveNarrativeRevision(branchScope)?.activeRevisionId).toBe(rev2.id);
    expect(kernel.getHardState(branchScope).characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.fort);

    // =========================================================================
    // STEP 6: W1-L04 - Retcon Decision & Forward Revision
    // =========================================================================
    const retconDecision = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev2.id,
      targetScope: "chapter-1",
      rationale: "Retcon Black Wind to Shaolin to align with master plan",
      initiatingSourceRevisionId: accPreview.id,
      operationId: "retcon-decision-1",
      actor: user
    });
    expect(retconDecision.id).toBeDefined();

    // Activate the Retcon as Rev 3
    const rev3 = kernel.activateProposal({
      proposalId: previewProposal.id,
      operationId: "e2e-activate-retcon",
      actor: user
    });
    expect(rev3.revisionNumber).toBe(3);
    expect(kernel.getActiveNarrativeRevision(branchScope)?.activeRevisionId).toBe(rev3.id);

    // Current Canon now reflects Shaolin
    const state3 = kernel.getHardState(branchScope);
    expect(state3.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.temple);

    // Historical revisions remain preserved and replayable
    const stateAtRev1 = kernel.replayCanon(branchScope, rev1.id);
    expect(stateAtRev1.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.fort);

    // =========================================================================
    // STEP 7: W1-L04 - Restoration Decision & Forward Revision
    // =========================================================================
    // Author decides to restore sword ownership to Wang Wu explicitly
    const restoreDecision = kernel.createRestorationDecision({
      ...branchScope,
      restoreFromRevisionId: rev2.id,
      currentRevisionId: rev3.id,
      rationale: "Restore Wang Wu as sword owner after retcon",
      newSourceRevisionId: acc2.id,
      operationId: "restore-decision-1",
      actor: user
    });
    expect(restoreDecision.id).toBeDefined();

    // Rev 4 forward activation
    const restoreProposal = await kernel.compileFormal({
      sourceRevisionId: acc2.id,
      operationId: "e2e-compile-restore",
      actor: user
    });
    const rev4 = kernel.activateProposal({
      proposalId: restoreProposal.id,
      operationId: "e2e-activate-restoration",
      restorationDecisionId: restoreDecision.id,
      actor: user
    });
    expect(rev4.revisionNumber).toBe(4);
    expect(kernel.getActiveNarrativeRevision(branchScope)?.activeRevisionId).toBe(rev4.id);

    // All revisions exist immutably in SQLite
    expect(kernel.getNarrativeRevision(rev1.id)).toBeDefined();
    expect(kernel.getNarrativeRevision(rev2.id)).toBeDefined();
    expect(kernel.getNarrativeRevision(rev3.id)).toBeDefined();
    expect(kernel.getNarrativeRevision(rev4.id)).toBeDefined();

    // =========================================================================
    // STEP 8: Convergence Proof - Disposable Snapshots & Replay Convergence
    // =========================================================================
    // Delete all snapshots to simulate cold cache recovery
    kernel.deleteHardStateSnapshots(branchScope);

    const { converged, incrementalState, replayState } = kernel.verifyConvergence(branchScope);
    expect(converged).toBe(true);
    expect(incrementalState.characterLocations[IDS.zhangsan]?.locationEntityId).toBe(IDS.temple);
    expect(incrementalState.characterLifeStatuses[IDS.lisi]?.status).toBe("DEAD");
    expect(incrementalState.itemOwners[IDS.sword]?.ownerEntityId).toBe(IDS.wangwu);
    expect(replayState).toEqual(incrementalState);
  });
});
