import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "@narrative-os/runtime";
import { MockModelProvider } from "@narrative-os/agent-adapter";
import { ChapterConsolidationService } from "../../../apps/runtime/src/chapter-consolidation-service.js";

describe("W9-L01 Entity Proposal Inbox, Hook Ledger Overrides & Rolling Beat Card", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it("gates new entities into PENDING proposals, skips ONE_OFF, never auto-creates CHARACTER from LOCATION patches, and supports ACCEPT / MERGE_ALIAS", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w9-entity-gate-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w9-gate", branchId: "main" };
    const kernel = runtime.kernel;

    kernel.registerChapterOrder({
      ...scope,
      chapterId: "ch-1",
      narrativeOrder: 1,
      title: "第1章 渡口",
      createdAt: 1000
    });
    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-1",
      title: "第1章 渡口",
      content: "江渡站在渡船上，中士和艾琳在岸边点名，路边草棚塌了一半。",
      actor: { kind: "user", id: "author" },
      operationId: "op-w9-1"
    });

    // Existing canon character 陈守山
    const chen = kernel.upsertTemporalWikiEntry({
      ...scope,
      category: "CHARACTER",
      title: "陈守山",
      contentMarkdown: "老兵",
      authorityTier: "CANON"
    });

    const mockProvider = new MockModelProvider("mock", "mock-w9");
    mockProvider.setDynamicHandler(async () => ({
      message: {
        role: "assistant",
        content: JSON.stringify({
          summaryL0: "众人登船点名",
          digestL1: "江渡在渡船上，中士和艾琳在岸边清点人数。",
          cliffhanger: "渡船即将离岸。",
          openLoops: ["渡船能否撑过封河"],
          resolvedLoops: [],
          resolvedLoopIds: [],
          statePatches: [
            { kind: "LOCATION", subject: "渡船", value: "河心", note: "被冰推远" },
            { kind: "LOCATION", subject: "艾琳", value: "东栈桥", note: "留守断后" }
          ],
          wikiUpdates: [
            {
              title: "艾琳",
              entityKind: "PERSON",
              significance: "MAJOR",
              category: "CHARACTER",
              summary: "小队队长，左膝受伤仍坚持断后",
              evidenceQuote: "艾琳在岸边点名"
            },
            {
              title: "中士",
              entityKind: "PERSON",
              significance: "MINOR",
              category: "CHARACTER",
              summary: "与陈守山同为小队老兵",
              evidenceQuote: "中士和艾琳在岸边点名"
            },
            {
              title: "路边草棚",
              entityKind: "LOCATION",
              significance: "ONE_OFF",
              category: "LOCATION_FACTION",
              summary: "临时路过的塌棚",
              evidenceQuote: "路边草棚塌了一半"
            }
          ]
        })
      },
      toolCalls: []
    }));

    const consolidation = new ChapterConsolidationService(kernel, {
      getProvider: async () => mockProvider
    } as any);

    const res = await consolidation.consolidateDraft(scope, "ch-1");
    expect(res.usedLlm).toBe(true);

    // 1. Official Wiki must NOT contain "渡船", "路边草棚", or unconfirmed "艾琳"/"中士"
    const wikiTitles = kernel.temporalWiki.listEntries({ ...scope, includeDraftOverlay: true }).map((e) => e.title);
    expect(wikiTitles).toEqual(["陈守山"]);

    // 2. Proposals should contain 艾琳 & 中士 (PENDING), NOT 路边草棚 (ONE_OFF)
    const proposals = kernel.listWikiProposals(scope, "PENDING");
    expect(proposals.map((p) => p.title).sort()).toEqual(["中士", "艾琳"]);

    const aileenProp = proposals.find((p) => p.title === "艾琳")!;
    const sergeantProp = proposals.find((p) => p.title === "中士")!;

    // 3. ACCEPT 艾琳 -> creates DRAFT CHARACTER Wiki entry
    const accepted = kernel.decideWikiProposal({
      proposalId: aileenProp.id,
      action: "ACCEPT",
      category: "CHARACTER"
    });
    expect(accepted.proposal.status).toBe("ACCEPTED");
    expect(accepted.entry?.title).toBe("艾琳");
    expect(accepted.entry?.category).toBe("CHARACTER");

    // 4. MERGE_ALIAS 中士 -> merges into 陈守山.aliases
    const merged = kernel.decideWikiProposal({
      proposalId: sergeantProp.id,
      action: "MERGE_ALIAS",
      targetEntryId: chen.id
    });
    expect(merged.proposal.status).toBe("MERGED");
    expect(merged.entry?.aliases).toContain("中士");
  });

  it("supports RESOLVED/SUPERSEDED open-loop overrides and ChapterBeatCard drift checking", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "w9-beat-card-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => {
      await runtime.close();
      await rm(dataDir, { recursive: true, force: true });
    });

    const scope = { projectId: "proj-w9-beat", branchId: "main" };
    const kernel = runtime.kernel;

    kernel.registerChapterOrder({ ...scope, chapterId: "ch-1", narrativeOrder: 1, title: "第1章", createdAt: 1000 });
    kernel.registerChapterOrder({ ...scope, chapterId: "ch-2", narrativeOrder: 2, title: "第2章", createdAt: 1001 });

    kernel.saveChapterDigest({
      ...scope,
      chapterId: "ch-1",
      chapterOrder: 1,
      chapterTitle: "第1章",
      authorityTier: "DRAFT",
      lifecycleState: "WORKING_COMPLETE",
      summaryL0: "初出哨站",
      digestL1: "江渡发现两条未解线索。",
      openLoops: ["以太微法术如何入门", "老霍克的铁钎去向"],
      mentionedWikiIds: [],
      contentHash: "h1"
    });

    // Supersede L001-1 (dropped magic subplot) & Resolve L001-2
    kernel.setOpenLoopOverride(scope, "L001-1", "SUPERSEDED", { note: "改写实生存线，放弃以太线" });
    kernel.setOpenLoopOverride(scope, "L001-2", "RESOLVED", { resolvedChapterOrder: 2, note: "作者确认已回收" });

    const ledger = kernel.getStoryProgressLedger(scope, {
      boundaryChapterId: "ch-2",
      includeDraftOverlay: true,
      includeBoundaryState: true
    });
    expect(ledger.activeOpenLoopItems ?? []).toHaveLength(0);
    expect(ledger.supersededOpenLoopItems?.map((i) => i.id)).toEqual(["L001-1"]);
    expect(ledger.resolvedOpenLoopItems?.map((i) => i.id)).toEqual(["L001-2"]);

    // Save ChapterBeatCard & test deterministic drift fallback
    const card = kernel.saveChapterBeatCard({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-2",
      chapterOrder: 2,
      status: "LOCKED",
      coreGoal: "测试灰幕规律并完成三日交易",
      beats: ["用铁钎测量灰幕", "与艾琳争执后达成交易"],
      povChoiceAndEmotion: "克制中的第一次主动托底",
      mustHonorRules: ["撬弯的铁钎"],
      forbiddenSpoilers: ["实验舱"],
      targetLoopIds: []
    });
    expect(card.status).toBe("LOCKED");

    kernel.createWorkingDraft({
      ...scope,
      chapterId: "ch-2",
      title: "第2章",
      content: "江渡忽然想起自己躺在实验舱里的画面。",
      actor: { kind: "user", id: "author" },
      operationId: "op-w9-2"
    });

    const consolidation = new ChapterConsolidationService(kernel, {
      getProvider: async () => {
        throw new Error("no llm");
      }
    } as any);

    const drift = await consolidation.checkBeatCardDrift(scope, "ch-2");
    expect(drift.hasBeatCard).toBe(true);
    expect(drift.aligned).toBe(false);
    expect(drift.findings.some((f) => f.kind === "SPOILER_LEAK" && f.severity === "BLOCKING")).toBe(true);
    expect(drift.findings.some((f) => f.kind === "RULE_OMISSION" && f.severity === "WARNING")).toBe(true);
  });
});
