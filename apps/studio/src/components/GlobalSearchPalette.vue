<template>
  <Teleport to="body">
    <div v-if="visible" class="gsp-overlay" @mousedown.self="close">
      <div class="gsp-panel" role="dialog" aria-label="全局搜索">
        <div class="gsp-input-row">
          <i class="fa-solid fa-magnifying-glass gsp-input-icon"></i>
          <input
            ref="inputRef"
            v-model="query"
            class="gsp-input"
            type="text"
            placeholder="搜索作品或功能…"
            autocomplete="off"
            spellcheck="false"
            @keydown="handleInputKeydown"
          />
          <span class="gsp-kbd">Esc</span>
        </div>

        <div ref="listRef" class="gsp-results">
          <template v-for="section in sections" :key="section.key">
            <div class="gsp-section-title">{{ section.title }}</div>
            <button
              v-for="item in section.items"
              :key="item.key"
              type="button"
              class="gsp-item"
              :class="{ 'is-active': item.index === activeIndex }"
              @mouseenter="activeIndex = item.index"
              @click="confirmItem(item)"
            >
              <i class="gsp-item-icon" :class="item.icon"></i>
              <span class="gsp-item-label">{{ item.label }}</span>
              <span v-if="item.hint" class="gsp-item-hint">{{ item.hint }}</span>
              <span v-if="item.index === activeIndex" class="gsp-item-enter">↵</span>
            </button>
          </template>
          <div v-if="!flatItems.length" class="gsp-empty">没有匹配的结果</div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { narrativeOsClient } from '@/services/narrative-os-client'
import type { ProjectRecord } from '@narrative-os/studio/http'
import { useAppConfigStore, type FeatureKey } from '@/stores/app-config'
import { getDesktopPlatform } from '@/utils/desktop-window'

interface FeatureEntry {
  title: string
  path: string
  icon: string
  keywords: string
  featureKey?: FeatureKey
}

interface PaletteItem {
  key: string
  type: 'feature' | 'project'
  label: string
  icon: string
  hint?: string
  path?: string
  projectId?: string
}

type IndexedItem = PaletteItem & { index: number }

const FEATURE_ENTRIES: FeatureEntry[] = [
  { title: '作品列表', path: '/projects', icon: 'fa-solid fa-book', keywords: 'projects zuopin liebi' },
  { title: 'Agent Console', path: '/agents', icon: 'fa-solid fa-wand-magic-sparkles', keywords: 'agent console ai' },
  { title: '模型管理', path: '/settings/models', icon: 'fa-solid fa-cube', keywords: 'models moxing' },
  { title: '提示词管理', path: '/settings/prompts', icon: 'fa-regular fa-file-lines', keywords: 'prompts tishici' },
  { title: '系统设置', path: '/settings/general', icon: 'fa-solid fa-gear', keywords: 'settings shezhi' },
]

const MAX_PROJECT_RESULTS = 20

const router = useRouter()
const route = useRoute()
const appConfigStore = useAppConfigStore()
const isMac = getDesktopPlatform() === 'macos'
const isPanelWindow = false

const visible = ref(false)
const query = ref('')
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const projects = ref<ProjectRecord[]>([])
let projectFetchSeq = 0

const fetchProjects = async () => {
  const seq = ++projectFetchSeq
  try {
    const list = await narrativeOsClient.listProjects()
    if (seq === projectFetchSeq) {
      projects.value = [...list]
    }
  } catch {
    if (seq === projectFetchSeq) projects.value = []
  }
}

const normalizedQuery = computed(() => query.value.trim().toLowerCase())

const featureItems = computed<PaletteItem[]>(() => {
  const q = normalizedQuery.value
  return FEATURE_ENTRIES
    .filter(entry => !entry.featureKey || appConfigStore.isFeatureEnabled(entry.featureKey))
    .filter(entry => !q || entry.title.toLowerCase().includes(q) || entry.keywords.toLowerCase().includes(q))
    .map(entry => ({
      key: `feature:${entry.path}`,
      type: 'feature' as const,
      label: entry.title,
      icon: entry.icon,
      path: entry.path,
    }))
})

const projectItems = computed<PaletteItem[]>(() => {
  const q = normalizedQuery.value
  return projects.value
    .filter(proj => !q || String(proj.name || '').toLowerCase().includes(q))
    .slice(0, MAX_PROJECT_RESULTS)
    .map(proj => ({
      key: `project:${proj.projectId}`,
      type: 'project' as const,
      label: String(proj.name || proj.projectId),
      icon: 'fa-solid fa-book-open',
      hint: proj.projectId,
      projectId: proj.projectId,
    }))
})

const sections = computed(() => {
  const result: Array<{ key: string; title: string; items: IndexedItem[] }> = []
  let index = 0
  const push = (key: string, title: string, items: PaletteItem[]) => {
    if (!items.length) return
    result.push({ key, title, items: items.map(item => ({ ...item, index: index++ })) })
  }
  push('features', '功能', featureItems.value)
  push('projects', '作品', projectItems.value)
  return result
})

const flatItems = computed<IndexedItem[]>(() => sections.value.flatMap(section => section.items))

watch(normalizedQuery, () => {
  activeIndex.value = 0
})

watch(flatItems, items => {
  if (activeIndex.value > items.length - 1) activeIndex.value = Math.max(0, items.length - 1)
})

const scrollActiveIntoView = () => {
  void nextTick(() => {
    listRef.value?.querySelector('.gsp-item.is-active')?.scrollIntoView({ block: 'nearest' })
  })
}

watch(activeIndex, scrollActiveIntoView)

const open = () => {
  if (visible.value) {
    inputRef.value?.focus()
    return
  }
  query.value = ''
  activeIndex.value = 0
  visible.value = true
  void fetchProjects()
  void nextTick(() => inputRef.value?.focus())
}

const close = () => {
  visible.value = false
}

const confirmItem = (item: PaletteItem) => {
  if (item.type === 'feature' && item.path) {
    close()
    if (route.path !== item.path) void router.push(item.path)
    return
  }
  if (item.type === 'project' && item.projectId) {
    close()
    void router.push({ name: 'NarrativeWorkspace', params: { projectId: item.projectId, branchId: 'main' } })
    return
  }
}

const moveActive = (delta: number) => {
  const total = flatItems.value.length
  if (!total) return
  activeIndex.value = (activeIndex.value + delta + total) % total
}

const handleInputKeydown = (event: KeyboardEvent) => {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveActive(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(-1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const item = flatItems.value[activeIndex.value]
    if (item) confirmItem(item)
  }
}

const isSearchShortcut = (event: KeyboardEvent) => {
  if (event.key !== 'k' && event.key !== 'K') return false
  if (event.altKey || event.shiftKey) return false
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (isSearchShortcut(event)) {
    event.preventDefault()
    if (visible.value) {
      close()
    } else {
      open()
    }
    return
  }
  if (visible.value && event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

const handleOpenEvent = () => {
  open()
}

onMounted(() => {
  if (isPanelWindow) return
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('ew:global-search-open', handleOpenEvent)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('ew:global-search-open', handleOpenEvent)
})
</script>

<style scoped lang="scss">
.gsp-overlay {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 20vh;
  background: rgba(38, 32, 26, 0.32);
  backdrop-filter: blur(2px);
}

.gsp-panel {
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 48px));
  max-height: 56vh;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--ink-main) 14%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--bg-main) 94%, #ffffff 6%);
  box-shadow: 0 24px 64px color-mix(in srgb, var(--ink-main) 24%, transparent);
  backdrop-filter: blur(14px);
}

.gsp-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  height: 52px;
  padding: 0 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--ink-main) 10%, transparent);
}

.gsp-input-icon {
  font-size: 15px;
  color: var(--ink-muted);
}

.gsp-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--ink-main);
  font-size: 15px;
  outline: none;

  &::placeholder {
    color: var(--ink-muted);
  }
}

.gsp-kbd {
  flex: 0 0 auto;
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, var(--ink-main) 16%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--ink-main) 5%, transparent);
  color: var(--ink-muted);
  font-size: 11px;
}

.gsp-results {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
}

.gsp-section-title {
  padding: 8px 10px 4px;
  color: var(--ink-muted);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.gsp-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 38px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--ink-main);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;

  &.is-active {
    background: color-mix(in srgb, var(--ink-main) 8%, transparent);
  }
}

.gsp-item-icon {
  width: 16px;
  flex: 0 0 auto;
  color: var(--ink-muted);
  font-size: 13px;
  text-align: center;
}

.gsp-item-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gsp-item-hint {
  flex: 0 0 auto;
  color: var(--ink-muted);
  font-size: 12px;
}

.gsp-item-enter {
  flex: 0 0 auto;
  color: var(--ink-muted);
  font-size: 12px;
}

.gsp-empty {
  padding: 32px 16px;
  color: var(--ink-muted);
  font-size: 13px;
  text-align: center;
}
</style>
