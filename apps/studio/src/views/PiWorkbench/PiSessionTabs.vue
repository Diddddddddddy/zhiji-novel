<script setup lang="ts">
import { computed } from 'vue'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useWorkingContextStore } from '@/stores/working-context'
import { useAppConfigStore } from '@/stores/app-config'
import type { PiSessionRecord } from '@narrative-os/studio/http'

const store = usePiWorkbenchStore()
const workingContextStore = useWorkingContextStore()
const appConfig = useAppConfigStore()

const sessions = computed(() => store.sessions)
const activeId = computed(() => store.activeSessionId)
const hasLease = computed(() => store.currentHasWriterLease)

const select = (session: PiSessionRecord) => {
  store.selectSession(session.sessionId)
}

const createNew = () => {
  void store.createSession({
    projectId: workingContextStore.projectId,
    branchId: workingContextStore.branchId,
    defaultRole: store.currentRole
  })
}

const fork = (session: PiSessionRecord) => {
  store.forkSession(session.sessionId, `${session.title} (Fork)`)
}

const close = (sessionId: string, e: MouseEvent) => {
  e.stopPropagation()
  store.closeSession(sessionId)
}
</script>

<template>
  <div class="pi-session-tabs">
    <div class="tabs-scroll">
      <div
        v-for="s in sessions"
        :key="s.sessionId"
        class="session-tab"
        :class="{ active: s.sessionId === activeId }"
        @click="select(s)"
      >
        <span class="role-dot" :class="(s.defaultRole ?? 'architect').toLowerCase()"></span>
        <span class="tab-title">{{ s.title }}</span>
        <button
          type="button"
          class="tab-close-btn"
          title="关闭会话"
          @click="close(s.sessionId, $event)"
        >
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <button type="button" class="tab-add-btn" title="新建对话" @click="createNew">
        <i class="fa-solid fa-plus"></i>
      </button>
    </div>

    <div v-if="appConfig.developerMode" class="tabs-actions">
      <div v-if="activeId" class="lease-badge" :class="{ held: hasLease }">
        <span class="lease-indicator"></span>
        <span class="lease-text">{{ hasLease ? '独占写入' : '只读视角' }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.pi-session-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 38px;
  background-color: var(--nos-surface-2);
  border-bottom: 1px solid var(--nos-border);
  padding: 0 8px;
  user-select: none;
  gap: 6px;
}

.tabs-scroll {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  flex: 1;
  min-width: 0;
}

.session-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  font-size: 12px;
  color: var(--nos-text-secondary);
  background-color: transparent;
  border: 1px solid transparent;
  border-radius: var(--nos-radius-sm);
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;

  &:hover:not(.active) {
    background-color: var(--nos-surface-3);
    color: var(--nos-text-primary);
  }

  &.active {
    background-color: var(--nos-surface-1);
    border-color: var(--nos-border);
    color: var(--nos-text-primary);
    font-weight: 600;
    box-shadow: var(--nos-shadow-xs);
  }
}

.role-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;

  &.architect { background-color: var(--nos-ns-design); }
  &.planner { background-color: var(--nos-ns-plan); }
  &.writer { background-color: var(--nos-ns-source); }
  &.critic { background-color: var(--nos-ns-soft); }
  &.director { background-color: var(--nos-ns-canon); }
  &.inspector { background-color: var(--nos-ns-evidence); }
  &.librarian { background-color: var(--nos-ns-knowledge); }
}

.tab-title {
  max-width: 132px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tab-close-btn {
  background: transparent;
  border: none;
  color: var(--nos-text-muted);
  cursor: pointer;
  padding: 2px 3px;
  font-size: 10px;
  border-radius: 3px;
  opacity: 0.65;
  transition: all 0.12s ease;

  &:hover {
    opacity: 1;
    color: var(--state-danger);
    background-color: var(--state-danger-surface);
  }
}

.tab-add-btn {
  background: transparent;
  border: 1px solid transparent;
  color: var(--nos-text-muted);
  cursor: pointer;
  width: 24px;
  height: 24px;
  border-radius: var(--nos-radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  flex-shrink: 0;
  transition: all 0.14s ease;

  &:hover {
    background-color: var(--nos-surface-3);
    color: var(--nos-text-primary);
  }
}

.tabs-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.lease-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-pill);
  font-size: 10px;
  font-weight: 600;
  color: var(--nos-text-muted);
  background-color: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  white-space: nowrap;

  &.held {
    color: var(--state-success-on);
    background-color: var(--state-success-surface);
    border-color: var(--state-success-border);
    .lease-indicator { background-color: var(--state-success); }
  }

  .lease-indicator {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background-color: var(--nos-text-muted);
  }
}
</style>
