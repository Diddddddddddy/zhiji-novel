export const SEARCH_NAMESPACES = [
  "WORKSPACE",
  "RESEARCH",
  "DESIGN",
  "PLAN",
  "SOURCE",
  "CANON"
] as const;

export type SearchNamespace = (typeof SEARCH_NAMESPACES)[number];

export interface NarrativeSearchDocument {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly namespace: SearchNamespace;
  readonly authorityId: string;
  readonly revisionId?: string | null | undefined;
  readonly chapterId?: string | null | undefined;
  readonly orderKey?: number | null | undefined;
  readonly entityIds: readonly string[];
  readonly arcIds: readonly string[];
  readonly plotIds: readonly string[];
  readonly evidenceAnchorIds: readonly string[];
  readonly visibilityMetadata?: Record<string, unknown> | null | undefined;
  readonly contentHash: string;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NarrativeSearchQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly query: string;
  readonly namespaces?: readonly SearchNamespace[] | undefined;
  readonly entityIds?: readonly string[] | undefined;
  readonly revisionId?: string | undefined;
  readonly boundaryChapterId?: string | undefined;
  readonly limit?: number | undefined;
}

export interface NarrativeSearchResult {
  readonly document: NarrativeSearchDocument;
  readonly score: number;
  readonly matchReason: string;
  readonly stale?: boolean | undefined;
}

export interface SearchIndexStats {
  readonly totalDocuments: number;
  readonly byNamespace: Record<SearchNamespace, number>;
  readonly lastRebuiltAt?: number | undefined;
}
