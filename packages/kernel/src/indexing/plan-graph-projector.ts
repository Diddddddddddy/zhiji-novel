import type {
  NarrativeGraphEdge,
  NarrativeGraphNode,
  PlanRevision,
  ProjectBranch
} from "@narrative-os/contracts";

export class PlanGraphProjector {
  static project(
    scope: ProjectBranch,
    planRevision: PlanRevision | null,
    entityIds: ReadonlySet<string> = new Set()
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    if (!planRevision) return { nodes: [], edges: [] };
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();
    const revId = planRevision.id;

    // 1. Book Contract
    let bookNodeId: string | null = null;
    if (planRevision.bookContract) {
      const bc = planRevision.bookContract;
      bookNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:book`;
      nodes.push({
        id: bookNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: "book-contract",
        revisionId: revId,
        title: bc.title ?? "Book Contract",
        label: "BookContract",
        metadata: { premise: bc.premise, theme: bc.theme },
        createdAt: now,
        updatedAt: now
      });
    }

    // 2. Volume Contracts
    for (const vol of planRevision.volumeContracts ?? []) {
      const volNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:vol:${vol.volumeNumber}`;
      nodes.push({
        id: volNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: `volume-${vol.volumeNumber}`,
        revisionId: revId,
        orderKey: vol.volumeNumber,
        title: vol.title ?? `Volume ${vol.volumeNumber}`,
        label: "VolumeContract",
        metadata: { volumeNumber: vol.volumeNumber, theme: vol.theme },
        createdAt: now,
        updatedAt: now
      });

      if (bookNodeId) {
        edges.push({
          id: `edge:STRUCTURAL:book:vol:${vol.volumeNumber}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: bookNodeId,
          targetNodeId: volNodeId,
          edgeClass: "STRUCTURAL",
          edgeKind: "CONTAINS_VOLUME",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    // 3. Story Arcs
    for (const arc of planRevision.storyArcs ?? []) {
      const arcNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:arc:${arc.id}`;
      nodes.push({
        id: arcNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: arc.id,
        revisionId: revId,
        title: arc.title,
        label: "StoryArc",
        metadata: { goal: arc.goal, entityIds: arc.entityIds },
        createdAt: now,
        updatedAt: now
      });

      for (const entId of arc.entityIds ?? []) {
        if (!entityIds.has(entId)) continue;
        edges.push({
          id: `edge:SEMANTIC:${arc.id}:entity:${entId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: arcNodeId,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${entId}`,
          edgeClass: "SEMANTIC",
          edgeKind: "INVOLVES_ENTITY",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    // 4. Plot Nodes
    for (const plot of planRevision.plotNodes ?? []) {
      const plotNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:plot:${plot.id}`;
      const chapterNum = plot.chapterPlacement?.exactChapterNumber ?? undefined;
      nodes.push({
        id: plotNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: plot.id,
        revisionId: revId,
        ...(chapterNum !== undefined ? { chapterId: String(chapterNum), orderKey: chapterNum } : {}),
        title: plot.title,
        label: "PlotNode",
        metadata: { intent: plot.intent, chapterPlacement: plot.chapterPlacement },
        createdAt: now,
        updatedAt: now
      });

      if (plot.arcId) {
        edges.push({
          id: `edge:STRUCTURAL:${plot.arcId}:plot:${plot.id}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: `node:PLAN:${scope.projectId}:${scope.branchId}:arc:${plot.arcId}`,
          targetNodeId: plotNodeId,
          edgeClass: "STRUCTURAL",
          edgeKind: "CONTAINS_PLOT_NODE",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }

      for (const depId of plot.dependencies ?? []) {
        edges.push({
          id: `edge:DEPENDENCY:${plot.id}:depends:${depId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: plotNodeId,
          targetNodeId: `node:PLAN:${scope.projectId}:${scope.branchId}:plot:${depId}`,
          edgeClass: "DEPENDENCY",
          edgeKind: "DEPENDS_ON",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    // 5. Chapter Contracts
    for (const chapter of planRevision.chapterContracts ?? []) {
      const chapterNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:chapter:${chapter.chapterNumber}`;
      nodes.push({
        id: chapterNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "PLAN",
        authorityId: `chapter-${chapter.chapterNumber}`,
        revisionId: revId,
        chapterId: String(chapter.chapterNumber),
        orderKey: chapter.chapterNumber,
        title: `Chapter ${chapter.chapterNumber}`,
        label: "ChapterContract",
        metadata: {
          chapterGoal: chapter.chapterGoal,
          povCharacterEntityId: chapter.povCharacterEntityId,
          plotNodeIds: chapter.plotNodeIds
        },
        createdAt: now,
        updatedAt: now
      });

      if (chapter.povCharacterEntityId && entityIds.has(chapter.povCharacterEntityId)) {
        edges.push({
          id: `edge:SEMANTIC:chapter:${chapter.chapterNumber}:pov:${chapter.povCharacterEntityId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: chapterNodeId,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${chapter.povCharacterEntityId}`,
          edgeClass: "SEMANTIC",
          edgeKind: "POV_CHARACTER",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }

      for (const plotId of chapter.plotNodeIds ?? []) {
        edges.push({
          id: `edge:STRUCTURAL:chapter:${chapter.chapterNumber}:plot:${plotId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: `node:PLAN:${scope.projectId}:${scope.branchId}:plot:${plotId}`,
          targetNodeId: chapterNodeId,
          edgeClass: "STRUCTURAL",
          edgeKind: "SCHEDULED_IN",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }

      for (const scene of chapter.scenes ?? []) {
        const sceneNodeId = `node:PLAN:${scope.projectId}:${scope.branchId}:scene:${chapter.chapterNumber}:${scene.sceneNumber}`;
        nodes.push({
          id: sceneNodeId,
          projectId: scope.projectId,
          branchId: scope.branchId,
          nodeClass: "PLAN",
          authorityId: `scene-${chapter.chapterNumber}-${scene.sceneNumber}`,
          revisionId: revId,
          chapterId: String(chapter.chapterNumber),
          orderKey: scene.sceneNumber,
          title: scene.title ?? `Scene ${scene.sceneNumber}`,
          label: "SceneContract",
          metadata: { sceneNumber: scene.sceneNumber, beatSummary: scene.beatSummary },
          createdAt: now,
          updatedAt: now
        });

        edges.push({
          id: `edge:STRUCTURAL:chapter:${chapter.chapterNumber}:scene:${scene.sceneNumber}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: chapterNodeId,
          targetNodeId: sceneNodeId,
          edgeClass: "STRUCTURAL",
          edgeKind: "CONTAINS_SCENE",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    const planNodeIds = new Set(nodes.map((node) => node.id));
    const entityNodePrefix = `node:ENTITY:${scope.projectId}:${scope.branchId}:`;
    const hasTarget = (nodeId: string) => planNodeIds.has(nodeId) || (
      nodeId.startsWith(entityNodePrefix) && entityIds.has(nodeId.slice(entityNodePrefix.length))
    );
    return {
      nodes,
      edges: edges.filter((edge) => planNodeIds.has(edge.sourceNodeId) && hasTarget(edge.targetNodeId))
    };
  }
}
