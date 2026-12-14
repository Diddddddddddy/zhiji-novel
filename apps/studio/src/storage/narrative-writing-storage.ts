import {
  type ChapterWordCountRow,
  type LocalChapterDraft,
  type LocalWritingSettings,
  type StoredChapterVersion,
  type StoredLocalChapterDraft,
  type WritingStorage,
  buildChapterStorageKey,
} from './writing-storage'
import { IndexedDbWritingStorage } from './indexeddb-writing-storage'
import { narrativeOsClient, type NarrativeScope } from '@/services/narrative-os-client'
import { resolveLegacyNarrativeScope } from '@/services/project-scope'

type DraftRuntimeClient = Pick<typeof narrativeOsClient, 'getDraft' | 'saveDraft'>
type NarrativeScopeResolver = (bookId: string | number, chapterId: number) => Promise<NarrativeScope>

/** Test seams only: production always uses IndexedDB and the Runtime client. */
export interface NarrativeWritingStorageOptions {
  readonly localFallback?: WritingStorage
  readonly client?: DraftRuntimeClient
  readonly resolveScope?: NarrativeScopeResolver
  readonly reconcileOnStart?: boolean
}

/**
 * NarrativeWritingStorage:
 * 将 Easy-writing 编辑器存储层物理接驳至 Narrative OS 权威后端内核 (8787)。
 * - 实时输入/自动保存通过 DRAFT_SAVE 指向 SQLite 中的 WorkingDraft。
 * - 具备版本乐观锁（expectedDraftVersion）保护，防止意外覆盖。
 * - 内置本地 IndexedDB 优雅降级与本地版本镜像，保证离线与服务异常时绝不丢稿。
 */
export class NarrativeWritingStorage implements WritingStorage {
  private localFallback: WritingStorage
  private client: DraftRuntimeClient
  private resolveScope: NarrativeScopeResolver

  constructor(options: NarrativeWritingStorageOptions = {}) {
    this.localFallback = options.localFallback ?? new IndexedDbWritingStorage()
    this.client = options.client ?? narrativeOsClient
    this.resolveScope = options.resolveScope ?? resolveLegacyNarrativeScope
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => { void this.reconcilePendingDrafts() })
      if (options.reconcileOnStart !== false) void this.reconcilePendingDrafts()
    }
  }

  async getChapter(chapterId: number): Promise<StoredLocalChapterDraft | null> {
    return this.getChapterByIdentity('local-user', 'default', chapterId)
  }

  async getChapterByIdentity(
    userId: string,
    bookId: string | number,
    chapterId: number
  ): Promise<StoredLocalChapterDraft | null> {
    const localDraft = await this.localFallback.getChapterByIdentity(userId, bookId, chapterId)

    // A local dirty/conflicted draft is the author's visible Working Draft cache.
    // Never replace it with a fetched remote version before explicit reconciliation.
    if (localDraft?.dirty || localDraft?.conflict) return localDraft

    try {
      const scope = await this.resolveScope(bookId, chapterId)
      const remoteDraft = await this.client.getDraft(scope)
      if (remoteDraft) {
        const storageKey = buildChapterStorageKey(userId, bookId, chapterId)
        return {
          storageKey,
          userId,
          bookId: String(bookId),
          chapterId,
          title: remoteDraft.title || (localDraft?.title ?? ''),
          textContent: remoteDraft.content ?? (localDraft?.textContent ?? ''),
          contentJson: remoteDraft.editorDocument ?? localDraft?.contentJson ?? null,
          localVersion: remoteDraft.draftVersion,
          remoteVersion: remoteDraft.draftVersion,
          baseRemoteVersion: remoteDraft.draftVersion,
          baseTitle: remoteDraft.title,
          baseTextContent: remoteDraft.content,
          baseContentJson: remoteDraft.editorDocument ?? localDraft?.baseContentJson ?? null,
          dirty: false,
          conflict: false,
          localOnly: false,
          syncStatus: 'ACKNOWLEDGED',
          updatedAt: remoteDraft.updatedAt || Date.now(),
        }
      }
    } catch {
      // 后端离线或异常，优雅降级走本地
    }

    return localDraft
  }

  async saveChapterLocal(payload: LocalChapterDraft): Promise<StoredLocalChapterDraft> {
    // 1. 本地 IndexedDB 先落一份，防止任何网络波动丢稿
    const requestId = `draft-${payload.bookId}-${payload.chapterId}-${payload.localVersion}`
    const localSaved = await this.localFallback.saveChapterLocal({
      ...payload,
      dirty: true,
      localOnly: true,
      conflict: false,
      syncStatus: 'PENDING',
      pendingRequestId: requestId,
    })

    // 2. 尝试向 Narrative OS 权威内核同步草稿
    try {
      const scope = await this.resolveScope(payload.bookId, payload.chapterId)
      const remoteUpdated = await this.client.saveDraft(
        scope,
        payload.title,
        payload.textContent,
        payload.remoteVersion,
        payload.contentJson,
        requestId,
      )

      if (remoteUpdated) {
        const merged: StoredLocalChapterDraft = {
          ...localSaved,
          localVersion: remoteUpdated.draftVersion,
          remoteVersion: remoteUpdated.draftVersion,
          baseRemoteVersion: remoteUpdated.draftVersion,
          baseTitle: remoteUpdated.title,
          baseTextContent: remoteUpdated.content,
          baseContentJson: remoteUpdated.editorDocument ?? payload.contentJson,
          dirty: false,
          conflict: false,
          localOnly: false,
          syncStatus: 'ACKNOWLEDGED',
          pendingRequestId: undefined,
          updatedAt: remoteUpdated.updatedAt,
        }
        // 更新本地元信息；返回的版本必须与可恢复的缓存一致。
        return this.localFallback.saveChapterLocal(merged)
      }
    } catch (err: any) {
      if (err?.code === 'DRAFT_CONFLICT' || err?.message?.includes('conflict') || err?.message?.includes('STALE')) {
        console.warn('[NarrativeWritingStorage] 草稿版本冲突，标记 conflict 状态保护作者编辑')
        return {
          ...localSaved,
          conflict: true,
          dirty: true,
          syncStatus: 'CONFLICT',
          pendingRequestId: requestId,
        }
      }
      // 其他错误（如服务不可达），保持 localOnly
    }

    return {
      ...localSaved,
      localOnly: true,
      dirty: true,
      syncStatus: 'OFFLINE',
      pendingRequestId: requestId,
    }
  }

  /** Replays only pending Working Draft effects. A changed remote base remains
   * an explicit conflict; local prose is never silently applied over it. */
  async reconcilePendingDrafts(): Promise<StoredLocalChapterDraft[]> {
    const pending = await this.localFallback.listLocalChaptersForBackup()
    const results: StoredLocalChapterDraft[] = []
    for (const draft of pending.sort((a, b) => a.updatedAt - b.updatedAt)) {
      if (!draft.dirty || draft.conflict) { results.push(draft); continue }
      try {
        const scope = await this.resolveScope(draft.bookId, draft.chapterId)
        const remote = await this.client.getDraft(scope)
        if ((remote?.draftVersion ?? 0) !== draft.baseRemoteVersion) {
          results.push(await this.localFallback.saveChapterLocal({ ...draft, dirty: true, conflict: true, localOnly: false, syncStatus: 'CONFLICT' }))
          continue
        }
        const response = await this.client.saveDraft(scope, draft.title, draft.textContent, draft.baseRemoteVersion, draft.contentJson, draft.pendingRequestId ?? `draft-${draft.bookId}-${draft.chapterId}-${draft.localVersion}`)
        results.push(await this.localFallback.saveChapterLocal({ ...draft, remoteVersion: response.draftVersion, baseRemoteVersion: response.draftVersion, baseTitle: response.title, baseTextContent: response.content, baseContentJson: response.editorDocument ?? draft.contentJson, dirty: false, conflict: false, localOnly: false, syncStatus: 'ACKNOWLEDGED', pendingRequestId: undefined, updatedAt: response.updatedAt }))
      } catch { results.push(draft) }
    }
    return results
  }

  /**
   * Explicit author choice for a stale outbox item. This discards only the
   * local Working Draft cache and replaces it with the current Runtime draft;
   * it never changes Accepted Source or any other authority state.
   */
  async discardConflictAndReloadRemote(
    userId: string,
    bookId: string | number,
    chapterId: number,
  ): Promise<StoredLocalChapterDraft> {
    const local = await this.localFallback.getChapterByIdentity(userId, bookId, chapterId)
    if (!local?.conflict) throw new Error('当前章节没有需要处理的草稿冲突')
    const remote = await this.client.getDraft(await this.resolveScope(bookId, chapterId))
    if (!remote) throw new Error('Runtime 中没有可恢复的草稿')
    return this.localFallback.saveChapterLocal({
      ...local,
      title: remote.title,
      textContent: remote.content,
      contentJson: remote.editorDocument ?? null,
      remoteVersion: remote.draftVersion,
      baseRemoteVersion: remote.draftVersion,
      baseTitle: remote.title,
      baseTextContent: remote.content,
      baseContentJson: remote.editorDocument ?? null,
      dirty: false,
      conflict: false,
      localOnly: false,
      syncStatus: 'ACKNOWLEDGED',
      pendingRequestId: undefined,
      updatedAt: remote.updatedAt,
    })
  }

  async saveChapterVersion(
    payload: Omit<StoredChapterVersion, 'id' | 'createdAt'> & { createdAt?: number }
  ): Promise<void> {
    return this.localFallback.saveChapterVersion(payload)
  }

  async listLocalChaptersForBackup(userId?: string, bookId?: string | number): Promise<StoredLocalChapterDraft[]> {
    return this.localFallback.listLocalChaptersForBackup(userId, bookId)
  }

  async markChapterBackedUp(
    userId: string,
    bookId: string | number,
    chapterId: number,
    backupAt: number
  ): Promise<void> {
    return this.localFallback.markChapterBackedUp(userId, bookId, chapterId, backupAt)
  }

  async getLocalWritingSettings(): Promise<LocalWritingSettings> {
    return this.localFallback.getLocalWritingSettings()
  }

  async setLocalWritingSettings(settings: Partial<LocalWritingSettings>): Promise<LocalWritingSettings> {
    return this.localFallback.setLocalWritingSettings(settings)
  }

  async listChapterVersions(
    userId: string,
    bookId: string | number,
    chapterId: number
  ): Promise<StoredChapterVersion[]> {
    return this.localFallback.listChapterVersions(userId, bookId, chapterId)
  }

  async pruneChapterVersions(
    userId: string,
    bookId: string | number,
    chapterId: number,
    keep: number
  ): Promise<void> {
    return this.localFallback.pruneChapterVersions(userId, bookId, chapterId, keep)
  }

  async purgeBookDrafts(bookId: string | number): Promise<void> {
    return this.localFallback.purgeBookDrafts(bookId)
  }

  async listChapterWordCounts(userId: string, bookId?: string | number): Promise<ChapterWordCountRow[]> {
    return this.localFallback.listChapterWordCounts(userId, bookId)
  }

  async getBookWordCounts(userId: string): Promise<Record<string, number>> {
    return this.localFallback.getBookWordCounts(userId)
  }

  async setBookWordCount(userId: string, bookId: string | number, wordCount: number): Promise<void> {
    return this.localFallback.setBookWordCount(userId, bookId, wordCount)
  }
}
