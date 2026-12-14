import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import {
  NarrativeKernel,
  type Actor,
  type NarrativeScope,
  type ProjectBranch,
  type DeterministicRuleExtractor
} from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const scope: NarrativeScope = { projectId: "novel-knowledge", branchId: "main", chapterId: "chapter-1" };
const branchScope: ProjectBranch = { projectId: scope.projectId, branchId: scope.branchId };

describe("W2-L03 / P2: Knowledge History Rebuild & Retcon Safety", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const k of kernels.splice(0)) {
      k.close();
    }
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  const setupTestEnvironment = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-knowledge-rebuild-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const store = new SqliteNarrativeStore(dbPath);
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    // Register custom extraction handler for secret knowledge discovery
    const extractor = kernel.compiler.extractor as DeterministicRuleExtractor;
    extractor.registerHandler((content, segments) => {
      if (content.includes("得知了密室的秘密")) {
        const seg = segments.find((s) => s.text.includes("得知了密室的秘密")) ?? segments[0]!;
        return {
          hardCanonCandidates: [
            {
              id: "cand-secret-chamber",
              eventType: "SecretDiscovered" as any,
              payload: {
                characterEntityId: "ent-alice",
                propositionId: "prop-secret-chamber",
                epistemicState: "KNOWS",
                disclosedToReader: true,
                readerEpistemicState: "KNOWS"
              },
              identityReferences: [
                {
                  payloadKey: "characterEntityId",
                  mentionText: "爱丽丝",
                  sourceRange: { startOffset: seg.startOffset, endOffset: seg.startOffset + 3 }
                }
              ],
              authorityBasis: "EXPLICIT_TEXT",
              evidenceAnchorId: `anchor-seg-${seg.startOffset}`,
              sourceRange: { startOffset: seg.startOffset, endOffset: seg.endOffset },
              confidence: 1.0,
              riskLevel: "LOW"
            }
          ]
        };
      }
      return {};
    });

    // Seed entities
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      id: "ent-alice",
      type: "Character",
      displayName: "爱丽丝",
      actor: user,
      operationId: "seed-alice",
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

    return { kernel, dbPath };
  };

  it("Scenario 1: Retcon supersedes chapter containing knowledge acquisition; rebuildProjections does NOT resurrect superseded knowledge into SQLite", async () => {
    const { kernel, dbPath } = await setupTestEnvironment();

    // 1. Author writes Chapter 1 where Alice learns the secret chamber
    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1: The Discovery",
      content: "爱丽丝来到了少林寺。\n\n爱丽丝得知了密室的秘密。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-ch1"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "sub-ch1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, actor: user, operationId: "acc-ch1" });
    const prop1 = await kernel.compileFormal({ sourceRevisionId: acc1.id, actor: user, operationId: "comp-ch1" });
    const rev1 = kernel.activateProposal({ proposalId: prop1.id, actor: user, operationId: "act-ch1" });

    // Invariant 1: In rev 1, Alice and reader both have KNOWS epistemic state for the secret
    const charKnowledge1 = kernel.knowledgeProjector.getCharacterKnowledge(branchScope, "ent-alice", "prop-secret-chamber");
    expect(charKnowledge1).not.toBeNull();
    expect(charKnowledge1?.state).toBe("KNOWS");

    const readerKnowledge1 = kernel.knowledgeProjector.getReaderKnowledge(branchScope, "prop-secret-chamber");
    expect(readerKnowledge1).not.toBeNull();
    expect(readerKnowledge1?.state).toBe("KNOWS");

    // Invariant 2: Derived work for rev 1 was automatically executed and is ready
    const readiness1 = kernel.getDerivedReadiness(branchScope, rev1.id);
    expect(readiness1.status).toBe("READY");
    expect(readiness1.items.length).toBe(4);
    expect(readiness1.items.every((i) => i.status === "COMPLETED")).toBe(true);

    // 2. Author performs Retcon on Chapter 1: Alice never discovers the secret
    const draft1 = kernel.getWorkingDraft(scope)!;
    kernel.updateWorkingDraft({
      ...scope,
      title: "Chapter 1: The Quiet Temple",
      content: "爱丽丝来到了少林寺。", // Knowledge event omitted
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
      rationale: "Retcon: Alice never discovered the secret chamber",
      initiatingSourceRevisionId: acc2.id,
      previewImpactReportId: previewImpact.id,
      actor: user,
      operationId: "retcon-dec-ch1"
    });

    // Activate Retcon -> rev 2
    const rev2 = kernel.activateProposal({
      proposalId: prop2.id,
      retconDecisionId: retconDecision.id,
      actor: user,
      operationId: "act-ch1-retcon"
    });
    expect(rev2.revisionNumber).toBe(2);

    // Invariant 3: Immediately post-activation, post-activation derived work ran and projections are purged
    const charKnowledge2 = kernel.knowledgeProjector.getCharacterKnowledge(branchScope, "ent-alice", "prop-secret-chamber");
    expect(charKnowledge2).toBeNull();

    const readerKnowledge2 = kernel.knowledgeProjector.getReaderKnowledge(branchScope, "prop-secret-chamber");
    expect(readerKnowledge2).toBeNull();

    // Invariant 4: Explicit rebuildProjections does NOT restore the superseded knowledge!
    const rebuildResult = kernel.rebuildTemporalKnowledge(branchScope, rev2.id);
    expect(rebuildResult.characterRecords).toBe(0);
    expect(rebuildResult.readerRecords).toBe(0);

    expect(kernel.knowledgeProjector.getCharacterKnowledge(branchScope, "ent-alice", "prop-secret-chamber")).toBeNull();
    expect(kernel.knowledgeProjector.getReaderKnowledge(branchScope, "prop-secret-chamber")).toBeNull();

    // Invariant 5: Restarting the kernel with cold SQLite store does NOT leak superseded knowledge
    const storeReopened = new SqliteNarrativeStore(dbPath);
    const kernelReopened = new NarrativeKernel(storeReopened);
    kernels.push(kernelReopened);

    expect(kernelReopened.knowledgeProjector.getCharacterKnowledge(branchScope, "ent-alice", "prop-secret-chamber")).toBeNull();
    expect(kernelReopened.knowledgeProjector.getReaderKnowledge(branchScope, "prop-secret-chamber")).toBeNull();

    // Rebuild on reopened store also strictly respects effective events
    const coldRebuild = kernelReopened.rebuildTemporalKnowledge(branchScope);
    expect(coldRebuild.characterRecords).toBe(0);
    expect(kernelReopened.knowledgeProjector.getCharacterKnowledge(branchScope, "ent-alice", "prop-secret-chamber")).toBeNull();

    // Invariant 6: Historical effective events for rev 1 STILL contain the original discovery
    const effectiveRev1 = kernelReopened.listEffectiveCanonEvents(branchScope, rev1.id);
    expect(effectiveRev1.some((e) => (e.payload as any).propositionId === "prop-secret-chamber")).toBe(true);

    // Effective events for rev 2 exclude it
    const effectiveRev2 = kernelReopened.listEffectiveCanonEvents(branchScope, rev2.id);
    expect(effectiveRev2.some((e) => (e.payload as any).propositionId === "prop-secret-chamber")).toBe(false);
  });

  it("Scenario 2: Derived work status tracking and idempotent retries", async () => {
    const { kernel } = await setupTestEnvironment();

    kernel.createWorkingDraft({
      ...scope,
      title: "Chapter 1",
      content: "爱丽丝来到了少林寺。",
      authoringState: "COMPLETED",
      actor: user,
      operationId: "draft-idemp"
    });
    const sub = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "sub-idemp" });
    const acc = kernel.acceptSourceRevision({ sourceRevisionId: sub.id, actor: user, operationId: "acc-idemp" });
    const prop = await kernel.compileFormal({ sourceRevisionId: acc.id, actor: user, operationId: "comp-idemp" });
    const rev = kernel.activateProposal({ proposalId: prop.id, actor: user, operationId: "act-idemp" });

    // Check derived work readiness
    const readiness = kernel.getDerivedReadiness(branchScope, rev.id);
    expect(readiness.status).toBe("READY");
    expect(readiness.items.length).toBe(4);

    // Re-running processDerivedWork is idempotent
    const rerun = kernel.processDerivedWork(branchScope, rev.id);
    expect(rerun.status).toBe("READY");
    expect(rerun.items.every((i) => i.status === "COMPLETED")).toBe(true);
  });
});
