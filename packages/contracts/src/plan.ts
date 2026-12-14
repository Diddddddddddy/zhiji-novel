import type { Actor, NarrativeScope, ProjectBranch } from "./index.js";

export const ARC_TYPES = [
  "CHARACTER",
  "RELATIONSHIP",
  "MYSTERY",
  "CONFLICT",
  "QUEST",
  "POLITICAL",
  "ROMANCE",
  "FACTION",
  "POWER_PROGRESSION",
  "CUSTOM"
] as const;
export type ArcType = (typeof ARC_TYPES)[number];

export const PLAN_MATURITY_STATES = [
  "STRUCTURAL",
  "OUTLINED",
  "DETAILED",
  "SCENE_PLANNED"
] as const;
export type PlanMaturity = (typeof PLAN_MATURITY_STATES)[number];

export const PLAN_CONSTRAINT_TYPES = [
  "REQUIRES",
  "BEFORE",
  "AFTER",
  "MUTUALLY_EXCLUSIVE",
  "REQUIRES_KNOWLEDGE",
  "REQUIRES_STATE",
  "PREFER_BEFORE",
  "PREFER_AFTER",
  "PACING_DISTANCE",
  "PROXIMITY",
  "AVOID_OVERLAP"
] as const;
export type PlanConstraintType = (typeof PLAN_CONSTRAINT_TYPES)[number];

export type PlanConstraintKind = "HARD_CONSTRAINT" | "SOFT_PREFERENCE";

export interface PlanConstraint {
  readonly id: string;
  readonly kind: PlanConstraintKind;
  readonly constraintType: PlanConstraintType;
  readonly description: string;
  readonly sourceArtifactId?: string;
  readonly targetArtifactId?: string;
  readonly parameters?: Record<string, unknown>;
}

export interface BookContract {
  readonly id: string;
  readonly title: string;
  readonly premise: string;
  readonly theme: string;
  readonly targetVolumes: number;
  readonly hardConstraints: readonly PlanConstraint[];
  readonly softPreferences: readonly PlanConstraint[];
}

export interface ChapterRange {
  readonly start: number;
  readonly end: number;
}

export interface VolumeContract {
  readonly id: string;
  readonly bookId: string;
  readonly volumeNumber: number;
  readonly title: string;
  readonly theme: string;
  readonly entryCondition: string;
  readonly exitCondition: string;
  readonly milestones: readonly string[];
  readonly targetChapterRange: ChapterRange;
  readonly hardConstraints: readonly PlanConstraint[];
}

export interface StoryArc {
  readonly id: string;
  readonly arcType: ArcType;
  readonly title: string;
  readonly goal: string;
  readonly entryConditions: readonly string[];
  readonly exitConditions: readonly string[];
  readonly entityIds: readonly string[];
  readonly plotNodeIds: readonly string[];
  readonly status: "ACTIVE" | "COMPLETED" | "ABANDONED";
}

export interface ChapterPlacement {
  readonly exactChapterNumber?: number;
  readonly chapterRange?: ChapterRange;
}

/** A machine-checkable plan atom. Natural language remains in the adjacent residual fields. */
export interface PlanSemanticAtom {
  readonly id?: string;
  readonly subjectEntityId?: string;
  readonly predicateId: string;
  readonly objectEntityId?: string;
  readonly objectValue?: string;
  readonly qualifiers?: Readonly<Record<string, unknown>>;
  readonly temporal?: Readonly<Record<string, unknown>>;
}

export interface PlotNode {
  readonly id: string;
  readonly arcId: string;
  readonly title: string;
  readonly intent: string;
  readonly preconditions: readonly string[];
  readonly expectedEffects: readonly string[];
  readonly requiredOutcomes: readonly string[];
  readonly forbiddenOutcomes: readonly string[];
  readonly conditions?: readonly PlanSemanticAtom[];
  readonly effects?: readonly PlanSemanticAtom[];
  readonly outcomes?: readonly PlanSemanticAtom[];
  readonly forbiddenOutcomeAtoms?: readonly PlanSemanticAtom[];
  readonly dependencies: readonly string[]; // IDs of prerequisite PlotNodes
  readonly unlocks: readonly string[];
  readonly chapterPlacement?: ChapterPlacement;
}

export interface SceneDetail {
  readonly sceneNumber: number;
  readonly title: string;
  readonly beatSummary: string;
  /** Optional planning handoff fields used by Writer generation. */
  readonly conflict?: string;
  readonly change?: string;
  readonly characterKnowledge?: string;
  readonly comicBeat?: string;
  readonly noJokeZone?: boolean;
}

export interface ChapterContract {
  readonly id: string;
  readonly chapterNumber: number;
  readonly primaryArcId: string;
  readonly supportingArcIds: readonly string[];
  readonly plotNodeIds: readonly string[];
  readonly povCharacterEntityId: string;
  readonly chapterGoal: string;
  readonly progressionAmount: number;
  readonly stoppingPoint: string;
  readonly scenes?: readonly SceneDetail[];
}

export interface PlanRevision {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly revisionNumber: number;
  readonly parentRevisionId: string | null;
  readonly bookContract: BookContract;
  readonly volumeContracts: readonly VolumeContract[];
  readonly storyArcs: readonly StoryArc[];
  readonly plotNodes: readonly PlotNode[];
  readonly chapterContracts: readonly ChapterContract[];
  readonly maturity: PlanMaturity;
  readonly actor: Actor;
  readonly operationId: string;
  readonly createdAt: number;
  readonly isCurrentAccepted: boolean;
}

export interface PlanChangeSet {
  readonly baseRevisionId: string | null;
  readonly bookContract?: BookContract;
  readonly addedVolumes?: readonly VolumeContract[];
  readonly updatedVolumes?: readonly VolumeContract[];
  readonly removedVolumeIds?: readonly string[];
  readonly addedArcs?: readonly StoryArc[];
  readonly updatedArcs?: readonly StoryArc[];
  readonly removedArcIds?: readonly string[];
  readonly addedPlotNodes?: readonly PlotNode[];
  readonly updatedPlotNodes?: readonly PlotNode[];
  readonly removedPlotNodeIds?: readonly string[];
  readonly addedChapterContracts?: readonly ChapterContract[];
  readonly updatedChapterContracts?: readonly ChapterContract[];
  readonly removedChapterContractIds?: readonly string[];
  readonly maturity?: PlanMaturity;
}

export interface PlanProposal {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly baseRevisionId: string | null;
  readonly changeSet: PlanChangeSet;
  readonly actor: Actor;
  readonly operationId: string;
  readonly status: "PROPOSED" | "ACCEPTED" | "REJECTED";
  readonly createdAt: number;
}

export interface ProposePlanChangeInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly baseRevisionId: string | null;
  readonly changeSet: PlanChangeSet;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface AcceptPlanProposalInput {
  readonly proposalId: string;
  readonly actor: Actor;
  readonly operationId: string;
  readonly expectedCurrentRevisionId: string | null;
}

export interface PlanAlternative {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly basePlanRevisionId: string;
  readonly title: string;
  readonly description: string;
  readonly overlayChangeSet: PlanChangeSet;
  readonly status: "DRAFT" | "PROMOTED" | "REJECTED";
  readonly actor: Actor;
  readonly createdAt: number;
}

export interface CreatePlanAlternativeInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly basePlanRevisionId: string;
  readonly title: string;
  readonly description: string;
  readonly overlayChangeSet: PlanChangeSet;
  readonly actor: Actor;
  readonly operationId: string;
}

export interface PlanBoundaryState {
  readonly boundaryId: string;
  readonly chapterNumber: number;
  readonly expectedCharacterStates: readonly { readonly entityId: string; readonly stateDesc: string }[];
  readonly expectedLocationStates: readonly { readonly locationEntityId: string; readonly stateDesc: string }[];
  readonly expectedItemOwnerships: readonly { readonly itemEntityId: string; readonly ownerEntityId: string }[];
  readonly activeArcIds: readonly string[];
  readonly timestamp: number;
}
