import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDatabase, SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import { NarrativeKernel } from "@narrative-os/kernel";
import type {
  DerivedProjectionBuildState,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  PlanDriftReport,
  ProjectBranch,
  RealizationReport
} from "@narrative-os/contracts";

describe("W5-L06 atomic graph projection and build state", () => {
  const paths: string[] = [];
  const stores: SqliteNarrativeStore[] = [];
  const databases: DatabaseSync[] = [];
  const kernels: NarrativeKernel[] = [];

  afterEach(async () => {
    for (const kernel of kernels.splice(0)) kernel.close();
    for (const db of databases.splice(0)) db.close();
    for (const store of stores.splice(0)) store.close();
    await Promise.all(paths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  const setup = async (prefix: string) => {
    const dataDir = await mkdtemp(join(tmpdir(), prefix));
    paths.push(dataDir);
    const databasePath = join(dataDir, "authority.sqlite");
    const store = new SqliteNarrativeStore(databasePath);
    stores.push(store);
    const db = new DatabaseSync(databasePath);
    databases.push(db);
    return { store, db };
  };

  const scope: ProjectBranch = { projectId: "projection-project", branchId: "main" };

  const graphNode = (id: string, projectId = scope.projectId): NarrativeGraphNode => ({
    id,
    projectId,
    branchId: scope.branchId,
    nodeClass: "ENTITY",
    authorityId: id,
    title: id,
    label: "Entity",
    createdAt: 1,
    updatedAt: 1
  });

  const graphEdge = (id: string, sourceNodeId: string, targetNodeId: string): NarrativeGraphEdge => ({
    id,
    projectId: scope.projectId,
    branchId: scope.branchId,
    sourceNodeId,
    targetNodeId,
    edgeClass: "IDENTITY",
    edgeKind: "TEST_RELATION",
    confidence: "DETERMINISTIC",
    weight: 1,
    createdAt: 1
  });

  const readyState = (fingerprint: string, updatedAt: number): DerivedProjectionBuildState => ({
    ...scope,
    projectionKind: "GRAPH",
    namespace: null,
    authorityFingerprint: fingerprint,
    successfulAuthorityFingerprint: fingerprint,
    lastSuccessfulAt: updatedAt,
    status: "READY",
    error: null,
    startedAt: updatedAt - 1,
    completedAt: updatedAt,
    updatedAt
  });

  const seedCompleteProjection = (store: SqliteNarrativeStore) => {
    const nodes = [graphNode("node:old-a"), graphNode("node:old-b")];
    const edges = [graphEdge("edge:old", nodes[0]!.id, nodes[1]!.id)];
    const state = readyState("fingerprint-old", 10);
    store.replaceGraphProjection(scope, nodes, edges, { buildState: state });
    return { nodes, edges, state };
  };

  it.each([
    ["node insertion", "CREATE TRIGGER fail_graph_node BEFORE INSERT ON narrative_graph_nodes WHEN NEW.id = 'node:new-a' BEGIN SELECT RAISE(ABORT, 'injected node failure'); END;"],
    ["edge insertion", "CREATE TRIGGER fail_graph_edge BEFORE INSERT ON narrative_graph_edges WHEN NEW.id = 'edge:new' BEGIN SELECT RAISE(ABORT, 'injected edge failure'); END;"],
    ["successful build-state save", "CREATE TRIGGER fail_graph_ready_insert BEFORE INSERT ON derived_projection_builds WHEN NEW.status = 'READY' BEGIN SELECT RAISE(ABORT, 'injected state failure'); END; CREATE TRIGGER fail_graph_ready_update BEFORE UPDATE ON derived_projection_builds WHEN NEW.status = 'READY' BEGIN SELECT RAISE(ABORT, 'injected state failure'); END;"]
  ])("rolls back old graph when %s fails", async (_failure, trigger) => {
    const { store, db } = await setup("w5-l06-atomic-");
    const seeded = seedCompleteProjection(store);
    db.exec(trigger);

    const nextNodes = [graphNode("node:new-a"), graphNode("node:new-b")];
    const nextEdges = [graphEdge("edge:new", nextNodes[0]!.id, nextNodes[1]!.id)];
    expect(() => store.replaceGraphProjection(scope, nextNodes, nextEdges, {
      buildState: readyState("fingerprint-new", 20)
    })).toThrow();

    expect(store.listGraphProjection(scope)).toEqual({ nodes: seeded.nodes, edges: seeded.edges });
    expect(store.getDerivedProjectionBuildState(scope, "GRAPH")).toEqual(seeded.state);
  });

  it("rejects missing edge endpoints before replacing the prior projection", async () => {
    const { store } = await setup("w5-l06-endpoint-");
    const seeded = seedCompleteProjection(store);

    expect(() => store.replaceGraphProjection(scope, [graphNode("node:new")], [
      graphEdge("edge:missing", "node:new", "node:not-in-projection")
    ], { buildState: readyState("fingerprint-new", 20) })).toThrow(/GRAPH_ENDPOINT_MISSING/);

    expect(store.listGraphProjection(scope)).toEqual({ nodes: seeded.nodes, edges: seeded.edges });
    expect(store.getDerivedProjectionBuildState(scope, "GRAPH")).toEqual(seeded.state);
  });

  it("records FAILED after a rebuild error while preserving the last complete graph", async () => {
    const { store, db } = await setup("w5-l06-coordinator-failure-");
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    const actor = { kind: "user" as const, id: "author" };
    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "旧图实体",
      actor,
      operationId: "create-entity-for-atomic-rebuild"
    });
    kernel.rebuildGraph(scope);
    const previousProjection = store.listGraphProjection(scope);
    const persistedStatuses: string[] = [];
    const saveBuildState = store.saveDerivedProjectionBuildState.bind(store);
    store.saveDerivedProjectionBuildState = (state) => {
      persistedStatuses.push(state.status);
      saveBuildState(state);
    };

    db.exec("CREATE TRIGGER fail_graph_node BEFORE INSERT ON narrative_graph_nodes BEGIN SELECT RAISE(ABORT, 'injected graph failure'); END;");
    expect(() => kernel.rebuildGraph(scope)).toThrow(/injected graph failure/);
    db.exec("DROP TRIGGER fail_graph_node;");

    expect(store.listGraphProjection(scope)).toEqual(previousProjection);
    expect(persistedStatuses).toEqual(["RUNNING", "FAILED"]);
    expect(store.getDerivedProjectionBuildState(scope, "GRAPH")).toMatchObject({
      status: "FAILED",
      successfulAuthorityFingerprint: expect.any(String),
      error: expect.stringContaining("injected graph failure")
    });
  });

  it("turns a persisted interrupted graph request into a retryable state on startup", async () => {
    const { store } = await setup("w5-l06-startup-recovery-");
    store.saveDerivedProjectionBuildState({
      ...scope,
      projectionKind: "GRAPH",
      namespace: null,
      authorityFingerprint: "requested-fingerprint",
      successfulAuthorityFingerprint: "last-successful-fingerprint",
      lastSuccessfulAt: 10,
      status: "RUNNING",
      error: null,
      startedAt: 20,
      completedAt: null,
      updatedAt: 20
    });

    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    expect(store.getDerivedProjectionBuildState(scope, "GRAPH")).toMatchObject({
      authorityFingerprint: "requested-fingerprint",
      successfulAuthorityFingerprint: "last-successful-fingerprint",
      status: "STALE",
      error: expect.stringContaining("Ready for retry")
    });

    kernel.rebuildGraph(scope);
    expect(store.getDerivedProjectionBuildState(scope, "GRAPH")).toMatchObject({
      status: "READY",
      successfulAuthorityFingerprint: expect.any(String)
    });
  });

  it("keeps accepted Authority successful when graph projection fails and allows recovery", async () => {
    const { store, db } = await setup("w5-l06-authority-recovery-");
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    const actor = { kind: "user" as const, id: "author" };
    const { proposal } = kernel.design.proposeDesignChange({
      ...scope,
      actor,
      operationId: "propose-authority-recovery",
      intent: "Add a world artifact",
      changeSet: {
        added: [{
          id: "artifact:authority-recovery",
          domain: "WORLD",
          name: "恢复测试世界",
          naturalLanguageDesc: "Used to verify durable acceptance before projection recovery.",
          structuredPayload: {},
          constraints: []
        }],
        updated: [],
        removed: []
      }
    });
    db.exec("CREATE TRIGGER fail_graph_node BEFORE INSERT ON narrative_graph_nodes BEGIN SELECT RAISE(ABORT, 'injected graph failure'); END;");

    const accepted = kernel.design.acceptDesignProposal({
      proposalId: proposal.id,
      actor,
      operationId: "accept-authority-recovery",
      expectedCurrentRevisionId: null
    });

    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)?.id).toBe(accepted.id);
    expect(kernel.design.listDesignRevisions(scope).map((revision) => revision.id)).toEqual([accepted.id]);
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) => state.projectionKind === "GRAPH")).toMatchObject({
      status: "FAILED",
      error: expect.stringContaining("injected graph failure")
    });

    db.exec("DROP TRIGGER fail_graph_node;");
    kernel.rebuildGraph(scope);

    expect(kernel.design.getCurrentAcceptedDesignRevision(scope)?.id).toBe(accepted.id);
    expect(kernel.design.listDesignRevisions(scope)).toHaveLength(1);
    expect(store.getDerivedProjectionBuildState(scope, "GRAPH")).toMatchObject({ status: "READY" });
  });

  it("rejects node identifiers already owned by another branch", async () => {
    const { store } = await setup("w5-l06-cross-scope-");
    const otherScope = { projectId: scope.projectId, branchId: "other-branch" };
    store.replaceGraphProjection(otherScope, [{ ...graphNode("node:shared"), branchId: otherScope.branchId }], []);

    expect(() => store.replaceGraphProjection(scope, [graphNode("node:shared")], [], {
      buildState: readyState("fingerprint-current", 20)
    })).toThrow(/GRAPH_ID_SCOPE_COLLISION/);
    expect(store.listGraphProjection(otherScope).nodes.map((node) => node.id)).toEqual(["node:shared"]);
    expect(store.listGraphProjection(scope)).toEqual({ nodes: [], edges: [] });
  });

  it("normalizes legacy NULL namespace duplicates while retaining the latest status and successful baseline", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    db.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL,
        description TEXT NOT NULL
      );
      INSERT INTO schema_migrations VALUES (38, 1, 'pre-normalization');
      -- v38 already owns this dependent projection table; seed its historical columns.
      CREATE TABLE character_knowledge_projections (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
        canon_revision_id TEXT NOT NULL, character_entity_id TEXT NOT NULL,
        proposition_id TEXT NOT NULL, state TEXT NOT NULL, effective_chapter_id TEXT,
        source_canon_event_id TEXT, provenance_json TEXT
      );
      CREATE TABLE derived_projection_builds (
        project_id TEXT NOT NULL,
        branch_id TEXT NOT NULL,
        projection_kind TEXT NOT NULL,
        namespace TEXT,
        authority_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        started_at INTEGER,
        completed_at INTEGER,
        updated_at INTEGER NOT NULL,
        successful_authority_fingerprint TEXT,
        last_successful_at INTEGER,
        PRIMARY KEY (project_id, branch_id, projection_kind, namespace)
      );
      CREATE INDEX idx_derived_projection_status
        ON derived_projection_builds(project_id, branch_id, status, updated_at DESC);
      INSERT INTO derived_projection_builds VALUES
        ('p', 'main', 'GRAPH', NULL, 'fingerprint-old', 'READY', NULL, 1, 2, 10, 'fingerprint-old', 2),
        ('p', 'main', 'GRAPH', NULL, 'fingerprint-new', 'FAILED', 'latest failure', 3, NULL, 20, NULL, NULL);
    `);

    migrateDatabase(db);

    const rows = db.prepare("SELECT * FROM derived_projection_builds").all() as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      project_id: "p",
      branch_id: "main",
      projection_kind: "GRAPH",
      namespace: "",
      authority_fingerprint: "fingerprint-new",
      status: "FAILED",
      successful_authority_fingerprint: "fingerprint-old",
      last_successful_at: 2,
      error: "latest failure"
    });
  });

  it("marks graph state stale when Realization or Plan Drift inputs change, then advances the successful baseline on rebuild", async () => {
    const { store } = await setup("w5-l06-realization-baseline-");
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    store.registerChapterOrder({
      ...scope,
      chapterId: "chapter-1",
      narrativeOrder: 1,
      createdAt: 1
    });

    kernel.rebuildGraph(scope);
    const initialState = store.getDerivedProjectionBuildState(scope, "GRAPH")!;
    expect(initialState.status).toBe("READY");

    const realization: RealizationReport = {
      id: "realization-1",
      ...scope,
      planRevisionId: "plan-1",
      canonRevisionId: "canon-1",
      chapterId: "chapter-1",
      chapterNumber: 1,
      chapterRealizations: [],
      plotRealizations: [],
      arcRealizations: [],
      volumeRealizations: [],
      bookRealization: {
        targetLevel: "BOOK",
        targetId: "book-1",
        progress: "NOT_STARTED",
        relation: "MATCHED",
        explanation: "",
        evidenceEventIds: []
      },
      computedAt: 2
    };
    store.saveRealizationReport(realization);
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) => state.projectionKind === "GRAPH")?.status).toBe("STALE");

    kernel.rebuildGraph(scope);
    const realizationReady = store.getDerivedProjectionBuildState(scope, "GRAPH")!;
    expect(realizationReady.status).toBe("READY");
    expect(realizationReady.successfulAuthorityFingerprint).not.toBe(initialState.successfulAuthorityFingerprint);

    const drift: PlanDriftReport = {
      id: "drift-1",
      ...scope,
      planRevisionId: "plan-1",
      canonRevisionId: "canon-1",
      chapterNumber: 1,
      driftStatus: "MATCHED",
      divergedPlotNodeIds: [],
      unplannedPlotNodeIds: [],
      invalidatedFuturePlotNodeIds: [],
      affectedNarrativeRegion: {
        startChapter: 1,
        endChapter: 1,
        affectedPlotNodeIds: [],
        affectedArcIds: []
      },
      recommendedDisposition: "DEFER_DECISION",
      explanation: "",
      createdAt: 3
    };
    store.savePlanDriftReport(drift);
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) => state.projectionKind === "GRAPH")?.status).toBe("STALE");

    kernel.rebuildGraph(scope);
    const driftReady = store.getDerivedProjectionBuildState(scope, "GRAPH")!;
    expect(driftReady.status).toBe("READY");
    expect(driftReady.successfulAuthorityFingerprint).not.toBe(realizationReady.successfulAuthorityFingerprint);
  });

  it("tracks Search freshness by the inputs of each namespace", async () => {
    const { store } = await setup("w5-l06-search-fingerprint-");
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);
    const actor = { kind: "user" as const, id: "author" };
    const artifact = kernel.createWorkspaceArtifact({
      id: "workspace:search-fingerprint",
      ...scope,
      type: "AUTHOR_NOTE",
      title: "Initial note",
      content: "Initial workspace content.",
      actor,
      operationId: "create-search-fingerprint-note"
    });
    kernel.rebuildSearchIndex(scope);

    const beforeUpdate = kernel.getDerivedProjectionBuildStates(scope);
    expect(beforeUpdate.filter((state) => state.projectionKind === "SEARCH")).toHaveLength(6);
    expect(beforeUpdate.filter((state) => state.projectionKind === "SEARCH").every((state) => state.status === "READY")).toBe(true);

    kernel.updateWorkspaceArtifact({
      id: artifact.id,
      title: "Updated note",
      content: "Updated workspace content.",
      actor,
      operationId: "update-search-fingerprint-note"
    });

    const afterUpdate = kernel.getDerivedProjectionBuildStates(scope).filter((state) => state.projectionKind === "SEARCH");
    expect(afterUpdate.find((state) => state.namespace === "WORKSPACE")?.status).toBe("READY");
    for (const namespace of ["DESIGN", "PLAN", "CANON", "SOURCE", "RESEARCH"]) {
      expect(afterUpdate.find((state) => state.namespace === namespace)?.status).toBe("READY");
    }
  });

  it("distinguishes a never-built Search namespace from a successful empty one", async () => {
    const { store } = await setup("w5-l06-search-empty-");
    const kernel = new NarrativeKernel(store);
    kernels.push(kernel);

    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) =>
      state.projectionKind === "SEARCH" && state.namespace === "DESIGN"
    )?.status).toBe("PENDING");

    const result = kernel.rebuildSearchIndex(scope, "DESIGN");
    expect(result?.totalIndexed).toBe(0);
    expect(store.listSearchDocuments(scope, { namespace: "DESIGN" })).toEqual([]);
    expect(kernel.getDerivedProjectionBuildStates(scope).find((state) =>
      state.projectionKind === "SEARCH" && state.namespace === "DESIGN"
    )?.status).toBe("READY");
  });
});
