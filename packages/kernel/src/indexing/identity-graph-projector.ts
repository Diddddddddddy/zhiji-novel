import type {
  Entity,
  EntityLineageEvent,
  Mention,
  MentionBinding,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  ProjectBranch
} from "@narrative-os/contracts";

export class IdentityGraphProjector {
  static project(
    scope: ProjectBranch,
    entities: readonly Entity[] = [],
    lineageEvents: readonly EntityLineageEvent[] = [],
    mentions: readonly Mention[] = [],
    mentionBindings: readonly MentionBinding[] = []
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();

    // 1. Mentions and bindings
    const bindingMap = new Map<string, MentionBinding>();
    for (const b of mentionBindings) {
      bindingMap.set(b.mentionId, b);
    }

    for (const mention of mentions) {
      const mentionNodeId = `node:EVIDENCE:${scope.projectId}:${scope.branchId}:mention:${mention.id}`;
      nodes.push({
        id: mentionNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "EVIDENCE",
        authorityId: mention.id,
        revisionId: mention.sourceRevisionId,
        chapterId: mention.chapterId,
        title: mention.text,
        label: "Mention",
        metadata: {
          sourceRevisionId: mention.sourceRevisionId,
          chapterId: mention.chapterId,
          text: mention.text,
          startOffset: mention.startOffset,
          endOffset: mention.endOffset
        },
        createdAt: now,
        updatedAt: now
      });

      const binding = bindingMap.get(mention.id);
      if (binding && binding.entityId) {
        edges.push({
          id: `edge:IDENTITY:mention:${mention.id}:entity:${binding.entityId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: mentionNodeId,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${binding.entityId}`,
          edgeClass: "IDENTITY",
          edgeKind: "BOUND_TO",
          confidence: binding.state === "BOUND" ? "EXPLICIT_TEXT" : "INFERRED",
          metadata: { state: binding.state },
          createdAt: now
        });
      }
    }

    // 2. Lineage events (Merge, Split, Supersede)
    for (const ev of lineageEvents) {
      if (ev.kind === "MERGED" && ev.targetEntityId) {
        edges.push({
          id: `edge:IDENTITY:lineage:merge:${ev.id}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${ev.sourceEntityId}`,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${ev.targetEntityId}`,
          edgeClass: "IDENTITY",
          edgeKind: "MERGED_INTO",
          confidence: "DETERMINISTIC",
          metadata: { lineageId: ev.id },
          createdAt: now
        });
      } else if (ev.kind === "SPLIT" && ev.targetEntityId) {
        edges.push({
          id: `edge:IDENTITY:lineage:split:${ev.id}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${ev.sourceEntityId}`,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${ev.targetEntityId}`,
          edgeClass: "IDENTITY",
          edgeKind: "SPLIT_INTO",
          confidence: "DETERMINISTIC",
          metadata: { lineageId: ev.id },
          createdAt: now
        });
      }
    }

    return { nodes, edges };
  }
}
