import type { DatabaseSync } from "node:sqlite";
import type {
  GraphConfidence,
  GraphEdgeClass,
  GraphNeighborhoodQuery,
  GraphNeighborhoodResult,
  GraphNodeClass,
  GraphStats,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  ProjectBranch
} from "@narrative-os/contracts";

interface GraphNodeRow {
  id: string;
  project_id: string;
  branch_id: string;
  node_class: string;
  authority_id: string;
  revision_id: string | null;
  chapter_id: string | null;
  order_key: number | null;
  title: string;
  label: string;
  metadata_json: string | null;
  created_at: number;
  updated_at: number;
}

interface GraphEdgeRow {
  id: string;
  project_id: string;
  branch_id: string;
  source_node_id: string;
  target_node_id: string;
  edge_class: string;
  edge_kind: string;
  confidence: string;
  weight: number | null;
  metadata_json: string | null;
  created_at: number;
}

interface GraphProjectionCommit {
  validateBeforeCommit?: () => void;
  saveBuildState?: () => void;
}

function mapNodeRow(row: GraphNodeRow): NarrativeGraphNode {
  return {
    id: row.id,
    projectId: row.project_id,
    branchId: row.branch_id,
    nodeClass: row.node_class as GraphNodeClass,
    authorityId: row.authority_id,
    ...(row.revision_id !== null ? { revisionId: row.revision_id } : {}),
    ...(row.chapter_id !== null ? { chapterId: row.chapter_id } : {}),
    ...(row.order_key !== null ? { orderKey: Number(row.order_key) } : {}),
    title: row.title,
    label: row.label,
    ...(row.metadata_json ? { metadata: JSON.parse(row.metadata_json) } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  };
}

function mapEdgeRow(row: GraphEdgeRow): NarrativeGraphEdge {
  return {
    id: row.id,
    projectId: row.project_id,
    branchId: row.branch_id,
    sourceNodeId: row.source_node_id,
    targetNodeId: row.target_node_id,
    edgeClass: row.edge_class as GraphEdgeClass,
    edgeKind: row.edge_kind,
    confidence: row.confidence as GraphConfidence,
    ...(row.weight !== null ? { weight: Number(row.weight) } : {}),
    ...(row.metadata_json ? { metadata: JSON.parse(row.metadata_json) } : {}),
    createdAt: Number(row.created_at)
  };
}

export class SqliteGraphStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  replaceProjection(
    scope: ProjectBranch,
    nodes: NarrativeGraphNode[],
    edges: NarrativeGraphEdge[],
    commit?: GraphProjectionCommit
  ): GraphStats {
    if (!scope.projectId || !scope.branchId) {
      throw new Error("GRAPH_INVALID_SCOPE: projectId and branchId are required");
    }
    for (const node of nodes) {
      if (node.projectId !== scope.projectId || node.branchId !== scope.branchId) {
        throw new Error(`GRAPH_NODE_SCOPE_MISMATCH: node ${node.id} scope (${node.projectId}, ${node.branchId}) does not match expected (${scope.projectId}, ${scope.branchId})`);
      }
    }
    for (const edge of edges) {
      if (edge.projectId !== scope.projectId || edge.branchId !== scope.branchId) {
        throw new Error(`GRAPH_EDGE_SCOPE_MISMATCH: edge ${edge.id} scope (${edge.projectId}, ${edge.branchId}) does not match expected (${scope.projectId}, ${scope.branchId})`);
      }
    }

    const nodeIds = new Set<string>();
    for (const node of nodes) {
      if (nodeIds.has(node.id)) {
        throw new Error(`GRAPH_DUPLICATE_NODE_ID: duplicate node id '${node.id}' in graph projection`);
      }
      nodeIds.add(node.id);
    }

    const edgeIds = new Set<string>();
    for (const edge of edges) {
      if (edgeIds.has(edge.id)) {
        throw new Error(`GRAPH_DUPLICATE_EDGE_ID: duplicate edge id '${edge.id}' in graph projection`);
      }
      edgeIds.add(edge.id);
    }

    for (const edge of edges) {
      if (!nodeIds.has(edge.sourceNodeId) || !nodeIds.has(edge.targetNodeId)) {
        throw new Error(`GRAPH_ENDPOINT_MISSING: edge ${edge.id} references a node outside the complete projection`);
      }
    }

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      commit?.validateBeforeCommit?.();
      this.#assertIdsBelongToScope("narrative_graph_nodes", nodeIds, scope);
      this.#assertIdsBelongToScope("narrative_graph_edges", edgeIds, scope);
      this.deleteGraph(scope);
      this.upsertGraphNodes(nodes);
      this.upsertGraphEdges(edges);
      const stats = this.getGraphStats(scope);
      commit?.saveBuildState?.();
      this.#db.exec("COMMIT");
      return stats;
    } catch (error) {
      try { this.#db.exec("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  #assertIdsBelongToScope(
    table: "narrative_graph_nodes" | "narrative_graph_edges",
    ids: ReadonlySet<string>,
    scope: ProjectBranch
  ): void {
    const stmt = this.#db.prepare(`SELECT project_id, branch_id FROM ${table} WHERE id = ?`);
    for (const id of ids) {
      const row = stmt.get(id) as { project_id: string; branch_id: string } | undefined;
      if (row && (row.project_id !== scope.projectId || row.branch_id !== scope.branchId)) {
        throw new Error(`GRAPH_ID_SCOPE_COLLISION: ${table} id '${id}' already belongs to another project or branch`);
      }
    }
  }

  upsertGraphNodes(nodes: NarrativeGraphNode[]): { inserted: number; updated: number } {
    let inserted = 0;
    let updated = 0;

    const checkStmt = this.#db.prepare(`
      SELECT id FROM narrative_graph_nodes WHERE id = ?
    `);

    const insertStmt = this.#db.prepare(`
      INSERT INTO narrative_graph_nodes (
        id, project_id, branch_id, node_class, authority_id, revision_id,
        chapter_id, order_key, title, label, metadata_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateStmt = this.#db.prepare(`
      UPDATE narrative_graph_nodes SET
        project_id = ?, branch_id = ?, node_class = ?, authority_id = ?,
        revision_id = ?, chapter_id = ?, order_key = ?, title = ?,
        label = ?, metadata_json = ?, updated_at = ?
      WHERE id = ?
    `);

    for (const node of nodes) {
      const existing = checkStmt.get(node.id);
      const metaJson = node.metadata ? JSON.stringify(node.metadata) : null;
      if (existing) {
        updateStmt.run(
          node.projectId,
          node.branchId,
          node.nodeClass,
          node.authorityId,
          node.revisionId ?? null,
          node.chapterId ?? null,
          node.orderKey ?? null,
          node.title,
          node.label,
          metaJson,
          node.updatedAt,
          node.id
        );
        updated++;
      } else {
        insertStmt.run(
          node.id,
          node.projectId,
          node.branchId,
          node.nodeClass,
          node.authorityId,
          node.revisionId ?? null,
          node.chapterId ?? null,
          node.orderKey ?? null,
          node.title,
          node.label,
          metaJson,
          node.createdAt,
          node.updatedAt
        );
        inserted++;
      }
    }

    return { inserted, updated };
  }

  upsertGraphEdges(edges: NarrativeGraphEdge[]): { inserted: number; updated: number } {
    let inserted = 0;
    let updated = 0;

    const checkStmt = this.#db.prepare(`
      SELECT id FROM narrative_graph_edges WHERE id = ?
    `);

    const insertStmt = this.#db.prepare(`
      INSERT INTO narrative_graph_edges (
        id, project_id, branch_id, source_node_id, target_node_id,
        edge_class, edge_kind, confidence, weight, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateStmt = this.#db.prepare(`
      UPDATE narrative_graph_edges SET
        project_id = ?, branch_id = ?, source_node_id = ?, target_node_id = ?,
        edge_class = ?, edge_kind = ?, confidence = ?, weight = ?, metadata_json = ?
      WHERE id = ?
    `);

    for (const edge of edges) {
      const existing = checkStmt.get(edge.id);
      const metaJson = edge.metadata ? JSON.stringify(edge.metadata) : null;
      if (existing) {
        updateStmt.run(
          edge.projectId,
          edge.branchId,
          edge.sourceNodeId,
          edge.targetNodeId,
          edge.edgeClass,
          edge.edgeKind,
          edge.confidence,
          edge.weight ?? 1.0,
          metaJson,
          edge.id
        );
        updated++;
      } else {
        insertStmt.run(
          edge.id,
          edge.projectId,
          edge.branchId,
          edge.sourceNodeId,
          edge.targetNodeId,
          edge.edgeClass,
          edge.edgeKind,
          edge.confidence,
          edge.weight ?? 1.0,
          metaJson,
          edge.createdAt
        );
        inserted++;
      }
    }

    return { inserted, updated };
  }

  deleteGraph(
    scope: ProjectBranch,
    filter?: {
      nodeClasses?: GraphNodeClass[] | undefined;
      edgeClasses?: GraphEdgeClass[] | undefined;
      authorityId?: string | undefined;
      revisionId?: string | undefined;
    }
  ): { deletedNodes: number; deletedEdges: number } {
    let nodeWhere = "project_id = ? AND branch_id = ?";
    const nodeParams: (string | number)[] = [scope.projectId, scope.branchId];

    if (filter?.nodeClasses && filter.nodeClasses.length > 0) {
      const placeholders = filter.nodeClasses.map(() => "?").join(", ");
      nodeWhere += " AND node_class IN (" + placeholders + ")";
      nodeParams.push(...filter.nodeClasses);
    }
    if (filter?.authorityId) {
      nodeWhere += " AND authority_id = ?";
      nodeParams.push(filter.authorityId);
    }
    if (filter?.revisionId) {
      nodeWhere += " AND revision_id = ?";
      nodeParams.push(filter.revisionId);
    }

    let edgeWhere = "project_id = ? AND branch_id = ?";
    const edgeParams: (string | number)[] = [scope.projectId, scope.branchId];

    if (filter?.edgeClasses && filter.edgeClasses.length > 0) {
      const placeholders = filter.edgeClasses.map(() => "?").join(", ");
      edgeWhere += " AND edge_class IN (" + placeholders + ")";
      edgeParams.push(...filter.edgeClasses);
    }

    let deletedEdges = 0;
    if (filter?.nodeClasses || filter?.authorityId || filter?.revisionId) {
      const edgeDeleteSql = "DELETE FROM narrative_graph_edges WHERE (" + edgeWhere + ") AND (source_node_id IN (SELECT id FROM narrative_graph_nodes WHERE " + nodeWhere + ") OR target_node_id IN (SELECT id FROM narrative_graph_nodes WHERE " + nodeWhere + "))";
      const edgeResult = this.#db.prepare(edgeDeleteSql).run(...edgeParams, ...nodeParams, ...nodeParams);
      deletedEdges = Number(edgeResult.changes);
    } else if (filter?.edgeClasses && filter.edgeClasses.length > 0) {
      const edgeResult = this.#db.prepare("DELETE FROM narrative_graph_edges WHERE " + edgeWhere).run(...edgeParams);
      deletedEdges = Number(edgeResult.changes);
    } else {
      const edgeResult = this.#db.prepare("DELETE FROM narrative_graph_edges WHERE project_id = ? AND branch_id = ?").run(scope.projectId, scope.branchId);
      deletedEdges = Number(edgeResult.changes);
    }

    const deletedNodesStmt = this.#db.prepare("DELETE FROM narrative_graph_nodes WHERE " + nodeWhere);
    const nodeResult = deletedNodesStmt.run(...nodeParams);
    const deletedNodes = Number(nodeResult.changes);

    return { deletedNodes, deletedEdges };
  }

  getGraphNeighborhood(query: GraphNeighborhoodQuery): GraphNeighborhoodResult {
    const maxDepth = Math.min(Math.max(query.maxDepth ?? 1, 1), 10);
    const limit = Math.min(Math.max(query.limit ?? 100, 1), 500);
    const direction = query.direction ?? "BOTH";

    const visitedNodeIds = new Set<string>(query.nodeIds);
    const collectedNodes = new Map<string, NarrativeGraphNode>();
    const collectedEdges = new Map<string, NarrativeGraphEdge>();

    if (query.nodeIds.length === 0) {
      let edgeQuery = "SELECT * FROM narrative_graph_edges WHERE project_id = ? AND branch_id = ?";
      const edgeParams: (string | number)[] = [query.projectId, query.branchId];
      if (query.edgeClasses && query.edgeClasses.length > 0) {
        const edgeClassPlaceholders = query.edgeClasses.map(() => "?").join(", ");
        edgeQuery += " AND edge_class IN (" + edgeClassPlaceholders + ")";
        edgeParams.push(...query.edgeClasses);
      }
      edgeQuery += " LIMIT ?";
      edgeParams.push(limit);

      const edgeRows = this.#db.prepare(edgeQuery).all(...edgeParams) as unknown as GraphEdgeRow[];
      const nodeIdsToFetch = new Set<string>();
      for (const er of edgeRows) {
        collectedEdges.set(er.id, mapEdgeRow(er));
        nodeIdsToFetch.add(er.source_node_id);
        nodeIdsToFetch.add(er.target_node_id);
      }
      if (nodeIdsToFetch.size > 0) {
        const ids = Array.from(nodeIdsToFetch);
        const placeholders = ids.map(() => "?").join(", ");
        const nodeRows = this.#db.prepare(
          "SELECT * FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ? AND id IN (" + placeholders + ")"
        ).all(query.projectId, query.branchId, ...ids) as unknown as GraphNodeRow[];
        for (const nr of nodeRows) {
          collectedNodes.set(nr.id, mapNodeRow(nr));
        }
      }
      return {
        nodes: Array.from(collectedNodes.values()),
        edges: Array.from(collectedEdges.values())
      };
    }

    const placeholders = query.nodeIds.map(() => "?").join(", ");
    const initialNodes = this.#db.prepare(
      "SELECT * FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ? AND id IN (" + placeholders + ")"
    ).all(query.projectId, query.branchId, ...query.nodeIds) as unknown as GraphNodeRow[];

    for (const row of initialNodes) {
      collectedNodes.set(row.id, mapNodeRow(row));
    }

    let frontier = Array.from(visitedNodeIds);

    for (let depth = 0; depth < maxDepth && frontier.length > 0 && collectedNodes.size < limit; depth++) {
      const frontierPlaceholders = frontier.map(() => "?").join(", ");
      const nextFrontier = new Set<string>();

      let edgeQuery = "SELECT * FROM narrative_graph_edges WHERE project_id = ? AND branch_id = ?";
      const edgeParams: (string | number)[] = [query.projectId, query.branchId];

      if (direction === "OUTGOING") {
        edgeQuery += " AND source_node_id IN (" + frontierPlaceholders + ")";
        edgeParams.push(...frontier);
      } else if (direction === "INCOMING") {
        edgeQuery += " AND target_node_id IN (" + frontierPlaceholders + ")";
        edgeParams.push(...frontier);
      } else {
        edgeQuery += " AND (source_node_id IN (" + frontierPlaceholders + ") OR target_node_id IN (" + frontierPlaceholders + "))";
        edgeParams.push(...frontier, ...frontier);
      }

      if (query.edgeClasses && query.edgeClasses.length > 0) {
        const edgeClassPlaceholders = query.edgeClasses.map(() => "?").join(", ");
        edgeQuery += " AND edge_class IN (" + edgeClassPlaceholders + ")";
        edgeParams.push(...query.edgeClasses);
      }

      const edgeRows = this.#db.prepare(edgeQuery).all(...edgeParams) as unknown as GraphEdgeRow[];

      for (const edgeRow of edgeRows) {
        if (!collectedEdges.has(edgeRow.id)) {
          collectedEdges.set(edgeRow.id, mapEdgeRow(edgeRow));

          if (!visitedNodeIds.has(edgeRow.source_node_id)) {
            nextFrontier.add(edgeRow.source_node_id);
            visitedNodeIds.add(edgeRow.source_node_id);
          }
          if (!visitedNodeIds.has(edgeRow.target_node_id)) {
            nextFrontier.add(edgeRow.target_node_id);
            visitedNodeIds.add(edgeRow.target_node_id);
          }
        }
      }

      if (nextFrontier.size > 0) {
        const nextIds = Array.from(nextFrontier);
        const nodePlaceholders = nextIds.map(() => "?").join(", ");
        let nodeSql = "SELECT * FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ? AND id IN (" + nodePlaceholders + ")";
        const nodeSqlParams: (string | number)[] = [query.projectId, query.branchId, ...nextIds];

        if (query.nodeClasses && query.nodeClasses.length > 0) {
          const ncPlaceholders = query.nodeClasses.map(() => "?").join(", ");
          nodeSql += " AND node_class IN (" + ncPlaceholders + ")";
          nodeSqlParams.push(...query.nodeClasses);
        }

        const nodeRows = this.#db.prepare(nodeSql).all(...nodeSqlParams) as unknown as GraphNodeRow[];
        for (const row of nodeRows) {
          collectedNodes.set(row.id, mapNodeRow(row));
          if (collectedNodes.size >= limit) break;
        }
      }

      frontier = Array.from(nextFrontier);
    }

    return {
      nodes: Array.from(collectedNodes.values()),
      edges: Array.from(collectedEdges.values())
    };
  }

  getGraphStats(scope: ProjectBranch): GraphStats {
    const totalNodesRow = this.#db.prepare(
      "SELECT COUNT(*) as count FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ?"
    ).get(scope.projectId, scope.branchId) as { count?: number };

    const totalEdgesRow = this.#db.prepare(
      "SELECT COUNT(*) as count FROM narrative_graph_edges WHERE project_id = ? AND branch_id = ?"
    ).get(scope.projectId, scope.branchId) as { count?: number };

    const nodesByClassRows = this.#db.prepare(
      "SELECT node_class, COUNT(*) as count FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ? GROUP BY node_class"
    ).all(scope.projectId, scope.branchId) as Array<{ node_class: string; count: number }>;

    const edgesByClassRows = this.#db.prepare(
      "SELECT edge_class, COUNT(*) as count FROM narrative_graph_edges WHERE project_id = ? AND branch_id = ? GROUP BY edge_class"
    ).all(scope.projectId, scope.branchId) as Array<{ edge_class: string; count: number }>;

    const maxUpdatedRow = this.#db.prepare(
      "SELECT MAX(updated_at) as last_updated FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ?"
    ).get(scope.projectId, scope.branchId) as { last_updated?: number | null };

    const nodesByClass: Record<GraphNodeClass, number> = {
      ENTITY: 0,
      DESIGN: 0,
      PLAN: 0,
      SOURCE: 0,
      CANON: 0,
      KNOWLEDGE: 0,
      REALIZATION: 0,
      EVIDENCE: 0
    };

    for (const r of nodesByClassRows) {
      const cls = r.node_class as GraphNodeClass;
      if (cls in nodesByClass) {
        nodesByClass[cls] = Number(r.count);
      }
    }
    (nodesByClass as any).DESIGN_ARTIFACT = nodesByClass.DESIGN;

    const edgesByClass: Record<GraphEdgeClass, number> = {
      STRUCTURAL: 0,
      SEMANTIC: 0,
      DEPENDENCY: 0,
      EVIDENCE: 0,
      REALIZATION: 0,
      KNOWLEDGE: 0,
      IDENTITY: 0
    };

    for (const r of edgesByClassRows) {
      const cls = r.edge_class as GraphEdgeClass;
      if (cls in edgesByClass) {
        edgesByClass[cls] = Number(r.count);
      }
    }

    return {
      totalNodes: Number(totalNodesRow?.count ?? 0),
      totalEdges: Number(totalEdgesRow?.count ?? 0),
      nodesByClass,
      edgesByClass,
      ...(maxUpdatedRow?.last_updated ? { lastRebuiltAt: Number(maxUpdatedRow.last_updated) } : {})
    };
  }

  listProjection(scope: ProjectBranch): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes = (this.#db.prepare(`
      SELECT * FROM narrative_graph_nodes WHERE project_id = ? AND branch_id = ? ORDER BY id
    `).all(scope.projectId, scope.branchId) as unknown as GraphNodeRow[]).map(mapNodeRow);
    const edges = (this.#db.prepare(`
      SELECT * FROM narrative_graph_edges WHERE project_id = ? AND branch_id = ? ORDER BY id
    `).all(scope.projectId, scope.branchId) as unknown as GraphEdgeRow[]).map(mapEdgeRow);
    return { nodes, edges };
  }

  traverseReverse(
    scope: ProjectBranch,
    targetNodeId: string,
    edgeClasses?: GraphEdgeClass[],
    maxDepth: number = 5,
    limit: number = 100
  ): GraphNeighborhoodResult {
    return this.getGraphNeighborhood({
      projectId: scope.projectId,
      branchId: scope.branchId,
      nodeIds: [targetNodeId],
      edgeClasses,
      maxDepth,
      direction: "INCOMING",
      limit
    });
  }
}
