<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { useWorkingContextBridge } from '@/composables/useWorkingContextBridge'
import { useAppConfigStore } from '@/stores/app-config'
import PiAttachmentList, { type AttachmentItem } from './PiAttachmentList.vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { piWorkbenchClient } from '@/services/pi-workbench-client'
import type { LogicalRole, NarrativeTaskMode, PiAttachmentIntent, TemporalWikiEntry, TriggeredWikiItem, WikiThreadPage } from '@narrative-os/studio/http'

const store = usePiWorkbenchStore()
const workingContextStore = useWorkingContextStore()
const deliveryStore = useWorkbenchDeliveryStore()
const workingContextBridge = useWorkingContextBridge()
const appConfig = useAppConfigStore()

const inputText = ref('')
const sendIntent = ref<'DISCUSSION' | 'BOUND_TASK'>('DISCUSSION')

type AuthoringPosture = 'DISCUSS' | 'DRAFT' | 'AUDIT'
const currentPosture = computed<AuthoringPosture>(() => {
  if (store.currentRole === 'WRITER') return 'DRAFT'
  if (store.currentRole === 'CRITIC' || store.currentRole === 'EXTRACTOR' || store.currentRole === 'REVISION_ANALYST') return 'AUDIT'
  return 'DISCUSS'
})

const setPosture = (posture: AuthoringPosture) => {
  if (posture === 'DISCUSS') {
    store.setCurrentRole('ARCHITECT')
    sendIntent.value = 'DISCUSSION'
  } else if (posture === 'DRAFT') {
    store.setCurrentRole('WRITER')
    sendIntent.value = 'BOUND_TASK'
  } else {
    store.setCurrentRole('CRITIC')
    sendIntent.value = 'BOUND_TASK'
  }
}

const wikiEntries = ref<TemporalWikiEntry[]>([])
const wikiThreads = ref<WikiThreadPage[]>([])
const autoTriggeredWiki = ref<TriggeredWikiItem[]>([])
const dismissedWikiIds = ref<Set<string>>(new Set())
const showPinMenu = ref(false)
const pinSearch = ref('')

const filteredPinCandidates = computed(() => {
  const q = pinSearch.value.trim().toLowerCase()
  const pinnedSet = new Set(store.pinnedWikiIds)
  return wikiEntries.value
    .filter((item) => !pinnedSet.has(item.id))
    .filter((item) => !q || item.title.toLowerCase().includes(q) || item.aliases.some((a) => a.toLowerCase().includes(q)))
    .slice(0, 10)
})

const filteredThreadCandidates = computed(() => {
  const q = pinSearch.value.trim().toLowerCase()
  const pinnedSet = new Set(store.pinnedThreadIds)
  return wikiThreads.value
    .filter((item) => !pinnedSet.has(item.id))
    .filter((item) => !q || item.title.toLowerCase().includes(q) || item.summaryL0.toLowerCase().includes(q))
    .slice(0, 8)
})

const pinnedWikiEntries = computed(() =>
  store.pinnedWikiIds
    .map((id) => wikiEntries.value.find((e) => e.id === id))
    .filter((item): item is TemporalWikiEntry => Boolean(item))
)

const pinnedThreadPages = computed(() =>
  store.pinnedThreadIds
    .map((id) => wikiThreads.value.find((t) => t.id === id))
    .filter((item): item is WikiThreadPage => Boolean(item))
)

const visibleAutoWikiChips = computed(() => {
  const pinnedSet = new Set(store.pinnedWikiIds)
  return autoTriggeredWiki.value.filter(
    (item) => !pinnedSet.has(item.entry.id) && !dismissedWikiIds.value.has(item.entry.id)
  )
})

const pinWikiEntry = (id: string) => {
  if (!store.pinnedWikiIds.includes(id)) {
    store.pinnedWikiIds = [...store.pinnedWikiIds, id]
  }
  showPinMenu.value = false
  pinSearch.value = ''
}

const unpinWikiEntry = (id: string) => {
  store.pinnedWikiIds = store.pinnedWikiIds.filter((x) => x !== id)
}

const pinThreadEntry = (id: string) => {
  if (!store.pinnedThreadIds.includes(id)) {
    store.pinnedThreadIds = [...store.pinnedThreadIds, id]
  }
  showPinMenu.value = false
  pinSearch.value = ''
}

const unpinThreadEntry = (id: string) => {
  store.pinnedThreadIds = store.pinnedThreadIds.filter((x) => x !== id)
}

const dismissAutoWiki = (id: string) => {
  dismissedWikiIds.value = new Set([...dismissedWikiIds.value, id])
}

let catalogLoadGeneration = 0
let loadedCatalogKey = ''
let localFilterTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Load Wiki entries & Thread list ONCE per project/branch/overlay change (NEVER on keystroke!).
 */
const loadWikiCatalogOnce = async () => {
  const projectId = workingContextStore.projectId
  const branchId = workingContextStore.branchId
  if (!projectId || !branchId) {
    wikiEntries.value = []
    wikiThreads.value = []
    autoTriggeredWiki.value = []
    loadedCatalogKey = ''
    return
  }
  const catalogKey = `${projectId}:${branchId}:${store.includeDraftOverlay ? '1' : '0'}`
  if (catalogKey === loadedCatalogKey) return
  const gen = ++catalogLoadGeneration
  try {
    const [entries, threads] = await Promise.all([
      narrativeOsClient.listTemporalWikiEntries({ projectId, branchId, includeDraftOverlay: store.includeDraftOverlay }),
      narrativeOsClient.listWikiThreadPages({ projectId, branchId }).catch(() => [] as readonly WikiThreadPage[]),
    ])
    if (gen !== catalogLoadGeneration) return
    loadedCatalogKey = catalogKey
    wikiEntries.value = [...entries]
    wikiThreads.value = [...threads]
    computeLocalWikiTriggers()
  } catch {
    // ignore offline catalog errors
  }
}

/**
 * Zero-SQL local trigger preview against the cached Wiki catalog (debounced 500ms on input).
 */
const computeLocalWikiTriggers = () => {
  const scanText = [
    inputText.value,
    String((workingContextStore.localWorkingCopy as any)?.selectedText ?? ''),
  ].filter(Boolean).join('\n').toLowerCase()

  if (!scanText.trim() || wikiEntries.value.length === 0) {
    autoTriggeredWiki.value = []
    return
  }
  const matched: TriggeredWikiItem[] = []
  for (const entry of wikiEntries.value) {
    const titleLower = entry.title.trim().toLowerCase()
    const hitTitle = titleLower.length >= 2 && scanText.includes(titleLower)
    const hitAlias = !hitTitle
      ? entry.aliases.find((alias) => {
          const a = alias.trim().toLowerCase()
          return a.length >= 2 && scanText.includes(a)
        })
      : undefined
    if (hitTitle || hitAlias) {
      matched.push({
        entry,
        triggerReason: hitTitle ? 'KEYWORD_EXACT' : 'ALIAS_MATCH',
        matchedKeyword: hitTitle ? entry.title : hitAlias,
        hop: 0,
        redacted: false,
        visibleProgressions: entry.progressions.slice(-3),
        renderedMarkdown: entry.summaryL0 || entry.title,
        estimatedTokens: Math.ceil((entry.summaryL0 || entry.title).length * 0.7),
      })
      if (matched.length >= 6) break
    }
  }
  autoTriggeredWiki.value = matched
}

const scheduleLocalTriggerPreview = () => {
  if (localFilterTimer) clearTimeout(localFilterTimer)
  localFilterTimer = setTimeout(() => {
    localFilterTimer = null
    computeLocalWikiTriggers()
  }, 500)
}

onBeforeUnmount(() => {
  if (localFilterTimer) clearTimeout(localFilterTimer)
})

watch(
  () => [
    workingContextStore.projectId,
    workingContextStore.branchId,
    store.includeDraftOverlay,
  ] as const,
  () => {
    void loadWikiCatalogOnce()
  },
  { immediate: true }
)

watch(
  () => [inputText.value, workingContextStore.focusedObjectId] as const,
  () => {
    scheduleLocalTriggerPreview()
  }
)

watch(
  () => store.pendingInputDraft,
  (draft) => {
    if (!draft) return
    const shouldAutoSend = store.pendingInputAutoSend
    const consumed = store.consumeInputDraft()
    if (!consumed) return
    inputText.value = consumed
    if (shouldAutoSend && !isStreaming.value) {
      void handleSend({ skipConfirm: true })
    }
  },
  { immediate: true }
)

watch(
  () => deliveryStore.pendingThreadToPin?.id,
  () => {
    const req = deliveryStore.consumePendingThreadPin()
    if (!req) return
    if (!store.pinnedThreadIds.includes(req.threadId)) {
      store.pinnedThreadIds = [...store.pinnedThreadIds, req.threadId]
    }
    setPosture('DISCUSS')
    if (req.promptDraft && !inputText.value.trim()) {
      inputText.value = req.promptDraft
    }
    void loadWikiCatalogOnce()
  },
  { immediate: true }
)

watch(
  () => deliveryStore.pendingPiPrompt?.id,
  () => {
    const prompt = deliveryStore.consumePiSelectionPrompt()
    if (!prompt) return
    if (prompt.action === 'discuss') {
      setPosture('DISCUSS')
      inputText.value = `请结合当前章节上下文，围绕以下段落分析节奏、人物动机与潜在漏洞，并给出修改思路：\n\n> ${prompt.selectedText}`
    } else if (prompt.action === 'polish') {
      setPosture('DRAFT')
      inputText.value = `请在不改变原有剧情事实和角色视角的前提下，润色以下段落的文风、动作细节与节奏，消除 AI 味：\n\n${prompt.selectedText}`
    } else {
      setPosture('DRAFT')
      inputText.value = `请基于以下段落与当前章节上下文，自然扩写环境细节、动作衔接与人物微反应：\n\n${prompt.selectedText}`
    }
    if (prompt.autoSend && !isStreaming.value) {
      void handleSend({ skipConfirm: true })
    }
  },
  { immediate: true }
)

const showSlashMenu = ref(false)
const selectedSlashIndex = ref(0)
const isDraggingOver = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
const attachments = ref<AttachmentItem[]>([])

const MAX_FILE_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_TOTAL_BYTES = 10 * 1024 * 1024 // 10 MiB

const triggerFileInput = () => {
  fileInputRef.value?.click()
}

const extractHeadings = (text: string): string[] => {
  const lines = text.split('\n')
  const headings: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('#')) {
      const match = trimmed.match(/^#{1,3}\s+(.+)$/)
      if (match && match[1]) {
        headings.push(match[1].trim())
      }
    } else if (/^第[一二三四五六七八九十百0-9]+章/i.test(trimmed)) {
      headings.push(trimmed)
    }
    if (headings.length >= 10) break
  }
  return headings
}

const addFiles = async (files: FileList | File[]) => {
  const currentTotal = attachments.value.reduce((acc, cur) => acc + cur.byteSize, 0)
  let newTotal = currentTotal

  for (const file of Array.from(files)) {
    const lowerName = file.name.toLowerCase()
    if (!lowerName.endsWith('.md') && !lowerName.endsWith('.markdown') && !lowerName.endsWith('.txt')) {
      ElMessage.warning(`文件 "${file.name}" 格式不支持，仅支持 .md, .markdown, .txt`)
      continue
    }

    if (file.size > MAX_FILE_BYTES) {
      ElMessage.error(`文件 "${file.name}" 超过单文件 2 MiB 限制`)
      continue
    }

    if (newTotal + file.size > MAX_TOTAL_BYTES) {
      ElMessage.error(`附件总大小超过 10 MiB 上限，已停止添加后续文件`)
      break
    }

    newTotal += file.size

    try {
      const rawText = await file.text()
      // Strip UTF-8 BOM if present
      let cleanText = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText
      cleanText = cleanText.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      const headings = extractHeadings(cleanText)

      const defaultIntent: PiAttachmentIntent = 'DISCUSS'

      const item: AttachmentItem = {
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        fileName: file.name,
        byteSize: file.size,
        charCount: cleanText.length,
        headings,
        intent: defaultIntent,
        status: 'READY'
      }

      attachments.value.push(item)
    } catch (err) {
      console.error('Failed to read file:', file.name, err)
      ElMessage.error(`读取文件 "${file.name}" 失败`)
    }
  }
}

const onFileSelected = (e: Event) => {
  const target = e.target as HTMLInputElement
  if (target.files && target.files.length > 0) {
    void addFiles(target.files)
    target.value = ''
  }
}

const onDragOver = (e: DragEvent) => {
  isDraggingOver.value = true
}

const onDragLeave = (e: DragEvent) => {
  isDraggingOver.value = false
}

const onDrop = (e: DragEvent) => {
  isDraggingOver.value = false
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    void addFiles(e.dataTransfer.files)
  }
}

const removeAttachment = (id: string) => {
  attachments.value = attachments.value.filter((a) => a.id !== id)
}

const updateAttachmentIntent = (id: string, intent: PiAttachmentIntent) => {
  const item = attachments.value.find((a) => a.id === id)
  if (item) item.intent = intent
}

const handleSend = async (opts?: { skipConfirm?: boolean }) => {
  let text = inputText.value.trim()
  let suggestedTaskMode: NarrativeTaskMode | undefined
  let intent = sendIntent.value
  const hasAttachments = attachments.value.length > 0

  if ((!text && !hasAttachments) || isStreaming.value) return

  // If no text, provide default prompt for attachments
  if (!text && hasAttachments) {
    const fileNames = attachments.value.map((a) => a.fileName).join('、')
    const structuredIntent = attachments.value.find((a) => a.intent === 'EXTRACT_WORLD' || a.intent === 'IMPORT_OUTLINE')?.intent
    text = structuredIntent === 'EXTRACT_WORLD'
      ? `请把这份设定整理成世界规则，先给我带来源的候选：${fileNames}`
      : structuredIntent === 'IMPORT_OUTLINE'
        ? `请按这份材料整理大纲，先给我提案：${fileNames}`
        : `请查阅并处理上传的附件：${fileNames}`
  }

  const structuredIntents = [...new Set(attachments.value.map((a) => a.intent).filter((value) => value === 'EXTRACT_WORLD' || value === 'IMPORT_OUTLINE'))]
  if (structuredIntents.length > 1) {
    ElMessage.error('请分别发送设定整理和大纲导入附件，避免两个目标混入同一任务。')
    return
  }
  if (structuredIntents.length === 1) {
    if (!workingContextStore.projectId || !workingContextStore.branchId) {
      ElMessage.error('请先打开作品，再整理附件。')
      return
    }
    try {
      await ElMessageBox.confirm(
        structuredIntents[0] === 'EXTRACT_WORLD'
          ? '将附件整理为带来源的世界观候选；不会自动写入正式设定。'
          : '将附件整理为带来源的大纲提案；不会自动写入章节正文。',
        '确认附件处理方向',
        { confirmButtonText: '生成候选', cancelButtonText: '留在输入框', type: 'info' }
      )
    } catch { return }
    intent = 'BOUND_TASK'
    suggestedTaskMode = structuredIntents[0] === 'EXTRACT_WORLD' ? 'WORLD_BUILDING_STRUCTURING' : 'OUTLINE_GENERATION'
    store.setCurrentRole(structuredIntents[0] === 'EXTRACT_WORLD' ? 'ARCHITECT' : 'PLANNER')
  }

  // Intercept lifecycle commands so they execute native lifecycle operations
  if (text === '/compact' || text.startsWith('/compact ')) {
    try {
      await store.compactSession()
    } catch (err) {
      console.error('Compact session failed:', err)
      ElMessage.error(err instanceof Error ? err.message : '压缩会话失败')
    }
    return
  }

  if (text.startsWith('/fork')) {
    const forkTitle = text.slice(5).trim()
    try {
      if (store.activeSessionId) {
        await store.forkSession(store.activeSessionId, forkTitle || undefined)
      }
    } catch (err) {
      console.error('Fork session failed:', err)
      ElMessage.error(err instanceof Error ? err.message : '派生会话失败')
    }
    return
  }

  // Advisory routing only: never trap an ordinary author in a modal loop when discussing in 「聊剧情」 mode
  // or when no chapter exists yet. Only offer non-blocking optional confirmation when a chapter is open,
  // and always allow continuing as normal discussion.
  if (!opts?.skipConfirm && intent === 'DISCUSSION' && !text.startsWith('/') && workingContextStore.focusedObjectType === 'CHAPTER' && Boolean(workingContextStore.focusedObjectId)) {
    try {
      const preview = await piWorkbenchClient.previewIntent(text, workingContextStore.projectId || undefined)
      if (preview.requiresConfirmation && preview.intent === 'BOUND_TASK' && preview.taskMode && preview.role) {
        try {
          await ElMessageBox.confirm(
            `系统识别到这可能是一项专项创作操作（${preview.summary}）。您可以按专项任务生成可预览候选，或直接继续普通聊天。`,
            '是否转为专项任务？',
            {
              confirmButtonText: '生成可预览候选',
              cancelButtonText: '继续普通聊天',
              distinguishCancelAndClose: true,
              type: 'info'
            }
          )
          intent = 'BOUND_TASK'
          suggestedTaskMode = preview.taskMode
          store.setCurrentRole(preview.role)
          if (preview.skillName) store.selectSkill(preview.skillName)
        } catch (decision) {
          // Clicking 「继续普通聊天」 proceeds seamlessly as normal DISCUSSION; only closing (×/ESC) aborts send.
          if (decision === 'close') return
        }
      }
    } catch {
      // Never block normal author chat if advisory preview fails
    }
  }

  // Persist the exact text before sending; the Runtime validates scope and reads these IDs.
  const uploadedRecords = []
  if (hasAttachments) {
    const currentScope = workingContextStore.projectId && workingContextStore.branchId
      ? { projectId: workingContextStore.projectId, branchId: workingContextStore.branchId }
      : null

    if (!store.activeSessionId) {
      await store.createSession({
        projectId: currentScope?.projectId ?? null,
        branchId: currentScope?.branchId ?? null,
        title: '主创作会话',
        defaultRole: activeRole.value
      })
    }
    for (const att of attachments.value) {
      if (!att.file) continue
      try {
        att.status = 'UPLOADING'
        const content = await att.file.text()
        const record = await narrativeOsClient.createAttachment({
          fileName: att.fileName,
          rawContent: content,
          ...(currentScope ? { projectId: currentScope.projectId, branchId: currentScope.branchId } : {}),
          ...(store.activeSessionId ? { sessionId: store.activeSessionId } : {})
        })
        att.record = record
        att.status = 'READY'
        uploadedRecords.push({ att, record, content })

        if (att.intent === 'EXTRACT_WORLD' && currentScope) {
          const result = await narrativeOsClient.extractSourceStructure({
            scope: currentScope,
            recipe: 'WORLD_MARKDOWN',
            sourceId: record.attachmentId,
            content
          })
          ElMessage.info(`已预览设定附件 "${att.fileName}"（${result.chunksCount} 段）；尚未生成或保存 Design 候选。`)
        } else if (att.intent === 'IMPORT_OUTLINE' && currentScope) {
          const result = await narrativeOsClient.extractSourceStructure({
            scope: currentScope,
            recipe: 'OUTLINE_MARKDOWN',
            sourceId: record.attachmentId,
            content
          })
          ElMessage.info(`已预览大纲附件 "${att.fileName}"（${result.chunksCount} 段）；尚未生成或保存 Plan 提案。`)
        } else if (att.intent === 'SAVE_AS_WORKSPACE_DOCUMENT' && currentScope) {
          await narrativeOsClient.saveAttachmentAsWorkspaceDocument(record.attachmentId, currentScope)
          ElMessage.success(`已将 "${att.fileName}" 保存为项目资料草稿`)
        }
      } catch (err: any) {
        console.error('Attachment upload failed:', att.fileName, err)
        att.status = 'ERROR'
        att.errorMessage = err?.message || '上传处理失败'
        ElMessage.error(`附件 "${att.fileName}" 处理失败: ${err?.message || ''}`)
      }
    }
  }

  if (hasAttachments && uploadedRecords.length !== attachments.value.length) {
    inputText.value = text
    ElMessage.error('部分附件处理失败，消息尚未发送；请移除或重试失败附件。')
    return
  }

  const attachmentIds = uploadedRecords.map(({ record }) => record.attachmentId)
  const sendText = text

  try {
    if (intent === 'BOUND_TASK') {
      // STALE_BASE_REVISIONS 修复：发送正式任务前必须以“当前权威修订向量”发布
      // 工作上下文快照。不能依赖 flushPublish() 的默认 scope —— 那会复用
      // currentSnapshot 里可能过期（如挂载早期权威数据未加载）的 baseRevisions，
      // 导致任务绑定基线过期、权威门禁以 STALE_OPERATION 拒绝副作用。
      const scopeForTask = workingContextStore.projectId && workingContextStore.branchId
        ? {
            projectId: workingContextStore.projectId,
            branchId: workingContextStore.branchId,
          }
        : null
      const snap = scopeForTask
        ? await workingContextBridge.flushPublish({
            ...scopeForTask,
            baseRevisions: await narrativeOsClient.getRevisionVector(scopeForTask),
            summary: `Pi task context (${activeRole.value})`,
          })
        : await workingContextBridge.flushPublish()
      await store.sendTurn(sendText, {
        role: activeRole.value,
        intent: 'BOUND_TASK',
        ...(suggestedTaskMode ? { taskMode: suggestedTaskMode } : {}),
        attachmentIds,
        workingContextSnapshotId: snap.snapshotId,
        selectedSkillId: store.selectedSkillName,
        includeDraftOverlay: store.includeDraftOverlay,
        pinnedWikiIds: store.pinnedWikiIds,
        pinnedThreadIds: store.pinnedThreadIds
      })
    } else {
      let discussionSnapshotId: string | undefined
      if (workingContextStore.projectId && workingContextStore.branchId && workingContextStore.focusedObjectId) {
        try {
          const snap = await workingContextBridge.flushPublish({
            projectId: workingContextStore.projectId,
            branchId: workingContextStore.branchId,
            baseRevisions: await narrativeOsClient.getRevisionVector({
              projectId: workingContextStore.projectId,
              branchId: workingContextStore.branchId,
            }),
            summary: `Pi discussion focus (${activeRole.value})`,
          })
          discussionSnapshotId = snap.snapshotId
        } catch {
          // ignore snapshot capture error in offline discussion
        }
      }
      await store.sendTurn(sendText, {
        role: activeRole.value,
        intent: 'DISCUSSION',
        ...(discussionSnapshotId ? { workingContextSnapshotId: discussionSnapshotId } : {}),
        ...(workingContextStore.focusedObjectType === 'CHAPTER' && workingContextStore.focusedObjectId
          ? { contextChapterId: workingContextStore.focusedObjectId }
          : {}),
        attachmentIds,
        selectedSkillId: store.selectedSkillName,
        includeDraftOverlay: store.includeDraftOverlay,
        pinnedWikiIds: store.pinnedWikiIds,
        pinnedThreadIds: store.pinnedThreadIds
      })
    }
    inputText.value = ''
    showSlashMenu.value = false
    attachments.value = []
    store.selectSkill(null)
    sendIntent.value = 'DISCUSSION'
  } catch (err: any) {
    console.error('Send turn failed:', err)
    inputText.value = text
    ElMessage({ type: 'error', message: err?.message || '发送失败，请检查模型配置与网络连接', duration: 15000 })
  }
}

const handleAbort = () => {
  store.abortTurn()
}

const setRole = (role: LogicalRole) => {
  store.setCurrentRole(role)
}

const isStreaming = computed(() => !!store.activeSessionId && !!store.isStreaming[store.activeSessionId])
const activeRole = computed(() => store.currentRole)
const roles = computed(() => store.availableRoles)

const filteredCommands = computed(() => {
  const text = inputText.value
  if (!text.startsWith('/')) return []
  const q = text.slice(1).toLowerCase()
  return (store.commands || []).filter((c) => c.name.toLowerCase().includes(q))
})

const selectCommand = (cmdName: string) => {
  inputText.value = `/${cmdName} `
  showSlashMenu.value = false
}

const onInput = () => {
  if (inputText.value.startsWith('/')) {
    showSlashMenu.value = true
    selectedSlashIndex.value = 0
  } else {
    showSlashMenu.value = false
  }
}

const onKeyDown = (e: KeyboardEvent) => {
  if (showSlashMenu.value && filteredCommands.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      selectedSlashIndex.value = (selectedSlashIndex.value + 1) % filteredCommands.value.length
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      selectedSlashIndex.value = (selectedSlashIndex.value - 1 + filteredCommands.value.length) % filteredCommands.value.length
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const cmd = filteredCommands.value[selectedSlashIndex.value]
      if (cmd) selectCommand(cmd.name)
      return
    }
    if (e.key === 'Escape') {
      showSlashMenu.value = false
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    handleSend()
  }
}
</script>

<template>
  <div class="pi-input-container">
    <!-- 斜杠命令补全菜单 -->
    <div v-if="showSlashMenu && filteredCommands.length > 0" class="slash-menu">
      <div
        v-for="(cmd, i) in filteredCommands"
        :key="cmd.name"
        class="slash-item"
        :class="{ active: i === selectedSlashIndex }"
        @click="selectCommand(cmd.name)"
      >
        <span class="cmd-name">/{{ cmd.name }}</span>
        <span class="cmd-desc">{{ cmd.description }}</span>
      </div>
    </div>

    <!-- 上下文感知 Chips 栏 (自动关联百科 / @固定 / 草稿参考开关) -->
    <div class="pi-context-chips-bar">
      <span v-if="appConfig.developerMode && workingContextStore.focusedObjectId" class="ctx-chip ctx-focus">
        <i class="fa-solid fa-crosshairs"></i>
        {{ workingContextStore.focusedObjectType === 'CHAPTER' ? '章节' : '焦点' }}: {{ workingContextStore.focusedObjectId }}
      </span>

      <span
        v-for="item in pinnedWikiEntries"
        :key="`pin-${item.id}`"
        class="ctx-chip ctx-pinned"
      >
        <i class="fa-solid fa-thumbtack"></i>
        @{{ item.title }}
        <button type="button" class="chip-x" @click="unpinWikiEntry(item.id)">×</button>
      </span>

      <span
        v-for="thread in pinnedThreadPages"
        :key="`pin-thread-${thread.id}`"
        class="ctx-chip ctx-pinned ctx-thread-pin"
        :title="`已固定线索专题：${thread.summaryL0 || thread.title}`"
      >
        <i class="fa-solid fa-diagram-project"></i>
        @线索:{{ thread.title }}
        <button type="button" class="chip-x" @click="unpinThreadEntry(thread.id)">×</button>
      </span>

      <span
        v-for="item in visibleAutoWikiChips"
        :key="`auto-${item.entry.id}`"
        class="ctx-chip ctx-auto"
        :title="item.matchedKeyword ? `自动关联：命中「${item.matchedKeyword}」` : '自动关联词条'"
      >
        {{ item.entry.title }}
        <button type="button" class="chip-x" @click="dismissAutoWiki(item.entry.id)">×</button>
      </span>

      <div class="pin-dropdown-wrap">
        <button type="button" class="ctx-chip ctx-action" @click="showPinMenu = !showPinMenu">
          + @引用设定
        </button>
        <div v-if="showPinMenu" class="pin-menu-popover">
          <input v-model="pinSearch" class="pin-search-input" placeholder="搜索人物、设定或线索…" />
          <div class="pin-section-label">故事线索</div>
          <div v-if="filteredThreadCandidates.length === 0" class="pin-empty">暂无可引用线索</div>
          <button
            v-for="cand in filteredThreadCandidates"
            :key="`thread-${cand.id}`"
            type="button"
            class="pin-option"
            @click="pinThreadEntry(cand.id)"
          >
            @线索: {{ cand.title }}
          </button>

          <div class="pin-section-label">百科词条</div>
          <div v-if="filteredPinCandidates.length === 0" class="pin-empty">暂无可引用词条</div>
          <button
            v-for="cand in filteredPinCandidates"
            :key="cand.id"
            type="button"
            class="pin-option"
            @click="pinWikiEntry(cand.id)"
          >
            {{ cand.title }}
          </button>
        </div>
      </div>

      <label class="ctx-chip ctx-toggle" title="关闭后 AI 只参考已定稿章节，不参考未定稿草稿">
        <input v-model="store.includeDraftOverlay" type="checkbox" />
        <span>{{ store.includeDraftOverlay ? '含草稿记忆' : '仅看已定稿' }}</span>
      </label>
    </div>

    <div class="input-toolbar">
      <div class="toolbar-left">
        <!-- 3 项通俗中文创作模式（底层自动路由角色与通道） -->
        <div class="posture-pills" role="group" aria-label="AI 协助模式">
          <button
            type="button"
            class="posture-btn"
            :class="{ active: currentPosture === 'DISCUSS' }"
            @click="setPosture('DISCUSS')"
          >
            聊剧情
          </button>
          <button
            type="button"
            class="posture-btn"
            :class="{ active: currentPosture === 'DRAFT' }"
            @click="setPosture('DRAFT')"
          >
            帮我写
          </button>
          <button
            type="button"
            class="posture-btn"
            :class="{ active: currentPosture === 'AUDIT' }"
            @click="setPosture('AUDIT')"
          >
            帮我审
          </button>
        </div>

        <div v-if="appConfig.developerMode" class="role-selector" title="开发者：指定底层角色枚举">
          <select
            :value="activeRole"
            class="role-select"
            @change="setRole(($event.target as HTMLSelectElement).value as LogicalRole)"
          >
            <option v-for="r in roles" :key="r" :value="r">{{ r }}</option>
          </select>
        </div>
        <button v-if="store.selectedSkillName" type="button" class="intent-btn" @click="store.selectSkill(null)">
          规则：{{ store.selectedSkillName }} ×
        </button>

        <div v-if="appConfig.developerMode" class="intent-toggle">
          <button
            type="button"
            class="intent-btn"
            :class="{ active: sendIntent === 'DISCUSSION' }"
            @click="sendIntent = 'DISCUSSION'"
          >
            讨论
          </button>
          <button
            type="button"
            class="intent-btn"
            :class="{ active: sendIntent === 'BOUND_TASK' }"
            @click="sendIntent = 'BOUND_TASK'"
          >
            任务
          </button>
        </div>
      </div>

      <div v-if="appConfig.developerMode" class="working-context-pill">
        <i class="fa-solid fa-code-compare"></i>
        <span>草稿快照 v{{ workingContextStore.workingVersion }}</span>
      </div>
    </div>

    <!-- 附件预览列表 -->
    <PiAttachmentList
      :attachments="attachments"
      @remove="removeAttachment"
      @updateIntent="updateAttachmentIntent"
    />

    <!-- 输入区 -->
    <div
      class="input-box"
      :class="{ 'is-dragging': isDraggingOver }"
      @dragover.prevent="onDragOver"
      @dragleave.prevent="onDragLeave"
      @drop.prevent="onDrop"
    >
      <textarea
        v-model="inputText"
        class="pi-textarea"
        placeholder="直接说出你的想法，比如「帮我写这一场」或「看看哪里逻辑不顺」…（Enter 发送）"
        rows="2"
        :disabled="isStreaming"
        @input="onInput"
        @keydown="onKeyDown"
      ></textarea>

      <input
        ref="fileInputRef"
        type="file"
        accept=".md,.markdown,.txt"
        multiple
        style="display: none"
        @change="onFileSelected"
      />

      <div class="input-actions">
        <button
          type="button"
          class="btn-attach"
          title="添加 Markdown / 纯文本附件 (.md, .txt)"
          :disabled="isStreaming"
          @click="triggerFileInput"
        >
          <i class="fa-solid fa-paperclip"></i>
        </button>

        <button
          v-if="isStreaming"
          type="button"
          class="btn-abort"
          title="停止生成"
          @click="handleAbort"
        >
          <i class="fa-solid fa-stop"></i>
        </button>
        <button
          v-else
          type="button"
          class="btn-send"
          :disabled="!inputText.trim() && attachments.length === 0"
          title="发送 (Enter)"
          @click="handleSend()"
        >
          <i class="fa-solid fa-arrow-up"></i>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.pi-input-container {
  position: relative;
  border-top: 1px solid var(--nos-border);
  background-color: var(--nos-surface-2);
  padding: 10px 12px 12px;
}

.slash-menu {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 12px;
  right: 12px;
  background-color: var(--nos-surface-overlay);
  border: 1px solid var(--nos-border-strong);
  border-radius: var(--nos-radius-md);
  box-shadow: var(--nos-shadow-md);
  max-height: 220px;
  overflow-y: auto;
  z-index: 50;
  padding: 4px;
}

.slash-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--nos-radius-sm);
  cursor: pointer;
  font-size: 12px;
  transition: background-color 0.12s ease;

  &:hover,
  &.active {
    background-color: var(--nos-surface-3);
  }

  .cmd-name {
    font-weight: 600;
    color: var(--nos-accent);
    font-family: var(--nos-font-mono);
    white-space: nowrap;
  }

  .cmd-desc {
    color: var(--nos-text-secondary);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.input-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-bottom: 8px;
  font-size: 11px;
}

.toolbar-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.role-selector {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.pi-context-chips-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-bottom: 6px;
}

.ctx-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
}

.ctx-pinned {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent-border);
  color: var(--nos-accent);
}

.ctx-action {
  cursor: pointer;
}

.ctx-toggle {
  margin-left: auto;
  cursor: pointer;
}

.chip-x {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
}

.pin-dropdown-wrap {
  position: relative;
}

.pin-menu-popover {
  position: absolute;
  bottom: 100%;
  left: 0;
  margin-bottom: 4px;
  width: 230px;
  max-height: 260px;
  overflow-y: auto;
  z-index: 25;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 6px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.16);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pin-section-label {
  font-size: 10px;
  font-weight: 700;
  color: var(--nos-text-muted);
  padding: 4px 4px 1px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.pin-search-input {
  width: 100%;
  padding: 4px 6px;
  font-size: 11px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-xs);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
}

.pin-option {
  text-align: left;
  font-size: 12px;
  padding: 4px 6px;
  border: none;
  background: transparent;
  color: var(--nos-text-primary);
  border-radius: var(--nos-radius-xs);
  cursor: pointer;
}

.pin-option:hover {
  background: var(--nos-accent-bg);
}

.pin-empty {
  font-size: 11px;
  color: var(--nos-text-muted);
  padding: 4px;
}

.posture-pills {
  display: inline-flex;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-pill);
  overflow: hidden;
  background: var(--nos-surface-2);
}

.posture-btn {
  border: none;
  background: transparent;
  color: var(--nos-text-secondary);
  font-size: 11px;
  font-weight: 600;
  padding: 4px 9px;
  cursor: pointer;
}

.posture-btn.active {
  background: var(--nos-accent);
  color: var(--nos-on-accent);
}

.role-label {
  color: var(--nos-text-muted);
  font-weight: 500;
}

.role-select {
  background-color: var(--nos-surface-1);
  color: var(--nos-text-primary);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  font-family: var(--nos-font-mono);
  cursor: pointer;
  outline: none;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover,
  &:focus {
    border-color: var(--nos-accent);
  }
}

.intent-toggle {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  background-color: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  gap: 2px;
}

.intent-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--nos-text-secondary);
  font-size: 11px;
  font-weight: 500;
  font-family: var(--nos-font-ui);
  padding: 2px 8px;
  border-radius: var(--nos-radius-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;

  &:hover:not(.active) {
    color: var(--nos-text-primary);
    background-color: var(--nos-surface-2);
  }

  &.active {
    background-color: var(--nos-accent-bg);
    color: var(--nos-accent);
    border-color: var(--nos-accent-border);
    font-weight: 600;
  }
}

.working-context-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-pill);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border-subtle);
  font-size: 10px;
  font-family: var(--nos-font-mono);
  color: var(--nos-text-muted);
  white-space: nowrap;
}

.input-box {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  background-color: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 8px 10px;
  box-shadow: var(--nos-shadow-xs);
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;

  &:focus-within {
    border-color: var(--nos-accent);
    box-shadow: 0 0 0 3px var(--nos-accent-bg);
  }

  &.is-dragging {
    border-color: var(--nos-accent);
    border-style: dashed;
    background-color: var(--nos-accent-bg);
  }
}

.pi-textarea {
  flex: 1;
  background: transparent;
  border: none;
  box-shadow: none;
  padding: 2px 0;
  color: var(--nos-text-primary);
  font-family: var(--nos-font-ui);
  font-size: 13px;
  line-height: 1.5;
  resize: none;
  outline: none;
  min-height: 44px;
  max-height: 160px;
  overflow-y: auto;

  &::placeholder {
    color: var(--nos-text-muted);
  }
}

.input-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.btn-attach {
  width: 30px;
  height: 30px;
  border-radius: var(--nos-radius-sm);
  background: transparent;
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  transition: all 0.14s ease;

  &:hover:not(:disabled) {
    background-color: var(--nos-surface-2);
    color: var(--nos-text-primary);
    border-color: var(--nos-border-strong);
  }

  &:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
}

.btn-send {
  width: 30px;
  height: 30px;
  border-radius: var(--nos-radius-sm);
  background-color: var(--btn-primary-bg);
  border: 1px solid var(--btn-primary-bg);
  color: var(--btn-primary-color);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  transition: all 0.14s ease;

  &:hover:not(:disabled) {
    background-color: var(--btn-primary-hover-bg);
    border-color: var(--btn-primary-hover-bg);
  }

  &:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
}

.btn-abort {
  width: 30px;
  height: 30px;
  border-radius: var(--nos-radius-sm);
  background-color: var(--state-danger-strong-bg);
  border: none;
  color: var(--state-danger-strong-on);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
}
</style>
