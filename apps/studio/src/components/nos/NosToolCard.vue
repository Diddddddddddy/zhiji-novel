<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{
  name: string
  toolCallId: string
  args?: Record<string, unknown>
  result?: unknown
  status: 'running' | 'success' | 'error'
  error?: string
}>()

const expanded = ref(false)
const toggle = () => {
  expanded.value = !expanded.value
}
</script>

<template>
  <div class="nos-tool-card" :class="status">
    <div class="tool-header" @click="toggle">
      <div class="tool-title">
        <i class="fa-solid fa-terminal tool-icon"></i>
        <span class="tool-name">{{ name }}</span>
        <span class="tool-id">{{ toolCallId.slice(0, 8) }}</span>
      </div>
      <div class="tool-status">
        <span v-if="status === 'running'" class="status-badge running">
          <i class="fa-solid fa-spinner fa-spin"></i> 执行中
        </span>
        <span v-else-if="status === 'success'" class="status-badge success">
          <i class="fa-solid fa-check"></i> 完成
        </span>
        <span v-else class="status-badge error">
          <i class="fa-solid fa-circle-exclamation"></i> 失败
        </span>
        <i class="fa-solid" :class="expanded ? 'fa-chevron-up' : 'fa-chevron-down'"></i>
      </div>
    </div>

    <div v-if="expanded" class="tool-body">
      <div v-if="args && Object.keys(args).length > 0" class="tool-section">
        <div class="section-label">参数:</div>
        <pre class="tool-pre font-mono">{{ JSON.stringify(args, null, 2) }}</pre>
      </div>

      <div v-if="result" class="tool-section">
        <div class="section-label">返回结果:</div>
        <pre class="tool-pre font-mono">{{ typeof result === 'string' ? result : JSON.stringify(result, null, 2) }}</pre>
      </div>

      <div v-if="error" class="tool-section error">
        <div class="section-label">错误信息:</div>
        <div class="error-msg font-mono">{{ error }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.nos-tool-card {
  margin: var(--nos-space-2) 0;
  border-radius: var(--nos-radius-md);
  background-color: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-size: 12px;
  overflow: hidden;

  &.running {
    border-color: rgba(59, 130, 246, 0.4);
  }
  &.error {
    border-color: rgba(239, 68, 68, 0.4);
  }
}

.tool-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--nos-space-2) var(--nos-space-3);
  cursor: pointer;
  user-select: none;
  background-color: var(--nos-surface-3);

  &:hover {
    filter: brightness(1.05);
  }
}

.tool-title {
  display: flex;
  align-items: center;
  gap: var(--nos-space-2);
}

.tool-icon {
  font-size: 11px;
  color: var(--nos-text-muted);
}

.tool-name {
  font-weight: 600;
  color: var(--nos-text-primary);
  font-family: var(--nos-font-mono);
}

.tool-id {
  color: var(--nos-text-muted);
  font-size: 10px;
  font-family: var(--nos-font-mono);
}

.tool-status {
  display: flex;
  align-items: center;
  gap: var(--nos-space-2);
  font-size: 11px;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: var(--nos-radius-sm);

  &.running {
    color: var(--nos-accent);
    background: var(--nos-accent-bg);
  }
  &.success {
    color: var(--nos-success);
    background: rgba(16, 185, 129, 0.12);
  }
  &.error {
    color: var(--nos-danger);
    background: rgba(239, 68, 68, 0.12);
  }
}

.tool-body {
  padding: var(--nos-space-2) var(--nos-space-3);
  border-top: 1px solid var(--nos-border);
  background-color: var(--nos-surface-2);
}

.tool-section {
  margin-bottom: var(--nos-space-2);
  &:last-child {
    margin-bottom: 0;
  }
}

.section-label {
  font-size: 11px;
  color: var(--nos-text-secondary);
  margin-bottom: 2px;
}

.tool-pre {
  margin: 0;
  padding: var(--nos-space-2);
  background-color: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  color: var(--nos-text-primary);
  font-size: 11px;
  line-height: 1.4;
  overflow-x: auto;
  max-height: 240px;
}

.error-msg {
  color: var(--nos-danger);
  font-size: 11px;
  padding: var(--nos-space-1);
}
</style>
