<template>
  <section class="diagnostics">
    <header class="page-header">
      <div>
        <p class="eyebrow">Observability & Runtime Logs</p>
        <h1>系统诊断</h1>
        <p v-if="summary" class="summary-line">
          <span>共 <strong>{{ summary.logCount }}</strong> 条结构化日志</span>
          <span class="dot">·</span>
          <span :class="{ 'has-err': summary.errorCount24h > 0 }">近 24 小时 <strong>{{ summary.errorCount24h }}</strong> 个错误</span>
        </p>
      </div>
      <button type="button" class="ink-btn ink-btn-outline" @click="load">
        <i class="fa-solid fa-rotate"></i>
        <span>刷新</span>
      </button>
    </header>

    <div class="filters fusion-card">
      <div class="search-field">
        <i class="fa-solid fa-magnifying-glass"></i>
        <input v-model="search" placeholder="搜索 event code 或 message，回车过滤…" @keyup.enter="load" />
      </div>
      <select v-model="level" class="level-select" @change="load">
        <option value="">所有级别</option>
        <option v-for="item in levels" :key="item" :value="item">{{ item }}</option>
      </select>
      <button type="button" class="ink-btn ink-btn-primary ink-btn-sm" @click="load">查询</button>
    </div>

    <main class="fusion-card logs-card">
      <article v-for="event in logs" :key="event.id" class="log-row">
        <time class="log-time font-mono">{{ new Date(event.timestamp).toLocaleString() }}</time>
        <span class="level-pill font-mono" :class="event.level">{{ event.level }}</span>
        <div class="log-content">
          <div class="log-meta font-mono">{{ event.component }} · {{ event.eventCode }}</div>
          <p class="log-msg">{{ event.message }}</p>
          <pre v-if="event.safePayload" class="log-payload font-mono">{{ JSON.stringify(event.safePayload, null, 2) }}</pre>
        </div>
      </article>
      <div v-if="!logs.length" class="empty-state">
        <i class="fa-regular fa-file-lines"></i>
        <p>暂无匹配的系统日志。</p>
      </div>
    </main>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { narrativeOsClient } from '@/services/narrative-os-client'
import type { DiagnosticsSummary, SystemLogEvent } from '@narrative-os/studio/http'

const logs = ref<readonly SystemLogEvent[]>([])
const summary = ref<DiagnosticsSummary | null>(null)
const search = ref('')
const level = ref('')
const levels = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']

const load = async () => {
  try {
    ;[logs.value, summary.value] = await Promise.all([
      narrativeOsClient.querySystemLogs({
        search: search.value || undefined,
        level: (level.value || undefined) as any
      }),
      narrativeOsClient.getDiagnosticsSummary()
    ])
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

onMounted(() => void load())
</script>

<style scoped lang="scss">
.diagnostics {
  padding: 24px 28px 40px;
  min-height: 100%;
  color: var(--nos-text-primary);
  max-width: 1140px;
  margin: 0 auto;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 18px;
}

.eyebrow {
  margin: 0 0 4px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--nos-accent);
}

h1 {
  margin: 0 0 6px;
  font-size: 22px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
}

.summary-line {
  margin: 0;
  font-size: 13px;
  color: var(--nos-text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;

  .dot { opacity: 0.5; }
  .has-err strong { color: var(--state-danger); }
}

.filters {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 12px 14px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.search-field {
  flex: 1 1 260px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--nos-radius-sm);
  color: var(--nos-text-muted);

  &:focus-within {
    border-color: var(--nos-accent);
  }

  input {
    flex: 1;
    border: none;
    background: transparent;
    color: var(--nos-text-primary);
    height: 32px;
    font-size: 13px;
    outline: none;
  }
}

.level-select {
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--nos-text-primary);
  border-radius: var(--nos-radius-sm);
  font-size: 12px;
  outline: none;
}

.logs-card {
  padding: 4px 16px;
}

.log-row {
  padding: 12px 4px;
  border-bottom: 1px solid var(--nos-border-subtle);
  display: grid;
  grid-template-columns: 168px 66px minmax(0, 1fr);
  gap: 12px;
  align-items: start;

  &:last-child {
    border-bottom: none;
  }
}

.log-time {
  font-size: 11px;
  color: var(--nos-text-muted);
  padding-top: 2px;
}

.level-pill {
  display: inline-flex;
  justify-content: center;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: var(--nos-radius-xs);
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);

  &.ERROR, &.FATAL {
    background: var(--state-danger-surface);
    color: var(--state-danger-on);
  }
  &.WARN {
    background: var(--state-warning-surface);
    color: var(--state-warning-on);
  }
  &.INFO {
    background: var(--nos-accent-bg);
    color: var(--nos-accent);
  }
}

.log-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.log-meta {
  font-size: 11px;
  color: var(--nos-text-muted);
}

.log-msg {
  margin: 0;
  font-size: 13px;
  color: var(--nos-text-primary);
  line-height: 1.5;
}

.log-payload {
  margin: 4px 0 0;
  padding: 10px 12px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  font-size: 11px;
  line-height: 1.5;
  color: var(--nos-text-secondary);
  white-space: pre-wrap;
  overflow-x: auto;
}

.empty-state {
  padding: 40px 20px;
  text-align: center;
  color: var(--nos-text-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;

  i { font-size: 26px; opacity: 0.45; }
}

@media (max-width: 780px) {
  .diagnostics { padding: 16px; }
  .log-row { grid-template-columns: 1fr; gap: 6px; }
}
</style>
