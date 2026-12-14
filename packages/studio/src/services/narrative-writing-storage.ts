import type { Actor, NarrativeScope, StudioServiceClient } from "@narrative-os/contracts";

export type EditorDocJson = unknown;

export interface LocalChapterDraft {
  userId: string;
  bookId: string;
  chapterId: number;
  title: string;
  textContent: string;
  contentJson: EditorDocJson;
  localVersion: number;
  remoteVersion: number;
  baseRemoteVersion: number;
  baseTitle: string;
  baseTextContent: string;
  baseContentJson: EditorDocJson;
  dirty: boolean;
  conflict: boolean;
  localOnly: boolean;
  workflowPreview?: boolean;
  updatedAt: number;
  lastBackedUpAt?: number;
}

export interface StoredLocalChapterDraft extends LocalChapterDraft {
  storageKey: string;
}

export interface StoredChapterVersion {
  id: string;
  userId: string;
  bookId: string;
  chapterId: number;
  source: "local" | "remote" | "merged";
  title: string;
  textContent: string;
  contentJson: EditorDocJson;
  remoteVersion: number;
  remark: string;
  createdAt: number;
}

export interface ChapterWordCountRow {
  bookId: string;
  chapterId: number;
  wordCount: number;
  dirty: boolean;
}

export interface LocalWritingSettings {
  backupEnabled: boolean;
  backupDir: string;
  backupRetention: number;
  lastBackupAt?: number;
  typingSound: string;
  typingEffect: string;
  selfDestructMode: string;
  backupInterval: string;
}

export interface WritingStorage {
  getChapter(chapterId: number): Promise<StoredLocalChapterDraft | null>;
  getChapterByIdentity(userId: string, bookId: string | number, chapterId: number): Promise<StoredLocalChapterDraft | null>;
  saveChapterLocal(payload: LocalChapterDraft): Promise<StoredLocalChapterDraft>;
  saveChapterVersion(payload: Omit<StoredChapterVersion, "id" | "createdAt"> & { createdAt?: number }): Promise<void>;
  listLocalChaptersForBackup(userId?: string, bookId?: string | number): Promise<StoredLocalChapterDraft[]>;
  markChapterBackedUp(userId: string, bookId: string | number, chapterId: number, backupAt: number): Promise<void>;
  getLocalWritingSettings(): Promise<LocalWritingSettings>;
  setLocalWritingSettings(settings: Partial<LocalWritingSettings>): Promise<LocalWritingSettings>;
  listChapterVersions(userId: string, bookId: string | number, chapterId: number): Promise<StoredChapterVersion[]>;
  pruneChapterVersions(userId: string, bookId: string | number, chapterId: number, keep: number): Promise<void>;
  purgeBookDrafts(bookId: string | number): Promise<void>;
  listChapterWordCounts(userId: string, bookId?: string | number): Promise<ChapterWordCountRow[]>;
  getBookWordCounts(userId: string): Promise<Record<string, number>>;
  setBookWordCount(userId: string, bookId: string | number, wordCount: number): Promise<void>;
}

export interface NarrativeWritingStorageOptions {
  readonly client: StudioServiceClient;
  readonly defaultBookId?: string | undefined;
  readonly actor?: Actor | undefined;
}

/**
 * NarrativeWritingStorage (Section P6.1 of Project Surgical Repair Plan).
 * Bridges Easy-writing's WritingStorage interface to Narrative OS's authoritative Kernel/Runtime.
 * - Loading and autosaving point directly to Narrative Kernel WorkingDraft.
 * - Local snapshots and version history remain strictly NON-authoritative.
 * - Optimistic version locking: draftVersion conflicts flag `conflict: true` rather than wiping author input.
 */
export class NarrativeWritingStorage implements WritingStorage {
  readonly #client: StudioServiceClient;
  readonly #defaultBookId: string;
  readonly #actor: Actor;

  #settings: LocalWritingSettings = {
    backupEnabled: true,
    backupDir: "",
    backupRetention: 20,
    typingSound: "typewriter",
    typingEffect: "ripple",
    selfDestructMode: "off",
    backupInterval: "10m"
  };

  #versions: StoredChapterVersion[] = [];
  #bookWordCounts: Record<string, Record<string, number>> = {};
  #richDocJsonCache: Map<string, unknown> = new Map();

  constructor(options: NarrativeWritingStorageOptions) {
    this.#client = options.client;
    this.#defaultBookId = options.defaultBookId ?? "novel-default";
    this.#actor = options.actor ?? { kind: "user", id: "author-default" };
  }

  #makeScope(bookId: string | number, chapterId: number): NarrativeScope {
    const bId = String(bookId || this.#defaultBookId);
    const projectId = bId.startsWith("prj-") ? bId : `prj-${bId}`;
    return {
      projectId,
      branchId: "main",
      chapterId: `ch-${chapterId}`
    };
  }

  #makeKey(userId: string, bookId: string | number, chapterId: number): string {
    return `${userId}:${bookId}:${chapterId}`;
  }

  async getChapter(chapterId: number): Promise<StoredLocalChapterDraft | null> {
    return this.getChapterByIdentity(this.#actor.id, this.#defaultBookId, chapterId);
  }

  async getChapterByIdentity(
    userId: string,
    bookId: string | number,
    chapterId: number
  ): Promise<StoredLocalChapterDraft | null> {
    const scope = this.#makeScope(bookId, chapterId);
    const draft = await this.#client.getWorkingDraft(scope);
    if (!draft) return null;

    const key = this.#makeKey(userId, bookId, chapterId);
    const cachedJson = this.#richDocJsonCache.get(key) ?? null;

    return {
      storageKey: key,
      userId,
      bookId: String(bookId),
      chapterId,
      title: draft.title,
      textContent: draft.content,
      contentJson: cachedJson,
      localVersion: draft.draftVersion,
      remoteVersion: draft.draftVersion,
      baseRemoteVersion: draft.draftVersion,
      baseTitle: draft.title,
      baseTextContent: draft.content,
      baseContentJson: cachedJson,
      dirty: false,
      conflict: false,
      localOnly: false,
      updatedAt: draft.updatedAt
    };
  }

  async saveChapterLocal(payload: LocalChapterDraft): Promise<StoredLocalChapterDraft> {
    const scope = this.#makeScope(payload.bookId, payload.chapterId);
    const key = this.#makeKey(payload.userId, payload.bookId, payload.chapterId);

    if (payload.contentJson) {
      this.#richDocJsonCache.set(key, payload.contentJson);
    }

    try {
      const updated = await this.#client.updateWorkingDraft({
        scope,
        title: payload.title,
        content: payload.textContent,
        expectedDraftVersion: payload.remoteVersion,
        actor: this.#actor,
        operationId: `autosave-${Date.now()}`
      });

      return {
        ...payload,
        storageKey: key,
        localVersion: updated.draftVersion,
        remoteVersion: updated.draftVersion,
        baseRemoteVersion: updated.draftVersion,
        baseTitle: updated.title,
        baseTextContent: updated.content,
        dirty: false,
        conflict: false,
        updatedAt: updated.updatedAt
      };
    } catch (err) {
      // Optimistic concurrency or authority conflict: preserve local edits without wiping
      return {
        ...payload,
        storageKey: key,
        dirty: true,
        conflict: true,
        updatedAt: Date.now()
      };
    }
  }

  async saveChapterVersion(
    payload: Omit<StoredChapterVersion, "id" | "createdAt"> & { createdAt?: number }
  ): Promise<void> {
    const version: StoredChapterVersion = {
      id: `ver-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: payload.createdAt ?? Date.now(),
      ...payload
    };
    this.#versions.unshift(version);
  }

  async listChapterVersions(
    userId: string,
    bookId: string | number,
    chapterId: number
  ): Promise<StoredChapterVersion[]> {
    const bId = String(bookId);
    return this.#versions.filter(
      (v) => v.userId === userId && v.bookId === bId && v.chapterId === chapterId
    );
  }

  async pruneChapterVersions(
    userId: string,
    bookId: string | number,
    chapterId: number,
    keep: number
  ): Promise<void> {
    const bId = String(bookId);
    const matching = this.#versions.filter(
      (v) => v.userId === userId && v.bookId === bId && v.chapterId === chapterId
    );
    const toKeep = new Set(matching.slice(0, keep).map((v) => v.id));
    this.#versions = this.#versions.filter(
      (v) => !(v.userId === userId && v.bookId === bId && v.chapterId === chapterId) || toKeep.has(v.id)
    );
  }

  async listLocalChaptersForBackup(userId?: string, bookId?: string | number): Promise<StoredLocalChapterDraft[]> {
    return [];
  }

  async markChapterBackedUp(
    userId: string,
    bookId: string | number,
    chapterId: number,
    backupAt: number
  ): Promise<void> {
    // No-op for backup marker
  }

  async getLocalWritingSettings(): Promise<LocalWritingSettings> {
    return { ...this.#settings };
  }

  async setLocalWritingSettings(settings: Partial<LocalWritingSettings>): Promise<LocalWritingSettings> {
    this.#settings = { ...this.#settings, ...settings };
    return { ...this.#settings };
  }

  async purgeBookDrafts(bookId: string | number): Promise<void> {
    const bId = String(bookId);
    this.#versions = this.#versions.filter((v) => v.bookId !== bId);
  }

  async listChapterWordCounts(userId: string, bookId?: string | number): Promise<ChapterWordCountRow[]> {
    const rows: ChapterWordCountRow[] = [];
    const bId = String(bookId ?? this.#defaultBookId);
    const userCounts = this.#bookWordCounts[userId] ?? {};
    for (const [key, count] of Object.entries(userCounts)) {
      if (key.startsWith(`${bId}:`)) {
        const cId = parseInt(key.split(":")[1] ?? "1", 10);
        rows.push({ bookId: bId, chapterId: cId, wordCount: count, dirty: false });
      }
    }
    return rows;
  }

  async getBookWordCounts(userId: string): Promise<Record<string, number>> {
    return this.#bookWordCounts[userId] ?? {};
  }

  async setBookWordCount(userId: string, bookId: string | number, wordCount: number): Promise<void> {
    const bId = String(bookId);
    if (!this.#bookWordCounts[userId]) {
      this.#bookWordCounts[userId] = {};
    }
    this.#bookWordCounts[userId][bId] = wordCount;
  }
}
