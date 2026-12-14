<template>
  <aside
    class="sidebar-container"
    :class="{ 'mobile-open': mobileOpen, 'is-collapsed': collapsed }"
    @click="handleSidebarClick"
  >
    <!-- 品牌标识 -->
    <div class="logo-section">
      <div class="logo-icon">
        <BrandLogo :size="34" variant="tinted" />
      </div>
      <div class="brand-copy">
        <span class="logo-text">织机</span>
        <div class="brand-subtitle" title="为长篇小说编织世界、人物与因果">编织世界 · 人物与因果</div>
      </div>
    </div>

    <!-- 导航菜单 -->
    <nav class="nav-section">
      <div class="nav-group">
        <router-link
          to="/projects"
          class="nav-item ink-nav-item"
          :class="{ active: currentRoute === '/projects' }"
        >
          <i class="fa-solid fa-book"></i>
          <span>作品书架</span>
        </router-link>
      </div>

      <!-- Agent Console retired/superseded by Pi Workbench in W5-L09 -->
      <div v-if="hasActiveProject" class="nav-group project-group">
        <p class="nav-group-title" :title="activeProject.projectTitle || '当前作品'">
          {{ activeProject.projectTitle || '当前作品' }}
        </p>
        <router-link
          v-for="item in projectItems"
          :key="item.to"
          :to="item.to"
          class="nav-item ink-nav-item"
          :class="{ active: isProjectItemActive(item.match) }"
        >
          <i :class="item.icon"></i><span>{{ item.label }}</span>
        </router-link>
      </div>

      <div class="menu-divider"></div>

      <div class="nav-group">
        <p class="nav-group-title">工作站配置</p>
        <router-link
          to="/settings/models"
          class="nav-item ink-nav-item"
          :class="{ active: currentRoute.startsWith('/settings/models') }"
        >
          <i class="fa-solid fa-microchip"></i><span>模型</span>
        </router-link>
        <router-link
          to="/settings/prompts"
          class="nav-item ink-nav-item"
          :class="{ active: currentRoute.startsWith('/settings/prompts') }"
        >
          <i class="fa-solid fa-scroll"></i><span>提示词</span>
        </router-link>
        <router-link
          to="/diagnostics"
          class="nav-item ink-nav-item"
          :class="{ active: currentRoute.startsWith('/diagnostics') }"
        >
          <i class="fa-solid fa-stethoscope"></i><span>诊断</span>
        </router-link>
        <a
          v-if="devTestingUrl"
          :href="devTestingUrl"
          target="_blank"
          rel="noopener"
          class="nav-item ink-nav-item"
          title="开发测试台（需 pnpm dev:testing）"
        >
          <i class="fa-solid fa-flask-vial"></i><span>测试台</span>
          <i class="fa-solid fa-arrow-up-right-from-square external-icon"></i>
        </a>
      </div>
    </nav>

    <!-- Narrative OS 内核状态展示徽章 -->
    <button
      type="button"
      class="narrative-sidebar-card"
      :class="runtimeStateClass"
      @click="showRuntimeDetail"
      @dblclick="openDiagnostics"
    >
      <div class="status-indicator">
        <span class="pulse-dot"></span>
        <span class="status-name">织机内核</span>
        <span class="status-tag">{{ runtimeStatusLabel }}</span>
      </div>
    </button>

    <div class="footer-links">
      <router-link
        to="/settings/general"
        class="nav-item footer-item ink-nav-item"
        :class="{ active: currentRoute === '/settings/general' }"
      >
        <i class="fa-solid fa-sliders"></i><span>通用设置</span>
      </router-link>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import { useNarrativeStatus } from '@/services/narrative-os-client'
import { useActiveProjectScope } from '@/composables/useActiveProjectScope'
import BrandLogo from '@/components/BrandLogo.vue'

const props = defineProps<{
  mobileOpen?: boolean
  collapsed?: boolean
}>()

const emit = defineEmits<{
  (e: 'close-mobile'): void
}>()

const { state: health, startPolling } = useNarrativeStatus()
const runtimeAvailable = computed(() => health.status === 'HEALTHY' || health.status === 'DEGRADED')
const runtimeCapabilityReady = computed(() => health.status === 'HEALTHY')
const runtimeStateClass = computed(() => {
  if (health.status === 'HEALTHY') return 'connected'
  if (health.status === 'DEGRADED') return 'degraded'
  if (health.status === 'RECONNECTING') return 'reconnecting'
  return 'offline'
})
const runtimeStatusLabel = computed(() => {
  if (health.status === 'HEALTHY') return '已连接'
  if (health.status === 'DEGRADED') return '能力未就绪'
  if (health.status === 'RECONNECTING') return '重连中'
  if (health.status === 'STALE_SESSION') return '会话失效'
  return '不可用'
})
const runtimeReasonLabel = (reason: string) => ({
  AUTHORITY_NOT_READY: 'Authority 未就绪',
  MODEL_PROFILE_MISSING: '没有活动模型配置',
  MODEL_PROFILE_DISABLED: '活动模型已禁用',
  MODEL_CREDENTIAL_MISSING: '模型凭据缺失',
  MODEL_ENDPOINT_INVALID: '模型端点无效',
} as Record<string, string>)[reason] || reason
const runtimeDetail = computed(() => {
  if (!runtimeAvailable.value) return 'Runtime 当前不可用，Authority 操作会保持禁用。'
  if (!runtimeCapabilityReady.value) return (health.reasons || []).map(runtimeReasonLabel).join('；') || 'Runtime 已连接，但部分能力未就绪。'
  return 'Runtime 与模型配置已就绪。网络连接验证由模型页面主动测试，不在健康轮询中调用付费模型。'
})

onMounted(() => {
  startPolling(8000)
})

const route = useRoute()
const router = useRouter()
const { state: activeProject, hasActiveProject } = useActiveProjectScope(route)
const currentRoute = computed(() => route.path)
const devTestingUrl = import.meta.env.DEV
  ? (import.meta.env.VITE_DEV_TESTING_UI_URL as string | undefined) ?? null
  : null

const projectItems = computed(() => hasActiveProject.value ? [
  { label: '设定', match: '/design', icon: 'fa-solid fa-cube', to: `/project/${activeProject.projectId}/${activeProject.branchId}/design` },
  { label: '规划', match: '/plan', icon: 'fa-solid fa-diagram-project', to: `/project/${activeProject.projectId}/${activeProject.branchId}/plan` },
  { label: '写作', match: '/write', icon: 'fa-solid fa-feather-pointed', to: `/project/${activeProject.projectId}/${activeProject.branchId}/write` },
  { label: '探索', match: '/explore', icon: 'fa-solid fa-compass', to: `/project/${activeProject.projectId}/${activeProject.branchId}/explore` },
  { label: '审核', match: '/review', icon: 'fa-solid fa-list-check', to: `/project/${activeProject.projectId}/${activeProject.branchId}/review` },
] : [])

const isProjectItemActive = (match: string) => {
  if (match === '/design' && route.name === 'NarrativeWorkspace') return true
  return currentRoute.value.includes(match)
}

const showRuntimeDetail = async () => {
  try {
    await ElMessageBox.alert(runtimeDetail.value, `Runtime：${runtimeStatusLabel.value}`, {
      confirmButtonText: '打开诊断',
      cancelButtonText: '关闭',
      showCancelButton: true,
      type: runtimeCapabilityReady.value ? 'success' : runtimeAvailable.value ? 'warning' : 'error',
    })
    await router.push('/diagnostics')
  } catch {
    // Closing the dialog is a no-op.
  }
}
const openDiagnostics = () => { void router.push('/diagnostics') }
const handleSidebarClick = (event: MouseEvent) => {
  if (!props.mobileOpen) return
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('.nav-item')) {
    emit('close-mobile')
  }
}
</script>

<style scoped lang="scss">
.sidebar-container {
  width: 216px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--nos-surface-1);
  border-right: 1px solid var(--nos-border);
  position: relative;
  z-index: 20;
  padding: 14px 10px 12px;
  overflow: hidden;
  transition: width 0.2s var(--nos-ease), padding 0.2s var(--nos-ease), border-color 0.2s var(--nos-ease);

  &.is-collapsed {
    width: 0;
    padding-left: 0;
    padding-right: 0;
    border-right-color: transparent;
    pointer-events: none;
  }
}

.logo-section {
  padding: 4px 8px 14px;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  border-bottom: 1px solid var(--nos-border-subtle);

  .logo-icon {
    width: 32px;
    height: 32px;
    flex: 0 0 32px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    box-shadow: var(--nos-shadow-xs);

    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
  }

  .brand-copy {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .logo-text {
    font-size: 16px;
    font-weight: 700;
    font-family: var(--nos-font-manuscript);
    line-height: 1.15;
    letter-spacing: 0.04em;
    color: var(--nos-text-primary);
    white-space: nowrap;
  }

  .brand-subtitle {
    font-size: 11px;
    font-weight: 400;
    line-height: 1.2;
    color: var(--nos-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

.nav-section {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 2px;
}

.nav-group {
  margin-bottom: 6px;
}

.nav-group-title {
  margin: 10px 10px 6px;
  color: var(--nos-text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-item {
  display: flex;
  align-items: center;
  height: 34px;
  padding: 0 10px;
  margin-bottom: 2px;
  border-radius: var(--nos-radius-sm);
  color: var(--nos-text-secondary);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  text-align: left;
  transition: background-color 0.14s ease, color 0.14s ease;
  cursor: pointer;
  position: relative;
  width: 100%;
  font-family: inherit;
  white-space: nowrap;

  i {
    width: 16px;
    text-align: center;
    font-size: 13px;
    color: var(--nos-text-muted);
    flex-shrink: 0;
  }

  span {
    margin-left: 9px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .external-icon {
    margin-left: auto;
    font-size: 10px;
    opacity: 0.55;
  }

  &:hover:not(.active) {
    color: var(--nos-text-primary);
    background: var(--nav-hover-bg);

    i {
      color: var(--nos-text-primary);
    }
  }

  &.active {
    color: var(--nav-active-color);
    background: var(--nav-active-bg);
    font-weight: 600;

    i {
      color: var(--nav-active-color);
    }
  }
}

.menu-divider {
  margin: 10px 8px;
  border-top: 1px solid var(--nos-border-subtle);
}

.narrative-sidebar-card {
  margin: 10px 2px 8px;
  padding: 8px 10px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 11px;
  width: calc(100% - 4px);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;

  &:hover {
    border-color: var(--nos-border-strong);
  }

  .status-indicator {
    display: flex;
    align-items: center;
    gap: 7px;

    .pulse-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    .status-name {
      font-weight: 600;
      font-size: 12px;
      color: var(--nos-text-primary);
      white-space: nowrap;
    }

    .status-tag {
      margin-left: auto;
      font-size: 10px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: var(--nos-radius-xs);
      white-space: nowrap;
    }
  }

  &.connected {
    border-color: var(--state-success-border);
    background: var(--state-success-surface);

    .pulse-dot {
      background: var(--state-success);
    }

    .status-tag {
      background: color-mix(in srgb, var(--state-success) 16%, transparent);
      color: var(--state-success-on);
    }
  }

  &.degraded,
  &.reconnecting {
    border-color: var(--state-warning-border);
    background: var(--state-warning-surface);

    .pulse-dot {
      background: var(--state-warning);
    }

    .status-tag {
      background: color-mix(in srgb, var(--state-warning) 16%, transparent);
      color: var(--state-warning-on);
    }
  }

  &.offline {
    border-color: var(--state-danger-border);
    background: var(--state-danger-surface);

    .pulse-dot {
      background: var(--state-danger);
    }

    .status-tag {
      background: color-mix(in srgb, var(--state-danger) 16%, transparent);
      color: var(--state-danger-on);
    }
  }
}

.footer-links {
  padding: 8px 2px 0;
  border-top: 1px solid var(--nos-border-subtle);

  .footer-item {
    margin-bottom: 0;
  }
}

@media (max-width: 1024px) {
  :global(body.web-runtime .sidebar-container) {
    position: fixed;
    top: 0;
    bottom: 0;
    left: 0;
    z-index: 90;
    width: min(260px, calc(100vw - 64px)) !important;
    padding: 16px 12px !important;
    background: var(--nos-surface-1);
    box-shadow: var(--nos-shadow-lg);
    transform: translateX(-104%);
    visibility: hidden;
    opacity: 0;
    pointer-events: none !important;
  }

  :global(body.web-runtime .sidebar-container.mobile-open) {
    transform: translateX(0);
    visibility: visible;
    opacity: 1;
    pointer-events: auto !important;
    transition: transform 0.2s var(--nos-ease), opacity 0.16s ease;
  }
}
</style>
