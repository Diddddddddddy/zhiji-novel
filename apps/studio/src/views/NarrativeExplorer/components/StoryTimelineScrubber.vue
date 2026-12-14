<template>
  <section class="story-scrubber" aria-label="全局章界时间滑块">
    <div class="scrubber-main">
      <div class="scrubber-label">
        <span class="scrubber-badge">TEMPORAL BOUNDARY</span>
        <strong>第 {{ currentOrder }} 章</strong>
        <span class="scrubber-title">{{ currentTitle }}</span>
      </div>

      <div class="scrubber-controls">
        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          :disabled="currentIndex <= 0"
          title="上一章"
          @click="stepChapter(-1)"
        >
          <i class="fa-solid fa-chevron-left"></i>
        </button>

        <input
          v-model.number="sliderOrder"
          type="range"
          class="scrubber-range"
          :min="minOrder"
          :max="maxOrder"
          :disabled="sortedChapters.length <= 1"
          aria-label="拖动切换时间切片章节"
        />

        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          :disabled="currentIndex >= sortedChapters.length - 1"
          title="下一章"
          @click="stepChapter(1)"
        >
          <i class="fa-solid fa-chevron-right"></i>
        </button>

        <select
          :value="boundaryChapterId"
          class="ink-select scrubber-select"
          @change="onSelectChapter"
        >
          <option v-for="ch in sortedChapters" :key="ch.chapterId" :value="ch.chapterId">
            Ch{{ ch.narrativeOrder }} · {{ ch.title }}
          </option>
        </select>
      </div>
    </div>

    <div class="scrubber-toggles">
      <div class="segmented-pill" role="group" aria-label="时间切片边界模式">
        <button
          type="button"
          class="seg-btn"
          :class="{ active: includeBoundaryState }"
          @click="emit('update:includeBoundaryState', true)"
        >
          截至本章结束
        </button>
        <button
          type="button"
          class="seg-btn"
          :class="{ active: !includeBoundaryState }"
          @click="emit('update:includeBoundaryState', false)"
        >
          本章进场前
        </button>
      </div>

      <label class="scrubber-check" title="包含尚未入典的初稿摘要与角色状态">
        <input
          :checked="includeDraftOverlay"
          type="checkbox"
          @change="emit('update:includeDraftOverlay', ($event.target as HTMLInputElement).checked)"
        />
        <span>{{ includeDraftOverlay ? '含初稿层' : '仅定稿正典' }}</span>
      </label>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ChapterRecord } from '@/services/narrative-os-client'

const props = defineProps<{
  chapters: readonly ChapterRecord[]
  boundaryChapterId: string
  includeBoundaryState: boolean
  includeDraftOverlay: boolean
}>()

const emit = defineEmits<{
  (e: 'update:boundaryChapterId', chapterId: string): void
  (e: 'update:includeBoundaryState', value: boolean): void
  (e: 'update:includeDraftOverlay', value: boolean): void
}>()

const sortedChapters = computed(() =>
  [...props.chapters].sort((a, b) => a.narrativeOrder - b.narrativeOrder)
)

const currentIndex = computed(() => {
  const idx = sortedChapters.value.findIndex((c) => c.chapterId === props.boundaryChapterId)
  return idx >= 0 ? idx : Math.max(0, sortedChapters.value.length - 1)
})

const currentChapter = computed(() => sortedChapters.value[currentIndex.value] ?? null)
const currentOrder = computed(() => currentChapter.value?.narrativeOrder ?? 1)
const currentTitle = computed(() => currentChapter.value?.title ?? '未选择章节')
const minOrder = computed(() => sortedChapters.value[0]?.narrativeOrder ?? 1)
const maxOrder = computed(() => sortedChapters.value[sortedChapters.value.length - 1]?.narrativeOrder ?? 1)

const sliderOrder = computed({
  get: () => currentOrder.value,
  set: (val: number) => {
    if (sortedChapters.value.length === 0) return
    let best = sortedChapters.value[0]!
    let bestDiff = Math.abs(best.narrativeOrder - val)
    for (const ch of sortedChapters.value) {
      const diff = Math.abs(ch.narrativeOrder - val)
      if (diff < bestDiff) {
        best = ch
        bestDiff = diff
      }
    }
    emit('update:boundaryChapterId', best.chapterId)
  },
})

const stepChapter = (delta: number) => {
  const target = sortedChapters.value[currentIndex.value + delta]
  if (target) {
    emit('update:boundaryChapterId', target.chapterId)
  }
}

const onSelectChapter = (event: Event) => {
  const value = (event.target as HTMLSelectElement).value
  if (value) emit('update:boundaryChapterId', value)
}
</script>

<style scoped>
.story-scrubber {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
}

.scrubber-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  flex: 1;
  min-width: 280px;
}

.scrubber-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.scrubber-badge {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  border: 1px solid var(--nos-accent-border);
}

.scrubber-title {
  color: var(--nos-text-secondary);
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scrubber-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 220px;
}

.scrubber-range {
  flex: 1;
  min-width: 110px;
  accent-color: var(--nos-accent);
  cursor: pointer;
}

.scrubber-select {
  max-width: 210px;
  font-size: 12px;
}

.scrubber-toggles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.segmented-pill {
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
  padding: 4px 9px;
  border-radius: calc(var(--nos-radius-sm) - 2px);
  cursor: pointer;
}

.seg-btn.active {
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-weight: 600;
}

.scrubber-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--nos-text-secondary);
  cursor: pointer;
}
</style>
