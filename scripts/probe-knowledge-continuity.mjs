import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRuntime } from "../apps/runtime/dist/index.js";
import { computeWorkingTextHash } from "../packages/contracts/dist/index.js";
import { canonicalPropositionId } from "../packages/kernel/dist/index.js";
import { renderContextPackage } from "../packages/agent-adapter/dist/prompts/prompt-composer.js";
import { scoreCase } from "../tests/helpers/semantic-quality-scorer.ts";

const dataset = process.argv[2], outputPath = process.argv[3], responses = process.argv[4];
if (!dataset || !outputPath || existsSync(outputPath)) throw new Error("Fresh dataset/output path required");
const cases = readFileSync(resolve(dataset), "utf8").trim().split(/\r?\n/).map(JSON.parse);
const dataDir = mkdtempSync(join(tmpdir(), "narrative-knowledge-continuity-"));
const pair = generateKeyPairSync("ed25519");
const savedEnvironment = Object.fromEntries(["NODE_ENV", "NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY", "NARRATIVE_AUTHORITY_PRIVATE_KEY"].map(key => [key, process.env[key]]));
process.env.NODE_ENV = "test";
process.env.NARRATIVE_AUTHORITY_TEST_PUBLIC_KEY = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
process.env.NARRATIVE_AUTHORITY_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
let runtime = await createRuntime({ dataDir });
const scope = { projectId: "continuous-knowledge-probe", branchId: "main" };
const actor = { kind: "user", id: "preannotated-gold-simulated-author" };
const ids = {}, goldIds = {}, chapters = [];
let confirmed = 0, rejected = 0, activated = 0, leaks = 0, labelFailures = 0;
try {
  for (const test of cases) {
    for (const [name, key] of Object.entries(test.entityBindings)) {
      if (ids[key]) continue;
      const entity = runtime.kernel.createEntity({ ...scope, type: "Character", displayName: name, actor, operationId: `entity-${key}` });
      ids[key] = entity.id; goldIds[entity.id] = key;
    }
  }
  for (const [index, test] of cases.entries()) runtime.narrativeStore.registerChapterOrder({ ...scope, chapterId: test.chapterId, narrativeOrder: index + 1, createdAt: Date.now() });
  const expectedStates = new Map();
  for (const test of cases) {
    const snapshot = runtime.workingContextService.putSnapshot({ ...scope, surface: "MANUSCRIPT", focusedObjectType: "CHAPTER", focusedObjectId: test.chapterId,
      baseRevisions: { sourceRevisionId: null, canonRevisionId: runtime.narrativeStore.getActiveNarrativeRevision(scope)?.activeRevisionId ?? null, designRevisionId: null, planRevisionId: null }, structuredState: { content: test.text } });
    const span = { sourceKind: "WORKING_CONTEXT", sourceId: snapshot.snapshotId, contentHash: computeWorkingTextHash(test.text), quotedText: test.text,
      startOffset: 0, endOffset: test.text.length, quoteHash: computeWorkingTextHash(test.text) };
    let interpretation;
    if (responses) {
      const raw = JSON.parse(readFileSync(join(resolve(responses), `${test.caseId}.json`), "utf8"));
      const remap = (value, key = "") => {
        if (Array.isArray(value)) return value.map(item => remap(item));
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, remap(item, field)]));
        if (["entityId", "characterEntityId", "informerEntityId"].includes(key)) return ids[raw.entityBindings[value]] ?? value;
        if (key === "sourceId") return snapshot.snapshotId;
        return value;
      };
      // This is explicitly a knowledge component replay, not full claim/event acceptance.
      interpretation = { ...remap(raw.report.interpretation), claims: [], events: [] };
    } else {
      const propositions = [], knowledgeChanges = [];
      for (const [index, item] of test.expected.knowledgeTransitions.entries()) {
        const key = item.key, localId = `local-${test.caseId}-${index}`;
        propositions.push({ propositionId: localId, subject: { kind: "ENTITY", entityId: ids[key.proposition.subject] }, predicateId: key.proposition.predicate,
          object: { kind: "VALUE", value: key.proposition.object }, canonicalText: `${key.proposition.subject} ${key.proposition.predicate} ${key.proposition.object}` });
        knowledgeChanges.push({ candidateId: `candidate-${test.caseId}-${index}`, characterEntityId: ids[key.character], propositionId: localId,
          fromState: key.from, toState: key.to, channel: key.channel, ...(key.informer ? { informerEntityId: ids[key.informer] } : {}), boundary: key.boundary, sourceSpans: [span] });
      }
      interpretation = { entities: [], claims: [], events: [], propositions, knowledgeChanges, coverage: "PARTIAL", schemaVersion: "semantic-ir-v1", recipeVersion: "gold-knowledge-protocol-control-v1" };
    }
    const report = runtime.kernel.semantic.auditChapter({ ...scope, chapterId: test.chapterId, mode: "FULL", draftSnapshotId: snapshot.snapshotId,
      draftContentHash: snapshot.contentHash, draftWorkingVersion: snapshot.workingVersion, draftTextHash: computeWorkingTextHash(test.text), baseRevisions: snapshot.baseRevisions, includeSoftDiagnostics: true }, test.text, interpretation);
    for (const candidate of interpretation.knowledgeChanges) {
      const candidateScore = scoreCase(test, { ...interpretation, knowledgeChanges: [candidate] }, goldIds);
      const action = candidateScore.supportedCounts.knowledgeTransitions.correct === 1 ? "CONFIRM" : "REJECT";
      const response = await runtime.dispatcher.executeCommand({ commandId: `decision-${report.auditId}-${candidate.candidateId}`, timestamp: Date.now(), payload: {
        command: "KNOWLEDGE_CANDIDATE_DECIDE", decision: { analysisRunId: report.auditId, candidateId: candidate.candidateId, action } } }, actor);
      if (!response.success) throw new Error(JSON.stringify(response.error));
      if (action === "CONFIRM") confirmed++; else rejected++;
    }
    runtime.kernel.createWorkingDraft({ ...scope, chapterId: test.chapterId, title: test.caseId, content: test.text, authoringState: "COMPLETED", origin: "user", actor, operationId: `draft-${test.caseId}` });
    const source = runtime.kernel.submitSourceRevision({ ...scope, chapterId: test.chapterId, actor, operationId: `submit-${test.caseId}` });
    runtime.kernel.acceptSourceRevision({ sourceRevisionId: source.id, actor, operationId: `accept-${test.caseId}` });
    const proposal = await runtime.kernel.compileFormal({ sourceRevisionId: source.id, actor, operationId: `compile-${test.caseId}`,
      semanticAnalysisRunId: report.auditId, semanticInterpretationVersion: `${interpretation.schemaVersion}:${interpretation.recipeVersion}` });
    if (!proposal.isEligibleForCommit) {
      chapters.push({ caseId: test.caseId, status: "REVIEW_REQUIRED", findings: proposal.unresolvedFindings });
      continue;
    }
    const revision = runtime.kernel.activateProposal({ proposalId: proposal.id, actor, operationId: `activate-${test.caseId}` });
    runtime.kernel.rebuildTemporalKnowledge(scope, revision.id);
    const events = runtime.kernel.listCanonEvents(revision.id).filter(event => event.eventType === "CharacterKnowledgeChanged");
    activated += events.length;
    for (const event of events) expectedStates.set(`${event.payload.characterEntityId}:${event.payload.propositionId}`, event.payload.epistemicState);
    for (const characterEntityId of Object.values(ids)) {
      const context = runtime.kernel.contextCompiler.compile({ ...scope, canonRevisionId: revision.id, designRevisionId: "none", planRevisionId: "none", profile: "WRITER",
        boundaryChapterId: test.chapterId, povCharacterEntityId: characterEntityId, budget: { detailTier: "FULL", maxCharacters: 1000000 }, taskDescription: "continuity knowledge probe" });
      const prompt = renderContextPackage(context);
      for (const item of context.items.filter(item => item.provenance.propositionId)) {
        const state = runtime.narrativeStore.getCharacterKnowledge(scope, characterEntityId, String(item.provenance.propositionId), { canonRevisionId: revision.id, boundaryChapterId: test.chapterId })?.state;
        if (state !== "KNOWS" && state !== "BELIEVES") leaks++;
        if (state === "BELIEVES" && !prompt.includes("POV BELIEVES; not established world truth")) labelFailures++;
      }
    }
    chapters.push({ caseId: test.caseId, status: "ACTIVATED", revisionId: revision.id, knowledgeEvents: events.length,
      events: events.map(event => ({ id: event.id, payload: event.payload, boundary: event.narrativeBoundary })) });
  }
  const before = Object.values(ids).flatMap(id => runtime.kernel.listCharacterKnowledge(scope, id));
  const finalRevisionId = runtime.narrativeStore.getActiveNarrativeRevision(scope)?.activeRevisionId;
  runtime.narrativeStore.deleteKnowledgeProjections(scope); runtime.kernel.rebuildTemporalKnowledge(scope, finalRevisionId);
  const after = Object.values(ids).flatMap(id => runtime.kernel.listCharacterKnowledge(scope, id));
  const rebuildEqual = JSON.stringify(before) === JSON.stringify(after);
  await runtime.close();
  const independent = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./probe-knowledge-cold-reader.mjs", import.meta.url)), dataDir,
    JSON.stringify(scope), JSON.stringify(Object.values(ids))], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
  const independentProcessRestartEqual = independent.rebuildEqual && JSON.stringify(after) === JSON.stringify(independent.records);
  runtime = await createRuntime({ dataDir });
  const restored = Object.values(ids).flatMap(id => runtime.kernel.listCharacterKnowledge(scope, id));
  const coldRestartEqual = JSON.stringify(after) === JSON.stringify(restored);
  const historyFailures = [...expectedStates].filter(([key, state]) => {
    const [characterId, ...rest] = key.split(":");
    return runtime.narrativeStore.getCharacterKnowledge(scope, characterId, rest.join(":"))?.state !== state;
  });
  const result = { mode: responses ? "MODEL_KNOWLEDGE_COMPONENT_REPLAY" : "FIXTURE_GOLD_CONTROL", dataset: resolve(dataset), scope,
    simulatedAuthor: true, modelResponses: responses ? resolve(responses) : null, chapters, confirmed, rejected, activated,
    activationCompleteness: confirmed ? activated / confirmed : null, goldTransitions: cases.reduce((sum, test) => sum + test.expected.knowledgeTransitions.length, 0),
    projectionRecords: restored.length, rebuildEqual, coldRestartEqual, independentProcessRestartEqual, historyFailures, leaks, labelFailures,
    readerRecords: runtime.kernel.listReaderKnowledge(scope).length,
    note: "Author decisions are simulated from preannotated gold. Component replay retains model knowledge/propositions but excludes unannotated claims/events. It does not prove whole-manuscript completeness or installed desktop behavior." };
  mkdirSync(resolve(outputPath, ".."), { recursive: true }); writeFileSync(outputPath, JSON.stringify(result, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ confirmed, activated, rejected, rebuildEqual, coldRestartEqual, independentProcessRestartEqual, historyFailures: historyFailures.length, leaks, labelFailures }));
  if (activated !== confirmed || !rebuildEqual || !coldRestartEqual || !independentProcessRestartEqual || historyFailures.length || leaks || labelFailures) process.exitCode = 1;
} finally {
  await runtime.close();
  for (const [key, value] of Object.entries(savedEnvironment)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  // Only this script's owned temporary test directory; all safe evidence is retained above.
  rmSync(dataDir, { recursive: true, force: true });
}
