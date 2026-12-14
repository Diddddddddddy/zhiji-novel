<template>
  <section v-if="hasAnyState" class="live-hud">
    <div class="hud-bar">
      <div class="hud-summary">
        <span class="hud-badge">第 {{ chapterOrder }} 章前情状态</span>
        <span v-if="previousChapterProvenance" class="hud-provenance" :title="previousChapterProvenance.title">
          承接第{{ previousChapterProvenance.chapterOrder }}章（{{ previousChapterProvenance.authorityTier === 'CANON' ? '已定稿' : '草稿' }}）
        </span>
        <span>在场 <strong>{{ totalPresentCount }}</strong> 人（{{ locationEntries.length }} 处）</span>
        <span v-if="itemOwners.length > 0">关键物品 <strong>{{ itemOwners.length }}</strong> 件</span>
        <span v-if="highPriorityLoops.length > 0" class="hud-warn">
          重点伏笔 <strong>{{ highPriorityLoops.length }}</strong> 条
        </span>
      </div>

      <div class="hud-actions">
        <button type="button" class="hud-btn" @click="expanded = !expanded">
          {{ expanded ? '收起明细 ▴' : '展开明细 ▾' }}
        </button>
        <router-link
          :to="{ name: 'BookWikiOverview', params: { projectId: projectBranch.projectId, branchId: projectBranch.branchId } }"
          class="hud-link"
        >
          作品百科 ↗
        </router-link>
      </div>
    </div>

    <div v-if="expanded" class="hud-drawer">
      <div v-if="locationEntries.length > 0" class="hud-rooms">
        <div v-for="[place, names] in locationEntries" :key="place" class="hud-room-pill">
          <strong>{{ place }} ({{ names.length }})</strong>：{{ names.join('、') }}
        </div>
      </div>
      <div v-if="highPriorityLoops.length > 0" class="hud-loops">
        <span v-for="loop in highPriorityLoops.slice(0, 4)" :key="loop.id" class="hud-loop-tag">
          [{{ loop.id }}|Ch{{ loop.openedChapterOrder }}] {{ loop.text }}
        </span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import type {
  ChapterOpenLoopItem,
  LiveNarrativeStateSnapshot,
  ProjectBranch,
} from '@narrative-os/studio/http'

const props = defineProps<{
  projectBranch: ProjectBranch
  chapterId: string
  chapterOrder: number
  liveState: LiveNarrativeStateSnapshot | null
  activeOpenLoopItems: readonly ChapterOpenLoopItem[]
  previousChapterProvenance?: {
    chapterOrder: number
    title: string
    authorityTier: 'DRAFT' | 'CANON'
    contentHash?: string
  } | null
}>()

const expanded = ref(false)

const locationEntries = computed(() =>
  Object.entries(props.liveState?.locationsByPlace ?? {}) as Array<[string, readonly string[]]>
)
const totalPresentCount = computed(() =>
  locationEntries.value.reduce((sum, [, names]) => sum + names.length, 0)
)
const itemOwners = computed(() => props.liveState?.itemOwners ?? [])
const highPriorityLoops = computed(() =>
  props.activeOpenLoopItems.filter((l) => l.priority === 'HIGH')
)
const hasAnyState = computed(
  () => locationEntries.value.length > 0 || itemOwners.value.length > 0 || highPriorityLoops.value.length > 0
)
</script>

<style scoped>
.live-hud {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  border-radius: var(--nos-radius-sm);
  padding: 6px 10px;
  font-size: 12px;
}

.hud-bar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.hud-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  color: var(--nos-text-secondary);
}

.hud-badge {
  font-size: 11px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border: 1px solid var(--nos-accent-border);
}

.hud-warn {
  color: #b45309;
}

.hud-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.hud-btn {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
}

.hud-link {
  color: var(--nos-accent);
  font-weight: 600;
  text-decoration: none;
  font-size: 11px;
}

.hud-drawer {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hud-rooms,
.hud-loops {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.hud-room-pill {
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-primary);
}

.hud-loop-tag {
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.35);
  color: var(--nos-text-primary);
}
</style>
