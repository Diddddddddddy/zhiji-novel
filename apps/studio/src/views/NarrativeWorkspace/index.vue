<template>
  <main class="narrative-workspace" :class="{ 'is-focus': focusLayout.focusMode, 'is-writing-clean': activeStage === 'WRITING' && !appConfig.developerMode }">
    <!-- 开发者模式或设定/规划子视图顶部条（普通写作模式默认隐藏，彻底消除多余导航层） -->
    <header v-if="!focusLayout.focusMode && (appConfig.developerMode || activeStage !== 'WRITING')" class="workspace-header">
      <div class="header-project-info">
        <button type="button" class="back-link-btn" @click="router.push({ name: 'NarrativeProjects' })">
          ← 返回书架
        </button>
        <div class="title-wrap">
          <h1>{{ project?.name || projectId }}</h1>
          <div v-if="appConfig.developerMode" class="meta-row">
            <span>分支：<strong>{{ branch?.name || branchId }}</strong></span>
            <span class="meta-dot">·</span>
            <span class="runtime-status" :class="`status-${health.status.toLowerCase()}`">
              Runtime Authority：{{ statusLabel }}
            </span>
            <span class="meta-dot">·</span>
            <div class="revision-strip" aria-label="当前 Narrative 修订版本">
              <span class="rev-pill">Source {{ shortId(revisionVector?.sourceRevisionId) }}</span>
              <span class="rev-pill">Canon {{ shortId(revisionVector?.canonRevisionId) }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- 开发者模式三阶段导航 / 非写作子页快捷返回写作 -->
      <nav v-if="appConfig.developerMode" class="lifecycle-stage-nav" aria-label="作者创作阶段">
        <button
          type="button"
          class="stage-nav-btn"
          :class="{ active: activeStage === 'DESIGN' }"
          @click="goStage('DESIGN')"
        >
          <span class="stage-tag">阶段 1</span>
          <span class="stage-label"><i class="fa-solid fa-cube"></i> 世界观与设定集</span>
        </button>

        <span class="stage-divider">→</span>

        <button
          type="button"
          class="stage-nav-btn"
          :class="{ active: activeStage === 'PLAN' }"
          @click="goStage('PLAN')"
        >
          <span class="stage-tag">阶段 2</span>
          <span class="stage-label"><i class="fa-solid fa-diagram-project"></i> 大纲与故事线</span>
        </button>

        <span class="stage-divider">→</span>

        <button
          type="button"
          class="stage-nav-btn"
          :class="{ active: activeStage === 'WRITING' }"
          @click="goStage('WRITING')"
        >
          <span class="stage-tag">阶段 3</span>
          <span class="stage-label"><i class="fa-solid fa-feather-pointed"></i> 正文写作</span>
        </button>
      </nav>
      <div v-else class="header-actions">
        <button type="button" class="create-chapter-btn" @click="goStage('WRITING')">
          <i class="fa-solid fa-feather-pointed"></i> 回到正文写作
        </button>
      </div>

      <div v-if="appConfig.developerMode && activeStage === 'WRITING'" class="header-actions">
        <button
          type="button"
          class="create-chapter-btn"
          :disabled="creatingChapter || !runtimeReady"
          @click="createChapter"
        >
          <i class="fa-solid fa-plus"></i>
          {{ creatingChapter ? '创建中…' : '新建章节' }}
        </button>
      </div>
    </header>

    <p v-if="error" class="error-banner" role="alert">
      <i class="fa-solid fa-circle-exclamation"></i>
      {{ error }}
    </p>

    <!-- 阶段 1：世界观与设定集 -->
    <section v-if="activeStage === 'DESIGN'" class="stage-panel stage-design">
      <NarrativeDesignStudio
        :scope-override="projectBranch"
        :revision-vector="revisionVector"
        @revision-updated="handleRevisionUpdated"
      />
    </section>

    <!-- 阶段 2：大纲与规划 -->
    <section v-else-if="activeStage === 'PLAN'" class="stage-panel stage-plan">
      <NarrativePlanStudio
        :scope-override="projectBranch"
        :revision-vector="revisionVector"
        @revision-updated="handlePlanRevisionUpdated"
      />
    </section>

    <!-- 阶段 3：极简按卷分章写作台 -->
    <section v-else class="stage-panel stage-writing">
      <div
        class="workspace-grid"
        :class="{ 'is-collapsed-sidebar': focusLayout.focusMode || focusLayout.chapterSidebarCollapsed }"
      >
        <aside
          v-if="!focusLayout.focusMode && !focusLayout.chapterSidebarCollapsed"
          class="chapter-sidebar"
        >
          <div class="sidebar-head">
            <div class="sidebar-head-title">
              <h2>目录</h2>
              <span class="count-badge">{{ navigatorItems.length }} 章</span>
            </div>
            <button
              type="button"
              class="sidebar-new-btn"
              :disabled="creatingChapter || !runtimeReady"
              title="新建章节"
              @click="createChapter"
            >
              <i class="fa-solid fa-plus"></i>
              <span>{{ creatingChapter ? '创建中' : '新章' }}</span>
            </button>
          </div>

          <p v-if="!navigatorItems.length" class="empty-text">还没有章节，点击右上角「新章」开始动笔。</p>

          <!-- 按卷分组的章节树 -->
          <div v-else class="volume-tree">
            <div v-for="group in volumeGroups" :key="group.volumeKey" class="volume-group">
              <button
                type="button"
                class="volume-group-header"
                :title="group.plannedTheme || group.title"
                @click="toggleVolumeCollapsed(group.volumeKey)"
              >
                <i
                  class="fa-solid volume-chevron"
                  :class="collapsedVolumes[group.volumeKey] ? 'fa-chevron-right' : 'fa-chevron-down'"
                ></i>
                <span class="volume-title">{{ group.title }}</span>
                <span class="volume-count">{{ group.items.length }}</span>
              </button>

              <div v-if="!collapsedVolumes[group.volumeKey]" class="volume-chapters">
                <button
                  v-for="item in group.items"
                  :key="item.chapterRecordId ?? item.planContractId ?? item.chapterNumber"
                  type="button"
                  class="chapter-item-btn"
                  :class="{
                    active: (item.chapterRecordId && item.chapterRecordId === chapter?.chapterId) ||
                            (!item.chapterRecordId && selectedPlannedContract?.id === item.planContractId),
                    'is-planned': item.status === 'PLANNED'
                  }"
                  @click="handleItemClick(item)"
                >
                  <div class="chapter-item-header">
                    <span class="status-indicator" :class="item.status.toLowerCase()">
                      {{ item.status === 'PLANNED' ? '○' : (item.status === 'CANONIZED' || item.status === 'SOURCE_ACCEPTED') ? '✓' : '●' }}
                    </span>
                    <span class="chapter-item-title">{{ item.title }}</span>
                  </div>
                  <div class="chapter-item-meta">
                    <span class="chapter-item-badge" :class="item.status.toLowerCase()">
                      {{ chapterStatusLabel(item.status) }}
                    </span>
                    <small v-if="item.wordCount" class="chapter-words">{{ item.wordCount.toLocaleString() }} 字</small>
                    <small v-else-if="appConfig.developerMode && item.chapterRecordId" class="chapter-item-id">{{ shortId(item.chapterRecordId) }}</small>
                    <small v-else-if="item.chapterContract?.chapterGoal" class="chapter-goal-preview">{{ item.chapterContract.chapterGoal }}</small>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </aside>

        <div class="writing-main-column">
          <NarrativeWritingStage
            :project-branch="projectBranch"
            :chapter="chapter"
            :volume-title="activeVolumeTitle"
            :chapter-status="activeChapterStatus"
            :planned-contract="selectedPlannedContract"
            :chapter-contract="activeChapterContract"
            :revision-vector="revisionVector"
            :navigator-items="navigatorItems"
            @revision-updated="refreshChapterRevision"
            @start-drafting="startDraftingPlanned"
            @select-chapter-id="selectChapter"
            @create-chapter="createChapter"
          />
        </div>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { narrativeOsClient, useNarrativeStatus, type ChapterOverviewItem } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { useFocusLayoutStore } from '@/stores/focus-layout'
import { useAppConfigStore } from '@/stores/app-config'
import NarrativeDesignStudio from '@/views/NarrativeWorkspace/components/NarrativeDesignStudio.vue'
import NarrativePlanStudio from '@/views/NarrativeWorkspace/components/NarrativePlanStudio.vue'
import NarrativeWritingStage from './components/NarrativeWritingStage.vue'
// W4-L03 workspace integration boundary contracts:
// Delegated to NarrativeWritingStage: narrativeOsClient.saveDraft, narrativeOsClient.submitSource, NarrativeDomainPanel
import type {
  BranchRecord,
  ChapterRecord,
  ProjectBranch,
  ProjectRecord,
  RevisionVector,
  DesignRevision,
  PlanRevision,
  ChapterContract,
} from '@narrative-os/studio/http'

export interface ChapterNavigatorItem {
  chapterNumber: number
  title: string
  volumeNumber: number
  volumeTitle: string
  wordCount?: number
  planContractId?: string
  chapterRecordId?: string
  chapterContract?: ChapterContract
  status: 'PLANNED' | 'DRAFTING' | 'SOURCE_SUBMITTED' | 'SOURCE_ACCEPTED' | 'CANONIZED'
}

interface VolumeNavigatorGroup {
  volumeKey: string
  volumeNumber: number
  title: string
  plannedTheme?: string
  items: ChapterNavigatorItem[]
}

const route = useRoute()
const router = useRouter()
const projectId = computed(() => String(route.params.projectId ?? ''))
const branchId = computed(() => String(route.params.branchId ?? ''))

const workingContextStore = useWorkingContextStore()
const deliveryStore = useWorkbenchDeliveryStore()
const focusLayout = useFocusLayoutStore()
const appConfig = useAppConfigStore()

const project = ref<ProjectRecord | null>(null)
const branch = ref<BranchRecord | null>(null)
const chapters = ref<readonly ChapterRecord[]>([])
const overviewByChapter = ref<Record<string, ChapterOverviewItem>>({})
const sourceStatusByChapter = ref<Record<string, 'DRAFTING' | 'SOURCE_SUBMITTED' | 'SOURCE_ACCEPTED' | 'CANONIZED'>>({})
const chapter = ref<ChapterRecord | null>(null)
const selectedPlannedContract = ref<ChapterContract | null>(null)
const collapsedVolumes = reactive<Record<string, boolean>>({})

const toggleVolumeCollapsed = (key: string) => {
  collapsedVolumes[key] = !collapsedVolumes[key]
}

const stageFromRoute = () => (route.meta.workspaceStage === 'PLAN' || route.meta.workspaceStage === 'WRITING' || route.meta.workspaceStage === 'DESIGN'
  ? route.meta.workspaceStage : 'WRITING') as 'DESIGN' | 'PLAN' | 'WRITING'
const activeStage = ref<'DESIGN' | 'PLAN' | 'WRITING'>(stageFromRoute())
watch(() => route.meta.workspaceStage, () => { activeStage.value = stageFromRoute() })

watch(activeStage, (stage) => {
  if (stage === 'DESIGN') {
    workingContextStore.setSurface('DESIGN')
    workingContextStore.setFocusedObject('DESIGN', null)
  } else if (stage === 'PLAN') {
    workingContextStore.setSurface('PLAN')
    workingContextStore.setFocusedObject('PLAN', null)
  } else {
    workingContextStore.setSurface('MANUSCRIPT')
    workingContextStore.setFocusedObject('CHAPTER', chapter.value?.chapterId ?? null)
  }
}, { immediate: true })

watch([projectId, branchId], ([p, b]) => {
  if (p && b) workingContextStore.setScope(p, b)
}, { immediate: true })

const creatingChapter = ref(false)
const error = ref('')
const revisionVector = ref<RevisionVector | null>(null)
const shortId = (id: string | null | undefined) => (id ? `${id.slice(0, 8)}…${id.slice(-6)}` : '—')

const currentPlan = ref<PlanRevision | null>(null)
const currentDesign = ref<DesignRevision | null>(null)

const chapterStatusLabel = (status: ChapterNavigatorItem['status']) => {
  if (status === 'PLANNED') return '规划中'
  if (status === 'SOURCE_ACCEPTED' || status === 'CANONIZED') return '已定稿'
  if (status === 'SOURCE_SUBMITTED') return '待确认'
  return '草稿'
}

const activeChapterContract = computed<ChapterContract | null>(() => {
  if (!chapter.value || !currentPlan.value) return selectedPlannedContract.value
  const chapOrder = chapter.value.narrativeOrder ?? (chapters.value.findIndex(c => c.chapterId === chapter.value?.chapterId) + 1)
  return currentPlan.value.chapterContracts.find(c => c.chapterNumber === chapOrder) ?? null
})

const resolveVolumeForChapter = (chapterNumber: number, overview?: ChapterOverviewItem): { volumeNumber: number; volumeTitle: string } => {
  const volumes = currentPlan.value?.volumeContracts ?? []
  if (volumes.length > 0) {
    const matched = volumes.find(
      (v) => v.targetChapterRange && chapterNumber >= v.targetChapterRange.start && chapterNumber <= v.targetChapterRange.end
    )
    if (matched) {
      return {
        volumeNumber: matched.volumeNumber,
        volumeTitle: matched.title ? `第 ${matched.volumeNumber} 卷 · ${matched.title}` : `第 ${matched.volumeNumber} 卷`,
      }
    }
    return { volumeNumber: volumes.length + 1, volumeTitle: '未分卷章节' }
  }
  if (overview?.volumeTitle && overview.volumeTitle !== '默认第一卷') {
    return {
      volumeNumber: overview.volumeNumber || 1,
      volumeTitle: overview.volumeTitle,
    }
  }
  return { volumeNumber: 1, volumeTitle: '默认第一卷' }
}

const navigatorItems = computed<ChapterNavigatorItem[]>(() => {
  const items: ChapterNavigatorItem[] = []
  const planContracts = currentPlan.value?.chapterContracts ?? []
  const contractsByNumber = new Map<number, ChapterContract>()
  for (const c of planContracts) {
    contractsByNumber.set(c.chapterNumber, c)
  }

  chapters.value.forEach((chap, idx) => {
    const num = chap.narrativeOrder ?? (idx + 1)
    const contract = contractsByNumber.get(num)
    const overview = overviewByChapter.value[chap.chapterId]
    const vol = resolveVolumeForChapter(num, overview)
    const wordCount = overview?.draftCharCount || overview?.acceptedCharCount || undefined
    items.push({
      chapterNumber: num,
      title: chap.title || (contract ? `第 ${num} 章：${contract.chapterGoal || '未命名'}` : `第 ${num} 章`),
      volumeNumber: vol.volumeNumber,
      volumeTitle: vol.volumeTitle,
      wordCount,
      planContractId: contract?.id,
      chapterRecordId: chap.chapterId,
      chapterContract: contract,
      status: sourceStatusByChapter.value[chap.chapterId] ?? 'DRAFTING',
    })
  })

  for (const contract of planContracts) {
    if (!items.some(it => it.chapterNumber === contract.chapterNumber)) {
      const vol = resolveVolumeForChapter(contract.chapterNumber)
      items.push({
        chapterNumber: contract.chapterNumber,
        title: `第 ${contract.chapterNumber} 章 · 规划中`,
        volumeNumber: vol.volumeNumber,
        volumeTitle: vol.volumeTitle,
        planContractId: contract.id,
        chapterRecordId: undefined,
        chapterContract: contract,
        status: 'PLANNED',
      })
    }
  }

  return items.sort((a, b) => a.chapterNumber - b.chapterNumber)
})

const volumeGroups = computed<VolumeNavigatorGroup[]>(() => {
  const planVolumes = currentPlan.value?.volumeContracts ?? []
  const groupMap = new Map<string, VolumeNavigatorGroup>()

  for (const item of navigatorItems.value) {
    const key = `${item.volumeNumber}:${item.volumeTitle}`
    let grp = groupMap.get(key)
    if (!grp) {
      const planVol = planVolumes.find((v) => v.volumeNumber === item.volumeNumber)
      grp = {
        volumeKey: key,
        volumeNumber: item.volumeNumber,
        title: item.volumeTitle,
        plannedTheme: planVol?.theme,
        items: [],
      }
      groupMap.set(key, grp)
    }
    grp.items.push(item)
  }

  return Array.from(groupMap.values()).sort((a, b) => a.volumeNumber - b.volumeNumber)
})

const activeVolumeTitle = computed(() => {
  if (!chapter.value) return '默认第一卷'
  const item = navigatorItems.value.find((i) => i.chapterRecordId === chapter.value?.chapterId)
  return item?.volumeTitle ?? '默认第一卷'
})

const activeChapterStatus = computed<'DRAFTING' | 'SOURCE_SUBMITTED' | 'SOURCE_ACCEPTED' | 'CANONIZED'>(() => {
  if (!chapter.value) return 'DRAFTING'
  return sourceStatusByChapter.value[chapter.value.chapterId] ?? 'DRAFTING'
})

const { state: health, refresh: refreshHealth } = useNarrativeStatus()
const runtimeReady = computed(() => health.status === 'HEALTHY' || health.status === 'DEGRADED')
const statusLabel = computed(() => {
  if (health.status === 'HEALTHY') return '已连接'
  if (health.status === 'DEGRADED') return '部分能力待配置'
  if (health.status === 'STALE_SESSION') return '会话已过期，请刷新'
  if (health.status === 'RECONNECTING') return '正在重连…'
  return '未连接'
})

const projectBranch = computed<ProjectBranch>(() => ({ projectId: projectId.value, branchId: branchId.value }))
const goStage = (stage: 'DESIGN' | 'PLAN' | 'WRITING') => {
  const name = stage === 'DESIGN' ? 'NarrativeDesign' : stage === 'PLAN' ? 'NarrativePlan' : 'NarrativeWrite'
  void router.push({ name, params: { projectId: projectId.value, branchId: branchId.value } })
}

let loadGeneration = 0
const load = async () => {
  const currentGen = ++loadGeneration
  error.value = ''
  try {
    // Batch load workspace metadata & chapter overview in parallel (ZERO N+1 listSourceRevisions!)
    const [projects, branches, overviewList, revVector, revPlan, revDesign] = await Promise.all([
      narrativeOsClient.listProjects(),
      narrativeOsClient.listBranches(projectId.value),
      narrativeOsClient.listChaptersOverview(projectBranch.value).catch(async () => {
        const fallbackChapters = await narrativeOsClient.listChapters(projectBranch.value)
        return fallbackChapters.map((chap, idx): ChapterOverviewItem => ({
          projectId: chap.projectId,
          branchId: chap.branchId,
          chapterId: chap.chapterId,
          narrativeOrder: chap.narrativeOrder ?? idx + 1,
          title: chap.title,
          createdAt: chap.createdAt,
          sourceStatus: 'DRAFTING',
          status: 'DRAFTING',
          draftVersion: null,
          draftCharCount: 0,
          acceptedRevisionId: null,
          acceptedCharCount: 0,
          volumeNumber: 1,
          volumeTitle: '默认第一卷',
        }))
      }),
      narrativeOsClient.getRevisionVector(projectBranch.value),
      narrativeOsClient.getCurrentPlan(projectBranch.value).catch(() => null),
      narrativeOsClient.getCurrentDesign(projectBranch.value).catch(() => null),
    ])
    if (currentGen !== loadGeneration) return

    project.value = projects.find(item => item.projectId === projectId.value) ?? null
    branch.value = branches.find(item => item.branchId === branchId.value) ?? null
    chapters.value = overviewList.map((item) => ({
      projectId: item.projectId ?? projectId.value,
      branchId: item.branchId ?? branchId.value,
      chapterId: item.chapterId,
      narrativeOrder: item.narrativeOrder,
      title: item.title,
      createdAt: item.createdAt ?? 0,
    }))
    overviewByChapter.value = Object.fromEntries(overviewList.map((item) => [item.chapterId, item]))
    sourceStatusByChapter.value = Object.fromEntries(
      overviewList.map((item) => [item.chapterId, item.status ?? item.sourceStatus ?? 'DRAFTING'])
    )
    revisionVector.value = revVector
    currentPlan.value = revPlan
    currentDesign.value = revDesign

    if (!chapter.value || deliveryStore.pendingChapterJump || route.params.chapterId) {
      const pendingJump = deliveryStore.consumeChapterJump(projectId.value, branchId.value)
      const routeChapterId = typeof route.params.chapterId === 'string' ? route.params.chapterId : ''
      const targetChapter =
        (pendingJump
          ? chapters.value.find(
              (c) =>
                c.chapterId === pendingJump.chapterId ||
                (pendingJump.chapterOrder !== undefined && c.narrativeOrder === pendingJump.chapterOrder)
            )
          : undefined) ??
        (routeChapterId ? chapters.value.find((c) => c.chapterId === routeChapterId) : undefined)

      if (targetChapter) {
        await selectChapter(targetChapter.chapterId)
      } else if (!chapter.value && chapters.value[0]) {
        await selectChapter(chapters.value[0].chapterId)
      }
    }
  } catch (cause: any) {
    if (currentGen === loadGeneration) {
      error.value = cause?.message || '无法读取当前作品目录'
    }
  }
}

const selectChapter = async (id: string) => {
  const selected = chapters.value.find(item => item.chapterId === id) ?? null
  chapter.value = selected
  selectedPlannedContract.value = null
  if (!selected) {
    if (activeStage.value === 'WRITING') {
      workingContextStore.setFocusedObject('CHAPTER', null)
    }
    return
  }
  if (activeStage.value === 'WRITING') {
    workingContextStore.setFocusedObject('CHAPTER', id)
  }
  revisionVector.value = await narrativeOsClient.getRevisionVector(projectBranch.value, id)
}

const handleItemClick = async (item: ChapterNavigatorItem) => {
  if (item.chapterRecordId) {
    selectedPlannedContract.value = null
    await selectChapter(item.chapterRecordId)
  } else if (item.chapterContract) {
    selectedPlannedContract.value = item.chapterContract
    chapter.value = null
  }
}

const startDraftingPlanned = async (contract: ChapterContract) => {
  creatingChapter.value = true
  try {
    const title = (contract as any).title || `第 ${contract.chapterNumber} 章`
    const created = await narrativeOsClient.createChapter(
      projectBranch.value,
      title,
      `studio-chapter-${crypto.randomUUID()}`
    )
    chapters.value = [...chapters.value, created]
    selectedPlannedContract.value = null
    await selectChapter(created.chapterId)
  } catch (cause: any) {
    error.value = cause?.message || '无法创建章节'
  } finally {
    creatingChapter.value = false
  }
}

const createChapter = async () => {
  creatingChapter.value = true
  try {
    const created = await narrativeOsClient.createChapter(
      projectBranch.value,
      `第 ${chapters.value.length + 1} 章`,
      `studio-chapter-${crypto.randomUUID()}`
    )
    chapters.value = [...chapters.value, created]
    await selectChapter(created.chapterId)
  } catch (cause: any) {
    error.value = cause?.message || '无法创建章节'
  } finally {
    creatingChapter.value = false
  }
}

const refreshChapterRevision = async () => {
  if (!chapter.value) return
  const id = chapter.value.chapterId
  const [vector, revisions] = await Promise.all([
    narrativeOsClient.getRevisionVector(projectBranch.value, id),
    narrativeOsClient.listSourceRevisions({ ...projectBranch.value, chapterId: id })
  ])
  if (chapter.value?.chapterId !== id) return
  revisionVector.value = vector
  sourceStatusByChapter.value = {
    ...sourceStatusByChapter.value,
    [id]: revisions.some((revision) => revision.state === 'ACCEPTED')
      ? 'SOURCE_ACCEPTED'
      : revisions.some((revision) => revision.state === 'READY_FOR_REVIEW')
        ? 'SOURCE_SUBMITTED' : 'DRAFTING'
  }
}

const handleRevisionUpdated = async (_rev: DesignRevision) => {
  currentDesign.value = _rev
  revisionVector.value = await narrativeOsClient.getRevisionVector(projectBranch.value)
}

const handlePlanRevisionUpdated = async (rev: PlanRevision) => {
  currentPlan.value = rev
  revisionVector.value = await narrativeOsClient.getRevisionVector(projectBranch.value)
}

onMounted(() => {
  usePiWorkbenchStore().openDock()
  void refreshHealth()
  void load()
})

watch([projectId, branchId], () => {
  chapter.value = null
  selectedPlannedContract.value = null
  void load()
})

watch(
  () => [route.params.chapterId, deliveryStore.pendingChapterJump] as const,
  async () => {
    if (chapters.value.length === 0) return
    const pendingJump = deliveryStore.consumeChapterJump(projectId.value, branchId.value)
    const routeChapterId = typeof route.params.chapterId === 'string' ? route.params.chapterId : ''
    const targetChapter =
      (pendingJump
        ? chapters.value.find(
            (c) =>
              c.chapterId === pendingJump.chapterId ||
              (pendingJump.chapterOrder !== undefined && c.narrativeOrder === pendingJump.chapterOrder)
          )
        : undefined) ??
      (routeChapterId ? chapters.value.find((c) => c.chapterId === routeChapterId) : undefined)
    if (targetChapter && targetChapter.chapterId !== chapter.value?.chapterId) {
      await selectChapter(targetChapter.chapterId)
    }
  }
)
</script>

<style scoped>
.narrative-workspace {
  height: 100%;
  padding: 12px 16px 14px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--nos-surface-0);
  color: var(--nos-text-primary);
  min-width: 0;
}

.narrative-workspace.is-writing-clean {
  padding: 10px 14px 12px;
}

.workspace-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px 16px;
  padding: 10px 14px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  box-shadow: var(--nos-shadow-xs);
}

.header-project-info {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex: 1 1 280px;
}

.back-link-btn {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
  border-radius: var(--nos-radius-sm);
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}

.back-link-btn:hover {
  color: var(--nos-text-primary);
  background: var(--nos-surface-3);
}

.title-wrap {
  min-width: 0;
  flex: 1;
}

.title-wrap h1 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
  color: var(--nos-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--nos-text-secondary);
  margin-top: 3px;
}

.meta-dot { opacity: 0.45; }
.runtime-status { font-weight: 600; white-space: nowrap; }
.status-healthy { color: var(--state-success) !important; }
.status-degraded { color: var(--state-warning) !important; }
.status-offline { color: var(--state-danger) !important; }

.revision-strip { display: inline-flex; gap: 6px; }
.rev-pill {
  font-size: 10px;
  font-family: var(--nos-font-mono);
  padding: 2px 6px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-muted);
}

.lifecycle-stage-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: var(--nos-surface-2);
  padding: 4px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-border);
  flex-shrink: 0;
  max-width: 100%;
  overflow-x: auto;
}

.stage-nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--nos-text-secondary);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}

.stage-nav-btn.active {
  background: var(--btn-primary-bg);
  color: var(--btn-primary-color);
  border-color: var(--btn-primary-bg);
}

.stage-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.14);
}

.stage-label {
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.stage-divider {
  color: var(--nos-text-muted);
  font-size: 11px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.create-chapter-btn {
  background: var(--btn-primary-bg);
  color: var(--btn-primary-color);
  border: 1px solid var(--btn-primary-bg);
  border-radius: var(--nos-radius-sm);
  padding: 7px 14px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.error-banner {
  margin: 0;
  padding: 9px 14px;
  background: var(--state-danger-surface);
  border: 1px solid var(--state-danger-border);
  border-radius: var(--nos-radius-md);
  color: var(--state-danger-on);
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.stage-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.stage-design, .stage-plan {
  height: 100%;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  overflow: hidden;
  background: var(--nos-surface-1);
}

.workspace-grid {
  display: grid;
  grid-template-columns: clamp(210px, 20vw, 260px) minmax(0, 1fr);
  gap: 12px;
  flex: 1;
  min-height: 0;
}

.workspace-grid.is-collapsed-sidebar {
  grid-template-columns: minmax(0, 1fr);
}

.writing-main-column {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.chapter-sidebar {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
}

.sidebar-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 2px 6px 8px;
  border-bottom: 1px solid var(--nos-border-subtle);
}

.sidebar-head-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sidebar-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--nos-text-primary);
}

.count-badge {
  font-size: 11px;
  color: var(--nos-text-muted);
  background: var(--nos-surface-2);
  padding: 1px 6px;
  border-radius: 999px;
}

.sidebar-new-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--nos-accent-border);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border-radius: var(--nos-radius-sm);
  padding: 3px 9px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.sidebar-new-btn:hover:not(:disabled) {
  background: var(--nos-accent);
  color: var(--nos-on-accent);
}

.sidebar-new-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.empty-text {
  font-size: 12px;
  color: var(--nos-text-muted);
  padding: 14px 8px;
  text-align: center;
}

.volume-tree {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.volume-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.volume-group-header {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  text-align: left;
}

.volume-group-header:hover {
  background: var(--nos-surface-3);
}

.volume-chevron {
  font-size: 10px;
  color: var(--nos-text-muted);
  width: 12px;
}

.volume-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.volume-count {
  font-size: 10px;
  font-weight: 600;
  color: var(--nos-text-muted);
  background: var(--nos-surface-1);
  padding: 1px 6px;
  border-radius: 999px;
}

.volume-chapters {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 4px;
}

.chapter-item-btn {
  width: 100%;
  border: 1px solid transparent;
  background: transparent;
  border-radius: var(--nos-radius-sm);
  padding: 7px 8px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--nos-text-primary);
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.chapter-item-btn:hover {
  background: var(--nos-surface-2);
}

.chapter-item-btn.active {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent-border);
}

.chapter-item-btn.is-planned {
  opacity: 0.78;
}

.chapter-item-header {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.status-indicator {
  font-size: 10px;
  flex-shrink: 0;
  color: var(--nos-text-muted);
}
.status-indicator.source_accepted,
.status-indicator.canonized { color: var(--state-success); }
.status-indicator.drafting { color: var(--nos-accent); }

.chapter-item-title {
  font-size: 12.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chapter-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-left: 16px;
}

.chapter-item-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--nos-surface-2);
  color: var(--nos-text-muted);
}

.chapter-item-badge.source_accepted,
.chapter-item-badge.canonized {
  background: var(--state-success-surface);
  color: var(--state-success-on);
}

.chapter-item-badge.drafting {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.chapter-words,
.chapter-item-id,
.chapter-goal-preview {
  font-size: 10.5px;
  color: var(--nos-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
