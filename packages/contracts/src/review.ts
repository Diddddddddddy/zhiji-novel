import type { Actor, ProjectBranch } from "./index.js";
import type { LogicalRole, ReviewFinding } from "./agent.js";
import type { FindingResolutionInput, ReviewItemType } from "./studio.js";

export const REVIEW_DECISION_STATUSES = [
  "RECEIVED",
  "APPLYING",
  "APPLIED",
  "FINALIZED",
  "REJECTED"
] as const;
export type ReviewDecisionStatus = (typeof REVIEW_DECISION_STATUSES)[number];

export const REVIEW_ITEM_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "REJECTED",
  "RESOLVED"
] as const;
export type ReviewItemStatus = (typeof REVIEW_ITEM_STATUSES)[number];

export interface ReviewItemRecord {
  readonly id: string;
  readonly type: ReviewItemType;
  readonly targetId: string;
  readonly scope: ProjectBranch & { readonly chapterId?: string | undefined };
  readonly baseRevisionId: string | null;
  readonly operationId?: string | undefined;
  readonly sourceActor: Actor;
  readonly sourceRole?: LogicalRole | undefined;
  readonly title: string;
  readonly semanticSummary: string;
  readonly isBlocking: boolean;
  readonly findings?: readonly ReviewFinding[] | undefined;
  readonly availableActions: readonly ("ACCEPT" | "REJECT" | "REVISE" | "DEFER")[];
  readonly payload: Record<string, unknown>;
  readonly status: ReviewItemStatus;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ReviewDecisionRecord {
  readonly id: string; // Unique command identity
  readonly reviewItemId: string;
  readonly actor: Actor;
  readonly action: "ACCEPT" | "REJECT" | "RESOLVE_FINDING";
  readonly status: ReviewDecisionStatus;
  readonly reason?: string | undefined;
  readonly resolution?: FindingResolutionInput | undefined;
  readonly authorityResultId?: string | undefined;
  readonly operationId?: string | undefined;
  readonly error?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ReviewStore {
  createReviewItem(item: ReviewItemRecord): void;
  getReviewItem(id: string): ReviewItemRecord | null;
  listReviewItems(scope: ProjectBranch, filter?: { readonly status?: ReviewItemStatus | undefined }): readonly ReviewItemRecord[];
  updateReviewItemStatus(id: string, status: ReviewItemStatus, updatedAt: number): void;
  updateReviewItemFindings?(id: string, findings: readonly ReviewFinding[], updatedAt: number): void;
  recordDecision(decision: ReviewDecisionRecord): void;
  updateDecision(id: string, update: Partial<ReviewDecisionRecord>): void;
  getDecision(id: string): ReviewDecisionRecord | null;
  getDecisionsForItem(reviewItemId: string): readonly ReviewDecisionRecord[];
}
