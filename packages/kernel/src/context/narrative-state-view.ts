import type {
  CharacterKnowledge,
  ChapterContract,
  NarrativeBoundary,
  NarrativeStateCharacter,
  NarrativeStateThread,
  NarrativeStateView,
  NarrativeStore,
  ProjectBranch
} from "@narrative-os/contracts";
import { applyCanonEventToState, createInitialHardState } from "@narrative-os/contracts";

export interface NarrativeStateViewOptions {
  readonly boundaryChapterId?: string | undefined;
  readonly includeKnowledge?: boolean | undefined;
  readonly recentCanonLimit?: number | undefined;
}

/**
 * Composes the current story state from Authority + derived Knowledge +
 * Plan/Realization into a bounded, task-readable slice. It is deliberately
 * not a second Canon: every field points back to a revision/event.
 */
export class NarrativeStateViewService {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  get(scope: ProjectBranch, options: NarrativeStateViewOptions = {}): NarrativeStateView {
    const warnings: string[] = [];
    const catalog = this.#store.listChapterCatalog(scope);
    const sortedCatalog = [...catalog].sort((a, b) => a.narrativeOrder - b.narrativeOrder);
    const defaultChapter = sortedCatalog[sortedCatalog.length - 1];
    const boundaryChapterId = options.boundaryChapterId ?? defaultChapter?.chapterId ?? "START_OF_STORY";
    if (boundaryChapterId === "START_OF_STORY") {
      warnings.push("NO_CHAPTER_BOUNDARY: state view has no chapter boundary");
    }
    const boundaryChapter = boundaryChapterId
      ? sortedCatalog.find((chapter) => chapter.chapterId === boundaryChapterId)
      : undefined;
    const boundaryOrder = boundaryChapter?.narrativeOrder;

    const activeCanon = this.#store.getActiveNarrativeRevision(scope);
    const activeDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
    const activePlan = this.#store.getCurrentAcceptedPlanRevision(scope);
    if (!activeCanon) warnings.push("NO_ACTIVE_CANON");
    if (!activeDesign) warnings.push("NO_ACTIVE_DESIGN");
    if (!activePlan) warnings.push("NO_ACTIVE_PLAN");

    const boundary: NarrativeBoundary = boundaryChapterId
      ? { kind: "CHAPTER", chapterId: boundaryChapterId }
      : { kind: "LATEST_CANON" };
    const canonEvents = activeCanon
      ? this.#store.listEffectiveCanonEvents(scope, activeCanon.activeRevisionId, boundary)
      : [];
    const hardState = canonEvents.reduce((state, event) => applyCanonEventToState(state, event), createInitialHardState());

    const chapterContract = this.#resolveChapterContract(activePlan?.chapterContracts ?? [], boundaryChapterId, boundaryOrder);
    if (boundaryChapterId && activePlan && !chapterContract) {
      warnings.push("NO_CHAPTER_CONTRACT: no Plan contract resolved for boundary chapter");
    }
    const chapterPlan = chapterContract
      ? {
          contractId: chapterContract.id,
          chapterNumber: chapterContract.chapterNumber,
          chapterGoal: chapterContract.chapterGoal,
          progressionAmount: chapterContract.progressionAmount,
          stoppingPoint: chapterContract.stoppingPoint,
          povCharacterEntityId: chapterContract.povCharacterEntityId,
          primaryArcId: chapterContract.primaryArcId,
          supportingArcIds: [...chapterContract.supportingArcIds],
          plotNodeIds: [...chapterContract.plotNodeIds],
          scenes: (chapterContract.scenes ?? []).map((scene: any) => ({
            ...(typeof scene.sceneNumber === "number"
              ? { sceneNumber: scene.sceneNumber }
              : typeof scene.beat === "number" ? { sceneNumber: scene.beat } : {}),
            ...(typeof scene.title === "string" ? { title: scene.title } : {}),
            beatSummary: String(scene.beatSummary ?? scene.summary ?? ""),
            ...(typeof scene.conflict === "string" ? { conflict: scene.conflict } : {}),
            ...(typeof scene.change === "string" ? { change: scene.change } : {}),
            ...(typeof scene.characterKnowledge === "string" ? { characterKnowledge: scene.characterKnowledge } : {})
          }))
        }
      : undefined;
    if (chapterPlan && chapterPlan.scenes.length === 0) {
      warnings.push("NO_SCENE_PLAN: ChapterContract has no scene/beat detail; Writer would have to invent beats");
    }

    const entities = this.#store.listEntities(scope);
    const entityById = new Map(entities.map((entity) => [entity.id, entity]));
    const orderOf = (chapterId: string | undefined): number => {
      if (!chapterId || chapterId === "START_OF_STORY") return 0;
      const entry = sortedCatalog.find((chapter) => chapter.chapterId === chapterId);
      if (entry) return entry.narrativeOrder;
      const digits = chapterId.replace(/\D/g, "");
      return digits ? Number.parseInt(digits, 10) : 999999;
    };

    const characters: NarrativeStateCharacter[] = [];
    for (const entity of entities.filter((item) => item.type === "Character")) {
      const knowledge = options.includeKnowledge === false
        ? []
        : this.#store.listCharacterKnowledge(scope, entity.id)
            .filter((record: CharacterKnowledge) => boundaryOrder === undefined || orderOf(record.effectiveChapterId) <= boundaryOrder)
            .sort((a, b) => orderOf(a.effectiveChapterId) - orderOf(b.effectiveChapterId));
      characters.push({
        id: entity.id,
        name: entity.displayName,
        type: entity.type,
        lifeStatus: hardState.characterLifeStatuses[entity.id]?.status ?? "UNKNOWN",
        ...(hardState.characterLocations[entity.id]?.locationEntityId
          ? { locationEntityId: hardState.characterLocations[entity.id]!.locationEntityId }
          : {}),
        knowledge: knowledge.map((record) => ({
          propositionId: record.propositionId,
          state: record.state,
          chapterId: record.effectiveChapterId
        }))
      });
    }

    if (characters.length <= 1) {
      warnings.push("SPARSE_CHARACTER_GRAPH: fewer than two Character entities are registered; draft characters may not be ingested into state");
    }
    if (characters.length > 0 && characters.every((character) => character.knowledge.length === 0)) {
      warnings.push("NO_CHARACTER_KNOWLEDGE: no effective character knowledge records at this boundary");
    }
    if (canonEvents.length === 0) {
      warnings.push("NO_CANON_AT_BOUNDARY: no effective Canon events at this boundary");
    }

    const activeArcs: { id: string; title: string }[] = [];
    const arcIds = [
      ...(chapterContract?.primaryArcId ? [chapterContract.primaryArcId] : []),
      ...(chapterContract?.supportingArcIds ?? [])
    ];
    for (const arcId of arcIds) {
      const arc = activePlan?.storyArcs?.find((candidate) => candidate.id === arcId);
      activeArcs.push({ id: arcId, title: arc?.title ?? arcId });
    }

    const realization = boundaryChapterId && activePlan && activeCanon
      ? this.#store.getRealizationReport(scope, boundaryChapterId, {
          planRevisionId: activePlan.id,
          canonRevisionId: activeCanon.activeRevisionId
        })
      : null;
    const activePlotNodes: NarrativeStateThread[] = [];
    for (const nodeId of chapterContract?.plotNodeIds ?? []) {
      const node = activePlan?.plotNodes?.find((candidate) => candidate.id === nodeId);
      const realized = realization?.plotRealizations?.find((item) => item.targetId === nodeId);
      const status: NarrativeStateThread["status"] = realized?.relation === "DIVERGED" || realized?.relation === "UNPLANNED"
        ? "DIVERGED"
        : realized?.progress === "COMPLETED"
          ? "REALIZED"
          : "PLANNED";
      activePlotNodes.push({
        id: nodeId,
        title: node?.title ?? nodeId,
        ...(node?.arcId ? { arcId: node.arcId } : {}),
        status
      });
    }
    const openThreads = activePlotNodes.filter((thread) => thread.status !== "REALIZED");

    const recentCanon = canonEvents.slice(-(options.recentCanonLimit ?? 12)).map((event) => ({
      id: event.id,
      eventType: event.eventType,
      summary: typeof event.payload?.summary === "string" ? event.payload.summary : event.eventType,
      ...(event.narrativeBoundary?.chapterId ? { chapterId: event.narrativeBoundary.chapterId } : {})
    }));

    const voiceArtifact = activeDesign?.artifacts?.find((artifact) => artifact.id === "design-voice-humor");
    let graphStats: { nodes: number; edges: number } | undefined;
    try {
      const stats = this.#store.getGraphStats(scope);
      graphStats = { nodes: stats.totalNodes, edges: stats.totalEdges };
      if (stats.totalNodes === 0) warnings.push("GRAPH_EMPTY: derived graph has no nodes");
    } catch {
      warnings.push("GRAPH_UNAVAILABLE: graph stats could not be read");
    }
    const projectionStates = this.#store.listDerivedProjectionBuildStates?.(scope) ?? [];
    if (projectionStates.some((state) => state.status === "FAILED" || state.status === "STALE")) {
      warnings.push("DERIVED_STATE_STALE: graph/index projection is stale");
    }

    return {
      projectId: scope.projectId,
      branchId: scope.branchId,
      boundaryChapterId,
      ...(boundaryOrder !== undefined ? { boundaryOrder } : {}),
      ...(chapterContract ? { chapterContractId: chapterContract.id, chapterNumber: chapterContract.chapterNumber } : {}),
      hardState,
      ...(chapterPlan ? { chapterPlan } : {}),
      characters,
      activeArcs,
      activePlotNodes,
      openThreads,
      recentCanon,
      ...(voiceArtifact
        ? { voiceProfile: { id: voiceArtifact.id, name: voiceArtifact.name, summary: voiceArtifact.naturalLanguageDesc } }
        : {}),
      ...(graphStats ? { graphStats } : {}),
      warnings
    };
  }

  #resolveChapterContract(
    contracts: readonly ChapterContract[],
    chapterId: string | undefined,
    chapterNumber: number | undefined
  ): ChapterContract | undefined {
    if (!chapterId) return undefined;
    return contracts.find((contract) =>
      contract.id === chapterId ||
      contract.chapterNumber === chapterNumber ||
      `chapter-${contract.chapterNumber}` === chapterId
    );
  }
}
