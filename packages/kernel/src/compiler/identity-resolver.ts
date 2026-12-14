import type {
  CandidateIdentityReference,
  CandidateMention,
  HardCanonCandidate,
  NarrativeReadStore,
  ProjectBranch,
  ResolvedIdentityBinding
} from "@narrative-os/contracts";
import type { ExtractionResult } from "./extraction-adapter.js";

export interface IdentityResolutionResult extends ExtractionResult {
  identityBindings: ResolvedIdentityBinding[];
}

export const IDENTITY_PAYLOAD_KEYS = new Set([
  "characterEntityId",
  "locationEntityId",
  "itemEntityId",
  "previousOwnerEntityId",
  "newOwnerEntityId",
  "memberEntityId",
  "factionEntityId"
]);

/** Resolves prose references only through the scope-bounded M05 read boundary. */
export class IdentityResolver {
  resolve(
    scope: ProjectBranch,
    _sourceRevisionId: string,
    extraction: ExtractionResult,
    readStore: NarrativeReadStore,
    selectedEntityIds: Readonly<Record<string, string>> = {}
  ): IdentityResolutionResult {
    const mentions = extraction.mentions.map((mention) => ({ ...mention }));
    const bindings: ResolvedIdentityBinding[] = [];
    const candidates: HardCanonCandidate[] = extraction.hardCanonCandidates.map((candidate) => ({
      ...candidate,
      payload: { ...candidate.payload },
      ...(candidate.identityReferences ? {
        identityReferences: candidate.identityReferences.map((reference) => ({
          ...reference,
          sourceRange: { ...reference.sourceRange }
        }))
      } : {})
    }));

    for (const candidate of candidates) {
      this.resolveCandidate(scope, candidate, readStore, mentions, bindings, selectedEntityIds);
    }

    return { ...extraction, hardCanonCandidates: candidates, mentions, identityBindings: bindings };
  }

  private resolveCandidate(
    scope: ProjectBranch,
    candidate: HardCanonCandidate,
    readStore: NarrativeReadStore,
    mentions: CandidateMention[],
    bindings: ResolvedIdentityBinding[],
    selectedEntityIds: Readonly<Record<string, string>>
  ): void {
    const references = [...(candidate.identityReferences ?? [])];

    // Compatibility for custom/legacy extraction adapters: consume a payload
    // value only as a reference, then remove the display text before persistence.
    for (const [payloadKey, rawValue] of Object.entries(candidate.payload)) {
      if (!IDENTITY_PAYLOAD_KEYS.has(payloadKey) || references.some((item) => item.payloadKey === payloadKey)) continue;
      if (typeof rawValue !== "string" || !rawValue.trim()) {
        delete candidate.payload[payloadKey];
        continue;
      }
      references.push(this.referenceFromLegacyPayload(candidate, payloadKey, rawValue.trim(), readStore, scope));
    }

    for (const [index, reference] of references.entries()) {
      delete candidate.payload[reference.payloadKey];
      const mentionId = `compiler-mention-${candidate.id}-${reference.payloadKey}-${index}`;
      const matches = readStore.findEntityCandidates(scope, reference.mentionText);
      const selectedId = selectedEntityIds[mentionId];
      const selected = selectedId ? readStore.getEntity(selectedId) : null;
      const selectedInScope = Boolean(selected && selected.projectId === scope.projectId && selected.branchId === scope.branchId);
      const resolved = selectedInScope ? selected : matches.length === 1 ? matches[0]! : null;
      const candidateEntityIds = matches.map((entity) => entity.id);
      const mention: CandidateMention = {
        id: mentionId,
        startOffset: reference.sourceRange.startOffset,
        endOffset: reference.sourceRange.endOffset,
        text: reference.mentionText,
        role: reference.payloadKey,
        candidateId: candidate.id,
        payloadKey: reference.payloadKey,
        candidateEntityIds,
        // Preserve the ambiguity finding in signed material even after an
        // author selection; the durable decision is what resolves it.
        isAmbiguous: matches.length > 1,
        resolvedEntityId: resolved?.id ?? null,
        matchedEntityId: resolved?.id ?? null
      };
      mentions.push(mention);

      if (!resolved) continue;
      candidate.payload[reference.payloadKey] = resolved.id;
      bindings.push({
        id: `binding-${candidate.id}-${reference.payloadKey}-${index}`,
        mentionId,
        entityId: resolved.id,
        mentionText: reference.mentionText,
        sourceRange: { ...reference.sourceRange },
        evidenceAnchorId: candidate.evidenceAnchorId,
        candidateEntityIds,
        candidateId: candidate.id,
        payloadKey: reference.payloadKey
      });
    }
  }

  private referenceFromLegacyPayload(
    candidate: HardCanonCandidate,
    payloadKey: string,
    rawValue: string,
    readStore: NarrativeReadStore,
    scope: ProjectBranch
  ): CandidateIdentityReference {
    const byId = readStore.getEntity(rawValue);
    const entity = byId && byId.projectId === scope.projectId && byId.branchId === scope.branchId ? byId : null;
    const mentionText = entity?.displayName ?? rawValue;
    return { payloadKey, mentionText, sourceRange: this.locateMention(candidate, mentionText) };
  }

  private locateMention(candidate: HardCanonCandidate, mentionText: string): { startOffset: number; endOffset: number } {
    const phrase = typeof candidate.payload.rawPhrase === "string" ? candidate.payload.rawPhrase : "";
    const relative = phrase.indexOf(mentionText);
    const startOffset = relative >= 0 ? candidate.sourceRange.startOffset + relative : candidate.sourceRange.startOffset;
    return { startOffset, endOffset: startOffset + mentionText.length };
  }
}
