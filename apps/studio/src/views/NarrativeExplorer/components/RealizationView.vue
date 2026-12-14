<template>
  <div class="realization-view">
    <div class="realization-header">
      <div class="header-summary">
        <h2 class="section-title">计划 vs 实际对照 (Realization)</h2>
        <p class="section-desc">
          比较大纲计划与手稿正典事实的实现程度。页面只展示正式 Realization Contract 中的 relation；未来规划失效属于独立的 Plan Drift 报告。
        </p>
      </div>

      <div class="status-legend">
        <span class="legend-badge matched">MATCHED: {{ counts.matched }}</span>
        <span class="legend-badge partial">PARTIAL: {{ counts.partial }}</span>
        <span class="legend-badge diverged">DIVERGED: {{ counts.diverged }}</span>
        <span class="legend-badge unplanned">UNPLANNED: {{ counts.unplanned }}</span>
        <span class="legend-badge skipped">SKIPPED: {{ counts.skipped }}</span>
      </div>
    </div>

    <!-- Chapter Selector -->
    <div class="chapter-selector-bar">
      <span class="selector-label">目标章节:</span>
      <input
        v-model="chapterIdInput"
        class="ink-input chapter-input"
        type="text"
        placeholder="输入章节ID"
      />
      <button type="button" class="ink-btn ink-btn-primary" :disabled="loading" @click="loadReport">
        加载对照报告
      </button>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在计算计划与正典事实的实现差异...</p>
    </div>

    <div v-else-if="!report && items.length === 0" class="empty-state">
      <p>当前章节暂无 Realization 报告。请输入有效章节ID并点击加载。</p>
    </div>

    <div v-else class="realization-grid">
      <section
        v-for="group in groups"
        :key="group.key"
        v-show="group.items.length > 0"
        class="category-block"
        :class="`${group.key}-block`"
      >
        <h3 class="category-title">
          <span class="badge-icon">{{ group.icon }}</span> {{ group.title }}
          <span class="count">({{ group.items.length }})</span>
        </h3>
        <div class="cards-list">
          <article
            v-for="item in group.items"
            :key="`${item.targetLevel}:${item.targetId}`"
            class="realization-card"
            @click="selectItem(item)"
          >
            <div class="card-top">
              <span class="plot-id">{{ item.targetLevel }}: {{ item.targetId }}</span>
              <span class="progress-tag">{{ item.progress || 'NOT_STARTED' }}</span>
              <span class="region-tag">{{ item.relation || 'UNKNOWN' }}</span>
            </div>
            <p class="item-summary">{{ item.explanation }}</p>
            <div v-if="item.evidenceEventIds.length > 0" class="canon-refs">
              <span class="refs-label">证据事件:</span>
              <span v-for="eventId in item.evidenceEventIds" :key="eventId" class="canon-tag">{{ eventId }}</span>
            </div>
          </article>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { RealizationItem, RealizationRelation, RealizationReport } from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
  initialChapterId?: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const loading = ref(false)
const chapterIdInput = ref(props.initialChapterId ?? '')
const report = ref<RealizationReport | null>(null)

const loadReport = async () => {
  if (!props.projectId || !chapterIdInput.value.trim()) return
  loading.value = true
  try {
    const res = await narrativeOsClient.getRealizationReport(
      { projectId: props.projectId, branchId: props.branchId },
      chapterIdInput.value.trim()
    )
    report.value = res
  } catch (err) {
    console.error('Failed to load realization report:', err)
  } finally {
    loading.value = false
  }
}

onMounted(loadReport)
watch(() => [props.projectId, props.branchId], loadReport)

const items = computed<readonly RealizationItem[]>(() => {
  if (!report.value) return []
  return [
    ...report.value.chapterRealizations,
    ...report.value.plotRealizations,
    ...report.value.arcRealizations,
    ...report.value.volumeRealizations,
    report.value.bookRealization
  ]
})

const KNOWN_RELATIONS: ReadonlySet<RealizationRelation> = new Set([
  'MATCHED',
  'PARTIAL',
  'EARLY',
  'LATE',
  'DIVERGED',
  'UNPLANNED',
  'SKIPPED'
])

const groups = computed(() => {
  const definitions: ReadonlyArray<{
    key: string
    title: string
    icon: string
    relations: readonly RealizationRelation[]
  }> = [
    { key: 'matched', title: '已实现情节点 (MATCHED)', icon: '✅', relations: ['MATCHED'] },
    { key: 'partial', title: '部分或时序偏差 (PARTIAL / EARLY / LATE)', icon: '🟡', relations: ['PARTIAL', 'EARLY', 'LATE'] },
    { key: 'diverged', title: '偏离计划 (DIVERGED)', icon: '⚠️', relations: ['DIVERGED'] },
    { key: 'unplanned', title: '未计划事实 (UNPLANNED)', icon: 'ℹ️', relations: ['UNPLANNED'] },
    { key: 'skipped', title: '尚未实现 (SKIPPED)', icon: '⏳', relations: ['SKIPPED'] },
    { key: 'unknown', title: '未定 / 不确定关系 (UNKNOWN)', icon: '❓', relations: [] }
  ]
  return definitions.map((definition) => ({
      ...definition,
      items: items.value.filter((item) =>
        definition.key === 'unknown'
        ? !KNOWN_RELATIONS.has(item.relation)
        : definition.relations.includes(item.relation)
    )
  }))
})

const counts = computed(() => ({
  matched: items.value.filter((item) => item.relation === 'MATCHED').length,
  partial: items.value.filter((item) => ['PARTIAL', 'EARLY', 'LATE'].includes(item.relation)).length,
  diverged: items.value.filter((item) => item.relation === 'DIVERGED').length,
  unplanned: items.value.filter((item) => item.relation === 'UNPLANNED').length,
  skipped: items.value.filter((item) => item.relation === 'SKIPPED').length,
  unknown: items.value.filter((item) => !KNOWN_RELATIONS.has(item.relation)).length
}))

const selectItem = (item: RealizationItem) => {
  workingContextStore.setFocusedObject(item.targetLevel, item.targetId)
  emit('selectObject', item.targetLevel, item.targetId)
}
</script>

<style scoped>
.realization-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.realization-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 16px;
}

.section-title {
  margin: 0 0 6px 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.section-desc {
  margin: 0;
  font-size: 13px;
  color: var(--ink-muted, #64748b);
  line-height: 1.5;
}

.status-legend {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.legend-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 4px;
}

.legend-badge.matched { background: var(--state-success-surface); color: var(--state-success-on); }
.legend-badge.partial { background: var(--state-warning-surface); color: var(--state-warning-on); }
.legend-badge.diverged { background: var(--state-warning-surface); color: var(--state-warning-on); }
.legend-badge.unplanned { background: var(--nos-accent-bg); color: var(--nos-accent); }
.legend-badge.skipped { background: #e2e8f0; color: var(--nos-text-secondary); }

.chapter-selector-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 12px 16px;
}

.selector-label {
  font-size: 13px;
  color: var(--ink-muted, #64748b);
}

.chapter-input {
  width: 200px;
  padding: 6px 10px;
  border: 1px solid var(--ui-border, #cbd5e1);
  border-radius: 4px;
  font-size: 13px;
}

.loading-state, .empty-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.realization-grid {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.category-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.category-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 6px;
}

.count {
  font-size: 13px;
  font-weight: 400;
  color: var(--ink-muted, #64748b);
}

.cards-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.realization-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 6px;
  padding: 12px 14px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.matched-block .realization-card { border-left: 3px solid #22c55e; }
.partial-block .realization-card { border-left: 3px solid #eab308; }
.diverged-block .realization-card { border-left: 3px solid #f59e0b; }
.unplanned-block .realization-card { border-left: 3px solid #3b82f6; }
.skipped-block .realization-card { border-left: 3px solid #64748b; }

.realization-card:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
}

.card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

.plot-id {
  font-family: monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.region-tag {
  background: var(--nos-surface-2);
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  color: var(--nos-text-muted);
}

.item-summary {
  margin: 0 0 8px 0;
  font-size: 13px;
  line-height: 1.4;
  color: var(--ink-main, #334155);
}

.divergence-note, .invalidation-note {
  font-size: 12px;
  background: var(--state-warning-surface);
  border: 1px solid #fef3c7;
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--state-warning-on);
}

.invalidation-note {
  background: var(--state-danger-surface);
  border-color: #fee2e2;
  color: var(--state-danger-on);
}

.canon-refs {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  margin-top: 6px;
}

.refs-label {
  color: var(--ink-muted, #64748b);
}

.canon-tag {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  padding: 1px 4px;
  border-radius: 3px;
  font-family: monospace;
}
</style>
