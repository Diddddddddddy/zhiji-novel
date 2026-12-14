import type {
  NarrativeScope,
  ProjectBranch,
  Actor,
  WorkingDraft,
  SourceRevision,
  AuthoringState,
  EvidenceAnchor,
  CanonEvent,
  HardNarrativeState,
  NarrativeBoundary,
  ActiveNarrativeRevision,
  NarrativeRevision,
  ImpactReport,
  PreviewCompileInput,
  ValidatedChangeSetProposal
} from "./index.js";
import type { WorkspaceArtifact, DesignRevision, DesignProposal } from "./workspace-design.js";
import type { PlanRevision, PlanProposal, PlanAlternative } from "./plan.js";
import type { RealizationReport, PlanDriftReport } from "./realization.js";
import type { TemporalEvent, CharacterKnowledge, ReaderKnowledge } from "./temporal-knowledge.js";
import type { ContextPackage, ContextProfile, NarrativeExploreQuery, NarrativeExploreResult } from "./context.js";
import type { DurableOperation, OperationEvent, OperationStatus } from "./operations.js";
import type { LogicalRole, ReviewFinding } from "./agent.js";

export const AUTHORING_STATUS_BADGES = [
  "WORKING_DRAFT",
  "SUBMITTED",
  "ACCEPTED",
  "ACTIVE_CANON"
] as const;
export type AuthoringStatusBadge = (typeof AUTHORING_STATUS_BADGES)[number];

export const KNOWLEDGE_VIEW_CATEGORIES = [
  "WORLD_TRUTH",
  "CHARACTER_KNOWLEDGE",
  "READER_KNOWLEDGE",
  "AUTHOR_SECRET"
] as const;
export type KnowledgeViewCategory = (typeof KNOWLEDGE_VIEW_CATEGORIES)[number];

export interface EvidenceTraceItem {
  readonly factId: string;
  readonly factDescription: string;
  readonly provenanceRevisionId: string;
  readonly canonEventId?: string;
  readonly evidenceAnchorId?: string;
  readonly sourceRevisionId?: string;
  readonly quotedSnippet?: string;
  readonly namespace: "CANON" | "DESIGN" | "PLAN" | "WORKSPACE";
}

export interface KnowledgeViewItem {
  readonly id: string;
  readonly category: KnowledgeViewCategory;
  readonly subject: string;
  readonly content: string;
  readonly visibleTo?: readonly string[];
  readonly withholdingReason?: string;
}

export interface StudioServiceClient {
  // Source & Draft
  getWorkingDraft(scope: NarrativeScope): Promise<WorkingDraft | null>;
  updateWorkingDraft(input: {
    scope: NarrativeScope;
    title: string;
    content: string;
    authoringState?: AuthoringState;
    expectedDraftVersion: number;
    actor: Actor;
    operationId: string;
  }): Promise<WorkingDraft>;
  submitSourceRevision(input: {
    scope: NarrativeScope;
    actor: Actor;
    operationId: string;
  }): Promise<SourceRevision>;
  getSourceRevision(id: string): Promise<SourceRevision | null>;
  listSourceRevisions(scope: NarrativeScope): Promise<readonly SourceRevision[]>;

  // Narrative State & Evidence
  getHardState(scope: ProjectBranch): Promise<HardNarrativeState>;
  getStateAtBoundary(scope: ProjectBranch, boundary: NarrativeBoundary): Promise<HardNarrativeState>;
  getEvidenceAnchor(id: string): Promise<EvidenceAnchor | null>;
  listCanonEvents(narrativeRevisionId: string): Promise<readonly CanonEvent[]>;
  getActiveNarrativeRevision?(scope: ProjectBranch): Promise<ActiveNarrativeRevision | null>;
  getNarrativeRevision?(id: string): Promise<NarrativeRevision | null>;

  // Knowledge & Temporal
  listTemporalEvents(scope: ProjectBranch): Promise<readonly TemporalEvent[]>;
  getCharacterKnowledge(
    scope: ProjectBranch,
    characterEntityId: string,
    propositionId: string,
    boundary?: { canonRevisionId?: string; boundaryChapterId?: string }
  ): Promise<CharacterKnowledge | null>;
  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): Promise<readonly CharacterKnowledge[]>;
  getReaderKnowledge(
    scope: ProjectBranch,
    propositionId: string,
    boundary?: { canonRevisionId?: string; boundaryChapterId?: string }
  ): Promise<ReaderKnowledge | null>;
  listReaderKnowledge(scope: ProjectBranch): Promise<readonly ReaderKnowledge[]>;

  // Design & Plan
  getCurrentDesignRevision(scope: ProjectBranch): Promise<DesignRevision | null>;
  getCurrentPlanRevision(scope: ProjectBranch): Promise<PlanRevision | null>;
  getRealizationReport(scope: ProjectBranch, chapterId: string): Promise<RealizationReport | null>;
  listPlanDriftReports(scope: ProjectBranch): Promise<readonly PlanDriftReport[]>;

  // Context & Explore
  compileContext(input: {
    scope: ProjectBranch;
    profile: ContextProfile;
    boundaryChapterId: string;
    povCharacterEntityId?: string;
  }): Promise<ContextPackage>;
  explore(input: NarrativeExploreQuery): Promise<NarrativeExploreResult>;

  // Compile & Impact Read Surfaces (Section 12 & Scenario 17)
  previewImpact?(proposal: ValidatedChangeSetProposal): Promise<ImpactReport>;
  getImpactReport?(id: string): Promise<ImpactReport | null>;
  compilePreview?(input: PreviewCompileInput): Promise<any>;

  // Agent Task Center Foundation (Section 13 & Scenario 18)
  listOperations?(filter?: { status?: OperationStatus; role?: LogicalRole; scope?: ProjectBranch } | ProjectBranch): Promise<readonly DurableOperation[]>;
  getOperation?(operationId: string): Promise<DurableOperation | null>;
  pauseOperation?(operationId: string): Promise<void>;
  resumeOperation?(operationId: string): Promise<void>;
  cancelOperation?(operationId: string): Promise<void>;
  subscribeOperationEvents?(operationId: string, listener: (event: OperationEvent) => void): () => void;

  // Connectivity / Availability (Scenario 4)
  isAvailable?(): Promise<boolean>;

  // Unified Author Review & Acceptance (W3-L04)
  listReviewItems?(scope: ProjectBranch): Promise<readonly AuthorReviewItem[]>;
  acceptReviewItem?(input: { itemId: string; actor: Actor; operationId: string }): Promise<void>;
  rejectReviewItem?(input: { itemId: string; actor: Actor; reason: string }): Promise<void>;
  resolveFinding?(input: FindingResolutionInput): Promise<void>;
  getRevisionHistory?(scope: ProjectBranch): Promise<readonly RevisionHistoryItem[]>;
}

export const REVIEW_ITEM_TYPES = [
  "DESIGN_PROPOSAL",
  "PLAN_PROPOSAL",
  "MANUSCRIPT_SOURCE",
  "CRITIC_FINDING",
  "REPLAN_PROPOSAL",
  "RETCON_PROPOSAL",
  "REVISION_PROPOSAL",
  "WORKSPACE_PROMOTION",
  "PLAN_ALTERNATIVE_PROMOTION",
  "COMPILER_FINDING",
  "IMPACT_FINDING",
  "RESTORATION"
] as const;
export type ReviewItemType = (typeof REVIEW_ITEM_TYPES)[number];

export const PROVENANCE_KINDS = [
  "HUMAN",
  "AGENT",
  "HUMAN_EDITED_AGENT_OUTPUT",
  "MIXED"
] as const;
export type ProvenanceKind = (typeof PROVENANCE_KINDS)[number];

export interface AuthorReviewItem {
  readonly id: string;
  readonly type: ReviewItemType;
  readonly operationId?: string | undefined;
  readonly sourceActor: Actor;
  readonly sourceRole?: LogicalRole | undefined;
  readonly scope: ProjectBranch & { chapterId?: string | undefined };
  readonly baseRevisionId: string | null;
  readonly title: string;
  readonly semanticSummary: string;
  readonly isBlocking: boolean;
  readonly findings?: readonly ReviewFinding[] | undefined;
  readonly availableActions: readonly ("ACCEPT" | "REJECT" | "REVISE" | "DEFER")[];
  readonly payload: Record<string, unknown>;
  readonly createdAt: number;
}

export interface DesignSemanticDiff {
  readonly addedArtifacts: readonly { readonly id: string; readonly name: string; readonly domain: string }[];
  readonly updatedArtifacts: readonly { readonly id: string; readonly name: string; readonly changes: string }[];
  readonly removedArtifactIds: readonly string[];
  readonly constraintChanges: readonly string[];
  readonly visibilityChanges: readonly string[];
  readonly summary: string;
}

export interface PlanSemanticDiff {
  readonly addedArcs: readonly string[];
  readonly addedPlotNodes: readonly { readonly id: string; readonly title: string }[];
  readonly modifiedChapters: readonly string[];
  readonly dependencyChanges: readonly string[];
  readonly affectedRegion: string;
  readonly summary: string;
}

export interface ManuscriptSemanticDiff {
  readonly chapterId: string;
  readonly previousContent: string;
  readonly proposedContent: string;
  readonly wordCountDiff: number;
  readonly criticFindings: readonly ReviewFinding[];
  readonly summary: string;
}

export interface FindingResolutionInput {
  readonly reviewItemId: string;
  readonly findingId: string;
  readonly scope: ProjectBranch;
  readonly operationId: string;
  readonly resolutionType: "AUTHOR_DECISION" | "REVISE_MANUSCRIPT" | "RETCON" | "DEFER_DECISION";
  readonly actor: Actor;
  readonly note?: string | undefined;
}

export interface RevisionHistoryItem {
  readonly revisionId: string;
  readonly revisionType: "CANON" | "DESIGN" | "PLAN" | "SOURCE";
  readonly revisionNumber?: number | undefined;
  readonly actor: Actor;
  readonly provenanceKind: ProvenanceKind;
  readonly provenanceDetail: string;
  readonly timestamp: number;
  readonly summary: string;
  readonly isActive: boolean;
}


