import type { StudioSurface, WorkingContextBaseRevisions } from "./working-context.js";

export type ArtifactKind =
  | "DESIGN_PROPOSAL"
  | "PLAN_PROPOSAL"
  | "WORKING_DRAFT_CANDIDATE"
  | "REVIEW_FINDING"
  | "REVISION_PROPOSAL"
  | "RESEARCH_ARTIFACT";

export type ArtifactWorkbenchState =
  | "OPEN"
  | "PREPARED"
  | "APPLYING"
  | "APPLIED"
  | "DISMISSED"
  | "STALE"
  | "FAILED";

export type ArtifactApplyAttemptState = "PREPARED" | "APPLYING" | "APPLIED" | "FAILED" | "NEEDS_REPREPARE";

export interface NarrativeArtifact {
  readonly artifactId: string;
  readonly sessionId: string;
  readonly operationId?: string | undefined;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly state: ArtifactWorkbenchState;
  readonly baseSnapshotId?: string | undefined;
  readonly baseWorkingVersion?: number | undefined;
  readonly baseRevisions: WorkingContextBaseRevisions;
  readonly payload: Record<string, unknown>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateArtifactInput {
  readonly sessionId: string;
  readonly operationId?: string | undefined;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly baseSnapshotId?: string | undefined;
  readonly baseWorkingVersion?: number | undefined;
  readonly baseRevisions: WorkingContextBaseRevisions;
  readonly payload: Record<string, unknown>;
}

export interface ArtifactApplyResult {
  readonly success: boolean;
  readonly isStale: boolean;
  readonly targetSurface: StudioSurface;
  readonly appliedPayload?: Record<string, unknown> | undefined;
  readonly requiresRebase?: boolean | undefined;
  readonly message?: string | undefined;
  readonly applyId?: string | undefined;
  readonly resultSnapshotId?: string | undefined;
}

export interface ArtifactApplyPreparation {
  readonly applyId: string;
  readonly artifactId: string;
  readonly targetSurface: StudioSurface;
  readonly targetObjectType: string;
  readonly targetObjectId: string;
  readonly expectedWorkingVersion: number;
  readonly expectedContentHash?: string | undefined;
  readonly baseSnapshotId: string;
  readonly scope: {
    readonly projectId: string;
    readonly branchId: string;
  };
  readonly selectionHash?: string | undefined;
  readonly appliedPayload: Record<string, unknown>;
  readonly dependencies: readonly string[];
  /** Hash of the complete non-authoritative result when it can be computed from the contract. */
  readonly expectedResultContentHash?: string | undefined;
  /** Text hash is used for rich-text manuscript reducers whose document JSON is editor-owned. */
  readonly expectedResultTextHash?: string | undefined;
  readonly expectedResultWorkingVersion?: number | undefined;
}

export interface ArtifactApplyResultReceipt {
  readonly applyId: string;
  readonly receiptId: string;
  readonly resultSnapshotId: string;
  readonly resultWorkingVersion: number;
  readonly resultContentHash: string;
  readonly workingCopyId?: string | undefined;
}

/** Durable apply state exposed for crash recovery; never a client authority. */
export interface ArtifactApplyAttemptView {
  readonly applyId: string;
  readonly receiptId: string | null;
  readonly artifactId: string;
  readonly state: ArtifactApplyAttemptState;
  readonly preparation: ArtifactApplyPreparation | null;
  readonly resultSnapshotId: string | null;
  readonly resultWorkingVersion: number | null;
  readonly resultContentHash: string | null;
  readonly message: string | null;
}
