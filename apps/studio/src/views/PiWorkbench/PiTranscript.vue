<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore, type WorkbenchDeliveryTarget } from '@/stores/workbench-delivery'
import { useAppConfigStore } from '@/stores/app-config'
import NosToolCard from '@/components/nos/NosToolCard.vue'
import NosArtifactCard from '@/components/nos/NosArtifactCard.vue'
import type { NarrativeArtifact } from '@narrative-os/studio/http'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  extractBeatCardDraftFromPi,
  extractCleanManuscript,
  extractWikiMaterializeDraftFromPi,
  isPiErrorOrRawToolBubble,
  renderPiMarkdown,
} from '@/utils/pi-content-format'

const router = useRouter()
const route = useRoute()
const store = usePiWorkbenchStore()
const workingContextStore = useWorkingContextStore()
const deliveryStore = useWorkbenchDeliveryStore()
const appConfig = useAppConfigStore()

const openDeliveryMenuIndex = ref<number | null>(null)

const deliverMessageToLeft = (
  entryContent: string,
  target: WorkbenchDeliveryTarget,
  index: number
) => {
  const selected = window.getSelection()?.toString()?.trim()
  const rawPayload = selected && entryContent.includes(selected) ? selected : entryContent
  const beatDraft = target === 'beat_card_apply_draft' ? extractBeatCardDraftFromPi(entryContent) : null
  const payloadText =
    (target === 'editor_replace_chapter_and_consolidate' ||
      target === 'editor_append_chapter' ||
      target === 'editor_insert_cursor') &&
    !selected
      ? extractCleanManuscript(rawPayload)
      : rawPayload
  const headline = payloadText.split(/\r?\n/)[0]?.replace(/^#+\s*/, '').trim().slice(0, 28)
  const entryScope = store.activeSessionId
    ? store.messageScopeBySessionAndIndex[store.activeSessionId]?.[index]
    : undefined
  const targetProjectId = entryScope?.projectId ?? workingContextStore.projectId
  const targetBranchId = entryScope?.branchId ?? workingContextStore.branchId
  const targetChapterId =
    entryScope?.chapterId ??
    (workingContextStore.focusedObjectType === 'CHAPTER' ? workingContextStore.focusedObjectId : undefined)

  deliveryStore.enqueueDelivery({
    target,
    text: payloadText,
    ...(targetProjectId ? { projectId: targetProjectId } : {}),
    ...(targetBranchId ? { branchId: targetBranchId } : {}),
    ...(targetChapterId ? { chapterId: targetChapterId } : {}),
    ...(beatDraft ? { beatCardDraft: beatDraft } : {}),
    ...(target === 'wiki_create_or_append' ? { title: headline || 'AI 构思设定' } : {}),
    ...(target === 'wiki_thread_create' ? { title: headline || 'Pi 对话线索专题' } : {}),
  })
  openDeliveryMenuIndex.value = null
  if (
    target === 'wiki_thread_create' &&
    workingContextStore.projectId &&
    workingContextStore.branchId &&
    route?.name !== 'NarrativeExplore'
  ) {
    void router?.push({
      name: 'NarrativeExplore',
      params: {
        projectId: workingContextStore.projectId,
        branchId: workingContextStore.branchId,
      },
    })
  }
}

const materializingIndex = ref<number | null>(null)

const materializeStructuredWiki = async (entryContent: string, index: number) => {
  const scope =
    workingContextStore.projectId && workingContextStore.branchId
      ? { projectId: workingContextStore.projectId, branchId: workingContextStore.branchId }
      : null
  if (!scope) {
    ElMessage.warning('请先打开一部作品，再将设定沉淀到左侧百科。')
    return
  }
  const items = extractWikiMaterializeDraftFromPi(entryContent)
  if (items.length === 0) return
  materializingIndex.value = index
  let savedCount = 0
  try {
    for (const item of items) {
      const tagPrefix = item.tags.length > 0 ? `标签：${item.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')}\n\n` : ''
      await narrativeOsClient.upsertTemporalWikiEntry({
        projectId: scope.projectId,
        branchId: scope.branchId,
        title: item.title,
        category: item.category,
        aliases: [...item.aliases, ...item.tags.filter((t) => t.length >= 2)],
        summaryL0: item.summaryL0,
        contentMarkdown: `${tagPrefix}${item.body}`,
        authorityTier: 'DRAFT',
        visibility: item.hidden ? 'SPOILER_HIDDEN' : 'PUBLIC',
        strictLint: false,
        ...(item.hidden && item.revealChapter !== undefined ? { revealChapterOrder: item.revealChapter } : {}),
        ...(item.hidden && item.safeSummary ? { safeSummaryPrompt: item.safeSummary } : {}),
      })
      savedCount += 1
    }
    ElMessage.success(`已一键沉淀 ${savedCount} 项设定到左侧百科（无需手打）！`)
  } catch (err) {
    ElMessage.error(`沉淀设定失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    materializingIndex.value = null
  }
}

const inferSmartFreeformTitle = (cleaned: string): string => {
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const heading = lines.find((l) => /^#{1,4}\s+/.test(l))
  if (heading) {
    return heading.replace(/^#{1,4}\s+/, '').replace(/[*【】《》：:]+/g, '').trim().slice(0, 26)
  }
  const bracketMatch = /[【《「“]([^】》」”\n]{2,22})[】》」”]/.exec(cleaned)
  if (bracketMatch?.[1]) {
    return bracketMatch[1].trim()
  }
  const fillerRe = /^(?:这个设定|太棒了|好的|收到|没问题|我已|以下|关于|非常|确实|完全)/
  const substantive = lines.find((l) => !fillerRe.test(l)) ?? lines[0] ?? '随手设定笔记'
  return substantive.replace(/^[#*\-\d.\s【《]+/, '').replace(/[】》：:*]+$/, '').trim().slice(0, 26) || '随手设定笔记'
}

const saveFreeformNoteToLeft = async (entryContent: string, index: number) => {
  const scope =
    workingContextStore.projectId && workingContextStore.branchId
      ? { projectId: workingContextStore.projectId, branchId: workingContextStore.branchId }
      : null
  if (!scope) {
    ElMessage.warning('请先打开一部作品，再保存设定笔记。')
    return
  }
  const selected = window.getSelection()?.toString()?.trim()
  const rawPayload = selected && entryContent.includes(selected) ? selected : entryContent
  const cleaned = rawPayload.replace(/```(?:json)?[\s\S]*?```/g, '').trim()
  const suggestedTitle = inferSmartFreeformTitle(cleaned)
  openDeliveryMenuIndex.value = null

  let title = suggestedTitle
  try {
    const res = await ElMessageBox.prompt('可直接使用智能提取的标题，或修改为任意词条名（不限模板）：', '存入左侧自由百科', {
      inputValue: suggestedTitle,
      confirmButtonText: '确认存入',
      cancelButtonText: '取消',
    })
    title = (res.value ?? '').trim() || suggestedTitle
  } catch {
    return
  }

  materializingIndex.value = index
  try {
    await narrativeOsClient.upsertTemporalWikiEntry({
      projectId: scope.projectId,
      branchId: scope.branchId,
      title,
      category: 'WORLD_RULE',
      aliases: ['自由笔记'],
      summaryL0: cleaned.replace(/\s+/g, ' ').slice(0, 90),
      contentMarkdown: cleaned,
      authorityTier: 'DRAFT',
      visibility: 'PUBLIC',
      strictLint: false,
    })
    ElMessage.success(`已直接存入左侧自由百科：《${title}》`)
  } catch (err) {
    ElMessage.error(`存入左侧百科失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    materializingIndex.value = null
  }
}

const transcriptContainer = ref<HTMLElement | null>(null)

const history = computed(() => store.activeHistory)
const historicalToolResults = computed(() => new Map(history.value
  .filter((entry) => entry.role === 'tool' && entry.toolCallId)
  .map((entry) => [entry.toolCallId!, entry.toolError ? 'error' : 'success'] as const)))
const streamingText = computed(() => store.currentStreamingText)
const streamingTools = computed(() => store.currentStreamingTools)
const isStreaming = computed(() => store.isCurrentStreaming)
const applyFeedback = ref<Record<string, string>>({})

const sessionArtifacts = computed(() => {
  if (!store.activeSessionId) return []
  return workingContextStore.artifacts.filter(
    (a) => a.sessionId === store.activeSessionId
  )
})

const scrollToBottom = async () => {
  await nextTick()
  if (transcriptContainer.value) {
    transcriptContainer.value.scrollTop = transcriptContainer.value.scrollHeight
  }
}

watch([() => history.value.length, streamingText, () => streamingTools.value.length], () => {
  scrollToBottom()
})

const handleApplyArtifact = async (artifact: NarrativeArtifact, selectedChanges?: Record<string, boolean>) => {
  try {
    const result = await store.applyArtifact(artifact, selectedChanges)
    applyFeedback.value[artifact.artifactId] = result.success ? '' : (result.message ?? '应用未完成，请检查工作副本与提案状态。')
  } catch (error) {
    applyFeedback.value[artifact.artifactId] = error instanceof Error ? error.message : String(error)
  }
}

const handleDismissArtifact = async (artifact: NarrativeArtifact) => {
  try {
    await narrativeOsClient.updateArtifactState(artifact.artifactId, 'DISMISSED')
    workingContextStore.updateArtifactState(artifact.artifactId, 'DISMISSED')
  } catch (error) {
    applyFeedback.value[artifact.artifactId] = error instanceof Error ? error.message : String(error)
  }
}

const handleDiscussArtifact = (artifact: NarrativeArtifact) => {
  store.setInputDraft(`针对提案【${artifact.title}】，我们继续探讨以下方面的调整：`)
}

const quickStarters = [
  { label: '整理世界观与设定规则', prompt: '请梳理当前作品的核心世界观规则，先给我带来源的设定候选：' },
  { label: '推演分卷与章节大纲', prompt: '请结合当前设定规划第一卷的核心冲突与前十章大纲提案：' },
  { label: '润色与节奏审评', prompt: '请审阅当前章节草稿的节奏、人物动机与伏笔连贯性：' }
]

const applyQuickStarter = (prompt: string) => {
  store.setInputDraft(prompt)
}
</script>

<template>
  <div ref="transcriptContainer" class="pi-transcript-scroll">
    <div v-if="history.length === 0 && !isStreaming" class="pi-empty-state">
      <div class="empty-icon">
        <i class="fa-solid fa-wand-magic-sparkles"></i>
      </div>
      <div class="empty-title">AI 创作助手</div>
      <div class="empty-desc">
        直接用口语聊剧情、写段落或审文稿，也可以拖入设定资料（.md / .txt）。AI 生成的内容会先由您确认，再写入正文。
      </div>
      <div class="starter-chips">
        <button
          v-for="item in quickStarters"
          :key="item.label"
          type="button"
          class="starter-chip"
          @click="applyQuickStarter(item.prompt)"
        >
          <i class="fa-solid fa-sparkles"></i>
          <span>{{ item.label }}</span>
        </button>
      </div>
    </div>

    <!-- 历史消息 -->
    <div v-for="(entry, index) in history" :key="index" class="message-row" :class="entry.role">
      <div class="message-avatar">
        <i v-if="entry.role === 'user'" class="fa-solid fa-user"></i>
        <i v-else class="fa-solid fa-brain"></i>
      </div>

      <div class="message-content">
        <div class="message-header">
          <span class="message-sender">{{ entry.role === 'user' ? '作者' : 'AI 助手' }}</span>
          <span v-if="entry.timestamp" class="message-time">
            {{ new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }}
          </span>
        </div>

        <template v-if="entry.content">
          <div
            v-if="entry.role === 'assistant' && isPiErrorOrRawToolBubble(entry.content)"
            class="message-body error-bubble-body"
          >
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span>{{ entry.content }}</span>
          </div>
          <div
            v-else-if="entry.role === 'assistant'"
            class="message-body markdown-prose"
            v-html="renderPiMarkdown(entry.content).html"
          ></div>
          <div v-else class="message-body">
            {{ entry.content }}
          </div>
          <details v-if="appConfig.developerMode && entry.role === 'assistant' && renderPiMarkdown(entry.content).rawJson" class="raw-json-details">
            <summary>查看原始 JSON 结构</summary>
            <pre>{{ renderPiMarkdown(entry.content).rawJson }}</pre>
          </details>
        </template>

        <!-- Channel B: 零 Token 手动投送到左侧工作区（报错/原始工具输出不显示入稿按钮） -->
        <div v-if="entry.role === 'assistant' && entry.content && !isPiErrorOrRawToolBubble(entry.content)" class="delivery-bar">
          <button
            v-if="extractWikiMaterializeDraftFromPi(entry.content).length > 0"
            type="button"
            class="delivery-trigger-btn delivery-primary-btn"
            :disabled="materializingIndex === index"
            title="将刚才聊定的结构化设定直接一键写入左侧百科，无需手打"
            @click="materializeStructuredWiki(entry.content, index)"
          >
            <i class="fa-solid fa-book-bookmark"></i>
            {{ materializingIndex === index ? '正在沉淀…' : `一键沉淀 ${extractWikiMaterializeDraftFromPi(entry.content).length} 项设定到左侧百科` }}
          </button>
          <button
            v-if="extractBeatCardDraftFromPi(entry.content)"
            type="button"
            class="delivery-trigger-btn delivery-primary-btn"
            title="将 Pi 给出的细纲卡建议差异投送到写字台细纲卡"
            @click="deliverMessageToLeft(entry.content, 'beat_card_apply_draft', index)"
          >
            <i class="fa-solid fa-list-check"></i> 采纳到本章细纲卡
          </button>
          <button
            v-if="entry.content.length >= 260"
            type="button"
            class="delivery-trigger-btn delivery-primary-btn"
            title="将此段正文写入当前章节草稿并自动保存、提炼记忆与硬状态"
            @click="deliverMessageToLeft(entry.content, 'editor_replace_chapter_and_consolidate', index)"
          >
            <i class="fa-solid fa-bolt"></i> 一键入稿并更新记忆
          </button>
          <button
            type="button"
            class="delivery-trigger-btn"
            title="将此回复（或气泡中选中的文本）直接投送到左侧工作区"
            @click="openDeliveryMenuIndex = openDeliveryMenuIndex === index ? null : index"
          >
            <i class="fa-solid fa-share-from-square"></i> 投送到左侧 ▾
          </button>
          <div
            v-if="openDeliveryMenuIndex === index"
            class="delivery-dropdown"
            :class="{ 'open-upward': index >= history.length - 2 }"
          >
            <button type="button" @click="saveFreeformNoteToLeft(entry.content, index)">
              直接存入左侧自由百科（不离场）
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'editor_replace_chapter_and_consolidate', index)">
              整章覆盖入稿并更新记忆
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'editor_insert_cursor', index)">
              插入写作台光标处
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'editor_append_chapter', index)">
              追加到本章末尾
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'editor_replace_selection', index)">
              替换写作台选区
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'wiki_create_or_append', index)">
              打开百科页编辑并追加
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'plan_add_beat', index)">
              添加到当前章大纲节拍
            </button>
            <button type="button" @click="deliverMessageToLeft(entry.content, 'wiki_thread_create', index)">
              存为常驻线索专题页
            </button>
          </div>
        </div>

        <!-- 历史工具调用展示 -->
        <div v-if="entry.toolCalls && entry.toolCalls.length > 0" class="tool-calls-container">
          <NosToolCard
            v-for="tc in entry.toolCalls"
            :key="tc.id"
            :tool-call-id="tc.id"
            :name="tc.name"
            :args="tc.arguments"
            :status="historicalToolResults.get(tc.id) ?? 'running'"
          />
        </div>
      </div>
    </div>

    <!-- 实时流式响应 -->
    <div v-if="isStreaming" class="message-row assistant streaming">
      <div class="message-avatar">
        <i class="fa-solid fa-brain fa-pulse"></i>
      </div>
      <div class="message-content">
        <div class="message-header">
          <span class="message-sender">AI 助手正在思考…</span>
        </div>

        <!-- 实时执行工具卡片 -->
        <div v-if="streamingTools.length > 0" class="tool-calls-container">
          <NosToolCard
            v-for="tool in streamingTools"
            :key="tool.toolCallId"
            :tool-call-id="tool.toolCallId"
            :name="tool.name"
            :args="tool.args"
            :result="tool.result"
            :status="tool.status"
            :error="tool.error"
          />
        </div>

        <div
          v-if="streamingText"
          class="message-body streaming-prose markdown-prose"
          v-html="renderPiMarkdown(streamingText).html"
        ></div>
      </div>
    </div>

    <!-- 产出的提案卡片 -->
    <div v-if="sessionArtifacts.length > 0" class="artifacts-container">
      <div class="artifacts-title">
        <i class="fa-solid fa-shapes"></i> AI 建议修改
      </div>
      <NosArtifactCard
        v-for="artifact in sessionArtifacts"
        :key="artifact.artifactId"
        :artifact="artifact"
        :current-working-version="workingContextStore.workingVersion"
        :feedback="applyFeedback[artifact.artifactId]"
        @apply="handleApplyArtifact"
        @dismiss="handleDismissArtifact"
        @discuss="handleDiscussArtifact"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.pi-transcript-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background-color: var(--nos-surface-1);
}

.pi-empty-state {
  margin: auto;
  text-align: center;
  max-width: 288px;
  padding: 24px 8px;
  display: flex;
  flex-direction: column;
  align-items: center;

  .empty-icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    background: var(--nos-accent-bg);
    border: 1px solid var(--nos-accent-border);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    color: var(--nos-accent);
    margin-bottom: 12px;
  }

  .empty-title {
    font-weight: 700;
    font-size: 15px;
    font-family: var(--nos-font-manuscript);
    color: var(--nos-text-primary);
    margin-bottom: 6px;
  }

  .empty-desc {
    font-size: 12px;
    color: var(--nos-text-secondary);
    line-height: 1.6;
    margin-bottom: 16px;

    code {
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--nos-surface-2);
      border: 1px solid var(--nos-border);
      color: var(--nos-accent);
      font-size: 11px;
    }
  }
}

.starter-chips {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.starter-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 11px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  font-size: 12px;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: all 0.14s ease;

  i {
    font-size: 11px;
    color: var(--nos-accent);
  }

  &:hover {
    background: var(--nos-accent-bg);
    border-color: var(--nos-accent-border);
    color: var(--nos-accent);
  }
}

.message-row {
  display: flex;
  gap: 8px;
  max-width: 100%;
  align-items: flex-start;

  &.user {
    flex-direction: row-reverse;

    .message-avatar {
      background-color: var(--nos-accent-bg);
      color: var(--nos-accent);
      border-color: var(--nos-accent-border);
    }

    .message-content {
      background-color: var(--nos-accent-bg);
      border: 1px solid var(--nos-accent-border);
      border-radius: var(--nos-radius-md);
      border-top-right-radius: 2px;
    }

    .message-header {
      justify-content: flex-end;
    }
  }

  &.assistant {
    .message-content {
      background-color: var(--nos-surface-2);
      border-radius: var(--nos-radius-md);
      border-top-left-radius: 2px;
      border: 1px solid var(--nos-border);
    }
  }
}

.message-avatar {
  width: 26px;
  height: 26px;
  min-width: 26px;
  border-radius: 7px;
  background-color: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--nos-text-secondary);
  margin-top: 2px;
}

.message-content {
  flex: 1;
  min-width: 0;
  max-width: calc(100% - 34px);
  padding: 8px 11px;
  font-size: 13px;
  line-height: 1.6;
}

.message-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.markdown-prose {
  white-space: normal;
  word-break: break-word;

  :deep(p) {
    margin: 0 0 0.55em;
    &:last-child {
      margin-bottom: 0;
    }
  }
  :deep(h1), :deep(h2), :deep(h3), :deep(h4) {
    margin: 0.7em 0 0.35em;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--nos-text-primary);
  }
  :deep(ul), :deep(ol) {
    margin: 0.35em 0 0.55em;
    padding-left: 18px;
  }
  :deep(blockquote) {
    margin: 0.45em 0;
    padding: 4px 10px;
    border-left: 3px solid var(--nos-accent);
    background: var(--nos-surface-1);
    color: var(--nos-text-secondary);
  }
  :deep(table) {
    width: 100%;
    border-collapse: collapse;
    margin: 0.5em 0;
    font-size: 12px;
  }
  :deep(th), :deep(td) {
    border: 1px solid var(--nos-border);
    padding: 4px 7px;
    text-align: left;
  }
  :deep(code) {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    background: var(--nos-surface-1);
    padding: 1px 4px;
    border-radius: 3px;
  }
}

.raw-json-details {
  margin-top: 6px;
  font-size: 11px;
  color: var(--nos-text-secondary);

  summary {
    cursor: pointer;
    user-select: none;
  }

  pre {
    margin: 6px 0 0;
    padding: 8px;
    border-radius: 6px;
    background: var(--nos-surface-1);
    border: 1px solid var(--nos-border);
    overflow-x: auto;
    max-height: 200px;
    font-size: 11px;
  }
}

.message-sender {
  font-weight: 600;
  color: var(--nos-text-primary);
}

.message-time {
  color: var(--nos-text-muted);
  font-family: var(--nos-font-mono);
  font-size: 10px;
}

.message-body {
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--nos-text-primary);
}

.typing-cursor {
  display: inline-block;
  width: 2px;
  height: 14px;
  background-color: var(--nos-accent);
  vertical-align: middle;
  animation: blink 0.8s infinite;
}

@keyframes blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0; }
}

.artifacts-container {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--nos-border);

  .artifacts-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--nos-text-secondary);
    margin-bottom: 8px;
    display: flex;
    align-items: center;
    gap: 6px;

    i {
      color: var(--nos-accent);
    }
  }
}

.delivery-bar {
  position: relative;
  margin-top: 6px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.delivery-trigger-btn {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
  cursor: pointer;
}

.delivery-trigger-btn:hover {
  border-color: var(--nos-accent);
  color: var(--nos-accent);
}

.delivery-primary-btn {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent-border);
  color: var(--nos-accent);
  font-weight: 600;
}

.error-bubble-body {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--nos-radius-sm);
  background: rgba(220, 38, 38, 0.08);
  border: 1px solid rgba(220, 38, 38, 0.25);
  color: #b91c1c;
  font-size: 12px;
  line-height: 1.5;

  i {
    margin-top: 2px;
    flex-shrink: 0;
  }
}

.delivery-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 30;
  margin-top: 4px;
  min-width: 190px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.16);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;

  &.open-upward {
    top: auto;
    bottom: calc(100% + 4px);
    margin-top: 0;
  }
}

.delivery-dropdown button {
  text-align: left;
  font-size: 12px;
  padding: 6px 10px;
  border: none;
  background: transparent;
  color: var(--nos-text-primary);
  border-radius: var(--nos-radius-xs);
  cursor: pointer;
}

.delivery-dropdown button:hover {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}
</style>
