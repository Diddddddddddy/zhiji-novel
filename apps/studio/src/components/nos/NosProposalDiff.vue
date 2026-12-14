<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  kind: string
  payload: Record<string, any>
  modelValue?: Record<string, boolean>
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: Record<string, boolean>): void
}>()

// Extract ChangeSet from payload (supports payload.changeSet or direct changeSet)
const changeSet = computed(() => {
  if (props.payload?.changeSet && typeof props.payload.changeSet === 'object') {
    return props.payload.changeSet
  }
  return props.payload ?? {}
})

const planOperations = computed(() => {
  if (props.kind !== 'PLAN_PROPOSAL') return []
  const cs = changeSet.value
  const operations: Array<{ key: string; label: string; detail: string }> = []
  if (cs.bookContract) operations.push({ key: 'bookContract', label: '全书核心规划', detail: JSON.stringify(cs.bookContract) })
  const labels: Record<string, string> = {
    addedVolumes: '新增分卷', updatedVolumes: '更新分卷', removedVolumeIds: '移除分卷',
    addedArcs: '新增故事线', updatedArcs: '更新故事线', removedArcIds: '移除故事线',
    addedPlotNodes: '新增情节点', updatedPlotNodes: '更新情节点', removedPlotNodeIds: '移除情节点',
    addedChapterContracts: '新增章节契约', updatedChapterContracts: '更新章节契约', removedChapterContractIds: '移除章节契约'
  }
  for (const [field, label] of Object.entries(labels)) {
    for (const item of Array.isArray(cs[field]) ? cs[field] : []) {
      const id = String(item?.id ?? item)
      operations.push({ key: `${field}:${id}`, label, detail: String(item?.title ?? item?.name ?? item?.chapterGoal ?? id) })
    }
  }
  if (cs.maturity) operations.push({ key: 'maturity', label: '成熟度', detail: String(cs.maturity) })
  return operations
})

const manuscriptOperations = computed(() => {
  if (props.kind !== 'WORKING_DRAFT_CANDIDATE' && props.kind !== 'REVISION_PROPOSAL') return []
  const result: Array<{ key: string; label: string; detail: string }> = []
  if (typeof props.payload.content === 'string') result.push({ key: 'content', label: '整章候选', detail: props.payload.content.slice(0, 160) })
  for (const [index, edit] of (Array.isArray(props.payload.edits) ? props.payload.edits : []).entries()) {
    result.push({ key: `edit:${edit.id ?? index}`, label: edit.kind === 'REPLACE_WHOLE' ? '整章替换' : '局部修改', detail: String(edit.replacement ?? edit.content ?? edit.text ?? '').slice(0, 160) })
  }
  return result
})

// Selection map for selective apply
const selectedItems = ref<Record<string, boolean>>({})

// Initialize selection map with all items selected by default
const initSelection = () => {
  const map: Record<string, boolean> = {}
  const cs = changeSet.value

  if (props.kind === 'DESIGN_PROPOSAL') {
    cs.added?.forEach((item: any) => {
      map[`added:${item.id || item.name}`] = true
    })
    cs.updated?.forEach((item: any) => {
      map[`updated:${item.id || item.name}`] = true
    })
    cs.removed?.forEach((id: string) => {
      map[`removed:${id}`] = true
    })
  } else if (props.kind === 'PLAN_PROPOSAL') {
    for (const operation of planOperations.value) map[operation.key] = true
  } else if (props.kind === 'WORKING_DRAFT_CANDIDATE' || props.kind === 'REVISION_PROPOSAL') {
    for (const operation of manuscriptOperations.value) map[operation.key] = true
  }

  selectedItems.value = map
  emit('update:modelValue', map)
}

watch(
  () => props.payload,
  () => initSelection(),
  { immediate: true, deep: true }
)

const toggleItem = (key: string) => {
  selectedItems.value[key] = !selectedItems.value[key]
  emit('update:modelValue', { ...selectedItems.value })
}

const selectAll = () => {
  const updated: Record<string, boolean> = {}
  for (const k of Object.keys(selectedItems.value)) {
    updated[k] = true
  }
  selectedItems.value = updated
  emit('update:modelValue', updated)
}

const deselectAll = () => {
  const updated: Record<string, boolean> = {}
  for (const k of Object.keys(selectedItems.value)) {
    updated[k] = false
  }
  selectedItems.value = updated
  emit('update:modelValue', updated)
}

const selectedCount = computed(() => {
  return Object.values(selectedItems.value).filter(Boolean).length
})

const totalCount = computed(() => {
  return Object.keys(selectedItems.value).length
})
</script>

<template>
  <div class="nos-proposal-diff">
    <!-- 顶部选择控制栏 -->
    <div v-if="totalCount > 1" class="diff-selection-toolbar">
      <span class="selection-summary">已勾选 {{ selectedCount }} / {{ totalCount }} 项修改</span>
      <div class="selection-actions">
        <button type="button" class="btn-text-action" @click="selectAll">全选</button>
        <span class="divider">|</span>
        <button type="button" class="btn-text-action" @click="deselectAll">取消全选</button>
      </div>
    </div>

    <!-- 1. DESIGN_PROPOSAL 领域差异呈现 -->
    <div v-if="kind === 'DESIGN_PROPOSAL'" class="design-diff-container">
      <!-- 新增设定条目 -->
      <div v-if="changeSet.added && changeSet.added.length > 0" class="diff-group group-added">
        <div class="group-header">
          <i class="fa-solid fa-plus-circle text-success"></i>
          <span class="group-title">新增设定工件 ({{ changeSet.added.length }})</span>
        </div>
        <div class="diff-items-list">
          <div
            v-for="item in changeSet.added"
            :key="item.id || item.name"
            class="diff-item-row"
            :class="{ active: selectedItems[`added:${item.id || item.name}`] }"
            @click="toggleItem(`added:${item.id || item.name}`)"
          >
            <input
              type="checkbox"
              :checked="!!selectedItems[`added:${item.id || item.name}`]"
              class="diff-checkbox"
              @click.stop="toggleItem(`added:${item.id || item.name}`)"
            />
            <div class="item-domain-badge font-mono">{{ item.domain || 'ARTIFACT' }}</div>
            <div class="item-body">
              <div class="item-title-row">
                <span class="item-name">{{ item.name }}</span>
                <span v-if="item.secretMetadata?.isSecret" class="secret-pill">
                  <i class="fa-solid fa-user-secret"></i> 秘密
                </span>
              </div>
              <div v-if="item.naturalLanguageDesc" class="item-desc">
                {{ item.naturalLanguageDesc }}
              </div>
              <div v-if="item.constraints && item.constraints.length > 0" class="item-constraints">
                <span v-for="c in item.constraints" :key="c.id" class="constraint-chip" :class="c.severity?.toLowerCase()">
                  {{ c.description }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 更新设定条目 -->
      <div v-if="changeSet.updated && changeSet.updated.length > 0" class="diff-group group-updated">
        <div class="group-header">
          <i class="fa-solid fa-pen text-warning"></i>
          <span class="group-title">更新设定工件 ({{ changeSet.updated.length }})</span>
        </div>
        <div class="diff-items-list">
          <div
            v-for="item in changeSet.updated"
            :key="item.id || item.name"
            class="diff-item-row"
            :class="{ active: selectedItems[`updated:${item.id || item.name}`] }"
            @click="toggleItem(`updated:${item.id || item.name}`)"
          >
            <input
              type="checkbox"
              :checked="!!selectedItems[`updated:${item.id || item.name}`]"
              class="diff-checkbox"
              @click.stop="toggleItem(`updated:${item.id || item.name}`)"
            />
            <div class="item-domain-badge font-mono">{{ item.domain || 'ARTIFACT' }}</div>
            <div class="item-body">
              <div class="item-title-row">
                <span class="item-name">{{ item.name || item.id }}</span>
              </div>
              <div v-if="item.naturalLanguageDesc" class="item-desc">
                {{ item.naturalLanguageDesc }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 移除设定条目 -->
      <div v-if="changeSet.removed && changeSet.removed.length > 0" class="diff-group group-removed">
        <div class="group-header">
          <i class="fa-solid fa-trash-can text-danger"></i>
          <span class="group-title">移除设定工件 ({{ changeSet.removed.length }})</span>
        </div>
        <div class="diff-items-list">
          <div
            v-for="id in changeSet.removed"
            :key="id"
            class="diff-item-row"
            :class="{ active: selectedItems[`removed:${id}`] }"
            @click="toggleItem(`removed:${id}`)"
          >
            <input
              type="checkbox"
              :checked="!!selectedItems[`removed:${id}`]"
              class="diff-checkbox"
              @click.stop="toggleItem(`removed:${id}`)"
            />
            <span class="removed-id font-mono">{{ id }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Every selectable Plan operation uses the Runtime's exact selection key. -->
    <div v-else-if="kind === 'PLAN_PROPOSAL'" class="plan-diff-container">
      <div v-for="operation in planOperations" :key="operation.key" class="diff-item-row"
        :class="{ active: selectedItems[operation.key] }" @click="toggleItem(operation.key)">
        <input type="checkbox" class="diff-checkbox" :checked="!!selectedItems[operation.key]"
          @click.stop="toggleItem(operation.key)" />
        <div class="item-body">
          <span class="item-name">{{ operation.label }}</span>
          <div class="item-desc">{{ operation.detail }}</div>
        </div>
      </div>
    </div>

    <div v-else-if="kind === 'WORKING_DRAFT_CANDIDATE' || kind === 'REVISION_PROPOSAL'" class="diff-items-list">
      <div v-for="operation in manuscriptOperations" :key="operation.key" class="diff-item-row"
        :class="{ active: selectedItems[operation.key] }" @click="toggleItem(operation.key)">
        <input type="checkbox" class="diff-checkbox" :checked="!!selectedItems[operation.key]"
          @click.stop="toggleItem(operation.key)" />
        <div class="item-body">
          <span class="item-name">{{ operation.label }}</span>
          <div class="item-desc">{{ operation.detail }}</div>
        </div>
      </div>
    </div>

    <!-- 3. 兜底格式化展示 (避免纯 JSON) -->
    <div v-else class="generic-diff-container">
      <div v-for="(val, key) in payload" :key="String(key)" class="generic-field-row">
        <span class="field-key font-mono">{{ key }}:</span>
        <span class="field-val">{{ typeof val === 'object' ? JSON.stringify(val) : String(val) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.nos-proposal-diff {
  display: flex;
  flex-direction: column;
  gap: var(--nos-space-2);
  padding: var(--nos-space-2);
  background-color: var(--nos-surface-1);
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
}

.diff-selection-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: var(--nos-space-2);
  border-bottom: 1px solid var(--nos-border);
  font-size: 11px;

  .selection-summary {
    color: var(--nos-text-muted);
  }

  .selection-actions {
    display: flex;
    align-items: center;
    gap: var(--nos-space-2);

    .btn-text-action {
      background: none;
      border: none;
      color: var(--nos-accent);
      cursor: pointer;
      font-size: 11px;
      padding: 0;
      &:hover {
        text-decoration: underline;
      }
    }

    .divider {
      color: var(--nos-border);
    }
  }
}

.diff-group {
  display: flex;
  flex-direction: column;
  gap: var(--nos-space-1);
  margin-top: var(--nos-space-1);

  .group-header {
    display: flex;
    align-items: center;
    gap: var(--nos-space-2);
    font-size: 12px;
    font-weight: 600;
    color: var(--nos-text-primary);
  }
}

.diff-items-list {
  display: flex;
  flex-direction: column;
  gap: var(--nos-space-1);
}

.diff-item-row {
  display: flex;
  align-items: flex-start;
  gap: var(--nos-space-2);
  padding: var(--nos-space-2);
  border-radius: var(--nos-radius-sm);
  background-color: var(--nos-surface-2);
  border: 1px solid transparent;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover {
    background-color: var(--nos-surface-3);
  }

  &.active {
    border-color: var(--nos-accent-border);
    background-color: var(--nos-accent-bg);
  }

  .diff-checkbox {
    margin-top: 3px;
    cursor: pointer;
    accent-color: var(--nos-accent);
  }

  .item-domain-badge {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 3px;
    background-color: var(--nos-surface-3);
    color: var(--nos-text-secondary);
  }

  .item-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;

    .item-title-row {
      display: flex;
      align-items: center;
      gap: var(--nos-space-2);

      .item-name {
        font-size: 12px;
        font-weight: 600;
        color: var(--nos-text-primary);
      }

      .secret-pill {
        font-size: 10px;
        color: var(--state-warning-on);
        background-color: var(--state-warning-surface);
        padding: 1px 5px;
        border-radius: 3px;
      }
    }

    .item-desc {
      font-size: 11px;
      color: var(--nos-text-secondary);
      line-height: 1.45;
    }

    .item-constraints {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 2px;

      .constraint-chip {
        font-size: 10px;
        padding: 1px 5px;
        border-radius: 3px;
        background-color: var(--nos-surface-3);
        color: var(--nos-text-secondary);

        &.hard {
          color: var(--state-danger-on);
          background-color: var(--state-danger-surface);
        }
      }
    }
  }
}

.plan-validation-banner {
  display: flex;
  align-items: center;
  gap: var(--nos-space-3);
  padding: 5px 8px;
  border-radius: var(--nos-radius-sm);
  background-color: var(--state-success-surface);
  border: 1px solid var(--state-success-border);
  font-size: 11px;
  color: var(--state-success-on);
}

.plan-field {
  display: flex;
  gap: var(--nos-space-2);
  font-size: 11px;
  .field-lbl {
    color: var(--nos-text-muted);
    min-width: 40px;
  }
  .field-val {
    color: var(--nos-text-primary);
  }
}

.badge-add {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 3px;
  background-color: var(--state-success-surface);
  color: var(--state-success-on);
}

.maturity-tag {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  background-color: var(--nos-accent-bg);
  color: var(--nos-accent);
}

.removed-id {
  font-size: 11px;
  color: var(--state-danger);
  text-decoration: line-through;
}

.generic-field-row {
  display: flex;
  gap: var(--nos-space-2);
  font-size: 11px;
  padding: 2px 0;
  .field-key {
    color: var(--nos-text-muted);
  }
  .field-val {
    color: var(--nos-text-primary);
  }
}
</style>
