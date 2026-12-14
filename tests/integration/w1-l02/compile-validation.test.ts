import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type NarrativeScope,
  NarrativeAuthorityError
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const agent: Actor = { kind: "agent", id: "assistant-1" };
const scope: NarrativeScope = { projectId: "novel-1", branchId: "main", chapterId: "chapter-1" };

describe("W1-L02 Narrative Compile & Validation Pipeline", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-w1-l02-"));
    paths.push(directory);
    const store = new SqliteNarrativeStore(join(directory, "authority.sqlite"));
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    for (const [id, type, displayName] of [
      ["entity-zhangsan", "Character", "张三"],
      ["entity-lisi", "Character", "李四"],
      ["entity-sword", "Item", "青龙剑"],
      ["entity-fort", "Location", "黑风寨"]
    ] as const) {
      kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id, type, displayName, actor: user, operationId: `seed-${id}`, origin: { source: "test-design" } });
    }
    return kernel;
  };

  it("Scenario A: deterministic compile shell produces stable segmentation and anchors", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "第一幕：黑风寨前。\n\n张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-1"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-1" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-1" });

    const proposal1 = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-op-1",
      actor: user
    });

    expect(proposal1.sourceRevisionId).toBe(acc.id);
    expect(proposal1.hardCanonCandidates.length).toBeGreaterThan(0);
    const anchor1 = proposal1.hardCanonCandidates[0]?.evidenceAnchorId;
    expect(anchor1).toBeDefined();

    // Repeat with identical input under different operationId
    const proposal2 = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-op-2",
      actor: user
    });

    expect(proposal2.hardCanonCandidates[0]?.sourceRange).toEqual(proposal1.hardCanonCandidates[0]?.sourceRange);
  });

  it("Scenario B: explicit hard fact candidate preserves EXPLICIT_TEXT basis without mutating Canon", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三把青龙剑交给了李四。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-b"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-b" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-b" });

    const proposal = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-b",
      actor: user
    });

    expect(proposal.hardCanonCandidates).toHaveLength(1);
    const cand = proposal.hardCanonCandidates[0]!;
    expect(cand.eventType).toBe("ItemOwnershipTransferred");
    expect(cand.authorityBasis).toBe("EXPLICIT_TEXT");
    expect(proposal.isEligibleForCommit).toBe(true);

    // Verify Canon was NOT mutated
    const active = kernel.getActiveNarrativeRevision(scope);
    expect(active).toBeNull();
  });

  it("Scenario C: soft semantic assertion remains LLM_INFERENCE and is not promoted to Hard Canon", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三心中感到无比悲凉。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-c"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-c" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-c" });

    const proposal = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-c",
      actor: user
    });

    expect(proposal.hardCanonCandidates).toHaveLength(0);
    expect(proposal.softSemanticAssertions).toHaveLength(1);
    const soft = proposal.softSemanticAssertions[0]!;
    expect(soft.assertionType).toBe("CharacterEmotion");
    expect(soft.authorityBasis).toBe("LLM_INFERENCE");
    expect(soft.confidence).toBeGreaterThan(0.9);
  });

  it("Scenario D: ambiguous identity requires review and can be resolved through author decision", async () => {
    const kernel = await open();
    const first = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "white-1", type: "Character", displayName: "白先生", actor: user, operationId: "entity-white-1", origin: { source: "test-design" } });
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "white-2", type: "Character", displayName: "白先生", actor: user, operationId: "entity-white-2", origin: { source: "test-design" } });
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "白先生悄悄走了进来。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-d"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-d" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-d" });

    // Inject a candidate reference; the resolver discovers both scope-bound entities.
    (kernel.compiler.extractor as any).registerHandler(() => ({
      hardCanonCandidates: [{
        id: "cand-ambiguous-1",
        eventType: "EventOccurred",
        payload: { occurred: true },
        identityReferences: [{ payloadKey: "characterEntityId", mentionText: "白先生", sourceRange: { startOffset: 0, endOffset: 3 } }],
        authorityBasis: "EXPLICIT_TEXT",
        evidenceAnchorId: "mapped-by-compiler",
        sourceRange: { startOffset: 0, endOffset: 10 },
        confidence: 1
      }]
    }));

    // First compile without resolution: should require review
    const proposalUnresolved = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-d1",
      actor: user
    });

    expect(proposalUnresolved.isEligibleForCommit).toBe(false);
    expect(proposalUnresolved.unresolvedFindings.some((f) => f.code === "AMBIGUOUS_IDENTITY")).toBe(true);

    const finding = proposalUnresolved.unresolvedFindings.find((item) => item.code === "AMBIGUOUS_IDENTITY")!;
    const decision = kernel.createFindingDecision({
      findingId: finding.id,
      bundleId: `bundle-compile-d1`,
      proposalId: proposalUnresolved.id,
      sourceRevisionId: acc.id,
      kind: "AUTHOR_DECISION",
      detail: "Select the intended 白先生",
      selectedEntityId: first.id,
      operationId: "decision-d1",
      actor: user
    });

    // Recompile with the immutable decision reference and deterministic revalidation.
    const proposalResolved = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-d2",
      actor: user,
      findingDecisionIds: { [finding.id]: decision.id }
    });

    expect(proposalResolved.isEligibleForCommit).toBe(true);
    expect(proposalResolved.unresolvedFindings).toHaveLength(0);
  });

  it("Scenario E: hard fact conflict against validation context produces BLOCKING finding", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "李四来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-e"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-e" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-e" });

    // Custom extractor asserting Li Si is alive when validation context says DEAD
    (kernel.compiler.extractor as any).registerHandler(() => ({
      hardCanonCandidates: [{
        id: "cand-conflict-1",
        eventType: "CharacterLifeStatusChanged",
        payload: { status: "ALIVE" },
        identityReferences: [{ payloadKey: "characterEntityId", mentionText: "李四", sourceRange: { startOffset: 0, endOffset: 2 } }],
        authorityBasis: "EXPLICIT_TEXT",
        evidenceAnchorId: "dummy-anchor",
        sourceRange: { startOffset: 0, endOffset: 2 },
        confidence: 1.0
      }]
    }));

    const proposal = await kernel.compileFormal(
      { sourceRevisionId: acc.id, operationId: "compile-e", actor: user },
      { knownHardFacts: { "lifeStatus:entity-lisi": "DEAD" } }
    );

    expect(proposal.isEligibleForCommit).toBe(false);
    expect(proposal.unresolvedFindings.some((f) => f.severity === "BLOCKING" && f.code === "HARD_FACT_CONTRADICTION")).toBe(true);
  });

  it("Scenario F: Preview Compile operates on Draft text without granting authority", async () => {
    const kernel = await open();
    const draftContent = "张三把青龙剑交给了李四。";
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1 Draft",
      content: draftContent,
      authoringState: "IN_PROGRESS",
      actor: user,
      operationId: "draft-f"
    });

    const previewBundle = await kernel.compilePreview({
      scope,
      content: draftContent,
      operationId: "preview-f",
      actor: user
    });

    expect(previewBundle.isPreview).toBe(true);
    expect(previewBundle.sourceRevisionId).toBeNull();
    expect(previewBundle.hardCanonCandidates).toHaveLength(1);

    // Verify no accepted revision or canon exists
    expect(kernel.getCurrentAcceptedSourceRevision(scope)).toBeNull();
    expect(kernel.getActiveNarrativeRevision(scope)).toBeNull();
  });

  it("Scenario G: model/compiler version change preserves both result histories", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-g"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-g" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-g" });

    await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-v1",
      compilerVersion: "1.0.0",
      actor: user
    });

    await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-v2",
      compilerVersion: "2.0.0",
      actor: user
    });

    const bundle1 = kernel.getCandidateBundle("bundle-compile-v1");
    const bundle2 = kernel.getCandidateBundle("bundle-compile-v2");

    expect(bundle1?.provenance.compilerVersion).toBe("1.0.0");
    expect(bundle2?.provenance.compilerVersion).toBe("2.0.0");
    expect(bundle1?.id).not.toBe(bundle2?.id);
  });

  it("Scenario H: crash/retry returns identical idempotent proposal", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({
      ...scope,
      title: "Ch1",
      content: "张三来到了黑风寨。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-h"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "submit-h" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "accept-h" });

    const first = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-retry-1",
      actor: user
    });

    const second = await kernel.compileFormal({
      sourceRevisionId: acc.id,
      operationId: "compile-retry-1",
      actor: user
    });

    expect(second.id).toBe(first.id);
    expect(second.compileOperationId).toBe(first.compileOperationId);
  });
});
