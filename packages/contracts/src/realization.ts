import type { Actor, NarrativeScope, ProjectBranch } from "./index.js";

export const REALIZATION_PROGRESS_STATES = [
  "NOT_STARTED",
  "IN_PROGRESS",
  "COMPLETED"
] as const;
export type RealizationProgress = (typeof REALIZATION_PROGRESS_STATES)[number];

export const REALIZATION_RELATION_TYPES = [
  "MATCHED",
  "PARTIAL",
  "EARLY",
  "LATE",
  "SKIPPED",
  "DIVERGED",
  "UNPLANNED"
] as const;
export type RealizationRelation = (typeof REALIZATION_RELATION_TYPES)[number];

export const PLAN_DRIFT_STATUSES = [
  "MATCHED",
  "DIVERGED",
  "UNPLANNED",
  "INVALIDATED_FUTURE"
] as const;
export type PlanDriftStatus = (typeof PLAN_DRIFT_STATUSES)[number];

export const DRIFT_DISPOSITIONS = [
  "ACCEPT_DRIFT",
  "REVISE_MANUSCRIPT",
  "DEFER_DECISION"
] as const;
export type DriftDisposition = (typeof DRIFT_DISPOSITIONS)[number];

export interface RealizationItem {
  readonly targetLevel: "BOOK" | "VOLUME" | "ARC" | "PLOT" | "CHAPTER";
  readonly targetId: string;
  readonly progress: RealizationProgress;
  readonly relation: RealizationRelation;
  readonly explanation: string;
  readonly evidenceEventIds: readonly string[];
}

export type ChapterRealization = RealizationItem & { readonly targetLevel: "CHAPTER"; readonly chapterNumber: number };
export type PlotRealization = RealizationItem & { readonly targetLevel: "PLOT" };
export type ArcRealization = RealizationItem & { readonly targetLevel: "ARC" };
export type VolumeRealization = RealizationItem & { readonly targetLevel: "VOLUME"; readonly volumeNumber: number };
export type BookRealization = RealizationItem & { readonly targetLevel: "BOOK" };

export interface RealizationReport {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly planRevisionId: string;
  readonly canonRevisionId: string;
  readonly chapterId: string;
  readonly chapterNumber: number;
  readonly chapterRealizations: readonly ChapterRealization[];
  readonly plotRealizations: readonly PlotRealization[];
  readonly arcRealizations: readonly ArcRealization[];
  readonly volumeRealizations: readonly VolumeRealization[];
  readonly bookRealization: BookRealization;
  readonly computedAt: number;
}

export interface AffectedNarrativeRegion {
  readonly startChapter: number;
  readonly endChapter: number;
  readonly affectedPlotNodeIds: readonly string[];
  readonly affectedArcIds: readonly string[];
}

export interface PlanDriftReport {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly planRevisionId: string;
  readonly canonRevisionId: string;
  readonly chapterNumber: number;
  readonly driftStatus: PlanDriftStatus;
  readonly divergedPlotNodeIds: readonly string[];
  readonly unplannedPlotNodeIds: readonly string[];
  readonly invalidatedFuturePlotNodeIds: readonly string[];
  readonly affectedNarrativeRegion: AffectedNarrativeRegion;
  readonly recommendedDisposition: DriftDisposition;
  readonly explanation: string;
  readonly createdAt: number;
}

export interface ComputeRealizationInput {
  readonly projectId: string;
  readonly branchId: string;
  readonly planRevisionId: string;
  readonly canonRevisionId: string;
  readonly chapterId: string;
}

export interface ResolveDriftInput {
  readonly driftReportId: string;
  readonly disposition: DriftDisposition;
  readonly actor: Actor;
  readonly operationId: string;
  readonly note?: string;
}
