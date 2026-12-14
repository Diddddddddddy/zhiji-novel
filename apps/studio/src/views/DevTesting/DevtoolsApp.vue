<template>
  <div class="devtools-shell">
    <header class="devtools-header">
      <div class="title-block">
        <div class="eyebrow">
          <span class="local-badge">本地开发测试</span>
          <span>不建立第二套故事 Authority</span>
        </div>
        <h1>Narrative OS 开发测试台</h1>
        <p>目录、历史证据、隔离运行、Pi 会话与决策关联、人工复测</p>
      </div>
      <div class="status-block">
        <div class="status-line">
          <span class="status-dot" :class="store.online ? 'online' : 'offline'"></span>
          <strong>{{ store.online ? '执行服务在线' : '执行服务离线' }}</strong>
          <span v-if="store.health" class="active-runs">· 活动运行 {{ store.health.activeRuns }}</span>
        </div>
        <div v-if="store.health" class="root-line font-mono" :title="store.health.root">{{ store.health.root }}</div>
        <div v-else-if="store.healthError" class="root-line error">{{ store.healthError }}</div>
        <div class="status-actions">
          <span class="tz-note font-mono">Asia/Shanghai</span>
          <el-button size="small" @click="refresh">刷新状态</el-button>
          <HeaderThemeSwitcher />
        </div>
      </div>
    </header>

    <nav class="devtools-nav">
      <router-link to="/testing/catalog"><i class="fa-solid fa-layer-group"></i> 测试目录</router-link>
      <router-link to="/testing/runs"><i class="fa-solid fa-clock-rotate-left"></i> 运行与历史</router-link>
      <router-link to="/testing/workspaces"><i class="fa-solid fa-window-restore"></i> 交互现场</router-link>
      <span class="nav-spacer"></span>
      <span class="nav-note font-mono" v-if="store.catalog">
        已发现 {{ store.catalog.counts.discoveredFiles }} 文件 / {{ store.catalog.counts.discoveredCases }} 案例
      </span>
    </nav>

    <main class="devtools-main">
      <router-view />
    </main>

    <footer class="devtools-footer">
      测试台与被测 Runtime/Studio 分开运行；关闭、重启或崩溃不影响历史结果查看。测试结果不是 Canon，人工 PASS 不是知识候选确认。
    </footer>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { useDevTestingStore } from '@/stores/dev-testing'
import HeaderThemeSwitcher from '@/layouts/components/HeaderThemeSwitcher.vue'

const store = useDevTestingStore()
let timer: number | null = null

const refresh = async () => {
  await Promise.all([store.refreshHealth(), store.loadCatalog(true), store.loadSources(), store.loadCapabilities()])
}

onMounted(async () => {
  await refresh()
  timer = window.setInterval(() => { void store.refreshHealth() }, 5000)
})
onBeforeUnmount(() => { if (timer !== null) window.clearInterval(timer) })
</script>

<style scoped lang="scss">
.devtools-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--nos-surface-0);
  color: var(--nos-text-primary);
  font-family: var(--nos-font-ui);
}

.devtools-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 20px;
  padding: 18px 28px;
  border-bottom: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--nos-text-secondary);
  font-size: 12px;
}

.local-badge {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
  border: 1px solid var(--state-warning-border);
  border-radius: var(--nos-radius-pill);
  padding: 2px 10px;
  font-size: 11px;
  font-weight: 600;
}

h1 {
  margin: 7px 0 4px;
  font-size: 22px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
  color: var(--nos-text-primary);
}

p {
  margin: 0;
  color: var(--nos-text-secondary);
  font-size: 13px;
}

.status-block {
  min-width: 280px;
  text-align: right;
  font-size: 12px;
}

.status-line {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 7px;
}

.active-runs {
  color: var(--nos-text-secondary);
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--state-danger);

  &.online {
    background: var(--state-success);
  }
}

.root-line {
  margin-top: 5px;
  color: var(--nos-text-muted);
  font-size: 11px;
  word-break: break-all;

  &.error {
    color: var(--state-danger);
  }
}

.status-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.tz-note {
  color: var(--nos-text-muted);
  font-size: 11px;
}

.devtools-nav {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 28px;
  background: var(--nos-surface-2);
  border-bottom: 1px solid var(--nos-border);
}

.devtools-nav a {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 12px;
  color: var(--nos-text-secondary);
  text-decoration: none;
  border-radius: var(--nos-radius-sm);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 500;
  transition: all 0.14s ease;

  &:hover:not(.router-link-active) {
    background: var(--nos-surface-3);
    color: var(--nos-text-primary);
  }

  &.router-link-active {
    background: var(--nos-accent-bg);
    color: var(--nos-accent);
    border-color: var(--nos-accent-border);
    font-weight: 600;
  }
}

.nav-spacer { flex: 1; }
.nav-note { color: var(--nos-text-muted); font-size: 11px; }

.devtools-main {
  flex: 1;
  padding: 20px 28px 40px;
  max-width: 1440px;
  width: 100%;
  margin: 0 auto;
}

.devtools-footer {
  padding: 12px 28px;
  border-top: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-muted);
  font-size: 12px;
}
</style>
