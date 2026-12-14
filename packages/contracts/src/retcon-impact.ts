import type { Actor, ProjectBranch, Provenance } from "./index.js";

export const IMPACT_SEVERITIES = ["INVALIDATED", "HIGH_RISK", "RECHECK", "UNAFFECTED"] as const;
export type ImpactSeverity = (typeof IMPACT_SEVERITIES)[number];

export const DEPENDENCY_EDGE_KINDS = [
  "DERIVED_FROM",
  "DEPENDS_ON",
  "REQUIRES",
  "PROJECTS_TO",
  "SUPERSEDES",
  "INVALIDATES"
] as const;
export type DependencyEdgeKind = (typeof DEPENDENCY_EDGE_KINDS)[number];

export interface SemanticDelta {
  baseRevisionId: string | null;
  targetRevisionId: string;
  additions: Array<{ domain: string; key: string; payload: unknown; entityId?: string }>;
  removals: Array<{ domain: string; key: string; payload: unknown; entityId?: string }>;
  stateChanges: Array<{ domain: string; key: string; from: unknown; to: unknown; entityId: string }>;
  bindingChanges: Array<{ mentionId: string; fromEntityId: string | null; toEntityId: string | null; text: string }>;
}

export interface DependencyEdge extends ProjectBranch {
  id: string;
  upstreamId: string;
  upstreamKind: "CANON_EVENT" | "HARD_STATE" | "ENTITY" | "ALIAS" | "MENTION" | string;
  downstreamId: string;
  downstreamKind: "CHAPTER" | "HARD_STATE" | "MENTION" | "CONTEXT" | string;
  edgeKind: DependencyEdgeKind;
  reason: string;
  scope: string;
  createdAt: number;
}

export interface CreateDependencyEdgeInput extends ProjectBranch {
  id?: string;
  upstreamId: string;
  upstreamKind: string;
  downstreamId: string;
  downstreamKind: string;
  edgeKind: DependencyEdgeKind;
  reason: string;
  scope?: string;
  operationId: string;
  actor: Actor;
}

export type ImpactLevel = "CONFIRMED_INVALIDATION" | "REQUIRES_REVIEW" | "SEMANTIC_RELEVANCE";

export interface ImpactItem {
  targetId: string;
  targetKind: string;
  severity: ImpactSeverity;
  impactLevel?: ImpactLevel;
  reason: string;
  path: string[];
}

export interface ImpactReport extends ProjectBranch {
  id: string;
  baseRevisionId: string | null;
  targetRevisionId: string;
  isPreview: boolean;
  delta: SemanticDelta;
  items: ImpactItem[];
  createdAt: number;
}

export interface RetconDecision extends ProjectBranch {
  id: string;
  baseNarrativeRevisionId: string;
  targetScope: string;
  rationale: string;
  initiatingSourceRevisionId: string;
  previewImpactReportId: string | null;
  resultingNarrativeRevisionId: string | null;
  actor: Actor;
  createdAt: number;
}

export interface CreateRetconDecisionInput extends ProjectBranch {
  baseNarrativeRevisionId: string;
  targetScope: string;
  rationale: string;
  initiatingSourceRevisionId: string;
  previewImpactReportId?: string | null;
  operationId: string;
  actor: Actor;
}

export interface RestorationDecision extends ProjectBranch {
  id: string;
  restoreFromRevisionId: string;
  currentRevisionId: string;
  rationale: string;
  newSourceRevisionId: string;
  resultingNarrativeRevisionId: string | null;
  actor: Actor;
  createdAt: number;
}

export interface CreateRestorationDecisionInput extends ProjectBranch {
  restoreFromRevisionId: string;
  currentRevisionId: string;
  rationale: string;
  newSourceRevisionId: string;
  operationId: string;
  actor: Actor;
}

export interface ReResolveMentionsInput extends ProjectBranch {
  entityId: string;
  operationId: string;
  actor: Actor;
}

export interface ReResolveResult {
  reboundCount: number;
  newBindings: Array<{ mentionId: string; entityId: string; alias: string }>;
  delta?: SemanticDelta;
  impactReport?: ImpactReport;
}
