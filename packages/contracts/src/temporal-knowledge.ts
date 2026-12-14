import type { Actor, NarrativeScope, ProjectBranch } from "./index.js";

export const EPISTEMIC_STATES = [
  "UNKNOWN",
  "SUSPECTS",
  "BELIEVES",
  "KNOWS",
  "MISUNDERSTANDS"
] as const;
export type EpistemicState = (typeof EPISTEMIC_STATES)[number];

export const STORY_TIME_PRECISIONS = [
  "EXACT",
  "APPROXIMATE",
  "RANGE",
  "RELATIVE",
  "UNKNOWN"
] as const;
export type StoryTimePrecision = (typeof STORY_TIME_PRECISIONS)[number];

export const TEMPORAL_RELATIONS = [
  "BEFORE",
  "AFTER",
  "DURING",
  "OVERLAPS"
] as const;
export type TemporalRelation = (typeof TEMPORAL_RELATIONS)[number];

export const VISIBILITY_STATUSES = [
  "VISIBLE",
  "FORBIDDEN",
  "UNCERTAIN"
] as const;
export type VisibilityStatus = (typeof VISIBILITY_STATUSES)[number];

export interface KnowledgeProposition {
  readonly id: string;
  readonly subjectEntityId: string;
  readonly predicate: string;
  readonly objectEntityIdOrValue: string;
  readonly isWorldTruth: boolean;
}

export interface CharacterKnowledge {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly canonRevisionId: string;
  readonly characterEntityId: string;
  readonly propositionId: string;
  readonly state: EpistemicState;
  readonly effectiveChapterId: string;
  readonly sourceCanonEventId: string;
  readonly provenance?: Record<string, unknown>;
}

export interface ReaderKnowledge {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly canonRevisionId: string;
  readonly propositionId: string;
  readonly state: EpistemicState;
  readonly disclosedAtChapterId: string;
  readonly evidenceAnchorId?: string;
  readonly provenance?: Record<string, unknown>;
}

export interface StoryTimePoint {
  readonly precision: StoryTimePrecision;
  readonly timeValue?: string | number;
  readonly label?: string;
  readonly relativeAnchorEventId?: string;
  readonly offsetRelation?: TemporalRelation;
}

export interface TemporalEvent {
  readonly eventId: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly canonRevisionId: string;
  readonly storyTime: StoryTimePoint;
  readonly disclosureChapterId: string;
  readonly disclosureOffset: number;
}

export interface KnowledgeLeakEvaluation {
  readonly propositionId: string;
  readonly requestedByPovEntityId: string;
  readonly boundaryChapterId: string;
  readonly visibility: VisibilityStatus;
  readonly reason: string;
  readonly allowedRoles?: readonly string[];
}

export interface EvaluateKnowledgeLeakInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly canonRevisionId: string;
  readonly boundaryChapterId: string;
  readonly povCharacterEntityId: string;
  readonly propositionId: string;
}
