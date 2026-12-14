import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeWorkingTextHash, type ModelMessage, type ModelProvider, type ModelResponse } from "@narrative-os/contracts";
import { migrateDatabase, SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import { createRuntime } from "@narrative-os/runtime";
import { ChapterConsolidationService } from "../../../apps/runtime/src/chapter-consolidation-service.js";
import { PiWorkbenchClient } from "../../../apps/studio/src/services/pi-workbench-client.js";
import { extractCleanManuscript } from "../../../apps/studio/src/utils/pi-content-format.js";

class ScriptedModelProvider implements ModelProvider {
  readonly id = "scripted-provider";
  readonly capturedPrompts: Array<{ system: string; messages: ModelMessage[]; tools: string[] }> = [];
  readonly #handler: (ctx: {
    systemPrompt: string;
    messages: ModelMessage[];
    tools: { name: string }[];
    callIndex: number;
  }) => Promise<ModelResponse> | ModelResponse;
  #calls = 0;

  constructor(
    handler: (ctx: {
      systemPrompt: string;
      messages: ModelMessage[];
      tools: { name: string }[];
      callIndex: number;
    }) => Promise<ModelResponse> | ModelResponse
  ) {
    this.#handler = handler;
  }

  async generate(
    systemPrompt: string,
    messages: ModelMessage[],
    tools: { name: string }[]
  ): Promise<ModelResponse> {
    this.#calls += 1;
    this.capturedPrompts.push({
      system: systemPrompt,
      messages: [...messages],
      tools: tools.map((t) => t.name)
    });
    return this.#handler({ systemPrompt, messages, tools, callIndex: this.#calls });
  }
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function createControlledRuntime(dataDir: string, provider: ModelProvider) {
  const runtime = await createRuntime({ dataDir });
  vi.spyOn(runtime.providerFactory, "getProvider").mockResolvedValue(provider);
  return runtime;
}

async function execCmd(
  runtime: Awaited<ReturnType<typeof createControlledRuntime>>,
  payload: any
) {
  const res = await runtime.dispatcher.executeCommand(
    { commandId: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, payload },
    { kind: "user", id: "author" }
  );
  if (!res.success) {
    throw new Error(`${res.error?.code ?? "COMMAND_ERROR"}: ${res.error?.message ?? "Command failed"}`);
  }
  return res.data;
}

async function execQuery(
  runtime: Awaited<ReturnType<typeof createControlledRuntime>>,
  payload: any
) {
  const res = await runtime.dispatcher.executeQuery(
    { queryId: `qry-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, payload }
  );
  if (!res.success) {
    throw new Error(`${res.error?.code ?? "QUERY_ERROR"}: ${res.error?.message ?? "Query failed"}`);
  }
  return res.data;
}

describe("Wave 9.5 Release Gate — Adversarial & Two-Chapter Backend Acceptance", () => {
  it("B1: SHA-256 collision immunity, CANON-only dependencies, chunk/progression validation & fault rollback", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-b1-"));
    const pairA = "江渡：Run code 90edd435.";
    const pairB = "江渡：Run code 88932882.";
    expect(computeWorkingTextHash("Run code 90edd435.")).toBe(createHash("sha256").update("Run code 90edd435.", "utf8").digest("hex"));
    expect(computeWorkingTextHash("Run code 90edd435.")).not.toBe(computeWorkingTextHash("Run code 88932882."));

    let mode: "ACCEPTED_PASS" | "SLOW_PASS" = "ACCEPTED_PASS";
    let releaseSlow!: () => void;
    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (mode === "SLOW_PASS") {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
      }
      return {
        message: {
          role: "assistant",
          content: JSON.stringify({
            summaryL0: user.includes(pairA) ? "已接受稿摘要90edd435" : "未接受草稿摘要88932882",
            digestL1: `详细：${user.slice(0, 60)}`,
            openLoops: [],
            resolvedLoops: [],
            resolvedLoopIds: [],
            statePatches: [],
            wikiUpdates: [
              {
                title: "江渡",
                entityKind: "PERSON",
                significance: "MAJOR",
                category: "CHARACTER",
                summary: "出战",
                evidenceQuote: user.includes(pairA) ? pairA : pairB
              }
            ]
          })
        },
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    });

    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-b1", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章", createdAt: 2 });

    const canonJiang = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "江渡",
      summaryL0: "主角",
      contentMarkdown: "主角",
      authorityTier: "CANON"
    });
    const draftOnlyWiki = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "草稿临时人",
      summaryL0: "未入典",
      contentMarkdown: "未入典",
      authorityTier: "DRAFT"
    });

    // Ch1 has only a DRAFT digest & DRAFT statePatch (never accepted)
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterTitle: "第一章",
      authorityTier: "DRAFT",
      lifecycleState: "WORKING_COMPLETE",
      summaryL0: "第一章未接受草稿",
      digestL1: "第一章草稿详情",
      statePatches: [{ kind: "LOCATION", subject: "草稿临时人", value: "禁地", source: "LLM" }],
      mentionedWikiIds: [draftOnlyWiki.id],
      contentHash: computeWorkingTextHash("ch1")
    });

    // Ch2 accepted source has pairA; working draft has pairB
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章",
      content: pairA,
      actor: { kind: "user", id: "author" },
      operationId: "op-ch2-v1"
    });
    const sub1 = kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-2",
      actor: { kind: "user", id: "author" },
      operationId: "op-ch2-sub1"
    });
    const acc1 = kernel.acceptSourceRevision({
      sourceRevisionId: sub1.id,
      expectedCurrentRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-ch2-acc1"
    });

    // Draft v2 with pairB (unaccepted!) + consolidateDraft
    const d2 = kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章",
      content: pairB,
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-ch2-d2"
    });
    expect(d2.draftVersion).toBe(2);
    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    await svc.consolidateDraft(scope, "ch-2");

    // Lock CANON: must derive ONLY from pairA (accepted), ignore pairB & Ch1 DRAFT state, and preserve CANON progression!
    const canonRes = await svc.lockCanonDigest(scope, "ch-2");
    expect(canonRes.digest.summaryL0).toBe("已接受稿摘要90edd435");
    expect(canonRes.digest.revisionId).toBe(acc1.id);
    expect(canonRes.appliedProgressions.some((p) => p.entryId === canonJiang.id)).toBe(true);
    // Unaccepted working draft digest for ch-2 (pairB) must NOT be deleted when draft diverges from accepted!
    expect(kernel.getChapterDigest(scope, "ch-2", "DRAFT")?.contentHash).toBe(computeWorkingTextHash(pairB));

    // Tampered chunks or non-CANON progression target must be rejected
    expect(() =>
      kernel.commitCanonChapterConsolidation({
        scope,
        chapterId: "ch-2",
        chapterOrder: 2,
        chapterTitle: "第二章",
        expectedAcceptedRevisionId: acc1.id,
        expectedContentHash: acc1.contentHash,
        progressions: [],
        digest: { ...canonRes.digest },
        chunks: [{ paragraphIndex: 1, text: pairB, entityIds: [] }]
      })
    ).toThrow(/CANON_CHUNK_MISMATCH/);

    expect(() =>
      kernel.commitCanonChapterConsolidation({
        scope,
        chapterId: "ch-2",
        chapterOrder: 2,
        chapterTitle: "第二章",
        expectedAcceptedRevisionId: acc1.id,
        expectedContentHash: acc1.contentHash,
        progressions: [{ entryId: draftOnlyWiki.id, summary: "越权", sourceHash: acc1.contentHash }],
        digest: { ...canonRes.digest },
        chunks: [{ paragraphIndex: 1, text: pairA, entityIds: [] }]
      })
    ).toThrow(/CANON_PROGRESSION_INVALID_TARGET/);

    // WIKI_PROGRESSION_APPEND CANON on chapter without accepted head must fail
    await expect(
      runtime.dispatcher.executeCommand(
        {
          commandId: "cmd-wprog-1",
          timestamp: Date.now(),
          payload: {
            command: "WIKI_PROGRESSION_APPEND",
            entryId: canonJiang.id,
            scope,
            input: { chapterId: "ch-1", chapterOrder: 1, authorityTier: "CANON", summary: "偷渡" }
          }
        } as any,
        { kind: "user", id: "author" }
      )
    ).resolves.toMatchObject({ success: false });

    // Stale accepted head while LLM is in flight
    mode = "SLOW_PASS";
    const inFlight = svc.lockCanonDigest(scope, "ch-2");
    await new Promise((r) => setTimeout(r, 20));
    const sub2 = kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-2",
      actor: { kind: "user", id: "author" },
      operationId: "op-ch2-sub2"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: sub2.id,
      expectedCurrentRevisionId: acc1.id,
      actor: { kind: "user", id: "author" },
      operationId: "op-ch2-acc2"
    });
    releaseSlow();
    await expect(inFlight).rejects.toThrow(/STALE_CANON_SOURCE/);
    // Prior CANON digest still points to acc1
    expect(kernel.getChapterDigest(scope, "ch-2", "CANON")?.revisionId).toBe(acc1.id);
  });

  it("B2 & M1: PiSessionService.send enforces WRITER boundary, snapshot isolation, history reset on tightening & CANON-only chunk indexing", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-b2-"));
    const provider = new ScriptedModelProvider(async () => ({
      message: { role: "assistant", content: "收到，已按当前章界推进。" },
      usage: { inputTokens: 10, outputTokens: 10 }
    }));
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-b2", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-9", narrativeOrder: 9, title: "第九章", createdAt: 9 });

    const jiang = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "江渡",
      summaryL0: "主角",
      contentMarkdown: "主角江渡。",
      authorityTier: "CANON"
    });
    kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "绝密实验舱",
      summaryL0: "绝密剧透内容",
      safeSummaryPrompt: "（表面是普通货舱）",
      contentMarkdown: "第9章才揭晓的实验舱真相。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 9,
      outboundLinks: ["江渡"],
      authorityTier: "CANON"
    });
    const draftEntity = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "冷风",
      summaryL0: "草稿新人物",
      contentMarkdown: "草稿新人物",
      authorityTier: "DRAFT"
    });

    // Ch1 has ONLY accepted CANON source mentioning both 江渡 and 冷风
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "江渡站在冷风里。",
      actor: { kind: "user", id: "author" },
      operationId: "op-b2-1"
    });
    const sub1 = kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-1",
      actor: { kind: "user", id: "author" },
      operationId: "op-b2-s1"
    });
    kernel.acceptSourceRevision({
      sourceRevisionId: sub1.id,
      expectedCurrentRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-b2-a1"
    });
    // Remove working draft so Ch1 only has accepted source, then index in DRAFT mode first (M1 probe)
    kernel.novelGraph.indexChapterParagraphs(scope, "ch-1", { includeDraftOverlay: true, force: true });
    // Now query CANON-only: chunk.entityIds MUST NOT contain draftEntity.id!
    const canonExplore = kernel.novelGraph.explore({
      ...scope,
      query: "冷风",
      boundaryChapterOrder: 1,
      includeDraftOverlay: false,
      revealSpoilers: false,
      role: "WRITER"
    });
    expect(canonExplore.verbatimSpans[0]?.entityIds).not.toContain(draftEntity.id);

    // Conflicting boundary selector must throw
    expect(() =>
      kernel.novelGraph.explore({
        ...scope,
        query: "江渡",
        boundaryChapterId: "ch-9",
        boundaryChapterOrder: 1,
        revealSpoilers: false
      })
    ).toThrow(/BOUNDARY_SELECTOR_CONFLICT/);

    // Threads: ch-1 thread with DRAFT citation + ch-9 future thread
    const ch1Thread = kernel.upsertWikiThreadPage({
      ...scope,
      title: "北境线索",
      focusPrompt: "追踪北境",
      summaryL0: "第9章剧透：北境实为试验场",
      authorNotes: "作者密注：此处切勿提前点破",
      plannedBlueprintMarkdown: "未来蓝图：第9章揭开",
      citations: [
        { chapterId: "ch-1", chapterOrder: 1, chapterTitle: "第一章", quote: "Ch1草稿引文_SECRET_DRAFT", authorityTier: "DRAFT" }
      ]
    });
    kernel.upsertWikiThreadPage({
      ...scope,
      title: "第9章终局线",
      focusPrompt: "终局",
      summaryL0: "第9章终局剧透摘要",
      chapterRangeStart: 9,
      citations: [
        { chapterId: "ch-9", chapterOrder: 9, chapterTitle: "第九章", quote: "Ch9引文", authorityTier: "CANON" }
      ]
    });

    // Save a ch-9 WorkingContextSnapshot
    const ch9Snap = runtime.workingContextService.putSnapshot({
      ...scope,
      surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER",
      focusedObjectId: "ch-9",
      structuredState: { content: "第九章未公开草稿正文_CH9_DRAFT_LEAK" }
    });

    const piService = runtime.piSessionService!;
    const session = piService.createSession({ ...scope, defaultRole: "ARCHITECT", title: "B2 Test" });

    // Turn 1: ARCHITECT at Ch9 (privileged)
    await piService.send({
      sessionId: session.sessionId,
      text: "请帮我总览第9章绝密实验舱。",
      role: "ARCHITECT",
      intent: "DISCUSSION",
      contextChapterId: "ch-9",
      includeDraftOverlay: true,
      pinnedThreadIds: [ch1Thread.id]
    });
    expect(provider.capturedPrompts[0]!.system).toContain("绝密实验舱");

    // Turn 2: WRITER at Ch1 with includeDraftOverlay: false + malicious ch-9 snapshot
    await piService.send({
      sessionId: session.sessionId,
      text: "写第1章正文。",
      role: "WRITER",
      intent: "DISCUSSION",
      contextChapterId: "ch-1",
      workingContextSnapshotId: ch9Snap.snapshotId,
      includeDraftOverlay: false,
      pinnedThreadIds: [ch1Thread.id]
    });

    const turn2 = provider.capturedPrompts[1]!;
    expect(turn2.system).not.toContain("第9章终局剧透摘要");
    expect(turn2.system).not.toContain("Ch1草稿引文_SECRET_DRAFT");
    expect(turn2.system).not.toContain("CH9_DRAFT_LEAK");
    expect(turn2.system).not.toContain("作者密注");
    expect(turn2.system).not.toContain("第9章剧透：北境实为试验场");
    // Prior privileged Turn 1 must have been cleared by resetLeaf() when permissions tightened!
    expect(JSON.stringify(turn2.messages)).not.toContain("绝密实验舱");

    // WikiGraph at ch-1 with revealSpoilers: false must hide ch-9 thread summary
    const graph1 = kernel.buildWikiRelationGraph({ ...scope, chapterOrderMax: 1, includeDraftOverlay: false, revealSpoilers: false });
    expect(JSON.stringify(graph1.nodes)).not.toContain("第9章终局剧透摘要");
    expect(JSON.stringify(graph1.nodes)).not.toContain("绝密实验舱");
  });

  it("H1, H2, H3, M3: same-version concurrency lease, proposal evidence expiration, paraphrase loop ID, multi-chapter override timeline & v46->v47 migration", async () => {
    // 1. M3: v46 -> v47 migration repair (isolated temp SQLite)
    const migDir = await mkdtemp(join(tmpdir(), "w95-m3-"));
    cleanups.push(async () => rm(migDir, { recursive: true, force: true }));
    const dbPath = join(migDir, "legacy-v46.db");
    const rawDb = new DatabaseSync(dbPath);
    migrateDatabase(rawDb);
    // Simulate a v46 DB where resolved_chapter_order=9 had effective_chapter_order=1
    rawDb.prepare("DELETE FROM schema_migrations WHERE version = 47").run();
    rawDb.exec("DROP TABLE IF EXISTS open_loop_override_events; DROP TABLE IF EXISTS wiki_proposal_evidences; DROP TABLE IF EXISTS chapter_consolidation_leases;");
    rawDb.prepare(
      `INSERT INTO open_loop_overrides (project_id, branch_id, loop_id, status, effective_chapter_order, resolved_chapter_order, note, updated_at)
       VALUES ('p-m3', 'main', 'L001-legacy', 'RESOLVED', 1, 9, '第9章才收', 1000)`
    ).run();
    rawDb.close();

    // Dual-connection migration to v47
    const store1 = new SqliteNarrativeStore(dbPath);
    const store2 = new SqliteNarrativeStore(dbPath);
    cleanups.push(async () => {
      store1.close();
      store2.close();
    });
    const repaired = store1.listOpenLoopOverrideEvents({ projectId: "p-m3", branchId: "main" });
    expect(repaired.find((e) => e.loopId === "L001-legacy")?.effectiveChapterOrder).toBe(9);

    // 2. H1 / H2 / H3 with controlled Runtime
    const dataDir = await mkdtemp(join(tmpdir(), "w95-h123-"));
    let slowReq = true;
    let releaseReq1!: () => void;
    let paraphraseMode = false;
    let removeEvidence = false;

    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (slowReq && ctx.callIndex === 1) {
        await new Promise<void>((resolve) => {
          releaseReq1 = resolve;
        });
      }
      return {
        message: {
          role: "assistant",
          content: JSON.stringify({
            summaryL0: ctx.callIndex === 1 ? "慢请求摘要_REQ1" : "快请求摘要_REQ2",
            digestL1: "详情",
            openLoops: [paraphraseMode ? "铜钥匙的去向成谜。" : "铜钥匙去了哪里？"],
            resolvedLoops: [],
            resolvedLoopIds: [],
            statePatches: [],
            wikiUpdates: removeEvidence
              ? []
              : [{ title: "铜钥匙", entityKind: "ITEM", significance: "MAJOR", category: "WORLD_RULE", summary: "关键钥匙", evidenceQuote: "摸出铜钥匙" }]
          })
        },
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    });

    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-h", branchId: "main" };
    for (let i = 1; i <= 6; i++) {
      kernel.registerChapterOrder({ ...scope, chapterId: `ch-${i}`, narrativeOrder: i, title: `第${i}章`, createdAt: i });
    }
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "他从口袋里摸出铜钥匙。",
      actor: { kind: "user", id: "author" },
      operationId: "op-h-1"
    });

    // H1: Two concurrent consolidations on SAME draftVersion=1 & contentHash
    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    const req1 = svc.consolidateDraft(scope, "ch-1");
    await new Promise((r) => setTimeout(r, 20));
    slowReq = false;
    const req2 = await svc.consolidateDraft(scope, "ch-1");
    expect(req2.digest.summaryL0).toBe("快请求摘要_REQ2");
    releaseReq1();
    await expect(req1).rejects.toThrow(/STALE_CONSOLIDATION/);
    // DB must still hold REQ2!
    expect(kernel.getChapterDigest(scope, "ch-1", "DRAFT")?.summaryL0).toBe("快请求摘要_REQ2");

    const loopId1 = req2.digest.openLoopItems![0]!.id;

    // H3: Paraphrase re-consolidation reuses loopId1!
    paraphraseMode = true;
    const req3 = await svc.consolidateDraft(scope, "ch-1");
    expect(req3.digest.openLoopItems![0]!.id).toBe(loopId1);

    // H3: Ch3 RESOLVED -> Ch5 ACTIVE timeline
    kernel.setOpenLoopOverride(scope, loopId1, "RESOLVED", { effectiveChapterOrder: 3, resolvedChapterOrder: 3 });
    kernel.setOpenLoopOverride(scope, loopId1, "ACTIVE", { effectiveChapterOrder: 5 });
    expect(kernel.getStoryProgressLedger(scope, { boundaryChapterOrder: 2, includeDraftOverlay: true, includeBoundaryState: true }).activeOpenLoopItems?.some((l) => l.id === loopId1)).toBe(true);
    expect(kernel.getStoryProgressLedger(scope, { boundaryChapterOrder: 4, includeDraftOverlay: true, includeBoundaryState: true }).resolvedOpenLoopItems?.some((l) => l.id === loopId1)).toBe(true);
    expect(kernel.getStoryProgressLedger(scope, { boundaryChapterOrder: 6, includeDraftOverlay: true, includeBoundaryState: true }).activeOpenLoopItems?.some((l) => l.id === loopId1)).toBe(true);

    // H2: Delete sole evidence in Ch1 v2 & re-consolidate -> proposal expires & cannot be accepted
    const validCh1 = kernel.listWikiProposals(scope, "PENDING", { chapterId: "ch-1", onlyValidEvidence: true });
    expect(validCh1.some((p) => p.title === "铜钥匙")).toBe(true);
    const keyProp = validCh1.find((p) => p.title === "铜钥匙")!;

    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "他在雪地里独行。",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-h-2"
    });
    removeEvidence = true;
    await svc.consolidateDraft(scope, "ch-1");

    expect(kernel.listWikiProposals(scope, "PENDING", { chapterId: "ch-1", onlyValidEvidence: true })).toHaveLength(0);
    expect(() => kernel.decideWikiProposal({ proposalId: keyProp.id, action: "ACCEPT", scope })).toThrow(/PROPOSAL_EVIDENCE_EXPIRED/);
  });

  it("H4, H5 & Continuous Two-Chapter Acceptance (Ch1 -> Ch2 handoff with zero draft/spoiler leak)", async () => {
    expect(extractCleanManuscript("“先说两件事。”她低声道。\r\n\r\n---\r\n\r\n“未提交船税的都不许过。”")).toContain("先说两件事");
    expect(extractCleanManuscript("“先说两件事。”她低声道。\r\n\r\n---\r\n\r\n“未提交船税的都不许过。”")).toContain("未提交船税");

    const dataDir = await mkdtemp(join(tmpdir(), "w95-2ch-"));
    const provider = new ScriptedModelProvider(async (ctx) => {
      const sys = ctx.systemPrompt;
      if (sys.includes("单章防跑偏快检员")) {
        return {
          message: { role: "assistant", content: JSON.stringify({ aligned: true, summary: "全部对齐", findings: [] }) },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      if (sys.includes("章节记忆整理助手")) {
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "江渡在冻土驿站收下铁钎",
              digestL1: "第一章完：江渡与老霍克交接铁钎，约定对岸补齐密码。",
              cliffhanger: "冰面下传来敲击声",
              openLoops: ["铁钎内刻的半句密码"],
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [{ kind: "LOCATION", subject: "江渡", value: "冻土驿站", source: "LLM" }],
              wikiUpdates: [{ title: "寒铁钎", entityKind: "ITEM", significance: "MAJOR", category: "WORLD_RULE", summary: "江渡的随身工具", evidenceQuote: "拔出寒铁钎" }]
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return {
        message: { role: "assistant", content: "第二章草稿输出。" },
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    });

    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-2ch", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 冻土", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章 渡河", createdAt: 2 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-9", narrativeOrder: 9, title: "第九章 揭晓", createdAt: 9 });

    kernel.upsertTemporalWikiEntry({ ...scope, category: "CHARACTER", title: "江渡", summaryL0: "主角", contentMarkdown: "主角", authorityTier: "CANON" });
    kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "第九章核心机密",
      summaryL0: "隐藏剧透",
      safeSummaryPrompt: "（未揭示）",
      contentMarkdown: "第9章核心真相",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 9,
      authorityTier: "CANON"
    });

    // Ch1: Beat card lock v1 + expectedBeatCard version guard
    const card1 = kernel.saveChapterBeatCard({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      status: "LOCKED",
      coreGoal: "江渡拿到寒铁钎",
      beats: ["试探老霍克", "拔出寒铁钎"],
      povChoiceAndEmotion: "克制警惕",
      mustHonorRules: ["寒铁钎"],
      forbiddenSpoilers: ["第九章核心机密"],
      targetLoopIds: []
    });
    expect(card1.cardVersion).toBe(1);

    // H5: Truncated >24k drift check overrides model's "全部对齐"
    const longDraft = `江渡拔出寒铁钎。\n\n${"雪风呼啸。".repeat(6000)}`;
    kernel.createWorkingDraft({ ...scope, chapterId: "ch-1", title: "第一章 冻土", content: longDraft, actor: { kind: "user", id: "author" }, operationId: "op-2ch-1" });
    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    const truncDrift = await svc.checkBeatCardDrift(scope, "ch-1", undefined, { expectedDraftVersion: 1, expectedCardVersion: 1 });
    expect(truncDrift.aligned).toBe(false);
    expect(truncDrift.verificationMode).toBe("TRUNCATED_LLM");
    expect(truncDrift.summary).toContain("部分覆盖");

    // Save clean Ch1 v2, accept revision, lock CANON, and add unaccepted Ch1 v3 distraction
    const ch1Text = "江渡在冻土驿站拔出寒铁钎。\n\n尾声：冰面下传来沉闷敲击声。";
    kernel.updateWorkingDraft({ ...scope, chapterId: "ch-1", title: "第一章 冻土", content: ch1Text, expectedDraftVersion: 1, actor: { kind: "user", id: "author" }, operationId: "op-2ch-2" });
    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-2ch-s1" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-2ch-a1" });
    await svc.lockCanonDigest(scope, "ch-1");

    // Unaccepted v3 distraction on Ch1
    kernel.updateWorkingDraft({ ...scope, chapterId: "ch-1", title: "第一章 冻土", content: "未接受的Ch1草稿干扰文本_UNACCEPTED_V3", expectedDraftVersion: 2, actor: { kind: "user", id: "author" }, operationId: "op-2ch-3" });

    // H5: Concurrent beatCard update to v2 rejects stale expectedBeatCard v1
    kernel.saveChapterBeatCard({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      expectedCardVersion: 1,
      status: "LOCKED",
      coreGoal: "江渡拿到寒铁钎 v2",
      beats: ["试探老霍克", "拔出寒铁钎"],
      povChoiceAndEmotion: "克制警惕",
      mustHonorRules: ["寒铁钎"],
      forbiddenSpoilers: ["第九章核心机密"],
      targetLoopIds: []
    });

    const piService = runtime.piSessionService!;
    const session = piService.createSession({ ...scope, defaultRole: "WRITER", title: "2-Chapter" });
    await expect(
      piService.send({
        sessionId: session.sessionId,
        text: "按v1写",
        role: "WRITER",
        intent: "DISCUSSION",
        contextChapterId: "ch-1",
        expectedBeatCard: { chapterId: "ch-1", cardVersion: 1 }
      })
    ).rejects.toThrow(/STALE_BEAT_CARD/);

    // Ch2: WRITER with includeDraftOverlay: false must inherit Ch1 CANON digest & tail, with ZERO v3 distraction & ZERO Ch9 secret
    await piService.send({
      sessionId: session.sessionId,
      text: "请续写第2章开篇。",
      role: "WRITER",
      intent: "DISCUSSION",
      contextChapterId: "ch-2",
      includeDraftOverlay: false
    });

    const ch2Prompt = provider.capturedPrompts[provider.capturedPrompts.length - 1]!.system;
    expect(ch2Prompt).toContain("第一章完：江渡与老霍克交接铁钎，约定对岸补齐密码。");
    expect(ch2Prompt).toContain("冰面下传来沉闷敲击声");
    expect(ch2Prompt).not.toContain("UNACCEPTED_V3");
    expect(ch2Prompt).not.toContain("第九章核心机密");
  });

  it("Batch A Follow-up (B1, B2, M1): rejects unanchored CANON progressions, enforces omitted-selector WRITER ledger clamp, masks Graph spoilers & invalidates stale entity chunk index", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-batch-a-"));
    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (ctx.systemPrompt.includes("章节演进摘要") || user.includes("提取本章节摘要")) {
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "第一章：江渡确认水闸编号。",
              digestL1: "江渡在第一章核对水闸编号。",
              entityDeltas: [
                {
                  entityTitle: "江渡",
                  summary: "江渡拿着未入典草稿的暗号",
                  evidenceQuote: "未入典草稿独有暗号_UNACCEPTED_QUOTE"
                }
              ],
              newEntityProposals: [],
              liveState: {
                timeOrPhase: "第1日",
                location: "水闸",
                characterLocations: { 江渡: "水闸" },
                possessionOrStatus: {},
                openLoops: []
              },
              resolvedLoops: []
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return {
        message: { role: "assistant", content: "已按第1章范围回应。" },
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    });
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-ba", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 水闸", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-9", narrativeOrder: 9, title: "第九章 终局", createdAt: 9 });

    const jiang = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "江渡",
      aliases: ["渡鸦"],
      summaryL0: "主角",
      contentMarkdown: "主角江渡，关联 [[暗门密匙]]。",
      authorityTier: "CANON"
    });
    const secretEntry = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "暗门密匙",
      aliases: ["九号金钥"],
      summaryL0: "第9章揭晓的暗门密匙真相",
      safeSummaryPrompt: "（表面是普通铜件）",
      contentMarkdown: "暗门密匙在第9章才揭晓。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 9,
      outboundLinks: ["江渡"],
      authorityTier: "CANON"
    });

    // Ch1 accepted CANON source
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸",
      content: "江渡站在水闸边核对铭牌。",
      actor: { kind: "user", id: "author" },
      operationId: "op-ba-1"
    });
    const sub1 = kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-1",
      actor: { kind: "user", id: "author" },
      operationId: "op-ba-s1"
    });
    const acc1 = kernel.acceptSourceRevision({
      sourceRevisionId: sub1.id,
      expectedCurrentRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-ba-a1"
    });

    // B1.1: WIKI_PROGRESSION_APPEND CANON without sourceHash / wrong chapterOrder / fabricated quote must fail
    await expect(
      execCmd(runtime, {
        command: "WIKI_PROGRESSION_APPEND",
        entryId: jiang.id,
        scope,
        input: {
          chapterId: "ch-1",
          chapterOrder: 1,
          authorityTier: "CANON",
          summary: "无哈希直写",
          evidenceQuote: "江渡站在水闸边核对铭牌。"
        }
      })
    ).rejects.toThrow(/STALE_CANON_SOURCE|CANON_SOURCE_REQUIRED/);

    await expect(
      execCmd(runtime, {
        command: "WIKI_PROGRESSION_APPEND",
        entryId: jiang.id,
        scope,
        input: {
          chapterId: "ch-1",
          chapterOrder: 1,
          authorityTier: "CANON",
          summary: "伪造原文引文",
          evidenceQuote: "不存在于已接受正文的句子",
          sourceHash: acc1.contentHash
        }
      })
    ).rejects.toThrow(/CANON_PROGRESSION_EVIDENCE_MISMATCH/);

    await expect(
      execCmd(runtime, {
        command: "WIKI_PROGRESSION_APPEND",
        entryId: jiang.id,
        scope,
        input: {
          chapterId: "ch-1",
          chapterOrder: 9,
          authorityTier: "CANON",
          summary: "错误章序",
          evidenceQuote: "江渡站在水闸边核对铭牌。",
          sourceHash: acc1.contentHash
        }
      })
    ).rejects.toThrow(/INVALID_CANON_CHAPTER_ORDER/);

    // B1.2: TEMPORAL_WIKI_UPSERT with failing CANON progression must roll back the entry upsert atomically
    await expect(
      execCmd(runtime, {
        command: "TEMPORAL_WIKI_UPSERT",
        input: {
          projectId: scope.projectId,
          branchId: scope.branchId,
          category: "LOCATION_FACTION",
          title: "原子回滚测试地点",
          contentMarkdown: "不应半写入",
          authorityTier: "CANON",
          progressions: [
            {
              chapterId: "ch-1",
              chapterOrder: 1,
              authorityTier: "CANON",
              summary: "失败演进",
              evidenceQuote: "不存在的引文",
              sourceHash: acc1.contentHash
            }
          ]
        }
      })
    ).rejects.toThrow(/CANON_PROGRESSION_EVIDENCE_MISMATCH/);
    expect(kernel.listTemporalWikiEntries(scope).some((e) => e.title === "原子回滚测试地点")).toBe(false);

    // B1.3: commitCanonChapterConsolidation with stale sourceHash must reject instead of overwriting actualHash
    expect(() =>
      kernel.commitCanonChapterConsolidation({
        scope,
        chapterId: "ch-1",
        chapterOrder: 1,
        chapterTitle: "第一章 水闸",
        expectedAcceptedRevisionId: acc1.id,
        expectedContentHash: acc1.contentHash,
        digest: {
          projectId: scope.projectId,
          branchId: scope.branchId,
          chapterId: "ch-1",
          chapterOrder: 1,
          chapterTitle: "第一章 水闸",
          authorityTier: "CANON",
          lifecycleState: "CANON_LOCKED",
          revisionId: acc1.id,
          contentHash: acc1.contentHash,
          summaryL0: "s",
          digestL1: "d",
          entityMentions: [],
          openLoops: [],
          openLoopItems: [],
          resolvedLoops: []
        },
        chunks: [{ paragraphIndex: 1, text: "江渡站在水闸边核对铭牌。", entityIds: [jiang.id] }],
        progressions: [
          {
            entryId: jiang.id,
            summary: "跨稿陈旧哈希",
            evidenceQuote: "江渡站在水闸边核对铭牌。",
            sourceHash: "stale-hash-0000"
          }
        ]
      })
    ).toThrow(/STALE_CANON_SOURCE/);

    // B1.4: CHAPTER_LOCK_CANON_DIGEST filters/drops LLM delta whose evidenceQuote is not in accepted text
    const lockRes = await execCmd(runtime, {
      command: "CHAPTER_LOCK_CANON_DIGEST",
      scope,
      chapterId: "ch-1",
      operationId: "op-ba-lock-1"
    }) as { appliedProgressions: Array<{ evidenceQuote?: string }> };
    expect(lockRes.appliedProgressions.some((p) => p.evidenceQuote?.includes("UNACCEPTED_QUOTE"))).toBe(false);

    // Ch9 accepted digest + future thread for B2 test
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-9",
      title: "第九章 终局",
      content: "第九章绝密结局正文_CH9_BODY_LEAK。",
      actor: { kind: "user", id: "author" },
      operationId: "op-ba-9"
    });
    const sub9 = kernel.submitSourceRevision({
      ...scope,
      chapterId: "ch-9",
      actor: { kind: "user", id: "author" },
      operationId: "op-ba-s9"
    });
    const acc9 = kernel.acceptSourceRevision({
      sourceRevisionId: sub9.id,
      expectedCurrentRevisionId: null,
      actor: { kind: "user", id: "author" },
      operationId: "op-ba-a9"
    });
    kernel.saveChapterDigest({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-9",
      chapterOrder: 9,
      chapterTitle: "第九章 终局",
      authorityTier: "CANON",
      lifecycleState: "CANON_LOCKED",
      revisionId: acc9.id,
      contentHash: acc9.contentHash,
      summaryL0: "第9章绝密剧透摘要_CH9_LEDGER_LEAK",
      digestL1: "第9章终局剧透细节",
      entityMentions: [],
      openLoops: [],
      openLoopItems: [],
      resolvedLoops: []
    });

    kernel.upsertWikiThreadPage({
      ...scope,
      title: "第九章暗门专题",
      focusPrompt: "暗门秘密",
      summaryL0: "第9章暗门真相",
      chapterRangeStart: 9,
      citations: [
        { chapterId: "ch-9", chapterOrder: 9, chapterTitle: "第九章 终局", quote: "暗门在第9章打开", authorityTier: "CANON" }
      ]
    });

    // B2.1: WRITER with omitted chapterId/boundaryChapterOrder must clamp ledger to Ch1 (never default to Ch9)
    const piService = runtime.piSessionService!;
    const writerSession = piService.createSession({ ...scope, defaultRole: "WRITER", title: "B2 Omitted Boundary" });
    await piService.send({
      sessionId: writerSession.sessionId,
      text: "请续写当前章。",
      role: "WRITER",
      intent: "DISCUSSION",
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    const writerPrompt = provider.capturedPrompts[provider.capturedPrompts.length - 1]!.system;
    expect(writerPrompt).not.toContain("CH9_LEDGER_LEAK");
    expect(writerPrompt).not.toContain("CH9_BODY_LEAK");

    // B2.2: Cross-branch snapshot must be rejected
    const otherBranchSnap = runtime.workingContextService.putSnapshot({
      projectId: scope.projectId,
      branchId: "branch-other",
      surface: "MANUSCRIPT",
      focusedObjectType: "CHAPTER",
      focusedObjectId: "ch-9",
      structuredState: { content: "其他分支第9章正文" }
    });
    await expect(
      piService.send({
        sessionId: writerSession.sessionId,
        text: "跨分支探针",
        role: "WRITER",
        intent: "DISCUSSION",
        workingContextSnapshotId: otherBranchSnap.snapshotId
      })
    ).rejects.toThrow(/SNAPSHOT_BRANCH_MISMATCH/);

    // B2.3: NovelGraph explore with revealSpoilers: false must NOT leak hidden title/aliases or future Ch9 thread title
    const secretQuery = kernel.novelGraph.explore({
      ...scope,
      query: "九号金钥",
      boundaryChapterOrder: 1,
      includeDraftOverlay: false,
      revealSpoilers: false,
      role: "WRITER"
    });
    expect(JSON.stringify(secretQuery.matchedWikiEntries)).not.toContain("暗门密匙");
    expect(JSON.stringify(secretQuery.matchedWikiEntries)).not.toContain("九号金钥");

    const publicQuery = kernel.novelGraph.explore({
      ...scope,
      query: "江渡",
      boundaryChapterOrder: 1,
      includeDraftOverlay: false,
      revealSpoilers: false,
      role: "WRITER"
    });
    expect(JSON.stringify(publicQuery)).not.toContain("暗门密匙");
    expect(JSON.stringify(publicQuery)).not.toContain("第九章暗门专题");

    // M1: Downgrading a CANON entry to DRAFT must invalidate paragraph chunk entityIds
    const badgeEntry = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "铭牌",
      summaryL0: "水闸铭牌",
      contentMarkdown: "水闸铭牌。",
      authorityTier: "CANON"
    });
    kernel.novelGraph.indexChapterParagraphs(scope, "ch-1", { includeDraftOverlay: false, force: true });
    const beforeDowngrade = kernel.novelGraph.getParagraphContext(scope, {
      chapterId: "ch-1",
      paragraphIndex: 1,
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    expect(beforeDowngrade.paragraphs[0]?.entityIds).toContain(badgeEntry.id);

    // Downgrade badgeEntry to DRAFT without changing Ch1 text
    kernel.upsertTemporalWikiEntry({
      id: badgeEntry.id,
      ...scope,
      category: "WORLD_RULE",
      title: "铭牌",
      summaryL0: "水闸铭牌",
      contentMarkdown: "水闸铭牌。",
      authorityTier: "DRAFT"
    });
    const afterDowngradeExplore = kernel.novelGraph.explore({
      ...scope,
      query: "水闸",
      boundaryChapterOrder: 1,
      includeDraftOverlay: false,
      revealSpoilers: false,
      role: "WRITER"
    });
    expect(afterDowngradeExplore.verbatimSpans[0]?.entityIds ?? []).not.toContain(badgeEntry.id);
    const afterDowngradeCtx = kernel.novelGraph.getParagraphContext(scope, {
      chapterId: "ch-1",
      paragraphIndex: 1,
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    expect(afterDowngradeCtx.paragraphs[0]?.entityIds ?? []).not.toContain(badgeEntry.id);
  });

  it("Batch B Follow-up (H1, H2, H3, M3): CANON operationId idempotency & dual-DB isolation, chapter-bound proposal evidence, paraphrase loop stability & v45/v46/v47->v48 migration", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-batch-b-"));
    let llmCallCount = 0;
    let paraphraseMode = false;
    const provider = new ScriptedModelProvider(async (ctx) => {
      llmCallCount += 1;
      const user = String(ctx.messages[0]?.content ?? "");
      if (ctx.systemPrompt.includes("记忆") || user.includes("章节")) {
        const isRing = user.includes("铁指环");
        const isKey = user.includes("铜钥匙");
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: isKey ? "第一章：铜钥匙之谜。" : "摘要",
              digestL1: isKey ? "江渡在桌上发现铜钥匙。" : "详情",
              openLoops: isKey
                ? paraphraseMode
                  ? ["铜钥匙的去向成谜。"]
                  : ["铜钥匙去了哪里？"]
                : [],
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [],
              wikiUpdates: isRing
                ? [
                    {
                      title: "铁指环",
                      entityKind: "ITEM",
                      significance: "MAJOR",
                      category: "WORLD_RULE",
                      summary: user.includes("裂开") ? "铁指环在第二章裂开" : "铁指环在第一章发光",
                      evidenceQuote: user.includes("裂开") ? "铁指环裂开一道缝。" : "铁指环在桌上发光。"
                    }
                  ]
                : []
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return { message: { role: "assistant", content: "ok" }, usage: { inputTokens: 5, outputTokens: 5 } };
    });
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-bb", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章", createdAt: 2 });

    // H2: Ch1 & Ch2 both propose "铁指环"; Ch2 deletes it without re-consolidating; accepting from Ch1 must use Ch1's live evidence!
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "铁指环在桌上发光。",
      actor: { kind: "user", id: "author" },
      operationId: "op-bb-1"
    });
    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    const d1Cons = await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-cons-d1");
    expect(d1Cons.usedLlm).toBe(true);
    // H1: Replay DRAFT operationId must preserve usedLlm: true and call model only once
    const callsBeforeReplayDraft = llmCallCount;
    const d1Replay = await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-cons-d1");
    expect(llmCallCount).toBe(callsBeforeReplayDraft);
    expect(d1Replay.usedLlm).toBe(true);

    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章",
      content: "铁指环裂开一道缝。",
      actor: { kind: "user", id: "author" },
      operationId: "op-bb-2"
    });
    await svc.consolidateDraft(scope, "ch-2", undefined, "DRAFT", "op-cons-d2");

    // Edit Ch2 to delete 铁指环 without re-consolidating Ch2
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第二章",
      content: "第二章现在空无一物。",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-bb-2-edit"
    });

    const ch1Inbox = kernel.listWikiProposals(scope, "PENDING", { chapterId: "ch-1", onlyValidEvidence: true });
    expect(ch1Inbox.length).toBe(1);
    const decided = kernel.decideWikiProposal({
      proposalId: ch1Inbox[0]!.id,
      action: "ACCEPT",
      scope,
      evidenceChapterId: "ch-1"
    } as any);
    expect(decided.entry?.progressions[0]?.chapterId).toBe("ch-1");
    expect(decided.entry?.progressions[0]?.chapterOrder).toBe(1);
    expect(decided.entry?.progressions[0]?.evidenceQuote).toContain("铁指环在桌上发光");

    // H2.2: Empty chapter text must NOT pass proposal evidence check
    const emptyProp = kernel.upsertWikiProposal({
      ...scope,
      title: "幽灵道具",
      entityKind: "ITEM",
      significance: "MAJOR",
      suggestedCategory: "WORLD_RULE",
      summary: "空章伪造提案",
      sourceChapterId: "ch-3",
      sourceChapterOrder: 3,
      sourceContentHash: ""
    });
    expect(() =>
      kernel.decideWikiProposal({ proposalId: emptyProp.id, action: "ACCEPT", scope })
    ).toThrow(/PROPOSAL_EVIDENCE_EXPIRED/);

    // H1 & H3: CANON lock operationId idempotency + conflict + paraphrase loop ID preservation
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "江渡看着桌上的铜钥匙。铜钥匙去了哪里？",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-bb-1-v2"
    });
    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-bb-s1" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-bb-a1" });

    const callsBeforeCanon = llmCallCount;
    const canon1 = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-canon-1");
    expect(llmCallCount).toBe(callsBeforeCanon + 1);
    const loopId1 = canon1.digest.openLoopItems?.[0]?.id;
    expect(loopId1).toBeTruthy();

    // Replay same CANON operationId -> 0 extra LLM calls & same result
    const canon1Replay = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-canon-1");
    expect(llmCallCount).toBe(callsBeforeCanon + 1);
    expect(canon1Replay.usedLlm).toBe(true);
    expect(canon1Replay.digest.openLoopItems?.[0]?.id).toBe(loopId1);

    // Author resolves loopId1
    kernel.setOpenLoopOverride(scope, loopId1!, "RESOLVED", {
      effectiveChapterOrder: 1,
      resolvedChapterOrder: 1,
      note: "已解决"
    });

    // H3: Re-lock CANON with paraphrased loop text -> must preserve loopId1!
    paraphraseMode = true;
    const canon2 = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-canon-2");
    expect(canon2.digest.openLoopItems?.[0]?.id).toBe(loopId1);

    // H1: Reusing op-canon-1 on a newer accepted revision (different sourceKey) must fail OPERATION_ID_CONFLICT
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "江渡收起了铜钥匙，第二版定稿。",
      expectedDraftVersion: 2,
      actor: { kind: "user", id: "author" },
      operationId: "op-bb-1-v3"
    });
    const sub2 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-bb-s2" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub2.id, expectedCurrentRevisionId: sub1.id, actor: { kind: "user", id: "author" }, operationId: "op-bb-a2" });
    await expect(svc.lockCanonDigest(scope, "ch-1", undefined, "op-canon-1")).rejects.toThrow(/OPERATION_ID_CONFLICT/);

    // H1: Two separate SQLite connections on same file: replaying op-canon-3 on store2 hits operation cache without modifying DB
    const canon3 = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-canon-3");
    const store2 = new SqliteNarrativeStore(join(dataDir, "narrative.db"));
    try {
      const spyBegin = vi
        .spyOn(kernel, "beginConsolidationAttempt")
        .mockImplementationOnce((i) => store2.temporalWiki.beginConsolidationAttempt(i));
      const replayOld = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-canon-3");
      spyBegin.mockRestore();
      expect(replayOld.digest.summaryL0).toBe(canon3.digest.summaryL0);
      expect(replayOld.usedLlm).toBe(true);
      expect(kernel.getChapterDigest(scope, "ch-1", "CANON")?.contentHash).toBe(canon3.digest.contentHash);
    } finally {
      store2.close();
    }

    // M3: Migration v46 -> v48 preserves post-v46 intentional effective_chapter_order=1, and v47 -> v48 flags ambiguous mig47 rows NEEDS_REVIEW
    const mig46Path = join(dataDir, "mig46.db");
    const db46 = new DatabaseSync(mig46Path);
    db46.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, description TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (45, 1000, 'v45'), (46, 2000, 'v46');
      CREATE TABLE open_loop_overrides (
        project_id TEXT NOT NULL, branch_id TEXT NOT NULL, loop_id TEXT NOT NULL,
        status TEXT NOT NULL, effective_chapter_order INTEGER NOT NULL DEFAULT 1,
        resolved_chapter_order INTEGER, note TEXT, updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, branch_id, loop_id)
      );
      CREATE TABLE wiki_entity_proposals (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        title TEXT NOT NULL, entity_kind TEXT NOT NULL, significance TEXT NOT NULL,
        suggested_category TEXT NOT NULL, summary TEXT NOT NULL, evidence_quote TEXT,
        source_chapter_id TEXT NOT NULL, source_chapter_order INTEGER NOT NULL,
        status TEXT NOT NULL, merged_into_entry_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO open_loop_overrides VALUES ('p', 'main', 'pre-v46', 'RESOLVED', 1, 5, 'old', 1000);
      INSERT INTO open_loop_overrides VALUES ('p', 'main', 'post-v46-intentional', 'RESOLVED', 1, 9, 'author chose 1', 3000);
    `);
    migrateDatabase(db46);
    const rows46 = db46.prepare("SELECT loop_id, effective_chapter_order, review_status FROM open_loop_overrides ORDER BY loop_id").all() as any[];
    expect(rows46).toEqual([
      { loop_id: "post-v46-intentional", effective_chapter_order: 1, review_status: "CONFIRMED" },
      { loop_id: "pre-v46", effective_chapter_order: 5, review_status: "CONFIRMED" }
    ]);
    db46.close();

    const mig47Path = join(dataDir, "mig47.db");
    const db47 = new DatabaseSync(mig47Path);
    db47.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, description TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (45, 1000, 'v45'), (46, 2000, 'v46'), (47, 4000, 'v47');
      CREATE TABLE open_loop_overrides (
        project_id TEXT NOT NULL, branch_id TEXT NOT NULL, loop_id TEXT NOT NULL,
        status TEXT NOT NULL, effective_chapter_order INTEGER NOT NULL DEFAULT 1,
        resolved_chapter_order INTEGER, note TEXT, updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, branch_id, loop_id)
      );
      CREATE TABLE open_loop_override_events (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        loop_id TEXT NOT NULL, effective_chapter_order INTEGER NOT NULL, seq_in_chapter INTEGER NOT NULL DEFAULT 1,
        authority_tier TEXT NOT NULL DEFAULT 'AUTHOR', status TEXT NOT NULL, resolved_chapter_order INTEGER,
        source_content_hash TEXT, note TEXT, updated_at INTEGER NOT NULL
      );
      INSERT INTO open_loop_overrides VALUES ('p', 'main', 'ambiguous-mig47', 'RESOLVED', 9, 9, 'maybe overwritten', 3000);
      INSERT INTO open_loop_override_events VALUES ('mig47:p:main:ambiguous-mig47', 'p', 'main', 'ambiguous-mig47', 9, 1, 'AUTHOR', 'RESOLVED', 9, NULL, 'maybe overwritten', 3000);
    `);
    migrateDatabase(db47);
    const rows47 = db47.prepare("SELECT loop_id, review_status FROM open_loop_overrides").all() as any[];
    expect(rows47).toEqual([{ loop_id: "ambiguous-mig47", review_status: "NEEDS_REVIEW" }]);
    db47.close();
  });

  it("Batch C Follow-up (H4, H5, M2): PiWorkbenchClient wires expectedBeatCard through PI_SESSION_SEND, CHAPTER_CONSOLIDATE_DRAFT enforces expectedDraftVersion & StoryProgressLedger respects includeDraftOverlay=false handoff", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-batch-c-"));
    let modelCalls = 0;
    const provider = new ScriptedModelProvider(async () => {
      modelCalls += 1;
      return { message: { role: "assistant", content: "ok" }, usage: { inputTokens: 5, outputTokens: 5 } };
    });
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-bc", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章", createdAt: 2 });

    // Lock BeatCard v1 on ch-1
    kernel.saveChapterBeatCard({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      status: "LOCKED",
      coreGoal: "测试目标 v1",
      beats: ["节拍1"],
      povChoiceAndEmotion: "平静",
      mustHonorRules: [],
      forbiddenSpoilers: [],
      targetLoopIds: []
    });

    // Wire PiWorkbenchClient through real runtime.dispatcher.executeCommand
    const wbClient = new PiWorkbenchClient({
      sendCommand: (payload: any) => execCmd(runtime, payload)
    } as any);
    const session = await wbClient.createSession({ ...scope, defaultRole: "WRITER", title: "BC Session" });

    // Bump BeatCard to v2
    kernel.saveChapterBeatCard({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      expectedCardVersion: 1,
      status: "LOCKED",
      coreGoal: "测试目标 v2",
      beats: ["节拍1", "节拍2"],
      povChoiceAndEmotion: "平静",
      mustHonorRules: [],
      forbiddenSpoilers: [],
      targetLoopIds: []
    });

    // H5: PiWorkbenchClient.sendTurn with stale v1 must fail BEFORE calling model!
    await expect(
      wbClient.sendTurn({
        sessionId: session.sessionId,
        text: "按v1起草",
        role: "WRITER",
        intent: "DISCUSSION",
        contextChapterId: "ch-1",
        expectedBeatCard: { chapterId: "ch-1", cardVersion: 1 }
      })
    ).rejects.toThrow(/STALE_BEAT_CARD/);
    expect(modelCalls).toBe(0);

    // H5: Cross-chapter expectedBeatCard must fail BEFORE calling model!
    await expect(
      wbClient.sendTurn({
        sessionId: session.sessionId,
        text: "跨章细纲卡",
        role: "WRITER",
        intent: "DISCUSSION",
        contextChapterId: "ch-1",
        expectedBeatCard: { chapterId: "ch-2", cardVersion: 1 }
      })
    ).rejects.toThrow(/BEAT_CARD_CHAPTER_MISMATCH|STALE_BEAT_CARD/);
    expect(modelCalls).toBe(0);

    // H4: CHAPTER_CONSOLIDATE_DRAFT with stale expectedDraftVersion must fail STALE_CONSOLIDATION
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "第一版草稿。",
      actor: { kind: "user", id: "author" },
      operationId: "op-bc-1"
    });
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "第二版草稿。",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-bc-2"
    });
    await expect(
      execCmd(runtime, {
        command: "CHAPTER_CONSOLIDATE_DRAFT",
        scope,
        chapterId: "ch-1",
        expectedDraftVersion: 1,
        expectedContentHash: computeWorkingTextHash("第一版草稿。")
      })
    ).rejects.toThrow(/STALE_CONSOLIDATION/);
  }, 15000);

  it("Final Phase A (B1 3 paths & B2 Runtime query boundaries): blocks DRAFT loop secret leak into CANON prompt, stops sentence-swapping for bad quotes, preserves AUTHOR progressions & clamps omitted-boundary WRITER queries", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-final-pa-"));
    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (ctx.systemPrompt.includes("记忆") || user.includes("铜钥匙")) {
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "第一章：铜钥匙仍在墙上。",
              digestL1: "江渡看到铜钥匙挂在墙上。",
              openLoops: [],
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [],
              wikiUpdates: [
                {
                  title: "铜钥匙",
                  entityKind: "ITEM",
                  significance: "MAJOR",
                  category: "WORLD_RULE",
                  summary: "铜钥匙已被彻底熔毁",
                  evidenceQuote: "不存在的句子：铜钥匙已在炉火中化为铁水"
                }
              ]
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return { message: { role: "assistant", content: "ok" }, usage: { inputTokens: 5, outputTokens: 5 } };
    });
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-pa", branchId: "main" };

    // B2 empty catalog check
    const emptyExplore = await execQuery(runtime, {
      query: "NOVEL_GRAPH_EXPLORE",
      input: { ...scope, query: "铜钥匙", role: "WRITER", includeDraftOverlay: false, revealSpoilers: false }
    }) as any;
    expect(emptyExplore.boundaryChapterOrder).toBe(0);
    expect(emptyExplore.verbatimSpans).toEqual([]);
    await expect(
      execQuery(runtime, {
        query: "NOVEL_GRAPH_EXPLORE",
        input: { ...scope, query: "铜钥匙", boundaryChapterId: "ch-missing", role: "WRITER" }
      })
    ).rejects.toThrow(/INVALID_NARRATIVE_BOUNDARY/);

    // Register 9 chapters
    for (let i = 1; i <= 9; i++) {
      kernel.registerChapterOrder({ ...scope, chapterId: `ch-${i}`, narrativeOrder: i, title: `第${i}章`, createdAt: i });
    }
    const keyWiki = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "铜钥匙",
      summaryL0: "旧铜钥匙",
      contentMarkdown: "铜钥匙。",
      authorityTier: "CANON"
    });
    kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "隐藏幕后",
      summaryL0: "第9章终极幕后",
      safeSummaryPrompt: "（未揭示线索）",
      contentMarkdown: "秘密真相。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 9,
      authorityTier: "CANON"
    });

    // Ch1 accepted source vs DRAFT with matching 8-char prefix + secret
    const accText1 = "江渡握着铜钥匙。铜钥匙仍挂在墙上。";
    kernel.createWorkingDraft({ ...scope, chapterId: "ch-1", title: "第1章", content: accText1, actor: { kind: "user", id: "author" }, operationId: "op-pa-1" });
    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-pa-s1" });
    const acc1 = kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pa-a1" });

    // Consolidate DRAFT with a loop sharing first 8 chars of accepted text + secret suffix
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章",
      content: "江渡握着铜钥匙。铜钥匙仍挂在墙上。江渡握着铜钥匙？幕后真凶是老霍克_DRAFT_LOOP_SECRET",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-pa-1-d2"
    });
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterTitle: "第1章",
      authorityTier: "DRAFT",
      lifecycleState: "WORKING_COMPLETE",
      summaryL0: "草稿摘要",
      digestL1: "草稿细节",
      openLoops: ["江渡握着铜钥匙_DRAFT_LOOP_SECRET"],
      openLoopItems: [{ id: "L001-draft01", text: "江渡握着铜钥匙？幕后真凶是老霍克_DRAFT_LOOP_SECRET", openedChapterOrder: 1 }],
      resolvedLoops: [],
      mentionedWikiIds: [keyWiki.id],
      contentHash: computeWorkingTextHash("draft")
    });

    // B1 Path 3: Author writes CANON progression via WIKI_PROGRESSION_APPEND BEFORE lockCanonDigest
    await execCmd(runtime, {
      command: "WIKI_PROGRESSION_APPEND",
      entryId: keyWiki.id,
      scope,
      input: {
        chapterId: "ch-1",
        chapterOrder: 1,
        authorityTier: "CANON",
        summary: "作者手工确认：铜钥匙仍挂在墙上",
        evidenceQuote: "铜钥匙仍挂在墙上。",
        sourceHash: acc1.contentHash
      }
    });

    // Lock CANON on Ch1
    const promptCountBeforeLock = provider.capturedPrompts.length;
    const lockRes = await execCmd(runtime, {
      command: "CHAPTER_LOCK_CANON_DIGEST",
      scope,
      chapterId: "ch-1",
      operationId: "op-pa-lock-1"
    }) as any;

    // B1 Path 1: Captured LLM prompt for lockCanonDigest MUST NOT contain _DRAFT_LOOP_SECRET
    const lockPrompt = provider.capturedPrompts[promptCountBeforeLock]!;
    expect(lockPrompt.system).not.toContain("_DRAFT_LOOP_SECRET");
    expect(JSON.stringify(lockPrompt.messages)).not.toContain("_DRAFT_LOOP_SECRET");

    // B1 Path 2: LLM's fabricated "铜钥匙已被彻底熔毁" with non-existent evidenceQuote MUST NOT enter CANON!
    // B1 Path 3: Author's "作者手工确认：铜钥匙仍挂在墙上" MUST be preserved (not overwritten or deleted)!
    const wikiAfterLock = kernel.getTemporalWikiEntry(keyWiki.id)!;
    const ch1CanonProgs = wikiAfterLock.progressions.filter((p) => p.chapterId === "ch-1" && p.authorityTier === "CANON");
    expect(ch1CanonProgs).toHaveLength(1);
    expect(ch1CanonProgs[0]!.summary).toBe("作者手工确认：铜钥匙仍挂在墙上");
    expect(JSON.stringify(ch1CanonProgs)).not.toContain("彻底熔毁");
    expect(lockRes.skippedProgressions?.some((s: any) => s.title === "铜钥匙")).toBe(true);

    // Ch8 accepted CANON content for B2 test
    const ch8Text = "第八章后文秘密_CH8_LEAK：铜钥匙其实是实验舱门禁。";
    kernel.createWorkingDraft({ ...scope, chapterId: "ch-8", title: "第8章", content: ch8Text, actor: { kind: "user", id: "author" }, operationId: "op-pa-8" });
    const sub8 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-8", actor: { kind: "user", id: "author" }, operationId: "op-pa-s8" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub8.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pa-a8" });
    kernel.novelGraph.indexChapterParagraphs(scope, "ch-8", { includeDraftOverlay: false, force: true });

    // B2: Runtime NOVEL_GRAPH_EXPLORE as WRITER with NO boundary must clamp to Ch1 and NEVER return Ch8#P1 or CH8_LEAK
    const writerExplore = await execQuery(runtime, {
      query: "NOVEL_GRAPH_EXPLORE",
      input: {
        ...scope,
        query: "铜钥匙",
        role: "WRITER",
        includeDraftOverlay: false,
        revealSpoilers: true // even if caller tries to request spoilers as WRITER!
      }
    }) as any;
    expect(writerExplore.boundaryChapterOrder).toBe(1);
    expect(JSON.stringify(writerExplore)).not.toContain("CH8_LEAK");
    expect(JSON.stringify(writerExplore)).not.toContain("Ch8#P1");
    expect(JSON.stringify(writerExplore)).not.toContain("隐藏幕后");
  });

  it("Final Phase B (H1, H2, H3, M3): lossless deep-equal operation receipts & fallback path, evidenceId binding on same-text rerun, intent-aware 1-to-1 loop matching & NEEDS_REVIEW ledger protection", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-final-pb-"));
    let loopMode: "STEAL" | "TOWER_GATE" | "REORDER" = "STEAL";
    let quoteVersion = 1;
    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (ctx.systemPrompt.includes("记忆") || user.includes("章节")) {
        const loops =
          loopMode === "STEAL"
            ? ["铜钥匙被谁偷走？"]
            : loopMode === "TOWER_GATE"
              ? ["铜钥匙能打开哪扇塔门？"]
              : ["铜钥匙能打开哪扇塔门？", "铜钥匙被谁偷走？"];
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "第一章摘要。",
              digestL1: "第一章详情。",
              openLoops: loops,
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [],
              wikiUpdates: user.includes("罗盘")
                ? [
                    {
                      title: "古旧罗盘",
                      entityKind: "ITEM",
                      significance: "MAJOR",
                      category: "WORLD_RULE",
                      summary: quoteVersion === 1 ? "罗盘初现" : "罗盘指针微颤",
                      evidenceQuote: quoteVersion === 1 ? "桌上放着古旧罗盘。" : "古旧罗盘指针微颤。"
                    }
                  ]
                : []
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return { message: { role: "assistant", content: "ok" }, usage: { inputTokens: 5, outputTokens: 5 } };
    });
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-pb", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章", createdAt: 2 });

    // H1: DRAFT consolidation deep-equal replay (including createdProposals[0].id & digest.updatedAt)
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章",
      content: "桌上放着古旧罗盘。古旧罗盘指针微颤。铜钥匙被谁偷走？铜钥匙能打开哪扇塔门？",
      actor: { kind: "user", id: "author" },
      operationId: "op-pb-1"
    });
    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    const firstCons = await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-pb-cons-1");
    const replayCons = await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-pb-cons-1");
    expect(replayCons).toEqual(firstCons);

    // H2: Same-manuscript rerun replaces evidenceQuote -> old evidenceId must be rejected with PROPOSAL_EVIDENCE_EXPIRED!
    const oldProps = kernel.listWikiProposals(scope, "PENDING", { chapterId: "ch-1", onlyValidEvidence: true });
    expect(oldProps[0]?.evidenceId).toBeTruthy();
    const staleEvidenceId = oldProps[0]!.evidenceId!;
    quoteVersion = 2;
    await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-pb-cons-2");

    await expect(
      execCmd(runtime, {
        command: "WIKI_PROPOSAL_DECIDE",
        input: {
          proposalId: oldProps[0]!.id,
          action: "ACCEPT",
          scope,
          evidenceChapterId: "ch-1"
          // missing evidenceId -> PROPOSAL_EVIDENCE_IDENTITY_REQUIRED
        }
      })
    ).rejects.toThrow(/PROPOSAL_EVIDENCE_IDENTITY_REQUIRED/);

    await expect(
      execCmd(runtime, {
        command: "WIKI_PROPOSAL_DECIDE",
        input: {
          proposalId: oldProps[0]!.id,
          action: "ACCEPT",
          scope,
          evidenceId: staleEvidenceId,
          evidenceChapterId: "ch-1"
        }
      })
    ).rejects.toThrow(/PROPOSAL_EVIDENCE_EXPIRED/);

    // Refresh & accept with new evidenceId succeeds
    const refreshedProps = kernel.listWikiProposals(scope, "PENDING", { chapterId: "ch-1", onlyValidEvidence: true });
    expect(refreshedProps[0]!.evidenceId).not.toBe(staleEvidenceId);
    const acceptedProp = await execCmd(runtime, {
      command: "WIKI_PROPOSAL_DECIDE",
      input: {
        proposalId: refreshedProps[0]!.id,
        action: "ACCEPT",
        scope,
        evidenceId: refreshedProps[0]!.evidenceId,
        evidenceChapterId: "ch-1"
      }
    }) as any;
    expect(acceptedProp.entry.progressions[0].evidenceQuote).toBe("古旧罗盘指针微颤。");

    // H3: Distinct interrogative intent must NOT inherit resolved ID!
    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-pb-s1" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pb-a1" });

    loopMode = "STEAL";
    const lock1 = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-pb-lock-1");
    const stealLoopId = lock1.digest.openLoopItems![0]!.id;
    kernel.setOpenLoopOverride(scope, stealLoopId, "RESOLVED", { effectiveChapterOrder: 1, resolvedChapterOrder: 1, note: "已知小偷" });

    loopMode = "TOWER_GATE";
    const lock2 = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-pb-lock-2");
    const gateLoopId = lock2.digest.openLoopItems![0]!.id;
    expect(gateLoopId).not.toBe(stealLoopId);
    const ch2Ledger = kernel.getStoryProgressLedger(scope, { boundaryChapterId: "ch-2", includeDraftOverlay: false });
    expect(ch2Ledger.activeOpenLoopItems?.some((l) => l.id === gateLoopId)).toBe(true);

    // M3: Unconfirmed mig47 NEEDS_REVIEW override must NOT close loop in restricted WRITER ledger until author confirms
    const dbRaw = new DatabaseSync(join(dataDir, "narrative.db"));
    try {
      dbRaw.prepare(`
        INSERT OR REPLACE INTO open_loop_overrides (project_id, branch_id, loop_id, status, effective_chapter_order, resolved_chapter_order, review_status, note, updated_at)
        VALUES (?, ?, ?, 'RESOLVED', 1, 9, 'NEEDS_REVIEW', 'v47模糊回填', 5000)
      `).run(scope.projectId, scope.branchId, gateLoopId);
      dbRaw.prepare(`
        INSERT OR REPLACE INTO open_loop_override_events (id, project_id, branch_id, loop_id, effective_chapter_order, seq_in_chapter, authority_tier, status, resolved_chapter_order, review_status, note, updated_at)
        VALUES (?, ?, ?, ?, 1, 1, 'AUTHOR', 'RESOLVED', 9, 'NEEDS_REVIEW', 'v47模糊回填', 5000)
      `).run(`mig47:${scope.projectId}:${scope.branchId}:${gateLoopId}`, scope.projectId, scope.branchId, gateLoopId);
    } finally {
      dbRaw.close();
    }

    const restrictedLedger = kernel.storyLedger.buildLedger(scope, {
      boundaryChapterId: "ch-2",
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    expect(restrictedLedger.pendingReviewOverrides?.some((r) => r.loopId === gateLoopId)).toBe(true);
    expect(restrictedLedger.activeOpenLoopItems?.some((l) => l.id === gateLoopId)).toBe(true);

    // Author confirms override -> clears NEEDS_REVIEW
    kernel.setOpenLoopOverride(scope, gateLoopId, "RESOLVED", { effectiveChapterOrder: 1, resolvedChapterOrder: 1, note: "作者核实确认" });
    const confirmedLedger = kernel.storyLedger.buildLedger(scope, {
      boundaryChapterId: "ch-2",
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    expect(confirmedLedger.pendingReviewOverrides ?? []).toHaveLength(0);
    expect(confirmedLedger.resolvedOpenLoopItems?.some((l) => l.id === gateLoopId)).toBe(true);

    // H3 extended: Multi-loop REORDER keeps distinct 1-to-1 IDs + Ch3->Ch5 timeline
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-3", narrativeOrder: 3, title: "第三章", createdAt: 3 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-4", narrativeOrder: 4, title: "第四章", createdAt: 4 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-5", narrativeOrder: 5, title: "第五章", createdAt: 5 });
    loopMode = "REORDER";
    const reordered = await svc.lockCanonDigest(scope, "ch-1", undefined, "op-pb-lock-reorder");
    expect(reordered.digest.openLoopItems?.length).toBe(2);
    expect(reordered.digest.openLoopItems![0]!.id).toBe(gateLoopId);
    expect(reordered.digest.openLoopItems![1]!.id).toBe(stealLoopId);
    expect(reordered.digest.openLoopItems![0]!.id).not.toBe(reordered.digest.openLoopItems![1]!.id);

    kernel.setOpenLoopOverride(scope, gateLoopId, "ACTIVE", { effectiveChapterOrder: 1, note: "第1章重置活跃" });
    kernel.setOpenLoopOverride(scope, gateLoopId, "RESOLVED", { effectiveChapterOrder: 3, resolvedChapterOrder: 3, note: "第3章回收" });
    kernel.setOpenLoopOverride(scope, gateLoopId, "ACTIVE", { effectiveChapterOrder: 5, note: "第5章反转重开" });
    expect(kernel.storyLedger.buildLedger(scope, { boundaryChapterOrder: 2, includeDraftOverlay: false, includeBoundaryState: true, revealSpoilers: false }).activeOpenLoopItems?.some((l) => l.id === gateLoopId)).toBe(true);
    expect(kernel.storyLedger.buildLedger(scope, { boundaryChapterOrder: 3, includeDraftOverlay: false, includeBoundaryState: true, revealSpoilers: false }).resolvedOpenLoopItems?.some((l) => l.id === gateLoopId)).toBe(true);
    expect(kernel.storyLedger.buildLedger(scope, { boundaryChapterOrder: 5, includeDraftOverlay: false, includeBoundaryState: true, revealSpoilers: false }).activeOpenLoopItems?.some((l) => l.id === gateLoopId)).toBe(true);

    // H1 extended: DRAFT accepted-source fallback (draftVersion === 0) replay parity,
    // 2-connection IN_PROGRESS guard, and legacy receipt_version=1 rejection
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-fallback", narrativeOrder: 6, title: "第六章", createdAt: 6 });
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-fallback",
      title: "第六章",
      content: "第六章初始草稿。",
      actor: { kind: "user", id: "author" },
      operationId: "op-pb-fb-d"
    });
    const subFb = kernel.submitSourceRevision({ ...scope, chapterId: "ch-fallback", actor: { kind: "user", id: "author" }, operationId: "op-pb-fb-s" });
    kernel.acceptSourceRevision({ sourceRevisionId: subFb.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pb-fb-a" });
    const fbDb = new DatabaseSync(join(dataDir, "narrative.db"));
    try {
      fbDb.prepare("DELETE FROM working_drafts WHERE project_id = ? AND branch_id = ? AND chapter_id = ?").run(scope.projectId, scope.branchId, "ch-fallback");
    } finally {
      fbDb.close();
    }
    const fb1 = await svc.consolidateDraft(scope, "ch-fallback", undefined, "DRAFT", "op-pb-fb-cons");
    const fb2 = await svc.consolidateDraft(scope, "ch-fallback", undefined, "DRAFT", "op-pb-fb-cons");
    expect(fb2).toEqual(fb1);

    const storeConn2 = new SqliteNarrativeStore(join(dataDir, "narrative.db"));
    try {
      const attempt = storeConn2.beginConsolidationAttempt({
        scope,
        chapterId: "ch-fallback",
        authorityTier: "DRAFT",
        sourceKey: "in-flight-key",
        operationId: "op-pb-inflight"
      });
      expect(attempt.alreadyCompleted).toBe(false);
      expect(() =>
        kernel.beginConsolidationAttempt({
          scope,
          chapterId: "ch-fallback",
          authorityTier: "DRAFT",
          sourceKey: "in-flight-key",
          operationId: "op-pb-inflight"
        })
      ).toThrow(/OPERATION_IN_PROGRESS/);

      const legacyDb = new DatabaseSync(join(dataDir, "narrative.db"));
      try {
        legacyDb.prepare(
          `INSERT INTO chapter_consolidation_operations (
             project_id, branch_id, chapter_id, authority_tier, operation_id,
             source_key, request_seq, result_json, status, receipt_version, created_at
           ) VALUES (?, ?, 'ch-fallback', 'DRAFT', 'op-pb-legacy-v1', 'legacy-key', 1, '{}', 'COMPLETED', 1, 1000)`
        ).run(scope.projectId, scope.branchId);
      } finally {
        legacyDb.close();
      }
      expect(() =>
        kernel.beginConsolidationAttempt({
          scope,
          chapterId: "ch-fallback",
          authorityTier: "DRAFT",
          sourceKey: "legacy-key",
          operationId: "op-pb-legacy-v1"
        })
      ).toThrow(/LEGACY_OPERATION_RECEIPT_INCOMPLETE/);
    } finally {
      storeConn2.close();
    }

    // M3 extended: Simultaneous 2-connection v46/v47/v48 -> v49 migrations with integrity_check & foreign_key_check
    for (const fromVer of [46, 47, 48]) {
      const migDir = await mkdtemp(join(tmpdir(), `w95-mig-v${fromVer}-`));
      const migDbPath = join(migDir, "mig.db");
      cleanups.push(() => rm(migDir, { recursive: true, force: true }));
      const seedDb = new DatabaseSync(migDbPath);
      migrateDatabase(seedDb, { targetVersion: fromVer });
      seedDb.close();

      const [m1, m2] = [new DatabaseSync(migDbPath), new DatabaseSync(migDbPath)];
      await Promise.all([
        Promise.resolve().then(() => migrateDatabase(m1)),
        Promise.resolve().then(() => migrateDatabase(m2))
      ]);
      const integrity = m1.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      const fk = m1.prepare("PRAGMA foreign_key_check").all();
      const maxVer = m1.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number };
      m1.close();
      m2.close();
      expect(integrity.integrity_check).toBe("ok");
      expect(fk).toHaveLength(0);
      expect(maxVer.v).toBe(49);
    }
  });

  it("Final Phase C (H4.2 & M2): stale draft overlay exits active ledger/chunk/proposal projections on edit/undo & CHAPTER_HANDOFF_PREVIEW_GET matches Pi WRITER handoff across contiguous, gap (Ch1->Ch3), and end-of-book chapters", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-final-pc-"));
    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (ctx.systemPrompt.includes("记忆") || user.includes("章节")) {
        if (user.includes("白银罗盘")) {
          return {
            message: {
              role: "assistant",
              content: JSON.stringify({
                summaryL0: "第一章替换稿摘要_V2。",
                digestL1: "林雾取走白银罗盘，江渡受伤。",
                openLoops: ["白银罗盘为何发烫？"],
                resolvedLoops: [],
                resolvedLoopIds: [],
                statePatches: [
                  {
                    kind: "LIFE_STATUS",
                    subject: "江渡",
                    value: "INJURED",
                    note: "替换稿受伤"
                  }
                ],
                wikiUpdates: [
                  {
                    title: "白银罗盘",
                    entityKind: "ITEM",
                    significance: "MAJOR",
                    category: "WORLD_RULE",
                    summary: "林雾取走的白银罗盘",
                    evidenceQuote: "林雾取走白银罗盘。"
                  }
                ]
              })
            },
            usage: { inputTokens: 10, outputTokens: 10 }
          };
        }
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "第一章初始摘要_V1。",
              digestL1: "江渡守在水闸。",
              openLoops: ["水闸钥匙去向何处？"],
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [
                {
                  kind: "LIFE_STATUS",
                  subject: "江渡",
                  value: "ALIVE",
                  note: "守在水闸"
                }
              ],
              wikiUpdates: []
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return { message: { role: "assistant", content: "ok" }, usage: { inputTokens: 5, outputTokens: 5 } };
    });

    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-pc", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 水闸", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-3", narrativeOrder: 3, title: "第三章 塔门", createdAt: 3 });

    // H4.2: Create v1 -> consolidate -> replace with v2 -> consolidate -> undo Stage 1 (back to v1) while Stage 2 failed
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸",
      content: "第一章初始正文。江渡守在水闸。",
      actor: { kind: "user", id: "author" },
      operationId: "op-pc-d1"
    });
    const svc = new ChapterConsolidationService(kernel, runtime.providerFactory);
    await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-pc-c1");

    const independentEntry = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "WORLD_RULE",
      title: "水闸铁律",
      summaryL0: "作者手动词条",
      contentMarkdown: "水闸铁律不可违。",
      authorityTier: "CANON"
    });

    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸",
      content: "第一章替换稿。林雾取走白银罗盘。江渡受伤。",
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-pc-d2"
    });
    const v2Cons = await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-pc-c2");
    expect(v2Cons.createdProposals?.[0]?.title).toBe("白银罗盘");

    // Undo Stage 1 succeeded (back to v1), Stage 2 not yet run -> draftDigest/chunks/proposals still hold v2!
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸",
      content: "第一章初始正文。江渡守在水闸。",
      expectedDraftVersion: 2,
      actor: { kind: "user", id: "author" },
      operationId: "op-pc-undo1"
    });

    const staleLedger = kernel.getStoryProgressLedger(scope, {
      boundaryChapterOrder: 2,
      includeDraftOverlay: true,
      includeBoundaryState: true
    });
    expect(staleLedger.allChapters.find((c) => c.chapterId === "ch-1")?.isStale).toBe(true);
    expect(staleLedger.allChapters.find((c) => c.chapterId === "ch-1")?.lifecycleState).toBe("NEEDS_RECONCILE");
    const jiangState = staleLedger.liveState?.characterStates.find((c) => c.name === "江渡");
    expect(jiangState?.status).not.toBe("INJURED");

    const activeExplore = kernel.novelGraph.explore({
      ...scope,
      query: "白银罗盘",
      boundaryChapterOrder: 2,
      includeDraftOverlay: true,
      revealSpoilers: true
    });
    expect(activeExplore.verbatimSpans.some((c) => c.text.includes("白银罗盘"))).toBe(false);

    const validPropsNoChapter = kernel.listWikiProposals(scope, "PENDING", { onlyValidEvidence: true });
    expect(validPropsNoChapter.some((p) => p.title === "白银罗盘")).toBe(false);
    expect(kernel.getTemporalWikiEntry(independentEntry.id)?.title).toBe("水闸铁律");

    // M2: Lock CANON v1 on Ch1, then write unpromoted v2 DRAFT, and test Ch1 -> Ch3 (gap!) & Ch3 end-of-book
    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-pc-s1" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pc-a1" });
    await svc.lockCanonDigest(scope, "ch-1", undefined, "op-pc-lock1");

    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸",
      content: "第一章替换稿。林雾取走白银罗盘。江渡受伤。",
      expectedDraftVersion: 3,
      actor: { kind: "user", id: "author" },
      operationId: "op-pc-d4"
    });
    await svc.consolidateDraft(scope, "ch-1", undefined, "DRAFT", "op-pc-c4");

    kernel.saveChapterBeatCard({
      ...scope,
      chapterId: "ch-3",
      chapterOrder: 3,
      status: "LOCKED",
      coreGoal: "第三章推开塔门",
      beats: ["检查白银/水闸线索"],
      povChoiceAndEmotion: "江渡 · 戒备",
      mustHonorRules: [],
      forbiddenSpoilers: [],
      targetLoopIds: []
    });

    const canonHandoff = (await execQuery(runtime, {
      query: "CHAPTER_HANDOFF_PREVIEW_GET",
      scope,
      fromChapterId: "ch-1",
      includeDraftOverlay: false
    })) as any;
    expect(canonHandoff.hasNextChapter).toBe(true);
    expect(canonHandoff.targetChapterId).toBe("ch-3");
    expect(canonHandoff.targetChapterOrder).toBe(3);
    expect(canonHandoff.predecessorChapterOrder).toBe(1);
    expect(canonHandoff.previousChapterTail?.authorityTier).toBe("CANON");
    expect(canonHandoff.previousChapterTail?.tailText).toContain("江渡守在水闸");
    expect(canonHandoff.previousChapterDigest?.authorityTier).toBe("CANON");
    expect(canonHandoff.nextBeatCard?.coreGoal).toBe("第三章推开塔门");

    const piService = runtime.piSessionService!;
    const ch3Session = piService.createSession({ ...scope, defaultRole: "WRITER", title: "M2 Ch3 Gap" });
    await piService.send({
      sessionId: ch3Session.sessionId,
      text: "准备开写第三章。",
      role: "WRITER",
      intent: "DISCUSSION",
      contextChapterId: "ch-3",
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    const canonPrompt = provider.capturedPrompts[provider.capturedPrompts.length - 1]!.system;
    expect(canonPrompt).toContain("江渡守在水闸");
    expect(canonPrompt).not.toContain("林雾取走白银罗盘");

    const draftHandoff = (await execQuery(runtime, {
      query: "CHAPTER_HANDOFF_PREVIEW_GET",
      scope,
      fromChapterId: "ch-1",
      includeDraftOverlay: true
    })) as any;
    expect(draftHandoff.previousChapterTail?.authorityTier).toBe("DRAFT");
    expect(draftHandoff.previousChapterTail?.tailText).toContain("林雾取走白银罗盘");

    const endHandoff = (await execQuery(runtime, {
      query: "CHAPTER_HANDOFF_PREVIEW_GET",
      scope,
      fromChapterId: "ch-3",
      includeDraftOverlay: false
    })) as any;
    expect(endHandoff.hasNextChapter).toBe(false);
  }, 30000);

  it("Final Phase D: Continuous 2-chapter writing loop + Pi WRITER prompt & real tool response audit", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w95-final-pd-"));
    const capturedToolMessages: ModelMessage[] = [];
    let ch2ToolTurnIssued = false;
    const provider = new ScriptedModelProvider(async (ctx) => {
      const sys = ctx.systemPrompt;
      const user = String(ctx.messages[0]?.content ?? "");
      if (sys.includes("防跑偏") || user.includes("细纲")) {
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              aligned: true,
              summary: "正文贴合第1章细纲",
              findings: []
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      if (!sys.includes("ActiveRole=WRITER") && (sys.includes("记忆") || user.includes("章节"))) {
        if (user.includes("DRAFT_SECRET")) {
          return {
            message: {
              role: "assistant",
              content: JSON.stringify({
                summaryL0: "第一章未入典草稿_DRAFT_SECRET。",
                digestL1: "未入典草稿细节_DRAFT_SECRET。",
                openLoops: ["DRAFT_SECRET_LOOP？"],
                resolvedLoops: [],
                resolvedLoopIds: [],
                statePatches: [],
                wikiUpdates: []
              })
            },
            usage: { inputTokens: 10, outputTokens: 10 }
          };
        }
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "第一章：江渡与林雾在水闸暗渠交接青铜符牌。",
              digestL1: "第一幕水闸夜雨警戒；第二幕林雾递来青铜符牌。",
              openLoops: ["暗渠深处通往何方？"],
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [
                { kind: "ITEM_OWNER", subject: "青铜符牌", value: "江渡", note: "林雾递交" }
              ],
              wikiUpdates: [
                {
                  title: "青铜符牌",
                  entityKind: "ITEM",
                  significance: "MAJOR",
                  category: "WORLD_RULE",
                  summary: "开启水闸暗渠的通行信物",
                  evidenceQuote: "林雾递来青铜符牌。"
                }
              ]
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }

      // Ch2 WRITER multi-turn tool calls: turn 1 invokes narrative_explore, manuscript_read(ch-1), manuscript_read(ch-9)
      const toolResults = ctx.messages.filter((m) => m.role === "toolResult" || (m.role as string) === "tool");
      if (!ch2ToolTurnIssued) {
        ch2ToolTurnIssued = true;
        return {
          message: {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "tc-explore", name: "narrative_explore", arguments: { query: "青铜符牌" } },
              { id: "tc-ms-1", name: "manuscript_read", arguments: { chapterId: "ch-1" } },
              { id: "tc-ms-9", name: "manuscript_read", arguments: { chapterId: "ch-9" } }
            ]
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      capturedToolMessages.push(...toolResults);
      return {
        message: { role: "assistant", content: "第二章续写完成，已核对第1章入典事实与工具回包。" },
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    });

    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const kernel = runtime.kernel;
    const scope = { projectId: "proj-pd", branchId: "main" };
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第一章 水闸夜雨", createdAt: 1 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第二章 暗渠回声", createdAt: 2 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-9", narrativeOrder: 9, title: "第九章 终局", createdAt: 9 });

    // Future Ch9 secret entry & CANON digest (must NEVER leak to Ch2 WRITER)
    kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "SECRET_FORESHADOW",
      title: "九幽残卷",
      summaryL0: "第9章终极秘密_CH9_SECRET",
      contentMarkdown: "九幽残卷真正持有者是幕后主谋_CH9_SECRET。",
      visibility: "SPOILER_HIDDEN",
      revealChapterOrder: 9,
      safeSummaryPrompt: "尚不知晓的古代文献。",
      authorityTier: "CANON"
    });
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-9",
      title: "第九章 终局",
      content: "第九章绝密正文_CH9_BODY_SECRET。",
      actor: { kind: "user", id: "author" },
      operationId: "op-pd-9"
    });
    const sub9 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-9", actor: { kind: "user", id: "author" }, operationId: "op-pd-s9" });
    const acc9 = kernel.acceptSourceRevision({ sourceRevisionId: sub9.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pd-a9" });
    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-9",
      chapterOrder: 9,
      chapterTitle: "第九章 终局",
      authorityTier: "CANON",
      lifecycleState: "CANON_LOCKED",
      revisionId: acc9.id,
      contentHash: acc9.contentHash,
      summaryL0: "第9章绝密摘要_CH9_DIGEST_SECRET",
      digestL1: "第9章终局剧透",
      entityMentions: [],
      openLoops: [],
      openLoopItems: [],
      resolvedLoops: []
    });

    // Ch1 BeatCard lock -> draft -> drift check -> consolidate -> accept proposal -> submit/accept -> lock CANON
    await execCmd(runtime, {
      command: "CHAPTER_BEAT_CARD_SAVE",
      input: {
        ...scope,
        chapterId: "ch-1",
        chapterOrder: 1,
        status: "LOCKED",
        coreGoal: "江渡在水闸交接青铜符牌",
        beats: ["水闸警戒", "暗渠交接青铜符牌"],
        povChoiceAndEmotion: "江渡 · 警惕",
        mustHonorRules: ["水闸钥匙不可离身"],
        forbiddenSpoilers: ["九幽残卷"],
        targetLoopIds: []
      }
    });
    const ch1Text = "第一幕：水闸夜雨\n“谁在敲闸门？”江渡握紧寒铁钎。\n\n---\n\n第二幕：暗渠微光\n林雾递来青铜符牌。";
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸夜雨",
      content: ch1Text,
      actor: { kind: "user", id: "author" },
      operationId: "op-pd-d1"
    });
    const drift = (await execCmd(runtime, {
      command: "CHAPTER_BEAT_DRIFT_CHECK",
      scope,
      chapterId: "ch-1"
    })) as any;
    expect(drift.aligned).toBe(true);

    await execCmd(runtime, {
      command: "CHAPTER_CONSOLIDATE_DRAFT",
      scope,
      chapterId: "ch-1",
      expectedDraftVersion: 1,
      expectedContentHash: computeWorkingTextHash(ch1Text),
      operationId: "op-pd-cons-1"
    });
    const pendingProps = kernel.listWikiProposals(scope, "PENDING", { chapterId: "ch-1", onlyValidEvidence: true });
    expect(pendingProps[0]?.title).toBe("青铜符牌");
    await execCmd(runtime, {
      command: "WIKI_PROPOSAL_DECIDE",
      input: {
        proposalId: pendingProps[0]!.id,
        action: "ACCEPT",
        scope,
        evidenceId: pendingProps[0]!.evidenceId,
        evidenceChapterId: "ch-1"
      }
    });

    const sub1 = kernel.submitSourceRevision({ ...scope, chapterId: "ch-1", actor: { kind: "user", id: "author" }, operationId: "op-pd-s1" });
    kernel.acceptSourceRevision({ sourceRevisionId: sub1.id, expectedCurrentRevisionId: null, actor: { kind: "user", id: "author" }, operationId: "op-pd-a1" });
    await execCmd(runtime, {
      command: "CHAPTER_LOCK_CANON_DIGEST",
      scope,
      chapterId: "ch-1",
      operationId: "op-pd-lock-1"
    });

    // Unpromoted v2 DRAFT edit on Ch1 (must NOT leak into includeDraftOverlay: false handoff or Ch2 WRITER session)
    const ch1DraftV2 = `${ch1Text}\n未入典草稿秘密_DRAFT_SECRET。`;
    kernel.updateWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第一章 水闸夜雨",
      content: ch1DraftV2,
      expectedDraftVersion: 1,
      actor: { kind: "user", id: "author" },
      operationId: "op-pd-d1-v2"
    });
    await execCmd(runtime, {
      command: "CHAPTER_CONSOLIDATE_DRAFT",
      scope,
      chapterId: "ch-1",
      expectedDraftVersion: 2,
      expectedContentHash: computeWorkingTextHash(ch1DraftV2),
      operationId: "op-pd-cons-1-v2"
    });

    const handoffPreview = (await execQuery(runtime, {
      query: "CHAPTER_HANDOFF_PREVIEW_GET",
      scope,
      fromChapterId: "ch-1",
      includeDraftOverlay: false
    })) as any;
    expect(handoffPreview.targetChapterId).toBe("ch-2");
    expect(handoffPreview.previousChapterDigest?.authorityTier).toBe("CANON");
    expect(handoffPreview.previousChapterTail?.tailText).toContain("林雾递来青铜符牌");
    expect(handoffPreview.previousChapterTail?.tailText).not.toContain("DRAFT_SECRET");

    const piService = runtime.piSessionService!;
    const ch2Session = piService.createSession({ ...scope, defaultRole: "WRITER", title: "Phase D Ch2" });
    const sendRes = await piService.send({
      sessionId: ch2Session.sessionId,
      text: "请先核对第1章交接工具，再开始第2章。",
      role: "WRITER",
      intent: "DISCUSSION",
      contextChapterId: "ch-2",
      includeDraftOverlay: false,
      revealSpoilers: false
    });
    expect(sendRes.text).toContain("第二章续写完成");

    const ch2Prompt = provider.capturedPrompts.find((p) => p.system.includes("林雾递来青铜符牌"))?.system ?? "";
    expect(ch2Prompt).toContain("林雾递来青铜符牌");
    expect(ch2Prompt).toContain("暗渠深处通往何方？");
    expect(ch2Prompt).not.toContain("DRAFT_SECRET");
    expect(ch2Prompt).not.toContain("CH9_SECRET");
    expect(ch2Prompt).not.toContain("CH9_DIGEST_SECRET");

    const toolTextAll = JSON.stringify(capturedToolMessages);
    expect(toolTextAll).toContain("林雾递来青铜符牌");
    expect(toolTextAll).not.toContain("DRAFT_SECRET");
    expect(toolTextAll).not.toContain("CH9_BODY_SECRET");
    expect(toolTextAll).not.toContain("CH9_SECRET");
  }, 30000);

  it("Post-trial hardening: strips quoted editorial preamble before ## 第X章 & caps/deduplicates openLoops <= 2 against prior chapters", async () => {
    const ch6Sample =
      "润色完成。主要改动：把“对账”写成了他每一拍都在心里折价；台词普遍砍短。\n\n---\n\n## 第6章 当票上的日子\n\n亥时前，雾还没起。\n\n“那一挂不卖。”";
    expect(extractCleanManuscript(ch6Sample)).toBe("亥时前，雾还没起。\n\n“那一挂不卖。”");

    const dataDir = await mkdtemp(join(tmpdir(), "w95-loop-cap-"));
    const provider = new ScriptedModelProvider(async (ctx) => {
      const user = String(ctx.messages[0]?.content ?? "");
      if (user.includes("第2章")) {
        return {
          message: {
            role: "assistant",
            content: JSON.stringify({
              summaryL0: "第二章推进。",
              digestL1: "第二章详情。",
              openLoops: ["铜钥匙到底去了哪里？", "井底钟声为何早半拍？", "第二新悬念？", "第三多余悬念？"],
              resolvedLoops: [],
              resolvedLoopIds: [],
              statePatches: [],
              wikiUpdates: []
            })
          },
          usage: { inputTokens: 10, outputTokens: 10 }
        };
      }
      return {
        message: {
          role: "assistant",
          content: JSON.stringify({
            summaryL0: "第一章推进。",
            digestL1: "第一章详情。",
            openLoops: ["铜钥匙去了哪里？"],
            resolvedLoops: [],
            resolvedLoopIds: [],
            statePatches: [],
            wikiUpdates: []
          })
        },
        usage: { inputTokens: 10, outputTokens: 10 }
      };
    });
    const runtime = await createControlledRuntime(dataDir, provider);
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-cap", branchId: "main" };
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第1章", createdAt: 1 });
    runtime.kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第2章", createdAt: 2 });
    runtime.kernel.createWorkingDraft({ ...scope, chapterId: "ch-1", title: "第1章", content: "铜钥匙不见了。", actor: { kind: "user", id: "author" }, operationId: "op-c1" });
    runtime.kernel.createWorkingDraft({ ...scope, chapterId: "ch-2", title: "第2章", content: "井底传来钟声。", actor: { kind: "user", id: "author" }, operationId: "op-c2" });

    const svc = new ChapterConsolidationService(runtime.kernel, runtime.providerFactory);
    await svc.consolidateDraft(scope, "ch-1");
    const ch2Res = await svc.consolidateDraft(scope, "ch-2");
    expect(ch2Res.digest.openLoops.length).toBeLessThanOrEqual(2);
    expect(ch2Res.digest.openLoops).toEqual(["井底钟声为何早半拍？", "第二新悬念？"]);
  }, 30000);
});
