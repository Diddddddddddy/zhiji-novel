import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it, afterEach } from "vitest";
import { NarrativeAuthorityError, NarrativeKernel, type Actor, type NarrativeScope } from "@narrative-os/kernel";
import { CURRENT_SCHEMA_VERSION, SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

const user: Actor = { kind: "user", id: "author-1" };
const agent: Actor = { kind: "agent", id: "extractor-1" };
const scope: NarrativeScope = { projectId: "novel-1", branchId: "main", chapterId: "chapter-1" };

const assertAuthorityError = async (work: () => unknown, code: string) => {
  try {
    await work();
    throw new Error("expected authority error");
  } catch (error) {
    expect(error).toBeInstanceOf(NarrativeAuthorityError);
    expect((error as NarrativeAuthorityError).code).toBe(code);
  }
};

const holdSqliteWriteLock = async (path: string, delayMs: number): Promise<Worker> => {
  const worker = new Worker(`
    import { DatabaseSync } from "node:sqlite";
    import { parentPort, workerData } from "node:worker_threads";
    const db = new DatabaseSync(workerData.path);
    db.exec("BEGIN IMMEDIATE");
    parentPort.postMessage("locked");
    setTimeout(() => {
      db.exec("ROLLBACK");
      db.close();
    }, workerData.delayMs);
  `, { eval: true, type: "module", workerData: { path, delayMs } });
  await new Promise<void>((resolve, reject) => {
    worker.once("message", (message) => message === "locked" ? resolve() : reject(new Error("lock worker did not acquire lock")));
    worker.once("error", reject);
  });
  return worker;
};

const interruptAcceptanceTransaction = (dbPath: string, revisionId: string): number => {
  const script = `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.env.NARRATIVE_CRASH_DB);
    db.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
    db.prepare(\`INSERT INTO source_revision_events
      (event_id, source_revision_id, state, actor_kind, actor_id, operation_id, origin_json, created_at)
      VALUES (?, ?, 'ACCEPTED', ?, ?, ?, ?, ?)\`).run(
      "crashed-event", process.env.NARRATIVE_CRASH_REVISION, "user", "author-1", "crash-accept", "{}", 1700000000100);
    db.prepare(\`INSERT INTO accepted_source_heads
      (project_id, branch_id, chapter_id, source_revision_id, accepted_event_id, accepted_at)
      VALUES (?, ?, ?, ?, ?, ?)\`).run(
      "novel-1", "main", "chapter-1", process.env.NARRATIVE_CRASH_REVISION, "crashed-event", 1700000000100);
    db.prepare(\`INSERT INTO idempotency_keys
      (operation_id, operation_kind, request_hash, result_json, created_at)
      VALUES (?, ?, ?, ?, ?)\`).run("crash-accept", "source.accept", "crash-request", "{}", 1700000000100);
    process.exit(37);
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, NARRATIVE_CRASH_DB: dbPath, NARRATIVE_CRASH_REVISION: revisionId },
    encoding: "utf8"
  });
  return result.status ?? -1;
};

describe("W1-L01 durable source and identity foundation", () => {
  const paths: string[] = [];
  afterEach(async () => {
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const open = async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-w1-l01-"));
    paths.push(directory);
    return new NarrativeKernel(new SqliteNarrativeStore(join(directory, "authority.sqlite"), { now: (() => {
      let tick = 1_700_000_000_000;
      return () => ++tick;
    })() }));
  };

  it("covers A/B: separates mutable drafts, immutable accepted revisions, lineage, and restoration", async () => {
    const kernel = await open();
    expect((kernel as unknown as { store?: unknown }).store).toBeUndefined();
    const created = kernel.createWorkingDraft({ ...scope, content: "v1 text", title: "One", origin: "import", actor: user, operationId: "draft-create" });
    expect(created.authoringState).toBe("NOT_STARTED");
    const inProgress = kernel.updateWorkingDraft({ ...scope, content: "v1 text, edited", expectedDraftVersion: 1, actor: user, operationId: "draft-edit-1" });
    await assertAuthorityError(() => kernel.updateWorkingDraft({
      ...scope, content: "v1 text, edited", expectedDraftVersion: 1,
      actor: { kind: "user", id: "different-author" }, operationId: "draft-edit-1"
    }), "IDEMPOTENCY_CONFLICT");
    const complete = kernel.updateWorkingDraft({ ...scope, authoringState: "COMPLETED", expectedDraftVersion: 2, actor: user, operationId: "draft-complete" });
    expect(complete.authoringState).toBe("COMPLETED");

    const revision1 = kernel.submitSourceRevision({ ...scope, draftVersion: complete.draftVersion, actor: agent, operationId: "submit-v1" });
    expect(revision1.state).toBe("READY_FOR_REVIEW");
    expect(revision1.content).toBe("v1 text, edited");
    const accepted1 = kernel.acceptSourceRevision({ sourceRevisionId: revision1.id, actor: user, operationId: "accept-v1", expectedCurrentRevisionId: null });
    expect(accepted1.state).toBe("ACCEPTED");
    expect(kernel.getCurrentAcceptedSourceRevision(scope)?.id).toBe(revision1.id);

    const readBoundary = kernel.getReadBoundary();
    expect((readBoundary as unknown as { acceptSourceRevision?: unknown }).acceptSourceRevision).toBeUndefined();
    expect((readBoundary as unknown as { store?: unknown }).store).toBeUndefined();
    expect(Object.isFrozen(readBoundary.getSourceRevision(revision1.id))).toBe(true);
    const provenance = readBoundary.getProvenanceRead();
    expect(provenance.length).toBeGreaterThan(0);
    expect(provenance[0]).toEqual(expect.objectContaining({
      source_ref: expect.any(String),
      decision: expect.any(String),
      license_ref: expect.any(String),
      inspected_at: expect.any(String)
    }));

    const newerDraft = kernel.updateWorkingDraft({ ...scope, content: "v2 text", expectedDraftVersion: complete.draftVersion, actor: user, operationId: "draft-edit-2" });
    const revision2 = kernel.submitSourceRevision({ ...scope, draftVersion: newerDraft.draftVersion, actor: user, operationId: "submit-v2" });
    kernel.acceptSourceRevision({ sourceRevisionId: revision2.id, actor: user, operationId: "accept-v2", expectedCurrentRevisionId: revision1.id });
    expect(kernel.getSourceRevision(revision1.id)?.content).toBe("v1 text, edited");
    expect(kernel.getSourceRevision(revision1.id)?.state).toBe("SUPERSEDED");
    expect(kernel.listSourceRevisions(scope)).toHaveLength(2);

    const restored = kernel.restoreAndAcceptSourceRevision({ sourceRevisionId: revision1.id, actor: user, operationId: "restore-v1", expectedCurrentRevisionId: revision2.id, origin: { source: "author", detail: "restore" } });
    expect(restored.content).toBe("v1 text, edited");
    expect(restored.derivedFromRevisionId).toBe(revision1.id);
    expect(restored.versionNumber).toBe(3);
    expect(kernel.listSourceRevisions(scope).map((item) => item.versionNumber)).toEqual([1, 2, 3]);
    expect(kernel.getCurrentAcceptedSourceRevision(scope)?.id).toBe(restored.id);

    const reopened = new NarrativeKernel(new SqliteNarrativeStore((paths[0] ? join(paths[0], "authority.sqlite") : "")));
    expect(reopened.getSourceRevision(revision1.id)?.content).toBe("v1 text, edited");
    reopened.close();
    kernel.close();
  });

  it("covers C/E: stable entity IDs, aliases, renames, and secret identities", async () => {
    const kernel = await open();
    const character = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "李四", actor: user, operationId: "entity-li", origin: { source: "design" } });
    const secret = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Secret", displayName: "夜行者", actor: user, operationId: "entity-secret", origin: { source: "design" } });
    const alias = kernel.addAlias({ entityId: character.id, alias: "白先生", actor: user, operationId: "alias-1", origin: { source: "author" } });
    expect(alias.entityId).toBe(character.id);
    const renamed = kernel.renameEntity({ entityId: character.id, displayName: "李四（现名）", actor: user, operationId: "rename-1", origin: { source: "author" } });
    expect(renamed.id).toBe(character.id);
    expect(renamed.displayName).toBe("李四（现名）");
    expect(renamed.aliases.map((item) => item.alias)).toEqual(["白先生"]);
    const entityRead = kernel.getReadBoundary().getEntity(character.id);
    expect(entityRead?.origin).toEqual({ source: "design" });
    expect(Object.isFrozen(entityRead)).toBe(true);
    expect(Object.isFrozen(entityRead?.aliases)).toBe(true);
    const link = kernel.addSecretIdentity({ publicEntityId: character.id, secretEntityId: secret.id, actor: user, operationId: "secret-link", origin: { source: "author-decision" } });
    expect(renamed.aliases.some((item) => item.alias === "夜行者")).toBe(false);
    expect(kernel.getEntity(character.id)?.secretIdentities[0]?.secretEntityId).toBe(link.secretEntityId);
    kernel.close();
  });

  it("covers D: unresolved mentions, precise evidence, and append-only rebinding", async () => {
    const kernel = await open();
    kernel.createWorkingDraft({ ...scope, content: "白先生走进房间。", actor: user, operationId: "mention-draft" });
    const draft = kernel.getWorkingDraft(scope)!;
    const revision = kernel.submitSourceRevision({ ...scope, draftVersion: draft.draftVersion, actor: user, operationId: "mention-submit" });
    kernel.acceptSourceRevision({ sourceRevisionId: revision.id, actor: user, operationId: "mention-accept", expectedCurrentRevisionId: null });
    const entity = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "某人", actor: user, operationId: "mention-entity", origin: { source: "author" } });
    const secondEntity = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "另一人", actor: user, operationId: "mention-entity-2", origin: { source: "author" } });
    const anchor = kernel.createEvidenceAnchor({ sourceRevisionId: revision.id, startOffset: 0, endOffset: 3, actor: user, operationId: "anchor-1", origin: { source: "manuscript" } });
    const mention = kernel.createMention({ sourceRevisionId: revision.id, startOffset: 0, endOffset: 3, actor: agent, operationId: "mention-1", origin: { source: "compiler-candidate" } });
    const sourceIdentityBeforeBinding = kernel.getSourceRevision(revision.id)!;
    expect(mention.resolutionState).toBe("UNRESOLVED");
    await assertAuthorityError(() => kernel.createMention({
      sourceRevisionId: revision.id, startOffset: 0, endOffset: 0,
      actor: agent, operationId: "mention-empty", origin: { source: "compiler-candidate" }
    }), "INVALID_SOURCE_RANGE");
    const binding = kernel.bindMention({ mentionId: mention.id, entityId: entity.id, evidenceAnchorId: anchor.id, actor: user, operationId: "binding-1", origin: { source: "author-decision", decisionId: "decision-1" } });
    expect(binding.evidenceAnchorId).toBe(anchor.id);
    expect(kernel.getMention(mention.id)?.text).toBe("白先生");
    expect(kernel.getReadBoundary().getMention(mention.id)?.origin).toEqual({ source: "compiler-candidate" });
    expect(kernel.listMentionBindings(mention.id)).toHaveLength(1);
    expect(kernel.getMention(mention.id)?.entityId).toBe(entity.id);
    kernel.bindMention({ mentionId: mention.id, entityId: secondEntity.id, evidenceAnchorId: anchor.id, actor: user, operationId: "binding-2", origin: { source: "author-decision", decisionId: "decision-2" } });
    expect(kernel.listMentionBindings(mention.id).map((item) => item.state)).toEqual(["BOUND", "SUPERSEDED", "BOUND"]);
    expect(kernel.getMention(mention.id)?.entityId).toBe(secondEntity.id);
    const sourceIdentityAfterBinding = kernel.getSourceRevision(revision.id)!;
    expect(sourceIdentityAfterBinding).toEqual(expect.objectContaining({
      id: sourceIdentityBeforeBinding.id,
      content: sourceIdentityBeforeBinding.content,
      contentHash: sourceIdentityBeforeBinding.contentHash,
      byteLength: sourceIdentityBeforeBinding.byteLength
    }));

    const editedDraft = kernel.updateWorkingDraft({ ...scope, content: "白先生后来离开。", expectedDraftVersion: draft.draftVersion, actor: user, operationId: "preview-edit" });
    const revision2 = kernel.submitSourceRevision({ ...scope, draftVersion: editedDraft.draftVersion, actor: user, operationId: "preview-submit" });
    kernel.acceptSourceRevision({ sourceRevisionId: revision2.id, actor: user, operationId: "preview-accept", expectedCurrentRevisionId: revision.id });
    const oldPreview = kernel.getReadBoundary().getSourceRevision(revision.id)!;
    expect(oldPreview).toEqual(expect.objectContaining({
      id: revision.id,
      content: "白先生走进房间。",
      state: "SUPERSEDED",
      isCurrentAccepted: false
    }));
    expect(kernel.getReadBoundary().getEvidenceAnchor(anchor.id)).toEqual(expect.objectContaining({
      sourceRevisionId: revision.id,
      quotedText: "白先生"
    }));
    kernel.close();
  });

  it("covers F/G: lineage traceability, retries, stale writers, rollback, and permissions", async () => {
    const kernel = await open();
    const left = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "甲", actor: user, operationId: "left", origin: { source: "design" } });
    const right = kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Character", displayName: "乙", actor: user, operationId: "right", origin: { source: "design" } });
    kernel.createWorkingDraft({ ...scope, content: "甲", actor: user, operationId: "lineage-draft" });
    const lineageDraft = kernel.getWorkingDraft(scope)!;
    const lineageRevision = kernel.submitSourceRevision({ ...scope, draftVersion: lineageDraft.draftVersion, actor: user, operationId: "lineage-submit" });
    kernel.acceptSourceRevision({ sourceRevisionId: lineageRevision.id, actor: user, operationId: "lineage-accept", expectedCurrentRevisionId: null });
    const lineageAnchor = kernel.createEvidenceAnchor({ sourceRevisionId: lineageRevision.id, startOffset: 0, endOffset: 1, actor: user, operationId: "lineage-anchor", origin: { source: "manuscript" } });
    const lineageMention = kernel.createMention({ sourceRevisionId: lineageRevision.id, startOffset: 0, endOffset: 1, actor: agent, operationId: "lineage-mention", origin: { source: "compiler-candidate" } });
    kernel.bindMention({ mentionId: lineageMention.id, entityId: left.id, evidenceAnchorId: lineageAnchor.id, actor: user, operationId: "lineage-binding", origin: { source: "author-decision", decisionId: "lineage-decision" } });
    const merge = kernel.mergeEntities({ sourceEntityId: left.id, targetEntityId: right.id, actor: user, operationId: "merge-1", origin: { source: "author-decision" } });
    expect(kernel.mergeEntities({ sourceEntityId: left.id, targetEntityId: right.id, actor: user, operationId: "merge-1", origin: { source: "author-decision" } }).id).toBe(merge.id);
    expect(kernel.getEntity(left.id)?.lifecycleState).toBe("MERGED");
    expect(kernel.getMention(lineageMention.id)).toEqual(expect.objectContaining({
      sourceRevisionId: lineageRevision.id,
      text: "甲",
      entityId: left.id
    }));
    expect(kernel.listEntityLineage(left.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "MERGED", sourceEntityId: left.id, targetEntityId: right.id })
    ]));
    const split = kernel.splitEntity({ entityId: right.id, newDisplayName: "乙的分支", actor: user, operationId: "split-1", origin: { source: "author-decision" } });
    expect(split.event.kind).toBe("SPLIT");
    expect(kernel.listEntityLineage(right.id)).toHaveLength(2);
    kernel.supersedeEntity({ sourceEntityId: split.entity.id, targetEntityId: right.id, actor: user, operationId: "supersede-1", origin: { source: "author-decision" } });

    kernel.createWorkingDraft({ ...scope, actor: user, operationId: "rollback-draft" });
    const first = kernel.getWorkingDraft(scope)!;
    kernel.updateWorkingDraft({ ...scope, content: "new", expectedDraftVersion: first.draftVersion, actor: user, operationId: "writer-a" });
    await assertAuthorityError(() => kernel.updateWorkingDraft({ ...scope, content: "stale", expectedDraftVersion: first.draftVersion, actor: user, operationId: "writer-b" }), "STALE_DRAFT");
    expect(kernel.getWorkingDraft(scope)?.content).toBe("new");

    await assertAuthorityError(() => kernel.createEntity({ projectId: scope.projectId, branchId: scope.branchId, type: "Item", displayName: "forbidden", actor: agent, operationId: "agent-entity", origin: { source: "agent" } }), "PERMISSION_DENIED");
    kernel.createWorkingDraft({ ...scope, content: "authority", actor: user, operationId: "authority-draft" });
    const authorityRevision = kernel.submitSourceRevision({ ...scope, actor: user, operationId: "authority-submit" });
    kernel.acceptSourceRevision({ sourceRevisionId: authorityRevision.id, actor: user, operationId: "authority-accept", expectedCurrentRevisionId: lineageRevision.id });
    const beforeRestoreAttempt = kernel.listSourceRevisions(scope);
    await assertAuthorityError(() => kernel.restoreSourceRevision({ sourceRevisionId: authorityRevision.id, actor: agent, operationId: "agent-restore", origin: { source: "agent" } }), "PERMISSION_DENIED");
    expect(kernel.listSourceRevisions(scope)).toHaveLength(beforeRestoreAttempt.length);
    expect(kernel.createProposal({ projectId: scope.projectId, branchId: scope.branchId, kind: "ENTITY", payload: { type: "Item", displayName: "proposal" }, actor: agent, operationId: "proposal-1" }).actor.kind).toBe("agent");

    kernel.close();
    const reopened = new NarrativeKernel(new SqliteNarrativeStore(join(paths[0], "authority.sqlite")));
    expect(reopened.getEntity(left.id)?.lifecycleState).toBe("MERGED");
    reopened.close();
  }, 30000);

  it("keeps accepted heads isolated by branch and preserves migrations", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-branches-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const store = new SqliteNarrativeStore(dbPath);
    expect((store as unknown as { db?: unknown }).db).toBeUndefined();
    const main: NarrativeScope = { ...scope, branchId: "main" };
    const alt: NarrativeScope = { ...scope, branchId: "alternate" };
    store.createWorkingDraft({ ...main, content: "main", actor: user, operationId: "main-draft" });
    const mainRevision = store.submitSourceRevision({ ...main, actor: user, operationId: "main-submit" });
    store.acceptSourceRevision({ sourceRevisionId: mainRevision.id, actor: user, operationId: "main-accept", expectedCurrentRevisionId: null });
    store.createWorkingDraft({ ...alt, content: "alt", actor: user, operationId: "alt-draft" });
    const altRevision = store.submitSourceRevision({ ...alt, actor: user, operationId: "alt-submit" });
    store.acceptSourceRevision({ sourceRevisionId: altRevision.id, actor: user, operationId: "alt-accept", expectedCurrentRevisionId: null });
    expect(store.getCurrentAcceptedSourceRevision(main)?.content).toBe("main");
    expect(store.getCurrentAcceptedSourceRevision(alt)?.content).toBe("alt");
    expect(store.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    store.close();
    const reopened = new SqliteNarrativeStore(dbPath);
    expect(reopened.migrationHistory).toHaveLength(CURRENT_SCHEMA_VERSION);
    expect(reopened.getCurrentAcceptedSourceRevision(main)?.content).toBe("main");
    reopened.close();
  });

  it("proves SQLite writer serialization, acceptance retry idempotency, and atomic rollback", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-os-concurrency-"));
    paths.push(directory);
    const dbPath = join(directory, "authority.sqlite");
    const first = new SqliteNarrativeStore(dbPath);
    const second = new SqliteNarrativeStore(dbPath);
    first.createWorkingDraft({ ...scope, content: "v1", actor: user, operationId: "concurrency-draft" });
    const revision = first.submitSourceRevision({ ...scope, actor: user, operationId: "concurrency-submit" });

    const lockWorker = await holdSqliteWriteLock(dbPath, 150);
    const accepted = second.acceptSourceRevision({
      sourceRevisionId: revision.id, actor: user, operationId: "concurrency-accept", expectedCurrentRevisionId: null
    });
    expect(accepted.id).toBe(revision.id);
    await new Promise<void>((resolve, reject) => {
      lockWorker.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`lock worker exited ${code}`)));
      lockWorker.once("error", reject);
    });

    const retry = second.acceptSourceRevision({
      sourceRevisionId: revision.id, actor: user, operationId: "concurrency-accept", expectedCurrentRevisionId: null
    });
    expect(retry.id).toBe(accepted.id);
    expect(second.listSourceRevisions(scope)).toHaveLength(1);

    first.createWorkingDraft({ ...scope, content: "v2", actor: user, operationId: "rollback-draft" });
    const draft = first.getWorkingDraft(scope)!;
    first.updateWorkingDraft({ ...scope, content: "v2", expectedDraftVersion: draft.draftVersion, actor: user, operationId: "rollback-edit" });
    const revision2 = first.submitSourceRevision({ ...scope, actor: user, operationId: "rollback-submit" });
    first.acceptSourceRevision({ sourceRevisionId: revision2.id, actor: user, operationId: "rollback-accept", expectedCurrentRevisionId: revision.id });
    const beforeAtomicFailure = first.listSourceRevisions(scope);
    await assertAuthorityError(() => first.restoreAndAcceptSourceRevision({
      sourceRevisionId: revision.id, actor: user, operationId: "rollback-failure", expectedCurrentRevisionId: revision.id,
      origin: { source: "author-decision", detail: "test rollback" }
    }), "STALE_AUTHORITY");
    expect(first.listSourceRevisions(scope).map((item) => item.id)).toEqual(beforeAtomicFailure.map((item) => item.id));
    expect(first.getCurrentAcceptedSourceRevision(scope)?.id).toBe(revision2.id);

    first.close();
    second.close();
    const reopened = new SqliteNarrativeStore(dbPath);
    expect(reopened.listSourceRevisions(scope)).toHaveLength(2);
    expect(reopened.getCurrentAcceptedSourceRevision(scope)?.id).toBe(revision2.id);
    reopened.close();

    const crashDirectory = await mkdtemp(join(tmpdir(), "narrative-os-crash-recovery-"));
    paths.push(crashDirectory);
    const crashDbPath = join(crashDirectory, "authority.sqlite");
    const crashStore = new SqliteNarrativeStore(crashDbPath);
    crashStore.createWorkingDraft({ ...scope, content: "crash-safe", actor: user, operationId: "crash-draft" });
    const crashRevision = crashStore.submitSourceRevision({ ...scope, actor: user, operationId: "crash-submit" });
    crashStore.close();
    expect(interruptAcceptanceTransaction(crashDbPath, crashRevision.id)).toBe(37);

    const recovered = new SqliteNarrativeStore(crashDbPath);
    expect(recovered.getCurrentAcceptedSourceRevision(scope)).toBeNull();
    const acceptedAfterCrash = recovered.acceptSourceRevision({
      sourceRevisionId: crashRevision.id, actor: user, operationId: "crash-accept", expectedCurrentRevisionId: null
    });
    const retryAfterCrash = recovered.acceptSourceRevision({
      sourceRevisionId: crashRevision.id, actor: user, operationId: "crash-accept", expectedCurrentRevisionId: null
    });
    expect(retryAfterCrash.id).toBe(acceptedAfterCrash.id);
    expect(recovered.listSourceRevisions(scope)).toHaveLength(1);
    recovered.close();
  });
});
