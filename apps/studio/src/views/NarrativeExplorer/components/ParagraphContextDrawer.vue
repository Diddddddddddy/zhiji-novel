<template>
  <Teleport to="body">
    <div v-if="visible" class="ctx-backdrop" @click.self="emit('close')">
      <aside class="ctx-drawer" aria-label="段落上下文核对抽屉">
        <header class="ctx-header">
          <div>
            <p class="ctx-eyebrow">VERBATIM PARAGRAPH CONTEXT</p>
            <h3>
              Ch{{ result?.chapterOrder ?? target?.chapterOrder }}#P{{ target?.paragraphIndex }}
              <span class="ctx-chap-title">{{ result?.chapterTitle ?? target?.chapterTitle }}</span>
            </h3>
          </div>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="emit('close')">
            <i class="fa-solid fa-xmark"></i> 关闭
          </button>
        </header>

        <div class="ctx-body">
          <div v-if="loading" class="ctx-state">正在读取前后文原话…</div>
          <div v-else-if="error" class="ctx-state ctx-error">
            <span>{{ error }}</span>
            <button type="button" class="ctx-retry-btn" @click="loadContext()">重试</button>
          </div>
          <div v-else-if="result && result.paragraphs.length > 0" class="ctx-paragraphs">
            <article
              v-for="p in result.paragraphs"
              :key="p.paragraphIndex"
              class="ctx-para"
              :class="{ 'is-target': p.paragraphIndex === result.targetParagraphIndex }"
            >
              <div class="ctx-para-meta">
                <span class="ctx-para-badge">Ch{{ p.chapterOrder }}#P{{ p.paragraphIndex }}</span>
                <span v-if="p.paragraphIndex === result.targetParagraphIndex" class="ctx-target-tag">命中段</span>
              </div>
              <p class="ctx-para-text" v-html="highlightHtml(p.text)"></p>
            </article>
          </div>
          <div v-else class="ctx-state">暂未检索到对应段落内容。</div>
        </div>

        <footer class="ctx-footer">
          <button
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :disabled="!targetParagraph"
            @click="sendTargetToPi"
          >
            <i class="fa-solid fa-paper-plane"></i>
            带 Ch#P 证据发给右侧 Pi
          </button>
          <button
            type="button"
            class="ink-btn ink-btn-primary ink-btn-sm"
            :disabled="!target"
            @click="jumpToEditor"
          >
            <i class="fa-solid fa-arrow-up-right-from-square"></i>
            在编辑器中定位该段
          </button>
        </footer>
      </aside>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  narrativeOsClient,
  type NovelGraphParagraphContextResult
} from '@/services/narrative-os-client'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'

export interface ParagraphDrawerTarget {
  chapterId: string
  chapterOrder: number
  chapterTitle: string
  paragraphIndex: number
  matchedTerms?: readonly string[]
}

const props = defineProps<{
  visible: boolean
  projectId: string
  branchId: string
  includeDraftOverlay: boolean
  target: ParagraphDrawerTarget | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'jump-editor', payload: { chapterId: string; chapterOrder: number; paragraphIndex: number; snippet?: string }): void
}>()

const piStore = usePiWorkbenchStore()
const deliveryStore = useWorkbenchDeliveryStore()

const loading = ref(false)
const error = ref('')
const result = ref<NovelGraphParagraphContextResult | null>(null)

const targetParagraph = computed(() => {
  if (!result.value) return null
  return result.value.paragraphs.find((p) => p.paragraphIndex === result.value?.targetParagraphIndex) ?? null
})

const escapeHtml = (str: string) =>
  str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

const highlightHtml = (text: string) => {
  let html = escapeHtml(text)
  const terms = (props.target?.matchedTerms ?? []).filter((t) => t.trim().length >= 2)
  for (const term of terms) {
    const escaped = escapeHtml(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    html = html.replace(new RegExp(escaped, 'g'), (m) => `<mark class="ctx-mark">${m}</mark>`)
  }
  return html
}

let contextReqSeq = 0
const loadContext = async () => {
  if (!props.visible || !props.target || !props.projectId || !props.branchId) return
  const reqId = ++contextReqSeq
  const targetChapterId = props.target.chapterId
  const targetPara = props.target.paragraphIndex
  loading.value = true
  error.value = ''
  result.value = null
  try {
    const res = await narrativeOsClient.getParagraphContext({
      projectId: props.projectId,
      branchId: props.branchId,
      chapterId: targetChapterId,
      paragraphIndex: targetPara,
      window: 3,
      includeDraftOverlay: props.includeDraftOverlay,
    })
    if (reqId !== contextReqSeq || props.target?.chapterId !== targetChapterId || props.target?.paragraphIndex !== targetPara) return
    result.value = res
  } catch (err: any) {
    if (reqId !== contextReqSeq) return
    error.value = err?.message || '读取段落上下文失败'
  } finally {
    if (reqId === contextReqSeq) loading.value = false
  }
}

watch(
  () => [props.visible, props.target?.chapterId, props.target?.paragraphIndex, props.includeDraftOverlay] as const,
  () => {
    void loadContext()
  },
  { immediate: true }
)

const sendTargetToPi = () => {
  if (!targetParagraph.value || !props.target) return
  const label = `Ch${props.target.chapterOrder}#P${props.target.paragraphIndex}`
  deliveryStore.sendEditorSelectionToPi({
    action: 'discuss',
    selectedText: `[${label} · ${props.target.chapterTitle}]\n${targetParagraph.value.text}`,
    chapterId: props.target.chapterId,
    chapterTitle: props.target.chapterTitle,
  })
  piStore.openDock()
  emit('close')
}

const jumpToEditor = () => {
  if (!props.target) return
  emit('jump-editor', {
    chapterId: props.target.chapterId,
    chapterOrder: props.target.chapterOrder,
    paragraphIndex: props.target.paragraphIndex,
    ...(targetParagraph.value?.text ? { snippet: targetParagraph.value.text.slice(0, 48) } : {}),
  })
  emit('close')
}
</script>

<style scoped>
.ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.36);
  display: flex;
  justify-content: flex-end;
}

.ctx-drawer {
  width: min(520px, 94vw);
  height: 100%;
  background: var(--nos-surface-1);
  border-left: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  box-shadow: -8px 0 28px rgba(0, 0, 0, 0.18);
}

.ctx-header {
  padding: 16px 18px;
  border-bottom: 1px solid var(--nos-border);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.ctx-eyebrow {
  margin: 0 0 4px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--nos-accent);
}

.ctx-header h3 {
  margin: 0;
  font-size: 16px;
  color: var(--nos-text-primary);
}

.ctx-chap-title {
  margin-left: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--nos-text-secondary);
}

.ctx-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 18px;
}

.ctx-state {
  font-size: 13px;
  color: var(--nos-text-secondary);
  padding: 20px 0;
}

.ctx-error {
  color: var(--state-danger-on, #b91c1c);
}

.ctx-paragraphs {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ctx-para {
  padding: 10px 12px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
}

.ctx-para.is-target {
  border-color: var(--nos-accent);
  background: var(--nos-accent-bg);
}

.ctx-para-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.ctx-para-badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 700;
  color: var(--nos-accent);
}

.ctx-target-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--nos-accent);
  color: #fff;
}

.ctx-para-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--nos-text-primary);
  white-space: pre-wrap;
}

:deep(.ctx-mark) {
  background: rgba(245, 158, 11, 0.28);
  color: inherit;
  padding: 0 2px;
  border-radius: 3px;
}

.ctx-footer {
  padding: 12px 18px;
  border-top: 1px solid var(--nos-border);
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
</style>
