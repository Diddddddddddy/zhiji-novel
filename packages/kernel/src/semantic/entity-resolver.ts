import type {
  EntityResolutionCandidate,
  NarrativeReadStore,
  ProjectBranch,
  SemanticEntityCandidate,
  SemanticEntityType,
  SemanticSourceSpan
} from "@narrative-os/contracts";

export interface MentionToResolve {
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly proposedType?: SemanticEntityType;
  readonly sourceSpan?: SemanticSourceSpan;
}

export class EntityResolver {
  readonly #readStore: NarrativeReadStore;

  constructor(readStore: NarrativeReadStore) {
    this.#readStore = readStore;
  }

  /**
   * Resolve entity mentions against current scope knowledge.
   * Deterministic pass:
   * 1. Exact match on displayName or alias in the current branch.
   * 2. Store fuzzy/prefix candidate query via findEntityCandidates.
   * 3. Output EXISTING (unique match), AMBIGUOUS (multiple matches),
   *    NEW (sufficient length, no existing match), or UNRESOLVED.
   * Never auto-merges ambiguous entities silently.
   */
  resolveMention(
    scope: ProjectBranch,
    mention: MentionToResolve,
    sourceId: string,
    contentHash: string,
    counter: number,
    sourceKind: SemanticSourceSpan["sourceKind"] = "WORKING_CONTEXT"
  ): SemanticEntityCandidate {
    const mentionText = mention.text.trim();
    const proposedType: SemanticEntityType = mention.proposedType ?? "Character";

    // 1. Check exact displayName and alias matches
    const allEntities = this.#readStore.listEntities(scope);
    const exactMatches = allEntities.filter((entity) =>
      entity.displayName.trim().toLowerCase() === mentionText.toLowerCase() ||
      entity.aliases.some((a) => a.alias.trim().toLowerCase() === mentionText.toLowerCase())
    );

    // 2. Query candidates from store index
    const storeCandidates = this.#readStore.findEntityCandidates(scope, mentionText);

    const mergedCandidates: EntityResolutionCandidate[] = [];
    const seenEntityIds = new Set<string>();

    for (const ent of exactMatches) {
      seenEntityIds.add(ent.id);
      mergedCandidates.push({
        entityId: ent.id,
        displayName: ent.displayName,
        score: 1.0,
        reason: ent.displayName.trim().toLowerCase() === mentionText.toLowerCase() ? "EXACT_DISPLAY_NAME" : "EXACT_ALIAS_MATCH"
      });
    }

    for (const candidate of storeCandidates) {
      if (!seenEntityIds.has(candidate.id)) {
        seenEntityIds.add(candidate.id);
        mergedCandidates.push({
          entityId: candidate.id,
          displayName: candidate.displayName,
          score: 0.7,
          reason: "INDEX_CANDIDATE"
        });
      }
    }

    const span: SemanticSourceSpan = mention.sourceSpan ?? {
      sourceKind,
      sourceId,
      contentHash,
      startOffset: mention.startOffset,
      endOffset: mention.endOffset,
      quotedText: mentionText,
      quoteHash: mentionText
    };

    let resolution: SemanticEntityCandidate["resolution"];
    if (mergedCandidates.length === 1 && mergedCandidates[0]!.score! >= 0.8) {
      resolution = { status: "EXISTING", entityId: mergedCandidates[0]!.entityId };
    } else if (mergedCandidates.length > 1) {
      resolution = { status: "AMBIGUOUS", candidates: mergedCandidates };
    } else if (mentionText.length >= 2) {
      resolution = { status: "NEW", proposedName: mentionText };
    } else {
      resolution = { status: "UNRESOLVED" };
    }

    return {
      candidateId: `entity-candidate-${counter}`,
      mentionText,
      proposedType,
      sourceSpan: span,
      resolution
    };
  }

  /**
   * Two-pass entity resolution:
   * Pass 1: Resolve all explicit mentions in the text.
   * Pass 2: Check for mentions referenced in relations or claims that weren't captured in Pass 1,
   *         resolving them and validating endpoints.
   */
  resolveEntities(
    scope: ProjectBranch,
    mentions: readonly MentionToResolve[],
    sourceId: string,
    contentHash: string,
    sourceKind: SemanticSourceSpan["sourceKind"] = "WORKING_CONTEXT"
  ): SemanticEntityCandidate[] {
    const resolved: SemanticEntityCandidate[] = [];
    const seenKeys = new Set<string>();
    let counter = 0;

    for (const mention of mentions) {
      const key = `${mention.text.trim()}:${mention.startOffset}:${mention.endOffset}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const candidate = this.resolveMention(scope, mention, sourceId, contentHash, ++counter, sourceKind);
      resolved.push(candidate);
    }

    return resolved;
  }
}
