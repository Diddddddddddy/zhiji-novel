import type { NarrativeViewsStore, NavigationNode } from "../stores/narrative-views-store.js";
import type { DraftStore } from "../stores/draft-store.js";

export interface NavigationSidebarViewModel {
  readonly tree: readonly NavigationNode[];
  readonly activeChapterId: string | null;
}

/**
 * Navigation Sidebar Presenter reusing Easy-writing's navigation architecture.
 * Integrates Book -> Volume -> Arc -> Plot -> Chapter relations.
 * Invariant (Scenario 6 & 7): Author can open relations and select any chapter
 * directly to write without micromanaging the plot graph.
 */
export class NavigationSidebar {
  #viewsStore: NarrativeViewsStore;
  #draftStore: DraftStore;

  constructor(viewsStore: NarrativeViewsStore, draftStore: DraftStore) {
    this.#viewsStore = viewsStore;
    this.#draftStore = draftStore;
  }

  getViewModel(): NavigationSidebarViewModel {
    const tree = this.#viewsStore.getNavigationTree();
    const activeChapterId = this.#draftStore.state.currentScope?.chapterId ?? null;

    return Object.freeze({
      tree,
      activeChapterId
    });
  }

  async selectChapter(chapterId: string): Promise<void> {
    const branch = this.#viewsStore.state.projectBranch;
    if (!branch) throw new Error("No branch selected");

    // Seamlessly load chapter draft for immediate authoring
    await this.#draftStore.loadChapter({
      projectId: branch.projectId,
      branchId: branch.branchId,
      chapterId
    });
  }
}
