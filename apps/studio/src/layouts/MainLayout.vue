<template>
  <div class="nos-workbench-shell" :class="{ 'full-screen': hideLayout }">
    <div
      v-if="!hideLayout"
      class="mobile-sidebar-mask"
      :class="{ visible: mobileSidebarOpen }"
      @click="closeMobileSidebar"
    ></div>

    <div class="nos-workbench-body">
      <!-- 1. Activity Rail -->
      <ActivityRail
        v-if="!hideLayout && !focusLayout.focusMode"
        :sidebar-collapsed="sidebarCollapsed"
        @toggle-sidebar="toggleDesktopSidebar"
      />

      <!-- 2. Collapsible Navigator Sidebar (Developer Mode Only — collapsed out of primary author navigation) -->
      <Sidebar
        v-if="!hideLayout && !focusLayout.focusMode && appConfig.developerMode"
        :mobile-open="mobileSidebarOpen"
        :collapsed="sidebarCollapsed"
        @close-mobile="closeMobileSidebar"
      />

      <!-- 3. Main Workspace -->
      <main
        class="nos-main-workspace"
        :class="{ 'full-width': hideLayout || focusLayout.focusMode }"
      >
        <!-- 顶部 Header -->
        <Header
          v-if="!hideLayout"
          :sidebar-collapsed="sidebarCollapsed"
          @toggle-sidebar="toggleMobileSidebar"
          @toggle-desktop-sidebar="toggleDesktopSidebar"
        />

        <!-- 页面内容 -->
        <div class="nos-workspace-content" :class="{ 'no-padding': hideLayout }">
          <router-view />
        </div>
      </main>

      <!-- 4. Pi Persistent Resizable Dock -->
      <PiWorkbench v-if="!hideLayout" />
    </div>

    <!-- 5. Status Bar -->
    <NosStatusBar v-if="!hideLayout && !focusLayout.focusMode" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import Sidebar from './components/Sidebar.vue'
import Header from './components/Header.vue'
import ActivityRail from './components/ActivityRail.vue'
import PiWorkbench from '@/views/PiWorkbench/index.vue'
import NosStatusBar from '@/components/nos/NosStatusBar.vue'
import { useFocusLayoutStore } from '@/stores/focus-layout'
import { useAppConfigStore } from '@/stores/app-config'

const SIDEBAR_STORAGE_KEY = 'nos-sidebar-collapsed'
const route = useRoute()
const focusLayout = useFocusLayoutStore()
const appConfig = useAppConfigStore()
const hideLayout = computed(() => route.meta.hideLayout === true)
const mobileSidebarOpen = ref(false)
const sidebarCollapsed = ref(localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1')

const handleGlobalKeydown = (event: KeyboardEvent) => {
  if (event.altKey && (event.key === 'z' || event.key === 'Z')) {
    event.preventDefault()
    focusLayout.toggleFocusMode()
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
})

const closeMobileSidebar = () => {
  mobileSidebarOpen.value = false
}

const toggleMobileSidebar = () => {
  mobileSidebarOpen.value = !mobileSidebarOpen.value
}

const toggleDesktopSidebar = () => {
  sidebarCollapsed.value = !sidebarCollapsed.value
  localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed.value ? '1' : '0')
}

watch(() => route.fullPath, closeMobileSidebar)
</script>

<style scoped lang="scss">
.nos-workbench-shell {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background-color: var(--nos-surface-0);
  color: var(--nos-text-primary);
  font-family: var(--nos-font-ui);

  &.full-screen {
    overflow: hidden;
  }
}

.nos-workbench-body {
  display: flex;
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  position: relative;
}

.nos-main-workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  position: relative;
  background-color: var(--nos-surface-0);

  &.full-width {
    padding: 0;
  }
}

.nos-workspace-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0;

  &.no-padding {
    padding: 0;
    overflow: hidden;
  }
}

.mobile-sidebar-mask {
  display: none;
}

@media (max-width: 1024px) {
  .mobile-sidebar-mask {
    position: fixed;
    inset: 0;
    z-index: 80;
    display: block;
    background: var(--mask-bg, rgba(17, 24, 39, 0.45));
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s ease;

    &.visible {
      opacity: 1;
      pointer-events: auto;
    }
  }
}
</style>
