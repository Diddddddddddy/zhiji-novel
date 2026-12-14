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

const user: Actor = { kind: "user", id: "author-1" };
const scope: NarrativeScope = { projectId: "novel-retcon", branchId: "main", chapterId: "chapter-1" };
const branchScope: ProjectBranch = { projectId: scope.projectId, branchId: scope.branchId };

describe("W1-L04 / P2: Retcon Effective History & Chapter Boundary Ordering", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-retcon-p2-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    // Seed entities
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-zhangsan",
      type: "Character",
      displayName: "张三",
      actor: user,
      operationId: "seed-zhangsan",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-lisi",
      type: "Character",
      displayName: "李四",
      actor: user,
      operationId: "seed-lisi",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-sword",
      type: "Item",
      displayName: "青龙剑",
      actor: user,
      operationId: "seed-sword",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-temple",
      type: "Location",
      displayName: "少林寺",
      actor: user,
      operationId: "seed-temple",
      origin: { source: "test" }
    });

    return kernel;
  };

  it("Scenario 1: Retcon supersedes old chapter events and purges eliminated state without mutating historical ledger", async () => {
    const kernel = await open();

    // 1. Author writes chapter 1: Zhang San gives sword to Li Si
    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1: The Gift",
      content: "张三来到了少林寺。\n\n张三把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-ch1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "sub-ch1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "acc-ch1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, actor: user, operationId: "comp-ch1" });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, actor: user, operationId: "act-ch1" });

    expect(rev1.revisionNumber).toBe(1);
    const state1 = kernel.getHardState(branchScope);
    expect(state1.itemOwners["ent-sword"]?.ownerEntityId).toBe("ent-lisi");

    // 2. Author creates preview impact report and retcon decision for Chapter 1
    const draft1 = kernel.getWorkingDraft(scope)!;
    kernel.updateWorkingDraft({
      ...scope,
      title: "Chapter 1: The Solitary Path",
      content: "张三来到了少林寺。", // Sword is no longer given to Li Si
      authoringState: "COMPLETED",
      expectedDraftVersion: draft1.draftVersion,
      actor: user,
      operationId: "draft-ch1-retcon"
    });
    const sub2 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "sub-ch1-retcon" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "acc-ch1-retcon" });
    const prop2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, actor: user, operationId: "comp-ch1-retcon" });

    const previewImpact = kernel.previewImpact(prop2);
    const retconDecision = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev1.id,
      targetScope: "chapter-1",
      rationale: "Retcon: Li Si never received the sword in Chapter 1",
      initiatingSourceRevisionId: acc2.id,
      previewImpactReportId: previewImpact.id,
      actor: user,
      operationId: "retcon-dec-1"
    });

    // 3. Activate Retcon
    const rev2 = kernel.activateProposal({
      proposalId: prop2.id,
      retconDecisionId: retconDecision.id,
      actor: user,
      operationId: "act-ch1-retcon"
    });
    expect(rev2.revisionNumber).toBe(2);

    // 4. Invariant: Current effective state NO LONGER has the sword owned by Li Si
    const state2 = kernel.getHardState(branchScope);
    expect(state2.itemOwners["ent-sword"]).toBeUndefined();
    expect(state2.characterLocations["ent-zhangsan"]?.locationEntityId).toBe("ent-temple");

    // 5. Invariant: Querying effective events at rev2 excludes superseded sword transfer
    const effectiveEventsRev2 = kernel.listEffectiveCanonEvents(branchScope, rev2.id);
    expect(effectiveEventsRev2.some((e) => e.eventType === "ItemOwnershipTransferred")).toBe(false);

    // 6. Invariant: Historical query at rev1 STILL preserves the original event immutably
    const effectiveEventsRev1 = kernel.listEffectiveCanonEvents(branchScope, rev1.id);
    expect(effectiveEventsRev1.some((e) => e.eventType === "ItemOwnershipTransferred")).toBe(true);

    // 7. Invariant: Raw ledger still contains all events immutably
    const rawEventsRev1 = kernel.listCanonEvents(rev1.id);
    expect(rawEventsRev1.length).toBeGreaterThan(0);

    // 8. Invariant: Disposable snapshot deletion and convergence verification passes
    kernel.deleteHardStateSnapshots(branchScope);
    const { converged, replayState } = kernel.verifyConvergence(branchScope);
    expect(converged).toBe(true);
    expect(replayState.itemOwners["ent-sword"]).toBeUndefined();
  });

  it("Scenario 2: Stable narrative chapter ordering handles non-numeric and arbitrary chapter identifiers", async () => {
    const kernel = await open();

    // Register arbitrary chapter sequence: prologue -> act1-ch1 -> act1-climax
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "prologue",
      narrativeOrder: 1,
      title: "Prologue: Ancient Whispers",
      createdAt: Date.now()
    });
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "act1-ch1",
      narrativeOrder: 10,
      title: "Act 1: Arrival",
      createdAt: Date.now()
    });
    kernel.registerChapterOrder({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "act1-climax",
      narrativeOrder: 20,
      title: "Act 1: Climax",
      createdAt: Date.now()
    });

    const catalog = kernel.listChapterCatalog(branchScope);
    expect(catalog.length).toBe(3);
    expect(catalog[0]?.chapterId).toBe("prologue");
    expect(catalog[1]?.chapterId).toBe("act1-ch1");
    expect(catalog[2]?.chapterId).toBe("act1-climax");

    // Author writes in prologue
    kernel.createWorkingDraft({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "prologue",
      title: "Prologue",
      content: "张三来到了少林寺。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-prologue"
    });
    const subPro = kernel.submitSourceRevision({ projectId: scope.projectId, branchId: scope.branchId, chapterId: "prologue", actor: user, operationId: "sub-prologue" });
    const accPro = kernel.acceptSourceRevision({ sourceRevisionId: subPro.id, actor: user, operationId: "acc-prologue" });
    const propPro = await kernel.compileFormal({ sourceRevisionId: accPro.id, actor: user, operationId: "comp-prologue" });
    const revPro = kernel.activateProposal({ proposalId: propPro.id, actor: user, operationId: "act-prologue" });

    const effective = kernel.listEffectiveCanonEvents(branchScope, revPro.id, { chapterId: "prologue" });
    expect(effective.length).toBe(1);
    expect(effective[0]?.narrativeBoundary.chapterId).toBe("prologue");
  });
});
