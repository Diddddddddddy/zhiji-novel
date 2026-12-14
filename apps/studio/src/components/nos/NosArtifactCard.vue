<script setup lang="ts">
import { computed, ref } from 'vue'
import type { NarrativeArtifact, ArtifactWorkbenchState } from '@narrative-os/studio/http'
import NosNamespaceBadge from './NosNamespaceBadge.vue'
import NosProposalDiff from './NosProposalDiff.vue'

const props = defineProps<{
  artifact: NarrativeArtifact
  currentWorkingVersion?: number
  applying?: boolean
  feedback?: string
}>()

const emit = defineEmits<{
  (e: 'apply', artifact: NarrativeArtifact, selectedChanges?: Record<string, boolean>): void
  (e: 'dismiss', artifact: NarrativeArtifact): void
  (e: 'discuss', artifact: NarrativeArtifact): void
}>()

const expanded = ref(true)
const selectedChanges = ref<Record<string, boolean>>({})
const toggle = () => {
  expanded.value = !expanded.value
}

const isStale = computed(() => {
  if (props.artifact.state === 'STALE') return true
  if (
    props.artifact.baseWorkingVersion !== undefined &&
    props.currentWorkingVersion !== undefined &&
    props.currentWorkingVersion > props.artifact.baseWorkingVersion
  ) {
    return true
  }
  return false
})

const kindLabelMap: Record<string, string> = {
  DESIGN_PROPOSAL: '设定草稿',
  RESEARCH_ARTIFACT: '资料摘录',
  PLAN_PROPOSAL: '大纲建议',
  WORKING_DRAFT_CANDIDATE: '正文草稿',
  REVISION_PROPOSAL: '修改建议',
  REVIEW_FINDING: '发现的问题',
}

const stateLabelMap: Record<string, string> = {
  OPEN: '待确认',
  APPLIED: '已采纳',
  STALE: '正文已变动',
  DISMISSED: '已放弃',
  FAILED: '采纳未完成',
}

const displayKindLabel = computed(() => kindLabelMap[props.artifact.kind] ?? '建议修改')
const displayStateLabel = computed(() => stateLabelMap[props.artifact.state] ?? props.artifact.state)

const namespaceForKind = computed(() => {
  switch (props.artifact.kind) {
    case 'DESIGN_PROPOSAL':
    case 'RESEARCH_ARTIFACT':
      return 'design'
    case 'PLAN_PROPOSAL':
      return 'plan'
    case 'WORKING_DRAFT_CANDIDATE':
    case 'REVISION_PROPOSAL':
      return 'source'
    case 'REVIEW_FINDING':
      return 'evidence'
    default:
      return 'workspace'
  }
})

const payloadSummary = computed(() => {
  const p = props.artifact.payload ?? {}
  if (typeof p.content === 'string') return p.content.slice(0, 140) + (p.content.length > 140 ? '…' : '')
  if (typeof p.draft === 'string') return p.draft.slice(0, 140) + (p.draft.length > 140 ? '…' : '')
  if (typeof p.text === 'string') return p.text.slice(0, 140) + (p.text.length > 140 ? '…' : '')
  if (typeof p.summary === 'string') return p.summary.slice(0, 140) + (p.summary.length > 140 ? '…' : '')
  const cs = (p.changeSet && typeof p.changeSet === 'object' ? p.changeSet : p) as Record<string, unknown>
  if (props.artifact.kind === 'DESIGN_PROPOSAL') {
    const parts: string[] = []
    if (Array.isArray(cs.added) && cs.added.length) parts.push(`新增 ${cs.added.length} 项设定`)
    if (Array.isArray(cs.updated) && cs.updated.length) parts.push(`更新 ${cs.updated.length} 项设定`)
    if (Array.isArray(cs.removed) && cs.removed.length) parts.push(`移除 ${cs.removed.length} 项设定`)
    return parts.length ? parts.join(' · ') : '结构化世界观设定提案，点击展开审阅明细'
  }
  if (props.artifact.kind === 'PLAN_PROPOSAL') {
    const parts: string[] = []
    if (cs.bookContract) parts.push('全书契约')
    if (Array.isArray(cs.addedVolumes) && cs.addedVolumes.length) parts.push(`新增 ${cs.addedVolumes.length} 卷`)
    if (Array.isArray(cs.addedArcs) && cs.addedArcs.length) parts.push(`新增 ${cs.addedArcs.length} 条故事线`)
    if (Array.isArray(cs.addedPlotNodes) && cs.addedPlotNodes.length) parts.push(`新增 ${cs.addedPlotNodes.length} 个节点`)
    if (Array.isArray(cs.addedChapterContracts) && cs.addedChapterContracts.length) parts.push(`新增 ${cs.addedChapterContracts.length} 章契约`)
    return parts.length ? parts.join(' · ') : '大纲与规划提案，点击展开审阅明细'
  }
  if (Array.isArray(p.edits) && p.edits.length) {
    return `包含 ${p.edits.length} 处正文修改建议，点击展开审阅明细`
  }
  return '结构化领域提案，点击展开查看变更明细'
})
</script>

<template>
  <div class="nos-artifact-card" :data-artifact-id="artifact.artifactId" :class="[artifact.state.toLowerCase(), { stale: isStale }]">
    <div class="card-header">
      <div class="header-left">
        <NosNamespaceBadge :namespace="namespaceForKind" :label="displayKindLabel" />
        <span class="artifact-title">{{ artifact.title }}</span>
      </div>
      <div class="header-right">
        <span class="state-badge" :class="artifact.state.toLowerCase()">
          {{ displayStateLabel }}
        </span>
      </div>
    </div>

    <div v-if="isStale" class="stale-alert">
      <i class="fa-solid fa-triangle-exclamation"></i>
      <span>正文已有新修改，直接覆盖可能会冲掉刚写的内容，建议对照后手动选用。</span>
    </div>
    <div v-if="feedback" class="stale-alert" role="alert">{{ feedback }}</div>

    <div class="card-preview" @click="toggle">
      <div class="preview-text">{{ payloadSummary }}</div>
      <div class="expand-btn">
        <i class="fa-solid" :class="expanded ? 'fa-chevron-up' : 'fa-chevron-down'"></i>
      </div>
    </div>

    <div v-if="expanded" class="card-full-payload">
      <NosProposalDiff
        :kind="artifact.kind"
        :payload="artifact.payload"
        v-model="selectedChanges"
      />
    </div>

    <div class="card-actions">
      <div class="authority-notice">
        <i class="fa-solid fa-shield-halved"></i> 先写入草稿，定稿前可随时撤回
      </div>

      <div class="action-buttons">
        <button
          type="button"
          class="btn-discuss"
          title="与 AI 助手继续调整这条建议"
          @click="emit('discuss', artifact)"
        >
          <i class="fa-solid fa-comments"></i> 继续调整
        </button>

        <button
          v-if="artifact.state === 'OPEN' || artifact.state === 'STALE'"
          type="button"
          class="btn-dismiss"
          @click="emit('dismiss', artifact)"
        >
          放弃
        </button>

        <button
          v-if="artifact.state === 'OPEN' || artifact.state === 'FAILED'"
          type="button"
          class="btn-apply"
          :disabled="isStale || applying"
          @click="emit('apply', artifact, selectedChanges)"
        >
          <i v-if="applying" class="fa-solid fa-spinner fa-spin"></i>
          <span v-else>{{ artifact.state === 'FAILED' ? '重试采纳' : '一键采纳' }}</span>
        </button>

        <span v-else-if="artifact.state === 'APPLIED'" class="applied-text">
          <i class="fa-solid fa-check"></i> 已采纳
        </span>

        <span v-else-if="artifact.state === 'DISMISSED'" class="dismissed-text">
          已放弃
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.nos-artifact-card {
  margin: 8px 0;
  border-radius: var(--nos-radius-md);
  background-color: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  overflow: hidden;
  box-shadow: var(--nos-shadow-xs);

  &.stale {
    border-color: var(--state-warning-border);
  }
  &.applied {
    border-color: var(--state-success-border);
  }
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  background-color: var(--nos-surface-2);
  border-bottom: 1px solid var(--nos-border);
}

.header-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.artifact-title {
  font-weight: 600;
  font-size: 12px;
  color: var(--nos-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.version-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--nos-radius-xs);
  background-color: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
}

.state-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: var(--nos-radius-xs);

  &.open {
    color: var(--nos-accent);
    background: var(--nos-accent-bg);
  }
  &.applied {
    color: var(--state-success-on);
    background: var(--state-success-surface);
  }
  &.stale {
    color: var(--state-warning-on);
    background: var(--state-warning-surface);
  }
  &.dismissed {
    color: var(--nos-text-muted);
    background: var(--nos-surface-3);
  }
}

.stale-alert {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  background-color: var(--state-warning-surface);
  border-bottom: 1px solid var(--state-warning-border);
  color: var(--state-warning-on);
  font-size: 11px;
  line-height: 1.4;
}

.card-preview {
  padding: 8px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  background-color: var(--nos-surface-1);
  transition: background-color 0.14s ease;

  &:hover {
    background-color: var(--nos-surface-2);
  }
}

.preview-text {
  font-size: 12px;
  color: var(--nos-text-secondary);
  line-height: 1.45;
  word-break: break-word;
}

.expand-btn {
  padding-left: 6px;
  color: var(--nos-text-muted);
  font-size: 11px;
  flex-shrink: 0;
}

.card-full-payload {
  padding: 10px;
  border-top: 1px solid var(--nos-border);
  background-color: var(--nos-surface-1);
}

.card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-top: 1px solid var(--nos-border);
  background-color: var(--nos-surface-2);
}

.authority-notice {
  font-size: 10px;
  color: var(--nos-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.action-buttons {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.btn-discuss {
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 500;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  color: var(--nos-accent);
  border-radius: var(--nos-radius-xs);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: all 0.14s ease;

  &:hover {
    background-color: var(--nos-accent-bg);
    border-color: var(--nos-accent-border);
  }
}

.btn-dismiss {
  padding: 4px 8px;
  font-size: 11px;
  background: transparent;
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
  border-radius: var(--nos-radius-xs);
  cursor: pointer;
  transition: all 0.14s ease;

  &:hover {
    background-color: var(--nos-surface-3);
    color: var(--nos-text-primary);
  }
}

.btn-apply {
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 600;
  background: var(--btn-primary-bg);
  border: 1px solid var(--btn-primary-bg);
  color: var(--btn-primary-color);
  border-radius: var(--nos-radius-xs);
  cursor: pointer;
  transition: all 0.14s ease;

  &:hover:not(:disabled) {
    background: var(--btn-primary-hover-bg);
    border-color: var(--btn-primary-hover-bg);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}

.applied-text {
  font-size: 11px;
  font-weight: 600;
  color: var(--nos-success);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dismissed-text {
  font-size: 11px;
  color: var(--nos-text-muted);
}
</style>
