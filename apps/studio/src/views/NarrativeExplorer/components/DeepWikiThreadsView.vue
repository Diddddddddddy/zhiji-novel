<template>
  <div class="deepwiki-threads-shell">
    <aside class="threads-sidebar">
      <div class="sidebar-top">
        <div class="sidebar-title-row">
          <h3><i class="fa-solid fa-layer-group"></i> 线索专题目录</h3>
          <span class="count-pill">{{ threads.length }} 篇</span>
        </div>

        <div class="sidebar-action-grid">
          <button
            type="button"
            class="ink-btn ink-btn-primary ink-btn-sm"
            :disabled="discovering || !projectId || !branchId"
            @click="runDiscoverThreads"
          >
            <i class="fa-solid fa-wand-magic-sparkles" :class="{ 'fa-spin': discovering }"></i>
            {{ discovering ? '扫描全书中…' : 'AI 扫描发现本书线索' }}
          </button>

          <button
            v-if="staleCount > 0"
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :disabled="compilingAll"
            @click="recompileAllStale"
          >
            <i class="fa-solid fa-arrows-rotate" :class="{ 'fa-spin': compilingAll }"></i>
            {{ compilingAll ? '增量编译中…' : `刷新过期线索 (${staleCount})` }}
          </button>

          <button
            type="button"
            class="ink-btn ink-btn-outline ink-btn-sm"
            @click="openCreator()"
          >
            <i class="fa-solid fa-plus"></i>
            自定义线索
          </button>
        </div>

        <label class="overlay-toggle-row" title="开启后编译线索时会纳入尚未入典的前文初稿演化">
          <input v-model="includeDraftOverlay" type="checkbox" />
          <span>{{ includeDraftOverlay ? '包含未入典初稿进展' : '仅统计已入典正典' }}</span>
        </label>
      </div>

      <div v-if="loading" class="sidebar-empty">正在加载线索专题目录…</div>
      <div v-else-if="threads.length === 0" class="sidebar-empty">
        <p>尚未建立线索专题页。</p>
        <p class="hint">可点击上方“AI 扫描发现本书线索”按现有设定与章节脉络自动提炼，或手工建立一条线索。</p>
      </div>

      <ul v-else class="thread-toc-list">
        <li v-for="t in threads" :key="t.id">
          <button
            type="button"
            class="thread-toc-item"
            :class="{ active: activeThread?.id === t.id && !showCreator }"
            @click="selectThread(t.id)"
          >
            <div class="toc-item-head">
              <span class="origin-tag" :class="`origin-${t.origin.toLowerCase()}`">
                {{ originLabel(t.origin) }}
              </span>
              <span v-if="t.isStale" class="stale-badge">
                有 {{ Math.max(1, t.staleChapterCount) }} 章变动待刷新
              </span>
              <span v-else class="fresh-badge">已同步</span>
            </div>
            <div class="toc-item-title">{{ t.title }}</div>
            <div class="toc-item-summary">{{ t.summaryL0 || t.focusPrompt }}</div>
          </button>
        </li>
      </ul>
    </aside>

    <main class="thread-detail-pane">
      <!-- 新建自定义线索面板 -->
      <section v-if="showCreator" class="creator-card">
        <header class="pane-header">
          <div>
            <p class="eyebrow">CUSTOM DEEPWIKI THREAD</p>
            <h3>新建自定义线索专题</h3>
          </div>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="showCreator = false">
            取消
          </button>
        </header>

        <div class="form-grid">
          <label class="field-block">
            <span>专题名称（人物弧光 / 势力暗战 / 器物因果等）</span>
            <input v-model="createForm.title" type="text" class="ink-input" placeholder="例如：黑石碎片与林渊境界代价线" />
          </label>

          <label class="field-block">
            <span>AI 追踪焦点 / 编译问题 (focusPrompt)</span>
            <textarea
              v-model="createForm.focusPrompt"
              rows="3"
              class="ink-textarea"
              placeholder="描述你想让系统围绕哪些事件、设定演变、伏笔回收进行自动梳理……"
            ></textarea>
          </label>

          <label class="field-block">
            <span>事前规划蓝图（可选，与已写实际演变对照防跑偏）</span>
            <textarea
              v-model="createForm.plannedBlueprintMarkdown"
              rows="3"
              class="ink-textarea"
              placeholder="例如：第一卷末尾暴露器物污染隐患，第二卷被迫寻找净火泉解毒……"
            ></textarea>
          </label>

          <div class="field-block">
            <span>关联 L1 设定词条 ({{ createForm.linkedWikiIds.length }} 项已选)</span>
            <div v-if="wikiEntries.length === 0" class="muted-note">当前作品暂无 L1 设定词条</div>
            <div v-else class="wiki-picker-pills">
              <button
                v-for="entry in wikiEntries"
                :key="entry.id"
                type="button"
                class="picker-pill"
                :class="{ selected: createForm.linkedWikiIds.includes(entry.id) }"
                @click="toggleCreatorWiki(entry.id)"
              >
                [[{{ entry.title }}]]
              </button>
            </div>
          </div>

          <div class="creator-actions">
            <button
              type="button"
              class="ink-btn ink-btn-primary"
              :disabled="saving || !createForm.title.trim()"
              @click="submitCreateThread(true)"
            >
              {{ saving ? '保存并编译中…' : '创建并立即 AI 编译梳理' }}
            </button>
            <button
              type="button"
              class="ink-btn ink-btn-outline"
              :disabled="saving || !createForm.title.trim()"
              @click="submitCreateThread(false)"
            >
              仅保存空白线索框架
            </button>
          </div>
        </div>
      </section>

      <!-- 空白提示 -->
      <section v-else-if="!activeThread" class="empty-detail-state">
        <i class="fa-solid fa-compass-drafting empty-hero-icon"></i>
        <h3>选择或发现一条小说线索专题</h3>
        <p>DeepWiki 将自动把长篇散落的章节演变、[[双链词条]] 与事前大纲规划编排成活体状态页面。</p>
      </section>

      <!-- 线索专题正文视图 -->
      <section v-else class="thread-view-wrap">
        <header class="detail-header">
          <div class="detail-title-area">
            <div class="badges-line">
              <span class="origin-tag" :class="`origin-${activeThread.origin.toLowerCase()}`">
                {{ originLabel(activeThread.origin) }}
              </span>
              <span class="lens-badge">
                {{ activeThread.lens === 'CRAFT_DISSECTION' ? '拆书技法透镜' : '故事状态脉络' }}
              </span>
              <span v-if="activeThread.isStale" class="stale-badge">
                有 {{ Math.max(1, activeThread.staleChapterCount) }} 章变动待刷新
              </span>
              <span v-else class="fresh-badge">编译最新</span>
            </div>
            <h2>{{ activeThread.title }}</h2>
            <p class="focus-subtitle">追踪目标：{{ activeThread.focusPrompt }}</p>
            <div v-if="linkedEntriesForActive.length > 0" class="linked-wiki-row">
              <span class="row-label">核心词条：</span>
              <button
                v-for="item in linkedEntriesForActive"
                :key="item.id"
                type="button"
                class="wikilink-pill"
                :title="`[${WIKI_CATEGORY_LABELS[item.category]}] 前往设定集查看`"
                @click="emit('select-wiki', item.id)"
              >
                [[{{ item.title }}]]
              </button>
            </div>
          </div>

          <div class="detail-header-actions">
            <button
              type="button"
              class="ink-btn ink-btn-primary ink-btn-sm"
              @click="discussInPi"
            >
              <i class="fa-solid fa-comments"></i>
              在右侧 Pi 深入讨论
            </button>
            <button
              type="button"
              class="ink-btn ink-btn-secondary ink-btn-sm"
              :disabled="compilingOne"
              @click="recompileActive"
            >
              <i class="fa-solid fa-rotate" :class="{ 'fa-spin': compilingOne }"></i>
              {{ compilingOne ? '编译中…' : '重新编译现状' }}
            </button>
            <button
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-sm"
              title="删除该线索专题页"
              @click="confirmDeleteActive"
            >
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>
        </header>

        <!-- 作者置顶批注 -->
        <section class="author-notes-card">
          <div class="card-head-row">
            <h4><i class="fa-solid fa-thumbtack"></i> 作者置顶批注 / 硬性约束（AI 重编时永不覆盖，Pin 到 Pi 后高优生效）</h4>
            <button
              type="button"
              class="ink-btn ink-btn-outline ink-btn-sm"
              :disabled="saving || !notesDirty"
              @click="saveAuthorEdits"
            >
              {{ saving ? '保存中…' : (notesDirty ? '保存批注与规划' : '已保存') }}
            </button>
          </div>
          <textarea
            v-model="editableAuthorNotes"
            rows="3"
            class="ink-textarea"
            placeholder="记录绝对不可违背的状态铁律、收束节奏警告或作者备注……"
            @input="notesDirty = true"
          ></textarea>
        </section>

        <!-- 双态对照：事前规划蓝图 vs 已写事实演变 -->
        <div class="dual-state-grid">
          <section class="state-card blueprint-card">
            <div class="card-head-row">
              <h4><i class="fa-solid fa-map"></i> 事前规划蓝图</h4>
              <span class="card-sub">Author Blueprint</span>
            </div>
            <textarea
              v-model="editableBlueprint"
              rows="6"
              class="ink-textarea"
              placeholder="在此补充这条线的预定走向、高潮回收节点……（WRITER 正文执笔时将按透视门禁自动脱敏未发生剧透）"
              @input="notesDirty = true"
            ></textarea>
          </section>

          <section class="state-card reality-card">
            <div class="card-head-row">
              <h4><i class="fa-solid fa-book-open"></i> 已写事实演变</h4>
              <span class="card-sub">Compiled Story State</span>
            </div>
            <div v-if="!activeThread.compiledActualMarkdown" class="empty-compiled">
              暂未生成正文演变汇总。点击右上角“重新编译现状”，AI 将基于各章演变记录自动梳理现状。
            </div>
            <div
              v-else
              class="compiled-markdown-body"
              v-html="renderMarkdown(activeThread.compiledActualMarkdown)"
            ></div>
          </section>
        </div>

        <!-- Mermaid 状态迁移代码视图（零外部运行时依赖） -->
        <section v-if="activeThread.mermaidDiagram" class="mermaid-card">
          <div class="card-head-row">
            <h4><i class="fa-solid fa-diagram-project"></i> 线索演化图代码 (Mermaid)</h4>
            <div class="mermaid-actions">
              <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="showMermaidCode = !showMermaidCode">
                {{ showMermaidCode ? '收起源码' : '展开源码' }}
              </button>
              <button type="button" class="ink-btn ink-btn-outline ink-btn-sm" @click="copyMermaidCode">
                复制 Mermaid
              </button>
            </div>
          </div>
          <pre v-if="showMermaidCode" class="mermaid-pre"><code>{{ activeThread.mermaidDiagram }}</code></pre>
        </section>

        <!-- 原文引证跳转芯片 -->
        <section class="citations-card">
          <div class="card-head-row">
            <h4><i class="fa-solid fa-quote-left"></i> 章节原文引证 ({{ activeThread.citations.length }})</h4>
            <span class="card-sub">点击章节芯片直达写作台正文核对</span>
          </div>
          <div v-if="activeThread.citations.length === 0" class="muted-note">
            暂未绑定章节引证；请确保已对章节执行“提炼总结”，再重新编译本线索。
          </div>
          <div v-else class="citations-grid">
            <button
              v-for="(cit, idx) in activeThread.citations"
              :key="`${cit.chapterId}-${idx}`"
              type="button"
              class="citation-chip"
              @click="jumpToCitation(cit)"
            >
              <div class="cit-top">
                <span class="cit-chap">第 {{ cit.chapterOrder }} 章 · 《{{ cit.chapterTitle }}》</span>
                <span class="tier-pill" :class="cit.authorityTier === 'CANON' ? 'tier-canon' : 'tier-draft'">
                  {{ cit.authorityTier === 'CANON' ? '定稿' : '初稿' }}
                </span>
              </div>
              <p v-if="cit.quote" class="cit-quote">“{{ cit.quote }}”</p>
            </button>
          </div>
        </section>
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  WIKI_CATEGORY_LABELS,
  type TemporalWikiEntry,
  type WikiThreadCitation,
  type WikiThreadOrigin,
  type WikiThreadPage,
} from '@narrative-os/studio/http'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { renderMarkdown } from '@/utils/markdown'

const props = defineProps<{
  projectId: string
  branchId: string
  initialThreadId?: string
}>()

const emit = defineEmits<{
  (e: 'jump-chapter', citation: WikiThreadCitation): void
  (e: 'select-wiki', wikiId: string): void
}>()

const deliveryStore = useWorkbenchDeliveryStore()
const piStore = usePiWorkbenchStore()

const threads = ref<WikiThreadPage[]>([])
const wikiEntries = ref<TemporalWikiEntry[]>([])
const activeThreadId = ref<string | null>(props.initialThreadId ?? null)
const includeDraftOverlay = ref(true)

const loading = ref(false)
const discovering = ref(false)
const compilingOne = ref(false)
const compilingAll = ref(false)
const saving = ref(false)
const showCreator = ref(false)
const showMermaidCode = ref(true)
const notesDirty = ref(false)

const editableAuthorNotes = ref('')
const editableBlueprint = ref('')

const createForm = reactive({
  title: '',
  focusPrompt: '',
  plannedBlueprintMarkdown: '',
  linkedWikiIds: [] as string[],
})

const scope = computed(() => ({
  projectId: props.projectId,
  branchId: props.branchId,
}))

const staleCount = computed(() => threads.value.filter((t) => t.isStale).length)

const activeThread = computed(() =>
  activeThreadId.value ? threads.value.find((t) => t.id === activeThreadId.value) ?? null : null
)

const wikiMap = computed(() => new Map(wikiEntries.value.map((e) => [e.id, e])))

const linkedEntriesForActive = computed(() => {
  if (!activeThread.value) return []
  return activeThread.value.linkedWikiIds
    .map((id) => wikiMap.value.get(id))
    .filter((item): item is TemporalWikiEntry => Boolean(item))
})

const originLabel = (origin: WikiThreadOrigin) => {
  if (origin === 'AI_DISCOVERED') return 'AI 发现'
  if (origin === 'PI_PROMOTED') return 'Pi 沉淀'
  return '作者自建'
}

const syncEditableFields = (thread: WikiThreadPage | null) => {
  editableAuthorNotes.value = thread?.authorNotes ?? ''
  editableBlueprint.value = thread?.plannedBlueprintMarkdown ?? ''
  notesDirty.value = false
}

const selectThread = (id: string) => {
  showCreator.value = false
  activeThreadId.value = id
  const found = threads.value.find((t) => t.id === id) ?? null
  syncEditableFields(found)
}

const openCreator = (prefill?: { title?: string; focusPrompt?: string }) => {
  createForm.title = prefill?.title ?? ''
  createForm.focusPrompt = prefill?.focusPrompt ?? ''
  createForm.plannedBlueprintMarkdown = ''
  createForm.linkedWikiIds = []
  showCreator.value = true
}

const toggleCreatorWiki = (wikiId: string) => {
  if (createForm.linkedWikiIds.includes(wikiId)) {
    createForm.linkedWikiIds = createForm.linkedWikiIds.filter((id) => id !== wikiId)
  } else {
    createForm.linkedWikiIds = [...createForm.linkedWikiIds, wikiId]
  }
}

const consumeDeliveredThreads = async () => {
  if (!props.projectId || !props.branchId) return
  const delivered = deliveryStore.consumeDeliveriesFor(['wiki_thread_create'])
  if (delivered.length === 0) return

  let lastCreated: WikiThreadPage | null = null
  for (const item of delivered) {
    const title = (item.title || item.text.split(/\r?\n/)[0]?.slice(0, 28) || 'Pi 对话线索专题').trim()
    try {
      const saved = await narrativeOsClient.upsertWikiThreadPage({
        projectId: props.projectId,
        branchId: props.branchId,
        lens: 'STORY_STATE',
        title,
        summaryL0: item.text.slice(0, 120),
        focusPrompt: `追踪与「${title}」相关的伏笔、状态变化及人物动机演变`,
        authorNotes: item.text,
        origin: 'PI_PROMOTED',
      })
      lastCreated = saved
      ElMessage.success(`已从 Pi 对话沉淀为线索专题「${saved.title}」`)
    } catch (err: any) {
      ElMessage.error(err?.message || '沉淀线索专题失败')
    }
  }
  await loadData()
  if (lastCreated) {
    selectThread(lastCreated.id)
  }
}

const loadData = async () => {
  if (!props.projectId || !props.branchId) return
  loading.value = true
  try {
    const [threadList, entriesList] = await Promise.all([
      narrativeOsClient.listWikiThreadPages({ projectId: props.projectId, branchId: props.branchId }),
      narrativeOsClient.listTemporalWikiEntries({ projectId: props.projectId, branchId: props.branchId }),
    ])
    threads.value = [...threadList]
    wikiEntries.value = [...entriesList]

    const preferredId = props.initialThreadId && threads.value.some((t) => t.id === props.initialThreadId)
      ? props.initialThreadId
      : activeThreadId.value && threads.value.some((t) => t.id === activeThreadId.value)
        ? activeThreadId.value
        : threads.value[0]?.id ?? null

    activeThreadId.value = preferredId
    syncEditableFields(activeThread.value)
  } catch (err: any) {
    ElMessage.error(err?.message || '读取 DeepWiki 线索目录失败')
  } finally {
    loading.value = false
  }
}

const runDiscoverThreads = async () => {
  if (!props.projectId || !props.branchId) return
  discovering.value = true
  try {
    const res = await narrativeOsClient.discoverWikiThreads(scope.value, { autoCreate: true })
    await loadData()
    if (res.createdThreads.length > 0) {
      selectThread(res.createdThreads[0].id)
      ElMessage.success(`已涌现 ${res.createdThreads.length} 条新线索专题（可点击“重新编译现状”深化各章脉络）`)
    } else if (res.proposals.length > 0) {
      ElMessage.info(`扫描发现 ${res.proposals.length} 条线索（当前均已在目录中）`)
    } else {
      ElMessage.warning('当前设定与章节演变素材较少，暂未提炼出新线索')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || 'AI 扫描线索失败')
  } finally {
    discovering.value = false
  }
}

const submitCreateThread = async (compileImmediately: boolean) => {
  const title = createForm.title.trim()
  if (!title) return
  saving.value = true
  try {
    const saved = await narrativeOsClient.upsertWikiThreadPage({
      projectId: props.projectId,
      branchId: props.branchId,
      lens: 'STORY_STATE',
      title,
      focusPrompt: createForm.focusPrompt.trim() || `围绕「${title}」梳理全书演变与关键章节脉络`,
      plannedBlueprintMarkdown: createForm.plannedBlueprintMarkdown.trim(),
      linkedWikiIds: createForm.linkedWikiIds,
      origin: 'AUTHOR_CUSTOM',
    })
    let finalThread = saved
    if (compileImmediately) {
      const compiled = await narrativeOsClient.compileWikiThread(scope.value, saved.id, {
        includeDraftOverlay: includeDraftOverlay.value,
      })
      finalThread = compiled.thread
    }
    await loadData()
    selectThread(finalThread.id)
    ElMessage.success(`已创建线索专题「${finalThread.title}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || '创建线索专题失败')
  } finally {
    saving.value = false
  }
}

const saveAuthorEdits = async () => {
  if (!activeThread.value) return
  saving.value = true
  try {
    const updated = await narrativeOsClient.upsertWikiThreadPage({
      id: activeThread.value.id,
      projectId: props.projectId,
      branchId: props.branchId,
      lens: activeThread.value.lens,
      title: activeThread.value.title,
      summaryL0: activeThread.value.summaryL0,
      focusPrompt: activeThread.value.focusPrompt,
      linkedWikiIds: activeThread.value.linkedWikiIds,
      chapterRangeStart: activeThread.value.chapterRangeStart,
      chapterRangeEnd: activeThread.value.chapterRangeEnd,
      authorNotes: editableAuthorNotes.value,
      plannedBlueprintMarkdown: editableBlueprint.value,
      compiledActualMarkdown: activeThread.value.compiledActualMarkdown,
      mermaidDiagram: activeThread.value.mermaidDiagram,
      citations: activeThread.value.citations,
      compiledSourceHash: activeThread.value.compiledSourceHash,
      origin: activeThread.value.origin,
    })
    await loadData()
    selectThread(updated.id)
    ElMessage.success('已保存作者置顶批注与规划蓝图')
  } catch (err: any) {
    ElMessage.error(err?.message || '保存批注失败')
  } finally {
    saving.value = false
  }
}

const recompileActive = async () => {
  if (!activeThread.value) return
  if (notesDirty.value) {
    await saveAuthorEdits()
  }
  compilingOne.value = true
  try {
    const res = await narrativeOsClient.compileWikiThread(scope.value, activeThread.value.id, {
      includeDraftOverlay: includeDraftOverlay.value,
    })
    await loadData()
    selectThread(res.thread.id)
    ElMessage.success(res.usedLlm ? '已完成 LLM 深度增量编译' : '已按最新章节与双链增量汇总现状')
  } catch (err: any) {
    ElMessage.error(err?.message || '编译线索专题失败')
  } finally {
    compilingOne.value = false
  }
}

const recompileAllStale = async () => {
  const staleItems = threads.value.filter((t) => t.isStale)
  if (staleItems.length === 0) return
  compilingAll.value = true
  try {
    for (const item of staleItems) {
      await narrativeOsClient.compileWikiThread(scope.value, item.id, {
        includeDraftOverlay: includeDraftOverlay.value,
      })
    }
    await loadData()
    ElMessage.success(`已刷新 ${staleItems.length} 条线索专题`)
  } catch (err: any) {
    ElMessage.error(err?.message || '批量刷新失败')
  } finally {
    compilingAll.value = false
  }
}

const confirmDeleteActive = async () => {
  if (!activeThread.value) return
  try {
    await ElMessageBox.confirm(`确认删除线索专题「${activeThread.value.title}」？`, '删除专题页', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await narrativeOsClient.deleteWikiThreadPage(activeThread.value.id)
    activeThreadId.value = null
    await loadData()
    ElMessage.success('已删除线索专题')
  } catch {
    // cancelled
  }
}

const discussInPi = () => {
  if (!activeThread.value) return
  deliveryStore.pinThreadToPi({
    threadId: activeThread.value.id,
    title: activeThread.value.title,
    promptDraft: `请结合线索专题《${activeThread.value.title}》的已写进展与我的置顶批注，分析接下来的剧情衔接建议与潜在伏笔冲突：`,
  })
  piStore.openDock()
}

const copyMermaidCode = async () => {
  if (!activeThread.value?.mermaidDiagram) return
  try {
    await navigator.clipboard.writeText(activeThread.value.mermaidDiagram)
    ElMessage.success('已复制 Mermaid 源码')
  } catch {
    ElMessage.info('请手动选中上方代码块复制')
  }
}

const jumpToCitation = (citation: WikiThreadCitation) => {
  emit('jump-chapter', citation)
}

watch([() => props.projectId, () => props.branchId], async () => {
  await loadData()
  await consumeDeliveredThreads()
})

watch(() => props.initialThreadId, (nextId) => {
  if (nextId && threads.value.some((t) => t.id === nextId)) {
    selectThread(nextId)
  }
})

watch(() => deliveryStore.pendingDeliveries.length, () => {
  void consumeDeliveredThreads()
})

onMounted(async () => {
  await loadData()
  await consumeDeliveredThreads()
})
</script>

<style scoped>
.deepwiki-threads-shell {
  display: grid;
  grid-template-columns: 300px 1fr;
  gap: 14px;
  min-height: 540px;
}

.threads-sidebar,
.thread-detail-pane {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  padding: 14px;
  min-width: 0;
}

.threads-sidebar {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sidebar-top {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-bottom: 1px solid var(--nos-border);
  padding-bottom: 12px;
}

.sidebar-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;

  h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
    color: var(--nos-text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
  }
}

.count-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-pill);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
}

.sidebar-action-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.overlay-toggle-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--nos-text-secondary);
  cursor: pointer;
}

.thread-toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.thread-toc-item {
  width: 100%;
  text-align: left;
  padding: 10px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover {
    border-color: var(--nos-accent);
  }

  &.active {
    background: var(--nos-accent-bg);
    border-color: var(--nos-accent-border);
  }
}

.toc-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.toc-item-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--nos-text-primary);
}

.toc-item-summary {
  font-size: 11px;
  color: var(--nos-text-secondary);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.origin-tag,
.lens-badge,
.stale-badge,
.fresh-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--nos-radius-xs);
}

.origin-tag {
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
}

.lens-badge {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border: 1px solid var(--nos-accent-border);
}

.stale-badge {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
}

.fresh-badge {
  background: var(--state-success-surface);
  color: var(--state-success-on);
}

.sidebar-empty,
.empty-detail-state {
  padding: 24px 14px;
  text-align: center;
  color: var(--nos-text-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.empty-hero-icon {
  font-size: 28px;
  color: var(--nos-accent);
  margin-bottom: 8px;
}

.thread-view-wrap,
.creator-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pane-header,
.detail-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--nos-border);
  padding-bottom: 12px;
}

.eyebrow {
  margin: 0 0 2px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--nos-accent);
}

.detail-title-area h2 {
  margin: 6px 0 4px;
  font-size: 20px;
  font-family: var(--nos-font-manuscript);
  color: var(--nos-text-primary);
}

.badges-line {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.focus-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.linked-wiki-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}

.row-label {
  font-size: 11px;
  color: var(--nos-text-muted);
}

.wikilink-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-accent-border);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  cursor: pointer;
}

.detail-header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.author-notes-card,
.state-card,
.mermaid-card,
.citations-card {
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  background: var(--nos-bg);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.card-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;

  h4 {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--nos-text-primary);
    display: flex;
    align-items: center;
    gap: 6px;
  }
}

.card-sub {
  font-size: 11px;
  color: var(--nos-text-muted);
  font-family: var(--nos-font-mono);
}

.dual-state-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
  gap: 12px;
}

.ink-input,
.ink-textarea {
  width: 100%;
  box-sizing: border-box;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
  padding: 8px 10px;
  font-size: 13px;
  line-height: 1.6;
}

.compiled-markdown-body {
  font-size: 13px;
  line-height: 1.7;
  color: var(--nos-text-primary);
  word-break: break-word;

  :deep(h1),
  :deep(h2),
  :deep(h3) {
    font-size: 14px;
    margin: 10px 0 4px;
  }

  :deep(p) {
    margin: 6px 0;
  }

  :deep(ul) {
    padding-left: 18px;
    margin: 6px 0;
  }
}

.empty-compiled,
.muted-note {
  font-size: 12px;
  color: var(--nos-text-muted);
}

.mermaid-actions {
  display: flex;
  gap: 6px;
}

.mermaid-pre {
  margin: 0;
  padding: 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  font-family: var(--nos-font-mono);
  font-size: 12px;
  overflow-x: auto;
}

.citations-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 8px;
}

.citation-chip {
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;

  &:hover {
    border-color: var(--nos-accent);
  }
}

.cit-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.cit-chap {
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-accent);
}

.cit-quote {
  margin: 0;
  font-size: 11px;
  color: var(--nos-text-secondary);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tier-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--nos-radius-xs);
}

.tier-canon {
  background: var(--state-success-surface);
  color: var(--state-success-on);
}

.tier-draft {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
}

.form-grid {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field-block {
  display: flex;
  flex-direction: column;
  gap: 5px;

  > span {
    font-size: 12px;
    font-weight: 600;
    color: var(--nos-text-secondary);
  }
}

.wiki-picker-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.picker-pill {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  cursor: pointer;

  &.selected {
    background: var(--nos-accent);
    color: var(--nos-on-accent);
    border-color: var(--nos-accent);
  }
}

.creator-actions {
  display: flex;
  gap: 8px;
}

@media (max-width: 960px) {
  .deepwiki-threads-shell {
    grid-template-columns: 1fr;
  }
}
</style>
