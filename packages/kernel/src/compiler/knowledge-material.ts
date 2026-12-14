import { computeWorkingTextHash, EPISTEMIC_STATES, type EvidenceAnchor, type HardCanonCandidate, type KnowledgeAuthorDecision, type NarrativeStore, type SemanticInterpretation, type SourceRevision, type ValidationFinding } from "@narrative-os/contracts";
import { canonicalPropositionId, normalizePropositionValue, knowledgeCandidateFingerprint } from "../semantic/proposition-identity.js";

export function compileKnowledgeMaterial(store: NarrativeStore, revision: SourceRevision, analysisRunId: string,
  interpretation: SemanticInterpretation, anchors: EvidenceAnchor[], decisions: KnowledgeAuthorDecision[]) {
  const candidates: HardCanonCandidate[] = [];
  const findings: ValidationFinding[] = [];
  const references: KnowledgeAuthorDecision[] = [];
  const scope = { projectId: revision.projectId, branchId: revision.branchId };
  const activeId = store.getActiveNarrativeRevision(scope)?.activeRevisionId;
  const catalog = store.listChapterCatalog(scope);
  const chapterOrder = (id: string) => catalog.find((item) => item.chapterId === id)?.narrativeOrder;
  const inScope = (id: string) => { const entity = store.getEntity(id); return !!entity && entity.projectId === scope.projectId && entity.branchId === scope.branchId; };
  for (const original of [...interpretation.knowledgeChanges].sort((a, b) => (a.sourceSpans[0]?.startOffset ?? 0) - (b.sourceSpans[0]?.startOffset ?? 0))) {
    const fail = (code: string, message: string) => findings.push({ id: `finding-knowledge-${original.candidateId}`, candidateId: original.candidateId, severity: "REVIEW_REQUIRED", code, message });
    const proposition = interpretation.propositions?.find((item) => item.propositionId === original.propositionId) ?? interpretation.claims.find((item) => item.id === original.propositionId);
    const decision = decisions.filter((item) => item.candidateId === original.candidateId).at(-1);
    if (!decision) { fail("KNOWLEDGE_AUTHOR_DECISION_REQUIRED", "Knowledge candidate requires an individual author decision"); continue; }
    references.push(decision);
    if (decision.actor.kind !== "user" || decision.projectId !== revision.projectId || decision.branchId !== revision.branchId || decision.chapterId !== revision.chapterId ||
      decision.analysisRunId !== analysisRunId || decision.sourceTextHash !== computeWorkingTextHash(revision.content) ||
      decision.interpretationVersion !== `${interpretation.schemaVersion}:${interpretation.recipeVersion}` ||
      decision.candidateFingerprint !== knowledgeCandidateFingerprint(original, proposition)) {
      fail("STALE_KNOWLEDGE_DECISION", "Knowledge decision no longer matches the exact scope, source, interpretation and candidate"); continue;
    }
    if (decision.action === "REJECT") continue;
    if (decision.action !== "CONFIRM") { fail("KNOWLEDGE_DEFERRED", "Author deferred this knowledge candidate; knowledge compilation remains incomplete"); continue; }
    const knowledge = { ...original, ...decision.correction };
    const subject = proposition && ("subject" in proposition ? proposition.subject : proposition.subjectEntityRef);
    const subjectId = subject?.kind === "ENTITY" ? subject.entityId : interpretation.entities.find((item) => item.candidateId === subject?.candidateId)?.resolution;
    const resolvedSubjectId = typeof subjectId === "string" ? subjectId : subjectId?.status === "EXISTING" ? subjectId.entityId : undefined;
    const predicateId = proposition && ("predicateId" in proposition ? proposition.predicateId : proposition.canonicalization?.predicateId);
    if (!proposition || !resolvedSubjectId || !predicateId || !inScope(resolvedSubjectId) || !inScope(knowledge.characterEntityId) ||
      (proposition.object.kind === "ENTITY" && !inScope(proposition.object.entityId)) || (knowledge.informerEntityId && !inScope(knowledge.informerEntityId))) {
      fail("KNOWLEDGE_IDENTITY_UNRESOLVED", "Knowledge proposition, holder and informer must resolve to entities in this scope"); continue;
    }
    const boundary = knowledge.boundary;
    const currentOrder = chapterOrder(revision.chapterId);
    const effectiveOrder = boundary.chapterId ? chapterOrder(boundary.chapterId) : undefined;
    if ((boundary.kind !== "START_OF_STORY" && boundary.kind !== "CHAPTER" && boundary.kind !== "CHAPTER_ORDER") ||
      (boundary.kind === "START_OF_STORY" && knowledge.channel !== "AUTHOR_INITIAL_STATE") ||
      (boundary.kind !== "START_OF_STORY" && (!boundary.chapterId || (boundary.chapterId !== revision.chapterId && (effectiveOrder === undefined || currentOrder === undefined || effectiveOrder > currentOrder)))) ||
      (boundary.orderKey !== undefined && (!Number.isFinite(boundary.orderKey) || boundary.orderKey < 0))) {
      fail("KNOWLEDGE_BOUNDARY_INVALID", "Knowledge requires an explicit non-future effective narrative boundary"); continue;
    }
    if (!EPISTEMIC_STATES.includes(knowledge.fromState) || !EPISTEMIC_STATES.includes(knowledge.toState) ||
      !["DIRECT_OBSERVATION", "TOLD_BY", "READ", "INFERRED", "MEMORY", "AUTHOR_INITIAL_STATE", "OTHER"].includes(knowledge.channel)) {
      fail("KNOWLEDGE_STATE_INVALID", "Invalid knowledge state or acquisition channel"); continue;
    }
    const evidence = knowledge.sourceSpans.map((span) => {
      if (span.contentHash !== computeWorkingTextHash(revision.content) || span.quotedText !== revision.content.slice(span.startOffset, span.endOffset) || span.quoteHash !== computeWorkingTextHash(span.quotedText)) return undefined;
      return anchors.find((anchor) => anchor.startOffset <= span.startOffset && anchor.endOffset >= span.endOffset);
    });
    if (!evidence.length || evidence.some((item) => !item)) { fail("KNOWLEDGE_EVIDENCE_INVALID", "Knowledge evidence must match the exact accepted Source text"); continue; }
    let propositionId: string;
    try { propositionId = canonicalPropositionId({ ...scope, subjectEntityId: resolvedSubjectId, predicateId, object: proposition.object }); }
    catch { fail("KNOWLEDGE_PREDICATE_UNRESOLVED", "Knowledge requires a registered canonical predicate"); continue; }
    const priorEvents = activeId ? store.listEffectiveCanonEvents(scope, activeId, boundary).filter(event => {
      // A replacement Source is evaluated against history without the Source it
      // replaces. Activation still requires the existing explicit retcon gate.
      const source = event.sourceRevisionId ? store.getSourceRevision(event.sourceRevisionId) : null;
      return !source || source.chapterId !== revision.chapterId || source.id === revision.id;
    }) : [];
    const previous = [...priorEvents.map((event) => event.payload), ...candidates.filter(item => {
        const effective = item.payload.effectiveBoundary as typeof boundary;
        const earlier = effective.kind === "START_OF_STORY" ? 0 : chapterOrder(effective.chapterId ?? "");
        const target = boundary.kind === "START_OF_STORY" ? 0 : effectiveOrder ?? currentOrder;
        return earlier !== undefined && target !== undefined && (earlier < target || (earlier === target && (effective.orderKey ?? 0) <= (boundary.orderKey ?? Number.MAX_SAFE_INTEGER)));
      }).map((item) => item.payload)]
      .filter((payload) => payload.characterEntityId === knowledge.characterEntityId && payload.propositionId === propositionId).at(-1);
    if ((previous?.epistemicState ?? "UNKNOWN") !== knowledge.fromState) { fail("KNOWLEDGE_FROM_STATE_MISMATCH", "Knowledge fromState disagrees with effective Canon history"); continue; }
    const span = knowledge.sourceSpans[0]!;
    const payload = {
      materialVersion: 3, characterEntityId: knowledge.characterEntityId, propositionId,
      proposition: { subjectEntityId: resolvedSubjectId, predicateId, object: proposition.object.kind === "VALUE" ? { kind: "VALUE", value: normalizePropositionValue(proposition.object.value) } : proposition.object,
        canonicalText: "canonicalText" in proposition ? proposition.canonicalText : `${resolvedSubjectId} ${predicateId} ${JSON.stringify(proposition.object)}` },
      localPropositionId: original.propositionId, candidateId: original.candidateId,
      fromState: knowledge.fromState, epistemicState: knowledge.toState, channel: knowledge.channel,
      ...(knowledge.informerEntityId ? { informerEntityId: knowledge.informerEntityId } : {}),
      ...(knowledge.sourceEventId ? { sourceEventId: knowledge.sourceEventId } : {}),
      effectiveBoundary: boundary, disclosureSourceRevisionId: revision.id, sourceInterpretationId: analysisRunId,
      authorDecisionId: decision.id, authorDecision: decision, evidenceAnchorIds: evidence.map((item) => item!.id), evidenceSpans: knowledge.sourceSpans
    };
    candidates.push({ id: `confirmed-knowledge-${original.candidateId}`, eventType: "CharacterKnowledgeChanged", payload,
      authorityBasis: "AUTHOR_DECISION", evidenceAnchorId: evidence[0]!.id, sourceRange: { startOffset: span.startOffset, endOffset: span.endOffset }, confidence: 1 });
  }
  return { candidates, findings, references };
}
