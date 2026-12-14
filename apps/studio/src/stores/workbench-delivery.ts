import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { WikiCategory } from '@narrative-os/studio/http'
import type { ExtractedBeatCardDraft } from '@/utils/pi-content-format'

export type WorkbenchDeliveryTarget =
  | 'editor_insert_cursor'
  | 'editor_append_chapter'
  | 'editor_replace_selection'
  | 'editor_replace_chapter_and_consolidate'
  | 'beat_card_apply_draft'
  | 'wiki_create_or_append'
  | 'plan_add_beat'
  | 'wiki_thread_create'

export interface PendingWorkbenchDelivery {
  readonly id: string
  readonly target: WorkbenchDeliveryTarget
  readonly text: string
  readonly title?: string
  readonly category?: WikiCategory
  readonly projectId?: string
  readonly branchId?: string
  readonly chapterId?: string
  readonly beatCardDraft?: ExtractedBeatCardDraft
  readonly createdAt: number
}

export type PiSelectionAction = 'discuss' | 'polish' | 'expand'

export interface PendingPiSelectionPrompt {
  readonly id: string
  readonly action: PiSelectionAction
  readonly selectedText: string
  readonly chapterId?: string
  readonly chapterTitle?: string
  readonly autoSend?: boolean
  readonly createdAt: number
}

export interface PendingThreadPinRequest {
  readonly id: string
  readonly threadId: string
  readonly title: string
  readonly promptDraft?: string
  readonly createdAt: number
}

export interface PendingChapterJumpRequest {
  readonly id: string
  readonly projectId: string
  readonly branchId: string
  readonly chapterId: string
  readonly chapterOrder?: number
  readonly paragraphIndex?: number
  readonly highlightSnippet?: string
  readonly createdAt: number
}

export interface WorkbenchDeliveryUndoRecord {
  readonly id: string
  readonly description: string
  readonly projectId?: string
  readonly branchId?: string
  readonly chapterId?: string
  readonly deliveryId?: string
  readonly appliedDraftVersion?: number
  readonly postDeliveryTextHash?: string
  readonly conflictMessage?: string
  readonly undo: () => void | Promise<void>
}

export const useWorkbenchDeliveryStore = defineStore('workbench-delivery', () => {
  const pendingDeliveries = ref<PendingWorkbenchDelivery[]>([])
  const pendingPiPrompt = ref<PendingPiSelectionPrompt | null>(null)
  const pendingThreadToPin = ref<PendingThreadPinRequest | null>(null)
  const pendingChapterJump = ref<PendingChapterJumpRequest | null>(null)
  const pendingParagraphTarget = ref<{ chapterId: string; paragraphIndex?: number; highlightSnippet?: string } | null>(null)
  const lastUndo = ref<WorkbenchDeliveryUndoRecord | null>(null)
  const lastDeliveryMessage = ref('')

  const RECOVERY_STORAGE_KEY = 'nos_workbench_recovery_v1'
  interface PersistedChapterRecovery {
    pendingConsolidation?: {
      projectId: string
      branchId: string
      chapterId: string
      expectedDraftVersion?: number
      expectedContentHash?: string
    }
    restoredUndo?: {
      projectId: string
      branchId: string
      chapterId: string
      draftVersion: number
      contentHash: string
    }
  }
  const readRecoveryMap = (): Record<string, PersistedChapterRecovery> => {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RECOVERY_STORAGE_KEY) : null
      if (!raw) return {}
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, PersistedChapterRecovery>) : {}
    } catch {
      return {}
    }
  }
  const writeRecoveryMap = (map: Record<string, PersistedChapterRecovery>) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(map))
      }
    } catch {
      // ignore storage quota errors
    }
  }
  const setPendingConsolidation = (
    scopeKey: string,
    record: PersistedChapterRecovery['pendingConsolidation'] | null
  ) => {
    const map = readRecoveryMap()
    const existing = map[scopeKey] ?? {}
    if (record) {
      map[scopeKey] = { ...existing, pendingConsolidation: record }
    } else if (existing.restoredUndo) {
      map[scopeKey] = { restoredUndo: existing.restoredUndo }
    } else {
      delete map[scopeKey]
    }
    writeRecoveryMap(map)
  }
  const getPendingConsolidation = (scopeKey: string) =>
    readRecoveryMap()[scopeKey]?.pendingConsolidation ?? null
  const setRestoredUndo = (
    scopeKey: string,
    record: PersistedChapterRecovery['restoredUndo'] | null
  ) => {
    const map = readRecoveryMap()
    const existing = map[scopeKey] ?? {}
    if (record) {
      map[scopeKey] = { ...existing, restoredUndo: record }
    } else if (existing.pendingConsolidation) {
      map[scopeKey] = { pendingConsolidation: existing.pendingConsolidation }
    } else {
      delete map[scopeKey]
    }
    writeRecoveryMap(map)
  }
  const getRestoredUndo = (scopeKey: string) =>
    readRecoveryMap()[scopeKey]?.restoredUndo ?? null

  const enqueueDelivery = (input: Omit<PendingWorkbenchDelivery, 'id' | 'createdAt'>) => {
    const item: PendingWorkbenchDelivery = {
      ...input,
      id: `delivery-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
    }
    pendingDeliveries.value = [...pendingDeliveries.value, item]
    return item
  }

  const consumeDeliveriesFor = (
    targets: readonly WorkbenchDeliveryTarget[],
    filter?: {
      readonly projectId?: string
      readonly branchId?: string
      readonly chapterId?: string
      readonly ids?: readonly string[]
    }
  ): PendingWorkbenchDelivery[] => {
    const matched = pendingDeliveries.value.filter(
      (item) =>
        targets.includes(item.target) &&
        (!filter?.ids || filter.ids.includes(item.id)) &&
        (!filter?.projectId || !item.projectId || item.projectId === filter.projectId) &&
        (!filter?.branchId || !item.branchId || item.branchId === filter.branchId) &&
        (!filter?.chapterId || !item.chapterId || item.chapterId === filter.chapterId)
    )
    if (matched.length > 0) {
      const matchedIds = new Set(matched.map((m) => m.id))
      pendingDeliveries.value = pendingDeliveries.value.filter((item) => !matchedIds.has(item.id))
    }
    return matched
  }

  const registerUndo = (
    description: string,
    undo: () => void | Promise<void>,
    meta?: {
      readonly projectId?: string
      readonly branchId?: string
      readonly chapterId?: string
      readonly deliveryId?: string
      readonly appliedDraftVersion?: number
      readonly postDeliveryTextHash?: string
    }
  ) => {
    lastUndo.value = {
      id: `undo-${Date.now()}`,
      description,
      ...(meta ?? {}),
      undo,
    }
    lastDeliveryMessage.value = description
  }

  const getScopedUndo = (projectId: string, branchId: string, chapterId: string): WorkbenchDeliveryUndoRecord | null => {
    const current = lastUndo.value
    if (!current) return null
    if (
      (current.projectId && current.projectId !== projectId) ||
      (current.branchId && current.branchId !== branchId) ||
      (current.chapterId && current.chapterId !== chapterId)
    ) {
      return null
    }
    return current
  }

  const setUndoConflict = (conflictMessage: string) => {
    if (lastUndo.value) {
      lastUndo.value = { ...lastUndo.value, conflictMessage }
    }
  }

  const dismissUndo = () => {
    lastUndo.value = null
    lastDeliveryMessage.value = ''
  }

  const updateUndoDescription = (description: string) => {
    if (lastUndo.value) {
      lastUndo.value = { ...lastUndo.value, description }
      lastDeliveryMessage.value = description
    }
  }

  const triggerUndo = async (expectedScope?: { readonly projectId: string; readonly branchId: string; readonly chapterId: string }) => {
    const current = lastUndo.value
    if (!current) return
    if (
      expectedScope &&
      ((current.projectId && current.projectId !== expectedScope.projectId) ||
        (current.branchId && current.branchId !== expectedScope.branchId) ||
        (current.chapterId && current.chapterId !== expectedScope.chapterId))
    ) {
      throw new Error('[UNDO_SCOPE_MISMATCH] 当前章节与撤回记录作用域不一致，已阻止跨章覆盖。')
    }
    await current.undo()
    if (lastUndo.value?.id === current.id) {
      lastUndo.value = null
    }
    lastDeliveryMessage.value = `已撤回：${current.description}`
  }

  const clearFeedback = () => {
    lastUndo.value = null
    lastDeliveryMessage.value = ''
  }

  const sendEditorSelectionToPi = (input: Omit<PendingPiSelectionPrompt, 'id' | 'createdAt'>) => {
    pendingPiPrompt.value = {
      ...input,
      id: `pi-sel-${Date.now()}`,
      createdAt: Date.now(),
    }
  }

  const consumePiSelectionPrompt = (): PendingPiSelectionPrompt | null => {
    const next = pendingPiPrompt.value
    pendingPiPrompt.value = null
    return next
  }

  const pinThreadToPi = (input: Omit<PendingThreadPinRequest, 'id' | 'createdAt'>) => {
    pendingThreadToPin.value = {
      ...input,
      id: `pi-thread-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
    }
  }

  const consumePendingThreadPin = (): PendingThreadPinRequest | null => {
    const next = pendingThreadToPin.value
    pendingThreadToPin.value = null
    return next
  }

  const requestChapterJump = (input: Omit<PendingChapterJumpRequest, 'id' | 'createdAt'>) => {
    pendingChapterJump.value = {
      ...input,
      id: `chap-jump-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
    }
    if (input.paragraphIndex !== undefined || input.highlightSnippet) {
      pendingParagraphTarget.value = {
        chapterId: input.chapterId,
        ...(input.paragraphIndex !== undefined ? { paragraphIndex: input.paragraphIndex } : {}),
        ...(input.highlightSnippet ? { highlightSnippet: input.highlightSnippet } : {}),
      }
    }
  }

  const consumeParagraphTarget = (chapterId: string) => {
    const next = pendingParagraphTarget.value
    if (!next || next.chapterId !== chapterId) return null
    pendingParagraphTarget.value = null
    return next
  }

  const consumeChapterJump = (projectId?: string, branchId?: string): PendingChapterJumpRequest | null => {
    const next = pendingChapterJump.value
    if (!next) return null
    if (projectId && branchId && (next.projectId !== projectId || next.branchId !== branchId)) {
      return null
    }
    pendingChapterJump.value = null
    return next
  }

  return {
    pendingDeliveries,
    pendingPiPrompt,
    pendingThreadToPin,
    pendingChapterJump,
    pendingParagraphTarget,
    lastUndo,
    lastDeliveryMessage,
    setPendingConsolidation,
    getPendingConsolidation,
    setRestoredUndo,
    getRestoredUndo,
    enqueueDelivery,
    consumeDeliveriesFor,
    registerUndo,
    getScopedUndo,
    setUndoConflict,
    dismissUndo,
    updateUndoDescription,
    triggerUndo,
    clearFeedback,
    sendEditorSelectionToPi,
    consumePiSelectionPrompt,
    pinThreadToPi,
    consumePendingThreadPin,
    requestChapterJump,
    consumeParagraphTarget,
    consumeChapterJump,
  }
})
