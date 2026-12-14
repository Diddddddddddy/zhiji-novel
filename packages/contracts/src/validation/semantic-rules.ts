import { computeWorkingTextHash } from "../working-context.js";
import type {
  AssertionContext,
  AssertionModality,
  KnowledgeAcquisition,
  SemanticEntityCandidate,
  SemanticEntityRef,
  SemanticInterpretation,
  SemanticObjectRef,
  SemanticSourceSpan
} from "../semantic.js";

export interface SemanticValidationInput {
  readonly sourceId: string;
  readonly content: string;
  readonly contentHash: string;
  readonly sourceKind?: SemanticSourceSpan["sourceKind"];
  readonly isEntityInScope: (entityId: string) => boolean;
}

const assertionModalities: readonly AssertionModality[] = [
  "ASSERTED", "HYPOTHETICAL", "CONDITIONAL", "DESIRED", "PLANNED", "DREAMED",
  "REMEMBERED", "QUOTED", "RUMORED", "LIED", "UNCERTAIN"
];
const entityTypes = new Set(["Character", "Location", "Item", "Faction", "Organization", "Secret", "Event", "Custom"]);
const channels = new Set<KnowledgeAcquisition["channel"]>(["DIRECT_OBSERVATION", "TOLD_BY", "READ", "INFERRED", "MEMORY", "AUTHOR_INITIAL_STATE", "OTHER"]);
const participantRoles = new Set(["ACTOR", "PATIENT", "EXPERIENCER", "RECIPIENT", "LOCATION", "INSTRUMENT", "OBJECT", "SOURCE", "DESTINATION", "OTHER"]);

function fail(message: string): never {
  throw new Error(`SEMANTIC_MODEL_SCHEMA_INVALID: ${message}`);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(`${label} must be a non-empty string.`);
  return value;
}

function validateSpan(value: unknown, input: SemanticValidationInput, label: string): asserts value is SemanticSourceSpan {
  const span = record(value, label);
  const start = span.startOffset;
  const end = span.endOffset;
  if (span.sourceKind !== (input.sourceKind ?? "WORKING_CONTEXT") || span.sourceId !== input.sourceId || span.contentHash !== input.contentHash || !Number.isInteger(start) || !Number.isInteger(end) || Number(start) < 0 || Number(end) <= Number(start) || Number(end) > input.content.length) {
    fail(`${label} is outside the bound source.`);
  }
  const quotedText = nonEmptyString(span.quotedText, `${label}.quotedText`);
  if (quotedText !== input.content.slice(Number(start), Number(end))) fail(`${label}.quotedText is not the exact source slice.`);
  if (span.quoteHash !== computeWorkingTextHash(quotedText)) fail(`${label}.quoteHash does not match quotedText.`);
}

function validateAssertion(value: unknown, label: string): asserts value is AssertionContext {
  const assertion = record(value, label);
  if (assertion.polarity !== "POSITIVE" && assertion.polarity !== "NEGATED") fail(`${label}.polarity is invalid.`);
  if (!assertionModalities.includes(assertion.modality as AssertionModality)) fail(`${label}.modality is invalid.`);
  if (!["CURRENT_SCENE", "FLASHBACK", "DREAM", "STORY_WITHIN_STORY", "AUTHOR_PLAN"].includes(String(assertion.narrativeLayer))) fail(`${label}.narrativeLayer is invalid.`);
  if (!["EXPLICIT", "STRONG_IMPLICATION", "WEAK_INFERENCE"].includes(String(assertion.certainty))) fail(`${label}.certainty is invalid.`);
  for (const key of ["speakerEntityId", "experiencerEntityId"]) {
    if (assertion[key] !== undefined) nonEmptyString(assertion[key], `${label}.${key}`);
  }
}

function validateEntityRef(value: unknown, candidateIds: ReadonlySet<string>, input: SemanticValidationInput, label: string): asserts value is SemanticEntityRef {
  const ref = record(value, label);
  if (ref.kind === "ENTITY") {
    const entityId = nonEmptyString(ref.entityId, `${label}.entityId`);
    if (!input.isEntityInScope(entityId)) fail(`${label} references an entity outside the bound scope.`);
    return;
  }
  if (ref.kind === "MENTION") {
    const candidateId = nonEmptyString(ref.candidateId, `${label}.candidateId`);
    if (!candidateIds.has(candidateId)) fail(`${label} references an unknown local entity candidate.`);
    nonEmptyString(ref.text, `${label}.text`);
    return;
  }
  fail(`${label}.kind must be ENTITY or MENTION.`);
}

function validateObjectRef(value: unknown, candidateIds: ReadonlySet<string>, input: SemanticValidationInput, label: string): asserts value is SemanticObjectRef {
  const ref = record(value, label);
  if (ref.kind === "VALUE") {
    nonEmptyString(ref.value, `${label}.value`);
    return;
  }
  validateEntityRef(ref, candidateIds, input, label);
}

function validateSourceSpans(value: unknown, input: SemanticValidationInput, label: string): readonly SemanticSourceSpan[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${label} must contain at least one evidence span.`);
  value.forEach((span, index) => validateSpan(span, input, `${label}[${index}]`));
  return value as SemanticSourceSpan[];
}

export function validateSemanticInterpretation(value: unknown, input: SemanticValidationInput): SemanticInterpretation {
  const root = record(value, "interpretation");
  for (const key of ["entities", "claims", "events", "knowledgeChanges"]) {
    if (!Array.isArray(root[key])) fail(`interpretation.${key} must be an array.`);
  }
  if (root.coverage !== "FULL" && root.coverage !== "PARTIAL") fail("interpretation.coverage is invalid.");
  nonEmptyString(root.schemaVersion, "interpretation.schemaVersion");
  nonEmptyString(root.recipeVersion, "interpretation.recipeVersion");

  const entityCandidateIds = new Set<string>();
  for (const [index, raw] of (root.entities as unknown[]).entries()) {
    const entity = record(raw, `entities[${index}]`) as Partial<SemanticEntityCandidate>;
    const candidateId = nonEmptyString(entity.candidateId, `entities[${index}].candidateId`);
    if (entityCandidateIds.has(candidateId)) fail(`duplicate entity candidateId '${candidateId}'.`);
    entityCandidateIds.add(candidateId);
    nonEmptyString(entity.mentionText, `entities[${index}].mentionText`);
    if (!entityTypes.has(String(entity.proposedType))) fail(`entities[${index}].proposedType is invalid.`);
    validateSpan(entity.sourceSpan, input, `entities[${index}].sourceSpan`);
    const resolution = record(entity.resolution, `entities[${index}].resolution`);
    if (!["EXISTING", "NEW", "AMBIGUOUS", "UNRESOLVED"].includes(String(resolution.status))) fail(`entities[${index}].resolution.status is invalid.`);
    if (resolution.status === "EXISTING") {
      const entityId = nonEmptyString(resolution.entityId, `entities[${index}].resolution.entityId`);
      if (!input.isEntityInScope(entityId)) fail(`entities[${index}] resolves outside the bound scope.`);
    } else if (resolution.status === "NEW") {
      nonEmptyString(resolution.proposedName, `entities[${index}].resolution.proposedName`);
    } else if (resolution.status === "AMBIGUOUS") {
      if (!Array.isArray(resolution.candidates) || resolution.candidates.length === 0) fail(`entities[${index}].resolution.candidates cannot be empty.`);
      for (const [candidateIndex, candidate] of resolution.candidates.entries()) {
        const c = record(candidate, `entities[${index}].resolution.candidates[${candidateIndex}]`);
        nonEmptyString(c.entityId, `entities[${index}].resolution.candidates[${candidateIndex}].entityId`);
        nonEmptyString(c.displayName, `entities[${index}].resolution.candidates[${candidateIndex}].displayName`);
      }
    }
  }

  const candidateIds = entityCandidateIds;
  const propositionIds = new Set<string>();
  if (root.propositions !== undefined) {
    if (!Array.isArray(root.propositions)) fail("interpretation.propositions must be an array.");
    for (const [index, raw] of (root.propositions as unknown[]).entries()) {
      const proposition = record(raw, `propositions[${index}]`);
      const propositionId = nonEmptyString(proposition.propositionId, `propositions[${index}].propositionId`);
      if (propositionIds.has(propositionId)) fail(`duplicate propositionId '${propositionId}'.`);
      propositionIds.add(propositionId);
      validateEntityRef(proposition.subject, candidateIds, input, `propositions[${index}].subject`);
      nonEmptyString(proposition.predicateId, `propositions[${index}].predicateId`);
      validateObjectRef(proposition.object, candidateIds, input, `propositions[${index}].object`);
      nonEmptyString(proposition.canonicalText, `propositions[${index}].canonicalText`);
    }
  }

  const claimIds = new Set<string>();
  for (const [index, raw] of (root.claims as unknown[]).entries()) {
    const claim = record(raw, `claims[${index}]`);
    const id = nonEmptyString(claim.id, `claims[${index}].id`);
    if (claimIds.has(id)) fail(`duplicate claim id '${id}'.`);
    claimIds.add(id);
    validateEntityRef(claim.subjectEntityRef, candidateIds, input, `claims[${index}].subjectEntityRef`);
    nonEmptyString(claim.rawPredicate, `claims[${index}].rawPredicate`);
    validateObjectRef(claim.object, candidateIds, input, `claims[${index}].object`);
    record(claim.rawQualifiers, `claims[${index}].rawQualifiers`);
    validateAssertion(claim.assertion, `claims[${index}].assertion`);
    validateSourceSpans(claim.sourceSpans, input, `claims[${index}].sourceSpans`);
  }
  const allPropositionIds = new Set([...propositionIds, ...claimIds]);

  const eventIds = new Set<string>();
  for (const [index, raw] of (root.events as unknown[]).entries()) {
    const event = record(raw, `events[${index}]`);
    const eventId = nonEmptyString(event.eventId, `events[${index}].eventId`);
    if (eventIds.has(eventId)) fail(`duplicate eventId '${eventId}'.`);
    eventIds.add(eventId);
    nonEmptyString(event.eventType, `events[${index}].eventType`);
    validateAssertion(event.assertion, `events[${index}].assertion`);
    record(event.temporal, `events[${index}].temporal`);
    if (!Array.isArray(event.participants)) fail(`events[${index}].participants must be an array.`);
    for (const [participantIndex, participant] of event.participants.entries()) {
      const p = record(participant, `events[${index}].participants[${participantIndex}]`);
      if (!participantRoles.has(String(p.role))) fail(`events[${index}].participants[${participantIndex}].role is invalid.`);
      validateEntityRef(p.entityRef, candidateIds, input, `events[${index}].participants[${participantIndex}].entityRef`);
    }
    if (!Array.isArray(event.stateChanges)) fail(`events[${index}].stateChanges must be an array.`);
    for (const [changeIndex, rawChange] of event.stateChanges.entries()) {
      const change = record(rawChange, `events[${index}].stateChanges[${changeIndex}]`);
      validateEntityRef(change.entityRef, candidateIds, input, `events[${index}].stateChanges[${changeIndex}].entityRef`);
      nonEmptyString(change.stateKey, `events[${index}].stateChanges[${changeIndex}].stateKey`);
      nonEmptyString(change.toValue, `events[${index}].stateChanges[${changeIndex}].toValue`);
    }
    validateSourceSpans(event.sourceSpans, input, `events[${index}].sourceSpans`);
  }

  const knowledgeCandidateIds = new Set<string>();
  for (const [index, raw] of (root.knowledgeChanges as unknown[]).entries()) {
    const knowledge = record(raw, `knowledgeChanges[${index}]`);
    const candidateId = nonEmptyString(knowledge.candidateId, `knowledgeChanges[${index}].candidateId`);
    if (knowledgeCandidateIds.has(candidateId)) fail(`duplicate knowledge candidateId '${candidateId}'.`);
    knowledgeCandidateIds.add(candidateId);
    const holder = nonEmptyString(knowledge.characterEntityId, `knowledgeChanges[${index}].characterEntityId`);
    if (!input.isEntityInScope(holder)) fail(`knowledgeChanges[${index}] holder is outside the bound scope.`);
    const propositionId = nonEmptyString(knowledge.propositionId, `knowledgeChanges[${index}].propositionId`);
    if (!allPropositionIds.has(propositionId)) fail(`knowledgeChanges[${index}] references an unknown proposition.`);
    if (!channels.has(knowledge.channel as KnowledgeAcquisition["channel"])) fail(`knowledgeChanges[${index}].channel is invalid.`);
    nonEmptyString(knowledge.fromState, `knowledgeChanges[${index}].fromState`);
    nonEmptyString(knowledge.toState, `knowledgeChanges[${index}].toState`);
    record(knowledge.boundary, `knowledgeChanges[${index}].boundary`);
    validateSourceSpans(knowledge.sourceSpans, input, `knowledgeChanges[${index}].sourceSpans`);
  }

  return root as unknown as SemanticInterpretation;
}
