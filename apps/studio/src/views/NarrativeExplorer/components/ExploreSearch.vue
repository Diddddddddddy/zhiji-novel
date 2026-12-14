<template>
  <div class="explore-search">
    <div class="search-header">
      <form class="search-form" @submit.prevent="runSearch">
        <div class="input-row">
          <input
            v-model="query"
            class="ink-input search-input"
            type="text"
            placeholder="搜索正典、大纲、设定与实体... 例如：林渊在哪一章获得了青龙剑？"
            :disabled="loading"
          />
          <select v-model="profile" class="ink-select profile-select" :disabled="loading">
            <option value="WRITER">Writer 视角</option>
            <option value="ARCHITECT">Architect 视角</option>
            <option value="CRITIC">Critic 视角</option>
          </select>
          <button type="submit" class="ink-btn ink-btn-primary" :disabled="loading || !query.trim()">
            {{ loading ? '检索中...' : '深度检索' }}
          </button>
        </div>

        <div class="filter-row">
          <span class="filter-label">命名空间过滤:</span>
          <button
            v-for="ns in availableNamespaces"
            :key="ns"
            type="button"
            class="ns-tag"
            :class="{ active: selectedNamespaces.includes(ns) }"
            @click="toggleNamespace(ns)"
          >
            {{ ns }}
          </button>
          <span class="detail-mode-label">详情模式:</span>
          <select v-model="detailMode" class="ink-select detail-mode-select">
            <option value="FULL">完整 (Full)</option>
            <option value="COMPACT">摘要 (Compact)</option>
            <option value="POINTER">指针 (Pointer)</option>
          </select>
        </div>
      </form>
    </div>

    <div v-if="result?.warnings && result.warnings.length > 0" class="warning-banner">
      <div v-for="(warn, i) in result.warnings" :key="i" class="warning-item">
        <i class="fa-solid fa-triangle-exclamation"></i> {{ warn }}
      </div>
    </div>

    <div v-if="result" class="search-stats-bar">
      <span>匹配 <strong>{{ filteredItems.length }}</strong> 项</span>
      <span v-if="result.isTruncated" class="truncated-badge">已截断至上限</span>
      <span v-if="result.graphExpansion" class="expansion-info">
        图谱扩展发现: {{ result.graphExpansion.totalNodes }} 节点 / {{ result.graphExpansion.totalEdges }} 关系
      </span>
      <span v-if="result.revisionsUsed" class="revisions-info">
        版本: C:{{ result.revisionsUsed.canonRevisionId ? result.revisionsUsed.canonRevisionId.slice(0, 8) : 'none' }} | D:{{ result.revisionsUsed.designRevisionId ? result.revisionsUsed.designRevisionId.slice(0, 8) : 'none' }} | P:{{ result.revisionsUsed.planRevisionId ? result.revisionsUsed.planRevisionId.slice(0, 8) : 'none' }}
      </span>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在通过 Search + Graph 管道检索并过滤叙事上下文...</p>
    </div>

    <div v-else-if="result && filteredItems.length === 0" class="empty-state">
      <p>未找到匹配项。尝试调整查询关键词或切换命名空间/视角。</p>
    </div>

    <div v-else-if="result" class="results-list">
      <article
        v-for="item in filteredItems"
        :key="item.id"
        class="result-card"
        @click="handleSelect(item)"
      >
        <div class="card-header">
          <span class="ns-badge" :class="item.sourceNamespace.toLowerCase()">{{ item.sourceNamespace }}</span>
          <h3 class="item-title">{{ item.summary }}</h3>
          <span class="tier-badge" :class="item.tier.toLowerCase()">{{ item.tier }}</span>
        </div>

        <p class="item-detail">{{ item.detail ?? item.summary }}</p>

        <div class="card-meta">
          <div v-if="item.evidenceAnchorId" class="meta-item evidence-pointer">
            <span class="meta-label">证据指针:</span>
            <code>Anchor: {{ item.evidenceAnchorId }}</code>
            <span v-if="getEvidenceQuote(item.evidenceAnchorId)" class="quote-snippet">
              "{{ getEvidenceQuote(item.evidenceAnchorId) }}"
            </span>
          </div>

          <div v-if="item.isSecretConstraint" class="meta-item secret-note">
            <span class="meta-label">绝密约束:</span>
            <span>仅限作者/规划层可见</span>
          </div>
        </div>

        <div class="card-actions">
          <button type="button" class="ink-btn-text" @click.stop="bindToPi(item)">
            绑定到 Pi Workbench
          </button>
        </div>
      </article>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { NarrativeExploreResult } from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
  boundaryChapterId?: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const query = ref('')
const profile = ref<'WRITER' | 'ARCHITECT' | 'CRITIC'>('WRITER')
const detailMode = ref<'FULL' | 'COMPACT' | 'POINTER'>('FULL')
const availableNamespaces = ['CANON', 'PLAN', 'DESIGN', 'ENTITY']
const selectedNamespaces = ref<string[]>(['CANON', 'PLAN', 'DESIGN', 'ENTITY'])

const loading = ref(false)
const result = ref<NarrativeExploreResult | null>(null)

const toggleNamespace = (ns: string) => {
  const idx = selectedNamespaces.value.indexOf(ns)
  if (idx >= 0) {
    if (selectedNamespaces.value.length > 1) {
      selectedNamespaces.value.splice(idx, 1)
    }
  } else {
    selectedNamespaces.value.push(ns)
  }
}

const filteredItems = computed(() => {
  if (!result.value?.matchingItems) return []
  return result.value.matchingItems.filter((item) =>
    selectedNamespaces.value.includes(item.sourceNamespace)
  )
})

const getEvidenceQuote = (anchorId?: string): string | null => {
  if (!anchorId || !result.value?.evidencePointers) return null
  const ptr = result.value.evidencePointers.find((p) => p.anchorId === anchorId)
  return ptr?.quotedText ?? null
}

const runSearch = async () => {
  if (!query.value.trim() || !props.projectId) return
  loading.value = true
  try {
    const res = await narrativeOsClient.exploreNarrative({
      projectId: props.projectId,
      branchId: props.branchId,
      query: query.value.trim(),
      boundaryChapterId: props.boundaryChapterId ?? '1',
      profile: profile.value,
      detailMode: detailMode.value
    })
    result.value = res
  } catch (err) {
    console.error('Narrative explore failed:', err)
  } finally {
    loading.value = false
  }
}

const handleSelect = (item: any) => {
  workingContextStore.setFocusedObject(item.sourceNamespace, item.id)
  emit('selectObject', item.sourceNamespace, item.id)
}

const bindToPi = (item: any) => {
  workingContextStore.setFocusedObject(item.sourceNamespace, item.id)
}
</script>

<style scoped>
.explore-search {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.search-header {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 16px;
}

.search-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.input-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.search-input {
  flex: 1 1 260px;
  min-width: 0;
  width: auto;
  padding: 8px 12px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
}

.profile-select,
.detail-mode-select {
  flex: 0 0 auto;
  width: auto;
  min-width: 132px;
  padding: 8px 28px 8px 12px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
}

.input-row .ink-btn {
  flex-shrink: 0;
  white-space: nowrap;
}

.filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.filter-label, .detail-mode-label {
  font-size: 13px;
  color: var(--ink-muted, #64748b);
}

.ns-tag {
  border: 1px solid var(--ui-border, #cbd5e1);
  background: var(--bg-tag, #f1f5f9);
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  color: var(--ink-muted, #475569);
  transition: all 0.15s ease;
}

.ns-tag.active {
  background: var(--btn-primary-bg);
  color: var(--btn-primary-color);
  border-color: var(--btn-primary-bg);
}

.warning-banner {
  background: var(--state-warning-surface);
  border: 1px solid #f59e0b;
  border-radius: 6px;
  padding: 10px 14px;
  color: var(--state-warning-on);
  font-size: 13px;
}

.search-stats-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 13px;
  color: var(--ink-muted, #64748b);
  padding: 4px 8px;
  border-bottom: 1px solid var(--ui-border, #e2e8f0);
}

.truncated-badge {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
}

.expansion-info, .revisions-info {
  font-family: monospace;
  font-size: 12px;
}

.loading-state, .empty-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.results-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.result-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 14px 16px;
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.result-card:hover {
  border-color: var(--primary-accent, #3b82f6);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.05);
}

.card-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.ns-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 4px;
  text-transform: uppercase;
}

.ns-badge.canon { background: var(--nos-accent-bg); color: var(--nos-accent); }
.ns-badge.plan { background: var(--nos-accent-bg); color: var(--nos-accent); }
.ns-badge.design { background: var(--state-warning-surface); color: var(--state-warning-on); }
.ns-badge.entity { background: var(--state-success-surface); color: var(--state-success-on); }

.item-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
  flex: 1;
}

.tier-badge {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
}
.tier-badge.direct_search { background: var(--nos-surface-2); color: var(--nos-text-secondary); }
.tier-badge.graph_expansion { background: var(--nos-ns-knowledge-bg); color: var(--nos-ns-knowledge); }

.item-detail {
  font-size: 13px;
  line-height: 1.5;
  color: var(--ink-main, #334155);
  margin: 0 0 10px 0;
}

.card-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-muted, #64748b);
  border-top: 1px dashed var(--ui-border, #e2e8f0);
  padding-top: 8px;
}

.meta-item {
  display: flex;
  align-items: center;
  gap: 6px;
}

.meta-label {
  font-weight: 500;
  color: var(--ink-muted, #475569);
}

.quote-snippet {
  font-style: italic;
  color: var(--ink-main, #1e293b);
  background: var(--nos-surface-2);
  padding: 2px 6px;
  border-radius: 4px;
}

.related-tag {
  background: var(--nos-surface-2);
  padding: 1px 6px;
  border-radius: 4px;
  font-family: monospace;
  font-size: 11px;
}

.card-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}

.ink-btn-text {
  background: transparent;
  border: none;
  color: var(--primary-accent, #3b82f6);
  font-size: 12px;
  cursor: pointer;
  padding: 4px 8px;
}

.ink-btn-text:hover {
  text-decoration: underline;
}
</style>
