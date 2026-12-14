import type {
  ContextBudget,
  ContextDetailTier,
  ContextItem,
  ContextItemSource
} from "@narrative-os/contracts";

export class BudgetAllocator {
  allocate(items: readonly ContextItem[], budget?: ContextBudget): {
    items: readonly ContextItem[];
    tokensEstimated: number;
  } {
    const tier: ContextDetailTier = budget?.detailTier ?? "FULL";
    const maxTokens = budget?.maxTokens ?? 8000;
    const maxCharacters = budget?.maxCharacters;

    // Sort items by semantic priority
    const prioritized = [...items].sort((a, b) => this.#getPriority(a) - this.#getPriority(b));

    const result: ContextItem[] = [];
    let currentTokens = 0;
    let currentChars = 0;

    for (const item of prioritized) {
      const itemTier = tier;
      const formatted = this.#formatItem(item, itemTier);
      const estTokens = this.#estimateTokens(formatted);
      const estChars = (formatted.summary?.length ?? 0) + (formatted.detail?.length ?? 0);

      const fitsTokens = currentTokens + estTokens <= maxTokens;
      const fitsChars = maxCharacters === undefined || (currentChars + estChars <= maxCharacters);

      if (fitsTokens && fitsChars) {
        result.push(formatted);
        currentTokens += estTokens;
        currentChars += estChars;
      } else {
        // Try degrading to POINTER if not already POINTER
        if (itemTier !== "POINTER") {
          const pointerItem = this.#formatItem(item, "POINTER");
          const pointerTokens = this.#estimateTokens(pointerItem);
          const pointerChars = (pointerItem.summary?.length ?? 0) + (pointerItem.detail?.length ?? 0);

          const pointerFitsTokens = currentTokens + pointerTokens <= maxTokens;
          const pointerFitsChars = maxCharacters === undefined || (currentChars + pointerChars <= maxCharacters);

          if (pointerFitsTokens && pointerFitsChars) {
            result.push(pointerItem);
            currentTokens += pointerTokens;
            currentChars += pointerChars;
          }
        }
      }
    }

    return { items: result, tokensEstimated: currentTokens };
  }

  #getPriority(item: ContextItem): number {
    if (item.isSecretConstraint) return 1;
    switch (item.sourceNamespace) {
      case "CANON":
        return 2;
      case "DERIVED_STATE":
        return 3;
      case "PLAN":
        return 4;
      case "DESIGN":
        return 5;
      case "SOFT_SEMANTIC":
        return 6;
      case "WORKSPACE":
      case "RESEARCH":
        return 7;
      default:
        return 8;
    }
  }

  #formatItem(item: ContextItem, tier: ContextDetailTier): ContextItem {
    if (tier === "POINTER") {
      return {
        id: item.id,
        sourceNamespace: item.sourceNamespace,
        tier: "POINTER",
        summary: item.summary,
        ...(item.evidenceAnchorId ? { evidenceAnchorId: item.evidenceAnchorId } : {}),
        ...(item.isSecretConstraint ? { isSecretConstraint: item.isSecretConstraint } : {}),
        provenance: item.provenance
      };
    }

    if (tier === "COMPACT") {
      return {
        id: item.id,
        sourceNamespace: item.sourceNamespace,
        tier: "COMPACT",
        summary: item.summary,
        ...(item.evidenceAnchorId ? { evidenceAnchorId: item.evidenceAnchorId } : {}),
        ...(item.isSecretConstraint ? { isSecretConstraint: item.isSecretConstraint } : {}),
        provenance: item.provenance
      };
    }

    return {
      id: item.id,
      sourceNamespace: item.sourceNamespace,
      tier: "FULL",
      summary: item.summary,
      ...(item.detail ? { detail: item.detail } : {}),
      ...(item.evidenceAnchorId ? { evidenceAnchorId: item.evidenceAnchorId } : {}),
      ...(item.isSecretConstraint ? { isSecretConstraint: item.isSecretConstraint } : {}),
      provenance: item.provenance
    };
  }

  #estimateTokens(item: ContextItem): number {
    const text = `${item.summary} ${item.detail ?? ""}`;
    return Math.max(1, Math.ceil(text.length / 4));
  }
}
