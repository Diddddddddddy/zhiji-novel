import type { DraftStore } from "../stores/draft-store.js";

export interface TipTapEditorConfig {
  draftStore?: DraftStore;
  autosaveDebounceMs?: number;
  initialContent?: string;
  onUpdate?: (content: string) => void;
}

export interface TipTapSelection {
  from: number;
  to: number;
}

/**
 * TipTap Editor Adapter reusing Easy-writing's editor integration architecture.
 * Manages keystroke handling, word count calculation, and debounced autosave.
 * Invariant: Debounced typing and autosaving strictly updates WorkingDraft,
 * never triggering formal source revision acceptance.
 */
export class TipTapEditorAdapter {
  #draftStore: DraftStore | undefined;
  #onUpdate: ((content: string) => void) | undefined;
  #autosaveDebounceMs: number;
  #content: string;
  #title: string;
  #isEditable: boolean = true;
  #selection: TipTapSelection = { from: 0, to: 0 };
  #autosaveTimer: NodeJS.Timeout | null = null;
  #isComposing: boolean = false;

  constructor(config: TipTapEditorConfig) {
    this.#draftStore = config.draftStore;
    this.#onUpdate = config.onUpdate;
    this.#autosaveDebounceMs = config.autosaveDebounceMs ?? 500;
    this.#content = config.initialContent ?? config.draftStore?.state.activeChapterTextContent ?? "";
    this.#title = config.draftStore?.state.activeChapterTitle ?? "";
  }

  get content(): string {
    return this.#content;
  }

  getContent(): string {
    return this.#content;
  }

  type(text: string): void {
    this.handleInput(this.#content + text);
  }

  get title(): string {
    return this.#title;
  }

  get wordCount(): number {
    return this.#content.length;
  }

  get isEditable(): boolean {
    return this.#isEditable;
  }

  setEditable(editable: boolean): void {
    this.#isEditable = editable;
  }

  setSelection(from: number, to: number): void {
    this.#selection = { from, to };
  }

  getSelection(): TipTapSelection {
    return { ...this.#selection };
  }

  // --- Input & Typing Event Handlers ---
  handleInput(newContent: string, newTitle?: string): void {
    if (!this.#isEditable) return;
    this.#content = newContent;
    if (newTitle !== undefined) {
      this.#title = newTitle;
    }

    this.#onUpdate?.(this.#content);

    // Immediately update DraftStore state for fluid typing
    if (this.#draftStore) {
      this.#draftStore.handleInput(this.#content, this.#title);
      this.#scheduleDebouncedAutosave();
    }
  }

  startComposition(): void {
    this.#isComposing = true;
  }

  endComposition(finalContent: string): void {
    this.#isComposing = false;
    this.handleInput(finalContent);
  }

  // Manual save command (Ctrl+S / Cmd+S)
  async saveNow(): Promise<void> {
    if (this.#autosaveTimer) {
      clearTimeout(this.#autosaveTimer);
      this.#autosaveTimer = null;
    }
    if (this.#draftStore) {
      await this.#draftStore.autosave();
    }
  }

  #scheduleDebouncedAutosave(): void {
    if (this.#isComposing) return;
    if (this.#autosaveTimer) {
      clearTimeout(this.#autosaveTimer);
    }
    this.#autosaveTimer = setTimeout(async () => {
      this.#autosaveTimer = null;
      if (this.#draftStore) {
        await this.#draftStore.autosave();
      }
    }, this.#autosaveDebounceMs);
  }

  destroy(): void {
    if (this.#autosaveTimer) {
      clearTimeout(this.#autosaveTimer);
      this.#autosaveTimer = null;
    }
  }
}
