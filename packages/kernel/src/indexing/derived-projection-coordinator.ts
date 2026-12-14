import type {
  DerivedProjectionBuildState,
  NarrativeStore,
  ProjectBranch,
  SearchNamespace,
  WorkspaceArtifactType
} from "@narrative-os/contracts";
import type { SearchIndexer } from "./search-indexer.js";
import type { GraphIndexer } from "./graph-indexer.js";

class AuthorityChangedDuringDerivedBuildError extends Error {
  constructor() {
    super("Authority changed while the derived projection was building.");
    this.name = "AuthorityChangedDuringDerivedBuildError";
  }
}

export class DerivedProjectionCoordinator {
  readonly #store: NarrativeStore;
  readonly #searchIndexer: SearchIndexer;
  readonly #graphIndexer: GraphIndexer;

  constructor(store: NarrativeStore, searchIndexer: SearchIndexer, graphIndexer: GraphIndexer) {
    this.#store = store;
    this.#searchIndexer = searchIndexer;
    this.#graphIndexer = graphIndexer;
    this.#store.resetInterruptedDerivedBuilds?.();
  }

  get searchIndexer(): SearchIndexer {
    return this.#searchIndexer;
  }

  get graphIndexer(): GraphIndexer {
    return this.#graphIndexer;
  }

  #graphFingerprint(scope: ProjectBranch): string {
    if (!scope?.projectId || !scope?.branchId) {
      return JSON.stringify({});
    }
    const activeEntities = this.#store.listEntities(scope);
    const lineageById = new Map(
      activeEntities.flatMap((entity) => this.#store.listEntityLineage(entity.id)).map((event) => [event.id, event] as const)
    );
    const projectionEntities = new Map(activeEntities.map((entity) => [entity.id, entity] as const));
    for (const event of lineageById.values()) {
      for (const entityId of [event.sourceEntityId, event.targetEntityId]) {
        if (!entityId || projectionEntities.has(entityId)) continue;
        const historicalEntity = this.#store.getEntity(entityId);
        if (historicalEntity?.projectId === scope.projectId && historicalEntity.branchId === scope.branchId) {
          projectionEntities.set(historicalEntity.id, historicalEntity);
        }
      }
    }
    const entities = Array.from(projectionEntities.values()).map((entity) => ({
      id: entity.id,
      displayName: entity.displayName,
      aliases: entity.aliases.map((alias) => alias.alias).sort(),
      lifecycleState: entity.lifecycleState,
      secretIdentities: (entity as any).secretIdentities ?? []
    })).sort((a, b) => a.id.localeCompare(b.id));
    const mentions = this.#store.listMentions(scope).map((mention) => ({
      id: mention.id,
      text: mention.text,
      entityId: mention.entityId ?? null,
      bindings: (this.#store.listMentionBindings?.(mention.id) ?? []).map((b) => ({
        id: b.id,
        entityId: b.entityId,
        state: b.state,
        evidenceAnchorId: b.evidenceAnchorId
      }))
    })).sort((a, b) => a.id.localeCompare(b.id));
    const lineage = Array.from(lineageById.values()).map((event) => ({
      id: event.id,
      kind: event.kind,
      sourceEntityId: event.sourceEntityId,
      targetEntityId: event.targetEntityId ?? null,
      createdAt: event.createdAt
    })).sort((a, b) => a.id.localeCompare(b.id));
    const workspace = this.#store.listWorkspaceArtifacts(scope).map((artifact) => ({
      id: artifact.id,
      type: artifact.type,
      state: artifact.state,
      content: artifact.content,
      updatedAt: artifact.updatedAt
    })).sort((a, b) => a.id.localeCompare(b.id));
    const dependencies = this.#store.listDependencyEdges(scope).map((edge) => ({
      id: edge.id,
      upstreamId: edge.upstreamId,
      upstreamKind: edge.upstreamKind,
      downstreamId: edge.downstreamId,
      downstreamKind: edge.downstreamKind,
      edgeKind: edge.edgeKind,
      reason: edge.reason,
      scope: edge.scope,
      createdAt: edge.createdAt
    })).sort((a, b) => a.id.localeCompare(b.id));
    const realization = this.#store.listChapterCatalog(scope).map((chapter) => {
      const report = this.#store.getRealizationReport(scope, chapter.chapterId);
      return {
        chapterId: chapter.chapterId,
        narrativeOrder: chapter.narrativeOrder,
        title: chapter.title ?? null,
        report: report ? {
          chapterNumber: report.chapterNumber,
          planRevisionId: report.planRevisionId,
          canonRevisionId: report.canonRevisionId,
          plotRealizations: report.plotRealizations.map((item) => ({
            targetId: item.targetId,
            evidenceEventIds: [...item.evidenceEventIds]
          }))
        } : null
      };
    });
    const planDrift = this.#store.listPlanDriftReports(scope).map((report) => ({
      id: report.id,
      chapterNumber: report.chapterNumber,
      driftStatus: report.driftStatus,
      divergedPlotNodeIds: [...report.divergedPlotNodeIds],
      explanation: report.explanation
    })).sort((a, b) => a.id.localeCompare(b.id));
    return JSON.stringify({
      canon: this.#store.getActiveNarrativeRevision(scope)?.activeRevisionId ?? null,
      design: this.#store.getCurrentAcceptedDesignRevision(scope)?.id ?? null,
      plan: this.#store.getCurrentAcceptedPlanRevision(scope)?.id ?? null,
      source: this.#store.listSourceRevisionsForBranch(scope).map((item) => item.id).sort(),
      entities,
      mentions,
      lineage,
      workspace,
      dependencies,
      realization,
      planDrift,
      knowledgeVersion: this.#store.getKnowledgeVersion(scope)
    });
  }

  #searchFingerprint(scope: ProjectBranch, namespace: string): string {
    switch (namespace) {
      case "DESIGN":
        return JSON.stringify(this.#store.getCurrentAcceptedDesignRevision(scope));
      case "PLAN":
        return JSON.stringify(this.#store.getCurrentAcceptedPlanRevision(scope));
      case "CANON": {
        const active = this.#store.getActiveNarrativeRevision(scope);
        return JSON.stringify({
          activeRevisionId: active?.activeRevisionId ?? null,
          events: active
            ? this.#store.listEffectiveCanonEvents(scope, active.activeRevisionId, { kind: "LATEST_CANON" })
            : []
        });
      }
      case "SOURCE":
        return JSON.stringify(this.#store.listSourceRevisionsForBranch(scope).map((revision) => ({
          id: revision.id,
          chapterId: revision.chapterId,
          versionNumber: revision.versionNumber,
          title: revision.title,
          content: revision.content,
          contentHash: revision.contentHash
        })).sort((a, b) => a.id.localeCompare(b.id)));
      case "WORKSPACE":
      case "RESEARCH":
        return JSON.stringify(this.#store.listWorkspaceArtifacts(scope)
          .filter((artifact) => (namespace === "RESEARCH") === (artifact.type === "RESEARCH"))
          .map((artifact) => ({
            id: artifact.id,
            type: artifact.type,
            state: artifact.state,
            title: artifact.title,
            content: artifact.content,
            entityReferences: artifact.entityReferences ?? []
          }))
          .sort((a, b) => a.id.localeCompare(b.id)));
      default:
        return JSON.stringify({ namespace });
    }
  }

  #fingerprint(scope: ProjectBranch, projectionKind: DerivedProjectionBuildState["projectionKind"], namespace: string | null): string {
    if (projectionKind === "GRAPH") return this.#graphFingerprint(scope);
    if (namespace) return this.#searchFingerprint(scope, namespace);
    return JSON.stringify(Object.fromEntries(
      ["DESIGN", "PLAN", "CANON", "SOURCE", "WORKSPACE", "RESEARCH"].map((searchNamespace) => [
        searchNamespace,
        this.#searchFingerprint(scope, searchNamespace)
      ])
    ));
  }

  #save(scope: ProjectBranch, projectionKind: DerivedProjectionBuildState["projectionKind"], namespace: string | null, authorityFingerprint: string, status: DerivedProjectionBuildState["status"], error: string | null, startedAt: number | null, completedAt: number | null, successfulAuthorityFingerprint?: string | null, lastSuccessfulAt?: number | null): void {
    if (!scope?.projectId || !scope?.branchId) return;
    this.#store.saveDerivedProjectionBuildState?.({
      ...scope,
      projectionKind,
      namespace,
      authorityFingerprint,
      ...(successfulAuthorityFingerprint !== undefined ? { successfulAuthorityFingerprint } : {}),
      ...(lastSuccessfulAt !== undefined ? { lastSuccessfulAt } : {}),
      status,
      error,
      startedAt,
      completedAt,
      updatedAt: Date.now()
    });
  }

  #run<T>(
    scope: ProjectBranch,
    projectionKind: DerivedProjectionBuildState["projectionKind"],
    namespace: string | null,
    operation: (commit?: { buildState?: DerivedProjectionBuildState; validateBeforeCommit?: () => void }) => T,
    failurePolicy: "throw" | "record" = "throw"
  ): T | undefined {
    if (!scope?.projectId || !scope?.branchId) return undefined;
    const startedAt = Date.now();
    let authorityFingerprint = JSON.stringify({ unavailable: true });
    let prior: DerivedProjectionBuildState | null | undefined;
    try {
      if (projectionKind === "GRAPH" && (!this.#store.replaceGraphProjection || !this.#store.saveDerivedProjectionBuildState)) {
        throw new Error("UNSUPPORTED_STORAGE: graph build state must commit atomically with its complete projection");
      }
      if (projectionKind === "SEARCH" && this.#store.saveDerivedProjectionBuildState && !this.#store.replaceSearchNamespace) {
        throw new Error("UNSUPPORTED_STORAGE: search build state must commit atomically with its namespace replacement");
      }
      authorityFingerprint = this.#fingerprint(scope, projectionKind, namespace);
      prior = this.#store.getDerivedProjectionBuildState?.(scope, projectionKind, namespace);
      this.#save(scope, projectionKind, namespace, authorityFingerprint, "RUNNING", null, startedAt, null, prior?.successfulAuthorityFingerprint ?? null, prior?.lastSuccessfulAt ?? null);
      const atomicProjection = projectionKind === "GRAPH" || (
        projectionKind === "SEARCH" && Boolean(this.#store.replaceSearchNamespace && this.#store.saveDerivedProjectionBuildState)
      );
      const completedAt = Date.now();
      const commit = atomicProjection ? {
        buildState: {
          ...scope,
          projectionKind,
          namespace,
          authorityFingerprint,
          successfulAuthorityFingerprint: authorityFingerprint,
          lastSuccessfulAt: completedAt,
          status: "READY" as const,
          error: null,
          startedAt,
          completedAt,
          updatedAt: completedAt
        },
        validateBeforeCommit: () => {
          if (this.#fingerprint(scope, projectionKind, namespace) !== authorityFingerprint) {
            throw new AuthorityChangedDuringDerivedBuildError();
          }
        }
      } : undefined;
      const result = operation(commit);
      if (atomicProjection) return result;
      const currentFingerprint = this.#fingerprint(scope, projectionKind, namespace);
      const ready = currentFingerprint === authorityFingerprint;
      this.#save(scope, projectionKind, namespace, authorityFingerprint, ready ? "READY" : "STALE", ready ? null : "Authority changed while the derived projection was building.", startedAt, Date.now(), ready ? authorityFingerprint : prior?.successfulAuthorityFingerprint ?? null, ready ? Date.now() : prior?.lastSuccessfulAt ?? null);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const stale = error instanceof AuthorityChangedDuringDerivedBuildError;
      try {
        this.#save(scope, projectionKind, namespace, authorityFingerprint, stale ? "STALE" : "FAILED", message, startedAt, stale ? Date.now() : null, prior?.successfulAuthorityFingerprint ?? null, prior?.lastSuccessfulAt ?? null);
      } catch (stateError) {
        if (failurePolicy === "throw") throw stateError;
      }
      if (failurePolicy === "record") return undefined;
      throw error;
    }
  }

  getBuildStates(scope: ProjectBranch): readonly DerivedProjectionBuildState[] {
    const storedStates = this.#store.listDerivedProjectionBuildStates?.(scope) ?? [];
    const states = storedStates.map((state) => {
      const currentFingerprint = this.#fingerprint(scope, state.projectionKind, state.namespace ?? null);
      return state.successfulAuthorityFingerprint !== currentFingerprint && (state.status === "READY" || state.status === "RUNNING")
        ? { ...state, status: "STALE" as const, error: "Authority changed after the last successful derived build." }
        : state;
    });
    const existing = new Set(storedStates.map((state) => `${state.projectionKind}:${state.namespace ?? ""}`));
    const expectedBuilds: Array<Pick<DerivedProjectionBuildState, "projectionKind" | "namespace">> = [
      { projectionKind: "GRAPH", namespace: null },
      ...["DESIGN", "PLAN", "CANON", "SOURCE", "WORKSPACE", "RESEARCH"].map((namespace) => ({
        projectionKind: "SEARCH" as const,
        namespace
      }))
    ];
    const pending: DerivedProjectionBuildState[] = expectedBuilds.flatMap(({ projectionKind, namespace }) => {
      if (existing.has(`${projectionKind}:${namespace ?? ""}`)) return [];
      return [{
        ...scope,
        projectionKind,
        namespace: namespace ?? null,
        authorityFingerprint: this.#fingerprint(scope, projectionKind, namespace ?? null),
        successfulAuthorityFingerprint: null,
        lastSuccessfulAt: null,
        status: "PENDING",
        error: null,
        startedAt: null,
        completedAt: null,
        updatedAt: 0
      }];
    });
    return [...states, ...pending];
  }

  onDesignAccepted(scope: ProjectBranch): void {
    this.#run(scope, "SEARCH", "DESIGN", (commit) => this.#searchIndexer.incrementalUpdate(scope, "DESIGN", commit), "record");
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "DESIGN", commit), "record");
  }

  onPlanAccepted(scope: ProjectBranch): void {
    this.#run(scope, "SEARCH", "PLAN", (commit) => this.#searchIndexer.incrementalUpdate(scope, "PLAN", commit), "record");
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "PLAN", commit), "record");
  }

  onSourceUpdated(scope: ProjectBranch): void {
    this.#run(scope, "SEARCH", "SOURCE", (commit) => this.#searchIndexer.incrementalUpdate(scope, "SOURCE", commit), "record");
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "SOURCE", commit), "record");
  }

  onCanonActivated(scope: ProjectBranch): void {
    this.#run(scope, "SEARCH", "CANON", (commit) => this.#searchIndexer.incrementalUpdate(scope, "CANON", commit), "record");
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "CANON", commit), "record");
  }

  onWorkspaceArtifactUpdated(scope: ProjectBranch, type?: WorkspaceArtifactType): void {
    if (type === "RESEARCH") {
      this.#run(scope, "SEARCH", "RESEARCH", (commit) => this.#searchIndexer.incrementalUpdate(scope, "RESEARCH", commit), "record");
    } else if (type !== undefined) {
      this.#run(scope, "SEARCH", "WORKSPACE", (commit) => this.#searchIndexer.incrementalUpdate(scope, "WORKSPACE", commit), "record");
    } else {
      // Rebuild both to clean up any namespace migration ghosts
      this.#run(scope, "SEARCH", "WORKSPACE", (commit) => this.#searchIndexer.incrementalUpdate(scope, "WORKSPACE", commit), "record");
      this.#run(scope, "SEARCH", "RESEARCH", (commit) => this.#searchIndexer.incrementalUpdate(scope, "RESEARCH", commit), "record");
    }
  }

  onKnowledgeUpdated(scope: ProjectBranch): void {
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "KNOWLEDGE", commit), "record");
  }

  onIdentityUpdated(scope: ProjectBranch): void {
    this.#run(scope, "SEARCH", "DESIGN", (commit) => this.#searchIndexer.incrementalUpdate(scope, "DESIGN", commit), "record");
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "ENTITY", commit), "record");
  }

  onRealizationUpdated(scope: ProjectBranch): void {
    this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, "REALIZATION", commit), "record");
  }

  rebuildSearch(scope: ProjectBranch, namespace?: string) {
    if (namespace) {
      return this.#run(scope, "SEARCH", namespace, (commit) => this.#searchIndexer.rebuildIndex(scope, namespace as any, commit));
    }
    const namespaces: SearchNamespace[] = ["DESIGN", "PLAN", "CANON", "SOURCE", "WORKSPACE", "RESEARCH"];
    let totalResult = { inserted: 0, updated: 0, skipped: 0, totalIndexed: 0 };
    for (const ns of namespaces) {
      const res = this.#run(scope, "SEARCH", ns, (commit) => this.#searchIndexer.rebuildIndex(scope, ns, commit));
      if (res) {
        totalResult.inserted += res.inserted;
        totalResult.updated += res.updated;
        totalResult.skipped += res.skipped;
        totalResult.totalIndexed += res.totalIndexed;
      }
    }
    return totalResult;
  }

  rebuildGraph(scope: ProjectBranch) {
    return this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.rebuildGraph(scope, commit));
  }

  incrementalUpdateGraph(scope: ProjectBranch, nodeClass: Parameters<GraphIndexer["incrementalUpdate"]>[1]) {
    return this.#run(scope, "GRAPH", null, (commit) => this.#graphIndexer.incrementalUpdate(scope, nodeClass, commit));
  }

  rebuildAll(scope: ProjectBranch): void {
    this.rebuildSearch(scope);
    this.rebuildGraph(scope);
  }
}
