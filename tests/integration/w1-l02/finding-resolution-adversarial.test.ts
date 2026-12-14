import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NarrativeAuthorityError, NarrativeKernel, type Actor, type NarrativeScope } from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const agent: Actor = { kind: "agent", id: "extractor-1" };
const scope: NarrativeScope = { projectId: "novel-1", branchId: "main", chapterId: "chapter-1" };

describe("W1-L02 v0.2 Finding resolution adversarial gate", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const kernel of kernels.splice(0)) kernel.close();
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  async function open() {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-finding-v2-"));
    paths.push(directory);
    const kernel = new NarrativeKernel(new SqliteNarrativeStore(join(directory, "authority.sqlite")));
    kernels.push(kernel);
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "entity-lisi", type: "Character", displayName: "李四", actor: user, operationId: "entity-lisi", origin: { source: "test-design" } });
    return kernel;
  }

  function accept(kernel: NarrativeKernel, content: string, suffix: string) {
    kernel.createWorkingDraft({ ...scope, title: suffix, content, authoringState: "COMPLETED", actor: user, operationId: `draft-${suffix}` });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: `submit-${suffix}` });
    return kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: `accept-${suffix}` });
  }

  it("keeps a real Canon DEAD contradiction blocked after an agent DEFER decision", async () => {
    const kernel = await open();
    const deathSource = accept(kernel, "李四身亡。", "death");
    const deathProposal = await kernel.compileFormal({ sourceRevisionId: deathSource.id, operationId: "compile-death", actor: user });
    kernel.activateProposal({ proposalId: deathProposal.id, operationId: "activate-death", actor: user });

    const aliveSource = accept(kernel, "李四重新站起。", "alive");
    kernel.compiler.extractor.registerHandler(() => ({
      hardCanonCandidates: [{
        id: "cand-alive",
        eventType: "CharacterLifeStatusChanged",
        payload: { status: "ALIVE" },
        identityReferences: [{ payloadKey: "characterEntityId", mentionText: "李四", sourceRange: { startOffset: 0, endOffset: 2 } }],
        authorityBasis: "EXPLICIT_TEXT",
        evidenceAnchorId: "mapped-by-compiler",
        sourceRange: { startOffset: 0, endOffset: 7 },
        confidence: 1,
        riskLevel: "HIGH"
      }]
    }));

    const blocked = await kernel.compileFormal({ sourceRevisionId: aliveSource.id, operationId: "compile-alive-blocked", actor: agent });
    const contradiction = blocked.unresolvedFindings.find((finding) => finding.code === "HARD_FACT_CONTRADICTION")!;
    expect(contradiction).toBeDefined();

    const defer = kernel.createFindingDecision({
      findingId: contradiction.id,
      bundleId: "bundle-compile-alive-blocked",
      proposalId: blocked.id,
      sourceRevisionId: aliveSource.id,
      kind: "DEFER",
      detail: "ignore blocker",
      operationId: "decision-agent-defer",
      actor: agent
    });
    const stillBlocked = await kernel.compileFormal({
      sourceRevisionId: aliveSource.id,
      operationId: "compile-alive-deferred",
      actor: agent,
      findingDecisionIds: { [contradiction.id]: defer.id }
    });

    expect(stillBlocked.isEligibleForCommit).toBe(false);
    expect(stillBlocked.unresolvedFindings.some((finding) => finding.code === "HARD_FACT_CONTRADICTION")).toBe(true);
    expect(() => kernel.activateProposal({ proposalId: stillBlocked.id, operationId: "activate-alive-deferred", actor: user }))
      .toThrowError(NarrativeAuthorityError);
  });

  it("rejects inline, nonexistent, and cross-request decision authority", async () => {
    const kernel = await open();
    const source = accept(kernel, "李四身亡。", "decision-errors");

    await expect(kernel.compileFormal({
      sourceRevisionId: source.id,
      operationId: "compile-inline",
      actor: agent,
      resolutions: {
        forged: { kind: "DEFER", actor: agent, detail: "ignore", decisionId: "forged", resolvedAt: Date.now() }
      }
    })).rejects.toMatchObject({ code: "INLINE_RESOLUTION_NOT_AUTHORITY" });

    await expect(kernel.compileFormal({
      sourceRevisionId: source.id,
      operationId: "compile-missing-decision",
      actor: user,
      findingDecisionIds: { "finding-does-not-exist": "decision-does-not-exist" }
    })).rejects.toMatchObject({ code: "FINDING_DECISION_NOT_FOUND" });

    const firstMaterial = await kernel.compileFormal({ sourceRevisionId: source.id, operationId: "compile-stable-id", actor: user });
    const warning = firstMaterial.retainedWarnings[0]!;
    const decision = kernel.createFindingDecision({
      findingId: warning.id,
      bundleId: "bundle-compile-stable-id",
      proposalId: firstMaterial.id,
      sourceRevisionId: source.id,
      kind: "DEFER",
      detail: "review later",
      operationId: "decision-stable-id",
      actor: agent
    });
    expect(() => kernel.createFindingDecision({
      findingId: warning.id,
      bundleId: "bundle-compile-stable-id",
      proposalId: firstMaterial.id,
      sourceRevisionId: source.id,
      kind: "DEFER",
      detail: "different payload",
      operationId: "decision-stable-id",
      actor: agent
    })).toThrowError(NarrativeAuthorityError);

    const otherScope = { ...scope, chapterId: "chapter-2" };
    kernel.createWorkingDraft({ ...otherScope, title: "other", content: "李四身亡。", authoringState: "COMPLETED", actor: user, operationId: "draft-other" });
    const submitted = kernel.submitSourceRevision({ ...otherScope, actor: user, operationId: "submit-other" });
    const other = kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: "accept-other" });
    await expect(kernel.compileFormal({ sourceRevisionId: other.id, operationId: "compile-stable-id", actor: user }))
      .rejects.toMatchObject({ code: "COMPILE_OPERATION_ID_REUSE" });
    await expect(kernel.compileFormal({
      sourceRevisionId: other.id,
      operationId: "compile-cross-material-decision",
      actor: user,
      findingDecisionIds: { [warning.id]: decision.id }
    })).rejects.toMatchObject({ code: "FINDING_DECISION_TARGET_MISMATCH" });
  });
});
