import type { NarrativeBoundary } from "./canon.js";
import type { RevisionVector } from "./runtime.js";
import type { EpistemicState } from "./temporal-knowledge.js";
import type { Actor, ProjectBranch } from "./index.js";

export interface KnowledgeAuthorDecision extends ProjectBranch {
  readonly id: string;
  readonly chapterId: string;
  readonly sourceTextHash: string;
  readonly analysisRunId: string;
  readonly interpretationVersion: string;
  readonly candidateId: string;
  readonly candidateFingerprint: string;
  readonly action: "CONFIRM" | "REJECT" | "DEFER";
  readonly actor: Actor;
  readonly createdAt: number;
  readonly correction?: Partial<Pick<KnowledgeAcquisition, "fromState" | "toState" | "channel" | "informerEntityId" | "boundary">>;
}

export interface KnowledgeDecisionRequest {
  readonly analysisRunId: string;
  readonly candidateId: string;
  readonly action: KnowledgeAuthorDecision["action"];
  readonly correction?: KnowledgeAuthorDecision["correction"];
}

export type SemanticEntityType = "Character" | "Location" | "Item" | "Faction" | "Organization" | "Secret" | "Event" | "Custom";

export interface SemanticSourceSpan {
  readonly sourceKind: "WORKING_CONTEXT" | "SOURCE_REVISION" | "WORKSPACE_DOCUMENT" | "PI_MESSAGE";
  readonly sourceId: string;
  readonly sourceRevisionId?: string;
  readonly contentHash: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quotedText: string;
  readonly quoteHash: string;
  readonly headingPath?: readonly string[];
}

export type AssertionPolarity = "POSITIVE" | "NEGATED";
export type AssertionModality = "ASSERTED" | "HYPOTHETICAL" | "CONDITIONAL" | "DESIRED" | "PLANNED" | "DREAMED" | "REMEMBERED" | "QUOTED" | "RUMORED" | "LIED" | "UNCERTAIN";

export interface AssertionContext {
  readonly polarity: AssertionPolarity;
  readonly modality: AssertionModality;
  readonly speakerEntityId?: string;
  readonly experiencerEntityId?: string;
  readonly narrativeLayer: "CURRENT_SCENE" | "FLASHBACK" | "DREAM" | "STORY_WITHIN_STORY" | "AUTHOR_PLAN";
  readonly certainty: "EXPLICIT" | "STRONG_IMPLICATION" | "WEAK_INFERENCE";
}

export interface EntityResolutionCandidate {
  readonly entityId: string;
  readonly displayName: string;
  readonly score?: number;
  readonly reason?: string;
}

export type SemanticEntityRef =
  | { readonly kind: "ENTITY"; readonly entityId: string }
  | { readonly kind: "MENTION"; readonly candidateId: string; readonly text: string };

export type SemanticObjectRef =
  | { readonly kind: "ENTITY"; readonly entityId: string }
  | { readonly kind: "VALUE"; readonly value: string };

export interface SemanticEntityCandidate {
  readonly candidateId: string;
  readonly mentionText: string;
  readonly proposedType: SemanticEntityType;
  readonly sourceSpan: SemanticSourceSpan;
  readonly resolution:
    | { readonly status: "EXISTING"; readonly entityId: string }
    | { readonly status: "NEW"; readonly proposedName: string }
    | { readonly status: "AMBIGUOUS"; readonly candidates: readonly EntityResolutionCandidate[] }
    | { readonly status: "UNRESOLVED" };
}

export interface PredicateCanonicalizationResult {
  readonly predicateId: string | null;
  readonly residualMeaning?: string;
  readonly semanticCoverage: "FULL" | "PARTIAL" | "UNRESOLVED";
  readonly qualifiers?: Readonly<Record<string, unknown>>;
}

export interface OpenClaimCandidate {
  readonly id: string;
  readonly subjectEntityRef: SemanticEntityRef;
  readonly rawPredicate: string;
  readonly object: SemanticObjectRef;
  readonly rawQualifiers: Readonly<Record<string, unknown>>;
  readonly assertion: AssertionContext;
  readonly sourceSpans: readonly SemanticSourceSpan[];
  readonly canonicalization?: PredicateCanonicalizationResult;
}

export interface SemanticStateChange {
  readonly entityRef: SemanticEntityRef;
  readonly stateKey: string;
  readonly fromValue?: string;
  readonly toValue: string;
}

export interface NarrativeEventFrame {
  readonly eventId: string;
  readonly eventType: string;
  readonly assertion: AssertionContext;
  readonly participants: readonly { readonly entityRef: SemanticEntityRef; readonly role: "ACTOR" | "PATIENT" | "EXPERIENCER" | "RECIPIENT" | "LOCATION" | "INSTRUMENT" | "OBJECT" | "SOURCE" | "DESTINATION" | "OTHER" }[];
  readonly temporal: { readonly narrativeBoundary?: NarrativeBoundary; readonly explicitTimeText?: string };
  readonly stateChanges: readonly SemanticStateChange[];
  readonly sourceSpans: readonly SemanticSourceSpan[];
}

export interface NarrativeProposition {
  readonly propositionId: string;
  readonly subject: SemanticEntityRef;
  readonly predicateId: string;
  readonly object: SemanticObjectRef;
  readonly canonicalText: string;
}

export type PropositionDetermination = "SUPPORTED" | "CONTRADICTED" | "DISPUTED" | "UNKNOWN" | "NOT_APPLICABLE";
export interface PropositionAssessment {
  readonly propositionId: string;
  readonly determination: PropositionDetermination;
  readonly revisionVector: RevisionVector;
  readonly validFrom?: NarrativeBoundary;
  readonly validUntil?: NarrativeBoundary;
  readonly evidenceRefs: readonly string[];
}

export interface KnowledgeAcquisition {
  /** Stable identity of this knowledge transition within one interpretation. */
  readonly candidateId: string;
  readonly characterEntityId: string;
  readonly propositionId: string;
  readonly fromState: EpistemicState;
  readonly toState: EpistemicState;
  readonly channel: "DIRECT_OBSERVATION" | "TOLD_BY" | "READ" | "INFERRED" | "MEMORY" | "AUTHOR_INITIAL_STATE" | "OTHER";
  readonly sourceEventId?: string;
  readonly informerEntityId?: string;
  readonly boundary: NarrativeBoundary;
  readonly sourceSpans: readonly SemanticSourceSpan[];
}

export interface SemanticInterpretation {
  readonly entities: readonly SemanticEntityCandidate[];
  readonly claims: readonly OpenClaimCandidate[];
  readonly events: readonly NarrativeEventFrame[];
  readonly knowledgeChanges: readonly KnowledgeAcquisition[];
  /** Optional explicit proposition table; legacy claims are also proposition IDs. */
  readonly propositions?: readonly NarrativeProposition[];
  readonly coverage: "FULL" | "PARTIAL";
  readonly schemaVersion: string;
  readonly recipeVersion: string;
}

export interface SemanticAnalysisCacheRecord {
  readonly projectId: string;
  readonly branchId: string;
  readonly cacheKey: string;
  readonly sourceContentHash: string;
  readonly schemaVersion: string;
  readonly recipeVersion: string;
  readonly modelProfileId: string;
  readonly modelName: string;
  readonly correctionVersion: string;
  readonly entityResolutionVersion: string;
  readonly predicateRegistryVersion: string;
  readonly interpretation: SemanticInterpretation | null;
  readonly state: "READY" | "FAILED";
  readonly error?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SemanticInterpretationOverride {
  readonly overrideId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly sourceContentHash: string;
  readonly sourceRevisionId?: string;
  readonly sourceSpan: SemanticSourceSpan;
  readonly candidateKind: "ENTITY" | "CLAIM" | "EVENT" | "KNOWLEDGE";
  readonly candidateFingerprint: string;
  /** Durable link to the exact analysis/candidate that the author corrected. */
  readonly analysisRunId?: string;
  readonly candidateId?: string;
  readonly interpretationVersion?: string;
  readonly correction: SemanticInterpretationCorrection;
  readonly createdAt: number;
}

export type SemanticInterpretationCorrection =
  | { readonly resolution: Record<string, unknown>; readonly entityId?: string }
  | { readonly assertion: Partial<AssertionContext> }
  | {
      readonly toState: EpistemicState;
      readonly channel?: KnowledgeAcquisition["channel"];
      readonly holderEntityId?: string;
      readonly propositionId?: string;
    };
