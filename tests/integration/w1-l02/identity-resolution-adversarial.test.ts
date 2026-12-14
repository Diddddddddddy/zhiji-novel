import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { NarrativeAuthorityError, NarrativeKernel, type Actor, type NarrativeScope } from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const scope: NarrativeScope = { projectId: "novel-1", branchId: "main", chapterId: "chapter-1" };

describe("W1-L02 v0.2 stable identity and grounding", () => {
  const paths: string[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const kernel of kernels.splice(0)) kernel.close();
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  async function open() {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-identity-v2-"));
    const dbPath = join(directory, "authority.sqlite");
    paths.push(directory);
    const kernel = new NarrativeKernel(new SqliteNarrativeStore(dbPath));
    kernels.push(kernel);
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "entity-fort", type: "Location", displayName: "黑风寨", actor: user, operationId: "entity-fort", origin: { source: "test-design" } });
    return { kernel, dbPath };
  }

  function accept(kernel: NarrativeKernel, content: string, suffix: string) {
    kernel.createWorkingDraft({ ...scope, title: suffix, content, authoringState: "COMPLETED", actor: user, operationId: `draft-${suffix}` });
    const submitted = kernel.submitSourceRevision({ ...scope, actor: user, operationId: `submit-${suffix}` });
    return kernel.acceptSourceRevision({ sourceRevisionId: submitted.id, actor: user, operationId: `accept-${suffix}` });
  }

  it("resolves an accepted alias to one stable ID and activates prose without opaque IDs", async () => {
    const { kernel } = await open();
    const character = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "entity-lisi", type: "Character", displayName: "李某", actor: user, operationId: "entity-lisi", origin: { source: "test-design" } });
    kernel.addAlias({ entityId: character.id, alias: "李四", actor: user, operationId: "alias-lisi", origin: { source: "test-design" } });
    kernel.renameEntity({ entityId: character.id, displayName: "李肆", actor: user, operationId: "rename-lisi", origin: { source: "test-design" } });

    const source = accept(kernel, "李四来到了黑风寨。", "alias");
    const proposal = await kernel.compileFormal({ sourceRevisionId: source.id, operationId: "compile-alias", actor: user });

    expect(proposal.isEligibleForCommit).toBe(true);
    expect(proposal.hardCanonCandidates[0]?.payload).toMatchObject({
      characterEntityId: character.id,
      locationEntityId: "entity-fort"
    });
    expect(source.content).not.toContain(character.id);
    expect(proposal.identityBindings.map((binding) => binding.mentionText)).toEqual(["李四", "黑风寨"]);
    expect(() => kernel.activateProposal({ proposalId: proposal.id, operationId: "activate-alias", actor: user })).not.toThrow();
  });

  it("requires same-name disambiguation and rejects a foreign-project selection", async () => {
    const { kernel } = await open();
    const first = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "white-1", type: "Character", displayName: "白先生", actor: user, operationId: "white-1", origin: { source: "test-design" } });
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "white-2", type: "Character", displayName: "白先生", actor: user, operationId: "white-2", origin: { source: "test-design" } });
    const foreign = kernel.createEntity({ projectId: "other-project", branchId: "main", id: "white-foreign", type: "Character", displayName: "白先生", actor: user, operationId: "white-foreign", origin: { source: "test-design" } });
    const source = accept(kernel, "白先生来到了黑风寨。", "ambiguous");
    const blocked = await kernel.compileFormal({ sourceRevisionId: source.id, operationId: "compile-ambiguous", actor: user });
    const finding = blocked.unresolvedFindings.find((item) => item.code === "AMBIGUOUS_IDENTITY")!;
    expect(finding).toBeDefined();

    expect(() => kernel.createFindingDecision({
      findingId: finding.id, bundleId: "bundle-compile-ambiguous", proposalId: blocked.id,
      sourceRevisionId: source.id, kind: "AUTHOR_DECISION", detail: "foreign",
      selectedEntityId: foreign.id, operationId: "decision-foreign", actor: user
    })).toThrowError(NarrativeAuthorityError);

    const decision = kernel.createFindingDecision({
      findingId: finding.id, bundleId: "bundle-compile-ambiguous", proposalId: blocked.id,
      sourceRevisionId: source.id, kind: "AUTHOR_DECISION", detail: "first",
      selectedEntityId: first.id, operationId: "decision-first", actor: user
    });
    const resolved = await kernel.compileFormal({
      sourceRevisionId: source.id, operationId: "compile-resolved", actor: user,
      findingDecisionIds: { [finding.id]: decision.id }
    });
    expect(resolved.isEligibleForCommit).toBe(true);
    expect(resolved.hardCanonCandidates[0]?.payload.characterEntityId).toBe(first.id);
  });

  it("detects a persisted identity-binding change after signing", async () => {
    const { kernel, dbPath } = await open();
    kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "entity-lisi", type: "Character", displayName: "李四", actor: user, operationId: "entity-lisi", origin: { source: "test-design" } });
    const source = accept(kernel, "李四来到了黑风寨。", "tamper");
    const proposal = await kernel.compileFormal({ sourceRevisionId: source.id, operationId: "compile-tamper", actor: user });

    const db = new DatabaseSync(dbPath);
    const row = db.prepare("SELECT identity_bindings_json FROM changeset_proposals WHERE id = ?").get(proposal.id) as { identity_bindings_json: string };
    const bindings = JSON.parse(row.identity_bindings_json) as Array<Record<string, unknown>>;
    bindings[0]!.mentionText = "伪造";
    db.prepare("UPDATE changeset_proposals SET identity_bindings_json = ? WHERE id = ?").run(JSON.stringify(bindings), proposal.id);
    db.close();

    expect(() => kernel.activateProposal({ proposalId: proposal.id, operationId: "activate-tampered", actor: user }))
      .toThrowError(NarrativeAuthorityError);
  });

  it("detects validation-baseline and decision-reference changes after signing", async () => {
    const firstRun = await open();
    firstRun.kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "entity-lisi", type: "Character", displayName: "李四", actor: user, operationId: "entity-lisi", origin: { source: "test-design" } });
    const firstSource = accept(firstRun.kernel, "李四来到了黑风寨。", "baseline-tamper");
    const firstProposal = await firstRun.kernel.compileFormal({ sourceRevisionId: firstSource.id, operationId: "compile-baseline-tamper", actor: user });
    const firstDb = new DatabaseSync(firstRun.dbPath);
    firstDb.prepare("UPDATE changeset_proposals SET validation_baseline_json = ? WHERE id = ?")
      .run(JSON.stringify({ canonRevisionId: "forged-revision" }), firstProposal.id);
    firstDb.close();
    expect(() => firstRun.kernel.activateProposal({ proposalId: firstProposal.id, operationId: "activate-baseline-tamper", actor: user }))
      .toThrowError(NarrativeAuthorityError);

    const secondRun = await open();
    const intended = secondRun.kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "white-a", type: "Character", displayName: "白先生", actor: user, operationId: "white-a", origin: { source: "test-design" } });
    secondRun.kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, id: "white-b", type: "Character", displayName: "白先生", actor: user, operationId: "white-b", origin: { source: "test-design" } });
    const secondSource = accept(secondRun.kernel, "白先生来到了黑风寨。", "decision-tamper");
    const blocked = await secondRun.kernel.compileFormal({ sourceRevisionId: secondSource.id, operationId: "compile-decision-blocked", actor: user });
    const finding = blocked.unresolvedFindings.find((item) => item.code === "AMBIGUOUS_IDENTITY")!;
    const decision = secondRun.kernel.createFindingDecision({
      findingId: finding.id,
      bundleId: "bundle-compile-decision-blocked",
      proposalId: blocked.id,
      sourceRevisionId: secondSource.id,
      kind: "AUTHOR_DECISION",
      detail: "select intended identity",
      selectedEntityId: intended.id,
      operationId: "decision-for-tamper",
      actor: user
    });
    const resolved = await secondRun.kernel.compileFormal({
      sourceRevisionId: secondSource.id,
      operationId: "compile-decision-resolved",
      actor: user,
      findingDecisionIds: { [finding.id]: decision.id }
    });
    const secondDb = new DatabaseSync(secondRun.dbPath);
    secondDb.prepare("UPDATE changeset_proposals SET finding_decision_ids_json = ? WHERE id = ?")
      .run(JSON.stringify({ [finding.id]: "forged-decision" }), resolved.id);
    secondDb.close();
    expect(() => secondRun.kernel.activateProposal({ proposalId: resolved.id, operationId: "activate-decision-tamper", actor: user }))
      .toThrowError(NarrativeAuthorityError);
  });
});
