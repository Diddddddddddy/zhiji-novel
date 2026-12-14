<template>
  <div class="impact-graph-view">
    <div class="impact-header">
      <div class="header-summary">
        <h2 class="section-title">影响分析与依赖图 (Impact Graph)</h2>
        <p class="section-desc">
          评估叙事元素变更后的下游波及范围。展示受影响的依赖子图、影响严重程度 (CRITICAL / MAJOR / MINOR) 与需要重新审核的叙事区域。
        </p>
      </div>

      <div class="stats-row">
        <span class="stat-pill">依赖边数: {{ edges.length }}</span>
        <span class="stat-pill critical">CRITICAL: {{ severityCounts.critical }}</span>
        <span class="stat-pill major">MAJOR: {{ severityCounts.major }}</span>
        <span class="stat-pill minor">MINOR: {{ severityCounts.minor }}</span>
      </div>
    </div>

    <!-- Source Node Selector -->
    <div class="node-selector-bar">
      <span class="selector-label">选择触发变更的节点:</span>
      <input
        v-model="sourceNodeInput"
        class="ink-input node-input"
        type="text"
        placeholder="输入节点ID或实体ID (例如: entity:char-1 或 arc-1)"
      />
      <button type="button" class="ink-btn ink-btn-primary" :disabled="loading" @click="computeImpact">
        计算影响子图
      </button>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在根据依赖关系拓扑遍历下游受影响节点...</p>
    </div>

    <div v-else-if="edges.length === 0" class="empty-state">
      <p>当前分支暂无已建立的依赖关系边 (Dependency Edges)。</p>
    </div>

    <div v-else class="impact-content">
      <!-- Affected nodes list -->
      <div class="affected-panel">
        <h3 class="panel-title">
          受影响节点与传播路径
          <span v-if="sourceNodeInput">({{ downstreamNodes.length }} 项波及)</span>
        </h3>

        <div v-if="downstreamNodes.length === 0" class="empty-downstream">
          <p v-if="sourceNodeInput">
            未发现由节点 <code>{{ sourceNodeInput }}</code> 触发的直接下游依赖项。
          </p>
          <p v-else>
            请在上方输入节点ID并点击“计算影响子图”，或浏览下方全部依赖边。
          </p>
        </div>

        <div v-else class="downstream-list">
          <article
            v-for="item in downstreamNodes"
            :key="item.nodeId"
            class="affected-card"
            :class="`severity-${item.severity.toLowerCase()}`"
            @click="selectNode(item.nodeId)"
          >
            <div class="card-header">
              <span class="severity-badge" :class="item.severity.toLowerCase()">
                {{ item.severity }}
              </span>
              <span class="depth-badge">传播深度: 第 {{ item.depth }} 层</span>
              <code class="node-id">{{ item.nodeId }}</code>
            </div>

            <p class="impact-reason">
              依赖关系: {{ item.relationType }} (来源: {{ item.fromNodeId }})
            </p>

            <div class="card-footer">
              <span class="affected-region">涉及区域: {{ item.region ?? '未知章节' }}</span>
              <button type="button" class="bind-pi-btn" @click.stop="selectNode(item.nodeId)">
                聚焦至 Pi
              </button>
            </div>
          </article>
        </div>
      </div>

      <!-- Raw Dependency Edges table -->
      <div class="edges-panel">
        <h3 class="panel-title">全域依赖边记录 ({{ edges.length }})</h3>
        <div class="edges-table-wrap">
          <table class="edges-table">
            <thead>
              <tr>
                <th>前置源节点 (From)</th>
                <th>依赖类型</th>
                <th>依赖目标 (To)</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="edge in edges" :key="edge.id ?? `${edge.upstreamId}-${edge.downstreamId}`">
                <td class="mono" @click="sourceNodeInput = edge.upstreamId">{{ edge.upstreamId }}</td>
                <td><span class="edge-type-tag">{{ edge.edgeKind }}</span></td>
                <td class="mono" @click="sourceNodeInput = edge.downstreamId">{{ edge.downstreamId }}</td>
                <td>
                  <button type="button" class="trace-btn" @click="sourceNodeInput = edge.upstreamId; computeImpact()">
                    跟踪影响
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { DependencyEdge } from '@narrative-os/studio/http'

interface DownstreamImpact {
  nodeId: string
  fromNodeId: string
  relationType: string
  depth: number
  severity: 'CRITICAL' | 'MAJOR' | 'MINOR'
  region?: string
}

const props = defineProps<{
  projectId: string
  branchId: string
  initialNodeId?: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const loading = ref(false)
const edges = ref<DependencyEdge[]>([])
const sourceNodeInput = ref(props.initialNodeId ?? '')
const downstreamNodes = ref<DownstreamImpact[]>([])

const loadEdges = async () => {
  if (!props.projectId) return
  loading.value = true
  try {
    const res = await narrativeOsClient.getGraphNeighborhood({
      projectId: props.projectId,
      branchId: props.branchId,
      nodeIds: [],
      edgeClasses: ['DEPENDENCY'],
      limit: 500
    })
    edges.value = res.edges.map((e) => ({
      id: e.id,
      projectId: e.projectId,
      branchId: e.branchId,
      upstreamId: e.targetNodeId,
      downstreamId: e.sourceNodeId,
      edgeKind: e.edgeKind,
      createdAt: e.createdAt
    })) as any[]
    if (sourceNodeInput.value.trim()) {
      await computeImpact()
    }
  } catch (err) {
    console.error('Failed to load dependency edges from graph:', err)
  } finally {
    loading.value = false
  }
}

onMounted(loadEdges)
watch(() => [props.projectId, props.branchId], loadEdges)

const computeImpact = async () => {
  const source = sourceNodeInput.value.trim()
  if (!source) {
    downstreamNodes.value = []
    return
  }

  loading.value = true
  try {
    const res = await narrativeOsClient.getGraphNeighborhood({
      projectId: props.projectId,
      branchId: props.branchId,
      nodeIds: [source],
      edgeClasses: ['DEPENDENCY'],
      direction: 'BOTH',
      maxDepth: 5,
      limit: 200
    })

    const nodeMap = new Map(res.nodes.map((n) => [n.id, n]))
    const results: DownstreamImpact[] = []

    for (const edge of res.edges) {
      if (edge.edgeClass !== 'DEPENDENCY') continue
      const isDownstream = edge.targetNodeId === source || edge.targetNodeId.endsWith(`:${source}`)
      const targetId = isDownstream ? edge.sourceNodeId : edge.targetNodeId
      const fromId = isDownstream ? edge.targetNodeId : edge.sourceNodeId
      const targetNode = nodeMap.get(targetId)

      results.push({
        nodeId: targetId,
        fromNodeId: fromId,
        relationType: edge.edgeKind,
        depth: 1,
        severity: edge.edgeKind === 'REQUIRES' || edge.edgeKind === 'INVALIDATES' ? 'CRITICAL' : 'MAJOR',
        region: targetNode?.chapterId ? `第 ${targetNode.chapterId} 章` : targetNode?.label
      })
    }

    downstreamNodes.value = results
  } catch (err) {
    console.error('Failed to query graph neighborhood for impact:', err)
  } finally {
    loading.value = false
  }
}

const severityCounts = computed(() => {
  let critical = 0
  let major = 0
  let minor = 0
  for (const it of downstreamNodes.value) {
    if (it.severity === 'CRITICAL') critical++
    else if (it.severity === 'MAJOR') major++
    else minor++
  }
  return { critical, major, minor }
})

const selectNode = (nodeId: string) => {
  workingContextStore.setFocusedObject('DEPENDENCY_NODE', nodeId)
  emit('selectObject', 'DEPENDENCY_NODE', nodeId)
}
</script>

<style scoped>
.impact-graph-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.impact-header {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 16px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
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

.stats-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.stat-pill {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.stat-pill.critical { background: var(--state-danger-surface); border-color: var(--state-danger-border); color: var(--state-danger-on); }
.stat-pill.major { background: var(--state-warning-surface); border-color: var(--state-warning-border); color: var(--state-warning-on); }
.stat-pill.minor { background: var(--nos-accent-bg); border-color: var(--nos-accent-border); color: var(--nos-accent); }

.node-selector-bar {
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

.node-input {
  flex: 1;
  max-width: 320px;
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

.impact-content {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.panel-title {
  margin: 0 0 12px 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.empty-downstream {
  background: var(--nos-surface-2);
  border: 1px dashed var(--ui-border, #cbd5e1);
  border-radius: 6px;
  padding: 24px;
  text-align: center;
  color: var(--ink-muted, #64748b);
  font-size: 13px;
}

.downstream-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
}

.affected-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 6px;
  padding: 12px 14px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.affected-card.severity-critical { border-left: 4px solid #ef4444; }
.affected-card.severity-major { border-left: 4px solid #f59e0b; }
.affected-card.severity-minor { border-left: 4px solid #6366f1; }

.affected-card:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
}

.card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.severity-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 5px;
  border-radius: 3px;
}
.severity-badge.critical { background: var(--state-danger-surface); color: var(--state-danger-on); }
.severity-badge.major { background: var(--state-warning-surface); color: var(--state-warning-on); }
.severity-badge.minor { background: var(--nos-accent-bg); color: var(--nos-accent); }

.depth-badge {
  font-size: 11px;
  background: var(--nos-surface-2);
  padding: 1px 6px;
  border-radius: 3px;
  color: var(--nos-text-secondary);
}

.node-id {
  margin-left: auto;
  font-size: 12px;
  font-family: monospace;
  color: var(--ink-main, #0f172a);
}

.impact-reason {
  margin: 0 0 8px 0;
  font-size: 13px;
  color: var(--ink-main, #334155);
}

.card-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-top: 1px dashed var(--ui-border, #e2e8f0);
  padding-top: 6px;
  font-size: 11px;
  color: var(--ink-muted, #64748b);
}

.bind-pi-btn {
  background: transparent;
  border: none;
  color: var(--nos-accent);
  font-size: 11px;
  cursor: pointer;
}

.bind-pi-btn:hover {
  text-decoration: underline;
}

.edges-table-wrap {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 6px;
  overflow: auto;
  max-height: 320px;
}

.edges-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.edges-table th, .edges-table td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--ui-border, #e2e8f0);
  text-align: left;
}

.edges-table th {
  background: var(--nos-surface-2);
  color: var(--ink-muted, #475569);
  font-weight: 600;
  font-size: 12px;
}

.edges-table td.mono {
  font-family: monospace;
  cursor: pointer;
  color: var(--nos-accent);
}

.edges-table td.mono:hover {
  text-decoration: underline;
}

.edge-type-tag {
  background: var(--nos-surface-2);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-family: monospace;
}

.trace-btn {
  background: transparent;
  border: 1px solid var(--nos-border);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
  color: var(--nos-text-secondary);
}

.trace-btn:hover {
  background: var(--nos-surface-2);
}
</style>
