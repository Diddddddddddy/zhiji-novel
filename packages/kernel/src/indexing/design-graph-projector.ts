import type {
  DesignRevision,
  Entity,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  ProjectBranch
} from "@narrative-os/contracts";

export class DesignGraphProjector {
  static project(
    scope: ProjectBranch,
    designRevision: DesignRevision | null,
    entities: readonly Entity[] = []
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();
    const entityIds = new Set(entities.map((entity) => entity.id));

    for (const entity of entities) {
      const entityNodeId = `node:ENTITY:${scope.projectId}:${scope.branchId}:${entity.id}`;
      nodes.push({
        id: entityNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "ENTITY",
        authorityId: entity.id,
        title: entity.displayName,
        label: entity.type,
        metadata: {
          entityType: entity.type,
          lifecycleState: entity.lifecycleState
        },
        createdAt: now,
        updatedAt: now
      });

      for (const alias of entity.aliases ?? []) {
        const aliasStr = alias.alias;
        const aliasNodeId = `node:ENTITY:${scope.projectId}:${scope.branchId}:alias:${entity.id}:${encodeURIComponent(aliasStr)}`;
        nodes.push({
          id: aliasNodeId,
          projectId: scope.projectId,
          branchId: scope.branchId,
          nodeClass: "ENTITY",
          authorityId: entity.id,
          title: aliasStr,
          label: "Alias",
          metadata: { entityId: entity.id, alias: aliasStr },
          createdAt: now,
          updatedAt: now
        });

        edges.push({
          id: `edge:IDENTITY:${entity.id}:alias:${encodeURIComponent(aliasStr)}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: entityNodeId,
          targetNodeId: aliasNodeId,
          edgeClass: "IDENTITY",
          edgeKind: "HAS_ALIAS",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    if (designRevision) {
      for (const artifact of designRevision.artifacts ?? []) {
        const artNodeId = `node:DESIGN:${scope.projectId}:${scope.branchId}:${artifact.id}`;
        nodes.push({
          id: artNodeId,
          projectId: scope.projectId,
          branchId: scope.branchId,
          nodeClass: "DESIGN",
          authorityId: artifact.id,
          revisionId: designRevision.id,
          title: artifact.name,
          label: artifact.domain,
          metadata: {
            domain: artifact.domain,
            naturalLanguageDesc: artifact.naturalLanguageDesc,
            structuredPayload: artifact.structuredPayload
          },
          createdAt: now,
          updatedAt: now
        });

        if (artifact.entityId && entityIds.has(artifact.entityId)) {
          edges.push({
            id: `edge:SEMANTIC:${artifact.id}:defines:${artifact.entityId}`,
            projectId: scope.projectId,
            branchId: scope.branchId,
            sourceNodeId: artNodeId,
            targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${artifact.entityId}`,
            edgeClass: "SEMANTIC",
            edgeKind: "DEFINES_ENTITY",
            confidence: "DETERMINISTIC",
            createdAt: now
          });
        }

        const payload = artifact.structuredPayload as Record<string, unknown> | undefined;
        if (payload) {
          if (Array.isArray(payload.relatedEntityIds)) {
            for (const relId of payload.relatedEntityIds) {
              if (typeof relId === "string" && entityIds.has(relId)) {
                edges.push({
                  id: `edge:SEMANTIC:${artifact.id}:related:${relId}`,
                  projectId: scope.projectId,
                  branchId: scope.branchId,
                  sourceNodeId: artNodeId,
                  targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${relId}`,
                  edgeClass: "SEMANTIC",
                  edgeKind: "RELATED_TO",
                  confidence: "EXPLICIT_TEXT",
                  createdAt: now
                });
              }
            }
          }

          if (typeof payload.factionId === "string" && entityIds.has(payload.factionId)) {
            edges.push({
              id: `edge:SEMANTIC:${artifact.id}:faction:${payload.factionId}`,
              projectId: scope.projectId,
              branchId: scope.branchId,
              sourceNodeId: artNodeId,
              targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${payload.factionId}`,
              edgeClass: "SEMANTIC",
              edgeKind: "MEMBER_OF",
              confidence: "DETERMINISTIC",
              createdAt: now
            });
          }

          if (typeof payload.parentLocationId === "string" && entityIds.has(payload.parentLocationId)) {
            edges.push({
              id: `edge:SEMANTIC:${artifact.id}:loc:${payload.parentLocationId}`,
              projectId: scope.projectId,
              branchId: scope.branchId,
              sourceNodeId: artNodeId,
              targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${payload.parentLocationId}`,
              edgeClass: "SEMANTIC",
              edgeKind: "LOCATED_IN",
              confidence: "DETERMINISTIC",
              createdAt: now
            });
          }
        }

        for (let i = 0; i < (artifact.constraints ?? []).length; i++) {
          const c = artifact.constraints[i]!;
          if (c.targetEntityId && entityIds.has(c.targetEntityId)) {
            edges.push({
              id: `edge:DEPENDENCY:${artifact.id}:req:${i}:${c.targetEntityId}`,
              projectId: scope.projectId,
              branchId: scope.branchId,
              sourceNodeId: artNodeId,
              targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${c.targetEntityId}`,
              edgeClass: "DEPENDENCY",
              edgeKind: "REQUIRES",
              confidence: "DETERMINISTIC",
              metadata: { constraintType: c.type, description: c.description },
              createdAt: now
            });
          }
        }
      }
    }

    return { nodes, edges };
  }
}
