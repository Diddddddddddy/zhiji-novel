import type { ProjectBranch } from "./index.js";

export const DERIVED_WORK_KINDS = ["IMPACT", "KNOWLEDGE", "REALIZATION", "CONTEXT_INVALIDATION"] as const;
export type DerivedWorkKind = (typeof DERIVED_WORK_KINDS)[number];

export const DERIVED_WORK_STATUSES = ["QUEUED", "RUNNING", "COMPLETED", "FAILED"] as const;
export type DerivedWorkStatus = (typeof DERIVED_WORK_STATUSES)[number];

export interface DerivedWorkItem extends ProjectBranch {
  id: string;
  narrativeRevisionId: string;
  kind: DerivedWorkKind;
  status: DerivedWorkStatus;
  attempts: number;
  error: string | null;
  processedAt: number | null;
  createdAt: number;
}

export interface EnqueueDerivedWorkInput extends ProjectBranch {
  narrativeRevisionId: string;
  kinds?: DerivedWorkKind[];
}

export interface UpdateDerivedWorkStatusInput {
  id: string;
  status: DerivedWorkStatus;
  error?: string | null;
}

export interface DerivedReadiness {
  narrativeRevisionId: string;
  status: "READY" | "PENDING" | "FAILED" | "STALE";
  items: DerivedWorkItem[];
}

export type DerivedProjectionKind = "GRAPH" | "SEARCH";
export type DerivedProjectionStatus = "PENDING" | "RUNNING" | "READY" | "FAILED" | "STALE";

export interface DerivedProjectionBuildState extends ProjectBranch {
  readonly projectionKind: DerivedProjectionKind;
  readonly namespace?: string | null;
  readonly authorityFingerprint: string;
  /** The last fingerprint whose complete projection was actually committed. */
  readonly successfulAuthorityFingerprint?: string | null;
  readonly lastSuccessfulAt?: number | null;
  readonly status: DerivedProjectionStatus;
  readonly error: string | null;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly updatedAt: number;
}
