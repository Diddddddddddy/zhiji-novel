import type { Actor, NarrativeScope, ProjectBranch } from "./index.js";
import type { HardNarrativeState, NarrativeBoundary } from "./canon.js";

export const CONTEXT_PROFILES = [
  "ARCHITECT",
  "PLANNER",
  "WRITER",
  "EXTRACTOR",
  "CRITIC",
  "REVISION",
  "RESEARCH"
] as const;
export type ContextProfile = (typeof CONTEXT_PROFILES)[number];

export const CONTEXT_ITEM_SOURCES = [
  "CANON",
  "PLAN",
  "DESIGN",
  "SOURCE",
  "WORKING_CONTEXT",
  "SOFT_SEMANTIC",
  "WORKSPACE",
  "RESEARCH",
  "DERIVED_STATE"
] as const;
export type ContextItemSource = (typeof CONTEXT_ITEM_SOURCES)[number];

export const CONTEXT_DETAIL_TIERS = [
  "FULL",
  "COMPACT",
  "POINTER"
] as const;
export type ContextDetailTier = (typeof CONTEXT_DETAIL_TIERS)[number];

export interface ContextBudget {
  readonly maxTokens?: number;
  readonly maxCharacters?: number;
  readonly detailTier: ContextDetailTier;
}

export interface ContextItem {
  readonly id: string;
  readonly sourceNamespace: ContextItemSource;
  readonly tier: ContextDetailTier;
  readonly summary: string;
  readonly detail?: string;
  readonly evidenceAnchorId?: string;
  readonly isSecretConstraint?: boolean;
  readonly provenance: Record<string, unknown>;
}

export interface NarrativeSpine {
  readonly povEntityId?: string;
  readonly povState?: Record<string, unknown>;
  readonly locationEntityId?: string;
  readonly locationState?: Record<string, unknown>;
  readonly involvedEntityIds: readonly string[];
  readonly activePlotNodeIds: readonly string[];
  readonly activeArcIds: readonly string[];
  readonly chapterContractId?: string;
  readonly openThreads: readonly string[];
  readonly constraints: readonly string[];
}

export interface ContextAuditTrail {
  readonly includedCount: number;
  readonly withheldCount: number;
  readonly withheldReasons: readonly string[];
}

export interface ContextPackage {
  readonly requestId: string;
  readonly projectId?: string;
  readonly branchId?: string;
  readonly revisionsUsed: {
    readonly canonRevisionId: string;
    readonly designRevisionId: string;
    readonly planRevisionId: string;
    readonly knowledgeVersion: number;
  };
  readonly profile: ContextProfile;
  readonly boundary?: NarrativeBoundary;
  readonly boundaryChapterId: string;
  readonly spine: NarrativeSpine;
  readonly items: readonly ContextItem[];
  readonly tokensEstimated: number;
  readonly auditTrail: ContextAuditTrail;
  readonly createdAt: number;
}

export interface NarrativeStateCharacter {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly lifeStatus: "ALIVE" | "DEAD" | "INJURED" | "UNKNOWN";
  readonly locationEntityId?: string;
  readonly knowledge: readonly {
    readonly propositionId: string;
    readonly state: string;
    readonly chapterId: string;
  }[];
}

export interface NarrativeStateChapterPlan {
  readonly contractId: string;
  readonly chapterNumber: number;
  readonly chapterGoal: string;
  readonly progressionAmount: number;
  readonly stoppingPoint: string;
  readonly povCharacterEntityId: string;
  readonly primaryArcId: string;
  readonly supportingArcIds: readonly string[];
  readonly plotNodeIds: readonly string[];
  readonly scenes: readonly {
    readonly sceneNumber?: number;
    readonly title?: string;
    readonly beatSummary: string;
    readonly conflict?: string;
    readonly change?: string;
    readonly characterKnowledge?: string;
  }[];
}

export interface NarrativeStateThread {
  readonly id: string;
  readonly title: string;
  readonly arcId?: string;
  readonly status: "PLANNED" | "REALIZED" | "DIVERGED";
}

export interface NarrativeStateView {
  readonly projectId: string;
  readonly branchId: string;
  readonly boundaryChapterId: string;
  readonly boundaryOrder?: number;
  readonly chapterContractId?: string;
  readonly chapterNumber?: number;
  readonly hardState: HardNarrativeState;
  readonly chapterPlan?: NarrativeStateChapterPlan;
  readonly characters: readonly NarrativeStateCharacter[];
  readonly activeArcs: readonly { readonly id: string; readonly title: string }[];
  readonly activePlotNodes: readonly NarrativeStateThread[];
  readonly openThreads: readonly NarrativeStateThread[];
  readonly recentCanon: readonly {
    readonly id: string;
    readonly eventType: string;
    readonly summary: string;
    readonly chapterId?: string;
  }[];
  readonly voiceProfile?: {
    readonly id: string;
    readonly name: string;
    readonly summary: string;
  };
  readonly graphStats?: { readonly nodes: number; readonly edges: number };
  readonly warnings: readonly string[];
}

export interface ContextRequest {
  readonly projectId: string;
  readonly branchId: string;
  readonly canonRevisionId: string;
  readonly designRevisionId: string;
  readonly planRevisionId: string;
  readonly boundary?: NarrativeBoundary | string;
  readonly boundaryChapterId?: string;
  readonly profile: ContextProfile;
  readonly povCharacterEntityId?: string;
  readonly taskDescription?: string;
  readonly budget?: ContextBudget;
  readonly includeWorkspace?: boolean;
}

import type { NarrativeSearchResult } from "./search.js";

export interface EvidencePointer {
  readonly anchorId: string;
  readonly sourceRevisionId: string;
  readonly chapterId: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quotedText: string;
}

export interface GraphExpansionSummary {
  readonly seedNodeIds: readonly string[];
  readonly expandedNodeIds: readonly string[];
  readonly totalNodes: number;
  readonly totalEdges: number;
}

export interface RevisionsUsed {
  readonly canonRevisionId: string | null;
  readonly designRevisionId: string | null;
  readonly planRevisionId: string | null;
}

export interface NarrativeExploreQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly query: string;
  readonly boundary?: NarrativeBoundary | string;
  readonly boundaryChapterId?: string;
  readonly povCharacterEntityId?: string;
  readonly profile?: ContextProfile;
  readonly mode?: "CONCISE" | "DETAILED" | "DRILLDOWN";
  readonly detailMode?: "FULL" | "COMPACT" | "POINTER";
  readonly focusEntityIds?: readonly string[];
  readonly focusArcIds?: readonly string[];
  readonly budget?: ContextBudget;
}

export interface DrilldownPointer {
  readonly id: string;
  readonly title: string;
  readonly category: string;
}

export interface NarrativeExploreResult {
  readonly query?: string;
  readonly boundary?: NarrativeBoundary | string;
  readonly spine: NarrativeSpine;
  readonly searchHits?: readonly NarrativeSearchResult[];
  readonly graphExpansion?: GraphExpansionSummary;
  readonly matchingItems: readonly ContextItem[];
  readonly evidencePointers?: readonly EvidencePointer[];
  readonly drilldownPointers: readonly DrilldownPointer[];
  readonly withheldReasons?: readonly string[];
  readonly warnings: readonly string[];
  readonly revisionsUsed?: RevisionsUsed;
  readonly isTruncated?: boolean;
}
