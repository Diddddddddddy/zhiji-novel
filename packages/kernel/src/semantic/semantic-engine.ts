import { randomUUID } from "node:crypto";
import { canonicalizePredicateLabel, computeWorkingTextHash, PREDICATE_REGISTRY_VERSION, NarrativeAuthorityError, EPISTEMIC_STATES } from "@narrative-os/contracts";
import type {
  AssertionContext,
  ChapterAuditFinding,
  ChapterAuditReport,
  ChapterAuditRequest,
  EntityResolutionCandidate,
  EpistemicState,
  KnowledgeAcquisition,
  NarrativeProposition,
  NarrativeEventFrame,
  NarrativeReadStore,
  NarrativeStore,
  OpenClaimCandidate,
  PlanAlignment,
  PlanSemanticAtom,
  ProjectBranch,
  SemanticEntityCandidate,
  SemanticEntityRef,
  SemanticInterpretation,
  SemanticInterpretationOverride,
  SemanticObjectRef,
  SemanticSourceSpan
} from "@narrative-os/contracts";
import { PredicateCanonicalizer } from "./predicate-canonicalizer.js";
import { EntityResolver } from "./entity-resolver.js";
import { knowledgeCandidateFingerprint } from "./proposition-identity.js";
import { PlanAlignmentEngine, extractActualSemanticAtoms, typedAtomMatches } from "../chapter-audit/plan-alignment-engine.js";

function hash(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c >> 8), 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function refFor(candidate: SemanticEntityCandidate): SemanticEntityRef {
  return candidate.resolution.status === "EXISTING"
    ? { kind: "ENTITY", entityId: candidate.resolution.entityId }
    : { kind: "MENTION", candidateId: candidate.candidateId, text: candidate.mentionText };
}

function valueRef(value: string): SemanticObjectRef {
  return { kind: "VALUE", value: value.trim() };
}

function objectRefFor(candidate: SemanticEntityCandidate): SemanticObjectRef {
  return candidate.resolution.status === "EXISTING"
    ? { kind: "ENTITY", entityId: candidate.resolution.entityId }
    : { kind: "VALUE", value: candidate.mentionText };
}

export class SemanticEngine {
  readonly #readStore: NarrativeReadStore;
  readonly #overrideStore?: NarrativeStore | undefined;
  readonly #canonicalizer: PredicateCanonicalizer;
  readonly #planAlignmentEngine: PlanAlignmentEngine;
  readonly #entityResolver: EntityResolver;
  readonly #overrides = new Map<string, SemanticInterpretationOverride>();

  #overrideKey(override: Pick<SemanticInterpretationOverride, "projectId" | "branchId" | "sourceContentHash" | "candidateFingerprint">): string {
    return `${override.projectId}:${override.branchId}:${override.sourceContentHash}:${override.candidateFingerprint}`;
  }

  constructor(readStore: NarrativeReadStore, overrideStore?: NarrativeStore) {
    this.#readStore = readStore;
    this.#overrideStore = overrideStore;
    this.#canonicalizer = new PredicateCanonicalizer();
    this.#planAlignmentEngine = new PlanAlignmentEngine(readStore);
    this.#entityResolver = new EntityResolver(readStore);
    for (const override of overrideStore?.listSemanticInterpretationOverrides?.() ?? []) {
      this.#overrides.set(this.#overrideKey(override), override);
    }
  }

  setOverride(override: SemanticInterpretationOverride): void {
    if (!override.projectId || !override.branchId || !override.sourceContentHash || override.sourceSpan.endOffset <= override.sourceSpan.startOffset) {
      throw new Error("INVALID_SEMANTIC_OVERRIDE: scope, content hash, and a non-empty source span are required.");
    }
    if (override.sourceSpan.contentHash !== override.sourceContentHash) {
      throw new Error("INVALID_SEMANTIC_OVERRIDE: source span hash must match override content hash.");
    }
    this.#overrides.set(this.#overrideKey(override), override);
    this.#overrideStore?.saveSemanticInterpretationOverride?.(override);
  }

  /**
   * Carry an author correction from an exact Working Context text hash onto
   * the immutable SourceRevision created from that same text. The correction
   * is copied with a new identity and source span; the original draft-bound
   * record remains auditable and is never rewritten.
   */
  rebindOverridesToSourceRevision(scope: ProjectBranch, fromContentHash: string, sourceContentHash: string, sourceRevisionId: string): readonly SemanticInterpretationOverride[] {
    if (!fromContentHash || !sourceContentHash || fromContentHash === sourceContentHash) return [];
    const rebound: SemanticInterpretationOverride[] = [];
    for (const override of this.#overrides.values()) {
      if (override.projectId !== scope.projectId || override.branchId !== scope.branchId || override.sourceContentHash !== fromContentHash) continue;
      const copy: SemanticInterpretationOverride = {
        ...override,
        overrideId: randomUUID(),
        sourceRevisionId,
        sourceContentHash,
        sourceSpan: {
          ...override.sourceSpan,
          sourceKind: "SOURCE_REVISION",
          sourceId: sourceRevisionId,
          sourceRevisionId,
          contentHash: sourceContentHash
        },
        createdAt: Date.now()
      };
      this.setOverride(copy);
      rebound.push(copy);
    }
    return rebound;
  }

  listOverrides(sourceContentHash?: string): readonly SemanticInterpretationOverride[] {
    return [...this.#overrides.values()].filter((item) => !sourceContentHash || item.sourceContentHash === sourceContentHash);
  }

  decideKnowledge(input: import("@narrative-os/contracts").KnowledgeDecisionRequest, actor: import("@narrative-os/contracts").Actor): import("@narrative-os/contracts").KnowledgeAuthorDecision {
    if (actor.kind !== "user") throw new NarrativeAuthorityError("PERMISSION_DENIED", "Knowledge confirmation requires a human author");
    const run = this.#overrideStore?.getChapterAuditRun?.(input.analysisRunId);
    const candidate = run?.report.interpretation.knowledgeChanges.find((item) => item.candidateId === input.candidateId);
    if (!run || !candidate || !run.report.sourceTextHash) throw new NarrativeAuthorityError("KNOWLEDGE_CANDIDATE_NOT_FOUND", "A persisted source-bound knowledge candidate is required");
    if (!["CONFIRM", "REJECT", "DEFER"].includes(input.action)) throw new NarrativeAuthorityError("INVALID_KNOWLEDGE_DECISION", "Invalid author decision action");
    if (input.correction && (Object.keys(input.correction).some((key) => !["fromState", "toState", "channel", "informerEntityId", "boundary"].includes(key)) ||
      (input.correction.fromState && !EPISTEMIC_STATES.includes(input.correction.fromState)) ||
      (input.correction.toState && !EPISTEMIC_STATES.includes(input.correction.toState)))) {
      throw new NarrativeAuthorityError("INVALID_KNOWLEDGE_DECISION", "Invalid typed knowledge correction");
    }
    const proposition = run.report.interpretation.propositions?.find((item) => item.propositionId === candidate.propositionId) ??
      run.report.interpretation.claims.find((item) => item.id === candidate.propositionId);
    const record: import("@narrative-os/contracts").KnowledgeAuthorDecision = {
      id: `knowledge-decision-${randomUUID()}`, projectId: run.projectId, branchId: run.branchId, chapterId: run.chapterId,
      sourceTextHash: run.report.sourceTextHash, analysisRunId: run.auditId,
      interpretationVersion: `${run.report.interpretation.schemaVersion}:${run.report.interpretation.recipeVersion}`,
      candidateId: candidate.candidateId, candidateFingerprint: knowledgeCandidateFingerprint(candidate, proposition),
      action: input.action, actor, createdAt: Date.now(), ...(input.correction ? { correction: input.correction } : {})
    };
    if (!this.#overrideStore?.saveKnowledgeAuthorDecision) throw new NarrativeAuthorityError("KNOWLEDGE_DECISION_STORE_MISSING", "Durable author decision storage is required");
    this.#overrideStore.saveKnowledgeAuthorDecision(record);
    return record;
  }

  listKnowledgeDecisions(scope: ProjectBranch, analysisRunId: string): readonly import("@narrative-os/contracts").KnowledgeAuthorDecision[] {
    return this.#overrideStore?.listKnowledgeAuthorDecisions?.(scope, analysisRunId) ?? [];
  }

  /** Apply only durable author corrections to a model-produced interpretation. */
  applyStoredOverrides(scope: ProjectBranch, interpretation: SemanticInterpretation): SemanticInterpretation {
    const apply = <T extends { sourceSpans: readonly SemanticSourceSpan[]; id?: string; candidateId?: string }>(kind: SemanticInterpretationOverride["candidateKind"], candidate: T): T => {
      const span = candidate.sourceSpans[0];
      if (!span) return candidate;
      const candidateId = candidate.candidateId ?? candidate.id;
      let override = candidateId ? this.#overrides.get(`${scope.projectId}:${scope.branchId}:${span.contentHash}:${this.candidateFingerprint(kind, span, candidateId)}`) : undefined;
      if (!override) {
        override = this.#overrides.get(`${scope.projectId}:${scope.branchId}:${span.contentHash}:${this.candidateFingerprint(kind, span)}`);
      }
      if (!override) return candidate;
      return { ...candidate, ...override.correction } as T;
    };
    const applyEntity = <T extends { sourceSpan: SemanticSourceSpan; candidateId?: string }>(candidate: T): T => {
      let override = candidate.candidateId ? this.#overrides.get(`${scope.projectId}:${scope.branchId}:${candidate.sourceSpan.contentHash}:${this.candidateFingerprint("ENTITY", candidate.sourceSpan, candidate.candidateId)}`) : undefined;
      if (!override) {
        override = this.#overrides.get(`${scope.projectId}:${scope.branchId}:${candidate.sourceSpan.contentHash}:${this.candidateFingerprint("ENTITY", candidate.sourceSpan)}`);
      }
      return override ? { ...candidate, ...override.correction } as T : candidate;
    };
    return {
      ...interpretation,
      entities: interpretation.entities.map((item) => applyEntity(item)),
      claims: interpretation.claims.map((item) => apply("CLAIM", item)),
      events: interpretation.events.map((item) => apply("EVENT", item)),
      knowledgeChanges: interpretation.knowledgeChanges.map((item) => apply("KNOWLEDGE", item))
    };
  }

  candidateFingerprint(kind: SemanticInterpretationOverride["candidateKind"], span: SemanticSourceSpan, candidateId?: string): string {
    return candidateId ? `${kind}:${candidateId}:${span.quoteHash}` : `${kind}:${span.startOffset}:${span.endOffset}:${span.quoteHash}`;
  }

  #span(sourceId: string, contentHash: string, content: string, start: number, end: number, sourceKind: SemanticSourceSpan["sourceKind"] = "WORKING_CONTEXT"): SemanticSourceSpan {
    const quotedText = content.slice(start, end);
    return {
      sourceKind,
      sourceId,
      contentHash,
      startOffset: start,
      endOffset: end,
      quotedText,
      quoteHash: hash(quotedText)
    };
  }

  #assertion(text: string): AssertionContext {
    const negated = /(?:没有|并没有|未曾|并未|不是|并非|不曾|没能|没有人|not|never|didn't|wasn't)/i.test(text);
    let modality: AssertionContext["modality"] = "ASSERTED";
    if (/(?:如果|若是|要是|倘若|万一|if\b)/i.test(text)) modality = "CONDITIONAL";
    else if (/(?:假如|suppose|hypothetically)/i.test(text)) modality = "HYPOTHETICAL";
    else if (/(?:可能|也许|或许|perhaps|maybe|might)/i.test(text)) modality = "UNCERTAIN";
    else if (/(?:梦见|梦到|梦中|dream(?:ed|t)?)/i.test(text)) modality = "DREAMED";
    else if (/(?:想起|回忆|记得|remembered|recalled)/i.test(text)) modality = "REMEMBERED";
    else if (/(?:据说|传言|谣言|有人说|听说|rumou?r|allegedly)/i.test(text)) modality = "RUMORED";
    else if (/(?:撒谎说|谎称|lied that)/i.test(text)) modality = "LIED";
    else if (/(?:说[:：]|说道|告诉|said|told)/i.test(text)) modality = "QUOTED";
    return {
      polarity: negated ? "NEGATED" : "POSITIVE",
      modality,
      narrativeLayer: modality === "DREAMED" ? "DREAM" : modality === "REMEMBERED" ? "FLASHBACK" : modality === "QUOTED" || modality === "RUMORED" || modality === "LIED" ? "STORY_WITHIN_STORY" : "CURRENT_SCENE",
      certainty: modality === "ASSERTED" && !negated ? "EXPLICIT" : "WEAK_INFERENCE"
    };
  }

  #temporal(sentence: string, chapterId?: string | null): NarrativeEventFrame["temporal"] {
    const explicitTimeText = sentence.match(/(?:昨夜|昨日|今天|明日|第二天|次日|三年前|多年以前|当年|过去|将来|回忆中|last night|yesterday|tomorrow|the next day|years ago)/i)?.[0];
    return {
      ...(chapterId ? { narrativeBoundary: { kind: "CHAPTER" as const, chapterId } } : {}),
      ...(explicitTimeText ? { explicitTimeText } : {})
    };
  }

  #resolve(scope: ProjectBranch, sourceId: string, contentHash: string, content: string, text: string, start: number, end: number, proposedType: SemanticEntityCandidate["proposedType"], counter: number, sourceKind: SemanticSourceSpan["sourceKind"] = "WORKING_CONTEXT"): SemanticEntityCandidate {
    const mentionText = text.trim();
    const matches = this.#readStore.findEntityCandidates(scope, mentionText);
    const exact = this.#readStore.listEntities(scope).filter((entity) =>
      entity.displayName === mentionText || entity.aliases.some((alias) => alias.alias === mentionText)
    );
    const candidates: EntityResolutionCandidate[] = (exact.length > 0 ? exact : matches).map((entity) => ({
      entityId: entity.id,
      displayName: entity.displayName,
      score: entity.displayName === mentionText ? 1 : 0.8,
      reason: entity.displayName === mentionText ? "EXACT_DISPLAY_NAME" : "STORE_CANDIDATE"
    }));
    return {
      candidateId: `entity-candidate-${counter}`,
      mentionText,
      proposedType,
      sourceSpan: this.#span(sourceId, contentHash, content, start, end, sourceKind),
      resolution: candidates.length === 1
        ? { status: "EXISTING", entityId: candidates[0]!.entityId }
        : candidates.length > 1
          ? { status: "AMBIGUOUS", candidates }
          : mentionText.length >= 2
            ? { status: "NEW", proposedName: mentionText }
            : { status: "UNRESOLVED" }
    };
  }

  #override<T extends object>(scope: ProjectBranch, kind: SemanticInterpretationOverride["candidateKind"], candidate: T, span: SemanticSourceSpan, sourceContentHash: string): T {
    const fingerprint = this.candidateFingerprint(kind, span);
    const override = this.#overrides.get(`${scope.projectId}:${scope.branchId}:${sourceContentHash}:${fingerprint}`);
    return override ? { ...candidate, ...override.correction } as T : candidate;
  }

  interpret(input: { scope: ProjectBranch; sourceId: string; content: string; contentHash: string; chapterId?: string | null; sourceKind?: SemanticSourceSpan["sourceKind"] }): SemanticInterpretation {
    const { scope, sourceId, content, contentHash, sourceKind = "WORKING_CONTEXT" } = input;
    const entities: SemanticEntityCandidate[] = [];
    const claims: OpenClaimCandidate[] = [];
    const events: NarrativeEventFrame[] = [];
    const knowledgeChanges: KnowledgeAcquisition[] = [];
    const propositions: NarrativeProposition[] = [];
    const seenEntities = new Map<string, SemanticEntityCandidate>();
    let candidateCounter = 0;

    const addEntity = (text: string, start: number, end: number, type: SemanticEntityCandidate["proposedType"] = "Custom") => {
      const key = `${text.trim()}:${start}:${end}`;
      const current = seenEntities.get(key);
      if (current) return current;
      const candidate = this.#resolve(scope, sourceId, contentHash, content, text, start, end, type, ++candidateCounter, sourceKind);
      const corrected = this.#override(scope, "ENTITY", candidate, candidate.sourceSpan, contentHash);
      seenEntities.set(key, corrected);
      entities.push(corrected);
      return corrected;
    };

    const sentences = /[^。！？!?.\n]+[。！？!?.]?/g;
    const sentenceRanges: Array<{ start: number; end: number }> = [];
    let sentenceMatch: RegExpExecArray | null;
    while ((sentenceMatch = sentences.exec(content)) !== null) {
      const sentence = sentenceMatch[0];
      const sentenceStart = sentenceMatch.index;
      sentenceRanges.push({ start: sentenceStart, end: sentenceStart + sentence.length });
      let assertion = this.#assertion(sentence);
      const entityPattern = /([\u4e00-\u9fff]{2,8})(?=(?:是|不是|可能是|也许是|在|来到了|抵达了|到了|身亡|去世|被杀|说|听说|得知|知道|被告知|亲眼所见|目睹|看见|发现|猜想|怀疑|确认|证实))|\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)/g;
      const localEntities: SemanticEntityCandidate[] = [];
      let entityMatch: RegExpExecArray | null;
      while ((entityMatch = entityPattern.exec(sentence)) !== null) {
        const mention = (entityMatch[1] ?? entityMatch[2] ?? "").trim();
        if (/^(?:没有|并没有|如果|假如|因为|然后|但是|于是|他们|我们|这个|那个)$/.test(mention)) continue;
        const absoluteStart = sentenceStart + entityMatch.index;
        const type = /(?:在|到|来到|抵达|located|arrived)/i.test(sentence.slice(Math.max(0, entityMatch.index - 4), entityMatch.index + mention.length + 8)) ? "Location" : "Character";
        localEntities.push(addEntity(mention, absoluteStart, absoluteStart + mention.length, type));
      }
      if (localEntities.length > 0 && assertion.modality === "QUOTED") {
        const speaker = localEntities[0]!;
        assertion = {
          ...assertion,
          ...(speaker.resolution.status === "EXISTING" ? { speakerEntityId: speaker.resolution.entityId } : {})
        };
      }
      if (localEntities.length > 0 && /(?:听说|得知|知道|被告知|learned|was told|heard)/i.test(sentence)) {
        const experiencer = localEntities[0]!;
        assertion = {
          ...assertion,
          ...(experiencer.resolution.status === "EXISTING" ? { experiencerEntityId: experiencer.resolution.entityId } : {})
        };
      }

      // Specialized relationship extractions:
      // 1. Inverted control: "真正控制黑塔的是黑羽卫"
      const controlInverted = /(?:真正|实际)?控制([^，。！？\n]{1,24})的是([^，。！？\n]{1,24})/i.exec(sentence);
      if (controlInverted) {
        const objText = controlInverted[1]!.trim();
        const subjText = controlInverted[2]!.trim();
        const subjOffset = sentenceStart + sentence.indexOf(subjText);
        const objOffset = sentenceStart + sentence.indexOf(objText);
        const subject = addEntity(subjText, subjOffset, subjOffset + subjText.length, "Character");
        const objectEntity = addEntity(objText, objOffset, objOffset + objText.length, "Location");
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length);
        const canon = this.#canonicalizer.canonicalize({ rawPredicate: "真正控制", rawText: sentence });
        const claim: OpenClaimCandidate = {
          id: `claim-${hash(`${sourceId}:${span.startOffset}:${span.quoteHash}`)}`,
          subjectEntityRef: refFor(subject),
          rawPredicate: "真正控制",
          object: objectRefFor(objectEntity),
          rawQualifiers: { sentence },
          assertion,
          sourceSpans: [span],
          canonicalization: {
            predicateId: canon.predicateId,
            semanticCoverage: canon.isValid ? "FULL" : "PARTIAL",
            qualifiers: canon.qualifiers,
            ...(canon.residualMeaning ? { residualMeaning: canon.residualMeaning } : {})
          }
        };
        claims.push(this.#override(scope, "CLAIM", claim, span, contentHash));
      }

      // 2. Location: "黑塔建立在旧皇城地下"
      const locMatch = /([^，。！？\n]{1,24})(建立在|位于|坐落在)([^，。！？\n]{1,40})/i.exec(sentence);
      if (locMatch && !controlInverted) {
        const subjText = locMatch[1]!.trim();
        let objText = locMatch[3]!.trim();
        let spatialRelation: string | undefined;
        if (objText.endsWith("地下")) {
          spatialRelation = "UNDERGROUND";
          objText = objText.replace(/地下$/, "").trim();
        }
        const subjOffset = sentenceStart + sentence.indexOf(subjText);
        const objOffset = sentenceStart + sentence.indexOf(objText);
        const subject = addEntity(subjText, subjOffset, subjOffset + subjText.length, "Location");
        const objectEntity = addEntity(objText, objOffset, objOffset + objText.length, "Location");
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length);
        const canon = this.#canonicalizer.canonicalize({
          rawPredicate: locMatch[2]!,
          rawText: sentence,
          ...(spatialRelation ? { qualifiers: { spatialRelation } } : {})
        });
        const claim: OpenClaimCandidate = {
          id: `claim-${hash(`${sourceId}:${span.startOffset}:${span.quoteHash}`)}`,
          subjectEntityRef: refFor(subject),
          rawPredicate: locMatch[2]!,
          object: objectRefFor(objectEntity),
          rawQualifiers: { sentence },
          assertion,
          sourceSpans: [span],
          canonicalization: {
            predicateId: canon.predicateId,
            semanticCoverage: canon.isValid ? "FULL" : "PARTIAL",
            qualifiers: canon.qualifiers,
            ...(canon.residualMeaning ? { residualMeaning: canon.residualMeaning } : {})
          }
        };
        claims.push(this.#override(scope, "CLAIM", claim, span, contentHash));
      }

      // 3. Management / Ownership: "皇室拥有黑塔名义管理权"
      const manageMatch = /([^，。！？\n]{1,24})(拥有名义管理权|名义管理|拥有|享有)([^，。！？\n]{1,40})/i.exec(sentence);
      if (manageMatch && !controlInverted && !locMatch) {
        const subjText = manageMatch[1]!.trim();
        let objText = manageMatch[3]!.trim();
        let authorityMode: string | undefined;
        if (objText.includes("名义管理权") || objText.includes("名义管理")) {
          authorityMode = "NOMINAL";
          objText = objText.replace(/(?:名义管理权|名义管理)$/, "").trim();
        }
        const subjOffset = sentenceStart + sentence.indexOf(subjText);
        const objOffset = sentenceStart + sentence.indexOf(objText);
        const subject = addEntity(subjText, subjOffset, subjOffset + subjText.length, "Character");
        const objectEntity = addEntity(objText, objOffset, objOffset + objText.length, "Location");
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length);
        const canon = this.#canonicalizer.canonicalize({
          rawPredicate: "拥有名义管理权",
          rawText: sentence,
          ...(authorityMode ? { qualifiers: { authorityMode } } : {})
        });
        const claim: OpenClaimCandidate = {
          id: `claim-${hash(`${sourceId}:${span.startOffset}:${span.quoteHash}`)}`,
          subjectEntityRef: refFor(subject),
          rawPredicate: manageMatch[2]!,
          object: objectRefFor(objectEntity),
          rawQualifiers: { sentence },
          assertion,
          sourceSpans: [span],
          canonicalization: {
            predicateId: canon.predicateId,
            semanticCoverage: canon.isValid ? "FULL" : "PARTIAL",
            qualifiers: canon.qualifiers,
            ...(canon.residualMeaning ? { residualMeaning: canon.residualMeaning } : {})
          }
        };
        claims.push(this.#override(scope, "CLAIM", claim, span, contentHash));
      }

      // 4. General claim patterns (identity, childOf, etc.):
      if (!controlInverted && !locMatch && !manageMatch) {
        const claimPatterns = [
          /([^，。！？\n]{1,24})(是|不是|可能是|也许是)([^，。！？\n]{1,40})/g,
          /([A-Za-z][A-Za-z ]{1,30})\s+(is|is not|may be|might be)\s+([A-Za-z][A-Za-z ]{1,40})/gi
        ];
        for (const pattern of claimPatterns) {
          let match: RegExpExecArray | null;
          while ((match = pattern.exec(sentence)) !== null) {
            const subjectText = match[1]!.trim();
            const objectText = match[3]!.trim();
            const subjectOffset = sentenceStart + match.index + match[0].indexOf(subjectText);
            const subject = addEntity(subjectText, subjectOffset, subjectOffset + subjectText.length);
            const span = this.#span(sourceId, contentHash, content, sentenceStart + match.index, sentenceStart + match.index + match[0].length);

            // Check if object is kinship/childOf: "林默是皇帝私生子"
            const childMatch = /([^，。！？\n]{1,20})(私生子|私生女|儿子|女儿|子嗣)/i.exec(objectText);
            let rawPredicate = match[2]!;
            let objectRef: SemanticObjectRef = valueRef(objectText);
            let canonInputPredicate = match[2]!;
            let canonQualifiers: Record<string, unknown> | undefined;

            if (childMatch) {
              const parentText = childMatch[1]!.trim();
              const relationWord = childMatch[2]!.trim();
              const parentOffset = sentenceStart + match.index + match[0].indexOf(parentText);
              const parentEntity = addEntity(parentText, parentOffset, parentOffset + parentText.length, "Character");
              objectRef = objectRefFor(parentEntity);
              rawPredicate = relationWord;
              canonInputPredicate = relationWord;
              if (relationWord.includes("私生")) {
                canonQualifiers = { legitimacy: "ILLEGITIMATE" };
              }
            }

            const canon = this.#canonicalizer.canonicalize({
              rawPredicate: canonInputPredicate,
              rawText: sentence,
              ...(canonQualifiers ? { qualifiers: canonQualifiers } : {})
            });

            const claim: OpenClaimCandidate = {
              id: `claim-${hash(`${sourceId}:${span.startOffset}:${span.quoteHash}`)}`,
              subjectEntityRef: refFor(subject),
              rawPredicate,
              object: objectRef,
              rawQualifiers: { sentence },
              assertion,
              sourceSpans: [span],
              canonicalization: {
                predicateId: canon.predicateId,
                semanticCoverage: canon.isValid ? "FULL" : "PARTIAL",
                qualifiers: canon.qualifiers,
                ...(canon.residualMeaning ? { residualMeaning: canon.residualMeaning } : {})
              }
            };
            claims.push(this.#override(scope, "CLAIM", claim, span, contentHash));
          }
        }
      }

      const death = /([^，。！？\n]{1,20})(身亡|去世|气绝|被杀|died|was killed|passed away)/i.exec(sentence);
      if (death) {
        const participantText = death[1]!.trim();
        const start = sentenceStart + sentence.indexOf(participantText);
        const entity = addEntity(participantText, start, start + participantText.length, "Character");
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length);
        const event: NarrativeEventFrame = {
          eventId: `event-${hash(`${sourceId}:${span.startOffset}:death`)}`,
          eventType: "CharacterLifeStatusChanged",
          assertion,
          participants: [{ entityRef: refFor(entity), role: "PATIENT" }],
          temporal: this.#temporal(sentence, input.chapterId),
          stateChanges: assertion.polarity === "POSITIVE" && assertion.modality === "ASSERTED" ? [{ entityRef: refFor(entity), stateKey: "lifeStatus", toValue: "DEAD" }] : [],
          sourceSpans: [span]
        };
        events.push(this.#override(scope, "EVENT", event, span, contentHash));
      }

      const arrival = /([^，。！？\n]{1,20})(?:来到了|抵达了|到了|arrived at)\s*([^，。！？\n]{1,24})/i.exec(sentence);
      if (arrival) {
        const actorText = arrival[1]!.trim();
        const locationText = arrival[2]!.trim();
        const actorStart = sentenceStart + sentence.indexOf(actorText);
        const locationStart = sentenceStart + sentence.indexOf(locationText, sentence.indexOf(actorText) + actorText.length);
        const actor = addEntity(actorText, actorStart, actorStart + actorText.length, "Character");
        const location = addEntity(locationText, locationStart, locationStart + locationText.length, "Location");
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length);
        const event: NarrativeEventFrame = {
          eventId: `event-${hash(`${sourceId}:${span.startOffset}:location`)}`,
          eventType: "CharacterLocationChanged",
          assertion,
          participants: [{ entityRef: refFor(actor), role: "ACTOR" }, { entityRef: refFor(location), role: "DESTINATION" }],
          temporal: this.#temporal(sentence, input.chapterId),
          stateChanges: assertion.polarity === "POSITIVE" && assertion.modality === "ASSERTED" ? [{ entityRef: refFor(actor), stateKey: "location", toValue: locationText }] : [],
          sourceSpans: [span]
        };
        events.push(this.#override(scope, "EVENT", event, span, contentHash));
      }

      // Typed-plan outcomes are not promoted to Canon here. They remain
      // asserted semantic evidence so required/forbidden outcome alignment
      // can distinguish present evidence from missing evidence.
      if (
        assertion.polarity === "POSITIVE" && assertion.modality === "ASSERTED" &&
        /(?:获得|取得|签署|完成|发现|找到|救出|被驱逐|消失|passed the exam|obtained|found|signed|completed|expelled|vanished)/i.test(sentence) &&
        !events.some((event) => event.sourceSpans.some((span) => span.startOffset === sentenceStart))
      ) {
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length, sourceKind);
        events.push(this.#override(scope, "EVENT", {
          eventId: `event-${hash(`${sourceId}:${span.startOffset}:outcome`)}`,
          eventType: /(?:被驱逐|遭到驱逐|expelled)/i.test(sentence) ? "CharacterExpelled" : "NarrativeOutcomeAsserted",
          assertion,
          participants: localEntities.slice(0, 1).map((entity) => ({ entityRef: refFor(entity), role: "ACTOR" as const })),
          temporal: this.#temporal(sentence, input.chapterId),
          stateChanges: [],
          sourceSpans: [span]
        }, span, contentHash));
      }

      if (localEntities.length > 0 && assertion.polarity === "POSITIVE" && assertion.modality === "ASSERTED" && /(?:听说|得知|知道|发现|看见|目睹|亲眼所见|猜想|怀疑|确认|证实|learned|was told|heard|saw|witnessed|suspected|doubted|confirmed)/i.test(sentence)) {
        const subject = localEntities[0]!;
        const span = this.#span(sourceId, contentHash, content, sentenceStart, sentenceStart + sentence.length);
         const claimId = claims.find((claim) => claim.sourceSpans.some((sourceSpan) => sourceSpan.startOffset === span.startOffset))?.id ?? `claim-${hash(span.quoteHash)}`;

         if (!propositions.some((proposition) => proposition.propositionId === claimId)) {
           const linkedClaim = claims.find((claim) => claim.id === claimId);
           propositions.push({
             propositionId: claimId,
             subject: linkedClaim?.subjectEntityRef ?? refFor(subject),
             predicateId: linkedClaim?.canonicalization?.predicateId ?? "narrative.proposition",
             object: linkedClaim?.object ?? valueRef(sentence),
             canonicalText: linkedClaim ? `${linkedClaim.rawPredicate}:${sentence}` : sentence
           });
         }

        let toState: EpistemicState = "BELIEVES";
        let channel: KnowledgeAcquisition["channel"] = "OTHER";

        if (/(?:亲眼所见|目睹|看见|saw|witnessed)/i.test(sentence)) {
          toState = "KNOWS";
          channel = "DIRECT_OBSERVATION";
        } else if (/(?:确认|终于确认|证实|confirmed)/i.test(sentence)) {
          toState = "KNOWS";
          channel = "INFERRED";
        } else if (/(?:猜想|怀疑|suspected|doubted)/i.test(sentence)) {
          toState = "SUSPECTS";
          channel = "INFERRED";
        } else if (/(?:听说|被告知|was told|heard)/i.test(sentence)) {
          toState = "BELIEVES";
          channel = "TOLD_BY";
        } else if (/(?:得知|知道|learned)/i.test(sentence)) {
          toState = "BELIEVES";
          channel = "TOLD_BY";
        }

        // Epistemic state transition requires confirmed authority entity
        if (subject.resolution.status === "EXISTING") {
          const rawKnowledge: KnowledgeAcquisition = {
            candidateId: `knowledge-${hash(`${sourceId}:${span.startOffset}:${span.endOffset}:${claimId}`)}`,
            characterEntityId: subject.resolution.entityId,
            propositionId: claimId,
            fromState: "UNKNOWN",
            toState,
            channel,
            boundary: input.chapterId ? { kind: "CHAPTER" as const, chapterId: input.chapterId } : { kind: "PLAN_HEAD" as const },
            sourceSpans: [span]
          };
          const correctedKnowledge = this.#override(scope, "KNOWLEDGE", rawKnowledge, span, contentHash);
          knowledgeChanges.push(correctedKnowledge);
        }
      }
    }

    const semanticSpans = [
      ...claims.flatMap((claim) => claim.sourceSpans),
      ...events.flatMap((event) => event.sourceSpans),
      ...knowledgeChanges.flatMap((change) => change.sourceSpans)
    ];
    for (const claim of claims) {
      if (!propositions.some((p) => p.propositionId === claim.id)) {
        propositions.push({
          propositionId: claim.id,
          subject: claim.subjectEntityRef,
          predicateId: claim.canonicalization?.predicateId ?? "narrative.proposition",
          object: claim.object,
          canonicalText: `${claim.rawPredicate}:${claim.canonicalization?.predicateId ?? "relation"}`
        });
      }
    }

    const allSentencesCovered = sentenceRanges.length > 0 && sentenceRanges.every((range) =>
      semanticSpans.some((span) => span.startOffset < range.end && span.endOffset > range.start)
    );
    return {
      entities,
      claims,
      events,
      knowledgeChanges,
      propositions,
      coverage: allSentencesCovered &&
        !entities.some((entity) => entity.resolution.status === "AMBIGUOUS" || entity.resolution.status === "UNRESOLVED")
        ? "FULL" : "PARTIAL",
      schemaVersion: "semantic-ir-v1",
      recipeVersion: `deterministic-cn-en-v1+${PREDICATE_REGISTRY_VERSION}`
    };
  }

  auditChapter(request: ChapterAuditRequest, content: string, suppliedInterpretation?: SemanticInterpretation): ChapterAuditReport {
    if (request.draftTextHash && computeWorkingTextHash(content) !== request.draftTextHash) {
      throw new Error("STALE_REVISION: Chapter audit content does not match its bound draft hash.");
    }
    const scope: ProjectBranch = { projectId: request.projectId, branchId: request.branchId };
    const rawInterpretation = suppliedInterpretation ?? this.interpret({ scope, sourceId: request.draftSnapshotId, content, contentHash: computeWorkingTextHash(content), chapterId: request.chapterId, sourceKind: "WORKING_CONTEXT" });
    const interpretation = this.applyStoredOverrides(scope, rawInterpretation);
    const findings: ChapterAuditFinding[] = [];
    if (interpretation.claims.length === 0 && interpretation.events.every((event) => event.stateChanges.length === 0)) {
      findings.push({
        findingId: randomUUID(), category: "SEMANTIC_AMBIGUITY", severity: "SOFT", determination: "INDETERMINATE",
        summary: "正文没有可安全提升为 asserted state 的语义证据",
        explanation: "否定、假设、引语、回忆或梦境中的内容不能直接判为 Canon；需要更多上下文或作者解释。",
        sourceSpans: interpretation.events.flatMap((event) => event.sourceSpans), authorityRefs: [],
        confidenceBand: "HIGH", requiresAuthorResolution: true
      });
    }
    for (const entity of interpretation.entities) {
      if (entity.resolution.status === "AMBIGUOUS") {
        findings.push({
          findingId: randomUUID(), category: "IDENTITY_AMBIGUITY", severity: "MAJOR", determination: "INDETERMINATE",
          summary: `实体“${entity.mentionText}”存在多个候选`, explanation: "未得到作者或显式绑定前不自动合并实体。",
          sourceSpans: [entity.sourceSpan], authorityRefs: [], confidenceBand: "HIGH", requiresAuthorResolution: true
          , candidateKind: "ENTITY", candidateId: entity.candidateId, candidateFingerprint: this.candidateFingerprint("ENTITY", entity.sourceSpan, entity.candidateId)
        });
      }
    }

    const activeNarrative = this.#readStore.getActiveNarrativeRevision(scope);
    const hardState = activeNarrative ? this.#readStore.getHardStateSnapshot(activeNarrative.activeRevisionId) : null;

    for (const claim of interpretation.claims) {
      if (claim.assertion.polarity === "NEGATED" || claim.assertion.modality !== "ASSERTED") continue;

      let determination: ChapterAuditFinding["determination"] = "INDETERMINATE";
      let summary = "正向断言尚未获得 Authority 证据判断";
      let explanation = "语义提取成功，但没有把候选直接当成 Canon；需要 Authority/证据比对后再决定。";
      const category: ChapterAuditFinding["category"] = "CANON_CONTRADICTION";

      if (hardState && claim.canonicalization?.predicateId === "state.lifeStatus" && claim.subjectEntityRef.kind === "ENTITY") {
        const canonStatus = hardState.state.characterLifeStatuses[claim.subjectEntityRef.entityId]?.status;
        if (canonStatus) {
          const expectedVal = claim.object.kind === "VALUE" ? claim.object.value : "";
          if (canonStatus === expectedVal) {
            determination = "PASSED";
            summary = `正向断言与 Canon 事实一致 (${canonStatus})`;
            explanation = "正文断言的人物状态与当前正典硬状态完全一致。";
          } else {
            determination = "VIOLATED";
            summary = `正向断言与 Canon 硬状态冲突 (正典: ${canonStatus}, 正文: ${expectedVal})`;
            explanation = "正文断言的状态破坏了先前章节已生效的正典硬状态。";
          }
        }
      }

      findings.push({
        findingId: randomUUID(),
        category,
        severity: determination === "VIOLATED" ? "MAJOR" : "SOFT",
        determination,
        summary,
        explanation,
        sourceSpans: claim.sourceSpans,
        authorityRefs: [],
        confidenceBand: determination === "INDETERMINATE" ? "LOW" : "HIGH",
        requiresAuthorResolution: determination === "VIOLATED",
        candidateKind: "CLAIM",
        candidateId: claim.id,
        candidateFingerprint: this.candidateFingerprint("CLAIM", claim.sourceSpans[0]!, claim.id)
      });
    }

    for (const knowledge of interpretation.knowledgeChanges) {
      findings.push({
        findingId: randomUUID(),
        category: "SEMANTIC_AMBIGUITY",
        severity: "SOFT",
        determination: "INDETERMINATE",
        summary: `角色知识状态候选：${knowledge.toState}`,
        explanation: "角色获得、相信或怀疑某命题属于叙事解释候选；在作者确认前不能直接改写世界事实或 Canon。",
        sourceSpans: knowledge.sourceSpans,
        authorityRefs: [],
        confidenceBand: "MEDIUM",
        requiresAuthorResolution: true,
        candidateKind: "KNOWLEDGE",
        candidateId: knowledge.candidateId,
        candidateFingerprint: this.candidateFingerprint("KNOWLEDGE", knowledge.sourceSpans[0]!, knowledge.candidateId)
      });
    }

    const plan = this.#readStore.getCurrentAcceptedPlanRevision(scope);
    const catalog = this.#readStore.listChapterCatalog(scope);
    const catalogEntry = catalog.find((item) => item.chapterId === request.chapterId);

    let contract = plan?.chapterContracts.find((item) => item.id === request.chapterId);
    if (!contract && catalogEntry && plan) {
      contract = plan.chapterContracts.find((item) => item.chapterNumber === catalogEntry.narrativeOrder);
    }
    if (!contract && plan) {
      const match = /^chapter-(\d+)$/i.exec(request.chapterId) ?? /^(\d+)$/.exec(request.chapterId);
      if (match) {
        const num = Number(match[1]);
        contract = plan.chapterContracts.find((item) => item.chapterNumber === num);
      }
    }

    const actualChapterNumber = contract?.chapterNumber ?? catalogEntry?.narrativeOrder ?? (
      /^chapter-(\d+)$/i.exec(request.chapterId) ? Number(request.chapterId.slice(8)) :
      /^\d+$/.test(request.chapterId) ? Number(request.chapterId) : NaN
    );

    const alignment: Array<{ readonly plotNodeId: string; readonly status: PlanAlignment; readonly determination: ChapterAuditReport["findings"][number]["determination"]; readonly explanation: string }> = [];
    if (plan && contract) {
      if (request.baseRevisions.planRevisionId !== plan.id) {
        findings.push({
          findingId: randomUUID(), category: "PLAN_DRIFT", severity: "MAJOR", determination: "INDETERMINATE",
          summary: "审计使用的 Plan revision 已过期", explanation: "正文审计基线与当前计划不一致，必须重新绑定计划版本后再判断对齐。",
          sourceSpans: [], authorityRefs: [{ kind: "PLAN_REVISION", id: plan.id, revisionId: plan.id }],
          confidenceBand: "HIGH", requiresAuthorResolution: true
        });
      }
      const planResult = this.#planAlignmentEngine.evaluate({
        plan,
        contract,
        interpretation,
        actualChapterNumber,
        scope
      });
      alignment.push(...planResult.alignment);
      findings.push(...planResult.findings);
    }

    const report = {
      auditId: randomUUID(), request, interpretation, findings, alignment,
      coverage: interpretation.coverage, sourceTextHash: computeWorkingTextHash(content), createdAt: Date.now()
    };
    this.#overrideStore?.saveChapterAuditRun?.({
      auditId: report.auditId,
      projectId: request.projectId,
      branchId: request.branchId,
      chapterId: request.chapterId,
      draftSnapshotId: request.draftSnapshotId,
      draftContentHash: request.draftContentHash,
      report,
      createdAt: report.createdAt
    });
    return report;
  }

  reevaluateAudit(request: ChapterAuditRequest, existingInterpretation: SemanticInterpretation, content: string): ChapterAuditReport {
    const scope: ProjectBranch = { projectId: request.projectId, branchId: request.branchId };
    const updatedInterpretation = this.applyStoredOverrides(scope, existingInterpretation);
    return this.auditChapter(request, content, updatedInterpretation);
  }
}
