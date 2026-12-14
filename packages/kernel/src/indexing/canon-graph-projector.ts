import type {
  CanonEvent,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  ProjectBranch
} from "@narrative-os/contracts";
import { CanonEventParticipantAdapter } from "./canon-event-participant-adapter.js";

export class CanonGraphProjector {
  static project(
    scope: ProjectBranch,
    canonEvents: readonly CanonEvent[],
    canonRevisionId?: string
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();

    for (let i = 0; i < canonEvents.length; i++) {
      const ev = canonEvents[i]!;
      const canonNodeId = `node:CANON:${scope.projectId}:${scope.branchId}:${ev.id}`;

      const chId = ev.narrativeBoundary?.chapterId;
      const orderKey = ev.narrativeBoundary?.orderKey;

      nodes.push({
        id: canonNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "CANON",
        authorityId: ev.id,
        ...(canonRevisionId ? { revisionId: canonRevisionId } : {}),
        ...(chId ? { chapterId: chId } : {}),
        ...(orderKey !== undefined ? { orderKey } : {}),
        title: (ev.payload as Record<string, unknown> | undefined)?.summary as string ?? ev.eventType,
        label: ev.eventType,
        metadata: {
          eventType: ev.eventType,
          chapterId: chId,
          orderKey,
          payload: ev.payload
        },
        createdAt: now,
        updatedAt: now
      });

      // Canon -> Entity participants
      const participants = CanonEventParticipantAdapter.extractParticipants(ev);
      const entityIds = new Set<string>();

      for (const p of participants) {
        entityIds.add(p.entityId);
        edges.push({
          id: `edge:SEMANTIC:canon:${ev.id}:participant:${p.role}:${p.entityId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: canonNodeId,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${p.entityId}`,
          edgeClass: "SEMANTIC",
          edgeKind: `PARTICIPANT_${p.role}`,
          confidence: "DETERMINISTIC",
          metadata: {
            role: p.role,
            originalKey: p.originalKey
          },
          createdAt: now
        });
      }

      // Backward compatible affects edge
      for (const entId of entityIds) {
        edges.push({
          id: `edge:SEMANTIC:canon:${ev.id}:affects:${entId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: canonNodeId,
          targetNodeId: `node:ENTITY:${scope.projectId}:${scope.branchId}:${entId}`,
          edgeClass: "SEMANTIC",
          edgeKind: "AFFECTS_ENTITY",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }

      // Canon -> EvidenceAnchors
      for (const anchorId of ev.evidenceAnchorIds ?? []) {
        edges.push({
          id: `edge:EVIDENCE:canon:${ev.id}:anchor:${anchorId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: canonNodeId,
          targetNodeId: `node:EVIDENCE:${scope.projectId}:${scope.branchId}:${anchorId}`,
          edgeClass: "EVIDENCE",
          edgeKind: "ANCHORED_BY",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }

      // Precedes edge
      if (i > 0) {
        const prevEv = canonEvents[i - 1]!;
        edges.push({
          id: `edge:DEPENDENCY:canon:${prevEv.id}:precedes:${ev.id}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: `node:CANON:${scope.projectId}:${scope.branchId}:${prevEv.id}`,
          targetNodeId: canonNodeId,
          edgeClass: "DEPENDENCY",
          edgeKind: "PRECEDES",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    return { nodes, edges };
  }
}
