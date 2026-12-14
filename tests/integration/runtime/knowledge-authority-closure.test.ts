import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { bindChapterAuditForSourceSubmission } from "@narrative-os/studio";
import { MockModelProvider } from "@narrative-os/agent-adapter";
import { contextualizeKnowledgeEvidence } from "../../../packages/agent-adapter/src/semantic/semantic-extraction-provider.js";
import { createRuntime } from "@narrative-os/runtime";
import { renderContextPackage } from "../../../packages/agent-adapter/src/prompts/prompt-composer.js";
import { canonicalPropositionId } from "@narrative-os/kernel";
import { computeWorkingTextHash, type SemanticInterpretation, type EpistemicState } from "@narrative-os/contracts";

const scope = { projectId: "knowledge-closure", branchId: "main" };
const actor = { kind: "user" as const, id: "author" };
describe("K01 author-confirmed knowledge authority closure", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
  async function setup() {
    const dataDir = await mkdtemp(join(tmpdir(), "knowledge-closure-"));
    const runtime = await createRuntime({ dataDir });
    cleanups.push(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
    const holder = runtime.kernel.createEntity({ ...scope, type: "Character", displayName: "宁禾", actor, operationId: "holder" });
    const informer = runtime.kernel.createEntity({ ...scope, type: "Character", displayName: "使者", actor, operationId: "informer" });
    async function chapter(number: number, fromState: EpistemicState = "UNKNOWN", toState: EpistemicState = "KNOWS", count = 1, suffix = "") {
      const chapterId = `chapter-${number}`;
      runtime.narrativeStore.registerChapterOrder({ ...scope, chapterId, narrativeOrder: number, createdAt: Date.now() });
      const content = `宁禾听使者说她位于西园。宁禾读信确认自己的位置。第${number}章。${suffix}`;
      const hash = computeWorkingTextHash(content);
      const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: chapterId,
        baseRevisions: { sourceRevisionId: null, canonRevisionId: runtime.narrativeStore.getActiveNarrativeRevision(scope)?.activeRevisionId ?? null, designRevisionId: null, planRevisionId: null }, structuredState: { content } });
      const span = { sourceKind: "WORKING_CONTEXT" as const, sourceId: snapshot.snapshotId, contentHash: hash, quoteHash: hash, startOffset: 0, endOffset: content.length, quotedText: content };
      const interpretation: SemanticInterpretation = { entities: [], claims: [], events: [], schemaVersion: "semantic-ir-v1", recipeVersion: "k01-fixture", coverage: "PARTIAL",
        propositions: [{ propositionId: `model-local-${number}`, subject: { kind: "ENTITY", entityId: holder.id }, predicateId: "location.at", object: { kind: "VALUE", value: "西园" }, canonicalText: "宁禾位于西园" }],
        knowledgeChanges: Array.from({ length: count }, (_, index) => ({ candidateId: `knowledge-${number}-${index}`, characterEntityId: holder.id, propositionId: `model-local-${number}`,
          fromState: index === 0 ? fromState : "BELIEVES", toState: count > 1 && index === 0 ? "BELIEVES" : toState,
          channel: index === 0 ? "TOLD_BY" as const : "READ" as const, informerEntityId: informer.id,
          boundary: { kind: "CHAPTER" as const, chapterId, orderKey: index + 1 }, sourceSpans: [span] })) };
      const report = runtime.kernel.semantic.auditChapter({ ...scope, chapterId, mode: "FULL", draftSnapshotId: snapshot.snapshotId, draftContentHash: snapshot.contentHash,
        draftTextHash: hash, draftWorkingVersion: snapshot.workingVersion, baseRevisions: snapshot.baseRevisions, includeSoftDiagnostics: true }, content, interpretation);
      const existing = runtime.kernel.getWorkingDraft({ ...scope, chapterId });
      if (existing) runtime.kernel.updateWorkingDraft({ ...scope, chapterId, title: chapterId, content, authoringState: "COMPLETED", expectedDraftVersion: existing.draftVersion, actor, operationId: `draft-${number}${suffix}` });
      else runtime.kernel.createWorkingDraft({ ...scope, chapterId, title: chapterId, content, authoringState: "COMPLETED", origin: "user", actor, operationId: `draft-${number}` });
      const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId, actor, operationId: `submit-${number}${suffix}` });
      runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: `accept-${number}${suffix}` });
      const compile = (compileSuffix = "") => runtime.kernel.compileFormal({ sourceRevisionId: source.id, actor, operationId: `compile-${number}${suffix}${compileSuffix}`, semanticAnalysisRunId: report.auditId, semanticInterpretationVersion: "semantic-ir-v1:k01-fixture" });
      const decide = async (action: "CONFIRM" | "REJECT" | "DEFER", index = 0, decisionActor = actor) => runtime.dispatcher.executeCommand({ commandId: `decision-${number}-${index}-${action}${suffix}`, timestamp: Date.now(), payload: {
        command: "KNOWLEDGE_CANDIDATE_DECIDE", decision: { analysisRunId: report.auditId, candidateId: interpretation.knowledgeChanges[index]!.candidateId, action } } }, decisionActor);
      return { report, source, compile, decide };
    }
    return { runtime, holder, informer, chapter, dataDir };
  }

  it("uses stable typed semantic identity without display names, local IDs or source coordinates", () => {
    const key = { ...scope, subjectEntityId: "a", predicateId: "location.at", object: { kind: "VALUE" as const, value: " 西园\n " } };
    const id = canonicalPropositionId(key);
    expect(id).toBe(canonicalPropositionId({ ...key, object: { kind: "VALUE", value: "西园" } }));
    for (const changed of [{ ...key, projectId: "other" }, { ...key, branchId: "other" }, { ...key, subjectEntityId: "b" }, { ...key, predicateId: "identity.is" },
      { ...key, object: { kind: "ENTITY" as const, entityId: "西园" } }, { ...key, object: { kind: "VALUE" as const, value: "城西" } }]) expect(canonicalPropositionId(changed)).not.toBe(id);
    expect(() => canonicalPropositionId({ ...key, predicateId: "unregistered" })).toThrow();
  });

  it.each(["MISSING", "DEFER", "REJECT"] as const)("keeps %s knowledge outside authority", async action => {
    const { runtime, holder, chapter } = await setup(); const material = await chapter(1);
    if (action !== "MISSING") expect((await material.decide(action)).success).toBe(true);
    const proposal = await material.compile();
    expect(proposal.hardCanonCandidates.filter(item => item.eventType === "CharacterKnowledgeChanged")).toHaveLength(0);
    expect(proposal.isEligibleForCommit).toBe(action === "REJECT");
    expect(runtime.kernel.listCharacterKnowledge(scope, holder.id)).toHaveLength(0);
  });

  it("rejects an Agent author decision at the public Runtime command boundary", async () => {
    const { chapter } = await setup(); const material = await chapter(1);
    const result = await material.decide("CONFIRM", 0, { kind: "agent", id: "forger" } as any);
    expect(result.success).toBe(false); expect(result.error?.code).toBe("PERMISSION_DENIED");
  });

  it("activates two same-chapter transitions, retains history, rebuilds and keeps Reader independent", async () => {
    const { runtime, holder, informer, chapter } = await setup(); const material = await chapter(1, "UNKNOWN", "KNOWS", 2);
    for (let index = 0; index < 2; index++) expect((await material.decide("CONFIRM", index)).success).toBe(true);
    const proposal = await material.compile(); expect(proposal.isEligibleForCommit).toBe(true); expect(proposal.materialVersion).toBe(3);
    const knowledge = proposal.hardCanonCandidates.filter(item => item.eventType === "CharacterKnowledgeChanged"); expect(knowledge).toHaveLength(2);
    const revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "activate" });
    runtime.kernel.rebuildTemporalKnowledge(scope, revision.id);
    const propositionId = String(knowledge[0]!.payload.propositionId);
    const records = runtime.kernel.listCharacterKnowledge(scope, holder.id); expect(records).toHaveLength(2);
    expect(runtime.narrativeStore.getCharacterKnowledge(scope, holder.id, propositionId, { canonRevisionId: revision.id, boundaryChapterId: "chapter-1", boundaryOrderKey: 1 })?.state).toBe("BELIEVES");
    expect(runtime.narrativeStore.getCharacterKnowledge(scope, holder.id, propositionId)?.state).toBe("KNOWS");
    const response = await runtime.dispatcher.executeQuery({ payload: { query: "CONTEXT_COMPILE", scope, profile: "WRITER", boundaryChapterId: "chapter-1", boundary: { kind: "CHAPTER", chapterId: "chapter-1", orderKey: 1 }, povCharacterEntityId: holder.id } });
    expect(response.success).toBe(true);
    expect(renderContextPackage(response.data as any)).toContain("POV BELIEVES; not established world truth");
    expect(records[0]?.provenance?.informerEntityId).toBe(informer.id); expect(records[0]?.provenance?.authorDecisionId).toBeTruthy();
    expect(runtime.kernel.listReaderKnowledge(scope)).toHaveLength(0);
    runtime.narrativeStore.deleteKnowledgeProjections(scope); runtime.kernel.rebuildTemporalKnowledge(scope, revision.id);
    expect(runtime.kernel.listCharacterKnowledge(scope, holder.id)).toEqual(records);
  });

  it("links separate chapters despite different local IDs and validates Canon fromState", async () => {
    const { runtime, holder, chapter } = await setup();
    const first = await chapter(1, "UNKNOWN", "BELIEVES"); await first.decide("CONFIRM");
    const firstProposal = await first.compile(); const firstRevision = runtime.kernel.activateProposal({ proposalId: firstProposal.id, actor, operationId: "activate-1" });
    runtime.kernel.rebuildTemporalKnowledge(scope, firstRevision.id);
    const second = await chapter(2, "BELIEVES", "KNOWS"); await second.decide("CONFIRM"); const secondProposal = await second.compile();
    const firstId = firstProposal.hardCanonCandidates.find(item => item.eventType === "CharacterKnowledgeChanged")!.payload.propositionId;
    const secondId = secondProposal.hardCanonCandidates.find(item => item.eventType === "CharacterKnowledgeChanged")!.payload.propositionId;
    expect(firstId).toBe(secondId); expect(secondProposal.isEligibleForCommit).toBe(true);
    const secondRevision = runtime.kernel.activateProposal({ proposalId: secondProposal.id, actor, operationId: "activate-2" }); runtime.kernel.rebuildTemporalKnowledge(scope, secondRevision.id);
    expect(runtime.narrativeStore.getCharacterKnowledge(scope, holder.id, String(firstId), { canonRevisionId: firstRevision.id, boundaryChapterId: "chapter-1" })?.state).toBe("BELIEVES");
    const third = await chapter(3, "UNKNOWN", "KNOWS"); await third.decide("CONFIRM"); const bad = await third.compile();
    expect(bad.isEligibleForCommit).toBe(false); expect(bad.unresolvedFindings.some(item => item.code === "KNOWLEDGE_FROM_STATE_MISMATCH")).toBe(true);
  });

  it("does not activate a confirmed proposal after a newer rejection", async () => {
    const { runtime, chapter } = await setup(); const material = await chapter(1); await material.decide("CONFIRM"); const proposal = await material.compile();
    await material.decide("REJECT");
    expect(() => runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "activate" })).toThrow(/stale|unauthorized/i);
    expect(runtime.narrativeStore.getActiveNarrativeRevision(scope)).toBeNull();
  });

  it.each(["characterEntityId", "epistemicState", "effectiveBoundary", "informerEntityId", "authorDecisionId", "evidenceAnchorIds"])("rejects persisted signed %s tampering without partial authority", async field => {
    const { runtime, chapter, dataDir } = await setup(); const material = await chapter(1); await material.decide("CONFIRM"); const proposal = await material.compile();
    const db = new DatabaseSync(join(dataDir, "narrative.db"));
    try {
      const row = db.prepare("SELECT hard_canon_candidates_json FROM changeset_proposals WHERE id = ?").get(proposal.id) as { hard_canon_candidates_json: string };
      const candidates = JSON.parse(row.hard_canon_candidates_json); const knowledge = candidates.find((item: any) => item.eventType === "CharacterKnowledgeChanged");
      knowledge.payload[field] = field === "effectiveBoundary" ? { kind: "START_OF_STORY" } : field === "evidenceAnchorIds" ? ["forged"] : "forged";
      db.prepare("UPDATE changeset_proposals SET hard_canon_candidates_json = ? WHERE id = ?").run(JSON.stringify(candidates), proposal.id);
      expect(() => runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "activate" })).toThrow();
      expect(runtime.narrativeStore.getActiveNarrativeRevision(scope)).toBeNull();
      expect(runtime.kernel.listCanonEvents("none")).toHaveLength(0);
    } finally { db.close(); }
  });

  it("rejects changed audit recipe, stale candidate content and cross-project entities", async () => {
    const { runtime, chapter } = await setup(); const material = await chapter(1); await material.decide("CONFIRM");
    const record = runtime.narrativeStore.getChapterAuditRun!(material.report.auditId)!;
    runtime.narrativeStore.saveChapterAuditRun!({ ...record, report: { ...record.report, interpretation: { ...record.report.interpretation, recipeVersion: "changed" } } });
    await expect(material.compile()).rejects.toThrow(/version|compatible/i);
    runtime.narrativeStore.saveChapterAuditRun!({ ...record, report: { ...record.report, interpretation: { ...record.report.interpretation,
      propositions: record.report.interpretation.propositions!.map(item => ({ ...item, object: { kind: "VALUE", value: "城北" } })) } } });
    const stale = await material.compile("-stale"); expect(stale.unresolvedFindings.some(item => item.code === "STALE_KNOWLEDGE_DECISION")).toBe(true);
    const foreign = runtime.kernel.createEntity({ projectId: "foreign", branchId: "main", type: "Character", displayName: "宁禾", actor, operationId: "foreign" });
    runtime.narrativeStore.saveChapterAuditRun!({ ...record, report: { ...record.report, interpretation: { ...record.report.interpretation,
      knowledgeChanges: record.report.interpretation.knowledgeChanges.map(item => ({ ...item, characterEntityId: foreign.id })) } } });
    await material.decide("CONFIRM"); const crossed = await material.compile("-cross");
    expect(crossed.unresolvedFindings.some(item => item.code === "KNOWLEDGE_IDENTITY_UNRESOLVED")).toBe(true);
  });

  it("uses character knowledge and belief labels in the actual provider context renderer", async () => {
    const { runtime, holder, informer, chapter } = await setup(); const material = await chapter(1, "UNKNOWN", "BELIEVES"); await material.decide("CONFIRM"); const proposal = await material.compile();
    const revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "activate" }); runtime.kernel.rebuildTemporalKnowledge(scope, revision.id);
    const compileContext = (pov: string) => runtime.kernel.contextCompiler.compile({ ...scope, canonRevisionId: revision.id, designRevisionId: "none", planRevisionId: "none",
      boundaryChapterId: "chapter-1", profile: "WRITER", povCharacterEntityId: pov, taskDescription: "延续角色视角", budget: { detailTier: "FULL", maxCharacters: 20000 } });
    const known = compileContext(holder.id); const unknown = compileContext(informer.id);
    expect(known.items.some(item => item.provenance.propositionId && item.provenance.epistemicState === "BELIEVES")).toBe(true);
    expect(renderContextPackage(known)).toContain("POV BELIEVES; not established world truth");
    expect(unknown.items.filter(item => item.provenance.propositionId)).toHaveLength(0);
    expect(unknown.auditTrail.withheldCount).toBeGreaterThan(0);
  });
  it("passes filtered knowledge to the real Pi provider request in normal and retry turns", async () => {
    const { runtime, holder, informer, chapter } = await setup();
    const material = await chapter(1, "UNKNOWN", "BELIEVES"); await material.decide("CONFIRM");
    const proposal = await material.compile(); const revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "activate" });
    runtime.kernel.rebuildTemporalKnowledge(scope, revision.id);
    const provider = new MockModelProvider().setDynamicHandler(() => ({ message: { role: "assistant", content: "No artifact provided" } }));
    runtime.providerFactory.getProvider = async () => provider;
    const session = runtime.piSessionService.createSession({ ...scope, defaultRole: "WRITER" });
    const service = runtime.piSessionService.taskExecutionService!;
    const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: revision.id, designRevisionId: null, planRevisionId: null }, structuredState: { content: "继续宁禾的视角。" } });
    for (const pov of [holder.id, informer.id, undefined]) {
      const start = provider.callHistory.length;
      const binding = service.buildTaskBinding({ ...scope, parentSessionId: session.sessionId, role: "WRITER", workingContextSnapshotId: snapshot.snapshotId });
      const taskBinding = { ...binding, visibility: { ...binding.visibility, ...(pov ? { povCharacterEntityId: pov } : {}) } };
      await expect(service.executeTask({ parentSessionId: session.sessionId, role: "WRITER", brief: "延续当前视角", taskBinding })).rejects.toThrow(/TASK_OUTPUT_CONTRACT_UNSATISFIED|MODEL_PROTOCOL_INVALID_TOOL_CHOICE/);
      const calls = provider.callHistory.slice(start); expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call.systemPrompt).toContain("Profile: WRITER");
        expect(call.systemPrompt).toContain(`Canon=${revision.id}`);
        if (pov === holder.id) expect(call.systemPrompt).toContain("POV BELIEVES; not established world truth");
        else expect(call.systemPrompt).not.toContain("POV BELIEVES; not established world truth");
      }
    }
  });

  it("adds exact bounded paragraph evidence without changing semantic meaning or crossing source lines", () => {
    const content = "前态未知。读信后知道。旁人不在场。\n另一段含秘密。";
    const quotedText = "读信后知道。"; const startOffset = content.indexOf(quotedText);
    const span = { sourceKind: "WORKING_CONTEXT" as const, sourceId: "snapshot", contentHash: computeWorkingTextHash(content), quoteHash: computeWorkingTextHash(quotedText), startOffset, endOffset: startOffset + quotedText.length, quotedText };
    const result = contextualizeKnowledgeEvidence([span], content);
    expect(result).toHaveLength(1); expect(result[0]!.quotedText).toBe(content.split("\n")[0]);
    expect(result[0]!.quotedText).not.toContain("秘密"); expect(result[0]!.quoteHash).toBe(computeWorkingTextHash(result[0]!.quotedText));
    const long = "x".repeat(2100) + quotedText; const longSpan = { ...span, startOffset: 2100, endOffset: long.length };
    expect(contextualizeKnowledgeEvidence([longSpan], long)[0]).toEqual(longSpan);
  });

  it("retcon excludes signed knowledge from the replacement history and rebuild never resurrects it", async () => {
    const { runtime, holder, chapter } = await setup(); const material = await chapter(1); await material.decide("CONFIRM");
    const first = await material.compile(); const before = runtime.kernel.activateProposal({ proposalId: first.id, actor, operationId: "activate-first" });
    const propositionId = String(first.hardCanonCandidates.find(item => item.eventType === "CharacterKnowledgeChanged")!.payload.propositionId);
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propositionId)).not.toBeNull();
    const draft = runtime.kernel.getWorkingDraft({ ...scope, chapterId: "chapter-1" })!;
    runtime.kernel.updateWorkingDraft({ ...scope, chapterId: "chapter-1", title: "改写", content: "宁禾独自等待。", authoringState: "COMPLETED", expectedDraftVersion: draft.draftVersion, actor, operationId: "retcon-draft" });
    const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId: "chapter-1", actor, operationId: "retcon-source" });
    runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: "retcon-accept" });
    const replacement = await runtime.kernel.compileFormal({ sourceRevisionId: source.id, actor, operationId: "retcon-compile" });
    const impact = runtime.kernel.previewImpact(replacement);
    const decision = runtime.kernel.createRetconDecision({ ...scope, baseNarrativeRevisionId: before.id, targetScope: "chapter-1", rationale: "删除知识获取", initiatingSourceRevisionId: source.id, previewImpactReportId: impact.id, actor, operationId: "retcon-decision" });
    const after = runtime.kernel.activateProposal({ proposalId: replacement.id, retconDecisionId: decision.id, actor, operationId: "retcon-activate" });
    runtime.kernel.rebuildTemporalKnowledge(scope, after.id);
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propositionId)).toBeNull();
    expect(runtime.kernel.listEffectiveCanonEvents(scope, before.id).some(event => event.payload.propositionId === propositionId)).toBe(true);
    expect(runtime.kernel.listEffectiveCanonEvents(scope, after.id).some(event => event.payload.propositionId === propositionId)).toBe(false);
    runtime.kernel.rebuildTemporalKnowledge(scope, after.id);
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propositionId)).toBeNull();
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propositionId, { canonRevisionId: before.id, boundaryChapterId: "chapter-1" })?.state).toBe("KNOWS");
    expect(runtime.kernel.listReaderKnowledge(scope)).toHaveLength(0);
  });

  it("validates replacement knowledge against pre-replacement history rather than superseded Source", async () => {
    const { runtime, holder, chapter } = await setup();
    const old = await chapter(1); await old.decide("CONFIRM"); const first = await old.compile();
    const before = runtime.kernel.activateProposal({ proposalId: first.id, actor, operationId: "old-activate" });
    const replacement = await chapter(1, "UNKNOWN", "BELIEVES", 1, "-replacement"); await replacement.decide("CONFIRM");
    const proposal = await replacement.compile();
    expect(proposal.unresolvedFindings.some(item => item.code === "KNOWLEDGE_FROM_STATE_MISMATCH")).toBe(false);
    expect(proposal.isEligibleForCommit).toBe(true);
    const impact = runtime.kernel.previewImpact(proposal);
    const decision = runtime.kernel.createRetconDecision({ ...scope, baseNarrativeRevisionId: before.id, targetScope: "chapter-1", rationale: "从核实改为信念", initiatingSourceRevisionId: replacement.source.id, previewImpactReportId: impact.id, actor, operationId: "replacement-decision" });
    const after = runtime.kernel.activateProposal({ proposalId: proposal.id, retconDecisionId: decision.id, actor, operationId: "replacement-activate" });
    runtime.kernel.rebuildTemporalKnowledge(scope, after.id);
    const propId = String(proposal.hardCanonCandidates.find(item => item.eventType === "CharacterKnowledgeChanged")!.payload.propositionId);
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propId)?.state).toBe("BELIEVES");
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propId, { canonRevisionId: before.id })?.state).toBe("KNOWS");
    // Restore previous content through a new Source/decision/revision; never
    // mutate or reactivate the old revision or its signed events.
    const restore = await chapter(1, "UNKNOWN", "KNOWS", 1, "-restore"); await restore.decide("CONFIRM");
    const restoredProposal = await restore.compile(); const restoreImpact = runtime.kernel.previewImpact(restoredProposal);
    const restoreDecision = runtime.kernel.createRetconDecision({ ...scope, baseNarrativeRevisionId: after.id, targetScope: "chapter-1", rationale: "恢复核实状态", initiatingSourceRevisionId: restore.source.id, previewImpactReportId: restoreImpact.id, actor, operationId: "restore-decision" });
    const restored = runtime.kernel.activateProposal({ proposalId: restoredProposal.id, retconDecisionId: restoreDecision.id, actor, operationId: "restore-activate" });
    expect(restored.id).not.toBe(before.id); expect(restored.revisionNumber).toBe(after.revisionNumber + 1);
    runtime.kernel.rebuildTemporalKnowledge(scope, restored.id);
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propId)?.state).toBe("KNOWS");
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, propId, { canonRevisionId: after.id })?.state).toBe("BELIEVES");
  });

  it("filters indexed and fallback exploration and keeps raw evidence out of Writer context", async () => {
    const { runtime, holder, informer, chapter } = await setup();
    const material = await chapter(1, "UNKNOWN", "KNOWS", 2); await material.decide("CONFIRM", 0); await material.decide("CONFIRM", 1);
    const proposal = await material.compile(); const revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "explore-activate" });
    runtime.kernel.rebuildTemporalKnowledge(scope, revision.id); runtime.kernel.rebuildSearchIndex(scope);
    for (const query of ["*", "CharacterKnowledgeChanged"]) {
      const unknown = runtime.kernel.explore({ ...scope, query, profile: "WRITER", povCharacterEntityId: informer.id, boundary: { kind: "CHAPTER", chapterId: "chapter-1", orderKey: 1 } });
      expect(unknown.matchingItems.some(item => item.id.startsWith("ctx-canon-"))).toBe(false);
      expect(unknown.searchHits).toHaveLength(0); expect(unknown.evidencePointers).toHaveLength(0);
      const belief = runtime.kernel.explore({ ...scope, query, profile: "WRITER", povCharacterEntityId: holder.id, boundary: { kind: "CHAPTER", chapterId: "chapter-1", orderKey: 1 } });
      const known = belief.matchingItems.filter(item => item.provenance.propositionId);
      expect(known.length).toBeGreaterThan(0); expect(known.every(item => item.summary.includes("POV BELIEVES"))).toBe(true);
      expect(JSON.stringify(known)).not.toContain("evidenceSpans"); expect(JSON.stringify(known)).not.toContain("authorDecision");
      expect(JSON.stringify(known)).not.toContain("宁禾读信确认自己的位置");
      expect(belief.evidencePointers.every(pointer => pointer.quotedText === "")).toBe(true);
    }
  });

  it("preserves a durable audit through save-only metadata and the public Source review/activation flow", async () => {
    const { runtime, holder, chapter } = await setup(); const material = await chapter(1); await material.decide("CONFIRM");
    const record = runtime.narrativeStore.getChapterAuditRun!(material.report.auditId)!;
    const original = runtime.workingContextService.getSnapshot(material.report.request.draftSnapshotId, scope.projectId)!;
    const sourceScope = { ...scope, chapterId: "chapter-1" };
    const fastId = "fast-after-confirmed-full";
    runtime.narrativeStore.saveChapterAuditRun!({ ...record, auditId: fastId, createdAt: record.createdAt + 1000,
      report: { ...record.report, auditId: fastId, request: { ...record.report.request, mode: "FAST" }, interpretation: { ...record.report.interpretation, knowledgeChanges: [] } } });
    const fast = await runtime.dispatcher.executeQuery({ payload: { query: "CHAPTER_AUDIT_LATEST_GET", scope, chapterId: "chapter-1" } });
    expect((fast.data as any).auditId).toBe(fastId);
    const full = await runtime.dispatcher.executeQuery({ payload: { query: "CHAPTER_AUDIT_LATEST_GET", scope, chapterId: "chapter-1", mode: "FULL" } });
    expect((full.data as any).auditId).toBe(record.auditId);
    const saved = runtime.workingContextService.putSnapshot({ ...sourceScope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1", baseRevisions: original.baseRevisions,
      structuredState: { chapterDraft: { chapterId: "chapter-1", content: material.source.content, draftVersion: 999 } } });
    expect(saved.contentHash).not.toBe(original.contentHash);
    const binding = bindChapterAuditForSourceSubmission(record, saved, sourceScope, material.source.content);
    expect(binding?.analysisRunId).toBe(material.report.auditId);
    expect(bindChapterAuditForSourceSubmission(record, saved, sourceScope, material.source.content + "变更")).toBeNull();
    expect(bindChapterAuditForSourceSubmission(record, { ...saved, branchId: "foreign" }, sourceScope, material.source.content)).toBeNull();
    expect(bindChapterAuditForSourceSubmission(record, { ...saved, baseRevisions: { ...saved.baseRevisions, planRevisionId: "changed" } }, sourceScope, material.source.content)).toBeNull();
    const submitted = await runtime.dispatcher.executeCommand({ commandId: "public-submit", timestamp: Date.now(), payload: {
      command: "SOURCE_SUBMIT", scope: sourceScope, semanticAnalysisRunId: binding!.analysisRunId, semanticInterpretationVersion: binding!.interpretationVersion } }, actor);
    expect(submitted.success).toBe(true);
    const source = submitted.data as { id: string };
    const accepted = await runtime.dispatcher.executeCommand({ commandId: "public-review", timestamp: Date.now(), payload: { command: "REVIEW_ACCEPT", itemId: `rev-src-${source.id}` } }, actor);
    expect(accepted.success).toBe(true);
    const revision = runtime.kernel.getActiveNarrativeRevision(scope)!;
    expect(revision).not.toBeNull();
    const event = runtime.kernel.listEffectiveCanonEvents(scope, revision.activeRevisionId).find(event => event.eventType === "CharacterKnowledgeChanged")!;
    expect(event.payload.authorDecisionId).toBeTruthy(); expect(event.authorityBasis).toBe("AUTHOR_DECISION");
    expect(runtime.kernel.getCharacterKnowledge(scope, holder.id, String(event.payload.propositionId))?.state).toBe("KNOWS");
  });

  it.each(["PLAN_HEAD", "FUTURE_CHAPTER", "OPEN_PREDICATE"] as const)("rejects author-confirmed %s candidates at knowledge compilation", async invalid => {
    const { runtime, chapter } = await setup(); const material = await chapter(1);
    const record = runtime.narrativeStore.getChapterAuditRun!(material.report.auditId)!;
    if (invalid === "FUTURE_CHAPTER") runtime.narrativeStore.registerChapterOrder({ ...scope, chapterId: "future", narrativeOrder: 99, createdAt: Date.now() });
    const interpretation = record.report.interpretation;
    runtime.narrativeStore.saveChapterAuditRun!({ ...record, report: { ...record.report, interpretation: { ...interpretation,
      knowledgeChanges: interpretation.knowledgeChanges.map(item => ({ ...item, boundary: invalid === "PLAN_HEAD" ? { kind: "PLAN_HEAD" } : invalid === "FUTURE_CHAPTER" ? { kind: "CHAPTER", chapterId: "future" } : item.boundary })),
      propositions: interpretation.propositions!.map(item => invalid === "OPEN_PREDICATE" ? { ...item, predicateId: "说" } : item) } } });
    expect((await material.decide("CONFIRM")).success).toBe(true);
    const proposal = await material.compile(); expect(proposal.isEligibleForCommit).toBe(false);
    expect(proposal.hardCanonCandidates.some(item => item.eventType === "CharacterKnowledgeChanged")).toBe(false);
    expect(proposal.unresolvedFindings.some(item => item.code === (invalid === "OPEN_PREDICATE" ? "KNOWLEDGE_PREDICATE_UNRESOLVED" : "KNOWLEDGE_BOUNDARY_INVALID"))).toBe(true);
    expect(() => runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "invalid-activate" })).toThrow();
    expect(runtime.kernel.getActiveNarrativeRevision(scope)).toBeNull();
  });

  it.each(["SUSPECTS", "MISUNDERSTANDS", "KNOWS"] as const)("uses the same Writer task entry with %s knowledge and checks actual provider visibility", async state => {
    const { runtime, holder, chapter } = await setup(); const material = await chapter(1, "UNKNOWN", state); await material.decide("CONFIRM");
    const proposal = await material.compile(); const revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: "state-activate" });
    runtime.kernel.rebuildTemporalKnowledge(scope, revision.id);
    const provider = new MockModelProvider().setDynamicHandler(() => ({ message: { role: "assistant", content: "No artifact" } }));
    runtime.providerFactory.getProvider = async () => provider;
    const session = runtime.piSessionService.createSession({ ...scope, defaultRole: "WRITER" });
    const service = runtime.piSessionService.taskExecutionService!;
    const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: "chapter-1",
      baseRevisions: { canonRevisionId: revision.id, designRevisionId: null, planRevisionId: null, sourceRevisionId: null }, structuredState: { content: "继续本章。" } });
    const binding = service.buildTaskBinding({ ...scope, parentSessionId: session.sessionId, role: "WRITER", workingContextSnapshotId: snapshot.snapshotId });
    await expect(service.executeTask({ parentSessionId: session.sessionId, role: "WRITER", brief: "继续本章", taskBinding: { ...binding, visibility: { ...binding.visibility, povCharacterEntityId: holder.id } } })).rejects.toThrow(/TASK_OUTPUT_CONTRACT_UNSATISFIED|MODEL_PROTOCOL_INVALID_TOOL_CHOICE/);
    expect(provider.callHistory).toHaveLength(2);
    for (const call of provider.callHistory) {
      if (state === "KNOWS") expect(call.systemPrompt).toContain('"value":"西园"');
      else expect(call.systemPrompt).not.toContain('"value":"西园"');
      expect(call.systemPrompt).not.toContain("evidenceSpans");
      expect(call.systemPrompt).toContain(`Canon=${revision.id}`);
    }
  });

  it("rejects reusing another chapter's identical-text audit in formal compilation", async () => {
    const { runtime, chapter } = await setup(); const original = await chapter(1); await original.decide("CONFIRM");
    runtime.kernel.createWorkingDraft({ ...scope, chapterId: "chapter-2", title: "另一章", content: original.source.content, authoringState: "COMPLETED", actor, operationId: "same-text-draft" });
    const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId: "chapter-2", actor, operationId: "same-text-submit" });
    runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: "same-text-accept" });
    await expect(runtime.kernel.compileFormal({ sourceRevisionId: source.id, actor, operationId: "same-text-compile", semanticAnalysisRunId: original.report.auditId, semanticInterpretationVersion: "semantic-ir-v1:k01-fixture" })).rejects.toThrow("STALE_REVISION");
    expect(runtime.kernel.getActiveNarrativeRevision(scope)).toBeNull();
  });

});

