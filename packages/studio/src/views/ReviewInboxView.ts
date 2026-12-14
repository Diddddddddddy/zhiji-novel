import type { ReviewStore } from "../stores/review-store.js";
import type {
  Actor,
  AuthorReviewItem,
  FindingResolutionInput,
  ReviewItemType,
  RevisionHistoryItem
} from "@narrative-os/contracts";

export interface ReviewItemCardViewModel {
  readonly id: string;
  readonly type: ReviewItemType;
  readonly title: string;
  readonly summary: string;
  readonly sourceRole: string;
  readonly sourceActor: string;
  readonly isBlocking: boolean;
  readonly canAccept: boolean;
  readonly canReject: boolean;
  readonly hasFindings: boolean;
  readonly findingCount: number;
  readonly createdAtFormatted: string;
}

export interface ReviewInboxViewModel {
  readonly totalCount: number;
  readonly blockingCount: number;
  readonly items: readonly ReviewItemCardViewModel[];
  readonly selectedItem: AuthorReviewItem | null;
}

/**
 * Unified Author Review Inbox View Presenter (Section 2 of SPEC-W3-L04).
 * Surfaces pending Proposals, Drafts, Findings, Replans, and Retcons in a single actionable queue.
 */
export class ReviewInboxView {
  #store: ReviewStore;

  constructor(store: ReviewStore) {
    this.#store = store;
  }

  getViewModel(): ReviewInboxViewModel {
    const items = this.#store.filteredItems;
    const cards: ReviewItemCardViewModel[] = items.map(item => ({
      id: item.id,
      type: item.type,
      title: item.title,
      summary: item.semanticSummary,
      sourceRole: item.sourceRole ?? "AUTHOR",
      sourceActor: `${item.sourceActor.kind}:${item.sourceActor.id}`,
      isBlocking: item.isBlocking,
      canAccept: item.availableActions.includes("ACCEPT"),
      canReject: item.availableActions.includes("REJECT"),
      hasFindings: (item.findings?.length ?? 0) > 0,
      findingCount: item.findings?.length ?? 0,
      createdAtFormatted: new Date(item.createdAt).toISOString()
    }));

    return Object.freeze({
      totalCount: items.length,
      blockingCount: items.filter(i => i.isBlocking).length,
      items: Object.freeze(cards),
      selectedItem: this.#store.getSelectedItem()
    });
  }

  selectItem(id: string | null): void {
    this.#store.selectItem(id);
  }

  acceptItem(itemId: string, actor: Actor, operationId?: string): Promise<void> {
    return this.#store.acceptItem(itemId, actor, operationId);
  }

  rejectItem(itemId: string, actor: Actor, reason: string): Promise<void> {
    return this.#store.rejectItem(itemId, actor, reason);
  }

  resolveFinding(input: FindingResolutionInput): Promise<void> {
    return this.#store.resolveFinding(input);
  }
}
