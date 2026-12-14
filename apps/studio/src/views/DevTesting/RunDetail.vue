<template>
  <section class="run-page" v-if="run">
    <header class="page-head">
      <div>
        <button class="back-link" @click="router.push('/testing/runs')">← 返回运行列表</button>
        <h2>{{ run.title }}</h2>
        <div class="sub-line">
          <el-tag size="small" :type="stateType(run.executionState)">{{ run.executionState }}</el-tag>
          <el-tag size="small" :type="verdictType(run.verdict)">{{ run.verdict ?? '未定' }}</el-tag>
          <span>{{ run.mode }}</span>
          <span>{{ run.origin === 'IMPORTED' ? '历史导入' : 'Host 运行' }}</span>
          <code>{{ run.runId }}</code>
        </div>
      </div>
      <div class="head-actions">
        <el-button v-if="isActive" size="small" type="warning" plain @click="cancelRun">取消</el-button>
        <el-button v-if="run.mode === 'MODEL_EVALUATION'" size="small" @click="openDerivation">重评分 derivation</el-button>
        <el-button v-if="run.origin !== 'IMPORTED' && failedCaseIds.length" size="small" @click="rerunFailed">只复测失败项</el-button>
        <el-button size="small" :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon />

    <div class="summary-grid">
      <div class="summary-card fusion-card"><span>通过</span><strong>{{ run.counts.passed }}</strong><small>分母 {{ run.counts.denominator }}</small></div>
      <div class="summary-card fusion-card"><span>失败</span><strong class="danger">{{ run.counts.failed }}</strong><small>未执行 {{ run.counts.notRun }}</small></div>
      <div class="summary-card fusion-card"><span>不确定</span><strong>{{ run.counts.inconclusive }}</strong><small>环境错误 {{ run.counts.environmentErrors }}</small></div>
      <div class="summary-card fusion-card"><span>耗时</span><strong>{{ durationLabel }}</strong><small>{{ formatTime(run.startedAt) }}</small></div>
      <div class="summary-card fusion-card wide"><span>源码身份</span><strong class="mono">{{ run.sourceIdentity.gitHead?.slice(0, 12) ?? 'unknown' }}</strong><small>dirty {{ run.sourceIdentity.dirty ?? 'unknown' }} · registry {{ run.sourceIdentity.registryVersion }}</small></div>
    </div>

    <div class="detail-layout">
      <div class="left-column">
        <section class="fusion-card block">
          <header class="block-head"><h3>计划与实际阶段</h3><span v-if="plan">计划 {{ plan.planId }}</span></header>
          <div v-if="plan" class="plan-steps">
            <div v-for="step in plan.steps" :key="step.stepId" class="plan-step">
              <strong>{{ step.title }}</strong>
              <span>{{ step.realModel ? '真实模型' : '无真实模型' }} · 产物 {{ step.expectedArtifacts.join(', ') || '—' }}</span>
            </div>
          </div>
          <p v-else class="muted">历史导入运行没有可重建的执行计划。</p>
          <div class="tag-row">
            <el-tag v-for="warning in run.warnings" :key="warning" size="small" type="info">{{ warning }}</el-tag>
          </div>
          <p class="muted">计划创建后源码/registry/数据变化会在启动前核对；详情中的运行状态来自持久 manifest 与 event sequence。</p>
        </section>

        <section class="fusion-card block">
          <header class="block-head"><h3>案例</h3><span>{{ cases.length }} / {{ caseTotal }}</span></header>
          <div class="case-table">
            <div class="case-row case-head"><span>案例</span><span>结论</span><span>断言</span><span>耗时</span><span></span></div>
            <div v-for="item in cases" :key="item.caseId" class="case-row" @click="openCase(item.caseId)">
              <span class="case-title"><strong>{{ item.title }}</strong><small>{{ item.testId }}</small></span>
              <span><el-tag size="small" :type="verdictType(item.verdict)">{{ item.verdict }}</el-tag></span>
              <span>{{ item.assertions.filter(assertion => assertion.status === 'PASS').length }}/{{ item.assertions.length }}</span>
              <span>{{ item.durationMs === null ? '—' : Math.round(item.durationMs) + 'ms' }}</span>
              <span class="open-link">打开 →</span>
            </div>
            <p v-if="!cases.length" class="empty">该运行还没有案例结果。</p>
          </div>
          <div class="pager" v-if="caseTotal > caseLimit">
            <el-button size="small" :disabled="caseOffset === 0" @click="loadCases(caseOffset - caseLimit)">上一页</el-button>
            <span>{{ caseOffset + 1 }}–{{ Math.min(caseOffset + caseLimit, caseTotal) }} / {{ caseTotal }}</span>
            <el-button size="small" :disabled="caseOffset + caseLimit >= caseTotal" @click="loadCases(caseOffset + caseLimit)">下一页</el-button>
          </div>
        </section>
      </div>

      <aside class="right-column">
        <section class="fusion-card block">
          <header class="block-head"><h3>事件流</h3><span>{{ events.length }}</span></header>
          <div ref="eventBox" class="event-log">
            <div v-for="event in events.slice(-200)" :key="event.seq" class="event-row">
              <span class="seq">#{{ event.seq }}</span>
              <span class="event-type">{{ event.type }}</span>
              <span class="event-time">{{ formatTime(event.at) }}</span>
              <p>{{ event.message }}</p>
            </div>
            <p v-if="!events.length" class="empty">暂无事件。</p>
          </div>
          <p class="muted">SSE 使用 Last-Event-ID 重连去重；日志默认只显示当前阶段，完整 stdout/stderr 在案例证据中。</p>
        </section>

        <section class="fusion-card block">
          <header class="block-head"><h3>比较</h3></header>
          <el-select v-model="baselineRunId" size="small" placeholder="选择基线运行" filterable>
            <el-option v-for="candidate in comparableRuns" :key="candidate.runId" :label="candidate.title + ' · ' + (candidate.verdict ?? candidate.executionState)" :value="candidate.runId" />
          </el-select>
          <el-button size="small" :disabled="!baselineRunId" @click="compare">查看逐例差异</el-button>
          <p class="muted">不同 dataset/scorer 会先显示配置差异，不默认计算单一涨跌数字。</p>
        </section>
      </aside>
    </div>

    <el-dialog v-model="derivationDialog" title="重评分 derivation" width="640px">
      <p class="muted">复用本运行已持久化的响应和 gold，创建新的 derivation run；不调用模型、不覆盖旧结果。</p>
      <label class="field">
        <span>Dataset JSONL</span>
        <el-input v-model="derivationDataset" size="small" placeholder="tests/fixtures/semantic-quality/.../cases.jsonl" />
      </label>
      <template #footer>
        <el-button @click="derivationDialog = false">关闭</el-button>
        <el-button type="primary" :loading="derivationLoading" @click="createDerivation">创建 derivation</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="comparisonDialog" title="两轮比较" width="760px">
      <template v-if="comparison">
        <el-alert :type="comparison.comparable ? 'success' : 'warning'" :closable="false" show-icon :title="comparison.comparable ? '两轮口径一致' : '两轮口径不同，不能直接计算单一涨跌'">
          <div v-for="reason in comparison.reasons" :key="reason">{{ reason }}</div>
        </el-alert>
        <h4>配置差异</h4>
        <div v-if="comparison.configDiffs.length" class="diff-list">
          <div v-for="diff in comparison.configDiffs" :key="diff.field" class="diff-row"><strong>{{ diff.field }}</strong><span>{{ diff.base ?? 'unknown' }} → {{ diff.target ?? 'unknown' }}</span></div>
        </div>
        <p v-else class="muted">无配置差异。</p>
        <h4>严格 / 联合指标差异（{{ comparison.metricDiffs.length }}）</h4>
        <div class="diff-list metric-diffs">
          <div v-for="diff in comparison.metricDiffs.slice(0, 200)" :key="diff.caseId + diff.channel" class="diff-row">
            <strong>{{ diff.channel }}</strong>
            <span>{{ diff.kind }} · {{ diff.base ?? '—' }} → {{ diff.target ?? '—' }} <template v-if="diff.delta !== null">（Δ {{ diff.delta.toFixed(4) }}）</template> · {{ diff.status }}</span>
            <small>{{ diff.caseId }}</small>
          </div>
        </div>
        <h4>逐例差异</h4>
        <div class="diff-list">
          <div v-for="diff in comparison.caseDiffs" :key="diff.caseId" class="diff-row">
            <strong>{{ diff.testId }}</strong>
            <span>{{ diff.baseVerdict ?? 'not-run' }} → {{ diff.targetVerdict ?? 'not-run' }} {{ diff.changed ? '（变化）' : '' }}</span>
            <small>{{ diff.note ?? '' }}</small>
          </div>
        </div>
      </template>
    </el-dialog>
  </section>
  <section v-else class="fusion-card empty-state">
    <p>运行不存在或尚未加载。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { CaseResult, RunComparison, TestPlan, TestRun, Verdict } from '@narrative-os/contracts/dev-testing'
import { useDevTestingStore } from '@/stores/dev-testing'
import { devTestingClient } from '@/services/dev-testing-client'

const route = useRoute()
const router = useRouter()
const store = useDevTestingStore()
const run = ref<TestRun | null>(null)
const plan = ref<TestPlan | null>(null)
const cases = ref<CaseResult[]>([])
const caseTotal = ref(0)
const caseOffset = ref(0)
const caseLimit = 100
const events = ref<import('@narrative-os/contracts/dev-testing').RunEvent[]>([])
const eventBox = ref<HTMLElement | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const baselineRunId = ref('')
const comparison = ref<RunComparison | null>(null)
const comparisonDialog = ref(false)
const derivationDialog = ref(false)
const derivationLoading = ref(false)
const derivationDataset = ref('')
let controller: AbortController | null = null
let reconnectTimer: number | null = null

const runId = computed(() => String(route.params.runId ?? ''))
const isActive = computed(() => run.value ? ['QUEUED', 'PREPARING', 'RUNNING', 'FINALIZING', 'CANCELLING'].includes(run.value.executionState) : false)
const failedCaseIds = computed(() => cases.value.filter((item) => item.verdict === 'FAIL').map((item) => item.caseId))
const comparableRuns = computed(() => store.runs.filter((item) => item.runId !== runId.value && item.mode === run.value?.mode))
const durationLabel = computed(() => {
  if (!run.value?.startedAt) return '—'
  const end = run.value.finishedAt ? new Date(run.value.finishedAt).getTime() : Date.now()
  const start = new Date(run.value.startedAt).getTime()
  const seconds = Math.max(0, Math.round((end - start) / 1000))
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's'
})

const load = async () => {
  if (!runId.value) return
  loading.value = true
  try {
    const response = await devTestingClient.run(runId.value, caseOffset.value, caseLimit)
    run.value = response.run
    plan.value = response.plan
    if (response.plan?.selection.datasetId && !derivationDataset.value) derivationDataset.value = response.plan.selection.datasetId
    cases.value = response.cases as CaseResult[]
    caseTotal.value = response.caseTotal
    error.value = null
    await store.loadRuns()
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  } finally { loading.value = false }
  subscribe()
}
const loadCases = async (offset: number) => {
  if (!runId.value) return
  caseOffset.value = Math.max(0, offset)
  try {
    const response = await devTestingClient.run(runId.value, caseOffset.value, caseLimit)
    cases.value = response.cases as CaseResult[]
    caseTotal.value = response.caseTotal
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const subscribe = () => {
  controller?.abort()
  if (reconnectTimer !== null) { window.clearTimeout(reconnectTimer); reconnectTimer = null }
  if (!runId.value) return
  const lastSeq = events.value[events.value.length - 1]?.seq ?? 0
  const current = new AbortController()
  controller = current
  void devTestingClient.streamEvents(runId.value, lastSeq, (event) => {
    events.value.push(event)
    if (events.value.length > 2000) events.value.splice(0, events.value.length - 2000)
    void nextTick(() => { if (eventBox.value) eventBox.value.scrollTop = eventBox.value.scrollHeight })
    if (event.type === 'CASE_RESULT' || event.type === 'RUN_FINISHED') {
      window.setTimeout(() => { void load() }, 300)
    }
  }, current.signal).catch(() => {
    if (current.signal.aborted) return
    reconnectTimer = window.setTimeout(() => { void load() }, 2000)
  })
}
const cancelRun = async () => {
  try {
    await devTestingClient.cancel(runId.value)
    ElMessage.success('已请求取消；已完成结果保留')
    await load()
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const openDerivation = () => { derivationDialog.value = true }
const createDerivation = async () => {
  if (!derivationDataset.value.trim()) { ElMessage.warning('请填写 dataset JSONL 路径'); return }
  derivationLoading.value = true
  try {
    const response = await devTestingClient.derivation(runId.value, crypto.randomUUID(), derivationDataset.value.trim())
    derivationDialog.value = false
    ElMessage.success('已创建重评分 derivation；未调用模型')
    void router.push('/testing/runs/' + response.runId)
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
  finally { derivationLoading.value = false }
}
const rerunFailed = async () => {
  try {
    const response = await devTestingClient.rerun(runId.value, crypto.randomUUID(), failedCaseIds.value)
    ElMessage.success('已创建失败项复测运行')
    void router.push('/testing/runs/' + response.runId)
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const compare = async () => {
  try {
    comparison.value = await devTestingClient.compare(baselineRunId.value, runId.value)
    comparisonDialog.value = true
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const openCase = (caseId: string) => { void router.push('/testing/runs/' + runId.value + '/cases/' + caseId) }
const stateType = (state: string) => state === 'FINISHED' ? 'success' : ['RUNNING', 'PREPARING', 'QUEUED'].includes(state) ? 'primary' : ['CANCELLED', 'INTERRUPTED'].includes(state) ? 'info' : 'warning'
const verdictType = (verdict: Verdict | null) => verdict === 'PASS' ? 'success' : verdict === 'FAIL' ? 'danger' : verdict === 'PARTIAL' ? 'warning' : verdict === 'ENVIRONMENT_ERROR' ? 'danger' : 'info'
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'

onMounted(async () => { await load() })
onBeforeUnmount(() => { controller?.abort(); if (reconnectTimer !== null) window.clearTimeout(reconnectTimer) })
watch(runId, async () => { events.value = []; caseOffset.value = 0; await load() })
</script>

<style scoped lang="scss">
.run-page { display: flex; flex-direction: column; gap: 14px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.back-link { border: 0; background: transparent; color: var(--ink-accent); cursor: pointer; padding: 0 0 6px; font-size: 12px; }
h2 { margin: 0 0 6px; font-size: 18px; }
.sub-line { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; color: var(--ink-sec); font-size: 12px; }
.sub-line code { font-size: 10px; }
.head-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.summary-grid { display: grid; grid-template-columns: repeat(5, minmax(120px, 1fr)); gap: 10px; }
.summary-card { padding: 12px 14px; display: flex; flex-direction: column; gap: 2px; }
.summary-card span { color: var(--ink-sec); font-size: 11px; }
.summary-card strong { font-size: 20px; }
.summary-card small { color: var(--ink-sec); font-size: 11px; }
.summary-card.wide { grid-column: span 1; }
.summary-card .danger, .danger { color: var(--state-danger); }
.mono { font-family: var(--font-mono, monospace); font-size: 14px !important; }
.detail-layout { display: grid; grid-template-columns: minmax(0, 1fr) 420px; gap: 14px; align-items: start; }
.left-column, .right-column { display: flex; flex-direction: column; gap: 14px; }
.block { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.block-head { display: flex; justify-content: space-between; align-items: baseline; }
h3 { margin: 0; font-size: 14px; }
h4 { margin: 12px 0 6px; font-size: 13px; }
.muted { color: var(--ink-sec); font-size: 11px; }
.plan-step { display: flex; flex-direction: column; padding: 6px 0; border-bottom: 1px solid var(--ui-border); font-size: 12px; }
.plan-step span { color: var(--ink-sec); font-size: 11px; }
.tag-row { display: flex; gap: 4px; flex-wrap: wrap; }
.case-table { display: flex; flex-direction: column; }
.case-row { display: grid; grid-template-columns: minmax(220px, 1.8fr) 100px 80px 80px 80px; gap: 8px; align-items: center; padding: 9px 4px; border-bottom: 1px solid var(--ui-border); font-size: 12px; cursor: pointer; }
.case-row:hover { background: var(--bg-hover, rgba(127,127,127,.06)); }
.case-head { color: var(--ink-sec); font-size: 11px; cursor: default; }
.case-title strong { display: block; }
.case-title small { color: var(--ink-sec); font-size: 10px; }
.open-link { color: var(--ink-accent); }
.empty { color: var(--ink-sec); font-size: 12px; padding: 10px 0; }
.pager { display: flex; gap: 8px; align-items: center; justify-content: flex-end; font-size: 11px; color: var(--ink-sec); }
.event-log { max-height: 420px; overflow: auto; display: flex; flex-direction: column; gap: 6px; font-size: 11px; }
.event-row { display: grid; grid-template-columns: 48px 120px 1fr; gap: 6px; padding: 4px 0; border-bottom: 1px solid var(--ui-border); }
.event-row p { grid-column: 1 / -1; margin: 2px 0 0; color: var(--ink-sec); white-space: pre-wrap; word-break: break-word; }
.seq { color: var(--ink-sec); }
.event-type { font-weight: 600; }
.event-time { color: var(--ink-sec); font-size: 10px; }
.diff-list { max-height: 300px; overflow: auto; }
.metric-diffs { max-height: 220px; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; margin-top: 10px; }
.field > span { color: var(--ink-sec); }
.diff-row { display: flex; flex-direction: column; gap: 2px; padding: 6px 0; border-bottom: 1px solid var(--ui-border); font-size: 12px; }
.diff-row span, .diff-row small { color: var(--ink-sec); }
.empty-state { padding: 30px; }
</style>
