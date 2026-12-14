import { describe, expect, it } from 'vitest'
import { NarrativeWritingStorage } from '../../../apps/studio/src/storage/narrative-writing-storage.ts'
import type { LocalChapterDraft, StoredLocalChapterDraft, WritingStorage } from '../../../apps/studio/src/storage/writing-storage.ts'

class MemoryDraftCache {
  readonly records = new Map<string, StoredLocalChapterDraft>()

  private key(userId: string, bookId: string | number, chapterId: number) {
    return `${userId}:${bookId}:${chapterId}`
  }

  async getChapterByIdentity(userId: string, bookId: string | number, chapterId: number) {
    return this.records.get(this.key(userId, bookId, chapterId)) ?? null
  }

  async saveChapterLocal(payload: LocalChapterDraft) {
    const key = this.key(payload.userId, payload.bookId, payload.chapterId)
    const current = this.records.get(key)
    const record: StoredLocalChapterDraft = {
      ...payload,
      bookId: String(payload.bookId),
      storageKey: key,
      localVersion: (current?.localVersion ?? 0) + 1,
      updatedAt: payload.updatedAt || Date.now(),
    }
    this.records.set(key, record)
    return record
  }

  async listLocalChaptersForBackup() { return [...this.records.values()] }
}

const draft = (text: string, baseRemoteVersion = 0): LocalChapterDraft => ({
  userId: 'author', bookId: 'book', chapterId: 1, title: 'Chapter', textContent: text,
  contentJson: { type: 'doc' }, localVersion: 0, remoteVersion: baseRemoteVersion,
  baseRemoteVersion, baseTitle: 'Chapter', baseTextContent: '', baseContentJson: null,
  dirty: true, conflict: false, localOnly: false, updatedAt: 100,
})

const asStorage = (cache: MemoryDraftCache) => cache as unknown as WritingStorage
const scope = async () => ({ projectId: 'project', branchId: 'main', chapterId: 'chapter' })

describe('W4-L04 offline Working Draft reconciliation', () => {
  it('preserves an offline draft through a Studio restart, then syncs it against its current base', async () => {
    const cache = new MemoryDraftCache()
    let online = false
    const remote = { draftVersion: 0, title: '', content: '', updatedAt: 1 }
    const client = {
      getDraft: async () => online ? { ...remote } : Promise.reject(new Error('offline')),
      saveDraft: async (_scope: unknown, title: string, content: string, expected: number) => {
        if (!online) throw new Error('offline')
        if (expected !== remote.draftVersion) throw Object.assign(new Error('STALE'), { code: 'DRAFT_CONFLICT' })
        remote.draftVersion += 1; remote.title = title; remote.content = content; remote.updatedAt += 1
        return { ...remote }
      },
    }
    const firstStudio = new NarrativeWritingStorage({ localFallback: asStorage(cache), client: client as any, resolveScope: scope, reconcileOnStart: false })
    const offline = await firstStudio.saveChapterLocal(draft('local prose'))
    expect(offline.syncStatus).toBe('OFFLINE')
    expect(offline.pendingRequestId).toBeTruthy()

    // A fresh storage instance models a Studio restart. It must show the cache,
    // not silently replace it with a remote snapshot.
    const restartedStudio = new NarrativeWritingStorage({ localFallback: asStorage(cache), client: client as any, resolveScope: scope, reconcileOnStart: false })
    expect((await restartedStudio.getChapterByIdentity('author', 'book', 1))?.textContent).toBe('local prose')

    online = true
    const [synced] = await restartedStudio.reconcilePendingDrafts()
    expect(synced?.syncStatus).toBe('ACKNOWLEDGED')
    expect(synced?.dirty).toBe(false)
    expect(remote.content).toBe('local prose')
  })

  it('marks a stale outbox entry conflicted and never last-write-wins over Runtime', async () => {
    const cache = new MemoryDraftCache()
    const remote = { draftVersion: 2, title: 'Remote', content: 'authoritative prose', updatedAt: 2 }
    await cache.saveChapterLocal({ ...draft('offline prose', 1), localOnly: true, syncStatus: 'OFFLINE', pendingRequestId: 'outbox-1' })
    const client = {
      getDraft: async () => ({ ...remote }),
      saveDraft: async () => { throw new Error('must not save stale content') },
    }
    const storage = new NarrativeWritingStorage({ localFallback: asStorage(cache), client: client as any, resolveScope: scope, reconcileOnStart: false })
    const [result] = await storage.reconcilePendingDrafts()
    expect(result?.syncStatus).toBe('CONFLICT')
    expect(result?.conflict).toBe(true)
    expect(remote.content).toBe('authoritative prose')
  })

  it('replaces a conflicted cache only after the author explicitly chooses Runtime recovery', async () => {
    const cache = new MemoryDraftCache()
    await cache.saveChapterLocal({ ...draft('local conflict', 1), conflict: true, syncStatus: 'CONFLICT' })
    const remote = { draftVersion: 2, title: 'Runtime chapter', content: 'runtime prose', updatedAt: 2 }
    const client = { getDraft: async () => ({ ...remote }), saveDraft: async () => ({ ...remote }) }
    const storage = new NarrativeWritingStorage({ localFallback: asStorage(cache), client: client as any, resolveScope: scope, reconcileOnStart: false })

    await expect(storage.getChapterByIdentity('author', 'book', 1)).resolves.toMatchObject({ textContent: 'local conflict', conflict: true })
    const recovered = await storage.discardConflictAndReloadRemote('author', 'book', 1)
    expect(recovered).toMatchObject({ textContent: 'runtime prose', remoteVersion: 2, dirty: false, conflict: false, syncStatus: 'ACKNOWLEDGED' })
  })
})
