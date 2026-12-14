<template>
  <main class="book-wiki-page">
    <!-- L1 顶部作品态势头 -->
    <header class="wiki-hero">
      <div class="hero-main">
        <div class="hero-eyebrow-row">
          <span class="eyebrow">作品百科总览</span>
          <span v-if="overview?.stats.currentStoryDate" class="date-pill">
            <i class="fa-regular fa-calendar"></i>
            故事时间：{{ overview.stats.currentStoryDate }}
          </span>
        </div>
        <h1 class="book-title">{{ overview?.bookTitle || '正在读取作品百科…' }}</h1>
        <p v-if="overview?.premise || overview?.theme" class="book-premise">
          {{ overview.premise || overview.theme }}
        </p>
      </div>

      <div class="hero-actions">
        <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="goDesign">
          <i class="fa-solid fa-pen-to-square"></i> 编辑词条
        </button>
        <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="goPlan">
          <i class="fa-solid fa-sitemap"></i> 分卷规划
        </button>
        <button type="button" class="ink-btn ink-btn-outline ink-btn-sm" :disabled="loading" @click="loadOverview">
          <i class="fa-solid fa-rotate" :class="{ 'fa-spin': loading }"></i> 刷新
        </button>
      </div>
    </header>

    <!-- 防剧透时间轴过滤器（「截至第 N 章」） -->
    <section class="timeline-filter-bar" aria-label="时间轴进度筛选">
      <div class="slider-group">
        <span class="filter-label">
          <i class="fa-solid fa-clock-rotate-left"></i>
          视角进度：<strong>截至第 {{ boundaryChapterOrder }} 章</strong>
          <small v-if="maxChapterOrder > 0">（共 {{ maxChapterOrder }} 章）</small>
        </span>
        <input
          v-if="maxChapterOrder > 1"
          v-model.number="boundaryChapterOrder"
          type="range"
          :min="1"
          :max="maxChapterOrder"
          step="1"
          class="boundary-slider"
          @change="loadOverview"
        />
        <button
          v-if="boundaryChapterOrder < maxChapterOrder"
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          @click="jumpToLatestBoundary"
        >
          回到最新章
        </button>
      </div>

      <div class="filter-toggles">
        <label class="toggle-chip" title="开启后显示尚未定稿章节的新增信息与草稿摘要">
          <input v-model="includeDraftOverlay" type="checkbox" @change="loadOverview" />
          <span>包含草稿进展</span>
        </label>
        <label class="toggle-chip" title="开启后自动遮罩在当前进度之后才揭晓的秘密，防止剧透">
          <input v-model="spoilerSafeMode" type="checkbox" @change="loadOverview" />
          <span>防剧透保护{{ spoilerSafeMode ? '（已开启）' : '（已关闭）' }}</span>
        </label>
      </div>
    </section>

    <p v-if="error" class="error-banner" role="alert">
      <i class="fa-solid fa-circle-exclamation"></i> {{ error }}
    </p>

    <!-- L1 全书统计大盘 -->
    <section v-if="overview" class="stats-grid">
      <div class="stat-card">
        <span class="stat-label">分卷数</span>
        <strong class="stat-value">{{ overview.stats.volumeCount }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">已写 / 总章节</span>
        <strong class="stat-value">{{ overview.stats.writtenChapters }} / {{ overview.stats.totalChapters }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">已定稿章节</span>
        <strong class="stat-value">{{ overview.stats.canonChapters }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">累计字数</span>
        <strong class="stat-value">{{ formatWords(overview.stats.totalWordCount) }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">百科词条</span>
        <strong class="stat-value">{{ overview.stats.wikiEntryCount }}</strong>
      </div>
      <div class="stat-card">
        <span class="stat-label">未收 / 已收伏笔</span>
        <strong class="stat-value">
          <span class="loop-open">{{ overview.stats.activeOpenLoopCount }}</span>
          <small> / {{ overview.stats.resolvedOpenLoopCount }}</small>
        </strong>
      </div>
    </section>

    <!-- 主视图切换栏 -->
    <nav class="wiki-tabs" aria-label="百科视图切换">
      <button
        type="button"
        class="wiki-tab-btn"
        :class="{ active: activeTab === 'volumes' }"
        @click="activeTab = 'volumes'"
      >
        <i class="fa-solid fa-layer-group"></i>
        <span>分卷与分章档案</span>
      </button>
      <button
        type="button"
        class="wiki-tab-btn"
        :class="{ active: activeTab === 'entities' }"
        @click="activeTab = 'entities'"
      >
        <i class="fa-solid fa-address-book"></i>
        <span>人物与设定名录 ({{ overview?.stats.wikiEntryCount ?? 0 }})</span>
      </button>
      <button
        type="button"
        class="wiki-tab-btn"
        :class="{ active: activeTab === 'graph' }"
        @click="activeTab = 'graph'"
      >
        <i class="fa-solid fa-circle-nodes"></i>
        <span>互动关系图谱</span>
      </button>
      <button
        type="button"
        class="wiki-tab-btn"
        :class="{ active: activeTab === 'threads' }"
        @click="activeTab = 'threads'"
      >
        <i class="fa-solid fa-diagram-project"></i>
        <span>故事线索专题</span>
      </button>
    </nav>

    <div v-if="loading && !overview" class="loading-box">
      <i class="fa-solid fa-spinner fa-spin"></i>
      <span>正在整理全书分卷与分章档案…</span>
    </div>

    <!-- TAB 1: L2 分卷总览 + L3 分章档案卡 -->
    <section v-else-if="activeTab === 'volumes' && overview" class="volumes-section">
      <div class="volumes-toolbar">
        <input
          v-model="chapterSearch"
          type="text"
          class="search-input"
          placeholder="搜索章名、剧情梗概、出场人物或状态变动…"
        />
        <div class="toolbar-btns">
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="expandAllVolumes(true)">全部展开</button>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="expandAllVolumes(false)">全部折叠</button>
        </div>
      </div>

      <div v-if="filteredVolumes.length === 0" class="empty-box">
        <i class="fa-solid fa-book-open"></i>
        <p>当前筛选条件下没有找到分卷或章节档案。</p>
      </div>

      <!-- L2 分卷卡片 -->
      <article v-for="vol in filteredVolumes" :key="vol.volumeId" class="volume-card">
        <header class="volume-header" @click="toggleVolume(vol.volumeId)">
          <div class="vol-title-area">
            <i
              class="fa-solid vol-chevron"
              :class="expandedVolumes[vol.volumeId] ? 'fa-chevron-down' : 'fa-chevron-right'"
            ></i>
            <span class="vol-index-pill">第 {{ vol.volumeNumber }} 卷</span>
            <h2>{{ vol.title }}</h2>
            <span v-if="vol.isFallbackVolume" class="muted-tag">自动归卷</span>
          </div>
          <div class="vol-metrics">
            <span>第 {{ vol.startChapterOrder }}–{{ vol.endChapterOrder }} 章</span>
            <span>已写 {{ vol.writtenChapterCount }}/{{ vol.chapterCount }} 章</span>
            <span>已定稿 {{ vol.canonChapterCount }}</span>
            <span>{{ formatWords(vol.totalWordCount) }}</span>
          </div>
        </header>

        <!-- L2 卷级摘要与变迁对照（常驻简览，展开看明细和分章卡） -->
        <div class="volume-overview-body">
          <div class="vol-summary-grid">
            <div v-if="vol.plannedTheme || vol.plannedMilestones.length > 0" class="summary-pane planned-pane">
              <div class="pane-label"><i class="fa-solid fa-compass"></i> 本卷规划目标</div>
              <p v-if="vol.plannedTheme" class="pane-text">{{ vol.plannedTheme }}</p>
              <p v-if="vol.plannedEntryCondition || vol.plannedExitCondition" class="pane-sub">
                <span v-if="vol.plannedEntryCondition">起点：{{ vol.plannedEntryCondition }}</span>
                <span v-if="vol.plannedExitCondition"> · 终点：{{ vol.plannedExitCondition }}</span>
              </p>
              <ul v-if="vol.plannedMilestones.length > 0" class="milestone-list">
                <li v-for="(m, idx) in vol.plannedMilestones" :key="idx">{{ m }}</li>
              </ul>
            </div>

            <div class="summary-pane actual-pane">
              <div class="pane-label"><i class="fa-solid fa-scroll"></i> 本卷实际剧情总览</div>
              <p class="pane-text">{{ vol.actualSummary || '本卷暂无已提炼的章节梗概。' }}</p>
              <div class="vol-loop-strip">
                <span class="loop-stat">新埋伏笔 <strong>{{ vol.openedLoopCount }}</strong></span>
                <span class="loop-stat ok">本卷回收 <strong>{{ vol.resolvedLoopCount }}</strong></span>
                <span class="loop-stat warn">延续待收 <strong>{{ vol.carriedOutLoops.length }}</strong></span>
              </div>
            </div>
          </div>

          <!-- 本卷新登场词条 -->
          <div v-if="vol.newlyIntroducedEntries.length > 0" class="vol-sub-row">
            <span class="sub-row-label">本卷新登场：</span>
            <div class="pill-wrap">
              <button
                v-for="ent in vol.newlyIntroducedEntries"
                :key="ent.id"
                type="button"
                class="entity-pill"
                :class="`cat-${ent.category.toLowerCase()}`"
                @click="openEntityDrawer(ent.id)"
              >
                {{ ent.title }}
              </button>
            </div>
          </div>

          <!-- 本卷状态变迁 Diff -->
          <div v-if="vol.stateChanges.length > 0" class="vol-sub-row">
            <span class="sub-row-label">本卷关键状态变动：</span>
            <div class="diff-grid">
              <div v-for="(sc, idx) in vol.stateChanges.slice(0, 12)" :key="idx" class="diff-chip">
                <span class="diff-cat" :class="`cat-${sc.category.toLowerCase()}`">{{ stateCategoryLabel(sc.category) }}</span>
                <span class="diff-text">
                  <template v-if="sc.before">
                    <strong>{{ sc.subject }}</strong>：{{ sc.before }} → {{ sc.after }}
                  </template>
                  <template v-else>{{ sc.displayText }}</template>
                </span>
                <span class="diff-ch">第{{ sc.chapterOrder }}章</span>
              </div>
            </div>
          </div>
        </div>

        <!-- L3 分章档案卡列表（展开后显示） -->
        <div v-if="expandedVolumes[vol.volumeId]" class="chapters-timeline">
          <div v-if="vol.chapters.length === 0" class="empty-chapters">
            本卷在「截至第 {{ boundaryChapterOrder }} 章」范围内暂无章节记录。
          </div>

          <article v-for="ch in vol.chapters" :key="ch.chapterId" class="chapter-card">
            <div class="chapter-card-head">
              <div class="ch-head-left">
                <span class="ch-order">第 {{ ch.chapterOrder }} 章</span>
                <h3 class="ch-title">{{ ch.title || `第 ${ch.chapterOrder} 章` }}</h3>
                <span class="ch-tier-pill" :class="ch.authorityTier === 'CANON' ? 'is-canon' : 'is-draft'">
                  {{ ch.authorityTier === 'CANON' ? '已定稿' : '草稿' }}
                </span>
                <span v-if="ch.wordCount" class="ch-words">{{ ch.wordCount.toLocaleString() }} 字</span>
              </div>
              <div class="ch-head-actions">
                <button
                  type="button"
                  class="ink-btn ink-btn-ghost ink-btn-sm"
                  @click="askAiAboutChapter(ch)"
                >
                  <i class="fa-solid fa-comments"></i> 找 AI 聊本章
                </button>
                <button
                  type="button"
                  class="ink-btn ink-btn-primary ink-btn-sm"
                  @click="jumpToChapter(ch.chapterId, ch.chapterOrder)"
                >
                  <i class="fa-solid fa-feather-pointed"></i> 跳转正文
                </button>
              </div>
            </div>

            <p v-if="ch.summaryL0" class="ch-summary-l0">{{ ch.summaryL0 }}</p>
            <p v-else-if="ch.plannedGoal" class="ch-summary-l0 muted">规划目标：{{ ch.plannedGoal }}</p>
            <p v-else class="ch-summary-l0 muted">尚未提炼本章剧情梗概，写完后点击「检查并收尾」将自动生成。</p>

            <details v-if="ch.digestL1 && ch.digestL1 !== ch.summaryL0" class="ch-digest-details">
              <summary>展开详细剧情经过</summary>
              <p class="ch-digest-l1">{{ ch.digestL1 }}</p>
            </details>

            <p v-if="ch.cliffhanger" class="ch-cliffhanger">
              <i class="fa-solid fa-bolt"></i> 章尾留钩：{{ ch.cliffhanger }}
            </p>

            <!-- 出场词条胶囊 -->
            <div v-if="ch.mentionedEntities.length > 0" class="ch-row">
              <span class="ch-row-label">出场人物/设定：</span>
              <div class="pill-wrap">
                <button
                  v-for="ent in ch.mentionedEntities"
                  :key="ent.id"
                  type="button"
                  class="entity-pill sm"
                  :class="`cat-${ent.category.toLowerCase()}`"
                  @click="openEntityDrawer(ent.id)"
                >
                  {{ ent.title }}
                </button>
              </div>
            </div>

            <!-- 本章状态变动流水 -->
            <div v-if="ch.stateChanges.length > 0" class="ch-row">
              <span class="ch-row-label">状态变动：</span>
              <div class="pill-wrap">
                <span v-for="(sc, idx) in ch.stateChanges" :key="idx" class="state-log-pill">
                  {{ sc.displayText }}
                </span>
              </div>
            </div>

            <!-- 关键原话摘录 -->
            <div v-if="ch.verbatimQuotes.length > 0" class="ch-quotes">
              <div v-for="(q, idx) in ch.verbatimQuotes" :key="idx" class="quote-item">
                <span class="quote-speaker">{{ q.speaker }}：</span>
                <span class="quote-text">“{{ q.quote }}”</span>
              </div>
            </div>

            <!-- 伏笔埋设 / 回收 -->
            <div v-if="ch.openedLoops.length > 0 || ch.resolvedLoops.length > 0" class="ch-loops-row">
              <span v-for="loop in ch.openedLoops" :key="loop.id" class="loop-pill opened">
                埋下伏笔：{{ loop.text }}
              </span>
              <span v-for="(rl, idx) in ch.resolvedLoops" :key="`res-${idx}`" class="loop-pill resolved">
                已回收：{{ rl }}
              </span>
            </div>
          </article>
        </div>
      </article>
    </section>

    <!-- TAB 2: L1 全书分类实体名录与伏笔池 -->
    <section v-else-if="activeTab === 'entities' && overview" class="entities-section">
      <div class="entities-toolbar">
        <div class="cat-filter-pills">
          <button
            type="button"
            class="cat-btn"
            :class="{ active: selectedCategory === 'ALL' }"
            @click="selectedCategory = 'ALL'"
          >
            全部 ({{ overview.stats.wikiEntryCount }})
          </button>
          <button
            v-for="cat in WIKI_CATEGORIES"
            :key="cat"
            type="button"
            class="cat-btn"
            :class="{ active: selectedCategory === cat }"
            @click="selectedCategory = cat"
          >
            {{ WIKI_CATEGORY_LABELS[cat] }} ({{ (overview.entitiesByCategory[cat] ?? []).length }})
          </button>
        </div>
        <input
          v-model="entitySearch"
          type="text"
          class="search-input"
          placeholder="搜索人物名、别名、规则或地点…"
        />
      </div>

      <div v-if="filteredEntities.length === 0" class="empty-box">
        <i class="fa-solid fa-folder-open"></i>
        <p>暂无匹配的百科词条，可在右侧让 AI 帮您从正文提炼，或点击右上角「编辑词条」新建。</p>
      </div>

      <div v-else class="entity-card-grid">
        <article
          v-for="item in filteredEntities"
          :key="item.id"
          class="entity-card"
          @click="openEntityDrawer(item.id)"
        >
          <div class="entity-card-head">
            <span class="cat-badge" :class="`cat-${item.category.toLowerCase()}`">
              {{ WIKI_CATEGORY_LABELS[item.category] }}
            </span>
            <span v-if="item.lifeStatus && item.lifeStatus !== 'ALIVE'" class="life-badge" :class="`life-${item.lifeStatus.toLowerCase()}`">
              {{ lifeStatusLabel(item.lifeStatus) }}
            </span>
            <span v-if="item.redacted" class="life-badge life-dead">未揭晓</span>
          </div>

          <h3>{{ item.title }}</h3>
          <p v-if="item.aliases.length > 0" class="entity-aliases">别名：{{ item.aliases.join(' / ') }}</p>
          <p class="entity-summary">{{ item.summaryL0 || '暂无简介' }}</p>

          <div class="entity-meta-chips">
            <span v-if="item.currentRealm" class="meta-chip">境界：{{ item.currentRealm }}</span>
            <span v-if="item.currentLocation" class="meta-chip">位置：{{ item.currentLocation }}</span>
            <span v-if="item.firstSeenChapterOrder" class="meta-chip">首见第 {{ item.firstSeenChapterOrder }} 章</span>
            <span class="meta-chip">出场 {{ item.mentionCount }} 章</span>
          </div>

          <p v-if="item.latestProgressionSummary" class="entity-latest-prog">
            <strong>第 {{ item.latestProgressionChapterOrder }} 章近况：</strong>{{ item.latestProgressionSummary }}
          </p>
        </article>
      </div>

      <!-- 全书活跃伏笔汇总 -->
      <article v-if="overview.activeOpenLoops.length > 0" class="loops-overview-card">
        <h3><i class="fa-solid fa-bookmark"></i> 当前未回收伏笔清单（{{ overview.activeOpenLoops.length }}）</h3>
        <div class="loops-list">
          <div v-for="loop in overview.activeOpenLoops" :key="loop.id" class="loop-row">
            <span class="loop-ch-tag">第 {{ loop.openedChapterOrder }} 章</span>
            <span class="loop-text">{{ loop.text }}</span>
            <span v-if="loop.priority === 'HIGH'" class="loop-priority-tag">重要</span>
          </div>
        </div>
      </article>
    </section>

    <!-- TAB 3: 互动关系图谱（复用现有 ECharts 交互式网络） -->
    <section v-else-if="activeTab === 'graph'" class="embedded-panel">
      <WikiRelationGraphView
        :project-id="projectId"
        :branch-id="branchId"
        :boundary-chapter-order="boundaryChapterOrder"
        :include-draft-overlay="includeDraftOverlay"
        :include-boundary-state="true"
        @select-wiki="openEntityDrawer"
        @select-thread="openThreadTab"
        @search-in-novel="handleSearchInNovel"
      />
    </section>

    <!-- TAB 4: 故事线索专题（复用现有 DeepWikiThreadsView） -->
    <section v-else-if="activeTab === 'threads'" class="embedded-panel">
      <DeepWikiThreadsView
        :project-id="projectId"
        :branch-id="branchId"
        :initial-thread-id="selectedThreadId"
        @jump-chapter="handleThreadChapterJump"
        @select-wiki="openEntityDrawer"
      />
    </section>

    <!-- 点击词条弹出的侧栏详情抽屉（无需离开当前总览页） -->
    <el-drawer
      v-model="entityDrawerVisible"
      :title="activeEntityDetail?.title || '词条详情'"
      size="460px"
    >
      <div v-if="entityDrawerLoading" class="drawer-loading">
        <i class="fa-solid fa-spinner fa-spin"></i> 正在读取词条档案…
      </div>
      <div v-else-if="activeEntityDetail" class="entity-drawer-body">
        <div class="drawer-badges">
          <span class="cat-badge" :class="`cat-${activeEntityDetail.category.toLowerCase()}`">
            {{ WIKI_CATEGORY_LABELS[activeEntityDetail.category] }}
          </span>
          <span class="ch-tier-pill" :class="activeEntityDetail.authorityTier === 'CANON' ? 'is-canon' : 'is-draft'">
            {{ activeEntityDetail.authorityTier === 'CANON' ? '已定稿设定' : '草稿设定' }}
          </span>
          <span v-if="activeEntityDetail.visibility === 'SPOILER_HIDDEN'" class="life-badge life-missing">
            第 {{ activeEntityDetail.revealChapterOrder ?? '?' }} 章揭晓
          </span>
        </div>

        <p v-if="activeEntityDetail.aliases.length > 0" class="drawer-aliases">
          别名 / 称呼：{{ activeEntityDetail.aliases.join('、') }}
        </p>

        <div v-if="activeEntityDetail.summaryL0" class="drawer-block">
          <h4>一句话简介</h4>
          <p>{{ activeEntityDetail.summaryL0 }}</p>
        </div>

        <div class="drawer-block">
          <h4>详细设定</h4>
          <div class="drawer-markdown">{{ activeEntityDetail.contentMarkdown || '暂无详细正文说明。' }}</div>
        </div>

        <div class="drawer-block">
          <h4>剧情演变记录（截至第 {{ boundaryChapterOrder }} 章）</h4>
          <p v-if="visibleEntityProgressions.length === 0" class="muted-note">截至当前章节暂无演变记录。</p>
          <ul v-else class="progression-list">
            <li v-for="prog in visibleEntityProgressions" :key="prog.id">
              <span class="prog-ch">第 {{ prog.chapterOrder }} 章</span>
              <div class="prog-body">
                <p>{{ prog.summary }}</p>
                <small v-if="prog.evidenceQuote">“{{ prog.evidenceQuote }}”</small>
              </div>
            </li>
          </ul>
        </div>

        <div class="drawer-actions">
          <button type="button" class="ink-btn ink-btn-secondary ink-btn-sm" @click="askAiAboutEntity(activeEntityDetail)">
            <i class="fa-solid fa-comments"></i> 找 AI 聊这个设定
          </button>
          <button type="button" class="ink-btn ink-btn-outline ink-btn-sm" @click="editEntityInDesign(activeEntityDetail.id)">
            <i class="fa-solid fa-pen"></i> 去设定集修改
          </button>
        </div>
      </div>
    </el-drawer>
  </main>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  WIKI_CATEGORIES,
  WIKI_CATEGORY_LABELS,
  narrativeOsClient,
  type BookWikiEntityOverviewItem,
  type BookWikiOverview,
  type ChapterWikiCard,
  type TemporalWikiEntry,
  type VolumeWikiOverview,
  type WikiCategory,
  type WikiThreadCitation,
} from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { usePiDock } from '@/composables/usePiDock'
import WikiRelationGraphView from '@/views/NarrativeExplorer/components/WikiRelationGraphView.vue'
import DeepWikiThreadsView from '@/views/NarrativeExplorer/components/DeepWikiThreadsView.vue'

const route = useRoute()
const router = useRouter()
const workingContextStore = useWorkingContextStore()
const deliveryStore = useWorkbenchDeliveryStore()
const piDock = usePiDock()

const projectId = computed(() => String(route.params.projectId ?? ''))
const branchId = computed(() => String(route.params.branchId ?? 'main'))

const loading = ref(false)
const error = ref('')
const overview = ref<BookWikiOverview | null>(null)
const activeTab = ref<'volumes' | 'entities' | 'graph' | 'threads'>('volumes')

const boundaryChapterOrder = ref<number>(1)
const maxChapterOrder = ref<number>(1)
const includeDraftOverlay = ref(true)
const spoilerSafeMode = ref(false)
const initializedBoundary = ref(false)

const chapterSearch = ref('')
const entitySearch = ref('')
const selectedCategory = ref<'ALL' | WikiCategory>('ALL')
const selectedThreadId = ref('')
const expandedVolumes = reactive<Record<string, boolean>>({})

const entityDrawerVisible = ref(false)
const entityDrawerLoading = ref(false)
const activeEntityDetail = ref<TemporalWikiEntry | null>(null)

const formatWords = (n: number) => {
  if (!n) return '0 字'
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万字`
  return `${n.toLocaleString()} 字`
}

const stateCategoryLabel = (cat: string) => ({
  REALM: '境界',
  LIFE_STATUS: '生死',
  LOCATION: '位置',
  ITEM: '物品',
  FIXTURE: '场景',
  RELATION: '关系',
  DEADLINE: '期限',
  ENTITY_STATE: '规则',
}[cat] ?? '变动')

const lifeStatusLabel = (status: string) => ({
  ALIVE: '存活',
  INJURED: '受伤',
  DEAD: '已故',
  MISSING: '失踪',
  UNKNOWN: '不明',
}[status] ?? status)

let loadSeq = 0
const loadOverview = async () => {
  if (!projectId.value || !branchId.value) return
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  try {
    const res = await narrativeOsClient.getBookWikiOverview(
      { projectId: projectId.value, branchId: branchId.value },
      {
        ...(initializedBoundary.value ? { boundaryChapterOrder: boundaryChapterOrder.value } : {}),
        includeDraftOverlay: includeDraftOverlay.value,
        revealSpoilers: !spoilerSafeMode.value,
      }
    )
    if (seq !== loadSeq) return
    overview.value = res
    maxChapterOrder.value = Math.max(1, res.maxChapterOrder || 1)
    if (!initializedBoundary.value) {
      boundaryChapterOrder.value = Math.max(1, res.boundaryChapterOrder || res.maxChapterOrder || 1)
      initializedBoundary.value = true
    } else if (boundaryChapterOrder.value > maxChapterOrder.value) {
      boundaryChapterOrder.value = maxChapterOrder.value
    }
    // Expand the first (or latest) volume by default
    if (res.volumes.length > 0 && Object.keys(expandedVolumes).length === 0) {
      expandedVolumes[res.volumes[res.volumes.length - 1]!.volumeId] = true
      expandedVolumes[res.volumes[0]!.volumeId] = true
    }
  } catch (err: any) {
    if (seq === loadSeq) {
      error.value = err?.message || '读取作品百科总览失败'
    }
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

const jumpToLatestBoundary = () => {
  boundaryChapterOrder.value = maxChapterOrder.value
  void loadOverview()
}

const toggleVolume = (volumeId: string) => {
  expandedVolumes[volumeId] = !expandedVolumes[volumeId]
}

const expandAllVolumes = (open: boolean) => {
  for (const vol of overview.value?.volumes ?? []) {
    expandedVolumes[vol.volumeId] = open
  }
}

const filteredVolumes = computed<VolumeWikiOverview[]>(() => {
  const vols = overview.value?.volumes ?? []
  const q = chapterSearch.value.trim().toLowerCase()
  if (!q) return [...vols]
  return vols
    .map((vol) => {
      const volMatch =
        vol.title.toLowerCase().includes(q) ||
        (vol.actualSummary || '').toLowerCase().includes(q) ||
        (vol.plannedTheme || '').toLowerCase().includes(q)
      const matchedChapters = vol.chapters.filter(
        (ch) =>
          ch.title.toLowerCase().includes(q) ||
          ch.summaryL0.toLowerCase().includes(q) ||
          (ch.digestL1 || '').toLowerCase().includes(q) ||
          ch.mentionedEntities.some((e) => e.title.toLowerCase().includes(q)) ||
          ch.stateChanges.some((s) => s.displayText.toLowerCase().includes(q))
      )
      if (volMatch) return vol
      if (matchedChapters.length > 0) {
        return { ...vol, chapters: matchedChapters }
      }
      return null
    })
    .filter((v): v is VolumeWikiOverview => Boolean(v))
})

const filteredEntities = computed<BookWikiEntityOverviewItem[]>(() => {
  if (!overview.value) return []
  const list: BookWikiEntityOverviewItem[] =
    selectedCategory.value === 'ALL'
      ? WIKI_CATEGORIES.flatMap((cat) => [...(overview.value?.entitiesByCategory[cat] ?? [])])
      : [...(overview.value.entitiesByCategory[selectedCategory.value] ?? [])]
  const q = entitySearch.value.trim().toLowerCase()
  if (!q) return list
  return list.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.summaryL0.toLowerCase().includes(q) ||
      item.aliases.some((a) => a.toLowerCase().includes(q))
  )
})

const visibleEntityProgressions = computed(() => {
  const progs = activeEntityDetail.value?.progressions ?? []
  return progs
    .filter(
      (p) =>
        p.chapterOrder <= boundaryChapterOrder.value &&
        (includeDraftOverlay.value || p.authorityTier === 'CANON')
    )
    .sort((a, b) => a.chapterOrder - b.chapterOrder)
})

const openEntityDrawer = async (entryId: string) => {
  entityDrawerVisible.value = true
  entityDrawerLoading.value = true
  activeEntityDetail.value = null
  try {
    activeEntityDetail.value = await narrativeOsClient.getTemporalWikiEntry(entryId)
  } finally {
    entityDrawerLoading.value = false
  }
}

const jumpToChapter = (chapterId: string, chapterOrder?: number) => {
  deliveryStore.requestChapterJump({
    projectId: projectId.value,
    branchId: branchId.value,
    chapterId,
    ...(chapterOrder !== undefined ? { chapterOrder } : {}),
  })
  void router.push({
    name: 'NarrativeWrite',
    params: { projectId: projectId.value, branchId: branchId.value, chapterId },
  })
}

const askAiAboutChapter = (ch: ChapterWikiCard) => {
  const prompt = `我们来聊聊第 ${ch.chapterOrder} 章《${ch.title}》：${ch.summaryL0 ? `目前这章的梗概是「${ch.summaryL0}」。` : ''}请帮我梳理一下这章的伏笔衔接、人物动机，以及接下来适合怎么展开？`
  piDock.focusWithRole('ARCHITECT', prompt, { autoSend: true })
}

const askAiAboutEntity = (entry: TemporalWikiEntry) => {
  const prompt = `我们来聊聊作品设定「${entry.title}」（${WIKI_CATEGORY_LABELS[entry.category]}），截至第 ${boundaryChapterOrder.value} 章，它还有哪些可以深化或回收的伏笔空间？`
  piDock.focusWithRole('ARCHITECT', prompt, { autoSend: true })
  entityDrawerVisible.value = false
}

const editEntityInDesign = (entryId: string) => {
  workingContextStore.setFocusedObject('DESIGN_ARTIFACT', entryId)
  entityDrawerVisible.value = false
  goDesign()
}

const openThreadTab = (threadId: string) => {
  selectedThreadId.value = threadId
  activeTab.value = 'threads'
}

const handleThreadChapterJump = (citation: WikiThreadCitation) => {
  jumpToChapter(citation.chapterId, citation.chapterOrder)
}

const handleSearchInNovel = (query: string) => {
  chapterSearch.value = query
  activeTab.value = 'volumes'
  expandAllVolumes(true)
}

const goDesign = () => {
  void router.push({ name: 'NarrativeDesign', params: { projectId: projectId.value, branchId: branchId.value } })
}

const goPlan = () => {
  void router.push({ name: 'NarrativePlan', params: { projectId: projectId.value, branchId: branchId.value } })
}

watch(
  [projectId, branchId],
  ([p, b]) => {
    if (p && b) {
      workingContextStore.setScope(p, b)
      initializedBoundary.value = false
      void loadOverview()
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.book-wiki-page {
  max-width: 1180px;
  margin: 0 auto;
  padding: 20px 24px 44px;
  color: var(--nos-text-primary);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.wiki-hero {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}

.hero-eyebrow-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.eyebrow {
  font-size: 11px;
  font-weight: 700;
  color: var(--nos-accent);
  letter-spacing: 0.06em;
}

.date-pill {
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border: 1px solid var(--nos-accent-border);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.book-title {
  margin: 6px 0 4px;
  font-size: 24px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
}

.book-premise {
  margin: 0;
  font-size: 13px;
  color: var(--nos-text-secondary);
  line-height: 1.55;
  max-width: 720px;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.timeline-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 11px 16px;
  border-radius: var(--nos-radius-lg);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
}

.slider-group {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 260px;
  flex-wrap: wrap;
}

.filter-label {
  font-size: 13px;
  color: var(--nos-text-primary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;

  i { color: var(--nos-accent); }
  small { color: var(--nos-text-muted); }
}

.boundary-slider {
  flex: 1;
  min-width: 140px;
  max-width: 320px;
  accent-color: var(--nos-accent);
}

.filter-toggles {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.toggle-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 12px;
  color: var(--nos-text-secondary);
  cursor: pointer;
  user-select: none;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 10px;
}

.stat-card {
  padding: 12px 14px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.stat-label {
  font-size: 11.5px;
  color: var(--nos-text-muted);
}

.stat-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--nos-text-primary);
  small { font-size: 13px; color: var(--nos-text-muted); font-weight: 500; }
}

.loop-open { color: var(--state-warning-on); }

.wiki-tabs {
  display: flex;
  gap: 6px;
  padding: 5px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  overflow-x: auto;
}

.wiki-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 14px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--nos-text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;

  &:hover:not(.active) {
    background: var(--nos-surface-2);
    color: var(--nos-text-primary);
  }

  &.active {
    background: var(--nos-accent-bg);
    color: var(--nos-accent);
    border-color: var(--nos-accent-border);
    font-weight: 600;
  }
}

.error-banner {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--nos-radius-md);
  background: var(--state-danger-surface);
  border: 1px solid var(--state-danger-border);
  color: var(--state-danger-on);
  font-size: 13px;
}

.loading-box, .empty-box {
  padding: 40px 20px;
  text-align: center;
  color: var(--nos-text-secondary);
  background: var(--nos-surface-1);
  border: 1px dashed var(--nos-border-strong);
  border-radius: var(--nos-radius-lg);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.volumes-section, .entities-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.volumes-toolbar, .entities-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.search-input {
  flex: 1;
  min-width: 220px;
  max-width: 420px;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--nos-text-primary);
  font-size: 13px;
}

.toolbar-btns, .cat-filter-pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.volume-card {
  border-radius: var(--nos-radius-lg);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  overflow: hidden;
  box-shadow: var(--nos-shadow-xs);
}

.volume-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 18px;
  background: var(--nos-surface-2);
  border-bottom: 1px solid var(--nos-border);
  cursor: pointer;
}

.vol-title-area {
  display: flex;
  align-items: center;
  gap: 8px;

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    font-family: var(--nos-font-manuscript);
  }
}

.vol-chevron { font-size: 12px; color: var(--nos-text-muted); width: 14px; }

.vol-index-pill {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.muted-tag {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-muted);
}

.vol-metrics {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.volume-overview-body {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.vol-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}

.summary-pane {
  padding: 12px 14px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pane-label {
  font-size: 12px;
  font-weight: 700;
  color: var(--nos-accent);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pane-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--nos-text-primary);
}

.pane-sub {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.milestone-list {
  margin: 2px 0 0;
  padding-left: 16px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.vol-loop-strip {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 1px solid var(--nos-border-subtle);
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.loop-stat.ok strong { color: var(--state-success-on); }
.loop-stat.warn strong { color: var(--state-warning-on); }

.vol-sub-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sub-row-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-secondary);
}

.pill-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.entity-pill {
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover {
    border-color: var(--nos-accent);
    background: var(--nos-accent-bg);
    color: var(--nos-accent);
  }

  &.sm {
    padding: 2px 8px;
    font-size: 11.5px;
  }
}

.diff-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.diff-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 12px;
}

.diff-cat {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.diff-ch {
  font-size: 10.5px;
  color: var(--nos-text-muted);
}

.chapters-timeline {
  border-top: 1px solid var(--nos-border);
  padding: 14px 18px 18px;
  background: var(--nos-surface-0);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.empty-chapters {
  font-size: 12.5px;
  color: var(--nos-text-muted);
  text-align: center;
  padding: 16px;
}

.chapter-card {
  padding: 14px 16px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.chapter-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.ch-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ch-order {
  font-size: 12px;
  font-weight: 700;
  color: var(--nos-accent);
}

.ch-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
}

.ch-tier-pill {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  font-weight: 600;
  &.is-canon { background: var(--state-success-surface); color: var(--state-success-on); }
  &.is-draft { background: var(--nos-surface-2); color: var(--nos-text-muted); }
}

.ch-words {
  font-size: 11.5px;
  color: var(--nos-text-muted);
}

.ch-head-actions {
  display: flex;
  gap: 6px;
}

.ch-summary-l0 {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--nos-text-primary);
  &.muted { color: var(--nos-text-muted); font-size: 12.5px; }
}

.ch-digest-details {
  font-size: 12.5px;
  color: var(--nos-text-secondary);
  summary { cursor: pointer; color: var(--nos-accent); font-weight: 500; }
}

.ch-digest-l1 {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  line-height: 1.65;
  white-space: pre-wrap;
}

.ch-cliffhanger {
  margin: 0;
  font-size: 12.5px;
  color: var(--state-warning-on);
}

.ch-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex-wrap: wrap;
}

.ch-row-label {
  font-size: 12px;
  color: var(--nos-text-muted);
  white-space: nowrap;
  padding-top: 2px;
}

.state-log-pill {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-primary);
}

.ch-quotes {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-left: 3px solid var(--nos-accent);
  background: var(--nos-surface-2);
  border-radius: 0 var(--nos-radius-xs) var(--nos-radius-xs) 0;
  font-size: 12.5px;
}

.quote-speaker {
  font-weight: 700;
  color: var(--nos-accent);
}

.ch-loops-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.loop-pill {
  font-size: 11.5px;
  padding: 2px 9px;
  border-radius: 999px;
  &.opened {
    background: var(--state-warning-surface);
    color: var(--state-warning-on);
    border: 1px solid var(--state-warning-border);
  }
  &.resolved {
    background: var(--state-success-surface);
    color: var(--state-success-on);
    border: 1px solid var(--state-success-border);
  }
}

.cat-btn {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
  font-size: 12px;
  cursor: pointer;

  &.active {
    background: var(--nos-accent-bg);
    border-color: var(--nos-accent-border);
    color: var(--nos-accent);
    font-weight: 600;
  }
}

.entity-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}

.entity-card {
  padding: 14px 16px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;

  &:hover {
    border-color: var(--nos-accent);
    box-shadow: var(--nos-shadow-sm);
  }

  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    font-family: var(--nos-font-manuscript);
  }
}

.entity-card-head, .drawer-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cat-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.life-badge {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  font-weight: 600;
  &.life-dead { background: var(--state-danger-surface); color: var(--state-danger-on); }
  &.life-injured, &.life-missing { background: var(--state-warning-surface); color: var(--state-warning-on); }
}

.entity-aliases, .drawer-aliases {
  margin: 0;
  font-size: 11.5px;
  color: var(--nos-text-muted);
}

.entity-summary {
  margin: 0;
  font-size: 12.5px;
  color: var(--nos-text-secondary);
  line-height: 1.55;
}

.entity-meta-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.meta-chip {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
}

.entity-latest-prog {
  margin: 0;
  padding-top: 6px;
  border-top: 1px solid var(--nos-border-subtle);
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.loops-overview-card {
  padding: 16px 18px;
  border-radius: var(--nos-radius-lg);
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 10px;

  h3 { margin: 0; font-size: 15px; display: flex; align-items: center; gap: 7px; }
}

.loops-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.loop-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  font-size: 12.5px;
}

.loop-ch-tag {
  font-size: 11px;
  font-weight: 700;
  color: var(--nos-accent);
  white-space: nowrap;
}

.loop-text { flex: 1; }

.loop-priority-tag {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
}

.embedded-panel {
  min-height: 540px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  background: var(--nos-surface-1);
  overflow: hidden;
  padding: 12px;
}

.drawer-loading {
  padding: 24px;
  color: var(--nos-text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;
}

.entity-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.drawer-block {
  display: flex;
  flex-direction: column;
  gap: 6px;

  h4 { margin: 0; font-size: 13px; font-weight: 700; color: var(--nos-text-secondary); }
  p { margin: 0; font-size: 13px; line-height: 1.6; }
}

.drawer-markdown {
  padding: 10px 12px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
}

.progression-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;

  li {
    display: flex;
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--nos-radius-sm);
    background: var(--nos-surface-2);
    border: 1px solid var(--nos-border);
  }
}

.prog-ch {
  font-size: 11px;
  font-weight: 700;
  color: var(--nos-accent);
  white-space: nowrap;
}

.prog-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  p { margin: 0; font-size: 12.5px; }
  small { color: var(--nos-text-muted); font-size: 11.5px; }
}

.muted-note {
  font-size: 12px;
  color: var(--nos-text-muted);
}

.drawer-actions {
  display: flex;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--nos-border-subtle);
}
</style>
