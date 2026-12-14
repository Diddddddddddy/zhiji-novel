import type {
  CharacterKnowledge,
  EntityLineageEvent,
  EvidenceAnchor,
  GraphNodeClass,
  GraphStats,
  MentionBinding,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  NarrativeStore,
  ProjectBranch,
  RealizationReport
} from "@narrative-os/contracts";
import type { DerivedProjectionBuildState } from "@narrative-os/contracts";
import { DesignGraphProjector } from "./design-graph-projector.js";
import { PlanGraphProjector } from "./plan-graph-projector.js";
import { CanonGraphProjector } from "./canon-graph-projector.js";
import { EvidenceGraphProjector } from "./evidence-graph-projector.js";
import { KnowledgeGraphProjector } from "./knowledge-graph-projector.js";
import { RealizationGraphProjector } from "./realization-graph-projector.js";
import { IdentityGraphProjector } from "./identity-graph-projector.js";

export class GraphIndexer {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  rebuildGraph(
    scope: ProjectBranch,
    commit?: { buildState?: DerivedProjectionBuildState; validateBeforeCommit?: () => void }
  ): GraphStats {
    const nodesMap = new Map<string, NarrativeGraphNode>();
    const edgesMap = new Map<string, NarrativeGraphEdge>();

    const addNodesAndEdges = (bundle: { nodes: readonly NarrativeGraphNode[]; edges: readonly NarrativeGraphEdge[] }) => {
      for (const n of bundle.nodes) {
        nodesMap.set(n.id, n);
      }
      for (const e of bundle.edges) {
        edgesMap.set(e.id, e);
      }
    };

    // 2. Project Design & Entities
    const activeDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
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
    const entities = Array.from(projectionEntities.values());
    addNodesAndEdges(DesignGraphProjector.project(scope, activeDesign, entities));

    // 3. Project Plan
    const activePlan = this.#store.getCurrentAcceptedPlanRevision(scope);
    addNodesAndEdges(PlanGraphProjector.project(scope, activePlan, new Set(entities.map((entity) => entity.id))));

    // 4. Project Canon
    const activeRev = this.#store.getActiveNarrativeRevision(scope);
    const canonEvents = activeRev
      ? this.#store.listEffectiveCanonEvents(scope, activeRev.activeRevisionId, { kind: "LATEST_CANON" })
      : [];
    addNodesAndEdges(CanonGraphProjector.project(scope, canonEvents, activeRev?.activeRevisionId));

    // 5. Project Evidence & Source
    const sourceRevisions = this.#store.listSourceRevisionsForBranch(scope);
    const evidenceAnchors: EvidenceAnchor[] = [];
    for (const ev of canonEvents) {
      for (const anchorId of ev.evidenceAnchorIds ?? []) {
        const anchor = this.#store.getEvidenceAnchor(anchorId);
        if (anchor) evidenceAnchors.push(anchor);
      }
    }
    addNodesAndEdges(EvidenceGraphProjector.project(scope, evidenceAnchors, sourceRevisions));

    // 6. Project Knowledge
    const charKnowledge: CharacterKnowledge[] = [];
    for (const ent of entities) {
      if (ent.type === "Character") {
        charKnowledge.push(...this.#store.listCharacterKnowledge(scope, ent.id));
      }
    }
    const readerKnowledge = this.#store.listReaderKnowledge(scope);
    addNodesAndEdges(KnowledgeGraphProjector.project(scope, charKnowledge, readerKnowledge, canonEvents));

    // 7. Project Realization
    const realizationReports: RealizationReport[] = [];
    const chapterCatalog = this.#store.listChapterCatalog(scope);
    for (const ch of chapterCatalog) {
      const rep = this.#store.getRealizationReport(scope, ch.chapterId);
      if (rep) realizationReports.push(rep);
    }
    const planDriftReports = this.#store.listPlanDriftReports(scope);
    addNodesAndEdges(RealizationGraphProjector.project(scope, realizationReports, planDriftReports));

    // 8. Project Identity
    const lineageEvents: EntityLineageEvent[] = Array.from(lineageById.values());
    const mentions = this.#store.listMentions(scope);
    const mentionBindings: MentionBinding[] = [];
    for (const m of mentions) {
      mentionBindings.push(...this.#store.listMentionBindings(m.id));
    }
    addNodesAndEdges(IdentityGraphProjector.project(scope, entities, lineageEvents, mentions, mentionBindings));

    // Persisted dependency inputs survive projection replacement. Connect
    // known authority nodes where possible; unresolved external targets are
    // represented explicitly as derived reference nodes rather than dangling
    // edges. Original domain IDs remain in edge metadata for Impact consumers.
    const dependencyNodeClass = (kind: string): GraphNodeClass => {
      if (kind === "ENTITY" || kind === "ALIAS") return "ENTITY";
      if (kind === "CANON_EVENT" || kind === "HARD_STATE") return "CANON";
      if (kind === "MENTION") return "EVIDENCE";
      if (kind === "CONTEXT") return "REALIZATION";
      return "PLAN";
    };
    const dependencyEndpoint = (kind: string, domainId: string): string => {
      const expectedClass = dependencyNodeClass(kind);
      const known = Array.from(nodesMap.values()).find((node) => {
        if (node.nodeClass !== expectedClass) return false;
        if (kind === "ALIAS") return node.label === "Alias" && (node.title === domainId || node.metadata?.alias === domainId);
        if (kind === "CHAPTER") return node.chapterId === domainId || node.authorityId === domainId || node.authorityId === `chapter-${domainId}`;
        return node.authorityId === domainId;
      });
      if (known) return known.id;

      const id = `node:DEPENDENCY:${scope.projectId}:${scope.branchId}:${encodeURIComponent(kind)}:${encodeURIComponent(domainId)}`;
      if (!nodesMap.has(id)) {
        const now = Date.now();
        nodesMap.set(id, {
          id,
          projectId: scope.projectId,
          branchId: scope.branchId,
          nodeClass: expectedClass,
          authorityId: domainId,
          title: domainId,
          label: `Unresolved ${kind} dependency reference`,
          metadata: { dependencyEndpoint: true, referenceKind: kind, referenceId: domainId },
          createdAt: now,
          updatedAt: now
        });
      }
      return id;
    };
    for (const dependency of this.#store.listDependencyEdges(scope)) {
      const upstreamNodeId = dependencyEndpoint(dependency.upstreamKind, dependency.upstreamId);
      const downstreamNodeId = dependencyEndpoint(dependency.downstreamKind, dependency.downstreamId);
      edgesMap.set(`edge:DEPENDENCY:${dependency.id}`, {
        id: `edge:DEPENDENCY:${dependency.id}`,
        projectId: dependency.projectId,
        branchId: dependency.branchId,
        sourceNodeId: downstreamNodeId,
        targetNodeId: upstreamNodeId,
        edgeClass: "DEPENDENCY",
        edgeKind: dependency.edgeKind,
        confidence: "DETERMINISTIC",
        metadata: {
          description: dependency.reason,
          upstreamKind: dependency.upstreamKind,
          downstreamKind: dependency.downstreamKind,
          upstreamId: dependency.upstreamId,
          downstreamId: dependency.downstreamId
        },
        createdAt: dependency.createdAt
      });
    }

    // Build completely before replacing the previous projection. SQLite
    // storage performs the replacement in one transaction, so a projection
    // failure leaves the last valid derived state queryable.
    const allNodes = Array.from(nodesMap.values());
    const allEdges = Array.from(edgesMap.values());
    if (this.#store.replaceGraphProjection) {
      return this.#store.replaceGraphProjection(scope, allNodes, allEdges, commit);
    }
    throw new Error("UNSUPPORTED_STORAGE: store must support transactional replaceGraphProjection");
  }

  incrementalUpdate(
    scope: ProjectBranch,
    nodeClass: GraphNodeClass,
    commit?: { buildState?: DerivedProjectionBuildState; validateBeforeCommit?: () => void }
  ): GraphStats {
    // Node-class deletion cannot preserve cross-projector edges. Rebuild the
    // whole scope until projection ownership is implemented and verified.
    return this.rebuildGraph(scope, commit);
  }
}
