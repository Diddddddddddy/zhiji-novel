<template>
  <section class="catalog-page">
    <header class="page-head">
      <div>
        <h2>测试目录</h2>
        <p>模块、全流程与工程兼容测试；发现状态来自当前 runner，不以文件名推断覆盖。</p>
      </div>
      <div class="head-actions">
        <el-button size="small" :loading="store.loading" @click="importHistory">导入历史来源</el-button>
        <el-button size="small" @click="refreshCatalog">重新发现</el-button>
      </div>
    </header>

    <el-alert v-if="store.error" type="error" :title="store.error" :closable="false" show-icon />

    <div class="discovery fusion-card" v-if="store.catalog">
      <div class="discovery-counts">
        <span><strong>{{ store.catalog.counts.suites }}</strong> 登记套件</span>
        <span><strong>{{ store.catalog.counts.discoveredFiles }}</strong> 发现文件</span>
        <span><strong>{{ store.catalog.counts.discoveredCases }}</strong> 发现案例</span>
        <span class="warn"><strong>{{ store.catalog.counts.unregisteredFiles }}</strong> 未登记</span>
        <span class="muted"><strong>{{ store.catalog.counts.ignoredLocalFiles }}</strong> Git 忽略本地</span>
        <span class="muted">registry {{ store.catalog.registryVersion }}</span>
      </div>
      <div v-if="store.catalog.discoveryErrors.length" class="discovery-errors">
        <el-alert v-for="error in store.catalog.discoveryErrors" :key="error.runnerId" type="warning" :title="error.runnerId + ': ' + error.message" :closable="false" show-icon />
      </div>
      <details v-if="issues.length" class="issues">
        <summary>{{ issues.length }} 个文件需要登记或发现复核</summary>
        <div class="issue-list">
          <div v-for="file in issues" :key="file.file" class="issue-row">
            <el-tag size="small" :type="file.status === 'UNREGISTERED' ? 'warning' : file.status === 'DISCOVERY_ERROR' ? 'danger' : 'info'">{{ file.status }}</el-tag>
            <code>{{ file.file }}</code>
            <span>{{ file.reason ?? '' }}</span>
          </div>
        </div>
      </details>
      <div class="capabilities" v-if="store.capabilities">
        <span class="preset-label">宿主能力</span>
        <el-tag size="small" :type="store.capabilities.desktop.available ? 'success' : 'info'">
          桌面：{{ store.capabilities.desktop.available ? '可用' : '不可用' }}
        </el-tag>
        <span v-if="!store.capabilities.desktop.available" class="muted">{{ store.capabilities.desktop.reasons.join(' / ') }}</span>
        <el-tag size="small" :type="store.capabilities.traceViewer ? 'success' : 'info'">Trace viewer</el-tag>
      </div>
      <div class="presets">
        <span class="preset-label">预设</span>
        <el-button v-for="preset in store.catalog.presets" :key="preset.presetId" size="small" plain @click="applyPreset(preset.presetId)">{{ preset.title }}</el-button>
      </div>
    </div>

    <div class="catalog-layout">
      <div class="suite-column">
        <div class="module-filter">
          <el-radio-group v-model="selectedModule" size="small">
            <el-radio-button label="">全部</el-radio-button>
            <el-radio-button v-for="module in store.modules" :key="module.moduleId" :label="module.moduleId">{{ module.title }}</el-radio-button>
          </el-radio-group>
        </div>
        <div class="flow-strip">
          <span v-for="flow in flowSummary" :key="flow.flowId" class="flow-chip" :class="{ gap: flow.suites.length === 0 }">
            <strong>{{ flow.flowId }}</strong>
            <span>{{ flow.title }}</span>
            <el-tag size="small" :type="flow.suites.length === 0 ? 'warning' : 'success'">{{ flow.suites.length === 0 ? 'GAP' : flow.suites.length + ' 套件' }}</el-tag>
          </span>
        </div>

        <div class="suite-grid">
          <article
            v-for="suite in filteredSuites"
            :key="suite.suiteId"
            class="suite-card fusion-card"
            :class="{ selected: selectedSuiteIds.includes(suite.suiteId) }"
            @click="toggleSuite(suite.suiteId)"
          >
            <div class="suite-head">
              <el-checkbox :model-value="selectedSuiteIds.includes(suite.suiteId)" @click.stop @change="toggleSuite(suite.suiteId)" />
              <div class="suite-title">
                <strong>{{ suite.title }}</strong>
                <small>{{ suite.suiteId }}</small>
              </div>
              <el-tag size="small" effect="plain">{{ suite.runner }}</el-tag>
            </div>
            <p class="purpose">{{ suite.purpose }}</p>
            <div class="tag-row">
              <el-tag v-for="mode in suite.supportedModes" :key="mode" size="small" effect="plain" @click.stop="setMode(mode)">{{ mode }}</el-tag>
              <el-tag v-if="suite.flowId" size="small" type="warning" effect="plain">{{ suite.flowId }}</el-tag>
            </div>
            <div class="suite-meta">
              <span>模块：{{ moduleTitle(suite.moduleIds[0]) }}</span>
              <span v-if="suite.leafRefs.length">Leaf：{{ suite.leafRefs.join(' / ') }}</span>
              <span>前提：{{ suite.prerequisites.length ? suite.prerequisites.map(item => item.kind).join(', ') : '无' }}</span>
              <span>覆盖步骤：{{ suite.coverageSteps.filter(step => step.asserted).length }}/{{ suite.coverageSteps.length }}</span>
            </div>
            <div class="suite-foot">
              <span class="file-state" :class="fileStateClass(suite)">{{ fileState(suite) }}</span>
              <span v-if="latestRun(suite.suiteId)" class="latest">
                最近：<el-tag size="small" :type="verdictType(latestRun(suite.suiteId)!.verdict)">{{ latestRun(suite.suiteId)!.verdict ?? latestRun(suite.suiteId)!.executionState }}</el-tag>
                {{ formatTime(latestRun(suite.suiteId)!.startedAt) }}
              </span>
              <span v-else class="latest muted">无运行记录</span>
            </div>
          </article>
        </div>
      </div>

      <aside class="config-column">
        <div class="config-card fusion-card">
          <h3>运行配置</h3>
          <p class="hint">选择套件、方式和数据后先生成计划；计划不执行测试。</p>
          <label class="field">
            <span>测试方式</span>
            <el-select v-model="mode" size="small">
              <el-option v-for="item in availableModes" :key="item" :label="item" :value="item" />
            </el-select>
          </label>
          <label class="field">
            <span>数据来源</span>
            <el-select v-model="sourceId" size="small" clearable placeholder="不复制数据（仅纯 fixture）">
              <el-option v-for="source in availableSources" :key="source.sourceId" :label="source.title" :value="source.sourceId" />
            </el-select>
          </label>
          <label class="field">
            <span>Dataset</span>
            <el-input v-model="datasetId" size="small" placeholder="tests/fixtures/semantic-quality/.../cases.jsonl" />
          </label>
          <label class="field">
            <span>模型 profile</span>
            <el-input v-model="modelProfileId" size="small" placeholder="留空则使用活动 profile" />
          </label>
          <div class="field-grid">
            <label class="field">
              <span>最大 case</span>
              <el-input-number v-model="maxCases" :min="1" :max="500" size="small" controls-position="right" />
            </label>
            <label class="field">
              <span>最大调用</span>
              <el-input-number v-model="maxCalls" :min="0" :max="2000" size="small" controls-position="right" />
            </label>
          </div>
          <label class="field switch-field">
            <span>保留现场</span>
            <el-switch v-model="retainEvidence" />
          </label>
          <div class="selection-summary">
            <span>已选 {{ selectedSuiteIds.length }} 个套件</span>
            <span>方式 {{ mode }}</span>
          </div>
          <el-button type="primary" :disabled="!selectedSuiteIds.length" :loading="planning" @click="previewPlan">生成计划预览</el-button>
          <el-button text @click="clearSelection">清空选择</el-button>
        </div>

        <div class="config-card fusion-card" v-if="store.sources.length">
          <h3>已登记来源</h3>
          <div v-for="source in store.sources" :key="source.sourceId" class="source-row">
            <span class="source-title">{{ source.title }}</span>
            <el-tag size="small" :type="source.available ? 'success' : 'info'">{{ source.available ? '可读' : '缺失' }}</el-tag>
            <small>{{ source.runIds.length }} run</small>
          </div>
        </div>
      </aside>
    </div>

    <el-dialog v-model="planDialog" title="计划预览" width="760px">
      <template v-if="plan">
        <div class="plan-summary">
          <el-tag :type="plan.executable ? 'success' : 'warning'">{{ plan.executable ? '可执行' : '缺少前提' }}</el-tag>
          <span>计划 {{ plan.planId }}</span>
          <span>方式 {{ plan.selection.mode }}</span>
          <span>预算 {{ plan.budget.maxCases }} cases / {{ plan.budget.maxCalls }} calls</span>
        </div>
        <el-alert v-if="!plan.executable" type="warning" :closable="false" show-icon title="计划不可执行">
          <div v-for="reason in plan.blockedReasons" :key="reason">{{ reason }}</div>
        </el-alert>
        <el-alert v-for="warning in plan.warnings" :key="warning" type="info" :title="warning" :closable="false" show-icon />
        <h4>步骤</h4>
        <div v-for="step in plan.steps" :key="step.stepId" class="plan-step">
          <strong>{{ step.title }}</strong>
          <span>{{ step.realModel ? '真实模型' : '不调用真实模型' }}</span>
          <span>产物：{{ step.expectedArtifacts.join(', ') }}</span>
        </div>
        <h4>前提</h4>
        <div v-if="plan.prerequisites.length" class="plan-prereqs">
          <el-tag v-for="item in plan.prerequisites" :key="item.kind + item.description" size="small" type="info">{{ item.kind }}</el-tag>
        </div>
        <p v-else class="muted">无额外前提。</p>
        <h4>数据与预算</h4>
        <p class="muted">数据来源：{{ plan.selection.dataSourceId ?? '不复制数据' }}；dataset：{{ plan.selection.datasetId ?? '未选择' }}；金额：{{ plan.budget.estimatedCost.status === 'KNOWN' ? plan.budget.estimatedCost.amount + ' ' + plan.budget.estimatedCost.currency : '未知（仅 token/call 预算）' }}</p>
        <p class="muted">计划创建后源码、registry、数据或模型配置变化时，执行前会再次核对；不会静默换模型/数据。</p>
      </template>
      <template #footer>
        <el-button @click="planDialog = false">关闭</el-button>
        <el-button type="primary" :disabled="!plan?.executable" :loading="starting" @click="startPlan">开始运行</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { CatalogPreset, TestDefinition, TestMode, TestPlan, Verdict } from '@narrative-os/contracts/dev-testing'
import { useDevTestingStore } from '@/stores/dev-testing'
import { devTestingClient } from '@/services/dev-testing-client'

const store = useDevTestingStore()
const router = useRouter()
const selectedModule = ref('')
const selectedSuiteIds = ref<string[]>([])
const mode = ref<TestMode>('FIXTURE')
const sourceId = ref('')
const datasetId = ref('tests/fixtures/semantic-quality/knowledge-closure-v1/cases.jsonl')
const modelProfileId = ref('')
const maxCases = ref(10)
const maxCalls = ref(20)
const retainEvidence = ref(true)
const planning = ref(false)
const starting = ref(false)
const plan = ref<TestPlan | null>(null)
const planDialog = ref(false)

const filteredSuites = computed(() => {
  const suites = store.suites
  return selectedModule.value ? suites.filter((suite) => suite.moduleIds.includes(selectedModule.value)) : suites
})
const availableSources = computed(() => store.sources.filter((source) => source.available))
const selectedSuites = computed(() => store.suites.filter((suite) => selectedSuiteIds.value.includes(suite.suiteId)))
const availableModes = computed<TestMode[]>(() => {
  if (!selectedSuites.value.length) return ['FIXTURE', 'BROWSER_FIXTURE', 'BROWSER_MODEL', 'MODEL_EVALUATION', 'COMPONENT_REPLAY', 'MANUAL', 'DESKTOP', 'STATIC']
  const sets = selectedSuites.value.map((suite) => new Set(suite.supportedModes))
  return (Array.from(sets[0] ?? []) as TestMode[]).filter((item) => sets.every((set) => set.has(item)))
})
const issues = computed(() => (store.catalog?.discoveredFiles ?? []).filter((file) => file.status !== 'REGISTERED'))
const flowDefinitions = [
  { flowId: 'F01', title: '协议/域闭环 fixture' },
  { flowId: 'F02', title: '作者 UI fixture' },
  { flowId: 'F03', title: '作者 UI real-model' },
  { flowId: 'F04', title: '知识连续性' },
  { flowId: 'F05', title: '作者人工验收' },
  { flowId: 'F06', title: '桌面流程' }
]
const flowSummary = computed(() => flowDefinitions.map((flow) => ({
  ...flow,
  suites: store.suites.filter((suite) => suite.flowId === flow.flowId)
})))

const toggleSuite = (suiteId: string) => {
  selectedSuiteIds.value = selectedSuiteIds.value.includes(suiteId)
    ? selectedSuiteIds.value.filter((id) => id !== suiteId)
    : [...selectedSuiteIds.value, suiteId]
  ensureMode()
}
const setMode = (next: TestMode) => { mode.value = next }
const ensureMode = () => {
  if (!availableModes.value.includes(mode.value)) mode.value = availableModes.value[0] ?? 'FIXTURE'
}
const applyPreset = (presetId: string) => {
  const preset = store.catalog?.presets.find((item) => item.presetId === presetId)
  if (!preset) return
  selectedSuiteIds.value = [...preset.suiteIds]
  mode.value = preset.mode as TestMode
  ElMessage.success('已应用预设：' + preset.title + '（' + preset.suiteIds.length + ' 个套件）')
}
const clearSelection = () => { selectedSuiteIds.value = [] }
const moduleTitle = (moduleId: string | undefined) => store.modules.find((module) => module.moduleId === moduleId)?.title ?? moduleId ?? '—'
const fileState = (suite: TestDefinition) => {
  const file = suite.selectors.find((selector) => selector.kind === 'FILE')?.value
  if (!file) return '命令套件'
  const found = store.catalog?.discoveredFiles.find((item) => item.file === file)
  return found ? found.status : 'UNREGISTERED'
}
const fileStateClass = (suite: TestDefinition) => fileState(suite).toLowerCase().replace(/_/g, '-')
const latestRun = (suiteId: string) => store.runs.find((run) => (store.suiteIdsByRun[run.runId] ?? []).includes(suiteId))
const verdictType = (verdict: Verdict | null) => verdict === 'PASS' ? 'success' : verdict === 'FAIL' ? 'danger' : verdict === 'PARTIAL' ? 'warning' : verdict === 'ENVIRONMENT_ERROR' ? 'danger' : 'info'
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'

const refreshCatalog = async () => { await Promise.all([store.loadCatalog(true), store.loadRuns(), store.loadSources()]) }
const importHistory = async () => {
  await store.importAll()
  if (store.error) ElMessage.error(store.error)
  else ElMessage.success('历史来源已导入；导入运行保持只读')
}

const previewPlan = async () => {
  planning.value = true
  try {
    const response = await devTestingClient.createPlan({
      suiteIds: selectedSuiteIds.value,
      mode: mode.value,
      ...(sourceId.value ? { dataSourceId: sourceId.value } : {}),
      ...(datasetId.value ? { datasetId: datasetId.value } : {}),
      ...(modelProfileId.value ? { modelProfileId: modelProfileId.value } : {}),
      maxCases: maxCases.value,
      maxCalls: maxCalls.value,
      retainEvidence: retainEvidence.value
    })
    plan.value = response.plan
    planDialog.value = true
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally { planning.value = false }
}

const startPlan = async () => {
  if (!plan.value) return
  starting.value = true
  try {
    const response = await devTestingClient.startRun(plan.value.planId, crypto.randomUUID())
    planDialog.value = false
    await store.loadRuns()
    void router.push('/testing/runs/' + response.runId)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally { starting.value = false }
}

onMounted(async () => {
  await Promise.all([store.loadCatalog(), store.loadSources(), store.loadRuns()])
})
</script>

<style scoped lang="scss">
.catalog-page { display: flex; flex-direction: column; gap: 14px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; }
h2 { margin: 0 0 4px; font-size: 18px; }
p { margin: 0; color: var(--ink-sec); font-size: 12px; }
.head-actions { display: flex; gap: 8px; }
.discovery { padding: 12px 16px; display: flex; flex-direction: column; gap: 10px; }
.discovery-counts { display: flex; gap: 18px; flex-wrap: wrap; font-size: 12px; }
.discovery-counts strong { font-size: 15px; }
.discovery-counts .warn strong { color: var(--state-warning); }
.discovery-counts .muted { color: var(--ink-sec); }
.discovery-errors { display: flex; flex-direction: column; gap: 6px; }
.issues summary { cursor: pointer; color: var(--ink-sec); font-size: 12px; }
.issue-list { max-height: 180px; overflow: auto; margin-top: 8px; }
.issue-row { display: flex; gap: 8px; align-items: center; padding: 3px 0; font-size: 12px; }
.issue-row code { font-size: 11px; }
.presets, .capabilities { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.preset-label { color: var(--ink-sec); font-size: 12px; }
.catalog-layout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 16px; align-items: start; }
.suite-column { display: flex; flex-direction: column; gap: 10px; }
.module-filter { overflow-x: auto; padding-bottom: 2px; }
.flow-strip { display: flex; gap: 6px; flex-wrap: wrap; }
.flow-chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px; border: 1px solid var(--ui-border); border-radius: 6px; font-size: 11px; color: var(--ink-sec); }
.flow-chip.gap { border-color: var(--state-warning); }
.flow-chip strong { color: var(--ink-main); }
.suite-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 10px; }
.suite-card { padding: 12px 14px; cursor: pointer; border: 1px solid var(--ui-border); transition: border-color .15s, box-shadow .15s; }
.suite-card.selected { border-color: var(--ink-accent); box-shadow: inset 0 0 0 1px var(--ink-accent); }
.suite-head { display: flex; align-items: flex-start; gap: 8px; }
.suite-title { flex: 1; min-width: 0; }
.suite-title strong { display: block; font-size: 13px; }
.suite-title small { color: var(--ink-sec); font-size: 10px; word-break: break-all; }
.purpose { margin: 8px 0; color: var(--ink-sec); font-size: 12px; line-height: 1.5; }
.tag-row { display: flex; gap: 4px; flex-wrap: wrap; }
.suite-meta { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; color: var(--ink-sec); font-size: 11px; }
.suite-foot { display: flex; justify-content: space-between; gap: 8px; align-items: center; margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--ui-border); font-size: 11px; }
.file-state { font-weight: 600; }
.file-state.registered { color: var(--state-success); }
.file-state.unregistered, .file-state.discovery-error { color: var(--state-warning); }
.file-state.ignored-local-source { color: var(--ink-sec); }
.latest { display: flex; align-items: center; gap: 4px; color: var(--ink-sec); }
.muted { color: var(--ink-sec); }
.config-column { position: sticky; top: 12px; display: flex; flex-direction: column; gap: 12px; }
.config-card { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
h3 { margin: 0; font-size: 14px; }
.hint { font-size: 11px; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.field > span { color: var(--ink-sec); }
.field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.switch-field { flex-direction: row; justify-content: space-between; align-items: center; }
.selection-summary { display: flex; justify-content: space-between; color: var(--ink-sec); font-size: 11px; }
.source-row { display: flex; align-items: center; gap: 6px; font-size: 11px; }
.source-title { flex: 1; }
.plan-summary { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; font-size: 12px; }
.plan-step { display: flex; flex-direction: column; gap: 2px; padding: 8px 0; border-bottom: 1px solid var(--ui-border); font-size: 12px; }
.plan-step span { color: var(--ink-sec); font-size: 11px; }
.plan-prereqs { display: flex; gap: 6px; flex-wrap: wrap; }
h4 { margin: 14px 0 6px; font-size: 13px; }
</style>
