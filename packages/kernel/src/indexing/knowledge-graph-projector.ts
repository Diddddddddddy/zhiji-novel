import type {
  CanonEvent,
  CharacterKnowledge,
  EpistemicState,
  NarrativeGraphEdge,
  NarrativeGraphNode,
  ProjectBranch,
  ReaderKnowledge
} from "@narrative-os/contracts";

type KnowledgeActorKind = "CHARACTER" | "READER";

interface KnowledgeTransition {
  readonly actorKind: KnowledgeActorKind;
  readonly actorId: string;
  readonly propositionId: string;
  readonly state: EpistemicState;
  readonly canonRevisionId: string;
  readonly chapterId: string;
  readonly sourceKind: "CANON_EVENT" | "KNOWLEDGE_RECORD";
  readonly sourceId: string;
  readonly sourceCanonEventId?: string;
  readonly evidenceAnchorId?: string;
  readonly createdAt?: number;
}

const idPart = (value: string): string => encodeURIComponent(value);
const signature = (...parts: string[]): string => parts.join("\u001f");

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function eventEvidenceAnchor(event: CanonEvent): string | undefined {
  const payloadAnchor = nonEmptyString(event.payload?.evidenceAnchorId);
  if (payloadAnchor) return payloadAnchor;
  return event.evidenceAnchorIds?.map(nonEmptyString).find((anchor): anchor is string => Boolean(anchor));
}

function transitionsFromCanonEvent(event: CanonEvent): KnowledgeTransition[] {
  const payload = event.payload ?? {};
  const propositionId = nonEmptyString(payload.propositionId);
  if (!propositionId) return [];

  const chapterId = event.narrativeBoundary?.chapterId ?? "START_OF_STORY";
  const evidenceAnchorId = eventEvidenceAnchor(event);
  const transitions: KnowledgeTransition[] = [];

  const characterEntityId = nonEmptyString(payload.characterEntityId);
  if (characterEntityId) {
    transitions.push({
      actorKind: "CHARACTER",
      actorId: characterEntityId,
      propositionId,
      state: (payload.epistemicState as EpistemicState | undefined) ?? "KNOWS",
      canonRevisionId: event.narrativeRevisionId,
      chapterId,
      sourceKind: "CANON_EVENT",
      sourceId: event.id,
      sourceCanonEventId: event.id,
      ...(evidenceAnchorId ? { evidenceAnchorId } : {}),
      createdAt: event.createdAt
    });
  }

  if (payload.disclosedToReader === true || payload.readerEpistemicState) {
    transitions.push({
      actorKind: "READER",
      actorId: "reader",
      propositionId,
      state: (payload.readerEpistemicState as EpistemicState | undefined) ?? "KNOWS",
      canonRevisionId: event.narrativeRevisionId,
      chapterId,
      sourceKind: "CANON_EVENT",
      sourceId: event.id,
      sourceCanonEventId: event.id,
      ...(evidenceAnchorId ? { evidenceAnchorId } : {}),
      createdAt: event.createdAt
    });
  }

  return transitions;
}

export class KnowledgeGraphProjector {
  static project(
    scope: ProjectBranch,
    characterKnowledge: readonly CharacterKnowledge[] = [],
    readerKnowledge: readonly ReaderKnowledge[] = [],
    canonEvents: readonly CanonEvent[] = []
  ): { nodes: NarrativeGraphNode[]; edges: NarrativeGraphEdge[] } {
    const nodes: NarrativeGraphNode[] = [];
    const edges: NarrativeGraphEdge[] = [];
    const now = Date.now();
    const canonicalTransitions = canonEvents.flatMap(transitionsFromCanonEvent);

    // Canon is the source of truth for event-backed knowledge. Keep the
    // stored projection for compatibility, but avoid emitting its duplicate
    // row when the same transition is available in the effective event set.
    const canonicalCharacterKeys = new Set(
      canonicalTransitions
        .filter((transition) => transition.actorKind === "CHARACTER")
        .map((transition) => signature(
          transition.sourceCanonEventId ?? "",
          transition.actorId,
          transition.propositionId
        ))
    );
    const canonicalReaderKeys = new Set(
      canonicalTransitions
        .filter((transition) => transition.actorKind === "READER")
        .map((transition) => signature(
          transition.canonRevisionId,
          transition.propositionId,
          transition.state,
          transition.chapterId
        ))
    );

    const storedTransitions: KnowledgeTransition[] = [];
    for (const record of characterKnowledge) {
      if (canonicalCharacterKeys.has(signature(record.sourceCanonEventId, record.characterEntityId, record.propositionId))) {
        continue;
      }
      storedTransitions.push({
        actorKind: "CHARACTER",
        actorId: record.characterEntityId,
        propositionId: record.propositionId,
        state: record.state,
        canonRevisionId: record.canonRevisionId,
        chapterId: record.effectiveChapterId,
        sourceKind: "KNOWLEDGE_RECORD",
        sourceId: record.id,
        sourceCanonEventId: record.sourceCanonEventId
      });
    }

    for (const record of readerKnowledge) {
      if (canonicalReaderKeys.has(signature(
        record.canonRevisionId,
        record.propositionId,
        record.state,
        record.disclosedAtChapterId
      ))) {
        continue;
      }
      storedTransitions.push({
        actorKind: "READER",
        actorId: "reader",
        propositionId: record.propositionId,
        state: record.state,
        canonRevisionId: record.canonRevisionId,
        chapterId: record.disclosedAtChapterId,
        sourceKind: "KNOWLEDGE_RECORD",
        sourceId: record.id,
        ...(record.evidenceAnchorId ? { evidenceAnchorId: record.evidenceAnchorId } : {})
      });
    }

    const transitions = [...canonicalTransitions, ...storedTransitions];
    const createdProps = new Set<string>();
    const readerNodeId = `node:ENTITY:${scope.projectId}:${scope.branchId}:reader`;

    if (transitions.some((transition) => transition.actorKind === "READER")) {
      nodes.push({
        id: readerNodeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        nodeClass: "ENTITY",
        authorityId: "reader",
        title: "Reader",
        label: "Reader",
        metadata: { participantKind: "READER_KNOWLEDGE_ACTOR" },
        createdAt: now,
        updatedAt: now
      });
    }

    for (const transition of transitions) {
      const propNodeId = `node:KNOWLEDGE:${scope.projectId}:${scope.branchId}:${transition.propositionId}`;
      if (!createdProps.has(propNodeId)) {
        createdProps.add(propNodeId);
        nodes.push({
          id: propNodeId,
          projectId: scope.projectId,
          branchId: scope.branchId,
          nodeClass: "KNOWLEDGE",
          authorityId: transition.propositionId,
          title: transition.propositionId,
          label: "Proposition",
          metadata: { propositionId: transition.propositionId },
          createdAt: now,
          updatedAt: now
        });
      }

      const isReader = transition.actorKind === "READER";
      const sourceNodeId = isReader
        ? readerNodeId
        : `node:ENTITY:${scope.projectId}:${scope.branchId}:${transition.actorId}`;
      const actorSegment = isReader ? "reader" : "character";
      const edgeId = [
        "edge:KNOWLEDGE",
        idPart(scope.projectId),
        idPart(scope.branchId),
        actorSegment,
        idPart(transition.actorId),
        "prop",
        idPart(transition.propositionId),
        "revision",
        idPart(transition.canonRevisionId),
        "boundary",
        idPart(transition.chapterId),
        transition.sourceKind === "CANON_EVENT" ? "event" : "record",
        idPart(transition.sourceId)
      ].join(":");

      edges.push({
        id: edgeId,
        projectId: scope.projectId,
        branchId: scope.branchId,
        sourceNodeId,
        targetNodeId: propNodeId,
        edgeClass: "KNOWLEDGE",
        edgeKind: isReader ? `READER_${transition.state}` : transition.state,
        confidence: "DETERMINISTIC",
        metadata: {
          epistemicState: transition.state,
          canonRevisionId: transition.canonRevisionId,
          effectiveChapterId: transition.chapterId,
          ...(transition.sourceCanonEventId ? { sourceCanonEventId: transition.sourceCanonEventId } : {}),
          ...(transition.evidenceAnchorId ? { evidenceAnchorId: transition.evidenceAnchorId } : {})
        },
        createdAt: transition.createdAt ?? now
      });

      if (transition.sourceCanonEventId) {
        edges.push({
          id: [
            "edge:EVIDENCE",
            idPart(scope.projectId),
            idPart(scope.branchId),
            "knowledge",
            actorSegment,
            idPart(transition.actorId),
            "prop",
            idPart(transition.propositionId),
            "revision",
            idPart(transition.canonRevisionId),
            "event",
            idPart(transition.sourceCanonEventId)
          ].join(":"),
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: propNodeId,
          targetNodeId: `node:CANON:${scope.projectId}:${scope.branchId}:${transition.sourceCanonEventId}`,
          edgeClass: "EVIDENCE",
          edgeKind: "EVIDENCED_BY",
          confidence: "DETERMINISTIC",
          ...(transition.evidenceAnchorId ? { metadata: { evidenceAnchorId: transition.evidenceAnchorId } } : {}),
          createdAt: transition.createdAt ?? now
        });
      }

      if (isReader && transition.evidenceAnchorId) {
        edges.push({
          id: [
            "edge:EVIDENCE",
            idPart(scope.projectId),
            idPart(scope.branchId),
            "reader",
            "prop",
            idPart(transition.propositionId),
            "revision",
            idPart(transition.canonRevisionId),
            "anchor",
            idPart(transition.evidenceAnchorId),
            transition.sourceKind === "CANON_EVENT" ? "event" : "record",
            idPart(transition.sourceId)
          ].join(":"),
          projectId: scope.projectId,
          branchId: scope.branchId,
          sourceNodeId: propNodeId,
          targetNodeId: `node:EVIDENCE:${scope.projectId}:${scope.branchId}:${transition.evidenceAnchorId}`,
          edgeClass: "EVIDENCE",
          edgeKind: "EVIDENCED_BY",
          confidence: "DETERMINISTIC",
          createdAt: transition.createdAt ?? now
        });
      }
    }

    return { nodes, edges };
  }
}
