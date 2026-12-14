<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useAppConfigStore } from '@/stores/app-config'
import { useActiveProjectScope } from '@/composables/useActiveProjectScope'
import { useNarrativeStatus } from '@/services/narrative-os-client'
import BrandLogo from '@/components/BrandLogo.vue'

const props = defineProps<{
  sidebarCollapsed?: boolean
}>()

const emit = defineEmits<{
  (e: 'toggle-sidebar'): void
}>()

const route = useRoute()
const piStore = usePiWorkbenchStore()
const appConfig = useAppConfigStore()
const { effectiveProjectId, effectiveBranchId } = useActiveProjectScope(route)
const { state: health, startPolling } = useNarrativeStatus()

onMounted(() => {
  startPolling(8000)
})

const currentPath = computed(() => route.path)

const projectScope = computed(() => {
  if (!effectiveProjectId.value) return null
  return `/project/${encodeURIComponent(effectiveProjectId.value)}/${encodeURIComponent(effectiveBranchId.value)}`
})

/**
 * Minimalist 4-Item Author Navigation:
 * 1) 书架 (/projects)
 * 2) 写作 (/project/:p/:b/write)
 * 3) 百科总览 (/project/:p/:b/wiki)
 * 4) 设置 (/settings/general)
 */
const primaryNavItems = computed(() => {
  const base = projectScope.value
  return [
    {
      id: 'projects',
      label: '书架',
      title: '我的书架',
      icon: 'fa-solid fa-book',
      to: '/projects',
      active: currentPath.value === '/projects' || currentPath.value === '/',
      disabled: false
    },
    {
      id: 'writing',
      label: '写作',
      title: base ? '正文写作台' : '请先从书架选择一部作品',
      icon: 'fa-solid fa-feather-pointed',
      to: base ? `${base}/write` : '/projects',
      active:
        currentPath.value.includes('/write') ||
        route.name === 'NarrativeWorkspace' ||
        (!appConfig.developerMode && (currentPath.value.includes('/design') || currentPath.value.includes('/plan'))),
      disabled: !base
    },
    {
      id: 'wiki',
      label: '百科总览',
      title: base ? '作品百科总览（作品 · 分卷 · 分章）' : '请先从书架选择一部作品',
      icon: 'fa-solid fa-book-atlas',
      to: base ? `${base}/wiki` : '/projects',
      active:
        currentPath.value.includes('/wiki') ||
        (!appConfig.developerMode && currentPath.value.includes('/explore')),
      disabled: !base
    },
    {
      id: 'settings',
      label: '设置',
      title: '模型、外观与写作设置',
      icon: 'fa-solid fa-sliders',
      to: '/settings/general',
      active: currentPath.value.startsWith('/settings'),
      disabled: false
    }
  ]
})

/** Developer / Legacy views shown ONLY when developerMode === true */
const devNavItems = computed(() => {
  if (!appConfig.developerMode) return []
  const base = projectScope.value
  return [
    ...(base
      ? [
          {
            id: 'design',
            label: '设定',
            title: '世界观与设定集',
            icon: 'fa-solid fa-cube',
            to: `${base}/design`,
            active: currentPath.value.includes('/design')
          },
          {
            id: 'plan',
            label: '大纲',
            title: '全书规划与细纲',
            icon: 'fa-solid fa-diagram-project',
            to: `${base}/plan`,
            active: currentPath.value.includes('/plan')
          },
          {
            id: 'explore',
            label: '探察',
            title: '叙事探察器（含旧版诊断）',
            icon: 'fa-solid fa-compass',
            to: `${base}/explore`,
            active: currentPath.value.includes('/explore')
          },
          {
            id: 'review',
            label: '审阅',
            title: '审阅收件箱',
            icon: 'fa-solid fa-inbox',
            to: `${base}/review`,
            active: currentPath.value.includes('/review')
          }
        ]
      : []),
    {
      id: 'prompts',
      label: '提示词',
      title: 'Prompt Studio',
      icon: 'fa-solid fa-scroll',
      to: '/settings/prompts',
      active: currentPath.value.startsWith('/settings/prompts')
    },
    {
      id: 'diagnostics',
      label: '诊断',
      title: '系统诊断',
      icon: 'fa-solid fa-stethoscope',
      to: '/diagnostics',
      active: currentPath.value.startsWith('/diagnostics')
    }
  ]
})

const showServiceWarning = computed(() => health.status !== 'HEALTHY')
const serviceWarningText = computed(() => {
  if (health.status === 'DEGRADED') return '未配模型'
  if (health.status === 'RECONNECTING') return '重连中'
  return '未连接'
})
const serviceWarningTo = computed(() =>
  health.status === 'DEGRADED' ? '/settings/general' : appConfig.developerMode ? '/diagnostics' : '/settings/general'
)

const devTestingUrl = import.meta.env.DEV
  ? (import.meta.env.VITE_DEV_TESTING_UI_URL as string | undefined) ?? null
  : null

const togglePiDock = () => {
  piStore.toggleDock()
}
</script>

<template>
  <nav class="nos-activity-rail" aria-label="主导航">
    <router-link to="/projects" class="rail-logo" title="织机写作台">
      <BrandLogo :size="28" variant="tinted" />
    </router-link>

    <div class="rail-divider"></div>

    <!-- 极简 4 项作者导航 -->
    <router-link
      v-for="item in primaryNavItems"
      :key="item.id"
      :to="item.to"
      class="nos-rail-action"
      :class="{ active: item.active, 'is-dimmed': item.disabled }"
      :title="item.title"
    >
      <i :class="item.icon"></i>
      <span class="rail-label">{{ item.label }}</span>
    </router-link>

    <!-- 开发者模式展开项 -->
    <template v-if="appConfig.developerMode">
      <div class="rail-divider"></div>
      <button
        type="button"
        class="nos-rail-action sidebar-toggle-btn compact"
        :title="props.sidebarCollapsed ? '展开开发者侧栏' : '收起开发者侧栏'"
        @click="emit('toggle-sidebar')"
      >
        <i :class="props.sidebarCollapsed ? 'fa-solid fa-angles-right' : 'fa-solid fa-angles-left'"></i>
      </button>
      <router-link
        v-for="item in devNavItems"
        :key="item.id"
        :to="item.to"
        class="nos-rail-action compact"
        :class="{ active: item.active }"
        :title="item.title"
      >
        <i :class="item.icon"></i>
        <span class="rail-label">{{ item.label }}</span>
      </router-link>
      <a
        v-if="devTestingUrl"
        :href="devTestingUrl"
        target="_blank"
        rel="noopener"
        class="nos-rail-action compact"
        title="开发测试台"
      >
        <i class="fa-solid fa-flask-vial"></i>
        <span class="rail-label">测试台</span>
      </a>
    </template>

    <div class="nos-rail-spacer"></div>

    <!-- 仅在异常时显示温和提示，正常时完全静默隐藏 -->
    <router-link
      v-if="showServiceWarning"
      :to="serviceWarningTo"
      class="nos-rail-action service-alert-pill"
      :class="health.status === 'DEGRADED' ? 'warn' : 'danger'"
      :title="health.status === 'DEGRADED' ? '请前往设置配置 AI 模型' : '本地服务重连中，请稍候'"
    >
      <i class="fa-solid fa-circle-exclamation"></i>
      <span class="rail-label">{{ serviceWarningText }}</span>
    </router-link>

    <!-- 统一 AI 助手开关 -->
    <button
      type="button"
      class="nos-rail-action pi-toggle-rail"
      :class="{ active: piStore.dockVisible }"
      :title="piStore.dockVisible ? '收起 AI 助手' : '打开 AI 助手'"
      @click="togglePiDock"
    >
      <i class="fa-solid fa-wand-magic-sparkles"></i>
      <span class="rail-label">AI 助手</span>
    </button>
  </nav>
</template>

<style scoped lang="scss">
.rail-logo {
  width: 38px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 6px;
  border-radius: var(--nos-radius-md);
  transition: opacity var(--nos-duration-fast) ease;

  &:hover {
    opacity: 0.88;
  }
}

.rail-divider {
  width: 28px;
  height: 1px;
  background: var(--nos-border);
  margin: 4px 0 8px;
}

.nos-rail-action {
  &.is-dimmed {
    opacity: 0.55;
  }

  &.compact {
    min-height: 36px;
    padding: 4px 2px;

    i {
      font-size: 13px;
    }

    .rail-label {
      font-size: 10px;
    }
  }
}

.sidebar-toggle-btn {
  i {
    font-size: 12px;
  }
}

.service-alert-pill {
  &.warn {
    color: var(--state-warning-on);
    background: var(--state-warning-surface);
  }
  &.danger {
    color: var(--state-danger-on);
    background: var(--state-danger-surface);
  }
}

.pi-toggle-rail {
  &.active {
    background-color: var(--nos-accent-bg);
    color: var(--nos-accent);
  }
}

@media (max-width: 1024px) {
  .sidebar-toggle-btn {
    display: none;
  }
}
</style>
