import type {
  ContextItem,
  ContextProfile,
  NarrativeStore,
  ProjectBranch
} from "@narrative-os/contracts";

export interface ProfileFilterResult {
  readonly allowedItems: readonly ContextItem[];
  readonly withheldItems: readonly { readonly item: ContextItem; readonly reason: string }[];
}

export class ProfileRules {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  filterByProfile(
    scope: ProjectBranch,
    profile: ContextProfile,
    items: readonly ContextItem[],
    povCharacterEntityId?: string,
    boundaryChapterId?: string,
    canonRevisionId?: string,
    boundaryOrderKey?: number,
    designRevisionId?: string
  ): ProfileFilterResult {
    const allowed: ContextItem[] = [];
    const withheld: { item: ContextItem; reason: string }[] = [];

    const chapterCatalog = this.#store.listChapterCatalog(scope);
    const getOrder = (chapterId: string): number => {
      if (chapterId === "START_OF_STORY") return 0;
      const entry = chapterCatalog.find((c) => c.chapterId === chapterId);
      if (entry) return entry.narrativeOrder;
      const digits = chapterId.replace(/\D/g, "");
      if (digits.length > 0) return parseInt(digits, 10);
      return 999999;
    };
    const currentChapterOrder = boundaryChapterId ? getOrder(boundaryChapterId) : 999999;
    const currentChapterNum = currentChapterOrder;

    for (let item of items) {
      // 1. Secret filtering
      if (item.isSecretConstraint) {
        const visLevel = item.provenance.visibilityLevel;
        const allowedRoles = (item.provenance.allowedRoles as string[]) ?? [];

        if (visLevel === "AUTHOR_ONLY") {
          if (profile !== "ARCHITECT") {
            withheld.push({
              item,
              reason: `Author-only design secret is hidden from ${profile} profile`
            });
            continue;
          }
        } else if (visLevel === "ROLE_SCOPED") {
          if (!allowedRoles.includes(profile)) {
            withheld.push({
              item,
              reason: `Role-scoped secret requires roles [${allowedRoles.join(", ")}], hidden from ${profile}`
            });
            continue;
          }
        } else if (profile === "WRITER") {
          // General secret hidden from writer unless revealed
          withheld.push({
            item,
            reason: "Design secret is hidden from Writer profile"
          });
          continue;
        }
      }

      // 2. Future Canon filtering
      if (item.sourceNamespace === "CANON") {
        const canonChapter = (item.provenance.chapterId ?? item.provenance.boundaryChapterId) as string | undefined;
        if (canonChapter && boundaryChapterId) {
          const canonChapterOrder = getOrder(canonChapter);
          if (canonChapterOrder > currentChapterOrder) {
            withheld.push({
              item,
              reason: `Future Canon event from chapter ${canonChapter} hidden at boundary chapter ${boundaryChapterId}`
            });
            continue;
          }
        }
      }

      // Full Source excerpts have no per-span epistemic classification.
      if (profile === "WRITER" && item.sourceNamespace === "SOURCE") {
        withheld.push({ item, reason: "Unclassified Source text requires a visibility-reviewed excerpt for Writer" });
        continue;
      }
      // 2.5 Future Source filtering
      if (item.sourceNamespace === "SOURCE") {
        const sourceChapter = item.provenance.chapterId as string | undefined;
        if (sourceChapter && boundaryChapterId) {
          const sourceChapterOrder = getOrder(sourceChapter);
          if (sourceChapterOrder > currentChapterOrder) {
            withheld.push({
              item,
              reason: `Future Source from chapter ${sourceChapter} hidden at boundary chapter ${boundaryChapterId}`
            });
            continue;
          }
        }
      }

      // 3. Future Plan filtering
      if (item.sourceNamespace === "PLAN") {
        if (profile === "EXTRACTOR") {
          withheld.push({
            item,
            reason: "Future Plan is excluded from Extractor profile to avoid expectation bias"
          });
          continue;
        }
        if (profile === "WRITER") {
          const plannedChapter = item.provenance.chapterNumber as number | undefined;
          if (plannedChapter && plannedChapter > currentChapterNum) {
            withheld.push({
              item,
              reason: `Future plot node for chapter ${plannedChapter} hidden from Writer at chapter ${currentChapterNum}`
            });
            continue;
          }
        }
      }

      if (profile === "WRITER" && item.provenance.requiresPovKnowledge && (!povCharacterEntityId || !item.provenance.propositionId)) {
        withheld.push({ item, reason: "Restricted semantic material requires a resolved POV and proposition identity" });
        continue;
      }
      if (profile === "WRITER" && item.provenance.propositionId) {
        const currentDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
        const boundDesign = designRevisionId && designRevisionId !== "none" ? this.#store.getDesignRevision(designRevisionId) : null;
        const secrets = [boundDesign, currentDesign].flatMap(design => design?.artifacts ?? [])
          .filter(artifact => artifact.secretMetadata?.propositionId === item.provenance.propositionId || artifact.secretMetadata?.secretId === item.provenance.propositionId)
          .map(artifact => artifact.secretMetadata!);
        if (secrets.some(secret => secret.visibilityLevel === "AUTHOR_ONLY" || (secret.visibilityLevel === "ROLE_SCOPED" && !secret.allowedRoles?.includes(profile)))) {
          withheld.push({ item, reason: "Explicit Design visibility policy forbids this proposition" });
          continue;
        }
      }
      // 4. POV Epistemic filtering for Writer
      if (profile === "WRITER" && povCharacterEntityId && item.provenance.propositionId) {
        const propId = String(item.provenance.propositionId);
        const knowledge = this.#store.getCharacterKnowledge(
          scope,
          povCharacterEntityId,
          propId,
          {
            canonRevisionId,
            boundaryChapterId,
            boundaryOrderKey
          }
        );
        if (!knowledge || (knowledge.state !== "KNOWS" && knowledge.state !== "BELIEVES")) {
          withheld.push({
            item,
            reason: `Fact '${propId}' is unknown or misunderstood by POV character '${povCharacterEntityId}' at chapter ${currentChapterNum}`
          });
          continue;
        }
      }

      // 5. Workspace & Research speculation filtering (only allowed for ARCHITECT)
      if (item.sourceNamespace === "WORKSPACE" || item.sourceNamespace === "RESEARCH") {
        if (profile !== "ARCHITECT") {
          withheld.push({
            item,
            reason: `${item.sourceNamespace} speculation excluded from non-architect profiles by default`
          });
          continue;
        }
      }

      if (profile === "WRITER" && povCharacterEntityId && item.provenance.propositionId) {
        const knowledge = this.#store.getCharacterKnowledge(scope, povCharacterEntityId, String(item.provenance.propositionId), { canonRevisionId, boundaryChapterId, boundaryOrderKey });
        let payload: Record<string, unknown> = {};
        try { payload = JSON.parse(item.detail ?? "{}"); } catch { /* No raw text enters a restricted Writer item. */ }
        if (payload.proposition && typeof payload.proposition === "object") {
          const proposition = payload.proposition as Record<string, unknown>;
          payload.proposition = { subjectEntityId: proposition.subjectEntityId, predicateId: proposition.predicateId, object: proposition.object };
        }
        const fields = ["proposition", "subjectEntityId", "predicateId", "object", "objectEntityId", "objectValue", "characterEntityId", "epistemicState", "channel", "effectiveBoundary"];
        item = { ...item, summary: `Proposition ${String(item.provenance.propositionId)}`, detail: JSON.stringify(Object.fromEntries(fields.filter(key => payload[key] !== undefined).map(key => [key, payload[key]]))) };
        if (knowledge?.state === "BELIEVES") {
          allowed.push({ ...item, summary: `[POV BELIEVES; not established world truth] ${item.summary}`, detail: `[POV belief only] ${item.detail ?? ""}`, provenance: { ...item.provenance, epistemicState: "BELIEVES" } });
          continue;
        }
      }
      allowed.push(item);
    }

    return { allowedItems: allowed, withheldItems: withheld };
  }
}
