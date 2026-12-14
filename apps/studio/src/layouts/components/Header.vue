<template>
  <header class="header-container" :class="{ 'is-focus': focusLayout.focusMode }">
    <div class="header-left">
      <button
        v-if="!focusLayout.focusMode && appConfig.developerMode"
        class="mobile-menu-button icon-ctrl"
        type="button"
        aria-label="打开导航"
        @click="emit('toggle-sidebar')"
      >
        <i class="fa-solid fa-bars"></i>
      </button>

      <div class="title-section">
        <h2 class="page-title" :title="headerTitle">
          {{ headerTitle }}
        </h2>
        <p v-if="pageSubtitle" class="page-subtitle">
          {{ pageSubtitle }}
        </p>
      </div>
    </div>

    <div class="header-right">
      <button
        type="button"
        class="focus-split-btn"
        :class="{ active: focusLayout.focusMode }"
        title="切换专注写作模式（隐藏左侧导航栏，快捷键 Alt+Z）"
        @click="toggleFocusSplit"
      >
        <i class="fa-solid" :class="focusLayout.focusMode ? 'fa-compress' : 'fa-expand'"></i>
        <span>{{ focusLayout.focusMode ? '退出专注' : '专注模式' }}</span>
      </button>
      <HeaderSkinPicker />
      <HeaderThemeSwitcher />
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import HeaderSkinPicker from './HeaderSkinPicker.vue'
import HeaderThemeSwitcher from './HeaderThemeSwitcher.vue'
import { useActiveProjectScope } from '@/composables/useActiveProjectScope'
import { useFocusLayoutStore } from '@/stores/focus-layout'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useAppConfigStore } from '@/stores/app-config'

defineProps<{
  sidebarCollapsed?: boolean
}>()

const emit = defineEmits<{
  (e: 'toggle-sidebar'): void
  (e: 'toggle-desktop-sidebar'): void
}>()

const route = useRoute()
const focusLayout = useFocusLayoutStore()
const piStore = usePiWorkbenchStore()
const appConfig = useAppConfigStore()
const { state: activeProject, hasActiveProject } = useActiveProjectScope(route)

const toggleFocusSplit = () => {
  const entered = focusLayout.toggleFocusMode()
  if (entered) {
    piStore.openDock()
  }
}

const pageTitle = computed(() => {
  const metaTitle = String(route.meta.title || '').trim()
  if (metaTitle) return metaTitle
  const titleMap: Record<string, string> = {
    '/projects': '我的书架',
    '/writeStatistics': '码字统计',
    '/settings/models': '模型设置',
    '/settings/general': '写作与系统设置',
    '/settings/prompts': '提示词工坊',
    '/diagnostics': '系统诊断',
  }
  return titleMap[route.path] || '织机'
})

const sectionTitle = computed(() => String(route.meta.title || '').trim())
const headerTitle = computed(() => hasActiveProject.value && activeProject.projectTitle
  ? `${activeProject.projectTitle} · ${sectionTitle.value || '创作'}`
  : pageTitle.value)

const pageSubtitle = computed(() => '')
</script>

<style scoped lang="scss">
.header-container {
  height: 44px;
  min-height: 44px;
  padding: 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-shrink: 0;
  background: var(--nos-surface-1);
  border-bottom: 1px solid var(--nos-border);

  &.is-focus {
    height: 40px;
    min-height: 40px;
    padding: 0 14px;
  }
}

.focus-split-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;

  &:hover {
    border-color: var(--nos-accent);
    color: var(--nos-accent);
  }

  &.active {
    background: var(--nos-accent-bg);
    border-color: var(--nos-accent-border);
    color: var(--nos-accent);
    font-weight: 600;
  }
}

.header-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex: 1;

  .title-section {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .page-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--ink-main);
    letter-spacing: -0.01em;
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .page-subtitle {
    font-size: 12px;
    color: var(--ink-sec);
    margin: 0;
  }
}

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 0 0 auto;
}

:global(html.theme-dark .header-left .page-title) {
  color: rgb(245, 245, 244);
}

:global(html.theme-dark .header-left .page-subtitle) {
  color: var(--nos-text-secondary);
}

.mobile-menu-button {
  display: none;
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
  cursor: pointer;
  transition: all 0.14s ease;

  &:hover {
    background: var(--nos-surface-2);
    color: var(--nos-text-primary);
    border-color: var(--nos-border-strong);
  }
}

@media (max-width: 1024px) {
  :global(body.web-runtime .mobile-menu-button) {
    display: inline-flex;
  }

  :global(body.web-runtime .header-container) {
    padding: 0 14px;
    gap: 10px;
  }
}
</style>
