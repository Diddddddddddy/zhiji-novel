import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeWorkingTextHash, type SemanticInterpretation } from "@narrative-os/contracts";
import { aggregateScores, rates, scoreCase, type QualityCase } from "../../helpers/semantic-quality-scorer.js";

const text = "甲位于黑塔。";
const assertion = { polarity: "POSITIVE" as const, modality: "ASSERTED" as const, narrativeLayer: "CURRENT_SCENE" as const, certainty: "EXPLICIT" as const };
const golden: QualityCase = { caseId: "unit", text, chapterId: "ch-1", split: "holdout", tags: ["location"], entityBindings: { "甲": "actor" }, annotationNotes: "self-authored",
  expected: { claims: [{ key: { subject: "actor", predicate: "位于", object: "黑塔", qualifiers: {} }, assertion, evidence: { start: 0, end: text.length, quote: text } }], knowledgeTransitions: [] } };
function actual(): SemanticInterpretation {
  return { entities: [], events: [], knowledgeChanges: [], schemaVersion: "semantic-ir-v1", recipeVersion: "model-extractor-v2", coverage: "FULL",
    claims: [{ id: "random-id", subjectEntityRef: { kind: "ENTITY", entityId: "runtime-id" }, rawPredicate: "位于", object: { kind: "VALUE", value: "黑塔" }, rawQualifiers: {}, assertion,
      sourceSpans: [{ sourceKind: "WORKING_CONTEXT", sourceId: "snapshot", contentHash: computeWorkingTextHash(text), startOffset: 0, endOffset: text.length, quotedText: text, quoteHash: computeWorkingTextHash(text) }] }] };
}
describe("independent semantic quality scorer", () => {
  it("uses null for zero denominators and counts failed/empty output as missed gold", () => {
    expect(rates({ correct: 0, predicted: 0, expected: 0 })).toMatchObject({ precision: null, recall: null });
    const empty = { ...actual(), claims: [], coverage: "PARTIAL" as const };
    expect(scoreCase(golden, empty).counts.claims).toMatchObject({ precision: null, recall: 0, expected: 1 });
  });
  it("does not use candidate IDs or production fingerprints; duplicates cost precision", () => {
    const result = actual();
    expect(scoreCase(golden, result, { "runtime-id": "actor" }).counts.claims?.recall).toBe(1);
    expect(scoreCase(golden, result, { "runtime-id": "actor" }).evidence.rate).toBe(1);
    const duplicate = { ...result, claims: [...result.claims, { ...result.claims[0]!, id: "different" }] };
    expect(scoreCase(golden, duplicate, { "runtime-id": "actor" }).counts.claims).toMatchObject({ correct: 1, precision: 0.5, recall: 1 });
  });
  it("penalizes wrong assertion, wrong entity, channel and evidence independently", () => {
    const source = actual();
    const wrongAssertion = { ...source, claims: [{ ...source.claims[0]!, assertion: { ...assertion, modality: "RUMORED" as const } }] };
    expect(scoreCase(golden, wrongAssertion, { "runtime-id": "actor" }).assertion).toEqual({ correct: 0, eligible: 1, accuracy: 0 });
    expect(scoreCase(golden, wrongAssertion, { "runtime-id": "actor" }).supportedCounts.claims?.correct).toBe(0);
    const wrongLayer = { ...source, claims: [{ ...source.claims[0]!, assertion: { ...assertion, narrativeLayer: "AUTHOR_PLAN" as const } }] };
    expect(scoreCase(golden, wrongLayer, { "runtime-id": "actor" }).supportedCounts.claims?.correct).toBe(0);
    expect(scoreCase(golden, source, { "runtime-id": "wrong" }).entityLinking.accuracy).toBe(0);
    const wrongSpan = { ...source, claims: [{ ...source.claims[0]!, sourceSpans: [{ ...source.claims[0]!.sourceSpans[0]!, quoteHash: "forged" }] }] };
    expect(scoreCase(golden, wrongSpan, { "runtime-id": "actor" }).evidence.rate).toBe(0);
    const proposition = { subject: "actor", predicate: "location.at", object: "黑塔" };
    const knowledgeGold: QualityCase = { ...golden, expected: { knowledgeTransitions: [{ key: { character: "actor", proposition, from: "UNKNOWN", to: "BELIEVES", channel: "TOLD_BY", informer: null, boundary: { kind: "CHAPTER", chapterId: "ch-1" } }, evidence: golden.expected.claims![0]!.evidence }] } };
    const knowledge: SemanticInterpretation = { ...source, claims: [], propositions: [{ propositionId: "p-random", subject: { kind: "ENTITY", entityId: "runtime-id" }, predicateId: "location.at", object: { kind: "VALUE", value: "黑塔" }, canonicalText: "any wording" }],
      knowledgeChanges: [{ candidateId: "k", characterEntityId: "runtime-id", propositionId: "p-random", fromState: "UNKNOWN", toState: "BELIEVES", channel: "READ", boundary: { kind: "CHAPTER", chapterId: "ch-1" }, sourceSpans: source.claims[0]!.sourceSpans }] };
    expect(scoreCase(knowledgeGold, knowledge, { "runtime-id": "actor" }).counts.knowledgeTransitions?.correct).toBe(0);
    expect(scoreCase(knowledgeGold, knowledge, { "runtime-id": "actor" }).supportedCounts.knowledgeTransitions?.correct).toBe(0);
  });
  it("computes macro and micro separately and keeps unannotated kinds unscored", () => {
    const good = scoreCase(golden, actual(), { "runtime-id": "actor" });
    const none = scoreCase({ ...golden, expected: {} }, actual());
    expect(none.counts.events).toBeUndefined();
    const aggregate = aggregateScores([good, none]);
    expect(aggregate.micro.claims).toMatchObject({ correct: 1, predicted: 1, expected: 1 });
    expect(aggregate.macro.claims).toMatchObject({ annotatedCases: 1 });
  });
  it("keeps strict scores and accepts collectively complete evidence only in the secondary metric", () => {
    const result = actual(), base = result.claims[0]!.sourceSpans[0]!;
    const quote = (startOffset: number, endOffset: number) => ({ ...base, startOffset, endOffset,
      quotedText: text.slice(startOffset, endOffset), quoteHash: computeWorkingTextHash(text.slice(startOffset, endOffset)) });
    const split = { ...result, claims: [{ ...result.claims[0]!, sourceSpans: [quote(0, 3), quote(3, text.length - 1)] }] };
    const scored = scoreCase(golden, split, { "runtime-id": "actor" });
    expect(scored.counts.claims?.correct).toBe(0);
    expect(scored.supportedCounts.claims?.correct).toBe(1);
    const missingObject = { ...split, claims: [{ ...split.claims[0]!, sourceSpans: [quote(0, 3)] }] };
    expect(scoreCase(golden, missingObject, { "runtime-id": "actor" }).supportedCounts.claims?.correct).toBe(0);
    const forged = { ...split, claims: [{ ...split.claims[0]!, sourceSpans: [{ ...quote(0, text.length), quoteHash: "forged" }] }] };
    expect(scoreCase(golden, forged, { "runtime-id": "actor" }).supportedCounts.claims?.correct).toBe(0);
    const wrongEntity = scoreCase(golden, split, { "runtime-id": "wrong" });
    expect(wrongEntity.supportedCounts.claims?.correct).toBe(0);
    const doubled = { ...split, claims: [...split.claims, { ...split.claims[0]!, id: "duplicate" }] };
    expect(scoreCase(golden, doubled, { "runtime-id": "actor" }).supportedCounts.claims).toMatchObject({ correct: 1, predicted: 2 });
  });
  it("has licensed self-authored cases, cross-chapter and independent long holdouts with exact gold spans", () => {
    const corpus: QualityCase[] = readFileSync("tests/fixtures/semantic-quality/cases.jsonl", "utf8").trim().split(/\n/).map(JSON.parse);
    expect(corpus.length).toBe(69);
    expect(corpus.filter((test) => test.tags.includes("跨章")).length).toBe(10);
    const long = corpus.filter((test) => test.tags.includes("长章留出"));
    expect(long.length).toBe(3);
    expect(long.every((test) => test.split === "holdout" && test.text.length > 5000)).toBe(true);
    for (const test of corpus) for (const items of Object.values(test.expected)) for (const item of items!)
      expect(test.text.slice(item.evidence.start, item.evidence.end)).toBe(item.evidence.quote);
  });
});
