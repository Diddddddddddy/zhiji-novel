<template>
  <div class="entity-identity-inspector">
    <div class="inspector-header">
      <div class="header-summary">
        <h2 class="section-title">实体身份与指称视察器 (Entity Identity)</h2>
        <p class="section-desc">
          视察实体的稳定标识 (UUID)、规范名称、别名别称、手稿指称 (Mentions)、未消歧的未决指称 (Unresolved Mentions)、秘密身份以及合并/分拆血缘链条。
        </p>
      </div>

      <div class="header-stats">
        <span class="stat-badge">注册实体: {{ entities.length }}</span>
        <span class="stat-badge warning">未决指称: {{ unresolvedMentions.length }}</span>
      </div>
    </div>

    <!-- Entity Picker & Search -->
    <div class="picker-bar">
      <input
        v-model="searchFilter"
        class="ink-input search-input"
        type="text"
        placeholder="快速过滤实体名称或别名..."
      />
      <select v-model="selectedEntityId" class="ink-select entity-select" @change="onSelectEntity">
        <option value="">-- 选择实体进行详细审查 --</option>
        <option v-for="ent in filteredEntities" :key="ent.id" :value="ent.id">
          {{ ent.displayName }} [{{ ent.type }}] ({{ ent.id.slice(0, 8) }})
        </option>
      </select>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在读取实体注册表与指称消歧数据...</p>
    </div>

    <div v-else-if="!selectedEntity && unresolvedMentions.length === 0" class="empty-state">
      <p>暂无实体数据，或请在上方选择一个实体开始审视。</p>
    </div>

    <div v-else class="inspector-layout">
      <!-- Left / Top: Active Entity Details -->
      <div v-if="selectedEntity" class="entity-details-card">
        <div class="details-top">
          <div class="name-group">
            <span class="type-badge">{{ selectedEntity.type }}</span>
            <h3 class="canonical-name">{{ selectedEntity.displayName }}</h3>
          </div>
          <code class="stable-id">ID: {{ selectedEntity.id }}</code>
        </div>

        <div class="attributes-grid">
          <div class="attr-item">
            <span class="attr-label">生命周期状态:</span>
            <span class="attr-val status-active">{{ selectedEntity.lifecycleState ?? 'ACTIVE' }}</span>
          </div>
          <div class="attr-item">
            <span class="attr-label">创建时间:</span>
            <span class="attr-val">{{ new Date(selectedEntity.createdAt).toLocaleString() }}</span>
          </div>
        </div>

        <!-- Aliases section -->
        <div class="section-group">
          <h4 class="sub-title">已知别名与别称 (Aliases)</h4>
          <div v-if="getAliases(selectedEntity).length === 0" class="no-data">暂无记录别名</div>
          <div v-else class="tags-wrap">
            <span v-for="alias in getAliases(selectedEntity)" :key="alias" class="alias-pill">
              🏷️ {{ alias }}
            </span>
          </div>
        </div>

        <!-- Secret Identities -->
        <div class="section-group">
          <h4 class="sub-title">秘密/伪装身份 (Secret Identities)</h4>
          <div v-if="getSecretIdentities(selectedEntity).length === 0" class="no-data">无双重或隐藏身份</div>
          <div v-else class="tags-wrap">
            <span v-for="sec in getSecretIdentities(selectedEntity)" :key="sec" class="secret-pill">
              🎭 {{ sec }}
            </span>
          </div>
        </div>

        <!-- Lineage History (Merge / Split) -->
        <div class="section-group">
          <h4 class="sub-title">演化与血缘历史 (Merge / Split Lineage)</h4>
          <div v-if="entityLineage.length === 0" class="no-data">该实体自创建以来保持单一身份，未经历合并或分拆</div>
          <div v-else class="lineage-list">
            <div v-for="event in entityLineage" :key="event.id ?? event.createdAt" class="lineage-event">
              <span class="event-kind">{{ event.kind }}</span>
              <span class="event-desc">{{ formatLineageEvent(event) }}</span>
            </div>
          </div>
        </div>

        <!-- Confirmed Mentions list -->
        <div class="section-group">
          <h4 class="sub-title">已确认绑定的手稿提及 (Confirmed Mentions) ({{ boundMentions.length }})</h4>
          <div v-if="boundMentions.length === 0" class="no-data">手稿中暂无绑定到此实体的 Mention 记录</div>
          <div v-else class="mentions-grid">
            <div
              v-for="m in boundMentions"
              :key="m.id"
              class="mention-chip confirmed"
              @click="selectMention(m)"
            >
              <span class="surface-text">“{{ m.text }}”</span>
              <span class="mention-ch">{{ m.chapterId }}</span>
            </div>
          </div>
        </div>

        <div class="card-footer">
          <button type="button" class="ink-btn ink-btn-primary" @click="bindEntityToPi">
            将此实体绑定到 Pi Workbench
          </button>
        </div>
      </div>

      <!-- Right / Bottom: Unresolved / Ambiguous Mentions -->
      <div class="unresolved-panel">
        <h3 class="panel-title">
          <span class="warning-icon">⚠️</span> 未决/歧义指称列表 (Unresolved Mentions)
          <span class="count">({{ unresolvedMentions.length }})</span>
        </h3>
        <p class="panel-desc">
          在手稿中被提及但尚未确定绑定到特定实体，需要作者或消歧流进行确认。
        </p>

        <div v-if="unresolvedMentions.length === 0" class="all-clean">
          <span>✨ 当前分支所有手稿指称均已成功消歧与绑定！</span>
        </div>

        <div v-else class="unresolved-list">
          <article
            v-for="m in unresolvedMentions"
            :key="m.id"
            class="unresolved-card"
            @click="selectMention(m)"
          >
            <div class="unresolved-top">
              <span class="unresolved-tag">未决指称</span>
              <span class="ch-badge">{{ m.chapterId }}</span>
            </div>
            <h4 class="surface-quote">“{{ m.text }}”</h4>
            <div class="unresolved-meta">
              <span>偏移: [{{ m.startOffset ?? 0 }}, {{ m.endOffset ?? 0 }}]</span>
              <button type="button" class="bind-pi-btn" @click.stop="selectMention(m)">
                聚焦至 Pi 进行消歧
              </button>
            </div>
          </article>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { Entity, Mention, EntityLineageEvent } from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
  initialEntityId?: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const loading = ref(false)
const searchFilter = ref('')
const selectedEntityId = ref(props.initialEntityId ?? '')
const entities = ref<Entity[]>([])
const entityLineage = ref<EntityLineageEvent[]>([])
const allMentions = ref<Mention[]>([])
const unresolvedMentions = ref<Mention[]>([])

const loadData = async () => {
  if (!props.projectId) return
  loading.value = true
  try {
    const scope = { projectId: props.projectId, branchId: props.branchId }
    const [ents, unres, mentions] = await Promise.all([
      narrativeOsClient.listEntities(scope),
      narrativeOsClient.listUnresolvedMentions(scope),
      narrativeOsClient.listMentions(scope)
    ])
    entities.value = [...ents]
    unresolvedMentions.value = [...unres]
    allMentions.value = [...mentions]

    if (!selectedEntityId.value && entities.value.length > 0) {
      selectedEntityId.value = entities.value[0].id
    }
    if (selectedEntityId.value) {
      await loadEntityDetails(selectedEntityId.value)
    }
  } catch (err) {
    console.error('Failed to load entity identity data:', err)
  } finally {
    loading.value = false
  }
}

const loadEntityDetails = async (entityId: string) => {
  try {
    const lineage = await narrativeOsClient.listEntityLineage(entityId)
    entityLineage.value = [...lineage]
  } catch {
    entityLineage.value = []
  }
}

const onSelectEntity = () => {
  if (selectedEntityId.value) {
    loadEntityDetails(selectedEntityId.value)
    workingContextStore.setFocusedObject('ENTITY', selectedEntityId.value)
    emit('selectObject', 'ENTITY', selectedEntityId.value)
  }
}

onMounted(loadData)
watch(() => [props.projectId, props.branchId], loadData)

const filteredEntities = computed(() => {
  const q = searchFilter.value.trim().toLowerCase()
  if (!q) return entities.value
  return entities.value.filter((e) => {
    const name = (e.displayName ?? '').toLowerCase()
    const id = e.id.toLowerCase()
    const aliases = getAliases(e).join(' ').toLowerCase()
    return name.includes(q) || id.includes(q) || aliases.includes(q)
  })
})

const selectedEntity = computed(() => {
  return entities.value.find((e) => e.id === selectedEntityId.value) ?? null
})

const getAliases = (entity: Entity): string[] => {
  if (!entity.aliases) return []
  return entity.aliases.map((a: any) => typeof a === 'string' ? a : a.alias)
}

const getSecretIdentities = (entity: Entity): string[] => {
  if (!entity.secretIdentities) return []
  return entity.secretIdentities.map((s: any) => typeof s === 'string' ? s : (s.alias ?? s.secretEntityId ?? JSON.stringify(s)))
}

const boundMentions = computed(() => {
  if (!selectedEntityId.value) return []
  return allMentions.value.filter(
    (m) => (m as any).boundEntityId === selectedEntityId.value || (m as any).entityId === selectedEntityId.value
  )
})

const formatLineageEvent = (event: EntityLineageEvent): string => {
  switch (event.kind) {
    case 'MERGED': return `合并自实体: ${(event as any).sourceEntityIds?.join(', ')}`
    case 'SPLIT': return `从前置实体分拆分立`
    case 'SUPERSEDED': return `被后续实体取代`
    case 'INVALIDATED': return `实体已被作废`
    default: return `${event.kind}: ${JSON.stringify(event)}`
  }
}

const selectMention = (mention: Mention) => {
  workingContextStore.setFocusedObject('MENTION', mention.id)
  emit('selectObject', 'MENTION', mention.id)
}

const bindEntityToPi = () => {
  if (!selectedEntity.value) return
  workingContextStore.setFocusedObject('ENTITY', selectedEntity.value.id)
  emit('selectObject', 'ENTITY', selectedEntity.value.id)
}
</script>

<style scoped>
.entity-identity-inspector {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.inspector-header {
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

.header-stats {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.stat-badge {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.stat-badge.warning {
  background: var(--state-warning-surface);
  border-color: var(--state-warning-border);
  color: var(--state-warning-on);
}

.picker-bar {
  display: flex;
  gap: 8px;
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 12px 16px;
}

.search-input {
  flex: 1 1 220px;
  min-width: 0;
  width: auto;
  padding: 6px 10px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
  font-size: 13px;
}

.entity-select {
  flex: 0 0 auto;
  width: 280px;
  max-width: 100%;
  padding: 6px 28px 6px 10px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-1);
  color: var(--nos-text-primary);
  font-size: 13px;
}

.loading-state, .empty-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.inspector-layout {
  display: grid;
  grid-template-columns: 1fr 360px;
  gap: 16px;
}

@media (max-width: 900px) {
  .inspector-layout {
    grid-template-columns: 1fr;
  }
}

.entity-details-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-left: 4px solid #10b981;
  border-radius: 8px;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.details-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-bottom: 1px solid var(--ui-border, #e2e8f0);
  padding-bottom: 12px;
}

.name-group {
  display: flex;
  align-items: center;
  gap: 10px;
}

.type-badge {
  background: var(--state-success-surface);
  color: var(--state-success-on);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 4px;
}

.canonical-name {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.stable-id {
  font-family: monospace;
  font-size: 12px;
  color: var(--nos-text-muted);
  background: var(--nos-surface-2);
  padding: 2px 6px;
  border-radius: 4px;
}

.attributes-grid {
  display: flex;
  gap: 24px;
  font-size: 13px;
}

.attr-item {
  display: flex;
  gap: 6px;
}

.attr-label {
  color: var(--ink-muted, #64748b);
}

.attr-val.status-active {
  color: var(--state-success-on);
  font-weight: 600;
}

.section-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sub-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-muted, #475569);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.no-data {
  font-size: 12px;
  color: var(--ink-muted, #94a3b8);
  font-style: italic;
}

.tags-wrap {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.alias-pill {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  padding: 3px 8px;
  border-radius: 12px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.secret-pill {
  background: var(--state-danger-surface);
  border: 1px solid #fecdd3;
  padding: 3px 8px;
  border-radius: 12px;
  font-size: 12px;
  color: var(--state-danger-on);
}

.lineage-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.lineage-event {
  display: flex;
  gap: 8px;
  font-size: 12px;
  background: var(--nos-surface-2);
  padding: 6px 10px;
  border-radius: 4px;
}

.event-kind {
  font-weight: 600;
  color: var(--nos-accent);
}

.mentions-grid {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.mention-chip {
  background: var(--nos-surface-2);
  border: 1px solid var(--ui-border, #cbd5e1);
  padding: 4px 8px;
  border-radius: 6px;
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: all 0.15s;
}

.mention-chip:hover {
  border-color: var(--state-success-border);
  background: var(--state-success-surface);
}

.mention-ch {
  font-family: monospace;
  font-size: 11px;
  color: var(--nos-text-muted);
}

.anchor-tag {
  font-size: 10px;
  color: var(--state-success-on);
}

.unresolved-panel {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.panel-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
  display: flex;
  align-items: center;
  gap: 6px;
}

.panel-desc {
  margin: 0;
  font-size: 12px;
  color: var(--ink-muted, #64748b);
  line-height: 1.4;
}

.all-clean {
  background: var(--state-success-surface);
  border: 1px solid #a7f3d0;
  border-radius: 6px;
  padding: 14px;
  font-size: 13px;
  color: var(--state-success-on);
  text-align: center;
}

.unresolved-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 480px;
  overflow-y: auto;
}

.unresolved-card {
  background: var(--state-warning-surface);
  border: 1px dashed #f59e0b;
  border-radius: 6px;
  padding: 10px 12px;
  cursor: pointer;
  transition: all 0.15s;
}

.unresolved-card:hover {
  background: var(--state-warning-surface);
  border-color: #d97706;
}

.unresolved-top {
  display: flex;
  justify-content: space-between;
  margin-bottom: 4px;
}

.unresolved-tag {
  font-size: 10px;
  font-weight: 600;
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
  padding: 1px 4px;
  border-radius: 3px;
}

.ch-badge {
  font-family: monospace;
  font-size: 11px;
  color: var(--state-warning-on);
}

.surface-quote {
  margin: 0 0 6px 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--state-warning-on);
}

.unresolved-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
  color: var(--state-warning-on);
}
</style>
