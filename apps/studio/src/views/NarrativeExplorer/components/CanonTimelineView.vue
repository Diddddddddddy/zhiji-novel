<template>
  <div class="canon-timeline-view">
    <div class="timeline-header">
      <div class="timeline-summary">
        <h2 class="section-title">正典历史时间线 (Canon Timeline)</h2>
        <p class="section-desc">
          按故事时间与手稿章节展现已生效的正典事实 (Canon Events)。每一项正典事实均具有原子生效、不可变性与证据锚点。
        </p>
      </div>
      <div v-if="events.length > 0" class="timeline-meta">
        <span class="meta-pill">已生效事实: {{ events.length }} 项</span>
        <span class="meta-pill">章节跨度: {{ uniqueChapters.length }} 章</span>
      </div>
    </div>

    <!-- Chapter filter -->
    <div v-if="uniqueChapters.length > 0" class="filter-bar">
      <span class="filter-label">按章节过滤:</span>
      <button
        type="button"
        class="filter-chip"
        :class="{ active: selectedChapter === null }"
        @click="selectedChapter = null"
      >
        全部章节
      </button>
      <button
        v-for="ch in uniqueChapters"
        :key="ch"
        type="button"
        class="filter-chip"
        :class="{ active: selectedChapter === ch }"
        @click="selectedChapter = ch"
      >
        {{ ch }}
      </button>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在读取正典时间线数据...</p>
    </div>

    <div v-else-if="filteredEvents.length === 0" class="empty-state">
      <p>当前分支暂无正典事件。正典事件在手稿提议并通过编译器审核激活后生成。</p>
    </div>

    <div v-else class="events-stream">
      <div
        v-for="(event, idx) in filteredEvents"
        :key="event.id"
        class="canon-event-card"
        @click="selectEvent(event)"
      >
        <div class="event-marker">
          <div class="marker-dot"></div>
          <div v-if="idx < filteredEvents.length - 1" class="marker-line"></div>
        </div>

        <div class="event-body">
          <div class="event-top">
            <div class="event-type-tag">{{ event.eventType }}</div>
            <div class="event-chapter-tag">
              {{ event.narrativeBoundary?.chapterId ?? '通用' }}
            </div>
            <div class="event-order">
              顺序: #{{ event.narrativeBoundary?.orderKey ?? event.sequence ?? idx + 1 }}
            </div>
          </div>

          <div class="event-summary">
            {{ formatEventSummary(event) }}
          </div>

          <!-- Payload properties -->
          <div class="event-details">
            <div v-for="(val, key) in formatEventPayload(event)" :key="key" class="payload-row">
              <span class="prop-key">{{ key }}:</span>
              <span class="prop-val">{{ val }}</span>
            </div>
          </div>

          <!-- Involved entities -->
          <div v-if="getInvolvedEntities(event).length > 0" class="involved-entities">
            <span class="entities-label">涉及实体:</span>
            <span
              v-for="entId in getInvolvedEntities(event)"
              :key="entId"
              class="entity-chip"
              @click.stop="selectEntity(entId)"
            >
              {{ entId }}
            </span>
          </div>

          <!-- Evidence Anchor link -->
          <div v-if="event.evidenceAnchorIds && event.evidenceAnchorIds.length > 0" class="event-evidence">
            <span class="evidence-label">证据锚点:</span>
            <code v-for="anchorId in event.evidenceAnchorIds" :key="anchorId" class="evidence-anchor-id">
              {{ anchorId }}
              <button
                type="button"
                class="view-evidence-btn"
                @click.stop="goToEvidence(anchorId)"
              >
                溯源
              </button>
            </code>
          </div>

          <div class="event-footer">
            <span class="rev-id">版本: {{ event.narrativeRevisionId?.slice(0, 8) }}</span>
            <button type="button" class="bind-pi-btn" @click.stop="selectEvent(event)">
              聚焦至 Pi
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { CanonEvent } from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
  (e: 'inspectEvidence', anchorId: string): void
}>()

const workingContextStore = useWorkingContextStore()

const loading = ref(false)
const events = ref<CanonEvent[]>([])
const selectedChapter = ref<string | null>(null)

const loadTimeline = async () => {
  if (!props.projectId) return
  loading.value = true
  try {
    const list = await narrativeOsClient.getCanonTimeline({
      projectId: props.projectId,
      branchId: props.branchId
    })
    // Sort chronologically by order key
    events.value = [...list].sort((a, b) => {
      const orderA = a.narrativeBoundary?.orderKey ?? a.sequence ?? 0
      const orderB = b.narrativeBoundary?.orderKey ?? b.sequence ?? 0
      return orderA - orderB
    })
  } catch (err) {
    console.error('Failed to load canon timeline:', err)
  } finally {
    loading.value = false
  }
}

onMounted(loadTimeline)
watch(() => [props.projectId, props.branchId], loadTimeline)

const uniqueChapters = computed(() => {
  const set = new Set<string>()
  for (const ev of events.value) {
    const ch = ev.narrativeBoundary?.chapterId
    if (ch) set.add(ch)
  }
  return Array.from(set)
})

const filteredEvents = computed(() => {
  if (!selectedChapter.value) return events.value
  return events.value.filter(
    (ev) => ev.narrativeBoundary?.chapterId === selectedChapter.value
  )
})

const formatEventSummary = (event: CanonEvent): string => {
  if ((event as any).summary) return (event as any).summary
  const payload = event.payload ?? {}
  switch (event.eventType) {
    case 'CharacterLocationChanged':
      return `角色 [${payload.characterId ?? payload.characterEntityId}] 移动至 [${payload.locationId ?? payload.locationEntityId}]`
    case 'CharacterLifeStatusChanged':
      return `角色 [${payload.characterId ?? payload.characterEntityId}] 状态变更为 [${payload.status}]`
    case 'ItemOwnerChanged':
    case 'ItemOwnershipTransferred':
      return `物品 [${payload.itemId ?? payload.itemEntityId}] 归属转移给 [${payload.ownerId ?? payload.newOwnerEntityId ?? payload.characterId}]`
    case 'FactionMembershipChanged':
      return `实体 [${payload.memberEntityId ?? payload.characterId}] ${payload.action === 'LEAVE' ? '离开' : '加入'} 势力 [${payload.factionEntityId}]`
    default:
      return `${event.eventType}: ${JSON.stringify(payload)}`
  }
}

const formatEventPayload = (event: CanonEvent): Record<string, string> => {
  const result: Record<string, string> = {}
  const payload = event.payload ?? {}
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'object' && v !== null) {
      result[k] = JSON.stringify(v)
    } else {
      result[k] = String(v)
    }
  }
  return result
}

const getInvolvedEntities = (event: CanonEvent): string[] => {
  const set = new Set<string>()
  const payload = event.payload ?? {}
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'string' && (k.toLowerCase().includes('entity') || k.toLowerCase().includes('character') || k.toLowerCase().includes('item') || k.toLowerCase().includes('location') || k.toLowerCase().includes('faction'))) {
      set.add(v)
    }
  }
  return Array.from(set)
}

const selectEvent = (event: CanonEvent) => {
  workingContextStore.setFocusedObject('CANON_EVENT', event.id)
  emit('selectObject', 'CANON_EVENT', event.id)
}

const selectEntity = (entityId: string) => {
  workingContextStore.setFocusedObject('ENTITY', entityId)
  emit('selectObject', 'ENTITY', entityId)
}

const goToEvidence = (anchorId: string) => {
  workingContextStore.setFocusedObject('EVIDENCE_ANCHOR', anchorId)
  emit('inspectEvidence', anchorId)
}
</script>

<style scoped>
.canon-timeline-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.timeline-header {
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

.timeline-meta {
  display: flex;
  gap: 8px;
}

.meta-pill {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 4px;
}

.filter-label {
  font-size: 13px;
  color: var(--ink-muted, #64748b);
  white-space: nowrap;
}

.filter-chip {
  border: 1px solid var(--ui-border, #cbd5e1);
  background: var(--bg-tag, #f8fafc);
  padding: 4px 10px;
  border-radius: 12px;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  color: var(--nos-text-secondary);
}

.filter-chip.active {
  background: #2563eb;
  color: #ffffff;
  border-color: var(--nos-accent-border);
}

.loading-state, .empty-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.events-stream {
  display: flex;
  flex-direction: column;
}

.canon-event-card {
  display: flex;
  gap: 16px;
  position: relative;
  cursor: pointer;
}

.event-marker {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 24px;
  flex-shrink: 0;
}

.marker-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #2563eb;
  border: 2px solid #ffffff;
  box-shadow: 0 0 0 2px #93c5fd;
  margin-top: 14px;
}

.marker-line {
  flex: 1;
  width: 2px;
  background: #e2e8f0;
  margin: 4px 0;
}

.event-body {
  flex: 1;
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-left: 3px solid #2563eb;
  border-radius: 8px;
  padding: 14px 16px;
  margin-bottom: 16px;
  transition: all 0.15s ease;
}

.event-body:hover {
  border-color: var(--nos-accent-border);
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.08);
}

.event-top {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.event-type-tag {
  background: var(--nos-accent-bg);
  border: 1px solid #bfdbfe;
  color: var(--nos-accent);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 4px;
}

.event-chapter-tag {
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  font-family: monospace;
}

.event-order {
  font-size: 11px;
  color: var(--ink-muted, #94a3b8);
  margin-left: auto;
  font-family: monospace;
}

.event-summary {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
  margin-bottom: 8px;
}

.event-details {
  display: flex;
  flex-direction: column;
  gap: 4px;
  background: var(--nos-surface-2);
  padding: 8px 10px;
  border-radius: 4px;
  margin-bottom: 8px;
  font-size: 12px;
}

.payload-row {
  display: flex;
  gap: 8px;
}

.prop-key {
  color: var(--ink-muted, #64748b);
  min-width: 100px;
}

.prop-val {
  color: var(--ink-main, #1e293b);
  font-family: monospace;
  word-break: break-all;
}

.involved-entities {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.entities-label, .evidence-label {
  font-size: 12px;
  color: var(--ink-muted, #64748b);
}

.entity-chip {
  background: var(--state-success-surface);
  border: 1px solid #a7f3d0;
  color: var(--state-success-on);
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  cursor: pointer;
}

.entity-chip:hover {
  background: var(--state-success-surface);
}

.event-evidence {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  margin-bottom: 8px;
}

.evidence-anchor-id {
  background: var(--nos-surface-2);
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 11px;
}

.view-evidence-btn {
  background: transparent;
  border: none;
  color: var(--nos-accent);
  font-size: 11px;
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
}

.event-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-top: 1px dashed var(--ui-border, #e2e8f0);
  padding-top: 8px;
  font-size: 11px;
  color: var(--ink-muted, #94a3b8);
}

.bind-pi-btn {
  background: transparent;
  border: none;
  color: var(--nos-accent);
  font-size: 11px;
  cursor: pointer;
  padding: 0;
}

.bind-pi-btn:hover {
  text-decoration: underline;
}
</style>
