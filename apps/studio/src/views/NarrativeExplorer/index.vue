<template>
  <section class="explorer" :class="{ 'is-focus': focusLayout.focusMode }">
    <header v-if="!focusLayout.focusMode" class="explorer-header">
      <div class="header-info">
        <p class="eyebrow">作品关系与线索</p>
        <h1 class="page-title">故事脉络与关系图谱</h1>
        <p class="page-desc">
          按章节进度查看人物关系、线索专题与原文出处，自动防止未来剧透。
        </p>
      </div>

      <div class="header-actions">
        <button
          v-if="appConfig.developerMode"
          type="button"
          class="ink-btn ink-btn-ghost"
          @click="showLegacyTabs = !showLegacyTabs"
        >
          <i class="fa-solid fa-sliders"></i>
          <span>{{ showLegacyTabs ? '收起旧版内核诊断' : '旧版内核诊断 (8)' }}</span>
        </button>
        <button type="button" class="ink-btn ink-btn-outline" @click="refreshCurrentView">
          <i class="fa-solid fa-rotate"></i>
          <span>刷新视图</span>
        </button>
      </div>
    </header>

    <nav class="explorer-nav" aria-label="叙事探察视角">
      <button
        v-for="tab in visibleTabs"
        :key="tab.id"
        type="button"
        class="nav-tab"
        :class="{ active: activeTab === tab.id }"
        @click="activeTab = tab.id"
      >
        <i :class="tab.icon" class="tab-icon"></i>
        <span class="tab-label">{{ tab.label }}</span>
      </button>
    </nav>

    <StoryTimelineScrubber
      v-if="(activeTab === 'NOVEL_GRAPH' || activeTab === 'WIKI_GRAPH') && chapters.length > 0"
      :chapters="chapters"
      :boundary-chapter-id="sharedBoundaryChapterId"
      :include-boundary-state="sharedIncludeBoundaryState"
      :include-draft-overlay="sharedIncludeDraftOverlay"
      @update:boundary-chapter-id="sharedBoundaryChapterId = $event"
      @update:include-boundary-state="sharedIncludeBoundaryState = $event"
      @update:include-draft-overlay="sharedIncludeDraftOverlay = $event"
    />

    <main class="explorer-main">
      <NovelGraphPanel
        v-if="activeTab === 'NOVEL_GRAPH'"
        :project-id="projectId"
        :branch-id="branchId"
        :chapters="chapters"
        :boundary-chapter-id="sharedBoundaryChapterId"
        :include-draft-overlay="sharedIncludeDraftOverlay"
        :include-boundary-state="sharedIncludeBoundaryState"
        :initial-query="novelSearchSeed"
        @jump-chapter="handleJumpChapter"
      />
      <WikiRelationGraphView
        v-else-if="activeTab === 'WIKI_GRAPH'"
        :project-id="projectId"
        :branch-id="branchId"
        :boundary-chapter-order="sharedBoundaryOrder"
        :include-draft-overlay="sharedIncludeDraftOverlay"
        :include-boundary-state="sharedIncludeBoundaryState"
        @select-wiki="handleSelectWiki"
        @select-thread="handleSelectThread"
        @search-in-novel="handleSearchInNovel"
      />
      <DeepWikiThreadsView
        v-else-if="activeTab === 'DEEP_WIKI'"
        :project-id="projectId"
        :branch-id="branchId"
        :initial-thread-id="selectedThreadId"
        @jump-chapter="handleJumpChapter"
        @select-wiki="handleSelectWiki"
      />
      <ExploreSearch
        v-else-if="activeTab === 'SEARCH'"
        :project-id="projectId"
        :branch-id="branchId"
        :boundary-chapter-id="activeChapterId"
        @select-object="onSelectObject"
      />
      <PlanRouteView
        v-else-if="activeTab === 'PLAN_ROUTE'"
        :project-id="projectId"
        :branch-id="branchId"
        @select-object="onSelectObject"
      />
      <CanonTimelineView
        v-else-if="activeTab === 'CANON_TIMELINE'"
        :project-id="projectId"
        :branch-id="branchId"
        @select-object="onSelectObject"
        @inspect-evidence="navigateToEvidence"
      />
      <RealizationView
        v-else-if="activeTab === 'REALIZATION'"
        :project-id="projectId"
        :branch-id="branchId"
        :initial-chapter-id="activeChapterId"
        @select-object="onSelectObject"
      />
      <KnowledgeView
        v-else-if="activeTab === 'KNOWLEDGE'"
        :project-id="projectId"
        :branch-id="branchId"
        @select-object="onSelectObject"
      />
      <ImpactGraphView
        v-else-if="activeTab === 'IMPACT'"
        :project-id="projectId"
        :branch-id="branchId"
        :initial-node-id="selectedObjectId"
        @select-object="onSelectObject"
      />
      <EvidenceTraceView
        v-else-if="activeTab === 'EVIDENCE'"
        :project-id="projectId"
        :branch-id="branchId"
        :initial-anchor-id="evidenceAnchorToInspect"
        @select-object="onSelectObject"
      />
      <EntityIdentityInspector
        v-else-if="activeTab === 'ENTITY_IDENTITY'"
        :project-id="projectId"
        :branch-id="branchId"
        :initial-entity-id="selectedEntityToInspect"
        @select-object="onSelectObject"
      />
    </main>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { useFocusLayoutStore } from '@/stores/focus-layout'
import { useAppConfigStore } from '@/stores/app-config'
import { narrativeOsClient, type ChapterRecord, type WikiThreadCitation } from '@/services/narrative-os-client'
import StoryTimelineScrubber from './components/StoryTimelineScrubber.vue'
import DeepWikiThreadsView from './components/DeepWikiThreadsView.vue'
import WikiRelationGraphView from './components/WikiRelationGraphView.vue'
import NovelGraphPanel from './components/NovelGraphPanel.vue'
import ExploreSearch from './components/ExploreSearch.vue'
import PlanRouteView from './components/PlanRouteView.vue'
import CanonTimelineView from './components/CanonTimelineView.vue'
import RealizationView from './components/RealizationView.vue'
import KnowledgeView from './components/KnowledgeView.vue'
import ImpactGraphView from './components/ImpactGraphView.vue'
import EvidenceTraceView from './components/EvidenceTraceView.vue'
import EntityIdentityInspector from './components/EntityIdentityInspector.vue'

interface TabDef {
  id: string
  label: string
  icon: string
}

const primaryTabs: TabDef[] = [
  { id: 'NOVEL_GRAPH', label: '状态沙盘与原文溯源', icon: 'fa-solid fa-crosshairs' },
  { id: 'WIKI_GRAPH', label: '关系网络', icon: 'fa-solid fa-circle-nodes' },
  { id: 'DEEP_WIKI', label: '线索专题', icon: 'fa-solid fa-layer-group' },
]

const legacyTabs: TabDef[] = [
  { id: 'SEARCH', label: '内核检索', icon: 'fa-solid fa-magnifying-glass' },
  { id: 'PLAN_ROUTE', label: '计划路线', icon: 'fa-solid fa-route' },
  { id: 'CANON_TIMELINE', label: '正典时间线', icon: 'fa-solid fa-timeline' },
  { id: 'REALIZATION', label: '计划 vs 实际', icon: 'fa-solid fa-scale-balanced' },
  { id: 'KNOWLEDGE', label: '知识矩阵', icon: 'fa-solid fa-brain' },
  { id: 'IMPACT', label: '影响图', icon: 'fa-solid fa-diagram-project' },
  { id: 'EVIDENCE', label: '证据链', icon: 'fa-solid fa-link' },
  { id: 'ENTITY_IDENTITY', label: '实体身份', icon: 'fa-solid fa-id-badge' }
]

const route = useRoute()
const router = useRouter()
const workingContextStore = useWorkingContextStore()
const deliveryStore = useWorkbenchDeliveryStore()
const focusLayout = useFocusLayoutStore()
const appConfig = useAppConfigStore()

const activeTab = ref<string>('NOVEL_GRAPH')
const showLegacyTabs = ref(false)
const chapters = ref<readonly ChapterRecord[]>([])
const sharedBoundaryChapterId = ref<string>('')
const sharedIncludeBoundaryState = ref(true)
const sharedIncludeDraftOverlay = ref(true)
const novelSearchSeed = ref<string>('')
const selectedThreadId = ref<string>('')
const selectedObjectId = ref<string>('')
const evidenceAnchorToInspect = ref<string>('')
const selectedEntityToInspect = ref<string>('')

const visibleTabs = computed(() =>
  appConfig.developerMode && showLegacyTabs.value ? [...primaryTabs, ...legacyTabs] : primaryTabs
)

const projectId = computed(() => String(route.params.projectId ?? ''))
const branchId = computed(() => String(route.params.branchId ?? 'main'))
const activeChapterId = computed(() => String(route.params.chapterId ?? route.query.chapterId ?? ''))
const sharedBoundaryOrder = computed(() => {
  const found = chapters.value.find((c) => c.chapterId === sharedBoundaryChapterId.value)
  return found?.narrativeOrder ?? chapters.value[chapters.value.length - 1]?.narrativeOrder ?? 1
})

const loadChapters = async () => {
  if (!projectId.value || !branchId.value) return
  const list = await narrativeOsClient.listChapters({
    projectId: projectId.value,
    branchId: branchId.value,
  })
  chapters.value = [...list].sort((a, b) => a.narrativeOrder - b.narrativeOrder)
  if (chapters.value.length > 0 && !chapters.value.some((c) => c.chapterId === sharedBoundaryChapterId.value)) {
    sharedBoundaryChapterId.value =
      activeChapterId.value || chapters.value[chapters.value.length - 1]!.chapterId
  }
}

watch([projectId, branchId], () => {
  void loadChapters()
}, { immediate: true })

watch(
  () => deliveryStore.pendingDeliveries.some((d) => d.target === 'wiki_thread_create'),
  (hasPending) => {
    if (hasPending) {
      activeTab.value = 'DEEP_WIKI'
    }
  },
  { immediate: true }
)

const handleJumpChapter = (
  citation: WikiThreadCitation & { paragraphIndex?: number; highlightSnippet?: string }
) => {
  if (!projectId.value || !branchId.value) return
  deliveryStore.requestChapterJump({
    projectId: projectId.value,
    branchId: branchId.value,
    chapterId: citation.chapterId,
    chapterOrder: citation.chapterOrder,
    ...(citation.paragraphIndex !== undefined ? { paragraphIndex: citation.paragraphIndex } : {}),
    ...(citation.highlightSnippet ? { highlightSnippet: citation.highlightSnippet } : {}),
  })
  void router.push({
    name: 'NarrativeWrite',
    params: {
      projectId: projectId.value,
      branchId: branchId.value,
      chapterId: citation.chapterId,
    },
  })
}

const handleSearchInNovel = (query: string) => {
  novelSearchSeed.value = query
  activeTab.value = 'NOVEL_GRAPH'
}

const handleSelectWiki = (wikiId: string) => {
  workingContextStore.setFocusedObject('DESIGN_ARTIFACT', wikiId)
  if (!projectId.value || !branchId.value) return
  void router.push({
    name: 'NarrativeDesign',
    params: {
      projectId: projectId.value,
      branchId: branchId.value,
    },
  })
}

const handleSelectThread = (threadId: string) => {
  selectedThreadId.value = threadId
  activeTab.value = 'DEEP_WIKI'
}

const onSelectObject = (type: string, id: string) => {
  selectedObjectId.value = id
  workingContextStore.setFocusedObject(type, id)

  if (type === 'ENTITY') {
    selectedEntityToInspect.value = id
  } else if (type === 'EVIDENCE_ANCHOR') {
    evidenceAnchorToInspect.value = id
  }
}

const navigateToEvidence = (anchorId: string) => {
  evidenceAnchorToInspect.value = anchorId
  showLegacyTabs.value = true
  activeTab.value = 'EVIDENCE'
  workingContextStore.setFocusedObject('EVIDENCE_ANCHOR', anchorId)
}

const refreshCurrentView = () => {
  const current = activeTab.value
  activeTab.value = ''
  setTimeout(() => {
    activeTab.value = current
  }, 10)
}
</script>

<style scoped lang="scss">
.explorer {
  min-height: 100%;
  padding: 22px 26px 36px;
  color: var(--nos-text-primary);
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.explorer-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 14px;
}

.header-info {
  flex: 1;
  min-width: 260px;
}

.eyebrow {
  margin: 0 0 4px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--nos-accent);
}

.page-title {
  margin: 0 0 6px;
  font-size: 22px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
  color: var(--nos-text-primary);
}

.page-desc {
  margin: 0;
  font-size: 13px;
  color: var(--nos-text-secondary);
  line-height: 1.55;
  max-width: 720px;
}

.header-actions {
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.explorer-nav {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 5px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
}

.nav-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
  border: 1px solid transparent;
  border-radius: var(--nos-radius-sm);
  padding: 7px 12px;
  background: transparent;
  color: var(--nos-text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.14s ease;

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

.tab-icon {
  font-size: 12px;
}

.explorer-main {
  flex: 1;
  min-width: 0;
}
</style>
