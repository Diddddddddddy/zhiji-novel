<template>
  <div class="plan-route-view">
    <div class="plan-header">
      <div class="plan-summary">
        <h2 class="section-title">故事大纲路线图 (Plan Route)</h2>
        <p class="section-desc">
          观察计划中的故事弧线、情节点分布、章节绑定与成熟度状态。计划状态为纯设计/规划态，区别于已提交的正典。
        </p>
      </div>
      <div v-if="currentPlan" class="plan-meta">
        <span class="plan-badge">版本: #{{ currentPlan.revisionNumber }}</span>
        <span class="plan-badge">节点数: {{ currentPlan.plotNodes.length }}</span>
        <span class="plan-badge">弧线数: {{ currentPlan.storyArcs.length }}</span>
      </div>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在加载计划大纲数据...</p>
    </div>

    <div v-else-if="!currentPlan || currentPlan.storyArcs.length === 0" class="empty-state">
      <p>当前分支暂无已接受的 Plan Revision。可通过 Plan Workbench 提出规划提案。</p>
    </div>

    <div v-else class="tracks-container">
      <!-- Arc Tracks -->
      <div
        v-for="arc in currentPlan.storyArcs"
        :key="arc.id"
        class="arc-track-card"
        @click="selectArc(arc)"
      >
        <div class="arc-header">
          <div class="arc-title-group">
            <span class="type-badge">{{ arc.arcType }}</span>
            <h3 class="arc-name">{{ arc.title }}</h3>
          </div>
          <div class="arc-status">
            <span class="status-tag">{{ arc.status }}</span>
            <span class="plot-count">情节点数: {{ arc.plotNodeIds.length }}</span>
          </div>
        </div>

        <p class="arc-description">{{ arc.goal }}</p>

        <!-- Plot Nodes along this Arc Track -->
        <div class="nodes-timeline">
          <div class="timeline-line"></div>
          <div
            v-for="(node, idx) in getNodesForArc(arc.id)"
            :key="node.id"
            class="plot-node-card"
            @click.stop="selectPlotNode(node)"
          >
            <div class="node-seq">{{ idx + 1 }}</div>
            <div class="node-content">
              <div class="node-header">
                <span class="node-title">{{ node.title }}</span>
                <span class="unlocks-badge" v-if="node.unlocks && node.unlocks.length > 0">
                  解锁: {{ node.unlocks.length }}
                </span>
              </div>
              <p class="node-synopsis">{{ node.intent }}</p>
              <div class="node-footer">
                <span class="chapter-binding">
                  章节: {{ formatChapterPlacement(node) }}
                </span>
                <button type="button" class="bind-pi-btn" @click.stop="selectPlotNode(node)">
                  聚焦至 Pi
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { PlanRevision, StoryArc, PlotNode } from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const loading = ref(false)
const currentPlan = ref<PlanRevision | null>(null)

const loadPlan = async () => {
  if (!props.projectId) return
  loading.value = true
  try {
    const plan = await narrativeOsClient.getCurrentPlanRevision({
      projectId: props.projectId,
      branchId: props.branchId
    })
    currentPlan.value = plan
  } catch (err) {
    console.error('Failed to load plan revision:', err)
  } finally {
    loading.value = false
  }
}

onMounted(loadPlan)
watch(() => [props.projectId, props.branchId], loadPlan)

const getNodesForArc = (arcId: string): PlotNode[] => {
  if (!currentPlan.value?.plotNodes) return []
  return currentPlan.value.plotNodes.filter((node) => node.arcId === arcId)
}

const formatChapterPlacement = (node: PlotNode): string => {
  if (node.chapterPlacement?.exactChapterNumber !== undefined) {
    return `第 ${node.chapterPlacement.exactChapterNumber} 章`
  }
  if (node.chapterPlacement?.chapterRange) {
    return `第 ${node.chapterPlacement.chapterRange.start}-${node.chapterPlacement.chapterRange.end} 章`
  }
  return '未绑定章节'
}

const selectArc = (arc: StoryArc) => {
  workingContextStore.setFocusedObject('PLAN_ARC', arc.id)
  emit('selectObject', 'PLAN_ARC', arc.id)
}

const selectPlotNode = (node: PlotNode) => {
  workingContextStore.setFocusedObject('PLAN_PLOT_NODE', node.id)
  emit('selectObject', 'PLAN_PLOT_NODE', node.id)
}
</script>

<style scoped>
.plan-route-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.plan-header {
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

.plan-meta {
  display: flex;
  gap: 8px;
}

.plan-badge {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-family: monospace;
  color: var(--nos-text-secondary);
}

.loading-state, .empty-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.tracks-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.arc-track-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-left: 4px solid #94a3b8;
  border-radius: 8px;
  padding: 16px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.arc-track-card.primary-arc {
  border-left-color: #6366f1;
}

.arc-track-card:hover {
  box-shadow: 0 2px 10px rgba(99, 102, 241, 0.08);
}

.arc-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.arc-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.role-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 4px;
}
.role-badge.primary { background: var(--nos-ns-knowledge-bg); color: var(--nos-ns-knowledge); }
.role-badge.supporting { background: var(--nos-surface-2); color: var(--nos-text-secondary); }

.type-badge {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  color: var(--nos-text-muted);
}

.arc-name {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.arc-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ink-muted, #64748b);
}

.status-tag {
  background: var(--nos-surface-2);
  padding: 2px 6px;
  border-radius: 4px;
}

.target-chapter {
  font-family: monospace;
}

.arc-description {
  font-size: 13px;
  color: var(--ink-main, #334155);
  margin: 0 0 16px 0;
  line-height: 1.4;
}

.nodes-timeline {
  display: flex;
  gap: 12px;
  overflow-x: auto;
  padding: 8px 0;
  position: relative;
}

.plot-node-card {
  min-width: 220px;
  max-width: 260px;
  background: var(--nos-ns-knowledge-bg);
  border: 1px dashed #c084fc;
  border-radius: 6px;
  padding: 10px 12px;
  display: flex;
  gap: 8px;
  cursor: pointer;
  transition: transform 0.15s, border-color 0.15s;
}

.plot-node-card:hover {
  transform: translateY(-2px);
  border-color: var(--nos-ns-knowledge-border);
}

.node-seq {
  font-size: 12px;
  font-weight: 700;
  color: var(--nos-ns-knowledge);
  background: var(--nos-ns-knowledge-bg);
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.node-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}

.node-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.node-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--nos-ns-knowledge);
}

.maturity-badge {
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 3px;
  background: #e9d5ff;
  color: var(--nos-ns-knowledge);
}

.node-synopsis {
  font-size: 12px;
  color: var(--nos-ns-knowledge);
  margin: 0;
  line-height: 1.4;
}

.node-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 6px;
  font-size: 11px;
}

.chapter-binding {
  color: var(--nos-ns-knowledge);
  font-family: monospace;
}

.bind-pi-btn {
  background: transparent;
  border: none;
  color: #9333ea;
  font-size: 10px;
  cursor: pointer;
  padding: 0;
}

.bind-pi-btn:hover {
  text-decoration: underline;
}
</style>
