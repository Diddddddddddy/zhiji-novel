<template>
  <div class="novelgraph-panel">
    <!-- Top Search & Dynamic Suggestion Chips -->
    <section class="ng-toolbar">
      <form class="ng-search-form" @submit.prevent="runExplore()">
        <input
          v-model="queryText"
          class="ink-input ng-query-input"
          type="text"
          placeholder="输入关键词、人物、器物或伏笔句子，跨全书检索带 Ch#P 编号的前文原话…"
          :disabled="exploring"
        />
        <button type="submit" class="ink-btn ink-btn-primary ink-btn-sm" :disabled="exploring || !projectId">
          <i class="fa-solid fa-magnifying-glass"></i>
          {{ exploring ? '检索中…' : 'NovelGraph 检索' }}
        </button>
      </form>

      <div v-if="suggestedChips.length > 0" class="ng-chip-row">
        <span class="ng-chip-label">快速探索：</span>
        <button
          v-for="chip in suggestedChips"
          :key="chip"
          type="button"
          class="ng-quick-chip"
          @click="searchWithQuery(chip)"
        >
          {{ chip }}
        </button>
      </div>
    </section>

    <div v-if="exploreError" class="ng-error-banner" role="alert" style="margin: 8px 0; padding: 10px 12px; border-radius: 8px; background: rgba(220, 38, 38, 0.1); color: #dc2626; display: flex; align-items: center; justify-content: space-between; gap: 12px;">
      <span><i class="fa-solid fa-circle-exclamation"></i> {{ exploreError }}</span>
      <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="loadLedgerAndExplore">重试加载</button>
    </div>

    <div class="ng-grid">
      <!-- Left: Spatial Scene Board + Open Loops Lifespan -->
      <aside class="ng-left-col">
        <section class="ng-card">
          <header class="ng-card-head">
            <div>
              <p class="ng-eyebrow">SPATIAL SCENE BOARD</p>
              <h3>第 {{ boundaryChapterOrder }} 章{{ includeBoundaryState ? '末' : '进场前' }}现场硬状态</h3>
            </div>
            <button
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-sm"
              @click="showOverrideForm = !showOverrideForm"
            >
              {{ showOverrideForm ? '收起表单' : '+ 新增校准' }}
            </button>
          </header>

          <!-- Headcount Summary Strip -->
          <div class="ng-summary-strip">
            <span>在场总人数：<strong>{{ totalPresentCount }} 人</strong>（{{ locationEntries.length }} 处）</span>
            <span>关键器物：<strong>{{ liveState.itemOwners.length }}</strong> 件</span>
            <span>已阵亡/失踪：<strong>{{ inactiveCharacters.length }}</strong> 人</span>
          </div>

          <!-- Inline Manual Override Form -->
          <form v-if="showOverrideForm" class="ng-override-box" @submit.prevent="saveManualOverride()">
            <div class="ng-override-row">
              <select v-model="overrideForm.kind" class="ink-select">
                <option value="LOCATION">在场位置 (LOCATION)</option>
                <option value="LIFE_STATUS">生死伤病 (LIFE_STATUS)</option>
                <option value="ITEM_OWNER">物品归属 (ITEM_OWNER)</option>
                <option value="INJURY_OR_RESOURCE">资源/伤势 (INJURY_OR_RESOURCE)</option>
              </select>
              <input v-model="overrideForm.subject" class="ink-input" type="text" placeholder="角色 / 物品 / 资源名" />
              <input v-model="overrideForm.value" class="ink-input" type="text" placeholder="位置 / 状态(ALIVE|DEAD|INJURED) / 持有人" />
            </div>
            <div class="ng-override-row">
              <input v-model="overrideForm.note" class="ink-input" type="text" placeholder="补充备注（可选）" />
              <button
                type="submit"
                class="ink-btn ink-btn-primary ink-btn-sm"
                :disabled="savingOverride || !overrideForm.subject.trim() || !overrideForm.value.trim()"
              >
                {{ savingOverride ? '保存中…' : '写入人工校准' }}
              </button>
            </div>
            <p v-if="overrideMessage" class="ng-hint">{{ overrideMessage }}</p>
          </form>

          <!-- Spatial Room Cards -->
          <div v-if="locationEntries.length === 0" class="ng-muted">
            当前章界尚无已巩固的空间位置快照（巩固章摘要后自动生成，或点击右上角人工校准）。
          </div>
          <div v-else class="ng-room-grid">
            <article v-for="[place, names] in locationEntries" :key="place" class="ng-room-card">
              <div class="ng-room-head">
                <strong class="ng-room-name"><i class="fa-solid fa-location-dot"></i> {{ place }}</strong>
                <span class="ng-headcount-badge">{{ names.length }} 人</span>
              </div>
              <div class="ng-char-pills">
                <div v-for="name in names" :key="name" class="ng-char-unit">
                  <button
                    type="button"
                    class="ng-char-pill"
                    :class="`status-${charStatusOf(name).toLowerCase()}`"
                    title="点击就地纠偏位置或状态"
                    @click="openInlineOverride('LOCATION', name, place)"
                  >
                    <span class="status-dot"></span>
                    <span>{{ name }}</span>
                  </button>
                  <button
                    v-for="item in itemsOwnedBy(name)"
                    :key="item.item"
                    type="button"
                    class="ng-item-tag"
                    :title="item.note || '点击修改持有人'"
                    @click="openInlineOverride('ITEM_OWNER', item.item, name)"
                  >
                    🗡 {{ item.item }}
                  </button>
                </div>
              </div>
            </article>
          </div>

          <!-- Unassigned Items / Resources -->
          <div v-if="unattachedItems.length > 0 || liveState.resources.length > 0" class="ng-state-section">
            <h4>场内器物与资源余量</h4>
            <div class="ng-pill-wrap">
              <button
                v-for="item in unattachedItems"
                :key="item.item"
                type="button"
                class="ng-pill ng-pill-btn"
                @click="openInlineOverride('ITEM_OWNER', item.item, item.owner)"
              >
                <strong>{{ item.item }}</strong> → {{ item.owner }}
              </button>
              <span v-for="res in liveState.resources" :key="res.label" class="ng-pill">
                {{ res.label }}：{{ res.value }}
              </span>
            </div>
          </div>

          <!-- Deceased / Missing Foldout -->
          <details v-if="inactiveCharacters.length > 0" class="ng-deceased-box">
            <summary>已阵亡 / 失踪名录（{{ inactiveCharacters.length }} 人，已自动从在场人数扣除）</summary>
            <div class="ng-pill-wrap" style="margin-top: 8px;">
              <button
                v-for="c in inactiveCharacters"
                :key="c.name"
                type="button"
                class="ng-pill ng-pill-btn ng-pill-dead"
                @click="openInlineOverride('LIFE_STATUS', c.name, c.status)"
              >
                {{ c.name }} · {{ c.status === 'DEAD' ? '阵亡' : '失踪' }} [Ch{{ c.updatedChapterOrder }}]
              </button>
            </div>
          </details>
        </section>

        <!-- Open Loops Lifespan Section -->
        <section class="ng-card">
          <header class="ng-card-head">
            <div>
              <p class="ng-eyebrow">OPEN LOOPS LIFESPAN</p>
              <h3>伏笔生命周期台账</h3>
            </div>
            <div class="ng-tab-pills">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: loopTab === 'ACTIVE' }"
                @click="loopTab = 'ACTIVE'"
              >
                待收束 ({{ activeOpenLoops.length }})
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: loopTab === 'RESOLVED' }"
                @click="loopTab = 'RESOLVED'"
              >
                已回收 ({{ resolvedOpenLoops.length }})
              </button>
            </div>
          </header>

          <div v-if="loopTab === 'ACTIVE'">
            <p v-if="activeOpenLoops.length === 0" class="ng-muted">当前章界下暂无待收束伏笔。</p>
            <ul v-else class="ng-loop-list">
              <li
                v-for="loop in activeOpenLoops.slice(0, 16)"
                :key="loop.id"
                class="ng-loop-item"
                :class="{ 'is-overdue': boundaryChapterOrder - loop.openedChapterOrder >= 8 || loop.priority === 'HIGH' }"
              >
                <div class="ng-loop-top">
                  <span class="ng-code">{{ loop.id }}</span>
                  <span v-if="loop.priority === 'HIGH'" class="ng-prio-high">HIGH</span>
                  <span class="ng-loop-span">
                    Ch{{ loop.openedChapterOrder }} → Ch{{ boundaryChapterOrder }}
                    (悬置 {{ Math.max(0, boundaryChapterOrder - loop.openedChapterOrder) }} 章)
                  </span>
                  <div class="ng-loop-actions">
                    <button type="button" class="ng-mini-btn" title="检索原话" @click="searchWithQuery(loop.text.slice(0, 18))">
                      🔍
                    </button>
                    <button
                      type="button"
                      class="ng-mini-btn"
                      title="标记为已在本章收束"
                      :disabled="savingOverride"
                      @click="markLoopResolved(loop.id)"
                    >
                      ✓ 标为已收
                    </button>
                  </div>
                </div>
                <p class="ng-loop-text">{{ loop.text }}</p>
                <div class="ng-span-bar">
                  <div
                    class="ng-span-fill"
                    :style="{ width: `${Math.min(100, Math.max(12, ((boundaryChapterOrder - loop.openedChapterOrder + 1) / Math.max(1, maxChapterOrder)) * 100))}%` }"
                  ></div>
                </div>
              </li>
            </ul>
          </div>

          <div v-else>
            <p v-if="resolvedOpenLoops.length === 0" class="ng-muted">当前章界前暂无已回收伏笔记录。</p>
            <ul v-else class="ng-loop-list">
              <li v-for="loop in resolvedOpenLoops.slice(0, 16)" :key="loop.id" class="ng-loop-item is-resolved">
                <div class="ng-loop-top">
                  <span class="ng-code">{{ loop.id }}</span>
                  <span class="ng-resolved-tag">Ch{{ loop.openedChapterOrder }} 埋 → Ch{{ loop.resolvedChapterOrder }} 收</span>
                  <button type="button" class="ng-mini-btn" @click="searchWithQuery(loop.text.slice(0, 18))">🔍</button>
                </div>
                <p class="ng-loop-text">{{ loop.text }}</p>
              </li>
            </ul>
          </div>
        </section>
      </aside>

      <!-- Right: Retrieval Reasoning Funnel + Verbatim Spans + ECharts Blast Radius -->
      <main class="ng-main-col">
        <section class="ng-card">
          <header class="ng-card-head">
            <div>
              <p class="ng-eyebrow">HYBRID NOVELGRAPH RETRIEVAL</p>
              <h3>检索推理链路与原文证据</h3>
            </div>
            <span v-if="exploreResult" class="ng-muted">
              边界：第 {{ exploreResult.boundaryChapterOrder }} 章 · 命中 {{ exploreResult.verbatimSpans.length }} 段
            </span>
          </header>

          <!-- 3-Step Reasoning Funnel -->
          <div v-if="exploreResult" class="ng-funnel">
            <div class="ng-funnel-step">
              <span class="step-tag">1. 词条命中</span>
              <div class="ng-pill-wrap">
                <button
                  v-for="w in directMatchedWikis"
                  :key="w.id"
                  type="button"
                  class="ng-pill ng-pill-btn"
                  :class="{ active: activeFilterWikiId === w.id }"
                  @click="toggleWikiFilter(w.id)"
                >
                  {{ w.title }}
                </button>
                <span v-if="directMatchedWikis.length === 0" class="ng-muted">纯词项直检</span>
              </div>
            </div>

            <div class="ng-funnel-arrow">→</div>

            <div class="ng-funnel-step">
              <span class="step-tag">2. 图谱 1 跳扩展</span>
              <div class="ng-pill-wrap">
                <button
                  v-for="w in expandedWikis"
                  :key="w.id"
                  type="button"
                  class="ng-pill ng-pill-btn"
                  :class="{ active: activeFilterWikiId === w.id }"
                  @click="toggleWikiFilter(w.id)"
                >
                  {{ w.title }}
                </button>
                <span v-for="t in exploreResult.matchedThreads" :key="t.id" class="ng-pill">
                  [线索] {{ t.title }}
                </span>
                <span v-if="expandedWikis.length === 0 && exploreResult.matchedThreads.length === 0" class="ng-muted">无扩展</span>
              </div>
            </div>
          </div>

          <div v-if="filteredSpans.length > 0" class="ng-span-list">
            <article
              v-for="span in filteredSpans"
              :key="`${span.chapterId}-${span.paragraphIndex}`"
              class="ng-span-item"
            >
              <div class="ng-span-head">
                <button type="button" class="ng-cite-btn" @click="openParagraphDrawer(span)">
                  {{ span.citationLabel }} · {{ span.chapterTitle }}
                </button>
                <span class="ng-muted">命中: {{ span.matchedTerms.join('、') || '图谱共现' }} · score {{ span.score }}</span>
              </div>
              <p class="ng-span-text" v-html="highlightTerms(span.text, span.matchedTerms)"></p>
            </article>
          </div>
          <p v-else class="ng-muted">输入关键词或点击上方“快速探索”标签，即可召回带 Ch#P 坐标的原话，点击坐标可在抽屉中查看前后文或直接送入 Pi。</p>
        </section>

        <!-- Blast Radius with ECharts Bar Chart -->
        <section class="ng-card">
          <header class="ng-card-head">
            <div>
              <p class="ng-eyebrow">EDIT BLAST RADIUS</p>
              <h3>第 {{ boundaryChapterOrder }} 章改稿冲击波（全书下游影响）</h3>
            </div>
            <div class="ng-blast-actions">
              <button
                v-if="selectedBlastChapterOrder !== null"
                type="button"
                class="ink-btn ink-btn-ghost ink-btn-sm"
                @click="clearBlastFilter"
              >
                清除第 {{ selectedBlastChapterOrder }} 章筛选
              </button>
              <button
                type="button"
                class="ink-btn ink-btn-outline ink-btn-sm"
                :disabled="loadingBlast || !boundaryChapterId"
                @click="runBlastRadius()"
              >
                {{ loadingBlast ? '扫描中…' : '分析当前章改稿影响' }}
              </button>
            </div>
          </header>

          <div v-if="blastError" class="ng-blast-summary" style="border-color: #dc2626; color: #dc2626; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
            <span>{{ blastError }}</span>
            <button
              type="button"
              class="ink-btn ink-btn-outline ink-btn-sm"
              @click="runBlastRadius(selectedBlastChapterOrder ?? undefined)"
            >
              重试
            </button>
          </div>

          <div v-if="blastResult" class="ng-blast-summary">
            <span>
              修改第 {{ blastResult.sourceChapterOrder }} 章将波及下游
              <strong>{{ blastResult.affectedChaptersCount }}</strong> 个章节
              （追踪词条：{{ blastResult.trackedWikiTitles.slice(0, 6).join('、') || '无' }}）
            </span>
          </div>

          <div
            v-if="blastResult && (blastResult.chapterImpacts?.length ?? 0) > 0"
            ref="blastChartRef"
            class="ng-blast-chart"
          ></div>

          <div v-if="blastResult?.hits.length" class="ng-span-list">
            <article
              v-for="hit in blastResult.hits.slice(0, 14)"
              :key="`b-${hit.chapterId}-${hit.paragraphIndex}`"
              class="ng-span-item"
            >
              <div class="ng-span-head">
                <button
                  type="button"
                  class="ng-cite-btn"
                  @click="openParagraphDrawer({ chapterId: hit.chapterId, chapterOrder: hit.chapterOrder, chapterTitle: hit.chapterTitle, paragraphIndex: hit.paragraphIndex, matchedTerms: hit.matchedTerms })"
                >
                  {{ hit.citationLabel }} · {{ hit.chapterTitle }}
                </button>
                <span class="ng-muted">{{ hit.relation }} · {{ hit.matchedTerms.join('、') }}</span>
              </div>
              <p class="ng-span-text" v-html="highlightTerms(hit.snippet, hit.matchedTerms)"></p>
            </article>
          </div>
          <p v-else-if="blastResult" class="ng-muted">下游章节暂未检测到强关联引用。</p>
          <p v-else class="ng-muted">点击“分析当前章改稿影响”，绘制下游各章的波及热度柱状图并逐段定位。</p>
        </section>
      </main>
    </div>

    <ParagraphContextDrawer
      :visible="drawerVisible"
      :project-id="projectId"
      :branch-id="branchId"
      :include-draft-overlay="includeDraftOverlay"
      :target="drawerTarget"
      @close="drawerVisible = false"
      @jump-editor="handleJumpFromDrawer"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { echarts, type EChartsInstance, type EChartsOption } from '@/utils/echarts'
import {
  narrativeOsClient,
  type ChapterBlastRadiusResult,
  type ChapterOpenLoopItem,
  type ChapterRecord,
  type LiveNarrativeStateSnapshot,
  type NarrativeStatePatchKind,
  type NovelGraphExploreResult,
  type ResolvedOpenLoopRecord,
  type WikiThreadCitation,
} from '@/services/narrative-os-client'
import ParagraphContextDrawer, { type ParagraphDrawerTarget } from './ParagraphContextDrawer.vue'

const props = defineProps<{
  projectId: string
  branchId: string
  chapters: readonly ChapterRecord[]
  boundaryChapterId: string
  includeDraftOverlay: boolean
  includeBoundaryState: boolean
  initialQuery?: string
}>()

const emit = defineEmits<{
  (e: 'jump-chapter', citation: WikiThreadCitation & { paragraphIndex?: number; highlightSnippet?: string }): void
}>()

const queryText = ref(props.initialQuery || '')
const exploring = ref(false)
const exploreError = ref('')
const loadingBlast = ref(false)
const showOverrideForm = ref(false)
const savingOverride = ref(false)
const overrideMessage = ref('')
const loopTab = ref<'ACTIVE' | 'RESOLVED'>('ACTIVE')
const activeFilterWikiId = ref<string | null>(null)
const selectedBlastChapterOrder = ref<number | null>(null)

const exploreResult = ref<NovelGraphExploreResult | null>(null)
const blastResult = ref<ChapterBlastRadiusResult | null>(null)
const liveState = ref<LiveNarrativeStateSnapshot>({
  locationsByPlace: {},
  characterStates: [],
  itemOwners: [],
  resources: [],
})
const activeOpenLoops = ref<readonly ChapterOpenLoopItem[]>([])
const resolvedOpenLoops = ref<readonly ResolvedOpenLoopRecord[]>([])

const drawerVisible = ref(false)
const drawerTarget = ref<ParagraphDrawerTarget | null>(null)

const blastChartRef = ref<HTMLDivElement | null>(null)
let blastChart: EChartsInstance | null = null
let blastResizeObserver: ResizeObserver | null = null

const overrideForm = reactive<{
  kind: NarrativeStatePatchKind
  subject: string
  value: string
  note: string
}>({
  kind: 'LOCATION',
  subject: '',
  value: '',
  note: '',
})

const currentChapter = computed(
  () => props.chapters.find((c) => c.chapterId === props.boundaryChapterId) ?? props.chapters[props.chapters.length - 1] ?? null
)
const boundaryChapterOrder = computed(() => currentChapter.value?.narrativeOrder ?? 1)
const maxChapterOrder = computed(() => Math.max(1, ...props.chapters.map((c) => c.narrativeOrder)))

const locationEntries = computed(
  () => Object.entries(liveState.value.locationsByPlace) as Array<[string, readonly string[]]>
)
const totalPresentCount = computed(() =>
  locationEntries.value.reduce((sum, [, names]) => sum + names.length, 0)
)
const inactiveCharacters = computed(() =>
  liveState.value.characterStates.filter((c) => c.status === 'DEAD' || c.status === 'MISSING')
)

const charStatusOf = (name: string) => {
  return liveState.value.characterStates.find((c) => c.name === name)?.status ?? 'ALIVE'
}

const itemsOwnedBy = (ownerName: string) => {
  return liveState.value.itemOwners.filter((item) => item.owner === ownerName)
}

const unattachedItems = computed(() => {
  const presentNames = new Set(locationEntries.value.flatMap(([, names]) => names))
  return liveState.value.itemOwners.filter((item) => !presentNames.has(item.owner))
})

const suggestedChips = computed(() => {
  const chips = new Set<string>()
  for (const item of liveState.value.itemOwners.slice(0, 3)) chips.add(item.item)
  for (const c of liveState.value.characterStates.slice(0, 3)) chips.add(c.name)
  for (const w of (exploreResult.value?.matchedWikiEntries ?? []).slice(0, 2)) chips.add(w.title)
  return Array.from(chips).slice(0, 6)
})

const directMatchedWikis = computed(() =>
  (exploreResult.value?.matchedWikiEntries ?? []).filter((w) => w.matchReason !== 'WIKILINK_1HOP')
)
const expandedWikis = computed(() =>
  (exploreResult.value?.matchedWikiEntries ?? []).filter((w) => w.matchReason === 'WIKILINK_1HOP')
)

const filteredSpans = computed(() => {
  const spans = exploreResult.value?.verbatimSpans ?? []
  if (!activeFilterWikiId.value) return spans
  return spans.filter((s) => s.entityIds.includes(activeFilterWikiId.value!))
})

const escapeHtml = (str: string) =>
  str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const highlightTerms = (text: string, terms: readonly string[]) => {
  let html = escapeHtml(text)
  for (const term of terms.filter((t) => t.trim().length >= 2)) {
    const escaped = escapeHtml(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    html = html.replace(new RegExp(escaped, 'g'), (m) => `<mark class="ng-mark">${m}</mark>`)
  }
  return html
}

let exploreReqSeq = 0
const loadLedgerAndExplore = async () => {
  if (!props.projectId || !props.branchId || !props.boundaryChapterId) return
  const reqId = ++exploreReqSeq
  const targetProject = props.projectId
  const targetBranch = props.branchId
  const targetBoundary = props.boundaryChapterId
  const targetIncludeDraft = props.includeDraftOverlay
  exploring.value = true
  exploreError.value = ''
  exploreResult.value = null
  blastResult.value = null
  liveState.value = { locationsByPlace: {}, characterStates: [], itemOwners: [], resources: [] }
  activeOpenLoops.value = []
  resolvedOpenLoops.value = []
  try {
    const [ledger, res] = await Promise.all([
      narrativeOsClient.getStoryProgressLedger(
        { projectId: targetProject, branchId: targetBranch },
        {
          boundaryChapterId: targetBoundary,
          boundaryChapterOrder: boundaryChapterOrder.value,
          includeDraftOverlay: targetIncludeDraft,
          includeBoundaryState: props.includeBoundaryState,
        }
      ),
      narrativeOsClient.exploreNovelGraph({
        projectId: targetProject,
        branchId: targetBranch,
        query: queryText.value.trim(),
        boundaryChapterId: targetBoundary,
        boundaryChapterOrder: boundaryChapterOrder.value,
        includeDraftOverlay: targetIncludeDraft,
        revealSpoilers: true,
        maxParagraphs: 12,
        role: 'ARCHITECT',
      }),
    ])
    if (
      reqId !== exploreReqSeq ||
      props.projectId !== targetProject ||
      props.branchId !== targetBranch ||
      props.boundaryChapterId !== targetBoundary ||
      props.includeDraftOverlay !== targetIncludeDraft
    ) {
      return
    }
    liveState.value = ledger.liveState ?? res.liveState
    activeOpenLoops.value = ledger.activeOpenLoopItems ?? res.activeOpenLoopItems
    resolvedOpenLoops.value = ledger.resolvedOpenLoopItems ?? []
    exploreResult.value = res
  } catch (err: any) {
    if (
      reqId !== exploreReqSeq ||
      props.projectId !== targetProject ||
      props.branchId !== targetBranch ||
      props.boundaryChapterId !== targetBoundary
    ) {
      return
    }
    exploreError.value = err?.message || '加载章节图谱与原文检索失败'
  } finally {
    if (reqId === exploreReqSeq) exploring.value = false
  }
}

const runExplore = async () => {
  activeFilterWikiId.value = null
  await loadLedgerAndExplore()
}

const searchWithQuery = (text: string) => {
  queryText.value = text
  void runExplore()
}

const toggleWikiFilter = (wikiId: string) => {
  activeFilterWikiId.value = activeFilterWikiId.value === wikiId ? null : wikiId
}

const renderBlastChart = () => {
  const impacts = blastResult.value?.chapterImpacts ?? []
  if (!blastChartRef.value || impacts.length === 0) return
  if (!blastChart) {
    blastChart = echarts.init(blastChartRef.value)
    blastChart.on('click', (params: any) => {
      const idx = params?.dataIndex
      const item = typeof idx === 'number' ? blastResult.value?.chapterImpacts?.[idx] : undefined
      if (!item) return
      selectedBlastChapterOrder.value =
        selectedBlastChapterOrder.value === item.chapterOrder ? null : item.chapterOrder
      void runBlastRadius(selectedBlastChapterOrder.value ?? undefined)
    })
  }

  const accent = getComputedStyle(document.documentElement).getPropertyValue('--nos-accent').trim() || '#b45309'
  const textSec = getComputedStyle(document.documentElement).getPropertyValue('--nos-text-secondary').trim() || '#64748b'

  const option: EChartsOption = {
    tooltip: {
      trigger: 'axis',
      formatter: (params: any) => {
        const p = Array.isArray(params) ? params[0] : params
        const item = impacts[p.dataIndex]
        if (!item) return ''
        return `<strong>Ch${item.chapterOrder} · ${item.chapterTitle}</strong><br/>命中段落：${item.hitCount} 处<br/>高频词：${item.topMatchedTerms.join('、') || '实体引用'}<br/><span style="opacity:.8">点击柱子筛选该章</span>`
      },
    },
    grid: { top: 18, right: 16, bottom: 26, left: 34 },
    xAxis: {
      type: 'category',
      data: impacts.map((i) => `Ch${i.chapterOrder}`),
      axisLabel: { color: textSec, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      axisLabel: { color: textSec, fontSize: 11 },
    },
    series: [
      {
        type: 'bar',
        data: impacts.map((i) => ({
          value: i.hitCount,
          itemStyle: {
            color:
              selectedBlastChapterOrder.value === i.chapterOrder
                ? accent
                : i.maxWeight >= 10
                  ? '#dc2626'
                  : '#f59e0b',
            borderRadius: [4, 4, 0, 0],
          },
        })),
        barMaxWidth: 28,
      },
    ],
  }
  blastChart.setOption(option, true)
}

const blastError = ref('')
let blastReqSeq = 0
const runBlastRadius = async (filterChapterOrder?: number) => {
  if (!props.projectId || !props.branchId || !props.boundaryChapterId) return
  const reqId = ++blastReqSeq
  const targetProjectId = props.projectId
  const targetBranchId = props.branchId
  const targetBoundaryId = props.boundaryChapterId
  loadingBlast.value = true
  blastError.value = ''
  if (filterChapterOrder === undefined) {
    blastResult.value = null
  }
  try {
    const terms = queryText.value
      .trim()
      .split(/[\s,，]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
    const res = await narrativeOsClient.getChapterBlastRadius(
      { projectId: targetProjectId, branchId: targetBranchId },
      targetBoundaryId,
      terms.length > 0 ? terms : undefined,
      props.includeDraftOverlay,
      { ...(filterChapterOrder !== undefined ? { filterChapterOrder } : {}), maxHits: 40 }
    )
    if (
      reqId !== blastReqSeq ||
      props.projectId !== targetProjectId ||
      props.branchId !== targetBranchId ||
      props.boundaryChapterId !== targetBoundaryId
    ) {
      return
    }
    blastResult.value = res
  } catch (err: any) {
    if (
      reqId !== blastReqSeq ||
      props.projectId !== targetProjectId ||
      props.branchId !== targetBranchId ||
      props.boundaryChapterId !== targetBoundaryId
    ) {
      return
    }
    blastError.value = err?.message || '分析当前章改稿影响失败'
  } finally {
    if (reqId === blastReqSeq) {
      loadingBlast.value = false
      await nextTick()
      renderBlastChart()
    }
  }
}

const clearBlastFilter = () => {
  selectedBlastChapterOrder.value = null
  void runBlastRadius(undefined)
}

const openInlineOverride = (kind: NarrativeStatePatchKind, subject: string, value: string) => {
  overrideForm.kind = kind
  overrideForm.subject = subject
  overrideForm.value = value
  overrideForm.note = ''
  showOverrideForm.value = true
}

const saveManualOverride = async () => {
  if (!props.projectId || !props.branchId || !props.boundaryChapterId) return
  savingOverride.value = true
  overrideMessage.value = ''
  try {
    await narrativeOsClient.putLiveStateOverrides(
      { projectId: props.projectId, branchId: props.branchId },
      props.boundaryChapterId,
      [
        {
          kind: overrideForm.kind,
          subject: overrideForm.subject.trim(),
          value: overrideForm.value.trim(),
          ...(overrideForm.note.trim() ? { note: overrideForm.note.trim() } : {}),
          source: 'MANUAL',
        },
      ]
    )
    overrideMessage.value = '已保存人工校准并刷新硬状态快照。'
    overrideForm.subject = ''
    overrideForm.value = ''
    overrideForm.note = ''
    await loadLedgerAndExplore()
  } finally {
    savingOverride.value = false
  }
}

const markLoopResolved = async (loopId: string) => {
  if (!props.projectId || !props.branchId || !props.boundaryChapterId) return
  savingOverride.value = true
  try {
    await narrativeOsClient.putLiveStateOverrides(
      { projectId: props.projectId, branchId: props.branchId },
      props.boundaryChapterId,
      [],
      [loopId]
    )
    await loadLedgerAndExplore()
  } finally {
    savingOverride.value = false
  }
}

const openParagraphDrawer = (span: {
  chapterId: string
  chapterOrder: number
  chapterTitle: string
  paragraphIndex: number
  matchedTerms?: readonly string[]
}) => {
  drawerTarget.value = span
  drawerVisible.value = true
}

const handleJumpFromDrawer = (payload: {
  chapterId: string
  chapterOrder: number
  paragraphIndex: number
  snippet?: string
}) => {
  emit('jump-chapter', {
    chapterId: payload.chapterId,
    chapterOrder: payload.chapterOrder,
    chapterTitle: drawerTarget.value?.chapterTitle ?? '',
    quote: payload.snippet ?? '',
    authorityTier: props.includeDraftOverlay ? 'DRAFT' : 'CANON',
    paragraphIndex: payload.paragraphIndex,
    ...(payload.snippet ? { highlightSnippet: payload.snippet } : {}),
  })
}

watch(
  () => props.initialQuery,
  (next) => {
    if (next && next.trim()) {
      queryText.value = next.trim()
      void runExplore()
    }
  }
)

watch(
  [
    () => props.projectId,
    () => props.branchId,
    () => props.boundaryChapterId,
    () => props.includeDraftOverlay,
    () => props.includeBoundaryState,
  ],
  () => {
    blastReqSeq += 1
    selectedBlastChapterOrder.value = null
    blastResult.value = null
    blastError.value = ''
    loadingBlast.value = false
    void loadLedgerAndExplore()
  }
)

onMounted(() => {
  void loadLedgerAndExplore()
  if (blastChartRef.value) {
    blastResizeObserver = new ResizeObserver(() => blastChart?.resize())
    blastResizeObserver.observe(blastChartRef.value)
  }
})

onBeforeUnmount(() => {
  blastResizeObserver?.disconnect()
  blastChart?.dispose()
  blastChart = null
})
</script>

<style scoped>
.novelgraph-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ng-toolbar {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ng-search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.ng-query-input {
  flex: 1;
  min-width: 240px;
}

.ng-chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ng-chip-label {
  font-size: 11px;
  color: var(--nos-text-secondary);
}

.ng-quick-chip {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 11px;
  cursor: pointer;
}

.ng-quick-chip:hover {
  border-color: var(--nos-accent);
  color: var(--nos-accent);
}

.ng-grid {
  display: grid;
  grid-template-columns: minmax(340px, 430px) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}

@media (max-width: 1080px) {
  .ng-grid {
    grid-template-columns: 1fr;
  }
}

.ng-left-col,
.ng-main-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ng-card {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ng-card-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.ng-eyebrow {
  margin: 0 0 2px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--nos-accent);
}

.ng-card h3 {
  margin: 0;
  font-size: 15px;
  color: var(--nos-text-primary);
}

.ng-summary-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.ng-override-box {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ng-override-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ng-override-row > * {
  flex: 1;
  min-width: 120px;
}

.ng-hint {
  margin: 0;
  font-size: 12px;
  color: var(--nos-accent);
}

.ng-room-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ng-room-card {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  border-radius: var(--nos-radius-sm);
  padding: 10px 12px;
}

.ng-room-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.ng-room-name {
  font-size: 13px;
  color: var(--nos-text-primary);
}

.ng-headcount-badge {
  font-size: 12px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border: 1px solid var(--nos-accent-border);
}

.ng-char-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ng-char-unit {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ng-char-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
  cursor: pointer;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
}

.ng-char-pill.status-injured .status-dot {
  background: #f59e0b;
}

.ng-item-tag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 6px;
  border: 1px dashed var(--nos-accent-border);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  cursor: pointer;
  text-align: left;
}

.ng-state-section h4 {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.ng-pill-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ng-pill {
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-primary);
}

.ng-pill-btn {
  cursor: pointer;
}

.ng-pill-btn.active {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent);
  color: var(--nos-accent);
  font-weight: 600;
}

.ng-pill-dead {
  text-decoration: line-through;
  color: var(--nos-text-secondary);
}

.ng-deceased-box {
  font-size: 12px;
  color: var(--nos-text-secondary);
  border-top: 1px dashed var(--nos-border);
  padding-top: 8px;
}

.ng-tab-pills {
  display: inline-flex;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 2px;
}

.seg-btn {
  border: none;
  background: transparent;
  color: var(--nos-text-secondary);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: calc(var(--nos-radius-sm) - 2px);
  cursor: pointer;
}

.seg-btn.active {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-weight: 600;
}

.ng-loop-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
}

.ng-loop-item {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  border-radius: var(--nos-radius-sm);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ng-loop-item.is-overdue {
  border-color: rgba(217, 119, 6, 0.55);
}

.ng-loop-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ng-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.ng-prio-high {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(220, 38, 38, 0.14);
  color: #b91c1c;
}

.ng-loop-span,
.ng-resolved-tag {
  font-size: 11px;
  color: var(--nos-text-secondary);
}

.ng-loop-actions {
  margin-left: auto;
  display: flex;
  gap: 4px;
}

.ng-mini-btn {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  cursor: pointer;
}

.ng-mini-btn:hover {
  color: var(--nos-accent);
  border-color: var(--nos-accent);
}

.ng-loop-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--nos-text-primary);
}

.ng-span-bar {
  height: 4px;
  background: var(--nos-border);
  border-radius: 999px;
  overflow: hidden;
}

.ng-span-fill {
  height: 100%;
  background: var(--nos-accent);
}

.ng-funnel {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: var(--nos-surface-2);
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
}

.ng-funnel-step {
  flex: 1;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.step-tag {
  font-size: 11px;
  font-weight: 700;
  color: var(--nos-text-secondary);
}

.ng-funnel-arrow {
  font-size: 16px;
  font-weight: 700;
  color: var(--nos-accent);
}

.ng-span-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ng-span-item {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  border-radius: var(--nos-radius-sm);
  padding: 10px 12px;
}

.ng-span-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}

.ng-cite-btn {
  border: 1px solid var(--nos-accent-border);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border-radius: var(--nos-radius-sm);
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ng-span-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--nos-text-primary);
  white-space: pre-wrap;
}

:deep(.ng-mark) {
  background: rgba(245, 158, 11, 0.28);
  color: inherit;
  padding: 0 2px;
  border-radius: 3px;
}

.ng-blast-actions {
  display: flex;
  gap: 8px;
}

.ng-blast-summary {
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.ng-blast-chart {
  width: 100%;
  height: 190px;
}

.ng-muted {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
}
</style>
