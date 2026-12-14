<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useNarrativeStatus } from '@/services/narrative-os-client'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkingContextStore } from '@/stores/working-context'
import { useActiveProjectScope } from '@/composables/useActiveProjectScope'
import { useAppConfigStore } from '@/stores/app-config'

const route = useRoute()
const router = useRouter()
const { state: health } = useNarrativeStatus()
const piStore = usePiWorkbenchStore()
const workingContextStore = useWorkingContextStore()
const appConfig = useAppConfigStore()
const { state: activeProject, hasActiveProject } = useActiveProjectScope(route)

const activeSession = computed(() => piStore.activeSession)
const hasLease = computed(() => piStore.currentHasWriterLease)
const dockVisible = computed(() => piStore.dockVisible)

/** In author mode, stay invisible when healthy; only surface a gentle notice when degraded/offline. */
const shouldRenderBar = computed(() => appConfig.developerMode || health.status !== 'HEALTHY')

const roleLabelMap: Record<string, string> = {
  ARCHITECT: '设定构思',
  PLANNER: '大纲规划',
  WRITER: '执笔',
  CRITIC: '审稿',
  EXTRACTOR: '记忆整理',
  REVISION_ANALYST: '修订分析',
  RESEARCHER: '资料梳理',
  DIRECTOR_ROUTER: '智能统筹',
}

const activeRoleLabel = computed(() => {
  const role = activeSession.value?.defaultRole
  return role ? (roleLabelMap[role] ?? role) : ''
})

const healthLabel = computed(() => {
  if (health.status === 'HEALTHY') return '已连接'
  if (health.status === 'DEGRADED') return '尚未配置模型'
  if (health.status === 'RECONNECTING') return '本地服务重连中'
  if (health.status === 'STALE_SESSION') return '会话已刷新，请重载页面'
  return '本地服务未连接'
})

const projectDisplayName = computed(() => {
  if (activeProject.projectTitle) return activeProject.projectTitle
  return activeProject.projectId ? `${activeProject.projectId.slice(0, 10)}…` : ''
})

const toggleDock = () => {
  piStore.toggleDock()
}

const openStatusTarget = () => {
  if (appConfig.developerMode) {
    void router.push('/diagnostics')
  } else {
    void router.push('/settings/general')
  }
}
</script>

<template>
  <footer v-if="shouldRenderBar" class="nos-status-bar" :class="{ 'author-alert-bar': !appConfig.developerMode }">
    <template v-if="appConfig.developerMode">
      <div v-if="hasActiveProject" class="nos-status-item project-crumb" :title="`${activeProject.projectTitle || activeProject.projectId} (${activeProject.branchId})`">
        <i class="fa-solid fa-book-open"></i>
        <span class="crumb-name">{{ projectDisplayName }}</span>
      </div>

      <div class="nos-status-item">
        <i class="fa-solid fa-code-compare"></i>
        <span class="font-mono">草稿 v{{ workingContextStore.workingVersion }}</span>
      </div>

      <div v-if="activeSession" class="nos-status-item pi-session-pill">
        <i class="fa-solid fa-wand-magic-sparkles"></i>
        <span class="session-title-short">{{ activeSession.title }}</span>
        <span v-if="activeRoleLabel" class="role-chip">{{ activeRoleLabel }}</span>
        <span v-if="hasLease" class="lease-status active">● 写入中</span>
        <span v-else class="lease-status">○ 观察</span>
      </div>

      <div class="nos-status-spacer"></div>

      <button type="button" class="nos-status-item clickable" title="查看系统诊断" @click="openStatusTarget">
        <span class="health-dot" :class="health.status.toLowerCase()"></span>
        <span>服务：{{ healthLabel }}</span>
      </button>

      <button type="button" class="nos-status-item clickable toggle-dock-btn" @click="toggleDock">
        <i class="fa-solid fa-table-columns"></i>
        <span>{{ dockVisible ? '收起 AI 助手' : '展开 AI 助手' }}</span>
      </button>
    </template>

    <template v-else>
      <button type="button" class="nos-status-item clickable" @click="openStatusTarget">
        <span class="health-dot" :class="health.status.toLowerCase()"></span>
        <span>{{ health.status === 'DEGRADED' ? 'AI 模型尚未配置，点击前往「设置」完成配置' : '本地服务重连中，正文草稿将暂存在当前页面…' }}</span>
      </button>
      <div class="nos-status-spacer"></div>
    </template>
  </footer>
</template>

<style scoped lang="scss">
.nos-status-bar {
  height: 28px;
  min-height: 28px;
  background-color: var(--nos-surface-2);
  border-top: 1px solid var(--nos-border);
  display: flex;
  align-items: center;
  padding: 0 12px;
  font-size: 11px;
  color: var(--nos-text-secondary);
  user-select: none;
  z-index: 25;
  gap: 2px;

  &.author-alert-bar {
    background-color: var(--state-warning-surface);
    border-top-color: var(--state-warning-border);
    color: var(--state-warning-on);
  }
}

.nos-status-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-right: 12px;
  min-width: 0;
  white-space: nowrap;

  i {
    font-size: 10px;
    color: var(--nos-text-muted);
  }

  &.clickable {
    cursor: pointer;
    background: transparent;
    border: none;
    color: inherit;
    padding: 3px 7px;
    border-radius: var(--nos-radius-xs);
    margin-right: 4px;
    font-family: inherit;
    font-size: 11px;
    transition: background-color 0.14s ease, color 0.14s ease;

    &:hover {
      background-color: var(--nos-surface-3);
      color: var(--nos-text-primary);
    }
  }
}

.project-crumb .crumb-name {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
  color: var(--nos-text-primary);
}

.session-title-short {
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-chip {
  padding: 1px 5px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-size: 10px;
  font-weight: 600;
}

.nos-status-spacer {
  flex: 1;
}

.health-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--nos-text-muted);

  &.healthy { background-color: var(--nos-success); }
  &.degraded { background-color: var(--nos-warning); }
  &.reconnecting { background-color: var(--nos-warning); }
  &.offline,
  &.stale_session,
  &.unhealthy { background-color: var(--nos-danger); }
}

.lease-status {
  font-size: 10px;
  color: var(--nos-text-muted);

  &.active {
    color: var(--nos-success);
    font-weight: 600;
  }
}

@media (max-width: 900px) {
  .pi-session-pill {
    display: none;
  }
}
</style>
