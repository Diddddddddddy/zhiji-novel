import { computeWorkingTextHash, BUILT_IN_PREDICATES } from "@narrative-os/contracts";
import type {
  NarrativeReadStore,
  ProjectBranch,
  SemanticEntityRef,
  SemanticInterpretation,
  SemanticObjectRef,
  SemanticSourceSpan,
  StructuredSourceChunk
} from "@narrative-os/contracts";
import { validateSemanticInterpretation } from "@narrative-os/contracts";
import type { ModelProvider, ModelMessage } from "../adapter/mock-model-provider.js";

export const MODEL_EXTRACTION_SCHEMA_VERSION = "semantic-ir-v1";
export const MODEL_EXTRACTION_RECIPE_VERSION = "model-extractor-v6";

export interface SemanticExtractionInput {
  readonly signal?: AbortSignal | undefined;
  readonly scope: ProjectBranch;
  readonly sourceId: string;
  readonly chapterId: string;
  readonly content: string;
  readonly contentHash: string;
  readonly readStore: NarrativeReadStore;
  readonly sourceChunks?: readonly StructuredSourceChunk[];
}

function parseJson(content: string): unknown {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1] ?? content;
  try {
    return JSON.parse(fenced);
  } catch {
    throw new Error("SEMANTIC_MODEL_INVALID_JSON: FULL chapter audit requires a JSON semantic interpretation.");
  }
}

function normalizeSourceSpan(value: unknown, input: SemanticExtractionInput): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const objectValue = value as Record<string, unknown>;
    const hasDirectSpanField = ["sourceKind", "sourceId", "contentHash", "startOffset", "endOffset", "quotedText", "quoteHash"].some((key) => key in objectValue);
    if (!hasDirectSpanField && "sourceSpan" in objectValue) {
      return normalizeSourceSpan(objectValue.sourceSpan, input);
    }
  }
  const quotedText = typeof value === "string"
    ? value
    : value && typeof value === "object" && typeof (value as Record<string, unknown>).quotedText === "string"
      ? (value as Record<string, unknown>).quotedText as string
      : value && typeof value === "object" && typeof (value as Record<string, unknown>).quote === "string"
        ? (value as Record<string, unknown>).quote as string
        : value && typeof value === "object" && typeof (value as Record<string, unknown>).text === "string"
          ? (value as Record<string, unknown>).text as string
      : undefined;
  if (!quotedText) return value;

  const original = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const providedStart = original.startOffset ?? original.start;
  const providedEnd = original.endOffset ?? original.end;
  let startOffset: number;
  let endOffset: number;
  if (providedStart !== undefined || providedEnd !== undefined) {
    startOffset = Number(providedStart);
    endOffset = Number(providedEnd);
    if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || startOffset < 0 || endOffset <= startOffset ||
      input.content.slice(startOffset, endOffset) !== quotedText) {
      throw new Error("SEMANTIC_MODEL_INVALID_EVIDENCE: provided offsets do not match the exact quoted source slice.");
    }
  } else {
    startOffset = input.content.indexOf(quotedText);
    if (startOffset < 0) throw new Error("SEMANTIC_MODEL_INVALID_EVIDENCE: quoted span is not an exact source slice.");
    if (startOffset !== input.content.lastIndexOf(quotedText)) {
      throw new Error("SEMANTIC_MODEL_INVALID_EVIDENCE: quoted span is ambiguous; omit the candidate rather than guessing offsets.");
    }
    endOffset = startOffset + quotedText.length;
  }
  return {
    ...original,
    sourceKind: original.sourceKind ?? "WORKING_CONTEXT",
    sourceId: original.sourceId ?? input.sourceId,
    contentHash: original.contentHash ?? input.contentHash,
    startOffset,
    endOffset,
    quotedText,
    quoteHash: computeWorkingTextHash(quotedText)
  };
}

function normalizeInterpretationSpans(
  interpretation: Partial<SemanticInterpretation>,
  input: SemanticExtractionInput
): Partial<SemanticInterpretation> {
  return {
    ...interpretation,
    entities: interpretation.entities?.map((entity) => ({
      ...entity,
      sourceSpan: normalizeSourceSpan(entity.sourceSpan, input)
    })),
    claims: interpretation.claims?.map((claim) => ({
      ...claim,
      sourceSpans: claim.sourceSpans?.map((span) => normalizeSourceSpan(span, input)) as SemanticSourceSpan[]
    })),
    events: interpretation.events?.map((event) => ({
      ...event,
      sourceSpans: event.sourceSpans?.map((span) => normalizeSourceSpan(span, input)) as SemanticSourceSpan[]
    })),
    knowledgeChanges: interpretation.knowledgeChanges?.map((knowledge) => ({
      ...knowledge,
      sourceSpans: knowledge.sourceSpans?.map((span) => normalizeSourceSpan(span, input)) as SemanticSourceSpan[],
      candidateId: knowledge.candidateId ?? `knowledge-${computeWorkingTextHash(`${knowledge.propositionId}:${JSON.stringify(knowledge.sourceSpans?.[0] ?? "")}`)}`
    }))
  } as unknown as Partial<SemanticInterpretation>;
}

function validateSpan(value: unknown, input: SemanticExtractionInput, label = "sourceSpan"): asserts value is SemanticSourceSpan {
  if (!value || typeof value !== "object") {
    const received = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
    throw new Error(`SEMANTIC_MODEL_INVALID_EVIDENCE: ${label} must be an object (received ${received}).`);
  }
  const span = value as Record<string, unknown>;
  const start = Number(span.startOffset);
  const end = Number(span.endOffset);
  if (span.sourceKind !== "WORKING_CONTEXT" || span.sourceId !== input.sourceId || span.contentHash !== input.contentHash || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > input.content.length) {
    throw new Error("SEMANTIC_MODEL_INVALID_EVIDENCE: source span is outside the bound Working Context.");
  }
  if (span.quotedText !== input.content.slice(start, end) || typeof span.quoteHash !== "string" || span.quoteHash.length === 0) {
    throw new Error("SEMANTIC_MODEL_INVALID_EVIDENCE: quotedText must equal the exact source slice and include quoteHash.");
  }
}

function validateEntityRef(ref: unknown, entityCandidateIds: ReadonlySet<string>, input: SemanticExtractionInput): void {
  if (!ref || typeof ref !== "object") throw new Error("SEMANTIC_MODEL_INVALID_REFERENCE: entity reference is missing.");
  const value = ref as Record<string, unknown>;
  if (value.kind === "ENTITY") {
    if (typeof value.entityId !== "string") throw new Error("SEMANTIC_MODEL_INVALID_REFERENCE: entityId is missing.");
    const entity = input.readStore.getEntity(value.entityId);
    if (!entity || entity.projectId !== input.scope.projectId || entity.branchId !== input.scope.branchId) {
      throw new Error("SEMANTIC_MODEL_CROSS_SCOPE_REFERENCE: model output referenced an entity outside the bound scope.");
    }
    return;
  }
  if (value.kind === "MENTION" && typeof value.candidateId === "string" && entityCandidateIds.has(value.candidateId) && typeof value.text === "string") return;
  throw new Error("SEMANTIC_MODEL_INVALID_REFERENCE: only bound ENTITY or local MENTION references are allowed.");
}

function validateObjectRef(ref: unknown, entityCandidateIds: ReadonlySet<string>, input: SemanticExtractionInput): void {
  if (!ref || typeof ref !== "object") throw new Error("SEMANTIC_MODEL_INVALID_REFERENCE: object reference is missing.");
  const value = ref as Record<string, unknown>;
  if (value.kind === "VALUE" && typeof value.value === "string") return;
  validateEntityRef(ref, entityCandidateIds, input);
}

/** Preserve complete primary evidence when the model splits an episode into quotes.
 * Called only after every span and reference has passed the contract validator.
 * Never bridge an unquoted word or change the source identity / heading context.
 */
/** Knowledge review needs the local previous state and acquisition context.
 * Keep model-selected quotes as the starting point; add only their exact source
 * paragraph when bounded to 2,000 characters. No semantic fields are inferred.
 */
export function contextualizeKnowledgeEvidence(spans: readonly SemanticSourceSpan[], content: string): readonly SemanticSourceSpan[] {
  return coalesceEvidence(spans.map(span => {
    const startOffset = content.lastIndexOf("\n", span.startOffset - 1) + 1;
    const nextBreak = content.indexOf("\n", span.endOffset);
    const endOffset = nextBreak < 0 ? content.length : nextBreak;
    if (endOffset - startOffset > 2000 || content.slice(startOffset, endOffset).trimStart().startsWith("#")) return span;
    const quotedText = content.slice(startOffset, endOffset);
    return { ...span, startOffset, endOffset, quotedText, quoteHash: computeWorkingTextHash(quotedText) };
  }), content);
}

function coalesceEvidence(spans: readonly SemanticSourceSpan[], content: string): readonly SemanticSourceSpan[] {
  const groups: { span: SemanticSourceSpan; firstIndex: number }[] = [];
  const ordered = spans.map((span, index) => ({ span, index })).sort((a, b) => a.span.startOffset - b.span.startOffset);
  for (const { span, index } of ordered) {
    const previous = groups.at(-1);
    if (previous && previous.span.sourceId === span.sourceId && previous.span.sourceKind === span.sourceKind &&
        previous.span.contentHash === span.contentHash && JSON.stringify(previous.span.headingPath) === JSON.stringify(span.headingPath) &&
        (span.startOffset <= previous.span.endOffset || /^[\p{P}\s]*$/u.test(content.slice(previous.span.endOffset, span.startOffset)))) {
      const endOffset = Math.max(previous.span.endOffset, span.endOffset);
      const quotedText = content.slice(previous.span.startOffset, endOffset);
      previous.span = { ...previous.span, endOffset, quotedText, quoteHash: computeWorkingTextHash(quotedText) };
      previous.firstIndex = Math.min(previous.firstIndex, index);
    } else {
      groups.push({ span, firstIndex: index });
    }
  }
  return groups.sort((a, b) => a.firstIndex - b.firstIndex).map((group) => group.span);
}

export class SemanticExtractionProvider {
  readonly #provider: ModelProvider;

  constructor(provider: ModelProvider) {
    this.#provider = provider;
  }

  async extract(input: SemanticExtractionInput): Promise<SemanticInterpretation> {
    const availableEntities = (typeof input.readStore?.listEntities === "function" ? input.readStore.listEntities(input.scope) : []).map((e) => ({
      entityId: e.id,
      displayName: e.displayName,
      type: e.type,
      aliases: e.aliases.map((a) => a.alias)
    }));

    const hasSourceChunks = Array.isArray(input.sourceChunks) && input.sourceChunks.length > 0;
    const messages: ModelMessage[] = [{
      role: "user",
      content: JSON.stringify({
        task: "Extract a semantic interpretation of this chapter. Do not decide Canon truth, do not use Plan text, and preserve negation, hypothetical, quoted, remembered and rumored contexts.",
        sourceId: input.sourceId,
        chapterId: input.chapterId,
        availableEntities,
        availableChapters: typeof input.readStore.listChapterCatalog === "function" ? input.readStore.listChapterCatalog(input.scope).map(({ chapterId, narrativeOrder }) => ({ chapterId, narrativeOrder })) : [],
        predicateRegistry: BUILT_IN_PREDICATES.map(({ id, labels, qualifierKeys }) => ({ id, labels, qualifierKeys })),
        ...(hasSourceChunks
          ? {
              sourceChunks: input.sourceChunks!.map((chunk) => ({
                chunkId: chunk.chunkId,
                ...(chunk.headingPath.length > 0 ? { headingPath: chunk.headingPath } : {}),
                text: chunk.text
              }))
            }
          : { content: input.content }),
        output: {
          entities: "SemanticEntityCandidate[] with {candidateId,mentionText,proposedType,sourceSpan,resolution}; proposedType is exactly Character|Location|Item|Faction|Organization|Secret|Event|Custom; resolution is exactly one complete object: {status:EXISTING,entityId:<available ID>}, {status:NEW,proposedName:<nonempty source name>}, {status:AMBIGUOUS,candidates:[{entityId:<available ID>,displayName:<name>},...]}, or {status:UNRESOLVED}. AMBIGUOUS needs at least one candidate. Never omit the status-specific fields. sourceSpan is {quotedText:<exact source quote>}, without offsets",
          claims: "OpenClaimCandidate[]; each sourceSpans item has the same sourceSpan object shape",
          events: "NarrativeEventFrame[]; temporal is always an object: {} or {explicitTimeText:<source time text>,narrativeBoundary?:<boundary>}, never a string/null. Use the main source event verb for eventType, not an invented label. Each sourceSpans item has the same sourceSpan object shape; participants and stateChanges are arrays",
          knowledgeChanges: "KnowledgeAcquisition[]; each item has {candidateId,characterEntityId,propositionId,fromState,toState,channel,boundary,sourceSpans,informerEntityId?,sourceEventId?}; fromState and toState are exactly UNKNOWN|SUSPECTS|BELIEVES|KNOWS|MISUNDERSTANDS; channel is exactly DIRECT_OBSERVATION|TOLD_BY|READ|INFERRED|MEMORY|AUTHOR_INITIAL_STATE|OTHER; TOLD_BY includes informerEntityId when the source identifies a bound informer. boundary is {kind:START_OF_STORY|PLAN_HEAD|CHAPTER|CHAPTER_ORDER|LATEST_CANON|REVISION,chapterId?,orderKey?,revisionId?}; propositionId must match a declared proposition or claim; each sourceSpans item has the same sourceSpan object shape",
          propositions: "NarrativeProposition[]; each item has {propositionId,subject,predicateId,object,canonicalText}; subject is {kind:ENTITY,entityId:<bound ID>} or {kind:MENTION,candidateId:<entity candidate ID>,text:<mention>}; object is ONLY {kind:ENTITY,entityId:<bound existing ID>} or {kind:VALUE,value:<literal source label/value>}, never an unresolved MENTION",
          coverage: "FULL|PARTIAL",
          schemaVersion: "semantic-ir-v1",
          recipeVersion: MODEL_EXTRACTION_RECIPE_VERSION
        }
      })
    }];
    const systemPrompt = `You are Narrative OS semantic extraction. Return one JSON object only, with no Markdown and no commentary. The top-level object has exactly these arrays and fields: entities, claims, events, knowledgeChanges, propositions, coverage, schemaVersion, recipeVersion. Every source span is a JSON OBJECT, never a string, number, null, or shorthand. Its exact shape is {"quotedText":"<exact contiguous source slice>"}; do not emit startOffset, endOffset, start, end, or guessed numeric positions. The Runtime binds sourceKind, sourceId, contentHash and quoteHash, and resolves a quote only when that exact contiguous text occurs exactly once in the bound source. If the quote repeats, omit the candidate rather than guessing a location. If you cannot prove a span, omit that candidate; if nothing is supported, return empty arrays and coverage PARTIAL. A valid claim has {id,subjectEntityRef,rawPredicate,object,rawQualifiers,assertion,sourceSpans}; rawQualifiers is always a JSON object/map, including {} when there are no qualifiers; never use null, a string, or an array. A valid event has {eventId,eventType,assertion,temporal,participants,stateChanges,sourceSpans}; each participant is {entityRef:<entity reference>,role:ACTOR|PATIENT|EXPERIENCER|RECIPIENT|LOCATION|INSTRUMENT|OBJECT|SOURCE|DESTINATION|OTHER}; each state change is {entityRef:<entity reference>,stateKey,fromValue?,toValue}; a valid knowledge item has {candidateId,characterEntityId,propositionId,fromState,toState,channel,boundary,sourceSpans}; a valid proposition has {propositionId,subject,predicateId,object,canonicalText}. An assertion has polarity POSITIVE|NEGATED, modality ASSERTED|HYPOTHETICAL|CONDITIONAL|DESIRED|PLANNED|DREAMED|REMEMBERED|QUOTED|RUMORED|LIED|UNCERTAIN, narrativeLayer CURRENT_SCENE|FLASHBACK|DREAM|STORY_WITHIN_STORY|AUTHOR_PLAN, and certainty EXPLICIT|STRONG_IMPLICATION|WEAK_INFERENCE. A claim or event entity reference is either {kind:ENTITY,entityId:<bound existing ID>} or {kind:MENTION,candidateId:<one entity candidate ID>,text:<mention>}; an object is either that entity reference or {kind:VALUE,value:<string>}. Do not emit string shorthand for entityRef, omit an event participant/state change whose entity cannot be referenced, and include arrays even when empty. sourceSpans must contain only the exact span objects above. Empty arrays are valid and preferred over invented or incomplete candidates. Use existing entity IDs only when they are in the bound scope; otherwise use local candidate mentions. A semantic interpretation is Analysis/Candidate, never Canon. Each entity mention gets one unique candidateId; candidateIds are globally unique within this response and must never be reused for a second entity. Every knowledge transition also gets a unique candidateId. All MENTION references must point to one of those exact entity candidateIds. If the same text occurs twice, create separate candidateIds or resolve both mentions to the same existing ENTITY; never duplicate a candidateId.`;
    const schemaSupplement = [
      "Entity proposedType must be exactly Character|Location|Item|Faction|Organization|Secret|Event|Custom.",
      "Every claim rawQualifiers value must be a JSON object/map; use {} when it has no qualifiers, never null/string/array.",
      "Proposition subject is {kind:ENTITY,entityId:<bound ID>} or {kind:MENTION,candidateId:<declared entity candidate ID>,text:<mention>}; object is one of those reference shapes or {kind:VALUE,value:<string>}.",
      "Knowledge fromState and toState are exactly UNKNOWN|SUSPECTS|BELIEVES|KNOWS|MISUNDERSTANDS; channel is exactly DIRECT_OBSERVATION|TOLD_BY|READ|INFERRED|MEMORY|AUTHOR_INITIAL_STATE|OTHER; boundary.kind is exactly START_OF_STORY|PLAN_HEAD|CHAPTER|CHAPTER_ORDER|LATEST_CANON|REVISION; propositionId must match a declared proposition or claim."
    ].join(" ");
    const semanticRules = [
      "The predicateRegistry in the input is the supported vocabulary. For a known relation, proposition.predicateId MUST be the exact registry ID, including its dot and case. Never invent located_at, LOCATED_AT, owns or another substitute for an existing ID. rawPredicate preserves the base relation verb/label: put negation and future/rumor/dream markers in assertion, not into a new predicate label.",
      "For known predicates, rawQualifiers uses only that definition's qualifierKeys for explicit relation attributes. Use authorityMode:NOMINAL for nominal management and controlMode:DE_FACTO for actual control. Do not duplicate assertion metadata using ad-hoc keys such as dreamContext, reportative, planMarker or 名义. Retain open semantics for genuinely unknown predicates; do not force a registry match.",
      "An ENTITY reference MUST contain entityId copied from availableEntities, never candidateId or a display name. All entity resolution variants need their status-specific fields on the FIRST response. For an object with no bound Entity ID, use {kind:VALUE,value:<exact source name or value>}; do not invent a stable entity ID. Do not resolve ambiguous same-name persons by guessing.",
      "Evidence must support the whole assertion, not merely contain a matching entity name. Quote complete factual sentences with their punctuation, including negation, modality and narrative context. For knowledge, cover the proposition, holder, new state and acquisition channel; old UNKNOWN alone is not evidence of learning. Prefer the complete acquisition episode in the current paragraph, including adjacent explicit previous-state sentences. If prior-state evidence is in another paragraph/chapter, cite it separately and put the current acquisition episode first. Exclude headings that contain no evidence. Multiple sourceSpans together may support one transition; retain the channel and informer evidence, not only the target-state phrase.",
      "Do not equate world truth, author knowledge and character knowledge. Preserve explicit suspicion/belief/error instead of upgrading it to KNOWS. Do not infer a transition from no history, from a bare narrator fact, or from a person's absence. AUTHOR_PLAN/PLAN_HEAD remains future planning, not current Canon. TOLD_BY should preserve the named bound informerEntityId; sourceEventId, if present, must name an event in this response. Use the supplied chapterId for a current-scene CHAPTER boundary. If the source explicitly dates a flashback acquisition to an earlier chapter, use its exact chapterId from availableChapters as the effective boundary, not the current disclosure chapter. Never infer chapter order by sorting IDs. For AUTHOR_INITIAL_STATE use exactly {kind:START_OF_STORY}, without current chapterId. Preserve multiple same-chapter transitions in source acquisition order.",
      "A proposition object is a resolved ENTITY or a literal VALUE. For an unregistered place or literal identity label, use VALUE with the exact source label; do not fabricate an ENTITY ID or put an unresolved MENTION into proposition.object. If a subject resolves to a supplied existing entity, use that ENTITY rather than a redundant local mention. When a complete acquisition episode and its explicit previous state fit in one paragraph, cite that complete paragraph once, preserving context; for separate paragraphs cite the necessary paragraphs separately. Do not remove a negation or prior-state sentence to shorten the evidence.",
      "Event temporal is always a JSON object ({} is valid). Extract only supported changes or occurrences; a static location statement does not require an extra invented movement event. Before replying, check references, registry IDs, qualifier keys, all required union fields, complete evidence and all required arrays and metadata. Omit unsupported candidates and mark PARTIAL rather than fabricate evidence."
    ].join("\n");
    let lastError: unknown;
    // Model JSON is never trusted as-is. One bounded repair attempt handles common
    // formatting drift while keeping the final contract/evidence checks fail-closed.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        input.signal?.throwIfAborted();
        const response = await this.#provider.generate(`${systemPrompt}\n\n${schemaSupplement}\n\n${semanticRules}\nSchema version must be ${MODEL_EXTRACTION_SCHEMA_VERSION}; recipe version is ${MODEL_EXTRACTION_RECIPE_VERSION}.`, messages, [], input.signal, { type: "json_object" });
        input.signal?.throwIfAborted();
        const parsed = parseJson(response.message.content);
        const parsedInterpretation = (parsed && typeof parsed === "object" && "interpretation" in parsed ? (parsed as { interpretation: unknown }).interpretation : parsed) as Partial<SemanticInterpretation> | null;
        if (!parsedInterpretation || !Array.isArray(parsedInterpretation.entities) || !Array.isArray(parsedInterpretation.claims) || !Array.isArray(parsedInterpretation.events) || !Array.isArray(parsedInterpretation.knowledgeChanges) || (parsedInterpretation.coverage !== "FULL" && parsedInterpretation.coverage !== "PARTIAL") || typeof parsedInterpretation.schemaVersion !== "string" || typeof parsedInterpretation.recipeVersion !== "string") {
          throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: FULL chapter audit output does not satisfy SemanticInterpretation.");
        }
        if (parsedInterpretation.schemaVersion !== MODEL_EXTRACTION_SCHEMA_VERSION) {
          throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: unsupported schema version.");
        }
        if (!Array.isArray(parsedInterpretation.propositions) || parsedInterpretation.propositions.length === 0) {
          (parsedInterpretation as any).propositions = (parsedInterpretation.claims ?? []).map((claim: any) => ({
            propositionId: claim.id,
            subject: claim.subjectEntityRef,
            predicateId: claim.canonicalization?.predicateId ?? "narrative.proposition",
            object: claim.object,
            canonicalText: `${claim.rawPredicate ?? "relation"}`
          }));
        }
        const interpretation = normalizeInterpretationSpans({ ...parsedInterpretation, recipeVersion: MODEL_EXTRACTION_RECIPE_VERSION }, input) as SemanticInterpretation;

        const entityCandidateIds = new Set<string>();
        for (const entity of interpretation.entities) {
          if (!entity || typeof entity.candidateId !== "string" || entityCandidateIds.has(entity.candidateId)) throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: entity candidate IDs must be unique.");
          entityCandidateIds.add(entity.candidateId);
          validateSpan(entity.sourceSpan, input, "entity.sourceSpan");
          if (!entity.resolution || !["EXISTING", "NEW", "AMBIGUOUS", "UNRESOLVED"].includes(entity.resolution.status)) throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: invalid entity resolution status.");
          if (entity.resolution.status === "EXISTING") validateEntityRef({ kind: "ENTITY", entityId: entity.resolution.entityId }, entityCandidateIds, input);
        }
        for (const claim of interpretation.claims) {
          if (!claim || typeof claim.id !== "string" || !claim.assertion || !Array.isArray(claim.sourceSpans)) throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: invalid claim candidate.");
          claim.sourceSpans.forEach((span: unknown, index: number) => validateSpan(span, input, `claim.sourceSpans[${index}]`));
          validateEntityRef(claim.subjectEntityRef, entityCandidateIds, input);
          validateObjectRef(claim.object, entityCandidateIds, input);
        }
        for (const event of interpretation.events) {
          if (!event || typeof event.eventId !== "string" || !event.assertion || !Array.isArray(event.sourceSpans) || !Array.isArray(event.participants) || !Array.isArray(event.stateChanges)) throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: invalid event frame.");
          event.sourceSpans.forEach((span: unknown, index: number) => validateSpan(span, input, `event.sourceSpans[${index}]`));
          event.participants.forEach((participant: any) => validateEntityRef(participant.entityRef, entityCandidateIds, input));
          event.stateChanges.forEach((change: any) => validateEntityRef(change.entityRef, entityCandidateIds, input));
        }
        for (const [index, rawKnowledge] of interpretation.knowledgeChanges.entries()) {
          if (!rawKnowledge || typeof rawKnowledge !== "object" || Array.isArray(rawKnowledge)) {
            throw new Error(`SEMANTIC_MODEL_SCHEMA_INVALID: knowledgeChanges[${index}] must be an object.`);
          }
          const knowledge = rawKnowledge as unknown as Record<string, unknown>;
          const missingFields = [
            "candidateId",
            "characterEntityId",
            "propositionId",
            "sourceSpans"
          ].filter((field) => field === "sourceSpans"
            ? !Array.isArray(knowledge[field])
            : typeof knowledge[field] !== "string");
          if (missingFields.length > 0) {
            throw new Error(`SEMANTIC_MODEL_SCHEMA_INVALID: knowledgeChanges[${index}] is missing required fields: ${missingFields.join(", ")}.`);
          }
          validateEntityRef({ kind: "ENTITY", entityId: knowledge.characterEntityId as string }, entityCandidateIds, input);
          if (knowledge.informerEntityId !== undefined) {
            validateEntityRef({ kind: "ENTITY", entityId: knowledge.informerEntityId as string }, entityCandidateIds, input);
          }
          (knowledge.sourceSpans as unknown[]).forEach((span: unknown, spanIndex: number) => validateSpan(span, input, `knowledgeChanges[${index}].sourceSpans[${spanIndex}]`));
        }
        for (const proposition of interpretation.propositions ?? []) {
          if (proposition.object.kind !== "ENTITY" && proposition.object.kind !== "VALUE") {
            throw new Error("SEMANTIC_MODEL_SCHEMA_INVALID: proposition.object must be a bound ENTITY or literal VALUE, not an unresolved MENTION.");
          }
          validateObjectRef(proposition.object, entityCandidateIds, input);
        }
        validateSemanticInterpretation(interpretation, {
          sourceId: input.sourceId,
          content: input.content,
          contentHash: input.contentHash,
          sourceKind: "WORKING_CONTEXT",
          isEntityInScope: (entityId) => {
            const entity = input.readStore.getEntity(entityId);
            return Boolean(entity && entity.projectId === input.scope.projectId && entity.branchId === input.scope.branchId);
          }
        });
        input.signal?.throwIfAborted();
        return { ...interpretation,
          claims: interpretation.claims.map((claim) => ({ ...claim, sourceSpans: coalesceEvidence(claim.sourceSpans, input.content) })),
          events: interpretation.events.map((event) => ({ ...event, sourceSpans: coalesceEvidence(event.sourceSpans, input.content) })),
          knowledgeChanges: interpretation.knowledgeChanges.map((knowledge) => ({ ...knowledge,
            sourceSpans: contextualizeKnowledgeEvidence(knowledge.sourceSpans, input.content) })) };
      } catch (error) {
        input.signal?.throwIfAborted();
        lastError = error;
        if (!(error instanceof Error) || !error.message.startsWith("SEMANTIC_MODEL_") || attempt >= 1) throw error;
        messages.push({
          role: "user",
          content: `The previous JSON was rejected by the runtime contract (${error.message}). Regenerate the complete interpretation from the original source. Do not patch or omit required fields. Every claim rawQualifiers must be a JSON object/map; use {} when there are no qualifiers, never null, string, or array. Every entity candidate must have {candidateId,mentionText,proposedType,sourceSpan,resolution}; proposedType must be exactly one of Character, Location, Item, Faction, Organization, Secret, Event, Custom. resolution must use EXISTING with entityId, NEW with proposedName, AMBIGUOUS with a non-empty candidates array, or UNRESOLVED. Every proposition subject must be {kind:ENTITY,entityId:<bound existing ID>} or {kind:MENTION,candidateId:<declared entity candidate ID>,text:<mention>}; every proposition object must use {kind:ENTITY,entityId:<bound existing ID>} or {kind:VALUE,value:<string>}, never MENTION. Never use display text as a reference string. Every source span must be a JSON object with only quotedText containing the exact contiguous source slice; do not provide any offsets or guessed positions. The Runtime derives sourceKind, sourceId, contentHash, quoteHash and accepts the quote only if it occurs exactly once; omit a candidate whose exact quote is ambiguous or unsupported. Each event participant must be {entityRef:<valid entity reference>,role:<allowed role>}; each state change must be {entityRef:<valid entity reference>,stateKey,toValue,fromValue?}. Every knowledgeChanges item must include candidateId, characterEntityId, propositionId, fromState, toState, channel, boundary and sourceSpans. fromState and toState must be one of UNKNOWN, SUSPECTS, BELIEVES, KNOWS, MISUNDERSTANDS; channel must be one of DIRECT_OBSERVATION, TOLD_BY, READ, INFERRED, MEMORY, AUTHOR_INITIAL_STATE, OTHER; boundary.kind must be one of START_OF_STORY, PLAN_HEAD, CHAPTER, CHAPTER_ORDER, LATEST_CANON, REVISION; propositionId must match a declared proposition or claim. characterEntityId must be an exact existing Entity ID in the bound scope; never use display text or a local candidate ID, and omit the knowledge item if no existing character ID can be bound. Never use missing or string-shorthand entity references. Include required arrays. Use a fresh unique candidateId for every entity candidate and update every MENTION reference to the corresponding fresh ID. Return JSON only.`
        });
      }
    }
    throw lastError instanceof Error ? lastError : new Error("SEMANTIC_MODEL_SCHEMA_INVALID: semantic interpretation was rejected.");
  }
}
