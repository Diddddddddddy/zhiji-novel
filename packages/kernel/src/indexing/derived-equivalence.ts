import type {
  NarrativeGraphEdge,
  NarrativeGraphNode,
  NarrativeReadStore,
  NarrativeSearchDocument,
  ProjectBranch
} from "@narrative-os/contracts";

export interface DerivedProjectionSnapshot {
  readonly graph: { readonly nodes: readonly NarrativeGraphNode[]; readonly edges: readonly NarrativeGraphEdge[] };
  readonly search: readonly NarrativeSearchDocument[];
}

function withoutBuildTimes<T extends Record<string, unknown>>(value: T): T {
  const copy = { ...value };
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy;
}

function sortObjectKeys(obj: unknown): unknown {
  if (Array.isArray(obj)) {
    return obj.map(sortObjectKeys);
  }
  if (obj !== null && typeof obj === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
      sorted[key] = sortObjectKeys((obj as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return obj;
}

export function normalizeDerivedProjection(snapshot: DerivedProjectionSnapshot): string {
  const nodes = snapshot.graph.nodes
    .map((node) => sortObjectKeys(withoutBuildTimes(node as unknown as Record<string, unknown>)))
    .sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)));
  const edges = snapshot.graph.edges
    .map((edge) => sortObjectKeys(withoutBuildTimes(edge as unknown as Record<string, unknown>)))
    .sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)));
  const search = snapshot.search
    .map((document) => sortObjectKeys(withoutBuildTimes({
      ...document,
      entityIds: [...document.entityIds].sort(),
      arcIds: [...document.arcIds].sort(),
      plotIds: [...document.plotIds].sort(),
      evidenceAnchorIds: [...document.evidenceAnchorIds].sort()
    } as unknown as Record<string, unknown>)))
    .sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)));
  return JSON.stringify({ nodes, edges, search });
}

export function captureDerivedProjection(readStore: NarrativeReadStore, scope: ProjectBranch): DerivedProjectionSnapshot {
  if (!readStore.listGraphProjection) {
    throw new Error("STORE_MISSING_GRAPH_PROJECTION: readStore does not support listGraphProjection");
  }
  return {
    graph: readStore.listGraphProjection(scope),
    search: readStore.listSearchDocuments(scope)
  };
}

export function derivedProjectionsEquivalent(left: DerivedProjectionSnapshot, right: DerivedProjectionSnapshot): boolean {
  return normalizeDerivedProjection(left) === normalizeDerivedProjection(right);
}
