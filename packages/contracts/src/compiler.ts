import type { Actor, NarrativeScope, ProjectBranch, Provenance } from "./index.js";
import type { CompilerAttestation } from "./attestation.js";
import type { EpistemicState } from "./temporal-knowledge.js";
import type { KnowledgeAcquisition } from "./semantic.js";

export const COMPILE_AUTHORITY_BASES = [
  "EXPLICIT_TEXT",
  "AUTHOR_DECISION",
  "DETERMINISTIC_DERIVATION",
  "LLM_INFERENCE"
] as const;
export type AuthorityBasis = (typeof COMPILE_AUTHORITY_BASES)[number];

export const VALIDATION_SEVERITIES = ["BLOCKING", "REVIEW_REQUIRED", "WARNING"] as const;
export type ValidationSeverity = (typeof VALIDATION_SEVERITIES)[number];

export const RESOLUTION_KINDS = [
  "AUTHOR_DECISION",
  "REVISE_MANUSCRIPT",
  "RETCON_INTENTIONAL_CHANGE",
  "MARK_AS_SOFT",
  "DEFER"
] as const;
export type ResolutionKind = (typeof RESOLUTION_KINDS)[number];

export const COMPILE_LIFECYCLE_STATES = [
  "DIRTY",
  "COMPILING",
  "REVIEW_REQUIRED",
  "COMPLETE",
  "PARTIAL",
  "FAILED",
  "STALE"
] as const;
export type CompileLifecycleState = (typeof COMPILE_LIFECYCLE_STATES)[number];

export interface CompileProvenance {
  knowledgeDecisionReferences?: readonly import("./semantic.js").KnowledgeAuthorDecision[];
  compilerVersion: string;
  extractorVersion: string;
  /** Semantic audit material reused by formal compile; never an authority source. */
  semanticSourceContentHash?: string;
  semanticOverrideIds?: readonly string[];
  modelProvider?: string;
  modelName?: string;
  promptVersion?: string;
  createdAt: number;
  compilerAttestation?: CompilerAttestation;
}

export interface CandidateMention {
  id: string;
  startOffset: number;
  endOffset: number;
  text: string;
  matchedEntityId?: string | null;
  isAmbiguous?: boolean;
  /** Candidate stable IDs considered during formal identity resolution. */
  candidateEntityIds?: string[];
  /** Present only when a scope-bounded resolver selected one stable identity. */
  resolvedEntityId?: string | null;
  role?: string;
  /** Candidate and payload slot that require this mention's stable identity. */
  candidateId?: string;
  payloadKey?: string;
}

export interface ResolvedIdentityBinding {
  id: string;
  mentionId: string;
  entityId: string;
  mentionText: string;
  sourceRange: { startOffset: number; endOffset: number };
  evidenceAnchorId: string;
  candidateEntityIds: string[];
  candidateId: string;
  payloadKey: string;
}

export interface CandidateIdentityReference {
  payloadKey: string;
  mentionText: string;
  sourceRange: { startOffset: number; endOffset: number };
}

export interface CandidateEntity {
  id: string;
  type: string;
  displayName: string;
  aliases: string[];
}

export interface HardCanonCandidate {
  id: string;
  eventType: "CharacterLocationChanged" | "CharacterLifeStatusChanged" | "ItemOwnershipTransferred" | "FactionMembershipChanged" | string;
  payload: Record<string, unknown>;
  authorityBasis: "EXPLICIT_TEXT" | "AUTHOR_DECISION" | "DETERMINISTIC_DERIVATION";
  evidenceAnchorId: string;
  sourceRange: { startOffset: number; endOffset: number };
  confidence: number;
  riskLevel?: "LOW" | "HIGH";
  /** Prose references awaiting M05 identity resolution. Never contains a stable-ID claim. */
  identityReferences?: CandidateIdentityReference[];
}

export interface SoftSemanticAssertion {
  id: string;
  assertionType: string;
  payload: Record<string, unknown>;
  authorityBasis: "LLM_INFERENCE";
  evidenceAnchorId: string;
  sourceRange: { startOffset: number; endOffset: number };
  confidence: number;
  interpretiveNotes?: string;
}

export interface KnowledgeCandidate {
  id: string;
  holderEntityId: string;
  knownFactKey: string;
  confidence: number;
  evidenceAnchorId: string;
  /** Stable proposition identity; epistemic state is never encoded in knownFactKey. */
  propositionId?: string;
  epistemicState?: EpistemicState;
  acquisitionChannel?: KnowledgeAcquisition["channel"];
  sourceInterpretationId?: string;
}

export interface TemporalCandidate {
  id: string;
  temporalRelation: string;
  timeAnchor?: string;
  confidence: number;
  evidenceAnchorId: string;
}

export interface FindingResolution {
  kind: ResolutionKind;
  actor: Actor;
  detail: string;
  decisionId: string;
  resolvedAt: number;
  /** Stable reference to the immutable decision record when formal material uses it. */
  persistedDecisionId?: string;
}

export interface FindingDecision {
  id: string;
  findingId: string;
  bundleId: string;
  proposalId: string;
  sourceRevisionId: string;
  kind: ResolutionKind;
  actor: Actor;
  detail: string;
  revalidationStatus: "VALID" | "INVALID" | "PENDING";
  selectedEntityId?: string;
  targetMaterialDigest: string;
  validationBaseline: { canonRevisionId: string | null };
  createdAt: number;
}

export interface CreateFindingDecisionInput {
  findingId: string;
  bundleId: string;
  proposalId: string;
  sourceRevisionId: string;
  kind: ResolutionKind;
  detail: string;
  operationId: string;
  actor: Actor;
  selectedEntityId?: string;
}

export interface FindingDecisionEvaluation {
  decisionId: string;
  status: "VALID" | "INVALID";
  reason: string;
  selectedEntityId?: string;
}

export interface ValidationFinding {
  id: string;
  severity: ValidationSeverity;
  code: string;
  message: string;
  candidateId?: string | null;
  resolution?: FindingResolution | null;
}

export interface CandidateBundle {
  id: string;
  compileOperationId: string;
  sourceRevisionId: string | null; // null if preview compile from draft
  draftScope?: NarrativeScope | null;
  isPreview: boolean;
  lifecycleState: CompileLifecycleState;
  provenance: CompileProvenance;
  mentions: CandidateMention[];
  entities: CandidateEntity[];
  hardCanonCandidates: HardCanonCandidate[];
  softSemanticAssertions: SoftSemanticAssertion[];
  knowledgeCandidates: KnowledgeCandidate[];
  temporalCandidates: TemporalCandidate[];
  findings: ValidationFinding[];
  createdAt: number;
}

export interface ValidatedChangeSetProposal {
  id: string;
  compileOperationId: string;
  sourceRevisionId: string;
  scope: ProjectBranch;
  chapterId: string;
  hardCanonCandidates: HardCanonCandidate[];
  softSemanticAssertions: SoftSemanticAssertion[];
  identityBindings: ResolvedIdentityBinding[];
  retainedWarnings: ValidationFinding[];
  unresolvedFindings: ValidationFinding[];
  isEligibleForCommit: boolean;
  isPreview: boolean;
  provenance: CompileProvenance;
  materialVersion?: 1 | 2 | 3;
  validationBaseline?: { canonRevisionId: string | null };
  findingDecisionIds?: Record<string, string>;
  findingDecisionEvaluations?: Record<string, FindingDecisionEvaluation>;
  /** Stable identity of the complete formal compile request for fail-closed retries. */
  compileRequestFingerprint?: string;
  createdAt: number;
}

export interface FormalCompileInput {
  sourceRevisionId: string;
  operationId: string;
  actor: Actor;
  compilerVersion?: string;
  extractorVersion?: string;
  modelProvider?: string;
  modelName?: string;
  promptVersion?: string;
  resolutions?: Record<string, FindingResolution>;
  /** Durable Finding Decision references. Legacy inline resolutions are non-authoritative. */
  findingDecisionIds?: Record<string, string>;
  /** Optional confirmed Chapter Audit that must match this Source revision exactly. */
  semanticAnalysisRunId?: string;
  semanticInterpretationVersion?: string;
}

export interface ResolutionValidationState {
  sourceRevisionId: string;
  selectedEntityInScope?: boolean;
  selectedEntityAllowed?: boolean;
  allowSoftConversion?: boolean;
}

export interface ResolutionEvaluation {
  resolved: boolean;
  reason:
    | "RESOLVED"
    | "NO_DECISION"
    | "TARGET_MISMATCH"
    | "NOT_REVALIDATED"
    | "ACTOR_NOT_AUTHORIZED"
    | "DEFERRED"
    | "NEW_MATERIAL_REQUIRED"
    | "DECISION_KIND_NOT_ALLOWED"
    | "IDENTITY_SELECTION_INVALID";
}

/** Shared W1-L02 v0.2 eligibility rule for Compiler precheck and Canon gate. */
export function evaluateResolution(
  finding: Pick<ValidationFinding, "id" | "severity" | "code">,
  decision: FindingDecision | null | undefined,
  state: ResolutionValidationState
): ResolutionEvaluation {
  if (!decision) return { resolved: false, reason: "NO_DECISION" };
  if (decision.findingId !== finding.id || decision.sourceRevisionId !== state.sourceRevisionId) {
    return { resolved: false, reason: "TARGET_MISMATCH" };
  }
  if (decision.revalidationStatus !== "VALID") {
    return { resolved: false, reason: "NOT_REVALIDATED" };
  }
  if (decision.actor.kind !== "user") {
    return { resolved: false, reason: "ACTOR_NOT_AUTHORIZED" };
  }
  if (decision.kind === "DEFER") {
    return { resolved: false, reason: "DEFERRED" };
  }
  if (decision.kind === "REVISE_MANUSCRIPT" || decision.kind === "RETCON_INTENTIONAL_CHANGE") {
    return { resolved: false, reason: "NEW_MATERIAL_REQUIRED" };
  }
  if (decision.kind === "AUTHOR_DECISION") {
    if (
      (finding.code !== "AMBIGUOUS_IDENTITY" && finding.code !== "UNRESOLVED_IDENTITY") ||
      !decision.selectedEntityId ||
      state.selectedEntityInScope !== true ||
      state.selectedEntityAllowed !== true
    ) {
      return { resolved: false, reason: "IDENTITY_SELECTION_INVALID" };
    }
    return { resolved: true, reason: "RESOLVED" };
  }
  if (
    decision.kind === "MARK_AS_SOFT" &&
    finding.code !== "HARD_FACT_CONTRADICTION" &&
    state.allowSoftConversion === true
  ) {
    return { resolved: true, reason: "RESOLVED" };
  }
  return { resolved: false, reason: "DECISION_KIND_NOT_ALLOWED" };
}

export interface PreviewCompileInput {
  scope: NarrativeScope;
  content: string;
  operationId: string;
  actor: Actor;
  compilerVersion?: string;
  extractorVersion?: string;
  modelProvider?: string;
  modelName?: string;
  promptVersion?: string;
}

export interface ResolveFindingInput {
  findingId: string;
  resolution: FindingResolution;
  operationId: string;
  actor: Actor;
}

export interface Segment {
  startOffset: number;
  endOffset: number;
  text: string;
}

export function segmentText(content: string): Segment[] {
  const segments: Segment[] = [];
  if (!content) return segments;

  const regex = /[^\r\n]+((\r?\n)[^\r\n]+)*/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    const text = match[0].trim();
    if (text.length > 0) {
      const startOffset = match.index;
      const endOffset = startOffset + match[0].length;
      segments.push({ startOffset, endOffset, text: match[0] });
    }
  }

  if (segments.length === 0 && content.length > 0) {
    segments.push({ startOffset: 0, endOffset: content.length, text: content });
  }

  return segments;
}
