import type { DependencyEdge, NarrativeStore, ProjectBranch } from "@narrative-os/contracts";

export interface TraversalStep {
  nodeId: string;
  edge: DependencyEdge | null;
  depth: number;
  path: string[];
}

export interface TraversalOptions {
  maxDepth?: number;
  limit?: number;
  edgeKinds?: string[];
}

export class DependencyTraverser {
  private edges: DependencyEdge[];

  constructor(edgesOrStore: DependencyEdge[] | { store: NarrativeStore; scope: ProjectBranch }) {
    if (Array.isArray(edgesOrStore)) {
      this.edges = edgesOrStore;
    } else {
      const stats = edgesOrStore.store.getGraphStats(edgesOrStore.scope);
      if (stats.totalEdges > 0) {
        const neighborhood = edgesOrStore.store.getGraphNeighborhood({
          projectId: edgesOrStore.scope.projectId,
          branchId: edgesOrStore.scope.branchId,
          nodeIds: [],
          edgeClasses: ["DEPENDENCY"],
          limit: 500
        });
        this.edges = neighborhood.edges.map((e) => {
          const meta = e.metadata as Record<string, unknown> | undefined;
          return {
            id: e.id,
            projectId: e.projectId,
            branchId: e.branchId,
            upstreamId: typeof meta?.upstreamId === "string" ? meta.upstreamId : e.targetNodeId,
            upstreamKind: (meta?.upstreamKind as any) ?? "GRAPH_NODE",
            downstreamId: typeof meta?.downstreamId === "string" ? meta.downstreamId : e.sourceNodeId,
            downstreamKind: (meta?.downstreamKind as any) ?? "GRAPH_NODE",
            edgeKind: e.edgeKind as any,
            reason: (meta?.description as string) ?? e.edgeKind,
            scope: `${e.projectId}/${e.branchId}`,
            createdAt: e.createdAt
          };
        });
      } else {
        this.edges = edgesOrStore.store.listDependencyEdges(edgesOrStore.scope);
      }
    }
  }

  traverseReverse(
    startNodeIds: string[],
    options: TraversalOptions = {}
  ): Map<string, TraversalStep> {
    const maxDepth = options.maxDepth ?? 10;
    const limit = options.limit ?? 500;
    const allowedKinds = options.edgeKinds ? new Set(options.edgeKinds) : null;

    const results = new Map<string, TraversalStep>();
    const visited = new Set<string>();
    const enqueued = new Set<string>(startNodeIds);

    const queue: TraversalStep[] = startNodeIds.map((id) => ({
      nodeId: id,
      edge: null,
      depth: 0,
      path: [id]
    }));

    while (queue.length > 0 && results.size < limit) {
      const step = queue.shift()!;
      const { nodeId, depth, path } = step;

      if (visited.has(nodeId)) {
        continue;
      }
      visited.add(nodeId);

      if (step.edge !== null) {
        results.set(nodeId, step);
      }

      if (depth >= maxDepth) {
        continue;
      }

      const adjacentEdges = this.edges.filter((e) => {
        const matchesUpstream = e.upstreamId === nodeId || e.upstreamId.endsWith(`:${nodeId}`);
        if (!matchesUpstream) return false;
        if (allowedKinds && !allowedKinds.has(e.edgeKind)) return false;
        return true;
      });

      adjacentEdges.sort((a, b) => {
        const priority = (kind: string) => {
          if (kind === "REQUIRES") return 0;
          if (kind === "DEPENDS_ON") return 1;
          if (kind === "DERIVED_FROM") return 2;
          return 3;
        };
        return priority(a.edgeKind) - priority(b.edgeKind);
      });

      for (const edge of adjacentEdges) {
        const downstreamId = edge.downstreamId;
        if (!enqueued.has(downstreamId)) {
          enqueued.add(downstreamId);
          queue.push({
            nodeId: downstreamId,
            edge,
            depth: depth + 1,
            path: [...path, `${edge.edgeKind}(${edge.reason})`, downstreamId]
          });
        }
      }
    }

    return results;
  }
}
