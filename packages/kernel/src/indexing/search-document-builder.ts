import { createHash } from "node:crypto";
import type {
  CanonEvent,
  DesignArtifact,
  DesignRevision,
  NarrativeSearchDocument,
  PlanRevision,
  ProjectBranch,
  SearchNamespace,
  SourceRevision,
  WorkspaceArtifact
} from "@narrative-os/contracts";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export class SearchDocumentBuilder {
  static buildDesignDocuments(
    scope: ProjectBranch,
    revision: DesignRevision | null,
    artifactsOverride?: readonly DesignArtifact[]
  ): NarrativeSearchDocument[] {
    const artifacts = artifactsOverride ?? revision?.artifacts ?? [];
    const revId = revision?.id ?? null;
    const now = Date.now();

    return artifacts.map((art) => {
      const entityIds = art.entityId ? [art.entityId] : [];
      const constraintsText = (art.constraints ?? []).map((c) => c.description).join("; ");
      const body = `${art.name} (${art.domain})\n${art.naturalLanguageDesc ?? ""}\nConstraints: ${constraintsText}`;
      const summary = `[${art.domain}] ${(art.naturalLanguageDesc ?? art.name).slice(0, 150)}`;
      const hashContent = `${art.id}:${art.name}:${art.domain}:${art.naturalLanguageDesc ?? ""}:${JSON.stringify(art.structuredPayload ?? {})}:${constraintsText}`;

      return {
        id: `doc:DESIGN:${scope.projectId}:${scope.branchId}:${art.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "DESIGN" as SearchNamespace,
        authorityId: art.id,
        revisionId: revId,
        chapterId: null,
        orderKey: null,
        entityIds,
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        visibilityMetadata: art.secretMetadata
          ? { visibilityLevel: art.secretMetadata.visibilityLevel, allowedRoles: art.secretMetadata.allowedRoles }
          : null,
        contentHash: sha256(hashContent),
        title: art.name,
        summary,
        body,
        createdAt: now,
        updatedAt: now
      };
    });
  }

  static buildPlanDocuments(
    scope: ProjectBranch,
    revision: PlanRevision | null
  ): NarrativeSearchDocument[] {
    if (!revision) return [];
    const now = Date.now();
    const docs: NarrativeSearchDocument[] = [];
    const revId = revision.id;

    // 1. Book Contract
    if (revision.bookContract) {
      const bc = revision.bookContract;
      const theme = bc.theme ?? "";
      const body = `${bc.title ?? "Book Contract"}\nPremise: ${bc.premise ?? ""}\nTheme: ${theme}`;
      docs.push({
        id: `doc:PLAN:${scope.projectId}:${scope.branchId}:book`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: "book-contract",
        revisionId: revId,
        chapterId: null,
        orderKey: null,
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: sha256(`book:${bc.title}:${bc.premise}:${theme}`),
        title: bc.title ?? "Book Contract",
        summary: `[Book] ${(bc.premise ?? bc.title ?? "").slice(0, 150)}`,
        body,
        createdAt: now,
        updatedAt: now
      });
    }

    // 2. Volume Contracts
    for (const vol of revision.volumeContracts ?? []) {
      const volId = vol.id ?? `vol-${vol.volumeNumber}`;
      const body = `${vol.title ?? `Volume ${vol.volumeNumber}`}\nTheme: ${vol.theme ?? ""}\nMilestones: ${(vol.milestones ?? []).join("; ")}`;
      docs.push({
        id: `doc:PLAN:${scope.projectId}:${scope.branchId}:vol:${volId}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: volId,
        revisionId: revId,
        chapterId: null,
        orderKey: vol.volumeNumber ?? null,
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: sha256(`vol:${volId}:${vol.title}:${vol.theme}:${vol.volumeNumber}`),
        title: vol.title ?? `Volume ${vol.volumeNumber}`,
        summary: `[Volume] ${(vol.theme ?? vol.title ?? "").slice(0, 150)}`,
        body,
        createdAt: now,
        updatedAt: now
      });
    }

    // 3. Story Arcs
    for (const arc of revision.storyArcs ?? []) {
      const entityIds = [...(arc.entityIds ?? [])];
      const body = `${arc.title}\nGoal: ${arc.goal ?? ""}\nType: ${arc.arcType ?? ""}`;
      docs.push({
        id: `doc:PLAN:${scope.projectId}:${scope.branchId}:arc:${arc.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: arc.id,
        revisionId: revId,
        chapterId: null,
        orderKey: null,
        entityIds,
        arcIds: [arc.id],
        plotIds: [...(arc.plotNodeIds ?? [])],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: sha256(`arc:${arc.id}:${arc.title}:${arc.goal}`),
        title: arc.title,
        summary: `[StoryArc] ${(arc.goal ?? arc.title).slice(0, 150)}`,
        body,
        createdAt: now,
        updatedAt: now
      });
    }

    // 4. Plot Nodes
    for (const node of revision.plotNodes ?? []) {
      const outcomes = (node.requiredOutcomes ?? []).join("; ");
      const body = `${node.title}\nIntent: ${node.intent ?? ""}\nRequired Outcomes: ${outcomes}`;
      const chapterId = node.chapterPlacement?.exactChapterNumber ? String(node.chapterPlacement.exactChapterNumber) : null;
      docs.push({
        id: `doc:PLAN:${scope.projectId}:${scope.branchId}:plot:${node.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: node.id,
        revisionId: revId,
        chapterId,
        orderKey: node.chapterPlacement?.exactChapterNumber ?? null,
        entityIds: [],
        arcIds: node.arcId ? [node.arcId] : [],
        plotIds: [node.id],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: sha256(`plot:${node.id}:${node.title}:${node.intent}:${outcomes}`),
        title: node.title,
        summary: `[PlotNode] ${(node.intent ?? node.title).slice(0, 150)}`,
        body,
        createdAt: now,
        updatedAt: now
      });
    }

    // 5. Chapter Contracts
    for (const cc of revision.chapterContracts ?? []) {
      const ccId = cc.id ?? `ch-${cc.chapterNumber}`;
      const entityIds = cc.povCharacterEntityId ? [cc.povCharacterEntityId] : [];
      const body = `Chapter ${cc.chapterNumber}\nGoal: ${cc.chapterGoal ?? ""}\nPOV: ${cc.povCharacterEntityId ?? ""}`;
      docs.push({
        id: `doc:PLAN:${scope.projectId}:${scope.branchId}:ch:${cc.chapterNumber}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "PLAN",
        authorityId: ccId,
        revisionId: revId,
        chapterId: String(cc.chapterNumber),
        orderKey: cc.chapterNumber,
        entityIds,
        arcIds: cc.primaryArcId ? [cc.primaryArcId, ...(cc.supportingArcIds ?? [])] : [],
        plotIds: [...(cc.plotNodeIds ?? [])],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: sha256(`ch:${ccId}:${cc.chapterNumber}:${cc.chapterGoal}:${cc.povCharacterEntityId}`),
        title: `Chapter ${cc.chapterNumber}`,
        summary: `[ChapterContract] ${(cc.chapterGoal ?? "").slice(0, 150)}`,
        body,
        createdAt: now,
        updatedAt: now
      });
    }

    return docs;
  }

  static buildCanonDocuments(
    scope: ProjectBranch,
    events: readonly CanonEvent[]
  ): NarrativeSearchDocument[] {
    const now = Date.now();

    return events.map((ev) => {
      const payload = ev.payload as Record<string, unknown>;
      const entityIds: string[] = [];
      for (const k of ["characterEntityId", "characterId", "locationEntityId", "locationId", "itemEntityId", "itemId", "ownerEntityId", "memberEntityId"]) {
        if (payload[k] && typeof payload[k] === "string") {
          entityIds.push(String(payload[k]));
        }
      }
      if (Array.isArray(payload.factionEntityIds)) {
        for (const f of payload.factionEntityIds) {
          if (typeof f === "string") entityIds.push(f);
        }
      }

      const chapterId = ev.narrativeBoundary.chapterId ?? null;
      const orderKey = ev.narrativeBoundary.orderKey ?? null;
      const payloadStr = JSON.stringify(payload);
      const title = `${ev.eventType} (${chapterId ? `Chapter ${chapterId}` : "Start"})`;
      const body = `${ev.eventType}\nChapter: ${chapterId ?? "Start"}\nPayload: ${payloadStr}`;
      const summary = `[Canon: ${ev.eventType}] ${payloadStr.slice(0, 150)}`;

      return {
        id: `doc:CANON:${scope.projectId}:${scope.branchId}:${ev.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "CANON" as SearchNamespace,
        authorityId: ev.id,
        revisionId: ev.narrativeRevisionId,
        chapterId,
        orderKey,
        entityIds,
        arcIds: [],
        plotIds: payload.plotNodeId ? [String(payload.plotNodeId)] : [],
        evidenceAnchorIds: ev.evidenceAnchorIds ?? [],
        visibilityMetadata: null,
        contentHash: sha256(`canon:${ev.id}:${ev.eventType}:${payloadStr}:${chapterId}:${orderKey}`),
        title,
        summary,
        body,
        createdAt: now,
        updatedAt: now
      };
    });
  }

  static buildSourceDocuments(
    scope: ProjectBranch,
    sourceRevisions: readonly SourceRevision[]
  ): NarrativeSearchDocument[] {
    const now = Date.now();

    return sourceRevisions.map((rev) => {
      const summary = `[Source Chapter ${rev.chapterId} v${rev.versionNumber}] ${rev.content.slice(0, 150)}`;
      return {
        id: `doc:SOURCE:${scope.projectId}:${scope.branchId}:${rev.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: "SOURCE" as SearchNamespace,
        authorityId: rev.id,
        revisionId: rev.id,
        chapterId: rev.chapterId,
        orderKey: rev.versionNumber,
        entityIds: [],
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: rev.contentHash || sha256(`source:${rev.id}:${rev.content}`),
        title: rev.title,
        summary,
        body: rev.content,
        createdAt: now,
        updatedAt: now
      };
    });
  }

  static buildWorkspaceDocuments(
    scope: ProjectBranch,
    artifacts: readonly WorkspaceArtifact[]
  ): NarrativeSearchDocument[] {
    const now = Date.now();
    const indexable = artifacts.filter(
      (art) => art.state !== "REJECTED" && art.state !== "ARCHIVED" && art.state !== "SUPERSEDED"
    );

    return indexable.map((art) => {
      const isResearch = art.type === "RESEARCH";
      const ns: SearchNamespace = isResearch ? "RESEARCH" : "WORKSPACE";
      const entityIds = [...(art.entityReferences ?? [])];
      const summary = `[${art.type}] ${art.content.slice(0, 150)}`;

      return {
        id: `doc:${ns}:${scope.projectId}:${scope.branchId}:${art.id}`,
        projectId: scope.projectId,
        branchId: scope.branchId,
        namespace: ns,
        authorityId: art.id,
        revisionId: null,
        chapterId: null,
        orderKey: null,
        entityIds,
        arcIds: [],
        plotIds: [],
        evidenceAnchorIds: [],
        visibilityMetadata: null,
        contentHash: sha256(`ws:${art.id}:${art.title}:${art.content}:${art.type}`),
        title: art.title,
        summary,
        body: art.content,
        createdAt: now,
        updatedAt: now
      };
    });
  }
}
