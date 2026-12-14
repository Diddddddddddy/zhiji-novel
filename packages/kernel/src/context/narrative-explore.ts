import {
  type ContextItem,
  type ContextProfile,
  type DrilldownPointer,
  type EvidencePointer,
  type GraphExpansionSummary,
  type HardNarrativeState,
  type NarrativeBoundary,
  type NarrativeExploreQuery,
  type NarrativeExploreResult,
  type NarrativeSearchResult,
  type NarrativeStore,
  type ProjectBranch,
  type RevisionsUsed,
  applyCanonEventToState,
  createInitialHardState,
  normalizeNarrativeBoundary
} from "@narrative-os/contracts";
import { ContextCompiler } from "./context-compiler.js";
import { NarrativeSpineBuilder } from "./narrative-spine-builder.js";
import { ProfileRules } from "./profile-rules.js";
import { BudgetAllocator } from "./budget-allocator.js";

export class NarrativeExplore {
  readonly #store: NarrativeStore;
  readonly #compiler: ContextCompiler;
  readonly #spineBuilder: NarrativeSpineBuilder;
  readonly #profileRules: ProfileRules;
  readonly #budgetAllocator: BudgetAllocator;

  constructor(store: NarrativeStore) {
    this.#store = store;
    this.#compiler = new ContextCompiler(store);
    this.#spineBuilder = new NarrativeSpineBuilder();
    this.#profileRules = new ProfileRules(store);
    this.#budgetAllocator = new BudgetAllocator();
  }

  get compiler(): ContextCompiler {
    return this.#compiler;
  }

  explore(query: NarrativeExploreQuery): NarrativeExploreResult {
    const scope: ProjectBranch = { projectId: query.projectId, branchId: query.branchId };
    const warnings: string[] = [];

    const derivedStates = this.#store.listDerivedProjectionBuildStates?.(scope) ?? [];
    if (derivedStates.some((s) => s.status === "FAILED" || s.status === "STALE")) {
      warnings.push("GRAPH_DERIVED_STATE_STALE");
    }

    // 0. Active revisions
    const activeCanon = this.#store.getActiveNarrativeRevision(scope);
    const activeDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
    const activePlan = this.#store.getCurrentAcceptedPlanRevision(scope);

    const revisionsUsed: RevisionsUsed = {
      canonRevisionId: activeCanon?.activeRevisionId ?? null,
      designRevisionId: activeDesign?.id ?? null,
      planRevisionId: activePlan?.id ?? null
    };

    // 1. Boundary
    const boundary: NarrativeBoundary = normalizeNarrativeBoundary(
      query.boundary ?? query.boundaryChapterId,
      "PLAN_HEAD"
    );
    let boundaryChapterId = boundary.chapterId;
    if (!boundaryChapterId) {
      if (boundary.kind === "START_OF_STORY") {
        boundaryChapterId = "START_OF_STORY";
      } else {
        const catalog = this.#store.listChapterCatalog(scope);
        if (catalog.length > 0) {
          const sorted = [...catalog].sort((a, b) => b.narrativeOrder - a.narrativeOrder);
          boundaryChapterId = sorted[0]?.chapterId;
        } else if (activePlan?.chapterContracts?.length) {
          boundaryChapterId = activePlan.chapterContracts[activePlan.chapterContracts.length - 1]?.id;
        }
      }
    }

    // 2. Narrative Spine
    const catalog = this.#store.listChapterCatalog(scope);
    const boundaryChapter = boundaryChapterId
      ? catalog.find((chapter) => chapter.chapterId === boundaryChapterId)
      : undefined;
    const chapterContract = (boundaryChapterId && activePlan?.chapterContracts)
      ? activePlan.chapterContracts.find(
          (c) => c.id === boundaryChapterId ||
            `chapter-${c.chapterNumber}` === boundaryChapterId ||
            c.chapterNumber === boundaryChapter?.narrativeOrder
        )
      : undefined;

    const canonEvents = activeCanon
      ? this.#store.listEffectiveCanonEvents(scope, activeCanon.activeRevisionId, boundary)
      : [];

    const hardState: HardNarrativeState | null = activeCanon
      ? canonEvents.reduce((state, event) => applyCanonEventToState(state, event), createInitialHardState())
      : null;

    const spine = this.#spineBuilder.buildSpine(
      scope,
      chapterContract,
      hardState,
      query.povCharacterEntityId
    );

    // 3. Retrieval Seed Search
    let searchHits: NarrativeSearchResult[] = [];
    const queryText = (query.query ?? "").trim();
    const hasContent = !!(
      activeCanon ||
      (activeDesign?.artifacts?.length ?? 0) > 0 ||
      (activePlan?.plotNodes?.length ?? 0) > 0 ||
      (activePlan?.storyArcs?.length ?? 0) > 0 ||
      this.#store.listChapterCatalog(scope).length > 0 ||
      (this.#store.listEntities?.(scope)?.length ?? 0) > 0 ||
      (this.#store.listSourceRevisionsForBranch?.(scope)?.length ?? 0) > 0 ||
      (this.#store.listWorkspaceArtifacts?.(scope)?.length ?? 0) > 0
    );

    let isIndexReady = true;
    try {
      const stats = this.#store.getSearchIndexStats(scope);
      if (hasContent && stats.totalDocuments === 0 && !stats.lastRebuiltAt) {
        isIndexReady = false;
      }
    } catch {
      isIndexReady = false;
    }

    if (queryText.length > 0 && queryText !== "*") {
      if (!isIndexReady) {
        warnings.push("Search index is not ready (INDEX_NOT_READY): falling back to baseline spine reads");
      } else {
        try {
          searchHits = this.#store.search({
            projectId: query.projectId,
            branchId: query.branchId,
            query: queryText,
            limit: 20
          });
        } catch (err) {
          isIndexReady = false;
          warnings.push("Search index unavailable (INDEX_NOT_READY): falling back to baseline spine reads");
        }
      }
    }

    // 4. Focus domain node IDs & Graph Expansion
    const seedNodeIds: string[] = [];
    for (const hit of searchHits) {
      const doc = hit.document;
      if (doc.namespace === "CANON") {
        seedNodeIds.push(`node:CANON:${scope.projectId}:${scope.branchId}:${doc.authorityId}`);
      } else if (doc.namespace === "DESIGN") {
        seedNodeIds.push(`node:DESIGN:${scope.projectId}:${scope.branchId}:${doc.authorityId}`);
      } else if (doc.namespace === "PLAN") {
        if (doc.authorityId === "book-contract") {
          seedNodeIds.push(`node:PLAN:${scope.projectId}:${scope.branchId}:book`);
        } else if (doc.authorityId.startsWith("volume-") || doc.authorityId.startsWith("vol-")) {
          seedNodeIds.push(`node:PLAN:${scope.projectId}:${scope.branchId}:vol:${doc.authorityId.replace(/^vol(ume)?-/, "")}`);
        } else if (doc.arcIds.length > 0) {
          seedNodeIds.push(`node:PLAN:${scope.projectId}:${scope.branchId}:arc:${doc.authorityId}`);
        } else {
          seedNodeIds.push(`node:PLAN:${scope.projectId}:${scope.branchId}:plot:${doc.authorityId}`);
        }
      } else if (doc.namespace === "SOURCE") {
        seedNodeIds.push(`node:SOURCE:${scope.projectId}:${scope.branchId}:${doc.authorityId}`);
      }
      for (const entId of doc.entityIds ?? []) {
        seedNodeIds.push(`node:ENTITY:${scope.projectId}:${scope.branchId}:${entId}`);
      }
    }

    for (const entId of query.focusEntityIds ?? []) {
      seedNodeIds.push(`node:ENTITY:${scope.projectId}:${scope.branchId}:${entId}`);
    }
    for (const arcId of query.focusArcIds ?? []) {
      seedNodeIds.push(`node:PLAN:${scope.projectId}:${scope.branchId}:arc:${arcId}`);
    }

    let graphExpansionSummary: GraphExpansionSummary = {
      seedNodeIds,
      expandedNodeIds: [],
      totalNodes: 0,
      totalEdges: 0
    };

    const expandedAuthorities = new Map<string, { nodeClass: string; authorityId: string; title: string; metadata?: Record<string, unknown> }>();

    if (seedNodeIds.length > 0) {
      try {
        const neighborhood = this.#store.getGraphNeighborhood({
          projectId: scope.projectId,
          branchId: scope.branchId,
          nodeIds: seedNodeIds,
          maxDepth: 1,
          direction: "BOTH"
        });

        const expandedNodeIds: string[] = [];
        for (const node of neighborhood.nodes) {
          if (!seedNodeIds.includes(node.id)) {
            expandedNodeIds.push(node.id);
            expandedAuthorities.set(node.authorityId, {
              nodeClass: node.nodeClass,
              authorityId: node.authorityId,
              title: node.title,
              ...(node.metadata ? { metadata: node.metadata } : {})
            });
          }
        }

        graphExpansionSummary = {
          seedNodeIds,
          expandedNodeIds,
          totalNodes: neighborhood.nodes.length,
          totalEdges: neighborhood.edges.length
        };
      } catch (err) {
        warnings.push("Graph store unavailable: proceeding without graph expansion");
      }
    }

    // 5. Gather Candidate ContextItems (respecting active revision scope)
    const rawCandidates: ContextItem[] = [];

    const canonEventsMap = new Map<string, any>();
    for (const ev of canonEvents) {
      canonEventsMap.set(ev.id, ev);
    }

    const designArtifactsMap = new Map<string, any>();
    if (activeDesign) {
      for (const art of activeDesign.artifacts) {
        designArtifactsMap.set(art.id, art);
      }
    }

    const planArcsMap = new Map<string, any>();
    const planPlotsMap = new Map<string, any>();
    const planChaptersMap = new Map<string, any>();
    if (activePlan) {
      for (const arc of activePlan.storyArcs ?? []) planArcsMap.set(arc.id, arc);
      for (const p of activePlan.plotNodes ?? []) planPlotsMap.set(p.id, p);
      for (const ch of activePlan.chapterContracts ?? []) planChaptersMap.set(ch.id, ch);
    }

    // Add candidates from Search hits (if in active revisions)
    for (const hit of searchHits) {
      const doc = hit.document;
      if (doc.namespace === "CANON") {
        const ev = canonEventsMap.get(doc.authorityId);
        if (ev) {
          rawCandidates.push({
            id: `ctx-canon-${ev.id}`,
            sourceNamespace: "CANON",
            tier: "FULL",
            summary: `Canon event: ${ev.eventType}`,
            detail: JSON.stringify(ev.payload),
            ...(ev.evidenceAnchorIds?.[0] ? { evidenceAnchorId: ev.evidenceAnchorIds[0] } : {}),
            provenance: {
              eventId: ev.id,
              revisionId: ev.narrativeRevisionId,
              chapterId: ev.narrativeBoundary.chapterId,
              orderKey: ev.narrativeBoundary.orderKey,
              ...(ev.payload.propositionId ? { propositionId: ev.payload.propositionId } : {}),
              ...(ev.eventType.startsWith("Claim:") || ev.eventType === "CharacterKnowledgeChanged" ? { requiresPovKnowledge: true } : {})
            }
          });
        }
      } else if (doc.namespace === "DESIGN") {
        const art = designArtifactsMap.get(doc.authorityId);
        if (art) {
          rawCandidates.push({
            id: `ctx-design-${art.id}`,
            sourceNamespace: "DESIGN",
            tier: "FULL",
            summary: `${art.domain}: ${art.name}`,
            detail: art.naturalLanguageDesc,
            provenance: {
              artifactId: art.id,
              domain: art.domain,
              revisionId: activeDesign?.id,
              visibilityLevel: art.secretMetadata?.visibilityLevel ?? "PUBLIC_REVEALED",
              allowedRoles: art.secretMetadata?.allowedRoles ?? []
            },
            isSecretConstraint: art.domain === "SECRET" || !!art.secretMetadata
          });
        }
      } else if (doc.namespace === "PLAN") {
        const plot = planPlotsMap.get(doc.authorityId);
        if (plot) {
          rawCandidates.push({
            id: `ctx-plan-plot-${plot.id}`,
            sourceNamespace: "PLAN",
            tier: "FULL",
            summary: `Plot node: ${plot.title}`,
            detail: plot.intent,
            provenance: {
              plotNodeId: plot.id,
              arcId: plot.arcId,
              chapterNumber: plot.chapterPlacement?.exactChapterNumber
            }
          });
        } else {
          const arc = planArcsMap.get(doc.authorityId);
          if (arc) {
            rawCandidates.push({
              id: `ctx-plan-arc-${arc.id}`,
              sourceNamespace: "PLAN",
              tier: "FULL",
              summary: `Story arc: ${arc.title}`,
              detail: arc.goal,
              provenance: { arcId: arc.id }
            });
          } else {
            const ch = planChaptersMap.get(doc.authorityId);
            if (ch) {
              rawCandidates.push({
                id: `ctx-plan-chapter-${ch.id}`,
                sourceNamespace: "PLAN",
                tier: "FULL",
                summary: `Chapter Contract: Chapter ${ch.chapterNumber}`,
                detail: ch.chapterGoal ?? "",
                provenance: { chapterContractId: ch.id, chapterNumber: ch.chapterNumber }
              });
            } else if (doc.authorityId === "book-contract" && activePlan?.bookContract) {
              rawCandidates.push({
                id: "ctx-plan-book",
                sourceNamespace: "PLAN",
                tier: "FULL",
                summary: `Book Contract: ${activePlan.bookContract.title ?? "Book Contract"}`,
                detail: activePlan.bookContract.premise ?? "",
                provenance: { revisionId: activePlan.id }
              });
            }
          }
        }
      } else if (doc.namespace === "SOURCE") {
        const srcRev = this.#store.getSourceRevision(doc.authorityId);
        if (srcRev) {
          rawCandidates.push({
            id: `ctx-source-${srcRev.id}`,
            sourceNamespace: "SOURCE",
            tier: "FULL",
            summary: `Source Chapter ${srcRev.chapterId} (v${srcRev.versionNumber}): ${srcRev.title}`,
            detail: srcRev.content,
            provenance: {
              sourceRevisionId: srcRev.id,
              chapterId: srcRev.chapterId,
              versionNumber: srcRev.versionNumber,
              source: srcRev.origin.source
            }
          });
        }
      } else if (doc.namespace === "WORKSPACE" || doc.namespace === "RESEARCH") {
        const wsArtifact = this.#store.getWorkspaceArtifact?.(doc.authorityId);
        rawCandidates.push({
          id: `ctx-${doc.namespace.toLowerCase()}-${doc.authorityId}`,
          sourceNamespace: doc.namespace,
          tier: "FULL",
          summary: `[${doc.namespace}] ${doc.title || doc.summary}`,
          detail: wsArtifact?.content ?? doc.body,
          provenance: {
            artifactId: doc.authorityId,
            nonAuthority: true,
            type: wsArtifact?.type ?? doc.namespace
          }
        });
      }
    }

    // Add candidates from Graph expansion (if in active revisions)
    for (const [authId, exp] of expandedAuthorities.entries()) {
      if (exp.nodeClass === "ENTITY") {
        const ent = this.#store.getEntity(authId);
        if (ent) {
          rawCandidates.push({
            id: `ctx-entity-${ent.id}`,
            sourceNamespace: "DESIGN",
            tier: "FULL",
            summary: `Entity: ${ent.displayName} (${ent.type})`,
            detail: ent.aliases.map((a) => a.alias).join(", "),
            provenance: { entityId: ent.id, entityType: ent.type }
          });
        }
      } else if (exp.nodeClass === "CANON") {
        const ev = canonEventsMap.get(authId);
        if (ev) {
          rawCandidates.push({
            id: `ctx-canon-${ev.id}`,
            sourceNamespace: "CANON",
            tier: "FULL",
            summary: `Canon event: ${ev.eventType}`,
            detail: JSON.stringify(ev.payload),
            ...(ev.evidenceAnchorIds?.[0] ? { evidenceAnchorId: ev.evidenceAnchorIds[0] } : {}),
            provenance: {
              eventId: ev.id,
              revisionId: ev.narrativeRevisionId,
              chapterId: ev.narrativeBoundary.chapterId,
              orderKey: ev.narrativeBoundary.orderKey,
              ...(ev.payload.propositionId ? { propositionId: ev.payload.propositionId } : {}),
              ...(ev.eventType.startsWith("Claim:") || ev.eventType === "CharacterKnowledgeChanged" ? { requiresPovKnowledge: true } : {})
            }
          });
        }
      } else if (exp.nodeClass === "DESIGN") {
        const art = designArtifactsMap.get(authId);
        if (art) {
          rawCandidates.push({
            id: `ctx-design-${art.id}`,
            sourceNamespace: "DESIGN",
            tier: "FULL",
            summary: `${art.domain}: ${art.name}`,
            detail: art.naturalLanguageDesc,
            provenance: {
              artifactId: art.id,
              domain: art.domain,
              revisionId: activeDesign?.id,
              visibilityLevel: art.secretMetadata?.visibilityLevel ?? "PUBLIC_REVEALED",
              allowedRoles: art.secretMetadata?.allowedRoles ?? []
            },
            isSecretConstraint: art.domain === "SECRET" || !!art.secretMetadata
          });
        }
      } else if (exp.nodeClass === "PLAN") {
        const plot = planPlotsMap.get(authId);
        if (plot) {
          rawCandidates.push({
            id: `ctx-plan-plot-${plot.id}`,
            sourceNamespace: "PLAN",
            tier: "FULL",
            summary: `Plot node: ${plot.title}`,
            detail: plot.intent,
            provenance: {
              plotNodeId: plot.id,
              arcId: plot.arcId,
              chapterNumber: plot.chapterPlacement?.exactChapterNumber
            }
          });
        } else {
          const arc = planArcsMap.get(authId);
          if (arc) {
            rawCandidates.push({
              id: `ctx-plan-arc-${arc.id}`,
              sourceNamespace: "PLAN",
              tier: "FULL",
              summary: `Story arc: ${arc.title}`,
              detail: arc.goal,
              provenance: { arcId: arc.id }
            });
          }
        }
      }
    }

    // If query is empty or "*", or degraded mode when index is not ready: include baseline items within boundary
    if (queryText.length === 0 || queryText === "*" || !isIndexReady) {
      for (const ev of canonEvents) {
        rawCandidates.push({
          id: `ctx-canon-${ev.id}`,
          sourceNamespace: "CANON",
          tier: "FULL",
          summary: `Canon event: ${ev.eventType}`,
          detail: JSON.stringify(ev.payload),
          ...(ev.evidenceAnchorIds?.[0] ? { evidenceAnchorId: ev.evidenceAnchorIds[0] } : {}),
          provenance: {
            eventId: ev.id,
            revisionId: ev.narrativeRevisionId,
            chapterId: ev.narrativeBoundary.chapterId,
            orderKey: ev.narrativeBoundary.orderKey,
            ...(ev.payload.propositionId ? { propositionId: ev.payload.propositionId } : {}),
            ...(ev.eventType.startsWith("Claim:") || ev.eventType === "CharacterKnowledgeChanged" ? { requiresPovKnowledge: true } : {})
          }
        });
      }
      if (activeDesign) {
        for (const art of activeDesign.artifacts) {
          rawCandidates.push({
            id: `ctx-design-${art.id}`,
            sourceNamespace: "DESIGN",
            tier: "FULL",
            summary: `${art.domain}: ${art.name}`,
            detail: art.naturalLanguageDesc,
            provenance: {
              artifactId: art.id,
              domain: art.domain,
              revisionId: activeDesign.id,
              visibilityLevel: art.secretMetadata?.visibilityLevel ?? "PUBLIC_REVEALED",
              allowedRoles: art.secretMetadata?.allowedRoles ?? []
            },
            isSecretConstraint: art.domain === "SECRET" || !!art.secretMetadata
          });
        }
      }
      if (activePlan) {
        for (const p of activePlan.plotNodes ?? []) {
          rawCandidates.push({
            id: `ctx-plan-plot-${p.id}`,
            sourceNamespace: "PLAN",
            tier: "FULL",
            summary: `Plot node: ${p.title}`,
            detail: p.intent,
            provenance: {
              plotNodeId: p.id,
              arcId: p.arcId,
              chapterNumber: p.chapterPlacement?.exactChapterNumber
            }
          });
        }
      }
    }

    // Deduplicate candidates by id
    const candidateMap = new Map<string, ContextItem>();
    for (const c of rawCandidates) {
      if (!candidateMap.has(c.id)) {
        candidateMap.set(c.id, c);
      }
    }
    const dedupedCandidates = Array.from(candidateMap.values());

    // 6. Profile & Boundary & Knowledge Filtering
    const profile = query.profile ?? "WRITER";
    const filterResult = this.#profileRules.filterByProfile(
      scope,
      profile,
      dedupedCandidates,
      query.povCharacterEntityId,
      boundaryChapterId,
      activeCanon?.activeRevisionId,
      boundary.orderKey,
      activeDesign?.id
    );

    const allowedItems = [...filterResult.allowedItems];
    const withheldReasons = filterResult.withheldItems.map((w) => w.reason);
    if (withheldReasons.length > 0) {
      warnings.push(`${withheldReasons.length} items were withheld by visibility/profile filters`);
    }

    // 7. Evidence Attachment
    const evidencePointers: EvidencePointer[] = [];
    for (const item of allowedItems) {
      if (item.evidenceAnchorId) {
        const anchor = this.#store.getEvidenceAnchor(item.evidenceAnchorId);
        if (anchor) {
          evidencePointers.push({
            anchorId: anchor.id,
            sourceRevisionId: anchor.sourceRevisionId,
            chapterId: (item.provenance.chapterId as string) ?? boundaryChapterId ?? "",
            startOffset: anchor.startOffset,
            endOffset: anchor.endOffset,
            quotedText: profile === "WRITER" ? "" : anchor.quotedText
          });
        }
      }
    }

    // 8. Detail Mode formatting
    const detailMode = query.detailMode ?? "FULL";
    const formattedItems: ContextItem[] = allowedItems.map((item) => {
      if (detailMode === "POINTER") {
        return { ...item, detail: "", tier: "POINTER" };
      }
      if (detailMode === "COMPACT") {
        const compactDetail = item.detail && item.detail.length > 100
          ? `${item.detail.slice(0, 100)}...`
          : item.detail;
        return { ...item, detail: compactDetail ?? "", tier: "COMPACT" };
      }
      return item;
    });

    // 9. Budget Truncation
    let isTruncated = false;
    let finalItems = formattedItems;
    if (query.budget) {
      const allocated = this.#budgetAllocator.allocate(formattedItems, query.budget);
      finalItems = [...allocated.items];
      if (allocated.tokensEstimated > (query.budget.maxTokens ?? Infinity) || finalItems.length < formattedItems.length) {
        isTruncated = true;
      }
    }

    const drilldownPointers: DrilldownPointer[] = finalItems.map((item) => ({
      id: item.id,
      title: item.summary,
      category: item.sourceNamespace
    }));

    return {
      query: query.query,
      boundary,
      spine,
      // Writer gets the authorized presentation, never the original FTS body
      // or match excerpt. The indexed document/hash is not mutated.
      searchHits: profile === "WRITER" ? searchHits.flatMap(hit => {
        const item = finalItems.find(item => Object.values(item.provenance).includes(hit.document.authorityId));
        return item ? [{ ...hit, matchReason: "Authorized context match", document: { ...hit.document,
          title: item.summary, summary: item.summary, body: item.detail ?? "",
          visibilityMetadata: { writerViewRedacted: true } } }] : [];
      }) : searchHits,
      graphExpansion: graphExpansionSummary,
      matchingItems: finalItems,
      evidencePointers,
      drilldownPointers,
      withheldReasons,
      warnings,
      revisionsUsed,
      isTruncated
    };
  }
}
