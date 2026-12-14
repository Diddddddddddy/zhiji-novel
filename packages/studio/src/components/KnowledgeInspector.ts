import type { NarrativeViewsStore } from "../stores/narrative-views-store.js";
import type { KnowledgeViewCategory, KnowledgeViewItem } from "@narrative-os/contracts";

export interface KnowledgeTab {
  readonly category: KnowledgeViewCategory;
  readonly label: string;
  readonly isVisible: boolean;
  readonly count: number;
  readonly items: readonly KnowledgeViewItem[];
}

export interface KnowledgeInspectorViewModel {
  readonly activeRole: "writer" | "author" | "continuity";
  readonly tabs: readonly KnowledgeTab[];
  readonly containsAuthorSecrets: boolean;
}

/**
 * Knowledge & Secret Inspector Component.
 * Enforces strict 4-category isolation:
 * World Truth, Character Knowledge, Reader Knowledge, and Author-only Secrets.
 * Prevents secret leakage into the Writer view.
 */
export class KnowledgeInspector {
  #store: NarrativeViewsStore;

  constructor(store: NarrativeViewsStore) {
    this.#store = store;
  }

  async renderView(
    role: "writer" | "author" | "continuity" = this.#store.state.viewerRole,
    povCharacterEntityId?: string
  ): Promise<Record<KnowledgeViewCategory, readonly KnowledgeViewItem[]>> {
    await this.#store.refreshFromKernel();
    if (povCharacterEntityId) {
      await this.#store.loadCharacterKnowledge(povCharacterEntityId);
    }
    return this.#store.getIsolatedKnowledge(role, povCharacterEntityId);
  }

  getViewModel(
    role: "writer" | "author" | "continuity" = this.#store.state.viewerRole,
    povCharacterEntityId?: string
  ): KnowledgeInspectorViewModel {
    const isolated = this.#store.getIsolatedKnowledge(role, povCharacterEntityId);

    const tabs: KnowledgeTab[] = [
      {
        category: "WORLD_TRUTH",
        label: "World Truth",
        isVisible: true,
        count: isolated.WORLD_TRUTH.length,
        items: isolated.WORLD_TRUTH
      },
      {
        category: "CHARACTER_KNOWLEDGE",
        label: "Character Knowledge",
        isVisible: true,
        count: isolated.CHARACTER_KNOWLEDGE.length,
        items: isolated.CHARACTER_KNOWLEDGE
      },
      {
        category: "READER_KNOWLEDGE",
        label: "Reader Knowledge",
        isVisible: true,
        count: isolated.READER_KNOWLEDGE.length,
        items: isolated.READER_KNOWLEDGE
      }
    ];

    // Author Secrets: ONLY visible when role is "author"
    const isAuthor = role === "author";
    if (isAuthor) {
      tabs.push({
        category: "AUTHOR_SECRET",
        label: "Author Secrets (Confidential)",
        isVisible: true,
        count: isolated.AUTHOR_SECRET.length,
        items: isolated.AUTHOR_SECRET
      });
    }

    return Object.freeze({
      activeRole: role,
      tabs: Object.freeze(tabs),
      containsAuthorSecrets: isAuthor && isolated.AUTHOR_SECRET.length > 0
    });
  }
}
