export const GRAPH_NODE_CLASSES = [
  "ENTITY",
  "DESIGN",
  "PLAN",
  "SOURCE",
  "CANON",
  "KNOWLEDGE",
  "REALIZATION",
  "EVIDENCE"
] as const;
export type GraphNodeClass = (typeof GRAPH_NODE_CLASSES)[number];

export const GRAPH_EDGE_CLASSES = [
  "STRUCTURAL",
  "SEMANTIC",
  "DEPENDENCY",
  "EVIDENCE",
  "REALIZATION",
  "KNOWLEDGE",
  "IDENTITY"
] as const;
export type GraphEdgeClass = (typeof GRAPH_EDGE_CLASSES)[number];

export const GRAPH_CONFIDENCES = [
  "DETERMINISTIC",
  "EXPLICIT_TEXT",
  "INFERRED"
] as const;
export type GraphConfidence = (typeof GRAPH_CONFIDENCES)[number];

export interface NarrativeGraphNode {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly nodeClass: GraphNodeClass;
  readonly authorityId: string;
  readonly revisionId?: string | null | undefined;
  readonly chapterId?: string | null | undefined;
  readonly orderKey?: number | null | undefined;
  readonly title: string;
  readonly label: string;
  readonly metadata?: Record<string, unknown> | null | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface NarrativeGraphEdge {
  readonly id: string;
  readonly projectId: string;
  readonly branchId: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly edgeClass: GraphEdgeClass;
  readonly edgeKind: string;
  readonly confidence: GraphConfidence;
  readonly weight?: number | undefined;
  readonly metadata?: Record<string, unknown> | null | undefined;
  readonly createdAt: number;
}

export interface GraphNeighborhoodQuery {
  readonly projectId: string;
  readonly branchId: string;
  readonly nodeIds: readonly string[];
  readonly nodeClasses?: readonly GraphNodeClass[] | undefined;
  readonly edgeClasses?: readonly GraphEdgeClass[] | undefined;
  readonly maxDepth?: number | undefined;
  readonly direction?: "OUTGOING" | "INCOMING" | "BOTH" | undefined;
  readonly limit?: number | undefined;
}

export interface GraphNeighborhoodResult {
  readonly nodes: readonly NarrativeGraphNode[];
  readonly edges: readonly NarrativeGraphEdge[];
}

export interface GraphStats {
  readonly totalNodes: number;
  readonly totalEdges: number;
  readonly nodesByClass: Record<GraphNodeClass, number>;
  readonly edgesByClass: Record<GraphEdgeClass, number>;
  readonly lastRebuiltAt?: number | undefined;
}
