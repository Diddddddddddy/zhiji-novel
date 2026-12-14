import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { NarrativeExploreResult } from "@narrative-os/contracts";

export interface SearchResultItemViewModel {
  readonly id: string;
  readonly entityType: string;
  readonly namespace: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
}

export interface NarrativeExploreViewModel {
  readonly query: string;
  readonly totalMatches: number;
  readonly results: readonly SearchResultItemViewModel[];
}

/**
 * Narrative Explore View Presenter.
 * Dispatches global author search exclusively through narrativeExplore.explore(...).
 * Prevents direct raw database / SQL queries from the UI.
 */
export class NarrativeExploreView {
  #store: NarrativeViewsStore;
  #currentQuery = "";

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  get currentQuery(): string {
    return this.#currentQuery;
  }

  async executeSearch(query: string): Promise<NarrativeExploreViewModel> {
    this.#currentQuery = query;
    const exploreResult = await this.#store.search(query);

    const results: SearchResultItemViewModel[] = [];
    for (const hit of exploreResult.matchingItems) {
      results.push({
        id: hit.id,
        entityType: hit.sourceNamespace,
        namespace: hit.sourceNamespace,
        title: hit.summary,
        snippet: hit.detail ?? hit.summary,
        score: 1.0
      });
    }

    return Object.freeze({
      query,
      totalMatches: exploreResult.matchingItems.length,
      results: Object.freeze(results)
    });
  }
}
