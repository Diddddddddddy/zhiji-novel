import { computeWorkingTextHash as hash } from "../../packages/contracts/src/working-context.ts";
import type { SemanticInterpretation, SemanticSourceSpan } from "../../packages/contracts/src/semantic.ts";

export const SEMANTIC_QUALITY_SCORER_VERSION = "independent-semantic-keys-v1.2-dual-evidence";

export type QualityKind = "claims" | "events" | "knowledgeTransitions" | "entities";
export interface QualityItem {
  key: Record<string, unknown>;
  evidence: { start: number; end: number; quote: string };
  assertion?: Record<string, unknown>;
  alternatives?: readonly Record<string, unknown>[];
  sourceSpans?: readonly SemanticSourceSpan[];
}
export interface QualityCase {
  caseId: string; split: string; tags: string[]; text: string; chapterId: string;
  entityBindings: Record<string, string>;
  expected: Partial<Record<QualityKind, QualityItem[]>>;
  annotationNotes: string;
}
export interface Counts { correct: number; predicted: number; expected: number }
const stable = (value: unknown): string => JSON.stringify(value, (_, entry) => entry && typeof entry === "object" && !Array.isArray(entry)
  ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry);
const ratio = (a: number, b: number): number | null => b ? a / b : null;
export function rates(counts: Counts) { return { ...counts, precision: ratio(counts.correct, counts.predicted), recall: ratio(counts.correct, counts.expected) }; }
function agrees(predicted: QualityItem, expected: QualityItem, assertion: boolean, supports?: (predicted: QualityItem, expected: QualityItem) => boolean): boolean {
  const keys = [expected.key, ...(expected.alternatives ?? [])];
  return keys.some((key) => stable(key) === stable(predicted.key)) && (supports ? supports(predicted, expected) : stable(expected.evidence) === stable(predicted.evidence)) &&
    (!assertion || !expected.assertion || stable(expected.assertion) === stable(predicted.assertion));
}
// Maximum one-to-one matching: duplicate predictions cannot increase recall;
// an ambiguous gold alternative cannot steal the sole match of a later item.
function matched(predicted: QualityItem[], expected: QualityItem[], assertion = true, supports?: (predicted: QualityItem, expected: QualityItem) => boolean): number {
  const owner = Array<number>(expected.length).fill(-1);
  function visit(index: number, seen: Set<number>): boolean {
    for (let gold = 0; gold < expected.length; gold++) {
      if (seen.has(gold) || !agrees(predicted[index]!, expected[gold]!, assertion, supports)) continue;
      seen.add(gold);
      if (owner[gold] === -1 || visit(owner[gold]!, seen)) { owner[gold] = index; return true; }
    }
    return false;
  }
  return predicted.reduce((total, _, index) => total + Number(visit(index, new Set())), 0);
}
function validSpan(span: SemanticSourceSpan, text: string): boolean {
  return Number.isInteger(span.startOffset) && Number.isInteger(span.endOffset) && span.startOffset >= 0 &&
    span.endOffset > span.startOffset && span.endOffset <= text.length && text.slice(span.startOffset, span.endOffset) === span.quotedText &&
    span.quoteHash === hash(span.quotedText) && span.contentHash === hash(text);
}
// Secondary metric only. Require the same complete semantic key and assertion,
// and valid quotes collectively covering every substantive character of gold.
// This accepts split quotes / sentence punctuation, not nearby or missing evidence.
function supportsGold(predicted: QualityItem, expected: QualityItem, text: string): boolean {
  const spans = predicted.sourceSpans ?? [];
  if (!spans.length || spans.some((span) => !validSpan(span, text))) return false;
  const { start, end, quote } = expected.evidence;
  if (start < 0 || end <= start || text.slice(start, end) !== quote) return false;
  let substantive = 0;
  for (let index = start; index < end; index++) {
    if (/[\p{P}\s]/u.test(text[index]!)) continue;
    substantive++;
    if (!spans.some((span) => span.startOffset <= index && span.endOffset > index)) return false;
  }
  return substantive > 0;
}
export function projectInterpretation(interpretation: SemanticInterpretation, entityIds: Record<string, string> = {}) {
  const candidates = new Map(interpretation.entities.map((item) => [item.candidateId, item]));
  const entity = (ref: any): string => ref?.kind === "ENTITY" ? entityIds[ref.entityId] ?? ref.entityId :
    ref?.kind === "MENTION" ? (() => { const candidate = candidates.get(ref.candidateId); return candidate?.resolution.status === "EXISTING"
      ? entityIds[candidate.resolution.entityId] ?? candidate.resolution.entityId : `mention:${ref.text}`; })() : "INVALID";
  const object = (ref: any) => ref?.kind === "VALUE" ? ref.value : ref?.kind === "MENTION" ? (() => {
    const candidate = candidates.get(ref.candidateId);
    return candidate?.resolution.status === "NEW" ? candidate.resolution.proposedName :
      candidate?.resolution.status === "EXISTING" ? entity(ref) : `unresolved:${ref.text}`;
  })() : entity(ref);
  const evidence = (span: any) => ({ start: span?.startOffset ?? -1, end: span?.endOffset ?? -1, quote: span?.quotedText ?? "" });
  const assertion = (item: any) => Object.fromEntries(["polarity", "modality", "narrativeLayer", "certainty"].map((key) => [key, item[key]]));
  const claims = interpretation.claims.map((item) => ({ key: { subject: entity(item.subjectEntityRef), predicate: item.rawPredicate,
    object: object(item.object), qualifiers: item.rawQualifiers }, evidence: evidence(item.sourceSpans[0]), sourceSpans: item.sourceSpans, assertion: assertion(item.assertion) }));
  const propositions = new Map((interpretation.propositions ?? []).map((item) => [item.propositionId,
    { subject: entity(item.subject), predicate: item.predicateId, object: object(item.object) }]));
  return {
    claims,
    events: interpretation.events.map((item) => ({ key: { eventType: item.eventType,
      participants: item.participants.map((p) => ({ entity: entity(p.entityRef), role: p.role })).sort((a, b) => stable(a).localeCompare(stable(b))) },
      evidence: evidence(item.sourceSpans[0]), sourceSpans: item.sourceSpans, assertion: assertion(item.assertion) })),
    knowledgeTransitions: interpretation.knowledgeChanges.map((item) => ({ key: { character: entityIds[item.characterEntityId] ?? item.characterEntityId,
      proposition: propositions.get(item.propositionId) ?? { unresolvedId: item.propositionId }, from: item.fromState, to: item.toState,
      channel: item.channel, informer: item.informerEntityId ? entityIds[item.informerEntityId] ?? item.informerEntityId : null,
      boundary: item.boundary }, evidence: evidence(item.sourceSpans[0]), sourceSpans: item.sourceSpans })),
    entities: interpretation.entities.map((item) => ({ key: { mention: item.mentionText, entity: item.resolution.status === "EXISTING"
      ? entityIds[item.resolution.entityId] ?? item.resolution.entityId : item.resolution.status }, evidence: evidence(item.sourceSpan), sourceSpans: [item.sourceSpan] }))
  };
}
export function scoreCase(test: QualityCase, interpretation: SemanticInterpretation, entityIds: Record<string, string> = {}) {
  const actual = projectInterpretation(interpretation, entityIds);
  let linked = 0, linkEligible = 0;
  for (const item of actual.claims) {
    const gold = test.expected.claims?.find((expected) => stable(expected.evidence) === stable(item.evidence) &&
      [expected.key, ...(expected.alternatives ?? [])].some((key) => key.predicate === item.key.predicate && key.object === item.key.object));
    if (gold) { linkEligible++; linked += Number(gold.key.subject === item.key.subject); }
  }
  for (const item of actual.knowledgeTransitions) {
    const gold = test.expected.knowledgeTransitions?.find((expected) => stable(expected.evidence) === stable(item.evidence) &&
      stable(expected.key.proposition) === stable(item.key.proposition));
    if (gold) { linkEligible++; linked += Number(gold.key.character === item.key.character); }
  }
  const counts: Partial<Record<QualityKind, ReturnType<typeof rates>>> = {};
  const supportedCounts: Partial<Record<QualityKind, ReturnType<typeof rates>>> = {};
  let assertionCorrect = 0, assertionEligible = 0;
  for (const kind of ["claims", "events", "knowledgeTransitions", "entities"] as const) {
    const expected = test.expected[kind];
    if (!expected) continue; // unannotated channel is N/A, never silently scored as empty
    counts[kind] = rates({ correct: matched(actual[kind], expected), predicted: actual[kind].length, expected: expected.length });
    supportedCounts[kind] = rates({ correct: matched(actual[kind], expected, true, (p, g) => supportsGold(p, g, test.text)),
      predicted: actual[kind].length, expected: expected.length });
    if (kind === "claims" || kind === "events") {
      assertionEligible += matched(actual[kind], expected, false);
      assertionCorrect += matched(actual[kind], expected, true);
    }
  }
  const spans = [...interpretation.entities.map((item) => item.sourceSpan), ...interpretation.claims.flatMap((item) => item.sourceSpans),
    ...interpretation.events.flatMap((item) => item.sourceSpans), ...interpretation.knowledgeChanges.flatMap((item) => item.sourceSpans)];
  const exact = spans.filter((span) => validSpan(span, test.text)).length;
  return { caseId: test.caseId, split: test.split, tags: test.tags, counts, supportedCounts,
    entityLinking: { correct: linked, eligible: linkEligible, accuracy: ratio(linked, linkEligible) },
    assertion: { correct: assertionCorrect, eligible: assertionEligible, accuracy: ratio(assertionCorrect, assertionEligible) },
    evidence: { correct: exact, total: spans.length, rate: ratio(exact, spans.length) },
    coverage: interpretation.coverage, empty: Object.values(actual).every((items) => items.length === 0),
    unresolvedEntities: interpretation.entities.filter((item) => ["UNRESOLVED", "AMBIGUOUS"].includes(item.resolution.status)).length };
}
export function aggregateScores(rows: ReturnType<typeof scoreCase>[]) {
  const micro: Partial<Record<QualityKind, ReturnType<typeof rates>>> = {}, macro: Record<string, unknown> = {};
  const supportedMicro: Partial<Record<QualityKind, ReturnType<typeof rates>>> = {};
  for (const kind of ["claims", "events", "knowledgeTransitions", "entities"] as const) {
    const values = rows.flatMap((row) => row.counts[kind] ? [row.counts[kind]!] : []);
    micro[kind] = rates(values.reduce((sum, value) => ({ correct: sum.correct + value.correct, predicted: sum.predicted + value.predicted, expected: sum.expected + value.expected }), { correct: 0, predicted: 0, expected: 0 }));
    const supported = rows.flatMap((row) => row.supportedCounts[kind] ? [row.supportedCounts[kind]!] : []);
    supportedMicro[kind] = rates(supported.reduce((sum, value) => ({ correct: sum.correct + value.correct,
      predicted: sum.predicted + value.predicted, expected: sum.expected + value.expected }), { correct: 0, predicted: 0, expected: 0 }));
    const average = (key: "precision" | "recall") => { const finite = values.flatMap((value) => value[key] === null ? [] : [value[key]!]); return finite.length ? finite.reduce((a, b) => a + b, 0) / finite.length : null; };
    macro[kind] = { precision: average("precision"), recall: average("recall"), annotatedCases: values.length };
  }
  const evidence = rows.reduce((sum, row) => ({ correct: sum.correct + row.evidence.correct, total: sum.total + row.evidence.total }), { correct: 0, total: 0 });
  const assertion = rows.reduce((sum, row) => ({ correct: sum.correct + row.assertion.correct, eligible: sum.eligible + row.assertion.eligible }), { correct: 0, eligible: 0 });
  const entityLinking = rows.reduce((sum, row) => ({ correct: sum.correct + row.entityLinking.correct, eligible: sum.eligible + row.entityLinking.eligible }), { correct: 0, eligible: 0 });
  return { cases: rows.length, micro, macro, supportedMicro, evidence: { ...evidence, rate: ratio(evidence.correct, evidence.total) },
    assertion: { ...assertion, accuracy: ratio(assertion.correct, assertion.eligible) },
    entityLinking: { ...entityLinking, accuracy: ratio(entityLinking.correct, entityLinking.eligible) },
    partialCases: rows.filter((r) => r.coverage === "PARTIAL").length, emptyCases: rows.filter((r) => r.empty).length,
    unresolvedEntities: rows.reduce((sum, row) => sum + row.unresolvedEntities, 0) };
}
