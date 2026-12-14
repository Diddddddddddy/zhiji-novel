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
const scopeCh1: NarrativeScope = { projectId: "novel-e2e", branchId: "main", chapterId: "prologue" };
const scopeCh2: NarrativeScope = { projectId: "novel-e2e", branchId: "main", chapterId: "act1" };
const branchScope: ProjectBranch = { projectId: "novel-e2e", branchId: "main" };

describe("W2-E2E / P2: Retcon Context Refresh & Pipeline Integration", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  const setupE2EEnvironment = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-retcon-ctx-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    // Register arbitrary non-numeric chapter identifiers into catalog
    kernel.registerChapterOrder({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      chapterId: "prologue",
      narrativeOrder: 10,
      title: "Prologue",
      createdAt: Date.now()
    });
    kernel.registerChapterOrder({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      chapterId: "act1",
      narrativeOrder: 20,
      title: "Act 1: The Journey",
      createdAt: Date.now()
    });

    // Seed entities
    kernel.createEntity({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      id: "ent-alice",
      type: "Character",
      displayName: "爱丽丝",
      actor: user,
      operationId: "seed-alice",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      id: "ent-bob",
      type: "Character",
      displayName: "李四",
      actor: user,
      operationId: "seed-bob",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      id: "ent-sword",
      type: "Item",
      displayName: "青龙剑",
      actor: user,
      operationId: "seed-sword",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      id: "ent-temple",
      type: "Location",
      displayName: "少林寺",
      actor: user,
      operationId: "seed-temple",
      origin: { source: "test" }
    });
    kernel.createEntity({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      id: "ent-fortress",
      type: "Location",
      displayName: "黑风寨",
      actor: user,
      operationId: "seed-fortress",
      origin: { source: "test" }
    });

    return { kernel, dbPath };
  };

  it("Scenario 1: Full lifecycle: Source -> Compile -> Activate -> Retcon -> Derived Work -> Context Compiler clean cache", async () => {
    const { kernel } = await setupE2EEnvironment();

    // 1. Prologue: Alice arrives at Temple and gives sword to Bob
    kernel.createWorkingDraft({
      ...scopeCh1,
      title: "Prologue: Sacred Grounds",
      content: "爱丽丝来到了少林寺。\n\n爱丽丝把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-prologue"
    });
    const sub1 = kernel.submitSourceRevision({ ...scopeCh1, actor: user, operationId: "sub-prologue" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "acc-prologue" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, actor: user, operationId: "comp-prologue" });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, actor: user, operationId: "act-prologue" });

    expect(rev1.revisionNumber).toBe(1);

    // Context package compiled for Prologue at rev 1
    const ctxPrologueRev1 = kernel.contextCompiler.compile({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      canonRevisionId: rev1.id,
      boundaryChapterId: "prologue",
      profile: "WRITER"
    });

    // Contains sword transfer
    expect(ctxPrologueRev1.items.some((item) => item.summary.includes("ItemOwnershipTransferred") || item.detail.includes("ent-sword"))).toBe(true);

    // 2. Act 1: Alice arrives at Fortress
    kernel.createWorkingDraft({
      ...scopeCh2,
      title: "Act 1: Into the Shadows",
      content: "爱丽丝来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-act1"
    });
    const sub2 = kernel.submitSourceRevision({ ...scopeCh2, actor: user, operationId: "sub-act1" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "acc-act1" });
    const prop2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, actor: user, operationId: "comp-act1" });
    const rev2 = kernel.activateProposal({ proposalId: prop2.id, actor: user, operationId: "act-act1" });

    expect(rev2.revisionNumber).toBe(2);

    // Context package compiled for Act 1 at rev 2
    const ctxAct1Rev2 = kernel.contextCompiler.compile({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      canonRevisionId: rev2.id,
      boundaryChapterId: "act1",
      profile: "WRITER"
    });

    // Invariant: Act 1 context sees Alice at Fortress AND Bob holding the sword
    expect(ctxAct1Rev2.items.some((item) => item.summary.includes("ItemOwnershipTransferred") || item.detail.includes("ent-sword"))).toBe(true);
    expect(ctxAct1Rev2.items.some((item) => item.detail.includes("ent-fortress"))).toBe(true);

    // 3. RETCON Prologue: Alice arrives at temple, but NEVER gives sword to Bob
    const draftPro = kernel.getWorkingDraft(scopeCh1)!;
    kernel.updateWorkingDraft({
      ...scopeCh1,
      title: "Prologue: Solitary Keeper",
      content: "爱丽丝来到了少林寺。", // Sword transfer removed!
      authoringState: "COMPLETED",
      expectedDraftVersion: draftPro.draftVersion,
      actor: user,
      operationId: "draft-prologue-retcon"
    });
    const sub3 = kernel.submitSourceRevision({ ...scopeCh1, actor: user, operationId: "sub-prologue-retcon" });
    const acc3 = kernel.acceptSourceRevision({ sourceRevisionId: sub3.id, actor: user, operationId: "acc-prologue-retcon" });
    const prop3 = await kernel.compileFormal({ sourceRevisionId: acc3.id, actor: user, operationId: "comp-prologue-retcon" });

    const previewImpact = kernel.previewImpact(prop3);
    const retconDecision = kernel.createRetconDecision({
      ...branchScope,
      baseNarrativeRevisionId: rev2.id,
      targetScope: "prologue",
      rationale: "Retcon: Alice kept the sword in prologue",
      initiatingSourceRevisionId: acc3.id,
      previewImpactReportId: previewImpact.id,
      actor: user,
      operationId: "retcon-dec-prologue"
    });

    // Activate Retcon -> rev 3
    const rev3 = kernel.activateProposal({
      proposalId: prop3.id,
      retconDecisionId: retconDecision.id,
      actor: user,
      operationId: "act-prologue-retcon"
    });
    expect(rev3.revisionNumber).toBe(3);

    // 4. Invariant: Post-activation derived work completed successfully
    const readinessRev3 = kernel.getDerivedReadiness(branchScope, rev3.id);
    expect(readinessRev3.status).toBe("READY");
    expect(readinessRev3.items.every((i) => i.status === "COMPLETED")).toBe(true);

    // 5. Invariant: Context Compiler compiled for Act 1 on current active rev (rev 3)
    // MUST NOT serve stale cached data and MUST NOT include superseded sword transfer!
    const ctxAct1Rev3 = kernel.contextCompiler.compile({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      boundaryChapterId: "act1",
      profile: "WRITER"
    });

    // Sword transfer is purged!
    expect(ctxAct1Rev3.items.some((item) => item.summary.includes("ItemOwnershipTransferred") || item.detail.includes("ent-sword"))).toBe(false);
    // Location at fortress in Act 1 is still preserved!
    expect(ctxAct1Rev3.items.some((item) => item.detail.includes("ent-fortress"))).toBe(true);

    // 6. Invariant: Historical query for rev 1 remains immutable
    const ctxHistRev1 = kernel.contextCompiler.compile({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      canonRevisionId: rev1.id,
      boundaryChapterId: "prologue",
      profile: "WRITER"
    });
    expect(ctxHistRev1.items.some((item) => item.summary.includes("ItemOwnershipTransferred") || item.detail.includes("ent-sword"))).toBe(true);
  });

  it("Scenario 2: ProfileRules future chapter boundary filtering with arbitrary chapter catalog ordering", async () => {
    const { kernel } = await setupE2EEnvironment();

    // Compile Prologue
    kernel.createWorkingDraft({
      ...scopeCh1,
      title: "Prologue",
      content: "爱丽丝来到了少林寺。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-pro"
    });
    const sub1 = kernel.submitSourceRevision({ ...scopeCh1, actor: user, operationId: "sub-pro" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "acc-pro" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, actor: user, operationId: "comp-pro" });
    kernel.activateProposal({ proposalId: prop1.id, actor: user, operationId: "act-pro" });

    // Compile Act 1
    kernel.createWorkingDraft({
      ...scopeCh2,
      title: "Act 1",
      content: "爱丽丝来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-act"
    });
    const sub2 = kernel.submitSourceRevision({ ...scopeCh2, actor: user, operationId: "sub-act" });
    const acc2 = kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, actor: user, operationId: "acc-act" });
    const prop2 = await kernel.compileFormal({ sourceRevisionId: acc2.id, actor: user, operationId: "comp-act" });
    const rev2 = kernel.activateProposal({ proposalId: prop2.id, actor: user, operationId: "act-act" });

    // When compiling context for Prologue at rev2, Act 1 events MUST be filtered out as future canon!
    const ctxForPrologue = kernel.contextCompiler.compile({
      projectId: branchScope.projectId,
      branchId: branchScope.branchId,
      canonRevisionId: rev2.id,
      boundaryChapterId: "prologue",
      profile: "WRITER"
    });

    // Prologue context must see Temple, but NOT Fortress!
    expect(ctxForPrologue.items.some((item) => item.detail.includes("ent-temple"))).toBe(true);
    expect(ctxForPrologue.items.some((item) => item.detail.includes("ent-fortress"))).toBe(false);
  });
});
