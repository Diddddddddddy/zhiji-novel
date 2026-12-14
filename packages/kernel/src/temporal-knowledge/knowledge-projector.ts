import {
  type CanonEvent,
  type CharacterKnowledge,
  type EpistemicState,
  type NarrativeStore,
  type ProjectBranch,
  type ReaderKnowledge,
  NarrativeAuthorityError
} from "@narrative-os/contracts";

export class KnowledgeProjector {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  saveCharacterKnowledge(record: CharacterKnowledge): void {
    this.#store.saveCharacterKnowledge(record);
  }

  getCharacterKnowledge(
    scope: ProjectBranch,
    characterEntityId: string,
    propositionId: string
  ): CharacterKnowledge | null {
    return this.#store.getCharacterKnowledge(scope, characterEntityId, propositionId);
  }

  listCharacterKnowledge(scope: ProjectBranch, characterEntityId: string): CharacterKnowledge[] {
    return this.#store.listCharacterKnowledge(scope, characterEntityId);
  }

  saveReaderKnowledge(record: ReaderKnowledge): void {
    this.#store.saveReaderKnowledge(record);
  }

  getReaderKnowledge(scope: ProjectBranch, propositionId: string): ReaderKnowledge | null {
    return this.#store.getReaderKnowledge(scope, propositionId);
  }

  listReaderKnowledge(scope: ProjectBranch): ReaderKnowledge[] {
    return this.#store.listReaderKnowledge(scope);
  }

  projectCanonEvent(scope: ProjectBranch, event: CanonEvent): { characterRecord?: CharacterKnowledge; readerRecord?: ReaderKnowledge } {
    const records = projectKnowledgeRecords(scope, event);
    if (records.characterRecord) this.saveCharacterKnowledge(records.characterRecord);
    if (records.readerRecord) this.saveReaderKnowledge(records.readerRecord);
    return records;
  }

  rebuildProjections(scope: ProjectBranch, targetRevisionId?: string): { characterRecords: number; readerRecords: number } {
    const revisionId = targetRevisionId ?? this.#store.getActiveNarrativeRevision(scope)?.activeRevisionId;
    const events = revisionId ? this.#store.listEffectiveCanonEvents(scope, revisionId) : [];
    const characterRecords: CharacterKnowledge[] = [];
    const readerRecords: ReaderKnowledge[] = [];
    for (const event of events) {
      const records = projectKnowledgeRecords(scope, event);
      if (records.characterRecord) characterRecords.push(records.characterRecord);
      if (records.readerRecord) readerRecords.push(records.readerRecord);
    }
    this.#store.replaceKnowledgeProjections(scope, characterRecords, readerRecords);
    return { characterRecords: characterRecords.length, readerRecords: readerRecords.length };
  }
}

/** Shared by incremental projection and replay; no writes before full validation. */
export function projectKnowledgeRecords(scope: ProjectBranch, event: CanonEvent): { characterRecord?: CharacterKnowledge; readerRecord?: ReaderKnowledge } {
  const payload = event.payload;
  const revisionId = event.narrativeRevisionId;
  const chapterId = event.narrativeBoundary.chapterId ?? "START_OF_STORY";
  const provenance = { ...payload, eventType: event.eventType, boundary: event.narrativeBoundary };
  const strict = Number(payload.materialVersion ?? 1) >= 2;
  const states = ["UNKNOWN", "SUSPECTS", "BELIEVES", "KNOWS", "MISUNDERSTANDS"];
  let characterRecord: CharacterKnowledge | undefined;
  let readerRecord: ReaderKnowledge | undefined;
  if (payload.characterEntityId && payload.propositionId) {
    if (strict && !payload.epistemicState) throw new NarrativeAuthorityError("INVALID_EPISTEMIC_STATE", `Knowledge event ${event.id} missing required epistemic state`);
    if (strict && !states.includes(String(payload.epistemicState))) throw new NarrativeAuthorityError("INVALID_EPISTEMIC_STATE", `Knowledge event ${event.id} requires a valid epistemic state`);
    const characterEntityId = String(payload.characterEntityId);
    const propositionId = String(payload.propositionId);
    characterRecord = { id: Number(payload.materialVersion) === 3 ? `${revisionId}:${event.id}:${characterEntityId}:${propositionId}` : `${revisionId}:${characterEntityId}:${propositionId}`,
      projectId: scope.projectId, branchId: scope.branchId, canonRevisionId: revisionId,
      characterEntityId, propositionId, state: (payload.epistemicState as EpistemicState) ?? "UNKNOWN",
      effectiveChapterId: chapterId, sourceCanonEventId: event.id, provenance };
  }
  if (payload.propositionId && (payload.disclosedToReader === true || payload.readerEpistemicState)) {
    if (strict && !payload.readerEpistemicState) throw new NarrativeAuthorityError("INVALID_EPISTEMIC_STATE", `Reader knowledge event ${event.id} missing required epistemic state`);
    if (strict && !states.includes(String(payload.readerEpistemicState))) throw new NarrativeAuthorityError("INVALID_EPISTEMIC_STATE", `Reader event ${event.id} requires a valid epistemic state`);
    const propositionId = String(payload.propositionId);
    readerRecord = { id: `${revisionId}:reader:${propositionId}`, projectId: scope.projectId, branchId: scope.branchId,
      canonRevisionId: revisionId, propositionId, state: (payload.readerEpistemicState as EpistemicState) ?? "UNKNOWN",
      disclosedAtChapterId: chapterId, ...(payload.evidenceAnchorId ? { evidenceAnchorId: String(payload.evidenceAnchorId) } : {}), provenance };
  }
  return { ...(characterRecord ? { characterRecord } : {}), ...(readerRecord ? { readerRecord } : {}) };
}
