<template>
  <div class="wiki-graph-shell">
    <header class="graph-toolbar">
      <div class="filter-pills">
        <button
          type="button"
          class="filter-pill"
          :class="{ active: selectedCategory === 'ALL' }"
          @click="setCategory('ALL')"
        >
          全部维度
        </button>
        <button
          v-for="cat in WIKI_CATEGORIES"
          :key="cat"
          type="button"
          class="filter-pill"
          :class="{ active: selectedCategory === cat }"
          @click="setCategory(cat)"
        >
          {{ WIKI_CATEGORY_LABELS[cat] }}
        </button>
      </div>

      <div class="toolbar-right">
        <input
          v-model="nodeSearchText"
          type="text"
          class="ink-input node-search-input"
          placeholder="定位节点…"
        />

        <div class="layout-switch" role="group" aria-label="图谱布局">
          <button
            type="button"
            class="seg-btn"
            :class="{ active: layoutMode === 'force' }"
            @click="layoutMode = 'force'"
          >
            力导向
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ active: layoutMode === 'circular' }"
            @click="layoutMode = 'circular'"
          >
            环形图
          </button>
        </div>

        <label class="overlay-check" title="隐藏截至当前章界尚未在正文提及的词条">
          <input v-model="hideUnappeared" type="checkbox" />
          <span>隐藏未登场</span>
        </label>

        <label class="overlay-check" title="开启后以浅灰虚线叠加显示同章共现参考边（默认仅展示真实语义关系）">
          <input v-model="showCoOccurrence" type="checkbox" />
          <span>显示同章共现（辅助）</span>
        </label>

        <button type="button" class="ink-btn ink-btn-outline ink-btn-sm" :disabled="loading" @click="loadGraph">
          <i class="fa-solid fa-rotate" :class="{ 'fa-spin': loading }"></i>
          刷新网络
        </button>
      </div>
    </header>

    <div class="graph-stats-bar">
      <span>词条节点：<strong>{{ visibleNodes.filter((n) => n.kind === 'WIKI_ENTRY').length }}</strong> / {{ graphData?.stats.wikiCount ?? 0 }}</span>
      <span>真实语义关系：<strong>{{ graphData?.stats.semanticEdgeCount ?? 0 }}</strong></span>
      <span>[[双链]] 引用：<strong>{{ graphData?.stats.wikilinkEdgeCount ?? 0 }}</strong></span>
      <span>同章共现（辅助）：<strong>{{ graphData?.stats.coOccurrenceEdgeCount ?? 0 }}</strong></span>
      <span class="legend-inline">
        <em><i class="dot dot-char"></i>人物</em>
        <em><i class="dot dot-loc"></i>地点势力</em>
        <em><i class="dot dot-rule"></i>规则器物</em>
        <em><i class="dot dot-secret"></i>秘密伏笔</em>
        <em><i class="dot dot-thread"></i>线索专题</em>
      </span>
    </div>

    <div class="graph-workspace">
      <div class="graph-canvas-wrap">
        <div v-if="loading" class="graph-loading">正在构建截至第 {{ boundaryChapterOrder ?? '最新' }} 章的知识结构网…</div>
        <div v-else-if="visibleNodes.length === 0" class="graph-empty">
          当前筛选或章界下暂无可见节点。可切换上方维度、取消“隐藏未登场”，或拖动时间滑块至后续章节。
        </div>
        <div ref="chartRef" class="wiki-echarts-canvas" v-show="!loading && visibleNodes.length > 0"></div>
      </div>

      <aside class="graph-inspector">
        <div v-if="!selectedGraphNode" class="inspector-empty">
          <i class="fa-solid fa-circle-nodes"></i>
          <p>点击或悬停画布中的任意节点，即可 1 跳高亮关联网络，查看当前章界状态并一键查阅前文原话或发给 Pi 讨论。</p>
        </div>

        <div v-else class="inspector-detail">
          <div class="inspector-badges">
            <span class="kind-pill" :class="`kind-${selectedGraphNode.kind.toLowerCase()}`">
              {{ selectedGraphNode.kind === 'THREAD_PAGE' ? '线索专题' : WIKI_CATEGORY_LABELS[selectedGraphNode.category as WikiCategory] || selectedGraphNode.category }}
            </span>
            <span class="tier-pill">
              {{ selectedGraphNode.authorityTier === 'CANON' ? '定稿' : '初稿' }}
            </span>
            <span v-if="selectedGraphNode.lifeStatus" class="status-pill" :class="`life-${selectedGraphNode.lifeStatus.toLowerCase()}`">
              {{ lifeStatusLabel(selectedGraphNode.lifeStatus) }}
            </span>
            <span v-if="selectedGraphNode.redactedAtBoundary" class="status-pill life-dead">
              剧透已锁
            </span>
          </div>

          <h3>{{ selectedGraphNode.title }}</h3>
          <p class="node-summary">{{ selectedGraphNode.summaryL0 || '暂无摘要说明' }}</p>

          <div class="node-metrics">
            <span>截至当前章提及：<strong>{{ selectedGraphNode.mentionCount }}</strong> 章</span>
            <span v-if="selectedGraphNode.firstSeenChapterOrder !== undefined">
              首次登场：<strong>第 {{ selectedGraphNode.firstSeenChapterOrder }} 章</strong>
            </span>
            <span v-if="selectedGraphNode.currentLocation">
              当前所在：<strong>{{ selectedGraphNode.currentLocation }}</strong>
            </span>
            <span>可见范围：<strong>{{ selectedGraphNode.visibility === 'SPOILER_HIDDEN' ? '防剧透隐藏' : '公开设定' }}</strong></span>
          </div>

          <div class="inspector-actions">
            <button
              v-if="selectedGraphNode.kind === 'WIKI_ENTRY'"
              type="button"
              class="ink-btn ink-btn-primary ink-btn-sm"
              @click="emit('select-wiki', selectedGraphNode.id)"
            >
              前往设定集编辑
            </button>
            <button
              v-else
              type="button"
              class="ink-btn ink-btn-primary ink-btn-sm"
              @click="emit('select-thread', threadRawId(selectedGraphNode.id))"
            >
              打开线索专题页
            </button>
            <button
              type="button"
              class="ink-btn ink-btn-outline ink-btn-sm"
              @click="emit('search-in-novel', cleanEntityTitle(selectedGraphNode.title))"
            >
              查前文原话
            </button>
            <button type="button" class="ink-btn ink-btn-secondary ink-btn-sm" @click="discussSelectedInPi">
              在右侧 Pi 中讨论
            </button>
          </div>

          <div class="inspector-edges">
            <div class="inspector-edges-head">
              <h4>关系连接 ({{ selectedConnectedEdges.length }})</h4>
              <button
                v-if="selectedGraphNode.kind === 'WIKI_ENTRY' && !selectedGraphNode.redactedAtBoundary"
                type="button"
                class="ink-btn ink-btn-ghost ink-btn-xs"
                @click="addingRelation = !addingRelation"
              >
                <i class="fa-solid fa-plus"></i> {{ addingRelation ? '收起' : '添加关系' }}
              </button>
            </div>

            <div v-if="addingRelation && selectedGraphNode.kind === 'WIKI_ENTRY'" class="add-relation-box">
              <select v-model="newRelVerb" class="ink-input rel-select">
                <option value="关系">人物/实体关系</option>
                <option value="隶属">隶属势力</option>
                <option value="持有">持有器物</option>
                <option value="位于">位于地点</option>
                <option value="敌对">敌对/忌惮</option>
                <option value="合作">合作/同盟</option>
              </select>
              <select v-model="newRelTargetId" class="ink-input rel-select">
                <option value="">选择目标词条…</option>
                <option v-for="cand in relationTargetCandidates" :key="cand.id" :value="cand.id">
                  {{ cand.title }}
                </option>
              </select>
              <input
                v-model="newRelLabel"
                type="text"
                class="ink-input rel-input"
                placeholder="具体关系词（如：领路师兄、父亲、封印）"
              />
              <button
                type="button"
                class="ink-btn ink-btn-primary ink-btn-xs"
                :disabled="savingRelation || !newRelTargetId"
                @click="submitNewRelation"
              >
                {{ savingRelation ? '保存中…' : '保存关系' }}
              </button>
            </div>

            <p v-if="selectedConnectedEdges.length === 0" class="muted-note">
              暂无真实关系连边，点击上方「+ 添加关系」即可建立有向语义关系。
            </p>
            <ul v-else class="edge-list">
              <li v-for="edge in selectedConnectedEdges" :key="edge.id">
                <span class="edge-kind" :class="`polarity-${(edge.polarity || 'neutral').toLowerCase()}`">
                  {{ edge.directionArrow }} {{ edge.relationDisplay }}
                </span>
                <button type="button" class="peer-btn" @click="selectNodeById(edge.peerId)">
                  {{ edge.peerTitle }}
                </button>
                <span v-if="edge.kind === 'CO_OCCURRENCE'" class="edge-weight">×{{ edge.weight }}</span>
              </li>
            </ul>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { echarts, type EChartsInstance, type EChartsOption } from '@/utils/echarts'
import {
  WIKI_CATEGORIES,
  WIKI_CATEGORY_LABELS,
  type LiveCharacterLifeStatus,
  type WikiCategory,
  type WikiGraphNode,
  type WikiRelationGraphResult,
} from '@narrative-os/studio/http'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'

const props = defineProps<{
  projectId: string
  branchId: string
  boundaryChapterOrder?: number
  includeDraftOverlay?: boolean
  includeBoundaryState?: boolean
}>()

const emit = defineEmits<{
  (e: 'select-wiki', wikiId: string): void
  (e: 'select-thread', threadId: string): void
  (e: 'search-in-novel', query: string): void
}>()

const piStore = usePiWorkbenchStore()
const deliveryStore = useWorkbenchDeliveryStore()

const selectedCategory = ref<WikiCategory | 'ALL'>('ALL')
const layoutMode = ref<'force' | 'circular'>('force')
const hideUnappeared = ref(false)
const showCoOccurrence = ref(false)
const nodeSearchText = ref('')
const loading = ref(false)
const graphData = ref<WikiRelationGraphResult | null>(null)
const selectedNodeId = ref<string | null>(null)
const addingRelation = ref(false)
const savingRelation = ref(false)
const newRelVerb = ref<'关系' | '隶属' | '持有' | '位于' | '敌对' | '合作'>('关系')
const newRelTargetId = ref('')
const newRelLabel = ref('')

const chartRef = ref<HTMLDivElement | null>(null)
let chartInstance: EChartsInstance | null = null
let resizeObserver: ResizeObserver | null = null
let themeObserver: MutationObserver | null = null

const CATEGORY_INDEX: Record<string, number> = {
  CHARACTER: 0,
  LOCATION_FACTION: 1,
  WORLD_RULE: 2,
  SECRET_FORESHADOW: 3,
  THREAD: 4,
}

const CATEGORY_COLORS = ['#2563eb', '#7c3aed', '#059669', '#dc2626', '#d97706']

const readCssVar = (name: string, fallback: string) => {
  if (typeof window === 'undefined') return fallback
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return val || fallback
}

const visibleNodes = computed(() => {
  const nodes = graphData.value?.nodes ?? []
  const q = nodeSearchText.value.trim().toLowerCase()
  return nodes.filter((n) => {
    if (hideUnappeared.value && n.kind === 'WIKI_ENTRY' && n.mentionCount === 0) return false
    if (q && !n.title.toLowerCase().includes(q) && !n.summaryL0.toLowerCase().includes(q)) return false
    return true
  })
})

const visibleNodeIds = computed(() => new Set(visibleNodes.value.map((n) => n.id)))
const nodeMap = computed(() => new Map((graphData.value?.nodes ?? []).map((n) => [n.id, n])))

const selectedGraphNode = computed<WikiGraphNode | null>(() => {
  if (!selectedNodeId.value) return null
  return nodeMap.value.get(selectedNodeId.value) ?? null
})

const relationTargetCandidates = computed(() => {
  if (!selectedGraphNode.value) return []
  return (graphData.value?.nodes ?? []).filter(
    (n) => n.kind === 'WIKI_ENTRY' && n.id !== selectedGraphNode.value?.id && !n.redactedAtBoundary
  )
})

const isSemanticKind = (kind: string) =>
  kind === 'SEMANTIC_RELATION' || kind === 'POSSESSION' || kind === 'LOCATION' || kind === 'AFFILIATION'

const selectedConnectedEdges = computed(() => {
  if (!selectedGraphNode.value || !graphData.value) return []
  const currentId = selectedGraphNode.value.id
  return graphData.value.edges
    .filter((edge) => {
      if (edge.kind === 'CO_OCCURRENCE' && !showCoOccurrence.value) return false
      return edge.sourceId === currentId || edge.targetId === currentId
    })
    .map((edge) => {
      const isOutgoing = edge.sourceId === currentId
      const peerId = isOutgoing ? edge.targetId : edge.sourceId
      const peer = nodeMap.value.get(peerId)
      const directionArrow = edge.kind === 'CO_OCCURRENCE' ? '↔' : isOutgoing ? '→' : '←'
      const relationDisplay = isSemanticKind(edge.kind)
        ? (edge.label || edge.relationType || edgeKindLabel(edge.kind))
        : edgeKindLabel(edge.kind)
      return {
        id: edge.id,
        kind: edge.kind,
        weight: edge.weight,
        peerId,
        peerTitle: peer?.title ?? peerId,
        polarity: edge.polarity,
        directionArrow,
        relationDisplay,
      }
    })
    .sort((a, b) => {
      const aSem = isSemanticKind(a.kind) ? 1 : 0
      const bSem = isSemanticKind(b.kind) ? 1 : 0
      if (bSem !== aSem) return bSem - aSem
      return b.weight - a.weight
    })
})

const submitNewRelation = async () => {
  if (!selectedGraphNode.value || !newRelTargetId.value) return
  const targetNode = nodeMap.value.get(newRelTargetId.value)
  if (!targetNode) return
  savingRelation.value = true
  try {
    const entries = await narrativeOsClient.listTemporalWikiEntries({
      projectId: props.projectId,
      branchId: props.branchId,
    })
    const current = entries.find((e) => e.id === selectedGraphNode.value?.id)
    if (!current) {
      ElMessage.error('未找到当前词条，请刷新后重试')
      return
    }
    const labelPart = newRelLabel.value.trim()
    const relLine = labelPart
      ? `- ${newRelVerb.value}：[[${targetNode.title}]]｜${labelPart}`
      : `- ${newRelVerb.value}：[[${targetNode.title}]]`
    const existingBody = (current.contentMarkdown || '').trim()
    const nextBody = existingBody.includes(relLine)
      ? existingBody
      : `${existingBody}${existingBody ? '\n' : ''}${relLine}`
    await narrativeOsClient.upsertTemporalWikiEntry({
      id: current.id,
      projectId: props.projectId,
      branchId: props.branchId,
      category: current.category,
      title: current.title,
      aliases: [...current.aliases],
      summaryL0: current.summaryL0,
      contentMarkdown: nextBody,
      visibility: current.visibility,
      ...(current.revealChapterOrder !== undefined ? { revealChapterOrder: current.revealChapterOrder } : {}),
      ...(current.safeSummaryPrompt ? { safeSummaryPrompt: current.safeSummaryPrompt } : {}),
      authorityTier: current.authorityTier,
      strictLint: false,
    })
    ElMessage.success(`已添加关系：${current.title} → ${targetNode.title}`)
    newRelTargetId.value = ''
    newRelLabel.value = ''
    addingRelation.value = false
    await loadGraph()
  } catch (err: any) {
    ElMessage.error(err?.message || '保存关系失败')
  } finally {
    savingRelation.value = false
  }
}

const threadRawId = (nodeId: string) => (nodeId.startsWith('thread:') ? nodeId.slice('thread:'.length) : nodeId)
const cleanEntityTitle = (title: string) => title.replace(/^\[未揭示\]\s*/, '').trim()

const lifeStatusLabel = (status: LiveCharacterLifeStatus) => {
  if (status === 'DEAD') return '已阵亡'
  if (status === 'MISSING') return '失踪'
  if (status === 'INJURED') return '受伤'
  if (status === 'ALIVE') return '存活'
  return '状态未知'
}

const edgeKindLabel = (kind: string) => {
  if (kind === 'SEMANTIC_RELATION') return '人物关系'
  if (kind === 'POSSESSION') return '持有器物'
  if (kind === 'LOCATION') return '所在地点'
  if (kind === 'AFFILIATION') return '隶属势力'
  if (kind === 'WIKILINK') return '[[双链]]'
  if (kind === 'THREAD_LINK') return '所属线索'
  return '同章共现'
}

const renderChart = () => {
  if (!chartRef.value || visibleNodes.value.length === 0) return
  if (!chartInstance) {
    chartInstance = echarts.init(chartRef.value)
    chartInstance.on('click', (params: any) => {
      if (params?.dataType === 'node' && params?.data?.id) {
        selectedNodeId.value = String(params.data.id)
      }
    })
  }

  const textColor = readCssVar('--nos-text-primary', '#1f2937')
  const surfaceBg = readCssVar('--nos-surface-1', '#ffffff')
  const accentColor = readCssVar('--nos-accent', '#9a3412')

  const echartsNodes = visibleNodes.value.map((node) => {
    const catIdx = CATEGORY_INDEX[node.category] ?? 0
    const baseColor = CATEGORY_COLORS[catIdx] ?? '#2563eb'
    const isDead = node.lifeStatus === 'DEAD' || node.lifeStatus === 'MISSING'
    const isUnappeared = node.kind === 'WIKI_ENTRY' && node.mentionCount === 0
    const isSelected = selectedNodeId.value === node.id
    const symbolSize =
      node.kind === 'THREAD_PAGE'
        ? 34
        : Math.max(20, Math.min(48, 18 + Math.round(Math.log2(node.mentionCount + 1) * 7)))

    const displayName = isDead ? `${node.title} [亡]` : node.title

    return {
      id: node.id,
      name: displayName,
      category: catIdx,
      value: node.mentionCount,
      symbol: node.kind === 'THREAD_PAGE' ? 'diamond' : 'circle',
      symbolSize,
      draggable: true,
      itemStyle: {
        color: isDead ? '#9ca3af' : baseColor,
        opacity: isUnappeared ? 0.36 : 0.94,
        borderColor: isSelected
          ? accentColor
          : node.lifeStatus === 'INJURED'
            ? '#f59e0b'
            : surfaceBg,
        borderWidth: isSelected ? 4 : node.lifeStatus === 'INJURED' ? 3 : 2,
        borderType: (node.redactedAtBoundary || isUnappeared ? 'dashed' : 'solid') as 'dashed' | 'solid',
      },
      label: {
        show: true,
        position: 'bottom' as const,
        color: textColor,
        fontSize: node.kind === 'THREAD_PAGE' || node.mentionCount >= 5 ? 12 : 11,
        fontWeight: (isSelected || node.kind === 'THREAD_PAGE' ? 'bold' : 'normal') as 'bold' | 'normal',
      },
    }
  })

  const echartsEdges = (graphData.value?.edges ?? [])
    .filter((e) => {
      if (e.kind === 'CO_OCCURRENCE' && !showCoOccurrence.value) return false
      return visibleNodeIds.value.has(e.sourceId) && visibleNodeIds.value.has(e.targetId)
    })
    .map((edge) => {
      const semantic = isSemanticKind(edge.kind)
      const semanticColor =
        edge.kind === 'POSSESSION'
          ? '#0d9488'
          : edge.kind === 'LOCATION' || edge.kind === 'AFFILIATION'
            ? '#7c3aed'
            : edge.polarity === 'HOSTILE'
              ? '#dc2626'
              : edge.polarity === 'FRIENDLY'
                ? '#059669'
                : '#2563eb'
      return {
        source: edge.sourceId,
        target: edge.targetId,
        value: edge.weight,
        symbol: edge.kind === 'CO_OCCURRENCE' ? ['none', 'none'] : ['none', 'arrow'],
        symbolSize: edge.kind === 'CO_OCCURRENCE' ? [0, 0] : [0, 8],
        label: {
          show: semantic,
          formatter: edge.label || edgeKindLabel(edge.kind),
          fontSize: 10,
          color: semanticColor,
          backgroundColor: surfaceBg,
          padding: [1, 4],
          borderRadius: 3,
        },
        lineStyle: semantic
          ? { color: semanticColor, width: 2.6, opacity: 0.92, curveness: 0.16 }
          : edge.kind === 'WIKILINK'
            ? { color: '#2563eb', width: 1.8, opacity: 0.72, curveness: 0.14 }
            : edge.kind === 'THREAD_LINK'
              ? { color: '#d97706', width: 1.6, type: 'dashed' as const, opacity: 0.7, curveness: 0.18 }
              : {
                  color: '#94a3b8',
                  width: Math.min(2.4, 0.8 + edge.weight * 0.2),
                  type: 'dashed' as const,
                  opacity: 0.35,
                  curveness: 0.12,
                },
      }
    })

  const option: EChartsOption = {
    tooltip: {
      trigger: 'item',
      formatter: (params: any) => {
        if (params.dataType !== 'node') return ''
        const raw = nodeMap.value.get(params.data.id)
        if (!raw) return params.name
        const loc = raw.currentLocation ? `<br/>位置：${raw.currentLocation}` : ''
        const life = raw.lifeStatus ? `<br/>状态：${lifeStatusLabel(raw.lifeStatus)}` : ''
        return `<strong>${raw.title}</strong><br/>提及：${raw.mentionCount} 章${life}${loc}<br/><span style="opacity:.8">${raw.summaryL0.slice(0, 80)}</span>`
      },
    },
    series: [
      {
        type: 'graph',
        layout: layoutMode.value,
        roam: true,
        draggable: true,
        data: echartsNodes,
        links: echartsEdges,
        categories: [
          { name: '人物' },
          { name: '地点势力' },
          { name: '规则' },
          { name: '秘密伏笔' },
          { name: '线索专题' },
        ],
        emphasis: {
          focus: 'adjacency',
          lineStyle: { width: 3.5, opacity: 1 },
        },
        force: {
          repulsion: 280,
          gravity: 0.08,
          edgeLength: [75, 175],
          layoutAnimation: true,
        },
        circular: {
          rotateLabel: true,
        },
        edgeSymbol: ['none', 'arrow'],
        edgeSymbolSize: [0, 6],
      },
    ],
  }

  chartInstance.setOption(option, true)
}

const setCategory = (cat: WikiCategory | 'ALL') => {
  selectedCategory.value = cat
  void loadGraph()
}

const selectNodeById = (id: string) => {
  selectedNodeId.value = id
}

const discussSelectedInPi = () => {
  if (!selectedGraphNode.value) return
  if (selectedGraphNode.value.kind === 'THREAD_PAGE') {
    deliveryStore.pinThreadToPi({
      threadId: threadRawId(selectedGraphNode.value.id),
      title: selectedGraphNode.value.title,
      promptDraft: `请结合关系网络，剖析线索「${selectedGraphNode.value.title}」与相连词条的冲突演化：`,
    })
  } else {
    if (!piStore.pinnedWikiIds.includes(selectedGraphNode.value.id)) {
      piStore.pinnedWikiIds = [...piStore.pinnedWikiIds, selectedGraphNode.value.id]
    }
    piStore.setInputDraft(
      `请围绕关系网络中的词条【${cleanEntityTitle(selectedGraphNode.value.title)}】，分析截至第 ${props.boundaryChapterOrder ?? '最新'} 章的互动关系与伏笔隐患：`
    )
  }
  piStore.openDock()
}

const loadGraph = async () => {
  if (!props.projectId || !props.branchId) return
  loading.value = true
  try {
    const res = await narrativeOsClient.getWikiRelationGraph({
      projectId: props.projectId,
      branchId: props.branchId,
      ...(selectedCategory.value !== 'ALL' ? { category: selectedCategory.value } : {}),
      includeDraftOverlay: props.includeDraftOverlay ?? true,
      ...(props.boundaryChapterOrder !== undefined ? { chapterOrderMax: props.boundaryChapterOrder } : {}),
      includeBoundaryState: props.includeBoundaryState ?? true,
    })
    graphData.value = res
    if (selectedNodeId.value && !res.nodes.some((n) => n.id === selectedNodeId.value)) {
      selectedNodeId.value = null
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '加载结构关系网络失败')
  } finally {
    loading.value = false
    await nextTick()
    renderChart()
  }
}

watch(
  [
    () => props.projectId,
    () => props.branchId,
    () => props.boundaryChapterOrder,
    () => props.includeDraftOverlay,
    () => props.includeBoundaryState,
  ],
  () => {
    void loadGraph()
  }
)

watch([visibleNodes, layoutMode, selectedNodeId, showCoOccurrence], async () => {
  await nextTick()
  renderChart()
})

onMounted(() => {
  void loadGraph()
  if (chartRef.value) {
    resizeObserver = new ResizeObserver(() => {
      chartInstance?.resize()
    })
    resizeObserver.observe(chartRef.value)
  }
  themeObserver = new MutationObserver(() => renderChart())
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  themeObserver?.disconnect()
  chartInstance?.dispose()
  chartInstance = null
})
</script>

<style scoped>
.wiki-graph-shell {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.graph-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}

.filter-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.filter-pill {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 12px;
  cursor: pointer;
}

.filter-pill.active {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border-color: var(--nos-accent-border);
  font-weight: 600;
}

.toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.node-search-input {
  width: 140px;
  font-size: 12px;
  padding: 5px 9px;
}

.layout-switch {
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
  padding: 4px 8px;
  border-radius: calc(var(--nos-radius-sm) - 2px);
  cursor: pointer;
}

.seg-btn.active {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-weight: 600;
}

.overlay-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--nos-text-secondary);
  cursor: pointer;
}

.graph-stats-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  padding: 8px 14px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.legend-inline {
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-style: normal;
}

.legend-inline em {
  font-style: normal;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
}
.dot-char { background: #2563eb; }
.dot-loc { background: #7c3aed; }
.dot-rule { background: #059669; }
.dot-secret { background: #dc2626; }
.dot-thread { background: #d97706; }

.graph-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 330px;
  gap: 14px;
  min-height: 540px;
}

.inspector-edges-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.add-relation-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  margin-bottom: 8px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
}

.rel-select,
.rel-input {
  font-size: 12px;
  padding: 4px 8px;
}

.polarity-friendly {
  color: #059669 !important;
  background: rgba(5, 150, 105, 0.1) !important;
}

.polarity-hostile {
  color: #dc2626 !important;
  background: rgba(220, 38, 38, 0.1) !important;
}

.polarity-neutral {
  color: #2563eb !important;
  background: rgba(37, 99, 235, 0.1) !important;
}

@media (max-width: 1060px) {
  .graph-workspace {
    grid-template-columns: 1fr;
  }
}

.graph-canvas-wrap {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  min-height: 540px;
  position: relative;
  overflow: hidden;
}

.wiki-echarts-canvas {
  width: 100%;
  height: 540px;
}

.graph-loading,
.graph-empty {
  height: 100%;
  min-height: 540px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
  color: var(--nos-text-secondary);
  font-size: 13px;
}

.graph-inspector {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 16px;
}

.inspector-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 10px;
  color: var(--nos-text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.inspector-empty i {
  font-size: 28px;
  color: var(--nos-accent);
  opacity: 0.7;
}

.inspector-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}

.kind-pill,
.tier-pill,
.status-pill {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
}

.kind-pill {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.tier-pill {
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
}

.status-pill.life-alive {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.status-pill.life-injured {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

.status-pill.life-dead,
.status-pill.life-missing {
  background: rgba(107, 114, 128, 0.18);
  color: #4b5563;
}

.inspector-detail h3 {
  margin: 0 0 8px;
  font-size: 17px;
  color: var(--nos-text-primary);
}

.node-summary {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--nos-text-secondary);
}

.node-metrics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--nos-text-secondary);
  padding: 10px;
  background: var(--nos-surface-2);
  border-radius: var(--nos-radius-sm);
  margin-bottom: 12px;
}

.inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}

.inspector-edges h4 {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--nos-text-primary);
}

.muted-note {
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.edge-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 250px;
  overflow-y: auto;
}

.edge-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 5px 8px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
}

.edge-kind {
  font-size: 11px;
  color: var(--nos-text-secondary);
  flex-shrink: 0;
}

.peer-btn {
  border: none;
  background: transparent;
  color: var(--nos-accent);
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  padding: 0;
  flex: 1;
}

.peer-btn:hover {
  text-decoration: underline;
}

.edge-weight {
  font-size: 11px;
  color: var(--nos-text-secondary);
}
</style>
