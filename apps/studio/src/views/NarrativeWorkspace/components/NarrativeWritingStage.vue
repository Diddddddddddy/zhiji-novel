<template>
  <section class="writing-stage">
    <!-- 规划章节预览卡片（尚未开写） -->
    <div v-if="!chapter && plannedContract" class="planned-chapter-hero">
      <div class="hero-badge">
        <i class="fa-solid fa-compass-drafting text-accent"></i>
        <span>大纲已规划 · 尚未动笔</span>
      </div>
      <h2 class="hero-title">第 {{ plannedContract.chapterNumber }} 章：{{ (plannedContract as any).title || plannedContract.chapterGoal || '未命名章节' }}</h2>
      <p v-if="plannedContract.chapterGoal" class="hero-goal">
        <strong>本章核心目标：</strong>{{ plannedContract.chapterGoal }}
      </p>
      <button
        type="button"
        class="ink-btn ink-btn-primary start-draft-btn"
        @click="emit('startDrafting', plannedContract)"
      >
        <i class="fa-solid fa-feather-pointed"></i> 开始动笔写这一章
      </button>
    </div>

    <!-- 未选择任何章节 -->
    <div v-else-if="!chapter" class="empty-state">
      <i class="fa-solid fa-book-open"></i>
      <h3>从左侧目录选择一章，或点击「新章」开始创作</h3>
    </div>

    <!-- 极简写作主区：正文上方仅保留 1 层清爽工具栏（加全局顶部栏共 ≤2 层） -->
    <template v-else>
      <div class="writing-top-bar">
        <div class="top-bar-left">
          <button
            v-if="!focusLayout.focusMode"
            type="button"
            class="icon-pill-btn"
            :title="focusLayout.chapterSidebarCollapsed ? '展开章节目录' : '收起章节目录'"
            @click="focusLayout.toggleChapterSidebar()"
          >
            <i class="fa-solid" :class="focusLayout.chapterSidebarCollapsed ? 'fa-angles-right' : 'fa-angles-left'"></i>
          </button>

          <select
            v-if="(focusLayout.focusMode || focusLayout.chapterSidebarCollapsed) && navigatorItems && navigatorItems.length > 0"
            class="quick-chapter-select"
            :value="chapter.chapterId"
            @change="onQuickSelect"
          >
            <option
              v-for="item in navigatorItems"
              :key="item.chapterRecordId ?? item.planContractId ?? item.chapterNumber"
              :value="item.chapterRecordId ?? ''"
              :disabled="!item.chapterRecordId"
            >
              {{ item.volumeTitle }} / {{ item.title }}
            </option>
          </select>

          <span class="volume-badge" :title="volumeTitle || '默认第一卷'">{{ volumeTitle || '默认第一卷' }}</span>
          <span class="sep-slash">/</span>
          <input
            v-model="draftTitle"
            class="inline-title-input"
            placeholder="输入章节标题…"
            @input="handleDraftEdited"
          />
          <span class="save-state-pill" :class="saveIndicatorClass">
            {{ saveIndicatorLabel }} · {{ plainCharCount.toLocaleString() }} 字
          </span>
        </div>

        <div class="top-bar-actions">
          <button
            v-if="isDirty"
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            :disabled="saving || !runtimeReady"
            @click="saveDraft"
          >
            <i class="fa-solid fa-floppy-disk"></i>
            {{ saving ? '保存中…' : '立即保存' }}
          </button>

          <button
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            :class="{ active: showOutlineDrawer }"
            title="展开或收起本章大纲与前情状态"
            @click="showOutlineDrawer = !showOutlineDrawer"
          >
            <i class="fa-solid fa-list-check"></i>
            <span>本章大纲</span>
          </button>

          <button
            type="button"
            class="ink-btn ink-btn-primary ink-btn-sm"
            :disabled="!runtimeReady"
            title="秒级硬伤体检、主编冷读、一键顺稿并确认定稿"
            @click="openWrapUpDrawer"
          >
            <i class="fa-solid fa-circle-check"></i>
            <span>检查并收尾</span>
          </button>

          <button
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :class="{ active: piStore.dockVisible }"
            @click="piStore.toggleDock()"
          >
            <i class="fa-solid fa-wand-magic-sparkles"></i>
            <span>AI 助手</span>
          </button>

          <button
            v-if="appConfig.developerMode"
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            :class="{ active: showAuditPanel }"
            title="开发者：查看底层语义审计面板"
            @click="showAuditPanel = !showAuditPanel"
          >
            <i class="fa-solid fa-bug"></i>
          </button>
        </div>
      </div>

      <!-- 撤回条 / 错误条（仅存在时渲染，默认 0 高度） -->
      <div v-if="activeChapterUndo || error" class="transient-bar">
        <span v-if="error" class="error-inline" role="alert">
          <i class="fa-solid fa-circle-exclamation"></i> {{ error }}
          <button
            v-if="pendingConsolidationRetry"
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            @click="retryPendingConsolidation"
          >
            重试更新记忆
          </button>
        </span>
        <div v-if="activeChapterUndo" class="undo-inline">
          <span>{{ activeChapterUndo.description }}</span>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="handleUndoDelivery">
            <i class="fa-solid fa-rotate-left"></i> 撤回
          </button>
          <button
            v-if="activeChapterUndo.conflictMessage"
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            @click="deliveryStore.dismissUndo()"
          >
            关闭提示
          </button>
        </div>
      </div>

      <!-- 按需展开的「本章大纲」合并抽屉（收纳章目标 + 前情沙盘 + 细纲卡） -->
      <div v-if="showOutlineDrawer" class="outline-drawer-box">
        <div v-if="chapterContract?.chapterGoal" class="contract-goal-strip">
          <strong>全书大纲目标：</strong>{{ chapterContract.chapterGoal }}
        </div>
        <LiveStateHudBar
          :project-branch="projectBranch"
          :chapter-id="chapter.chapterId"
          :chapter-order="chapter.narrativeOrder"
          :live-state="enteringLiveState"
          :active-open-loop-items="enteringOpenLoopItems"
          :previous-chapter-provenance="previousChapterProvenance"
        />
        <ChapterBeatCardPanel
          :project-branch="projectBranch"
          :chapter-id="chapter.chapterId"
          :chapter-order="chapter.narrativeOrder"
          :entering-open-loop-items="enteringOpenLoopItems"
          :current-draft-content="draftContent"
          :current-draft-version="draftVersion"
          :ensure-draft-saved="ensureDraftSaved"
        />
      </div>

      <!-- 开发者模式修订号条（普通作者完全隐藏） -->
      <div v-if="appConfig.developerMode && !focusLayout.focusMode" class="revision-strip">
        <span class="rev-pill">草稿 v{{ draftVersion }}</span>
        <span class="rev-pill">Source {{ shortId(revisionVector?.sourceRevisionId) }}</span>
        <span class="rev-pill">Design {{ shortId(revisionVector?.designRevisionId) }}</span>
        <span class="rev-pill">Plan {{ shortId(revisionVector?.planRevisionId) }}</span>
        <span class="rev-pill">Canon {{ shortId(revisionVector?.canonRevisionId) }}</span>
        <router-link v-if="submitted" :to="reviewInboxPath" class="review-link-btn">
          前往审阅收件箱
        </router-link>
      </div>

      <!-- 纯净正文编辑区 -->
      <WritingEditorCore
        ref="editorRef"
        v-model="draftContent"
        :editor-document="draftEditorDocument && typeof draftEditorDocument === 'object' ? draftEditorDocument : undefined"
        @update:model-value="handleDraftEdited"
        placeholder="在这里安心写作，系统会自动保存草稿；写完后点击右上角「检查并收尾」即可体检定稿。"
      />

      <!-- 开发者模式底层语义审计面板 -->
      <ChapterAuditPanel
        v-if="appConfig.developerMode && showAuditPanel"
        ref="auditPanelRef"
        :project-branch="projectBranch"
        :chapter="chapter"
        :revision-vector="revisionVector"
        :draft-version="draftVersion"
        :draft-content="draftContent"
        @evidence-selected="focusEvidence"
      />

      <!-- 统一单章闭环抽屉：「检查并收尾」 -->
      <ChapterWrapUpDrawer
        :visible="showWrapUpDrawer"
        :project-branch="projectBranch"
        :chapter-id="chapter.chapterId"
        :chapter-order="chapter.narrativeOrder"
        :chapter-title="draftTitle || chapter.title"
        :draft-content="draftContent"
        :ensure-saved-and-consolidated="ensureSavedAndConsolidated"
        :finalize-chapter="finalizeChapter"
        @close="showWrapUpDrawer = false"
        @updated="loadChapterDigestStatus"
        @adopt-edited-text="handleAdoptEditedText"
      />

      <!-- 整章入稿差异预览确认框 -->
      <el-dialog
        v-model="replacePreview.visible"
        title="确认写入本章正文"
        width="680px"
        :close-on-click-modal="false"
        @close="resolveReplacePreview(false)"
      >
        <div class="replace-preview-body" style="display: flex; flex-direction: column; gap: 12px;">
          <div style="font-size: 13px; color: var(--nos-text-secondary);">
            目标章节：<strong>第{{ replacePreview.chapterOrder }}章 {{ replacePreview.chapterTitle }}</strong>
            · {{ replacePreview.oldCharCount }} 字 → <strong>{{ replacePreview.newCharCount }} 字</strong>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
            <div style="border: 1px solid var(--nos-border); border-radius: 6px; padding: 8px; max-height: 220px; overflow: auto;">
              <div style="font-size: 12px; font-weight: 600; margin-bottom: 4px;">当前正文</div>
              <pre style="white-space: pre-wrap; margin: 0; font-size: 12px;">{{ replacePreview.oldPreview }}</pre>
            </div>
            <div style="border: 1px solid var(--nos-border); border-radius: 6px; padding: 8px; max-height: 220px; overflow: auto;">
              <div style="font-size: 12px; font-weight: 600; margin-bottom: 4px;">即将写入的新正文</div>
              <pre style="white-space: pre-wrap; margin: 0; font-size: 12px;">{{ replacePreview.newPreview }}</pre>
            </div>
          </div>
        </div>
        <template #footer>
          <button type="button" class="ink-btn ink-btn-ghost" @click="resolveReplacePreview(false)">取消</button>
          <button type="button" class="ink-btn ink-btn-primary" @click="resolveReplacePreview(true)">确认写入并更新记忆</button>
        </template>
      </el-dialog>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { computeWorkingTextHash, narrativeOsClient, useNarrativeStatus } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { useFocusLayoutStore } from '@/stores/focus-layout'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useAppConfigStore } from '@/stores/app-config'
import { clonePlain, useWorkingContextBridge } from '@/composables/useWorkingContextBridge'
import WritingEditorCore from '@/components/editor/WritingEditorCore.vue'
import ChapterAuditPanel from './ChapterAuditPanel.vue'
import LiveStateHudBar from './LiveStateHudBar.vue'
import ChapterBeatCardPanel from './ChapterBeatCardPanel.vue'
import ChapterWrapUpDrawer from './ChapterWrapUpDrawer.vue'
import { bindChapterAuditForSourceSubmission } from '@narrative-os/studio/http'
import type {
  ChapterContract,
  ChapterOpenLoopItem,
  ChapterRecord,
  LiveNarrativeStateSnapshot,
  ProjectBranch,
  RevisionVector,
  StoryLedgerChapterSummary
} from '@narrative-os/studio/http'

const props = defineProps<{
  projectBranch: ProjectBranch
  chapter: ChapterRecord | null
  volumeTitle?: string
  chapterStatus?: 'DRAFTING' | 'SOURCE_SUBMITTED' | 'SOURCE_ACCEPTED' | 'CANONIZED'
  plannedContract?: ChapterContract | null
  chapterContract: ChapterContract | null
  revisionVector: RevisionVector | null
  navigatorItems?: readonly {
    chapterNumber: number
    title: string
    volumeTitle: string
    chapterRecordId?: string
    planContractId?: string
  }[]
}>()

const emit = defineEmits<{
  (e: 'revisionUpdated'): void
  (e: 'startDrafting', contract: ChapterContract): void
  (e: 'selectChapterId', chapterId: string): void
  (e: 'createChapter'): void
}>()

const workingContextStore = useWorkingContextStore()
const deliveryStore = useWorkbenchDeliveryStore()
const focusLayout = useFocusLayoutStore()
const piStore = usePiWorkbenchStore()
const appConfig = useAppConfigStore()
const workingContextBridge = useWorkingContextBridge()

const showOutlineDrawer = ref(false)
const showWrapUpDrawer = ref(false)
const consolidating = ref(false)
const chapterDigestSummary = ref<StoryLedgerChapterSummary | null>(null)
const previousChapterProvenance = ref<{
  chapterOrder: number
  title: string
  authorityTier: 'DRAFT' | 'CANON'
  contentHash?: string
} | null>(null)
const enteringLiveState = ref<LiveNarrativeStateSnapshot | null>(null)
const enteringOpenLoopItems = ref<readonly ChapterOpenLoopItem[]>([])

const onQuickSelect = (event: Event) => {
  const id = (event.target as HTMLSelectElement).value
  if (id) emit('selectChapterId', id)
}

const scrollToPendingParagraph = async () => {
  if (!props.chapter) return
  const target = deliveryStore.consumeParagraphTarget(props.chapter.chapterId)
  if (!target) return
  await nextTick()
  setTimeout(() => {
    const rootEl = (editorRef.value as any)?.$el as HTMLElement | undefined
    if (!rootEl) return
    const paras = Array.from(rootEl.querySelectorAll('.ProseMirror p'))
      .filter((p) => (p.textContent ?? '').trim().length > 0)
    let matched: Element | undefined
    if (target.paragraphIndex !== undefined && target.paragraphIndex >= 1 && target.paragraphIndex <= paras.length) {
      matched = paras[target.paragraphIndex - 1]
    }
    if (!matched && target.highlightSnippet) {
      const needle = target.highlightSnippet.trim().slice(0, 18)
      if (needle) {
        matched = paras.find((p) => (p.textContent ?? '').includes(needle))
      }
    }
    if (matched) {
      matched.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, 180)
}

let ledgerLoadSeq = 0
const loadChapterDigestStatus = async () => {
  const reqId = ++ledgerLoadSeq
  if (!props.chapter || !runtimeReady.value) {
    chapterDigestSummary.value = null
    previousChapterProvenance.value = null
    enteringLiveState.value = null
    enteringOpenLoopItems.value = []
    return
  }
  const targetChapterId = props.chapter.chapterId
  const targetOrder = props.chapter.narrativeOrder
  chapterDigestSummary.value = null
  previousChapterProvenance.value = null
  enteringLiveState.value = null
  enteringOpenLoopItems.value = []
  try {
    const ledger = await narrativeOsClient.getStoryProgressLedger(props.projectBranch, {
      boundaryChapterId: targetChapterId,
      includeDraftOverlay: true
    })
    if (reqId !== ledgerLoadSeq || props.chapter?.chapterId !== targetChapterId) return
    chapterDigestSummary.value = ledger.currentChapter
    const scopeKey = makeScopeKey(props.projectBranch, targetChapterId)
    const persistedPending = deliveryStore.getPendingConsolidation(scopeKey)
    const persistedUndo = deliveryStore.getRestoredUndo(scopeKey)
    const currentHash = draftContent.value.trim() ? computeWorkingTextHash(draftContent.value) : ''
    if (
      persistedPending &&
      persistedPending.expectedDraftVersion === draftVersion.value &&
      (!persistedPending.expectedContentHash || persistedPending.expectedContentHash === currentHash)
    ) {
      pendingConsolidationRetry.value = {
        scope: { ...props.projectBranch },
        chapterId: targetChapterId,
        expectedDraftVersion: persistedPending.expectedDraftVersion,
        ...(persistedPending.expectedContentHash ? { expectedContentHash: persistedPending.expectedContentHash } : {})
      }
    } else if (ledger.currentChapter?.isStale && draftVersion.value > 0 && currentHash) {
      pendingConsolidationRetry.value = {
        scope: { ...props.projectBranch },
        chapterId: targetChapterId,
        expectedDraftVersion: draftVersion.value,
        expectedContentHash: currentHash
      }
    } else {
      if (persistedPending) {
        deliveryStore.setPendingConsolidation(scopeKey, null)
      }
      pendingConsolidationRetry.value = null
    }
    if (
      persistedUndo &&
      persistedUndo.draftVersion === draftVersion.value &&
      persistedUndo.contentHash === currentHash &&
      !activeChapterUndo.value
    ) {
      const frozenBranch: ProjectBranch = { ...props.projectBranch }
      deliveryStore.registerUndo('整章已恢复，点击重试更新记忆', async () => {
        if (!isCurrentScope(frozenBranch, targetChapterId) || loadedDraftScopeKey.value !== scopeKey) {
          throw new Error('当前已切换章节，请切回原章节后再撤回。')
        }
        await narrativeOsClient.consolidateChapterDraft(frozenBranch, targetChapterId, {
          expectedDraftVersion: persistedUndo.draftVersion,
          expectedContentHash: persistedUndo.contentHash
        })
        deliveryStore.setRestoredUndo(scopeKey, null)
        deliveryStore.setPendingConsolidation(scopeKey, null)
        pendingConsolidationRetry.value = null
        if (isCurrentScope(frozenBranch, targetChapterId)) {
          await loadChapterDigestStatus()
        }
      }, {
        projectId: frozenBranch.projectId,
        branchId: frozenBranch.branchId,
        chapterId: targetChapterId,
        appliedDraftVersion: persistedUndo.draftVersion,
        postDeliveryTextHash: persistedUndo.contentHash
      })
    }
    const prev = targetOrder > 1
      ? ledger.allChapters.find((c) => c.chapterOrder === targetOrder - 1)
      : undefined
    previousChapterProvenance.value = prev
      ? {
          chapterOrder: prev.chapterOrder,
          title: prev.title,
          authorityTier: prev.authorityTier,
          ...(prev.contentHash ? { contentHash: prev.contentHash } : {})
        }
      : null
    enteringLiveState.value = ledger.liveState ?? null
    enteringOpenLoopItems.value = ledger.activeOpenLoopItems ?? []
    void scrollToPendingParagraph()
  } catch (cause: any) {
    if (reqId !== ledgerLoadSeq || props.chapter?.chapterId !== targetChapterId) return
    error.value = cause?.message || '读取本章前情状态失败'
  }
}

const makeScopeKey = (pb: ProjectBranch, chapterId: string) => `${pb.projectId}:${pb.branchId}:${chapterId}`
const isCurrentScope = (pb: ProjectBranch, chapterId: string) =>
  props.projectBranch.projectId === pb.projectId &&
  props.projectBranch.branchId === pb.branchId &&
  props.chapter?.chapterId === chapterId

const ensureDraftSaved = async () => {
  if (!props.chapter) return
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer)
    autoSaveTimer = null
  }
  await saveDraftInternal()
}

const ensureSavedAndConsolidated = async () => {
  if (!props.chapter) return
  const saved = await saveDraftInternal()
  if (!saved) return
  await narrativeOsClient.consolidateChapterDraft(saved.projectBranch, saved.chapterId, {
    expectedDraftVersion: saved.draftVersion,
    expectedContentHash: saved.contentHash
  })
  if (isCurrentScope(saved.projectBranch, saved.chapterId)) {
    await loadChapterDigestStatus()
  }
}

const openWrapUpDrawer = async () => {
  if (!props.chapter) return
  if (isDirty.value) {
    await saveDraft()
  }
  showWrapUpDrawer.value = true
}

/** Unified Confirm Finalize flow: save draft -> submit -> accept/compile -> lock CANON digest (or gracefully consolidate draft). */
const finalizeChapter = async () => {
  if (!props.chapter) return
  const frozenScope = { ...props.projectBranch, chapterId: props.chapter.chapterId }
  const saved = await saveDraftInternal()
  if (!saved) return

  const currentDoc = editorRef.value?.getEditorDocument() ?? draftEditorDocument.value
  draftEditorDocument.value = currentDoc
  const beforeSubmitSnap = await workingContextBridge.flushPublish()
  const latestAudit = await narrativeOsClient.getLatestChapterAudit(frozenScope, frozenScope.chapterId, 'FULL').catch(() => null)
  const analysisBinding = bindChapterAuditForSourceSubmission(latestAudit, beforeSubmitSnap, frozenScope, draftContent.value)

  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(draftContent.value))
  const expectedContentHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')

  const submittedRevision = await narrativeOsClient.submitSource(
    frozenScope,
    analysisBinding ?? undefined,
    {
      expectedDraftVersion: saved.draftVersion,
      expectedContentHash
    }
  )

  let canonLocked = false
  try {
    await narrativeOsClient.acceptAndCompile(frozenScope, submittedRevision.id, true, analysisBinding ?? undefined)
    await narrativeOsClient.lockChapterCanonDigest(props.projectBranch, props.chapter.chapterId)
    canonLocked = true
  } catch {
    // If review gate holds compilation or runtime defers acceptance, still update draft memory silently
    await narrativeOsClient.consolidateChapterDraft(saved.projectBranch, saved.chapterId, {
      expectedDraftVersion: saved.draftVersion,
      expectedContentHash: saved.contentHash
    }).catch(() => undefined)
  }

  if (isCurrentScope(props.projectBranch, frozenScope.chapterId)) {
    submitted.value = !canonLocked
    emit('revisionUpdated')
    await loadChapterDigestStatus()
  }
}

const handleAdoptEditedText = (editedText: string) => {
  if (!props.chapter || !editorRef.value) return
  const prevText = draftContent.value
  const prevDoc = editorRef.value.getEditorDocument()
  const frozenBranch = { ...props.projectBranch }
  const targetChapterId = props.chapter.chapterId
  editorRef.value.restoreSnapshot(editedText, undefined)
  draftContent.value = editedText
  draftEditorDocument.value = undefined
  isDirty.value = true
  deliveryStore.registerUndo('一键顺稿精修', () => {
    if (!isCurrentScope(frozenBranch, targetChapterId) || !editorRef.value) return
    editorRef.value.restoreSnapshot(prevText, prevDoc)
    draftContent.value = prevText
    draftEditorDocument.value = prevDoc
    isDirty.value = true
    void saveDraft()
  }, {
    projectId: frozenBranch.projectId,
    branchId: frozenBranch.branchId,
    chapterId: targetChapterId,
  })
  void saveDraft()
}

const saveDraftInternal = async (): Promise<{
  readonly projectBranch: ProjectBranch
  readonly chapterId: string
  readonly draftVersion: number
  readonly contentHash: string
} | null> => {
  if (!props.chapter) return null
  const frozenBranch: ProjectBranch = { ...props.projectBranch }
  const frozenChapterId = props.chapter.chapterId
  const frozenScope = { ...frozenBranch, chapterId: frozenChapterId }
  const latestDoc = editorRef.value?.getEditorDocument() ?? draftEditorDocument.value
  const saved = await narrativeOsClient.saveDraft(
    frozenScope,
    draftTitle.value,
    draftContent.value,
    draftVersion.value,
    latestDoc === undefined ? undefined : clonePlain(latestDoc)
  )
  if (isCurrentScope(frozenBranch, frozenChapterId)) {
    draftVersion.value = saved.draftVersion
    draftEditorDocument.value = latestDoc
    isDirty.value = false
    lastSavedAt.value = Date.now()
  }
  return {
    projectBranch: frozenBranch,
    chapterId: frozenChapterId,
    draftVersion: saved.draftVersion,
    contentHash: computeWorkingTextHash(saved.content)
  }
}

const pendingConsolidationRetry = ref<{
  scope: ProjectBranch
  chapterId: string
  expectedDraftVersion?: number
  expectedContentHash?: string
} | null>(null)
const replacePreview = reactive({
  visible: false,
  chapterOrder: 1,
  chapterTitle: '',
  baseDraftVersion: 0,
  oldCharCount: 0,
  newCharCount: 0,
  oldPreview: '',
  newPreview: '',
})
let replacePreviewResolver: ((confirmed: boolean) => void) | null = null

const openReplacePreview = (params: {
  chapterOrder: number
  chapterTitle: string
  baseDraftVersion: number
  oldText: string
  newText: string
}): Promise<boolean> => {
  replacePreview.chapterOrder = params.chapterOrder
  replacePreview.chapterTitle = params.chapterTitle
  replacePreview.baseDraftVersion = params.baseDraftVersion
  replacePreview.oldCharCount = params.oldText.replace(/\s+/g, '').length
  replacePreview.newCharCount = params.newText.replace(/\s+/g, '').length
  replacePreview.oldPreview = params.oldText.slice(0, 600) || '（当前为空）'
  replacePreview.newPreview = params.newText.slice(0, 600)
  replacePreview.visible = true
  return new Promise((resolve) => {
    replacePreviewResolver = resolve
  })
}

const resolveReplacePreview = (confirmed: boolean) => {
  replacePreview.visible = false
  if (replacePreviewResolver) {
    const fn = replacePreviewResolver
    replacePreviewResolver = null
    fn(confirmed)
  }
}

const retryPendingConsolidation = async () => {
  const pending = pendingConsolidationRetry.value
  if (!pending || consolidating.value) return
  consolidating.value = true
  error.value = ''
  const scopeKey = makeScopeKey(pending.scope, pending.chapterId)
  try {
    await narrativeOsClient.consolidateChapterDraft(pending.scope, pending.chapterId, {
      ...(pending.expectedDraftVersion !== undefined ? { expectedDraftVersion: pending.expectedDraftVersion } : {}),
      ...(pending.expectedContentHash !== undefined ? { expectedContentHash: pending.expectedContentHash } : {})
    })
    pendingConsolidationRetry.value = null
    deliveryStore.setPendingConsolidation(scopeKey, null)
    deliveryStore.setRestoredUndo(scopeKey, null)
    if (isCurrentScope(pending.scope, pending.chapterId)) {
      await loadChapterDigestStatus()
    }
  } catch (cause: any) {
    const msg = cause?.message || '更新记忆失败'
    if (msg.includes('STALE_CONSOLIDATION') && isCurrentScope(pending.scope, pending.chapterId)) {
      await loadDraft()
    }
    error.value = msg
  } finally {
    consolidating.value = false
  }
}

const activeChapterUndo = computed(() =>
  props.chapter
    ? deliveryStore.getScopedUndo(props.projectBranch.projectId, props.projectBranch.branchId, props.chapter.chapterId)
    : null
)

const handleUndoDelivery = async () => {
  error.value = ''
  if (!props.chapter) return
  try {
    await deliveryStore.triggerUndo({
      projectId: props.projectBranch.projectId,
      branchId: props.projectBranch.branchId,
      chapterId: props.chapter.chapterId,
    })
  } catch (cause: any) {
    error.value = cause?.message || '撤回失败，请核对当前正文'
  }
}

const editorRef = ref<InstanceType<typeof WritingEditorCore> | null>(null)
const loadedDraftScopeKey = ref<string | null>(null)

watch(
  () => [
    props.chapter?.chapterId,
    deliveryStore.pendingDeliveries.length,
    Boolean(editorRef.value),
    loadedDraftScopeKey.value
  ] as const,
  async () => {
    if (!props.chapter || !editorRef.value) return
    const targetProjectId = props.projectBranch.projectId
    const targetBranchId = props.projectBranch.branchId
    const targetChapterId = props.chapter.chapterId
    const expectedScopeKey = makeScopeKey({ projectId: targetProjectId, branchId: targetBranchId }, targetChapterId)
    if (loadedDraftScopeKey.value !== expectedScopeKey) return

    const matching = deliveryStore.pendingDeliveries.filter(
      (item) =>
        [
          'editor_insert_cursor',
          'editor_append_chapter',
          'editor_replace_selection',
          'editor_replace_chapter_and_consolidate'
        ].includes(item.target) &&
        (!item.projectId || item.projectId === targetProjectId) &&
        (!item.branchId || item.branchId === targetBranchId) &&
        (!item.chapterId || item.chapterId === targetChapterId)
    )
    if (matching.length === 0) return

    for (const candidate of matching) {
      if (!editorRef.value || !props.chapter || loadedDraftScopeKey.value !== expectedScopeKey) break
      const [item] = deliveryStore.consumeDeliveriesFor(
        [
          'editor_insert_cursor',
          'editor_append_chapter',
          'editor_replace_selection',
          'editor_replace_chapter_and_consolidate'
        ],
        {
          projectId: targetProjectId,
          branchId: targetBranchId,
          chapterId: targetChapterId,
          ids: [candidate.id]
        }
      )
      if (!item) continue
      if (item.target === 'editor_replace_chapter_and_consolidate') {
        const frozenBranch: ProjectBranch = { projectId: targetProjectId, branchId: targetBranchId }
        const frozenScope = { ...frozenBranch, chapterId: targetChapterId }
        const baseDraftVersion = draftVersion.value
        const prevText = draftContent.value
        const prevTitle = draftTitle.value
        const baseContentHash = computeWorkingTextHash(prevText)
        const prevDoc = editorRef.value.getEditorDocument()

        const confirmed = await openReplacePreview({
          chapterOrder: props.chapter.narrativeOrder,
          chapterTitle: prevTitle,
          baseDraftVersion,
          oldText: prevText,
          newText: item.text,
        })
        if (!confirmed) continue

        if (!isCurrentScope(frozenBranch, targetChapterId)) {
          error.value = '预览确认期间章节已切换，已取消写入。'
          continue
        }
        if (draftVersion.value !== baseDraftVersion || computeWorkingTextHash(draftContent.value) !== baseContentHash) {
          error.value = '预览期间正文已有新修改，已取消覆盖以保护现有内容。'
          continue
        }

        consolidating.value = true
        error.value = ''
        pendingConsolidationRetry.value = null
        try {
          const saved = await narrativeOsClient.saveDraft(
            frozenScope,
            prevTitle,
            item.text,
            baseDraftVersion,
            undefined
          )
          const operationProducedVersion = saved.draftVersion
          const operationProducedHash = computeWorkingTextHash(saved.content)
          deliveryStore.setPendingConsolidation(expectedScopeKey, {
            projectId: targetProjectId,
            branchId: targetBranchId,
            chapterId: targetChapterId,
            expectedDraftVersion: operationProducedVersion,
            expectedContentHash: operationProducedHash
          })
          if (isCurrentScope(frozenBranch, targetChapterId)) {
            editorRef.value?.restoreSnapshot(item.text, undefined)
            draftContent.value = item.text
            draftEditorDocument.value = undefined
            draftVersion.value = operationProducedVersion
            isDirty.value = false
            lastSavedAt.value = Date.now()
          }

          let restoredState: { draftVersion: number; contentHash: string } | null = null
          deliveryStore.registerUndo('整章写入并更新记忆', async () => {
            if (!isCurrentScope(frozenBranch, targetChapterId) || loadedDraftScopeKey.value !== expectedScopeKey) {
              throw new Error('请切回原章节后再撤回。')
            }
            try {
              if (!restoredState) {
                const restored = await narrativeOsClient.saveDraft(
                  frozenScope,
                  prevTitle,
                  prevText,
                  operationProducedVersion,
                  prevDoc === undefined ? undefined : clonePlain(prevDoc)
                )
                restoredState = {
                  draftVersion: restored.draftVersion,
                  contentHash: computeWorkingTextHash(prevText)
                }
                deliveryStore.setRestoredUndo(expectedScopeKey, {
                  projectId: targetProjectId,
                  branchId: targetBranchId,
                  chapterId: targetChapterId,
                  draftVersion: restoredState.draftVersion,
                  contentHash: restoredState.contentHash
                })
                deliveryStore.setPendingConsolidation(expectedScopeKey, {
                  projectId: targetProjectId,
                  branchId: targetBranchId,
                  chapterId: targetChapterId,
                  expectedDraftVersion: restoredState.draftVersion,
                  expectedContentHash: restoredState.contentHash
                })
                if (isCurrentScope(frozenBranch, targetChapterId)) {
                  editorRef.value?.restoreSnapshot(prevText, prevDoc)
                  draftContent.value = prevText
                  draftTitle.value = prevTitle
                  draftEditorDocument.value = prevDoc
                  draftVersion.value = restored.draftVersion
                  isDirty.value = false
                }
              }
              await narrativeOsClient.consolidateChapterDraft(frozenBranch, targetChapterId, {
                expectedDraftVersion: restoredState.draftVersion,
                expectedContentHash: restoredState.contentHash
              })
              pendingConsolidationRetry.value = null
              deliveryStore.setPendingConsolidation(expectedScopeKey, null)
              deliveryStore.setRestoredUndo(expectedScopeKey, null)
              if (isCurrentScope(frozenBranch, targetChapterId)) {
                await loadChapterDigestStatus()
              }
            } catch (undoErr: any) {
              if (restoredState) {
                pendingConsolidationRetry.value = {
                  scope: frozenBranch,
                  chapterId: targetChapterId,
                  expectedDraftVersion: restoredState.draftVersion,
                  expectedContentHash: restoredState.contentHash
                }
                deliveryStore.updateUndoDescription('正文已恢复，点击重试更新记忆')
              }
              throw undoErr
            }
          }, {
            projectId: targetProjectId,
            branchId: targetBranchId,
            chapterId: targetChapterId,
            deliveryId: item.id,
            appliedDraftVersion: operationProducedVersion,
            postDeliveryTextHash: operationProducedHash
          })

          try {
            await narrativeOsClient.consolidateChapterDraft(frozenBranch, targetChapterId, {
              expectedDraftVersion: operationProducedVersion,
              expectedContentHash: operationProducedHash
            })
            deliveryStore.setPendingConsolidation(expectedScopeKey, null)
            if (isCurrentScope(frozenBranch, targetChapterId)) {
              await loadChapterDigestStatus()
            }
          } catch (consErr: any) {
            pendingConsolidationRetry.value = {
              scope: frozenBranch,
              chapterId: targetChapterId,
              expectedDraftVersion: operationProducedVersion,
              expectedContentHash: operationProducedHash
            }
            error.value = `正文已保存，但记忆更新暂未完成：${consErr?.message || '请稍后重试'}`
          }
        } catch (saveErr: any) {
          error.value = saveErr?.message || '写入正文失败'
        } finally {
          consolidating.value = false
        }
        continue
      }
      const frozenBranch: ProjectBranch = { projectId: targetProjectId, branchId: targetBranchId }
      const appliedDraftVersion = draftVersion.value
      const snap = editorRef.value.applyDelivery(item.target, item.text)
      const postDeliveryPlain = editorRef.value.getPlainText()
      const postDeliveryHash = computeWorkingTextHash(postDeliveryPlain)
      deliveryStore.registerUndo(
        `AI 采纳（${item.target === 'editor_append_chapter' ? '追加到章末' : item.target === 'editor_replace_selection' ? '替换选区' : '插入正文'}）`,
        () => {
          if (!isCurrentScope(frozenBranch, targetChapterId) || loadedDraftScopeKey.value !== expectedScopeKey || !editorRef.value) {
            throw new Error('请切回原章节后再撤回。')
          }
          const currentPlain = editorRef.value.getPlainText()
          if (draftVersion.value !== appliedDraftVersion || computeWorkingTextHash(currentPlain) !== postDeliveryHash) {
            const msg = '采纳后您已继续手动编辑，已取消整份回退以保护新写的内容。'
            deliveryStore.setUndoConflict(msg)
            throw new Error(msg)
          }
          editorRef.value.restoreSnapshot(snap.previousPlainText, snap.previousDocument)
          handleDraftEdited()
        },
        {
          projectId: targetProjectId,
          branchId: targetBranchId,
          chapterId: targetChapterId,
          deliveryId: item.id,
          appliedDraftVersion,
          postDeliveryTextHash: postDeliveryHash
        }
      )
      handleDraftEdited()
    }
  },
  { immediate: true }
)

const { state: health } = useNarrativeStatus()
const runtimeReady = computed(() => health.status === 'HEALTHY' || health.status === 'DEGRADED')

const draftTitle = ref('')
const draftContent = ref('')
const draftVersion = ref(0)
const draftEditorDocument = ref<unknown>()
const saving = ref(false)
const isDirty = ref(false)
const lastSavedAt = ref<number | null>(null)
const error = ref('')
const submitted = ref(false)
const showAuditPanel = ref(false)
const auditPanelRef = ref<InstanceType<typeof ChapterAuditPanel> | null>(null)

const shortId = (id: string | null | undefined) => (id ? `${id.slice(0, 8)}…${id.slice(-6)}` : '—')
const reviewInboxPath = computed(() => `/project/${props.projectBranch.projectId}/${props.projectBranch.branchId}/review`)

const plainCharCount = computed(() => draftContent.value.replace(/\s+/g, '').length)

const saveIndicatorLabel = computed(() => {
  if (saving.value) return '保存中…'
  if (isDirty.value) return '编辑中'
  if (props.chapterStatus === 'SOURCE_ACCEPTED' || props.chapterStatus === 'CANONIZED') return '已定稿'
  if (submitted.value || props.chapterStatus === 'SOURCE_SUBMITTED') return '待确认'
  if (lastSavedAt.value || draftVersion.value > 0) return '已自动保存'
  return '草稿'
})

const saveIndicatorClass = computed(() => {
  if (saving.value || isDirty.value) return 'state-editing'
  if (props.chapterStatus === 'SOURCE_ACCEPTED' || props.chapterStatus === 'CANONIZED') return 'state-canon'
  return 'state-saved'
})

// On-demand working context capture (NEVER called on keystroke; only when AI turn or review runs!)
let unregisterWorkingContextCapture: (() => void) | null = null
const registerWorkingContextCapture = () => {
  unregisterWorkingContextCapture?.()
  if (!props.chapter) return
  unregisterWorkingContextCapture = workingContextBridge.registerCapture(() => {
    const latestDoc = editorRef.value?.getEditorDocument() ?? draftEditorDocument.value
    return {
      chapterDraft: {
        chapterId: props.chapter?.chapterId,
        title: draftTitle.value,
        content: draftContent.value,
        draftVersion: draftVersion.value,
        editorDocument: latestDoc
      }
    }
  })
}

// Clean debounced auto-save (2.5s idle) — ZERO per-keystroke snapshot HTTP or double hashing!
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null
const handleDraftEdited = () => {
  isDirty.value = true
  if (autoSaveTimer) clearTimeout(autoSaveTimer)
  if (!props.chapter || !runtimeReady.value) return
  const expectedChapterId = props.chapter.chapterId
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null
    if (isDirty.value && !saving.value && props.chapter?.chapterId === expectedChapterId) {
      void saveDraft()
    }
  }, 2500)
}

let loadDraftGeneration = 0
const loadDraft = async () => {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer)
    autoSaveTimer = null
  }
  const currentToken = ++loadDraftGeneration
  loadedDraftScopeKey.value = null
  isDirty.value = false
  error.value = ''
  submitted.value = false
  unregisterWorkingContextCapture?.()
  if (!props.chapter) {
    draftTitle.value = ''
    draftContent.value = ''
    draftVersion.value = 0
    draftEditorDocument.value = undefined
    workingContextStore.setFocusedObject('CHAPTER', null)
    return
  }
  const targetBranch: ProjectBranch = { ...props.projectBranch }
  const targetChapterId = props.chapter.chapterId
  workingContextStore.setFocusedObject('CHAPTER', targetChapterId)
  registerWorkingContextCapture()
  try {
    const draft = await narrativeOsClient.getDraft({
      ...targetBranch,
      chapterId: targetChapterId
    })
    if (currentToken !== loadDraftGeneration || !isCurrentScope(targetBranch, targetChapterId)) {
      return
    }
    draftTitle.value = draft?.title ?? props.chapter.title
    draftContent.value = draft?.content ?? ''
    draftVersion.value = draft?.draftVersion ?? 0
    draftEditorDocument.value = draft?.editorDocument
    loadedDraftScopeKey.value = makeScopeKey(targetBranch, targetChapterId)
    lastSavedAt.value = draft?.draftVersion ? Date.now() : null
    void loadChapterDigestStatus()
  } catch (cause: any) {
    if (currentToken === loadDraftGeneration && isCurrentScope(targetBranch, targetChapterId)) {
      error.value = cause?.message || '无法读取章节草稿'
    }
  }
}

watch(
  () => [props.projectBranch.projectId, props.projectBranch.branchId, props.chapter?.chapterId],
  () => {
    if (replacePreview.visible) {
      resolveReplacePreview(false)
    }
    void loadDraft()
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  if (autoSaveTimer) clearTimeout(autoSaveTimer)
  unregisterWorkingContextCapture?.()
})

const saveDraft = async () => {
  if (!props.chapter || saving.value) return
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer)
    autoSaveTimer = null
  }
  saving.value = true
  error.value = ''
  try {
    const frozenScope = { ...props.projectBranch, chapterId: props.chapter.chapterId }
    const latestDoc = editorRef.value?.getEditorDocument() ?? draftEditorDocument.value
    const frozen = {
      title: draftTitle.value,
      content: draftContent.value,
      draftVersion: draftVersion.value,
      editorDocument: latestDoc === undefined ? undefined : clonePlain(latestDoc)
    }
    const saved = await narrativeOsClient.saveDraft(
      frozenScope,
      frozen.title,
      frozen.content,
      frozen.draftVersion,
      frozen.editorDocument
    )
    if (props.projectBranch.projectId === frozenScope.projectId &&
        props.projectBranch.branchId === frozenScope.branchId &&
        props.chapter?.chapterId === frozenScope.chapterId) {
      draftVersion.value = saved.draftVersion
      draftEditorDocument.value = latestDoc
      isDirty.value = false
      lastSavedAt.value = Date.now()
      if (frozen.title.trim() && frozen.title.trim() !== props.chapter.title) {
        emit('revisionUpdated')
      }
    }
  } catch (cause: any) {
    error.value = cause?.message || '保存草稿失败'
  } finally {
    saving.value = false
  }
}

const focusEvidence = (span: { startOffset: number; endOffset: number }) => {
  if (!editorRef.value?.focusTextRange(span.startOffset, span.endOffset)) {
    error.value = '正文已变动，未能定位到原片段。'
  }
}
</script>

<style scoped>
.writing-stage {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
}

.writing-top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 6px 10px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  min-height: 44px;
}

.top-bar-left {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 240px;
}

.icon-pill-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.icon-pill-btn:hover {
  color: var(--nos-text-primary);
  background: var(--nos-surface-3);
}

.quick-chapter-select {
  max-width: 200px;
  height: 28px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  font-size: 12px;
  padding: 0 6px;
}

.volume-badge {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--nos-accent);
  background: var(--nos-accent-bg);
  border: 1px solid var(--nos-accent-border);
  padding: 2px 8px;
  border-radius: var(--nos-radius-xs);
  white-space: nowrap;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sep-slash {
  color: var(--nos-text-muted);
  font-size: 12px;
}

.inline-title-input {
  flex: 1;
  min-width: 120px;
  border: 1px solid transparent;
  border-radius: var(--nos-radius-sm);
  background: transparent;
  color: var(--nos-text-primary);
  font-family: var(--nos-font-manuscript);
  font-size: 16px;
  font-weight: 700;
  padding: 4px 8px;
  outline: none;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.inline-title-input:hover {
  background: var(--nos-surface-2);
}

.inline-title-input:focus {
  background: var(--nos-surface-0);
  border-color: var(--nos-accent);
}

.save-state-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
  color: var(--nos-text-muted);
  background: var(--nos-surface-2);
}

.save-state-pill.state-editing {
  color: var(--state-warning-on);
  background: var(--state-warning-surface);
}

.save-state-pill.state-canon {
  color: var(--state-success-on);
  background: var(--state-success-surface);
}

.top-bar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.top-bar-actions button.active {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent-border);
  color: var(--nos-accent);
}

.transient-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.error-inline {
  flex: 1;
  color: var(--state-danger-on);
  background: var(--state-danger-surface);
  border: 1px solid var(--state-danger-border);
  padding: 6px 10px;
  border-radius: var(--nos-radius-sm);
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.undo-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.outline-drawer-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-accent-border);
  background: var(--nos-surface-1);
}

.contract-goal-strip {
  font-size: 12.5px;
  color: var(--nos-text-secondary);
  padding: 6px 10px;
  border-left: 3px solid var(--nos-accent);
  background: var(--nos-surface-2);
  border-radius: 0 var(--nos-radius-xs) var(--nos-radius-xs) 0;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 380px;
  background: var(--nos-surface-1);
  border: 1px dashed var(--nos-border-strong);
  border-radius: var(--nos-radius-lg);
  color: var(--nos-text-secondary);
  gap: 12px;
  padding: 32px;
  text-align: center;
}
.empty-state i { font-size: 32px; color: var(--nos-accent); opacity: 0.6; }
.empty-state h3 { font-size: 14px; font-weight: 500; margin: 0; }

.planned-chapter-hero {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  padding: 28px 32px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.hero-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  padding: 3px 10px;
  border-radius: var(--nos-radius-pill);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-weight: 600;
}
.hero-title { margin: 0; font-size: 20px; font-weight: 700; font-family: var(--nos-font-manuscript); }
.hero-goal { margin: 0; font-size: 14px; color: var(--nos-text-secondary); line-height: 1.65; }
.start-draft-btn { margin-top: 6px; padding: 9px 18px; font-size: 13px; font-weight: 600; }

.revision-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.rev-pill {
  font-size: 10px;
  font-family: var(--nos-font-mono);
  padding: 2px 7px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-muted);
}
.review-link-btn {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  text-decoration: none;
}
</style>
