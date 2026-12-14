<template>
  <section class="runs-page">
    <header class="page-head">
      <div>
        <h2>运行与历史</h2>
        <p>新运行与导入的历史结果统一列表；历史 RUNNING 无终态显示为 INTERRUPTED，不归为 passed。</p>
      </div>
      <div class="head-actions">
        <el-button size="small" :loading="store.loading" @click="importHistory">导入历史来源</el-button>
        <el-button size="small" @click="refresh">刷新</el-button>
      </div>
    </header>

    <div class="filters fusion-card">
      <el-select v-model="filters.moduleId" placeholder="全部模块" clearable size="small" @change="refresh">
        <el-option v-for="module in store.modules" :key="module.moduleId" :label="module.title" :value="module.moduleId" />
      </el-select>
      <el-select v-model="filters.mode" placeholder="全部方式" clearable size="small" @change="refresh">
        <el-option v-for="mode in modes" :key="mode" :label="mode" :value="mode" />
      </el-select>
      <el-select v-model="filters.executionState" placeholder="全部状态" clearable size="small" @change="refresh">
        <el-option v-for="state in states" :key="state" :label="state" :value="state" />
      </el-select>
      <el-select v-model="filters.verdict" placeholder="全部结论" clearable size="small" @change="refresh">
        <el-option v-for="verdict in verdicts" :key="verdict" :label="verdict" :value="verdict" />
      </el-select>
      <span class="total">共 {{ store.runsTotal }} 次运行</span>
    </div>

    <el-alert v-if="store.error" type="error" :title="store.error" :closable="false" show-icon />

    <div class="run-table fusion-card" v-loading="store.loading">
      <div class="run-row run-head">
        <span>运行</span><span>方式</span><span>状态</span><span>结论</span><span>计数</span><span>开始</span><span></span>
      </div>
      <div v-for="run in store.runs" :key="run.runId" class="run-row" @click="openRun(run.runId)">
        <span class="run-title">
          <strong>{{ run.title }}</strong>
          <small>{{ run.origin === 'IMPORTED' ? '历史导入' : run.runId }}</small>
        </span>
        <span><el-tag size="small" effect="plain">{{ run.mode }}</el-tag></span>
        <span><el-tag size="small" :type="stateType(run.executionState)">{{ run.executionState }}</el-tag></span>
        <span><el-tag size="small" :type="verdictType(run.verdict)">{{ run.verdict ?? '—' }}</el-tag></span>
        <span class="counts">{{ run.counts.passed }}/{{ run.counts.total }} · 失败 {{ run.counts.failed }} · 未执行 {{ run.counts.notRun }}</span>
        <span class="time">{{ formatTime(run.startedAt) }}</span>
        <span class="row-actions" @click.stop>
          <el-button v-if="isActive(run)" size="small" type="warning" plain @click="cancel(run)">取消</el-button>
          <el-button size="small" text @click="openRun(run.runId)">详情</el-button>
        </span>
      </div>
      <p v-if="!store.runs.length" class="empty">还没有运行或导入记录。先导入历史来源，或从测试目录创建计划。</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, reactive } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useDevTestingStore } from '@/stores/dev-testing'
import type { TestRun, Verdict } from '@narrative-os/contracts/dev-testing'

const store = useDevTestingStore()
const router = useRouter()
const modes = ['FIXTURE', 'BROWSER_FIXTURE', 'BROWSER_MODEL', 'MODEL_EVALUATION', 'COMPONENT_REPLAY', 'MANUAL', 'DESKTOP', 'STATIC']
const states = ['QUEUED', 'PREPARING', 'RUNNING', 'FINALIZING', 'FINISHED', 'CANCELLING', 'CANCELLED', 'INTERRUPTED']
const verdicts = ['PASS', 'FAIL', 'PARTIAL', 'INCONCLUSIVE', 'ENVIRONMENT_ERROR', 'NOT_TESTED']
const filters = reactive({ moduleId: '', mode: '', executionState: '', verdict: '' })

const refresh = async () => { await store.loadRuns({ ...filters }) }
const importHistory = async () => {
  await store.importAll()
  if (store.error) ElMessage.error(store.error)
  else ElMessage.success('历史来源已登记并导入为只读运行')
}
const openRun = (runId: string) => { void router.push('/testing/runs/' + runId) }
const cancel = async (run: TestRun) => {
  try {
    await (await import('@/services/dev-testing-client')).devTestingClient.cancel(run.runId)
    ElMessage.success('已请求取消；已落盘结果保留')
    await refresh()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  }
}
const isActive = (run: TestRun) => ['QUEUED', 'PREPARING', 'RUNNING', 'FINALIZING', 'CANCELLING'].includes(run.executionState)
const stateType = (state: string) => state === 'FINISHED' ? 'success' : state === 'RUNNING' || state === 'PREPARING' || state === 'QUEUED' ? 'primary' : state === 'CANCELLED' || state === 'INTERRUPTED' ? 'info' : 'warning'
const verdictType = (verdict: Verdict | null) => verdict === 'PASS' ? 'success' : verdict === 'FAIL' ? 'danger' : verdict === 'PARTIAL' ? 'warning' : verdict === 'ENVIRONMENT_ERROR' ? 'danger' : 'info'
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'

onMounted(async () => {
  await Promise.all([store.loadCatalog(), store.loadRuns({ ...filters })])
})
</script>

<style scoped lang="scss">
.runs-page { display: flex; flex-direction: column; gap: 14px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; }
h2 { margin: 0 0 4px; font-size: 18px; }
p { margin: 0; color: var(--ink-sec); font-size: 12px; }
.head-actions { display: flex; gap: 8px; }
.filters { display: flex; gap: 10px; align-items: center; padding: 12px; flex-wrap: wrap; }
.total { margin-left: auto; color: var(--ink-sec); font-size: 12px; }
.run-table { padding: 0 14px; overflow: auto; }
.run-row { display: grid; grid-template-columns: minmax(220px, 2fr) 110px 110px 100px minmax(170px, 1.2fr) 160px 110px; gap: 10px; align-items: center; padding: 11px 4px; border-bottom: 1px solid var(--ui-border); font-size: 12px; cursor: pointer; }
.run-row:hover { background: var(--bg-hover, rgba(127,127,127,.06)); }
.run-head { color: var(--ink-sec); font-size: 11px; cursor: default; }
.run-title strong { display: block; font-size: 13px; margin-bottom: 2px; }
.run-title small { color: var(--ink-sec); font-family: var(--font-mono, monospace); }
.counts, .time { color: var(--ink-sec); }
.row-actions { text-align: right; }
.empty { padding: 26px 8px; color: var(--ink-sec); }
</style>
