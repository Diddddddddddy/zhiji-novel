import type {
  Actor,
  AuthorReviewItem,
  FindingResolutionInput,
  ProjectBranch,
  ReviewItemType,
  RevisionHistoryItem,
  StudioServiceClient
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export interface ReviewStoreState {
  currentScope: ProjectBranch | null;
  items: readonly AuthorReviewItem[];
  selectedItemId: string | null;
  activeFilter: ReviewItemType | "ALL";
  isLoading: boolean;
  errorMessage: string | null;
}

/**
 * Unified Author Review Inbox Store (Section 2 of SPEC-W3-L04).
 * Enforces human-author-only acceptance, blocking finding barriers,
 * and maintains reactive review items without direct database manipulation (Scenario 4 & 21).
 */
export class ReviewStore {
  #client: StudioServiceClient;
  #state: ReviewStoreState;
  #listeners = new Set<(state: ReviewStoreState) => void>();

  constructor(client: StudioServiceClient) {
    this.#client = client;
    this.#state = {
      currentScope: null,
      items: [],
      selectedItemId: null,
      activeFilter: "ALL",
      isLoading: false,
      errorMessage: null
    };
  }

  get state(): Readonly<ReviewStoreState> {
    return this.#state;
  }

  subscribe(listener: (state: ReviewStoreState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener(this.#state);
    }
  }

  async loadInbox(scope: ProjectBranch): Promise<void> {
    this.#state.currentScope = scope;
    this.#state.isLoading = true;
    this.#state.errorMessage = null;
    this.#notify();

    try {
      if (this.#client.listReviewItems) {
        const items = await this.#client.listReviewItems(scope);
        this.#state.items = Object.freeze([...items]);
      } else {
        this.#state.items = [];
      }
      this.#state.isLoading = false;
    } catch (err: unknown) {
      this.#state.isLoading = false;
      this.#state.errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.#notify();
  }

  selectItem(id: string | null): void {
    this.#state.selectedItemId = id;
    this.#notify();
  }

  setFilter(filter: ReviewItemType | "ALL"): void {
    this.#state.activeFilter = filter;
    this.#notify();
  }

  get filteredItems(): readonly AuthorReviewItem[] {
    if (this.#state.activeFilter === "ALL") {
      return this.#state.items;
    }
    return this.#state.items.filter(item => item.type === this.#state.activeFilter);
  }

  getSelectedItem(): AuthorReviewItem | null {
    if (!this.#state.selectedItemId) return null;
    return this.#state.items.find(i => i.id === this.#state.selectedItemId) ?? null;
  }

  // --- Author Actions (Strict Author Gate) ---
  async acceptItem(
    itemId: string,
    actor: Actor,
    operationId?: string
  ): Promise<void> {
    if (actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot accept proposals or source revisions; human author acceptance required."
      );
    }

    const item = this.#state.items.find(i => i.id === itemId);
    if (item && item.isBlocking) {
      const blockingFinding = item.findings?.find(f => f.severity === "BLOCKING" && !f.resolution);
      if (blockingFinding) {
        throw new NarrativeAuthorityError(
          "BLOCKING_FINDINGS_PRESENT",
          `Cannot accept review item with unresolved blocking finding: ${blockingFinding.message}`
        );
      }
    }

    if (this.#client.acceptReviewItem) {
      await this.#client.acceptReviewItem({
        itemId,
        actor,
        operationId: operationId ?? `accept-${Date.now()}`
      });
    }

    if (this.#state.currentScope) {
      await this.loadInbox(this.#state.currentScope);
    }
  }

  async rejectItem(itemId: string, actor: Actor, reason: string): Promise<void> {
    if (actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Agents cannot reject review items on behalf of author."
      );
    }

    if (this.#client.rejectReviewItem) {
      await this.#client.rejectReviewItem({ itemId, actor, reason });
    }

    if (this.#state.currentScope) {
      await this.loadInbox(this.#state.currentScope);
    }
  }

  async resolveFinding(input: FindingResolutionInput): Promise<void> {
    if (input.actor.kind !== "user") {
      throw new NarrativeAuthorityError(
        "PERMISSION_DENIED",
        "Only human authors can resolve review findings."
      );
    }

    if (this.#client.resolveFinding) {
      await this.#client.resolveFinding(input);
    }

    if (this.#state.currentScope) {
      await this.loadInbox(this.#state.currentScope);
    }
  }

  async getRevisionHistory(scope: ProjectBranch): Promise<readonly RevisionHistoryItem[]> {
    if (this.#client.getRevisionHistory) {
      return this.#client.getRevisionHistory(scope);
    }
    return [];
  }
}
