import type {
  EvidenceAnchor,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  ProjectBranch,
  SourceRevision
} from "@narrative-os/contracts";

export class EvidenceGraphProjector {
  static project(
    scope: ProjectBranch,
    evidenceAnchors: readonly EvidenceAnchor[] = [],
    sourceRevisions: readonly SourceRevision[] = []
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();

    for (const rev of sourceRevisions) {
      const revNodeId = `node:SOURCE:${scope.projectId}:${scope.branchId}:${rev.id}`;
      nodes.push({
        id: revNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "SOURCE",
        authorityId: rev.id,
        revisionId: rev.id,
        chapterId: rev.chapterId,
        orderKey: rev.versionNumber,
        title: rev.title,
        label: "SourceRevision",
        metadata: {
          chapterId: rev.chapterId,
          versionNumber: rev.versionNumber,
          byteLength: rev.byteLength
        },
        createdAt: now,
        updatedAt: now
      });

      if (rev.parentRevisionId) {
        edges.push({
          id: `edge:DEPENDENCY:source:${rev.id}:supersedes:${rev.parentRevisionId}`,
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: revNodeId,
          targetNodeId: `node:SOURCE:${scope.projectId}:${scope.branchId}:${rev.parentRevisionId}`,
          edgeClass: "DEPENDENCY",
          edgeKind: "SUPERSEDES",
          confidence: "DETERMINISTIC",
          createdAt: now
        });
      }
    }

    for (const anchor of evidenceAnchors) {
      const anchorNodeId = `node:EVIDENCE:${scope.projectId}:${scope.branchId}:${anchor.id}`;
      nodes.push({
        id: anchorNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "EVIDENCE",
        authorityId: anchor.id,
        revisionId: anchor.sourceRevisionId,
        title: anchor.quotedText.slice(0, 50),
        label: "EvidenceAnchor",
        metadata: {
          sourceRevisionId: anchor.sourceRevisionId,
          quotedText: anchor.quotedText,
          startOffset: anchor.startOffset,
          endOffset: anchor.endOffset
        },
        createdAt: now,
        updatedAt: now
      });

      edges.push({
        id: `edge:EVIDENCE:${anchor.id}:source:${anchor.sourceRevisionId}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        sourceNodeId: anchorNodeId,
        targetNodeId: `node:SOURCE:${scope.projectId}:${scope.branchId}:${anchor.sourceRevisionId}`,
        edgeClass: "EVIDENCE",
        edgeKind: "EXTRACTED_FROM",
        confidence: "DETERMINISTIC",
        createdAt: now
      });
    }

    return { nodes, edges };
  }
}
