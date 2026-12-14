<template>
  <div class="narrative-plan-studio" :class="{ 'is-compact': compact }">
    <!-- 顶部状态与工具条 -->
    <header class="plan-header">
      <div class="header-left">
        <div class="studio-title-badge">
          <i class="fa-solid fa-sitemap text-accent"></i>
          <span class="studio-title">四级大纲与实绩台账</span>
          <span class="revision-tag">
            {{ currentRevision ? `Plan #${currentRevision.revisionNumber}` : '新建大纲' }}
          </span>
          <span v-if="isDirty" class="dirty-badge">未保存修改</span>
        </div>
        <span class="runtime-status-pill" :class="`status-${health.status.toLowerCase()}`">
          {{ runtimeLabel }}
        </span>
      </div>

      <div class="header-actions">
        <button
          v-if="deliveryStore.lastUndo"
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          @click="deliveryStore.triggerUndo()"
        >
          <i class="fa-solid fa-rotate-left"></i> 撤回投送
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          :disabled="loading"
          @click="loadData"
        >
          <i class="fa-solid fa-rotate" :class="{ 'fa-spin': loading }"></i>
          刷新
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          @click="showAdvancedLegacy = !showAdvancedLegacy"
        >
          <i class="fa-solid fa-diagram-project"></i>
          {{ showAdvancedLegacy ? '隐藏高级脉络' : `故事线与偏移 (${draftArcs.length}/${driftReports.length})` }}
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-secondary ink-btn-sm"
          :disabled="!runtimeReady"
          @click="askPiPlanner"
        >
          <i class="fa-solid fa-wand-magic-sparkles"></i>
          AI 规划师
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-primary ink-btn-sm save-button"
          :disabled="!runtimeReady || saving || !isDirty"
          @click="saveAndAcceptChanges"
        >
          <i class="fa-solid fa-check-double"></i>
          {{ saving ? '生效中…' : '保存并生效' }}
        </button>
      </div>
    </header>

    <!-- 四级树主体：左树（总纲 -> 卷纲 -> 章纲） / 右详情（对应层级编辑 + 话纲节拍 + 实绩摘要） -->
    <div class="outline-tree-layout">
      <aside class="outline-tree-sidebar">
        <!-- Level 1: 总纲 Book -->
        <div
          class="tree-node tree-book"
          :class="{ 'is-selected': selectedNode.level === 'BOOK' }"
          @click="selectBook"
        >
          <i class="fa-solid fa-book"></i>
          <span class="node-title">{{ draftBookContract.title || '未命名作品总纲' }}</span>
          <span class="node-badge">总纲</span>
        </div>

        <!-- Level 2: 卷纲 Volume & Level 3: 章纲 Chapter -->
        <div class="tree-volumes-wrap">
          <div class="tree-section-actions">
            <span class="tree-section-label">分卷与章节 ({{ draftVolumes.length }} 卷 · {{ draftChapters.length }} 章)</span>
            <button type="button" class="mini-add-btn" @click="addNewVolume">+ 卷</button>
            <button type="button" class="mini-add-btn" @click="addNewChapter()">+ 章</button>
          </div>

          <div v-for="vol in sortedVolumes" :key="vol.id" class="tree-volume-group">
            <div
              class="tree-node tree-volume"
              :class="{ 'is-selected': selectedNode.level === 'VOLUME' && selectedNode.id === vol.id }"
              @click="selectVolume(vol.id)"
            >
              <i class="fa-solid fa-layer-group"></i>
              <span class="node-title">第{{ vol.volumeNumber }}卷 · {{ vol.title || '未命名分卷' }}</span>
              <span class="node-range">Ch {{ vol.targetChapterRange.start }}-{{ vol.targetChapterRange.end }}</span>
            </div>

            <ul class="tree-chapter-list">
              <li
                v-for="chap in chaptersInVolume(vol)"
                :key="chap.id"
                class="tree-node tree-chapter"
                :class="{ 'is-selected': selectedNode.level === 'CHAPTER' && selectedNode.id === chap.id }"
                @click="selectChapter(chap.id)"
              >
                <span class="chap-num">第{{ chap.chapterNumber }}章</span>
                <span class="node-title">{{ chapterTitleFor(chap.chapterNumber) || chap.chapterGoal || '未设目标' }}</span>
                <span
                  class="lifecycle-dot"
                  :class="`state-${chapterLifecycle(chap.chapterNumber).toLowerCase()}`"
                  :title="lifecycleLabel(chapterLifecycle(chap.chapterNumber))"
                >
                  {{ shortLifecycle(chapterLifecycle(chap.chapterNumber)) }}
                </span>
              </li>
            </ul>
          </div>

          <!-- 未归属分卷的章纲 -->
          <div v-if="unassignedChapters.length > 0" class="tree-volume-group">
            <div class="tree-section-label" style="padding: 4px 8px;">未分配分卷章节</div>
            <ul class="tree-chapter-list">
              <li
                v-for="chap in unassignedChapters"
                :key="chap.id"
                class="tree-node tree-chapter"
                :class="{ 'is-selected': selectedNode.level === 'CHAPTER' && selectedNode.id === chap.id }"
                @click="selectChapter(chap.id)"
              >
                <span class="chap-num">第{{ chap.chapterNumber }}章</span>
                <span class="node-title">{{ chapterTitleFor(chap.chapterNumber) || chap.chapterGoal || '未设目标' }}</span>
                <span
                  class="lifecycle-dot"
                  :class="`state-${chapterLifecycle(chap.chapterNumber).toLowerCase()}`"
                >
                  {{ shortLifecycle(chapterLifecycle(chap.chapterNumber)) }}
                </span>
              </li>
            </ul>
          </div>
        </div>
      </aside>

      <!-- 右侧详情编辑面板 -->
      <main class="outline-detail-pane">
        <!-- 1. 总纲编辑 -->
        <section v-if="selectedNode.level === 'BOOK'" class="detail-card">
          <div class="detail-head">
            <h3><i class="fa-solid fa-book text-accent"></i> 一级总纲 (Book)</h3>
          </div>
          <div class="form-grid-2">
            <label class="field-label">
              <span>作品书名</span>
              <input v-model="draftBookContract.title" class="ink-input" @input="markDirty" />
            </label>
            <label class="field-label">
              <span>预定分卷总数</span>
              <input v-model.number="draftBookContract.targetVolumes" type="number" min="1" class="ink-input" @input="markDirty" />
            </label>
          </div>
          <label class="field-label">
            <span>核心故事前提 (Premise)</span>
            <textarea v-model="draftBookContract.premise" rows="3" class="ink-textarea" @input="markDirty"></textarea>
          </label>
          <label class="field-label">
            <span>全书核心主题 (Theme)</span>
            <input v-model="draftBookContract.theme" class="ink-input" @input="markDirty" />
          </label>
        </section>

        <!-- 2. 卷纲编辑 -->
        <section v-else-if="selectedNode.level === 'VOLUME' && activeVolume" class="detail-card">
          <div class="detail-head">
            <h3><i class="fa-solid fa-layer-group text-accent"></i> 二级卷纲 · 第 {{ activeVolume.volumeNumber }} 卷</h3>
            <div class="head-actions">
              <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="addNewChapter(activeVolume)">
                + 在本卷新增章纲
              </button>
              <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm danger-btn" @click="removeVolume(activeVolume.id)">
                删除本卷
              </button>
            </div>
          </div>
          <div class="form-grid-3">
            <label class="field-label">
              <span>分卷标题</span>
              <input v-model="activeVolume.title" class="ink-input" @input="markDirty" />
            </label>
            <label class="field-label">
              <span>起始章号</span>
              <input v-model.number="activeVolume.targetChapterRange.start" type="number" min="1" class="ink-input" @input="markDirty" />
            </label>
            <label class="field-label">
              <span>结束章号</span>
              <input v-model.number="activeVolume.targetChapterRange.end" type="number" min="1" class="ink-input" @input="markDirty" />
            </label>
          </div>
          <label class="field-label">
            <span>本卷核心主题</span>
            <input v-model="activeVolume.theme" class="ink-input" @input="markDirty" />
          </label>
          <div class="form-grid-2">
            <label class="field-label">
              <span>入卷条件</span>
              <textarea v-model="activeVolume.entryCondition" rows="2" class="ink-textarea" @input="markDirty"></textarea>
            </label>
            <label class="field-label">
              <span>出卷条件</span>
              <textarea v-model="activeVolume.exitCondition" rows="2" class="ink-textarea" @input="markDirty"></textarea>
            </label>
          </div>
        </section>

        <!-- 3 & 4. 章纲 + 实绩摘要 + 话纲/场景节拍编辑 -->
        <section v-else-if="selectedNode.level === 'CHAPTER' && activeChapter" class="detail-card">
          <div class="detail-head">
            <h3>
              <i class="fa-solid fa-file-lines text-accent"></i>
              三级章纲 · 第 {{ activeChapter.chapterNumber }} 章
              <span v-if="activeLedgerChapter" class="lifecycle-badge" :class="`state-${activeLedgerChapter.lifecycleState.toLowerCase()}`">
                {{ lifecycleLabel(activeLedgerChapter.lifecycleState) }}
              </span>
            </h3>
            <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm danger-btn" @click="removeChapter(activeChapter.id)">
              删除本章
            </button>
          </div>

          <!-- 规划契约 vs 实绩摘要对照栏 -->
          <div class="plan-vs-actual-grid">
            <div class="plan-box">
              <h4><i class="fa-solid fa-compass"></i> 规划目标 (Plan)</h4>
              <div class="form-grid-2">
                <label class="field-label">
                  <span>章号</span>
                  <input v-model.number="activeChapter.chapterNumber" type="number" min="1" class="ink-input" @input="markDirty" />
                </label>
                <label class="field-label">
                  <span>视点角色 (POV)</span>
                  <input v-model="activeChapter.povCharacterEntityId" class="ink-input" placeholder="如：林渊" @input="markDirty" />
                </label>
              </div>
              <label class="field-label">
                <span>本章核心目标</span>
                <textarea v-model="activeChapter.chapterGoal" rows="2" class="ink-textarea" placeholder="本章必须推动的情节与冲突…" @input="markDirty"></textarea>
              </label>
              <label class="field-label">
                <span>章末止点 / 钩子</span>
                <input v-model="activeChapter.stoppingPoint" class="ink-input" placeholder="本章收尾节点与悬念…" @input="markDirty" />
              </label>
            </div>

            <div class="actual-digest-box">
              <div class="actual-head">
                <h4><i class="fa-solid fa-clock-rotate-left"></i> 实绩摘要 (Actual Digest)</h4>
                <div class="actual-actions">
                  <button
                    type="button"
                    class="ink-btn ink-btn-ghost ink-btn-sm"
                    :disabled="consolidating || !runtimeReady"
                    @click="consolidateActiveChapter(false)"
                  >
                    {{ consolidating ? '提炼中…' : '提炼初稿摘要' }}
                  </button>
                  <button
                    type="button"
                    class="ink-btn ink-btn-secondary ink-btn-sm"
                    :disabled="consolidating || !runtimeReady"
                    @click="consolidateActiveChapter(true)"
                  >
                    锁定入典
                  </button>
                </div>
              </div>
              <div v-if="activeLedgerChapter" class="actual-body">
                <p class="digest-l0"><strong>一句话进度：</strong>{{ activeLedgerChapter.summaryL0 }}</p>
                <p v-if="activeLedgerChapter.digestL1" class="digest-l1">{{ activeLedgerChapter.digestL1 }}</p>
                <p v-if="activeLedgerChapter.cliffhanger" class="digest-hook"><strong>章末悬念：</strong>{{ activeLedgerChapter.cliffhanger }}</p>
                <div v-if="activeLedgerChapter.openLoops.length > 0" class="digest-loops">
                  <span v-for="loop in activeLedgerChapter.openLoops" :key="loop" class="loop-chip">线索：{{ loop }}</span>
                </div>
              </div>
              <p v-else class="subpanel-empty">尚未生成本章正文或摘要。</p>
            </div>
          </div>

          <!-- Level 4: 话纲 / 场景节拍 (Scenes / Beats) -->
          <div class="beats-section">
            <div class="beats-head">
              <h4><i class="fa-solid fa-list-ol text-accent"></i> 四级话纲 / 场景节拍 ({{ (activeChapter.scenes ?? []).length }} 幕)</h4>
              <button type="button" class="ink-btn ink-btn-primary ink-btn-sm" @click="addSceneBeat">
                <i class="fa-solid fa-plus"></i> 新增场景节拍
              </button>
            </div>

            <div v-if="!activeChapter.scenes || activeChapter.scenes.length === 0" class="subpanel-empty">
              暂无场景节拍，可点击右上角新增，或在右侧 Pi 对话中将规划卡片/建议直接投送到本章。
            </div>

            <div v-else class="beats-list">
              <article v-for="(scene, idx) in activeChapter.scenes" :key="idx" class="beat-card">
                <div class="beat-head">
                  <span class="beat-num">第 {{ scene.sceneNumber ?? idx + 1 }} 幕</span>
                  <input
                    v-model="(scene as any).title"
                    class="ink-input beat-title-input"
                    placeholder="场景标题（可选）"
                    @input="markDirty"
                  />
                  <button type="button" class="icon-btn danger" title="删除此节拍" @click="removeSceneBeat(idx)">
                    <i class="fa-solid fa-trash-can"></i>
                  </button>
                </div>
                <textarea
                  v-model="scene.beatSummary"
                  rows="2"
                  class="ink-textarea"
                  placeholder="场景经过 / 核心动作与对话要点"
                  @input="markDirty"
                ></textarea>
                <div class="form-grid-3">
                  <input v-model="scene.conflict" class="ink-input" placeholder="冲突焦点" @input="markDirty" />
                  <input v-model="scene.change" class="ink-input" placeholder="局势变化" @input="markDirty" />
                  <input v-model="scene.characterKnowledge" class="ink-input" placeholder="角色认知边界" @input="markDirty" />
                </div>
              </article>
            </div>
          </div>
        </section>

        <!-- 可选折叠：旧版 StoryArc / PlotNode / Drift 兼容检查 -->
        <section v-if="showAdvancedLegacy" class="detail-card legacy-panel">
          <h4>旧版故事线与大纲偏移档案</h4>
          <p class="subpanel-empty">故事线：{{ draftArcs.length }} 条 · 剧情节点：{{ draftPlotNodes.length }} 个 · 偏移报告：{{ driftReports.length }} 项</p>
          <div v-for="arc in draftArcs" :key="arc.id" class="legacy-row">
            <strong>[{{ arc.arcType }}] {{ arc.title }}</strong>：{{ arc.goal }}
          </div>
          <div v-for="d in driftReports" :key="d.id" class="legacy-row">
            <strong>[{{ d.driftStatus }} · 第{{ d.chapterNumber }}章]</strong> {{ (d as any).summary || d.id }}
          </div>
        </section>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  narrativeOsClient,
  useNarrativeStatus,
  type BookContract,
  type ChapterContract,
  type ChapterLifecycleState,
  type PlanChangeSet,
  type PlanDriftReport,
  type PlanMaturityState,
  type PlanRevision,
  type PlotNode,
  type ProjectBranch,
  type RevisionVector,
  type StoryArc,
  type StoryLedgerChapterSummary,
  type StoryProgressLedger,
  type VolumeContract,
} from '@/services/narrative-os-client'
import { resolveLegacyProjectBranch } from '@/services/project-scope'
import { usePiDock } from '@/composables/usePiDock'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { clonePlain, useWorkingContextBridge } from '@/composables/useWorkingContextBridge'
import { applyPlanWorkingChanges } from '@narrative-os/studio/http'

const props = defineProps<{
  bookId?: string | number
  scopeOverride?: ProjectBranch
  compact?: boolean
  revisionVector?: RevisionVector | null
  initialTab?: 'book_volumes' | 'arcs_nodes' | 'chapters' | 'drift'
  chapterFilterId?: string
}>()

const emit = defineEmits<{
  (e: 'revision-updated', rev: PlanRevision): void
  (e: 'node-selected', nodeId: string): void
}>()

type Mutable<T> = {
  -readonly [P in keyof T]: T[P] extends readonly (infer U)[]
    ? Mutable<U>[]
    : T[P] extends object
    ? Mutable<T[P]>
    : T[P]
}

type DraftBookContract = Mutable<BookContract>
type DraftVolumeContract = Mutable<VolumeContract>
type DraftStoryArc = Mutable<StoryArc>
type DraftPlotNode = Mutable<PlotNode>
type DraftChapterContract = Mutable<ChapterContract>

const { state: health } = useNarrativeStatus()
const runtimeReady = computed(() => health.status === 'HEALTHY' || health.status === 'DEGRADED')
const runtimeLabel = computed(() =>
  health.status === 'HEALTHY' ? '已连接' : health.status === 'DEGRADED' ? '部分可用' : health.status === 'STALE_SESSION' ? '会话失效' : '未连接'
)

const piDock = usePiDock()
const workingContextStore = useWorkingContextStore()
const workingContextBridge = useWorkingContextBridge()
const deliveryStore = useWorkbenchDeliveryStore()

const currentScope = ref<ProjectBranch | null>(null)
const currentRevision = ref<PlanRevision | null>(null)
const ledger = ref<StoryProgressLedger | null>(null)
const driftReports = ref<PlanDriftReport[]>([])

const draftBookContract = reactive<DraftBookContract>({
  id: 'book-default',
  title: '',
  premise: '',
  theme: '',
  targetVolumes: 1,
  hardConstraints: [],
  softPreferences: [],
})
const draftVolumes = ref<DraftVolumeContract[]>([])
const draftArcs = ref<DraftStoryArc[]>([])
const draftPlotNodes = ref<DraftPlotNode[]>([])
const draftChapters = ref<DraftChapterContract[]>([])
const draftMaturity = ref<PlanMaturityState>('OUTLINED')

const selectedNode = reactive<{ level: 'BOOK' | 'VOLUME' | 'CHAPTER'; id: string }>({
  level: props.initialTab === 'chapters' ? 'CHAPTER' : 'BOOK',
  id: 'book-default',
})

const showAdvancedLegacy = ref(false)
const loading = ref(false)
const saving = ref(false)
const consolidating = ref(false)
const isDirty = ref(false)

const sortedVolumes = computed(() =>
  [...draftVolumes.value].sort((a, b) => a.volumeNumber - b.volumeNumber)
)

const chaptersInVolume = (vol: DraftVolumeContract) =>
  draftChapters.value
    .filter(
      (c) => c.chapterNumber >= vol.targetChapterRange.start && c.chapterNumber <= vol.targetChapterRange.end
    )
    .sort((a, b) => a.chapterNumber - b.chapterNumber)

const unassignedChapters = computed(() =>
  draftChapters.value
    .filter(
      (c) =>
        !draftVolumes.value.some(
          (v) => c.chapterNumber >= v.targetChapterRange.start && c.chapterNumber <= v.targetChapterRange.end
        )
    )
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
)

const activeVolume = computed(() =>
  selectedNode.level === 'VOLUME' ? draftVolumes.value.find((v) => v.id === selectedNode.id) ?? null : null
)

const activeChapter = computed(() =>
  selectedNode.level === 'CHAPTER' ? draftChapters.value.find((c) => c.id === selectedNode.id) ?? null : null
)

const ledgerByOrder = computed(() => {
  const map = new Map<number, StoryLedgerChapterSummary>()
  for (const item of ledger.value?.allChapters ?? []) {
    map.set(item.chapterOrder, item)
  }
  return map
})

const activeLedgerChapter = computed(() =>
  activeChapter.value ? ledgerByOrder.value.get(activeChapter.value.chapterNumber) ?? null : null
)

const chapterTitleFor = (chapterNumber: number) =>
  ledgerByOrder.value.get(chapterNumber)?.title ?? ''

const chapterLifecycle = (chapterNumber: number): ChapterLifecycleState =>
  ledgerByOrder.value.get(chapterNumber)?.lifecycleState ?? 'PLANNED'

const lifecycleLabel = (state: ChapterLifecycleState): string => {
  switch (state) {
    case 'CANON_LOCKED':
      return '已入典定稿'
    case 'WORKING_COMPLETE':
      return '初稿已整理'
    case 'DRAFTING':
      return '起草中'
    case 'NEEDS_RECONCILE':
      return '摘要待重整'
    case 'PLANNED':
    default:
      return '规划中'
  }
}

const shortLifecycle = (state: ChapterLifecycleState): string => {
  switch (state) {
    case 'CANON_LOCKED':
      return '定'
    case 'WORKING_COMPLETE':
      return '完'
    case 'DRAFTING':
      return '草'
    case 'NEEDS_RECONCILE':
      return '待'
    default:
      return '规'
  }
}

const markDirty = () => {
  isDirty.value = true
  notifyWorkingContext()
}

const notifyWorkingContext = () => {
  workingContextBridge.updateWorkingCopy({
    planDraft: {
      bookContract: clonePlain(draftBookContract),
      volumes: clonePlain(draftVolumes.value),
      arcs: clonePlain(draftArcs.value),
      plotNodes: clonePlain(draftPlotNodes.value),
      chapterContracts: clonePlain(draftChapters.value),
      maturity: draftMaturity.value,
    },
  })
}

const selectBook = () => {
  selectedNode.level = 'BOOK'
  selectedNode.id = draftBookContract.id
}

const selectVolume = (id: string) => {
  selectedNode.level = 'VOLUME'
  selectedNode.id = id
}

const selectChapter = (id: string) => {
  selectedNode.level = 'CHAPTER'
  selectedNode.id = id
  workingContextStore.setFocusedObject('CHAPTER', id)
  emit('node-selected', id)
}

const addNewVolume = () => {
  const nextNum =
    draftVolumes.value.length > 0 ? Math.max(...draftVolumes.value.map((v) => v.volumeNumber)) + 1 : 1
  const prevEnd =
    draftVolumes.value.length > 0
      ? Math.max(...draftVolumes.value.map((v) => v.targetChapterRange.end))
      : 0
  const id = `vol-${Date.now()}`
  draftVolumes.value.push({
    id,
    bookId: draftBookContract.id || 'book-default',
    volumeNumber: nextNum,
    title: `第${nextNum}卷`,
    theme: '',
    entryCondition: '',
    exitCondition: '',
    milestones: [],
    targetChapterRange: { start: prevEnd + 1, end: prevEnd + 20 },
    hardConstraints: [],
  })
  selectVolume(id)
  markDirty()
}

const removeVolume = (id: string) => {
  draftVolumes.value = draftVolumes.value.filter((v) => v.id !== id)
  if (selectedNode.level === 'VOLUME' && selectedNode.id === id) {
    selectBook()
  }
  markDirty()
}

const addNewChapter = (vol?: DraftVolumeContract) => {
  const maxNum =
    draftChapters.value.length > 0
      ? Math.max(...draftChapters.value.map((c) => c.chapterNumber))
      : vol
      ? vol.targetChapterRange.start - 1
      : 0
  const nextNum = Math.max(1, maxNum + 1)
  const id = `chap-${nextNum}-${Date.now().toString(36)}`
  draftChapters.value.push({
    id,
    chapterNumber: nextNum,
    primaryArcId: draftArcs.value[0]?.id ?? 'main-arc',
    supportingArcIds: [],
    plotNodeIds: [],
    povCharacterEntityId: '',
    chapterGoal: '',
    progressionAmount: 1,
    stoppingPoint: '',
    scenes: [],
  })
  if (vol && nextNum > vol.targetChapterRange.end) {
    vol.targetChapterRange.end = nextNum
  }
  selectChapter(id)
  markDirty()
}

const removeChapter = (id: string) => {
  draftChapters.value = draftChapters.value.filter((c) => c.id !== id)
  if (selectedNode.level === 'CHAPTER' && selectedNode.id === id) {
    selectBook()
  }
  markDirty()
}

const addSceneBeat = () => {
  if (!activeChapter.value) return
  if (!activeChapter.value.scenes) activeChapter.value.scenes = []
  const scenes = activeChapter.value.scenes as any[]
  const nextNum = scenes.length + 1
  scenes.push({
    sceneNumber: nextNum,
    title: `场景 ${nextNum}`,
    beatSummary: '',
    conflict: '',
    change: '',
    characterKnowledge: '',
  })
  markDirty()
}

const removeSceneBeat = (idx: number) => {
  if (!activeChapter.value?.scenes) return
  ;(activeChapter.value.scenes as any[]).splice(idx, 1)
  markDirty()
}

const resolveScope = async (): Promise<ProjectBranch | null> => {
  if (props.scopeOverride?.projectId && props.scopeOverride?.branchId) {
    return props.scopeOverride
  }
  if (props.bookId) {
    return resolveLegacyProjectBranch(String(props.bookId))
  }
  return null
}

const loadData = async () => {
  loading.value = true
  try {
    const scope = await resolveScope()
    currentScope.value = scope
    if (!scope || !runtimeReady.value) return

    const [rev, ledgerRes, drifts] = await Promise.all([
      narrativeOsClient.getCurrentPlan(scope),
      narrativeOsClient.getStoryProgressLedger(scope, { includeDraftOverlay: true }).catch(() => null),
      narrativeOsClient.listPlanDrift(scope).catch(() => []),
    ])
    currentRevision.value = rev
    ledger.value = ledgerRes
    driftReports.value = [...drifts]

    if (rev) {
      Object.assign(draftBookContract, clonePlain(rev.bookContract))
      draftVolumes.value = clonePlain([...rev.volumeContracts]) as unknown as DraftVolumeContract[]
      draftArcs.value = clonePlain([...rev.storyArcs]) as unknown as DraftStoryArc[]
      draftPlotNodes.value = clonePlain([...rev.plotNodes]) as unknown as DraftPlotNode[]
      draftChapters.value = clonePlain([...rev.chapterContracts]) as unknown as DraftChapterContract[]
      draftMaturity.value = rev.maturity
    }
    if (selectedNode.level === 'CHAPTER' && draftChapters.value.length > 0 && !activeChapter.value) {
      selectChapter(draftChapters.value[0]!.id)
    }
    isDirty.value = false
    notifyWorkingContext()
  } catch (err: any) {
    ElMessage.error(err?.message || '加载大纲失败')
  } finally {
    loading.value = false
  }
}

const saveAndAcceptChanges = async () => {
  if (!currentScope.value) return
  saving.value = true
  try {
    const changeSet: PlanChangeSet = {
      baseRevisionId: currentRevision.value?.id ?? null,
      bookContract: clonePlain(draftBookContract),
      addedVolumes: clonePlain(draftVolumes.value),
      updatedVolumes: [],
      removedVolumeIds: [],
      addedArcs: clonePlain(draftArcs.value),
      updatedArcs: [],
      removedArcId: [],
      addedNodes: clonePlain(draftPlotNodes.value),
      updatedNodes: [],
      removedNodeIds: [],
      addedChapterContracts: clonePlain(draftChapters.value),
      updatedChapterContracts: [],
      removedChapterIds: [],
      maturity: draftMaturity.value,
    } as unknown as PlanChangeSet

    const updated = await narrativeOsClient.commitPlanChangeSet(currentScope.value, changeSet)
    currentRevision.value = updated
    isDirty.value = false
    emit('revision-updated', updated)
    ElMessage.success(`大纲已保存生效 (Plan #${updated.revisionNumber})`)
  } catch (err: any) {
    ElMessage.error(err?.message || '保存大纲失败')
  } finally {
    saving.value = false
  }
}

const consolidateActiveChapter = async (lockCanon: boolean) => {
  if (!currentScope.value || !activeChapter.value) return
  const targetChapterId =
    activeLedgerChapter.value?.chapterId ?? `chapter-${activeChapter.value.chapterNumber}`
  consolidating.value = true
  try {
    if (lockCanon) {
      await narrativeOsClient.lockChapterCanonDigest(currentScope.value, targetChapterId)
      ElMessage.success(`第 ${activeChapter.value.chapterNumber} 章摘要已锁定入典`)
    } else {
      await narrativeOsClient.consolidateChapterDraft(currentScope.value, targetChapterId)
      ElMessage.success(`第 ${activeChapter.value.chapterNumber} 章初稿摘要已提炼`)
    }
    ledger.value = await narrativeOsClient.getStoryProgressLedger(currentScope.value, {
      includeDraftOverlay: true,
    })
  } catch (err: any) {
    ElMessage.error(err?.message || '提炼章节摘要失败')
  } finally {
    consolidating.value = false
  }
}

const askPiPlanner = () => {
  const prompt = activeChapter.value
    ? `请帮我细化第 ${activeChapter.value.chapterNumber} 章的场景节拍（目标：${activeChapter.value.chapterGoal || '待定'}）：`
    : '请结合当前总纲与分卷规划，帮我梳理后续章节大纲：'
  piDock.focusWithRole('PLANNER', prompt)
}

// Channel B consumer: add chapter beat from Pi message
watch(
  () => deliveryStore.pendingDeliveries.length,
  () => {
    const items = deliveryStore.consumeDeliveriesFor(['plan_add_beat'])
    for (const item of items) {
      if (!activeChapter.value && draftChapters.value.length > 0) {
        selectChapter(draftChapters.value[0]!.id)
      }
      if (!activeChapter.value) {
        addNewChapter()
      }
      const targetChap = activeChapter.value
      if (!targetChap) continue
      if (!targetChap.scenes) targetChap.scenes = []
      const scenes = targetChap.scenes as any[]
      const prevLen = scenes.length
      scenes.push({
        sceneNumber: prevLen + 1,
        title: item.title || `AI 投送节拍 ${prevLen + 1}`,
        beatSummary: item.text.trim(),
        conflict: '',
        change: '',
        characterKnowledge: '',
      })
      markDirty()
      deliveryStore.registerUndo(`添加到第 ${targetChap.chapterNumber} 章场景节拍`, () => {
        ;(targetChap.scenes as any[])?.splice(prevLen, 1)
        markDirty()
      })
      ElMessage.success(`已追加场景节拍到第 ${targetChap.chapterNumber} 章`)
    }
  },
  { immediate: true }
)

let unregisterReducer: (() => void) | null = null
let unregisterCapture: (() => void) | null = null

onMounted(() => {
  void loadData()
  unregisterCapture = workingContextBridge.registerCapture(() => ({
    planDraft: {
      bookContract: clonePlain(draftBookContract),
      volumes: clonePlain(draftVolumes.value),
      arcs: clonePlain(draftArcs.value),
      plotNodes: clonePlain(draftPlotNodes.value),
      chapterContracts: clonePlain(draftChapters.value),
      maturity: draftMaturity.value,
    },
  }))
  unregisterReducer = workingContextStore.registerReducer('PLAN', (changes) => {
    const currentCopy = workingContextStore.localWorkingCopy
    const base = {
      revisionId: currentRevision.value?.id ?? null,
      bookContract: clonePlain(draftBookContract),
      volumes: clonePlain(draftVolumes.value),
      arcs: clonePlain(draftArcs.value),
      plotNodes: clonePlain(draftPlotNodes.value),
      chapterContracts: clonePlain(draftChapters.value),
      maturity: draftMaturity.value,
    }
    const reduced = applyPlanWorkingChanges(
      ((currentCopy?.plan as any) ?? base) as Parameters<typeof applyPlanWorkingChanges>[0],
      changes as Parameters<typeof applyPlanWorkingChanges>[1]
    )
    return { ...currentCopy, plan: reduced }
  })
})

onBeforeUnmount(() => {
  unregisterReducer?.()
  unregisterCapture?.()
})

watch(
  () => [props.bookId, props.scopeOverride?.projectId, props.scopeOverride?.branchId, runtimeReady.value],
  () => {
    void loadData()
  }
)
</script>

<style scoped>
.narrative-plan-studio {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 520px;
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  gap: 12px;
  padding: 12px 16px;
}

.plan-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--nos-border);
}

.header-left,
.header-actions,
.head-actions,
.actual-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.studio-title-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}

.revision-tag,
.dirty-badge,
.runtime-status-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
}

.dirty-badge {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
  border-color: var(--state-warning-border);
}

.outline-tree-layout {
  display: grid;
  grid-template-columns: 290px 1fr;
  gap: 14px;
  flex: 1;
  min-height: 0;
}

@media (max-width: 900px) {
  .outline-tree-layout {
    grid-template-columns: 1fr;
  }
}

.outline-tree-sidebar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 10px;
  overflow-y: auto;
}

.tree-node {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: var(--nos-radius-sm);
  cursor: pointer;
  font-size: 13px;
  border: 1px solid transparent;
}

.tree-node:hover {
  background: var(--nos-surface-2);
}

.tree-node.is-selected {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent);
  font-weight: 600;
}

.tree-book {
  background: var(--nos-surface-2);
  border-color: var(--nos-border);
}

.node-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-badge,
.node-range {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--nos-radius-pill);
  background: var(--nos-bg);
  border: 1px solid var(--nos-border);
}

.tree-section-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 2px;
}

.tree-section-label {
  flex: 1;
  font-size: 11px;
  color: var(--nos-text-muted);
}

.mini-add-btn {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  cursor: pointer;
}

.tree-chapter-list {
  list-style: none;
  margin: 2px 0 8px 14px;
  padding: 0 0 0 8px;
  border-left: 1px dashed var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.chap-num {
  font-size: 11px;
  color: var(--nos-text-muted);
  white-space: nowrap;
}

.lifecycle-dot,
.lifecycle-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
}

.state-canon_locked {
  background: var(--nos-ns-plan-bg);
  color: var(--nos-ns-plan);
}

.state-working_complete,
.state-drafting {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
}

.outline-detail-pane {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.detail-card {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.detail-head,
.actual-head,
.beats-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-head h3,
.beats-head h4,
.plan-box h4,
.actual-digest-box h4 {
  margin: 0;
  font-size: 14px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.form-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
}

.form-grid-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.field-label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.ink-input,
.ink-textarea {
  width: 100%;
  padding: 7px 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  font-size: 13px;
}

.plan-vs-actual-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
}

.plan-box,
.actual-digest-box {
  padding: 10px 12px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.actual-body p {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.6;
}

.digest-loops {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.loop-chip {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
}

.beats-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--nos-border);
  padding-top: 10px;
}

.beats-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.beat-card {
  padding: 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.beat-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.beat-num {
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}

.beat-title-input {
  flex: 1;
}

.icon-btn {
  background: transparent;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 4px 8px;
  cursor: pointer;
  color: var(--nos-text-secondary);
}

.subpanel-empty {
  font-size: 12px;
  color: var(--nos-text-muted);
}

.legacy-row {
  font-size: 12px;
  padding: 4px 0;
  border-bottom: 1px dashed var(--nos-border);
}
</style>
