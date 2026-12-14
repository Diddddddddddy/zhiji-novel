import type {
  Actor,
  AuthoringStatusBadge,
  NarrativeScope,
  ProjectBranch,
  SourceRevision,
  StudioServiceClient,
  WorkingDraft
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export type ChapterSaveState =
  | "idle"
  | "dirty"
  | "saving"
  | "success"
  | "error"
  | "local_saved"
  | "offline";

export interface LocalDraftSnapshot {
  readonly id: string;
  readonly timestamp: number;
  readonly title: string;
  readonly content: string;
  readonly wordCount: number;
  readonly snapshotType: "LOCAL_AUTOSAVE" | "LOCAL_MANUAL";
  readonly isAcceptedSource: false; // Explicitly non-authoritative (Scenario 21)
}

export interface DraftStoreState {
  currentScope: NarrativeScope | null;
  activeChapterTitle: string;
  activeChapterTextContent: string;
  localContent: string;
  expectedDraftVersion: number;
  localDraftVersion: number;
  chapterWordCount: number;
  isDirty: boolean;
  isSaving: boolean;
  chapterSaveState: ChapterSaveState;
  chapterSaveMessage: string;
  statusBadge: AuthoringStatusBadge;
  offlineDraftBuffer: { title: string; content: string; timestamp: number } | null;
  localDraftSnapshots: LocalDraftSnapshot[];
  latestSourceRevision: SourceRevision | null;
  acceptedSourceRevision: SourceRevision | null;
  isActiveCanon: boolean;
}

/**
 * Pinia-compatible Draft Store for Narrative OS Easy-Writing Studio.
 * Manages fluid typing, autosaving, offline protection, local version history,
 * and tracks the 4 authority states strictly without turning UI into an authority.
 */
export class DraftStore {
  #client: StudioServiceClient;
  #state: DraftStoreState;
  #listeners = new Set<(state: DraftStoreState) => void>();

  constructor(client: StudioServiceClient) {
    this.#client = client;
    this.#state = this.#createInitialState();
  }

  #createInitialState(): DraftStoreState {
    return {
      currentScope: null,
      activeChapterTitle: "",
      activeChapterTextContent: "",
      localContent: "",
      expectedDraftVersion: 0,
      localDraftVersion: 0,
      chapterWordCount: 0,
      isDirty: false,
      isSaving: false,
      chapterSaveState: "idle",
      chapterSaveMessage: "",
      statusBadge: "WORKING_DRAFT",
      offlineDraftBuffer: null,
      localDraftSnapshots: [],
      latestSourceRevision: null,
      acceptedSourceRevision: null,
      isActiveCanon: false
    };
  }

  get state(): Readonly<DraftStoreState> {
    return this.#state;
  }

  get isDirty(): boolean {
    return this.#state.isDirty;
  }

  subscribe(listener: (state: DraftStoreState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener(this.#state);
    }
  }

  // --- Load chapter / scope ---
  async loadChapter(scope: NarrativeScope): Promise<void> {
    this.#state.currentScope = scope;
    this.#state.chapterSaveState = "saving";
    try {
      const draft = await this.#client.getWorkingDraft(scope);
      if (draft) {
        this.#state.activeChapterTitle = draft.title;
        this.#state.activeChapterTextContent = draft.content;
        this.#state.localContent = draft.content;
        this.#state.expectedDraftVersion = draft.draftVersion;
        this.#state.localDraftVersion = draft.draftVersion;
        this.#state.chapterWordCount = draft.content.length;
      } else {
        this.#state.activeChapterTitle = "";
        this.#state.activeChapterTextContent = "";
        this.#state.localContent = "";
        this.#state.expectedDraftVersion = 0;
        this.#state.localDraftVersion = 0;
        this.#state.chapterWordCount = 0;
      }
      this.#state.isDirty = false;
      this.#state.chapterSaveState = "idle";
      await this.refreshAuthorityStatus();
    } catch (err: unknown) {
      this.#state.chapterSaveState = "offline";
      this.#state.chapterSaveMessage = err instanceof Error ? err.message : String(err);
      this.#notify();
    }
  }

  loadDraft(scope: NarrativeScope): Promise<void> {
    return this.loadChapter(scope);
  }

  // --- Fluid typing handler ---
  handleInput(text: string, title?: string): void {
    this.#state.activeChapterTextContent = text;
    this.#state.localContent = text;
    if (title !== undefined) {
      this.#state.activeChapterTitle = title;
    }
    this.#state.chapterWordCount = text.length;
    this.#state.isDirty = true;
    this.#state.chapterSaveState = "dirty";
    // Any unsubmitted edit sets status to WORKING_DRAFT
    this.#state.statusBadge = "WORKING_DRAFT";
    this.#notify();
  }

  updateContent(text: string, title?: string): void {
    this.handleInput(text, title);
  }

  // --- Autosave (NEVER triggers Accept) ---
  async autosave(
    actor: Actor = { kind: "user", id: "author-1" },
    operationId?: string
  ): Promise<WorkingDraft | null> {
    if (!this.#state.currentScope) return null;
    if (!this.#state.isDirty && this.#state.chapterSaveState !== "offline") return null;

    this.#state.isSaving = true;
    this.#state.chapterSaveState = "saving";
    this.#notify();

    // Check daemon availability
    const available = this.#client.isAvailable ? await this.#client.isAvailable() : true;
    if (!available) {
      // Preserve local working draft safely (Scenario 4)
      this.#state.offlineDraftBuffer = {
        title: this.#state.activeChapterTitle,
        content: this.#state.activeChapterTextContent,
        timestamp: Date.now()
      };
      this.#state.chapterSaveState = "offline";
      this.#state.chapterSaveMessage = "Daemon unavailable. Draft preserved in local buffer.";
      this.#state.isSaving = false;
      this.#notify();
      return null;
    }

    const contentSentForSave = this.#state.activeChapterTextContent;
    const titleSentForSave = this.#state.activeChapterTitle;
    const savingScope = this.#state.currentScope;

    try {
      const updated = await this.#client.updateWorkingDraft({
        scope: savingScope,
        title: titleSentForSave,
        content: contentSentForSave,
        authoringState: "IN_PROGRESS",
        expectedDraftVersion: this.#state.expectedDraftVersion,
        actor,
        operationId: operationId ?? `autosave-${Date.now()}`
      });

      // If user switched chapters while autosave was in-flight, do not overwrite new chapter state
      if (this.#state.currentScope !== savingScope) {
        this.#state.isSaving = false;
        return updated;
      }

      this.#state.expectedDraftVersion = updated.draftVersion;
      this.#state.localDraftVersion = updated.draftVersion;

      // Check if user continued typing text or title while save was in-flight
      const textChanged = this.#state.activeChapterTextContent !== contentSentForSave;
      const titleChanged = this.#state.activeChapterTitle !== titleSentForSave;
      if (!textChanged && !titleChanged) {
        this.#state.localContent = updated.content;
        this.#state.isDirty = false;
        this.#state.chapterSaveState = "success";
        this.#state.chapterSaveMessage = "Draft saved.";
      } else {
        this.#state.isDirty = true;
        this.#state.chapterSaveState = "dirty";
        this.#state.chapterSaveMessage = "Draft saved partially; newer keystrokes pending save.";
      }
      this.#state.isSaving = false;

      // Record local version snapshot (Easy-writing local history, Scenario 21)
      this.#state.localDraftSnapshots.push({
        id: `local-snapshot-${Date.now()}`,
        timestamp: Date.now(),
        title: titleSentForSave,
        content: contentSentForSave,
        wordCount: contentSentForSave.length,
        snapshotType: "LOCAL_AUTOSAVE",
        isAcceptedSource: false
      });

      await this.refreshAuthorityStatus();
      return updated;
    } catch (err: unknown) {
      // Preserve offline draft on network/daemon error
      this.#state.offlineDraftBuffer = {
        title: this.#state.activeChapterTitle,
        content: this.#state.activeChapterTextContent,
        timestamp: Date.now()
      };
      this.#state.chapterSaveState = "offline";
      this.#state.chapterSaveMessage = err instanceof Error ? err.message : String(err);
      this.#state.isSaving = false;
      this.#notify();
      return null;
    }
  }

  // --- Submit Source Revision (Explicit Author Gate) ---
  async submitForReview(
    actor: Actor = { kind: "user", id: "author-1" },
    operationId?: string
  ): Promise<SourceRevision> {
    if (!this.#state.currentScope) {
      throw new Error("No chapter loaded");
    }

    // Check daemon availability
    const available = this.#client.isAvailable ? await this.#client.isAvailable() : true;
    if (!available) {
      throw new NarrativeAuthorityError(
        "STUDIO_SERVICE_UNAVAILABLE",
        "[STUDIO_SERVICE_UNAVAILABLE] Cannot submit source revision while Narrative Daemon is offline."
      );
    }

    // Autosave first if dirty
    if (this.#state.isDirty) {
      const saved = await this.autosave(actor, operationId ? `${operationId}-autosave` : undefined);
      if (!saved || this.#state.chapterSaveState === "offline") {
        throw new NarrativeAuthorityError(
          "AUTOSAVE_FAILED",
          "Cannot submit draft for review: autosave failed or local draft is unpersisted."
        );
      }
    }

    // Reject submission if user continued typing while autosave was in flight
    if (this.#state.isDirty) {
      throw new NarrativeAuthorityError(
        "CONCURRENT_MODIFICATION",
        "Cannot submit draft while newer edits are pending save."
      );
    }

    const rev = await this.#client.submitSourceRevision({
      scope: this.#state.currentScope,
      actor,
      operationId: operationId ?? `submit-${Date.now()}`
    });

    this.#state.latestSourceRevision = rev;
    await this.refreshAuthorityStatus();
    return rev;
  }

  submitDraft(actor: Actor, operationId: string): Promise<SourceRevision> {
    return this.submitForReview(actor, operationId);
  }

  refreshStatus(): Promise<void> {
    return this.refreshAuthorityStatus();
  }

  // --- Refresh Four Authority States ---
  async refreshAuthorityStatus(): Promise<void> {
    if (!this.#state.currentScope) return;
    const scope = this.#state.currentScope;
    const branchScope: ProjectBranch = { projectId: scope.projectId, branchId: scope.branchId };

    try {
      const revisions = await this.#client.listSourceRevisions(scope);
      const latest = revisions.length > 0 ? revisions[revisions.length - 1] ?? null : null;
      const accepted = revisions.filter(r => r.state === "ACCEPTED").pop() ?? null;

      this.#state.latestSourceRevision = latest;
      this.#state.acceptedSourceRevision = accepted;

      // Check Active Narrative Revision
      let isActiveCanon = false;
      if (this.#client.getActiveNarrativeRevision && this.#client.getNarrativeRevision) {
        const active = await this.#client.getActiveNarrativeRevision(branchScope);
        if (active && accepted) {
          const narrativeRev = await this.#client.getNarrativeRevision(active.activeRevisionId);
          if (narrativeRev && narrativeRev.sourceRevisionId === accepted.id) {
            isActiveCanon = true;
          }
        }
      }

      this.#state.isActiveCanon = isActiveCanon;

      // Determine the 4 visually distinct statuses
      if (this.#state.isDirty) {
        this.#state.statusBadge = "WORKING_DRAFT";
      } else if (isActiveCanon) {
        this.#state.statusBadge = "ACTIVE_CANON";
      } else if (accepted && (!latest || latest.id === accepted.id || latest.state === "ACCEPTED")) {
        this.#state.statusBadge = "ACCEPTED";
      } else if (latest && latest.state === "READY_FOR_REVIEW") {
        this.#state.statusBadge = "SUBMITTED";
      } else {
        this.#state.statusBadge = "WORKING_DRAFT";
      }
    } catch {
      // In offline mode, keep previous badge or WORKING_DRAFT
    }
    this.#notify();
  }

  // --- Easy-writing Local Version History (Scenario 21) ---
  getLocalVersionHistory(): readonly LocalDraftSnapshot[] {
    return Object.freeze([...this.#state.localDraftSnapshots]);
  }

  // --- Transient cache reset (Scenario 20) ---
  resetLocalCache(): void {
    const scope = this.#state.currentScope;
    this.#state = this.#createInitialState();
    this.#state.currentScope = scope;
    this.#notify();
  }
}

export function useDraftStore(client: StudioServiceClient): DraftStore {
  return new DraftStore(client);
}
