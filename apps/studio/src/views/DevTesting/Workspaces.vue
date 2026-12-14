<template>
  <section class="workspaces-page">
    <header class="page-head">
      <div>
        <h2>交互现场</h2>
        <p>从运行现场建立独立副本与 child run；关闭页面只记录断连，不自动通过；必须“结束并保存结果”才保存判断。</p>
      </div>
      <div class="head-actions">
        <el-button size="small" :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon />
    <el-alert v-if="!workspaces.length" type="info" :closable="false" show-icon title="还没有交互副本。请在某个案例详情点击“创建隔离交互副本”。" />

    <div class="workspace-layout" v-if="workspaces.length">
      <aside class="workspace-list fusion-card">
        <div v-for="item in workspaces" :key="item.workspaceId" class="workspace-item" :class="{ active: item.workspaceId === selectedId }" @click="select(item.workspaceId)">
          <strong>{{ item.workspaceId }}</strong>
          <small>{{ item.state }} · child {{ item.childRunId }}</small>
          <small class="muted">{{ item.dataDir }}</small>
        </div>
      </aside>

      <div class="workspace-detail" v-if="selected">
        <section class="fusion-card block">
          <div class="detail-head">
            <div>
              <h3>现场 {{ selected.workspaceId }}</h3>
              <p class="muted">来源 case {{ selected.caseId }} · child run {{ selected.childRunId }}</p>
            </div>
            <el-tag :type="selected.state === 'FINISHED' ? 'success' : 'info'">{{ selected.state }}</el-tag>
          </div>
          <div class="meta-grid">
            <span>数据目录</span><code>{{ selected.dataDir }}</code>
            <span>Runtime</span><span>{{ selected.endpoints.runtimeUrl ?? '未启动' }}</span>
            <span>Studio</span><span>{{ selected.endpoints.studioUrl ?? '未启动' }}</span>
            <span>断连记录</span><span>{{ selected.disconnects?.length ?? 0 }} 次</span>
          </div>
          <el-alert type="info" :closable="false" show-icon title="点击“启动隔离现场”后分配独立 Runtime/Studio 端口；关闭页面只记录断连，不自动通过。完成人工步骤后点击“结束并保存结果”。" />
          <div class="link-row">
            <el-button size="small" :loading="starting" :disabled="selected.state === 'FINISHED'" @click="start">启动隔离现场</el-button>
            <a v-if="selected.endpoints.studioUrl" :href="selected.endpoints.studioUrl" target="_blank" rel="noopener" class="studio-link">打开隔离 Studio</a>
            <el-button size="small" text @click="openChildRun">打开 child run</el-button>
            <el-button size="small" text @click="openSourceRun">打开来源运行</el-button>
          </div>
        </section>

        <section class="fusion-card block">
          <div class="detail-head">
            <h3>人工验收步骤</h3>
            <el-button size="small" @click="addStep">添加步骤</el-button>
          </div>
          <div class="step-row step-head"><span>步骤</span><span>状态</span><span>备注</span></div>
          <div v-for="(step, index) in steps" :key="index" class="step-row">
            <el-input v-model="step.title" size="small" placeholder="例如：提交正文并 Apply 选区" />
            <el-select v-model="step.status" size="small">
              <el-option label="PASS" value="PASS" />
              <el-option label="FAIL" value="FAIL" />
              <el-option label="NOT_TESTED" value="NOT_TESTED" />
              <el-option label="INCONCLUSIVE" value="INCONCLUSIVE" />
            </el-select>
            <el-input v-model="step.note" size="small" placeholder="观察与备注" />
          </div>
          <p class="muted">未观察步骤保持 NOT_TESTED；结论为 INCONCLUSIVE，不自动通过。人工 PASS 只记录验收判断，不触发 Canon activation。</p>
          <el-button type="primary" :loading="finishing" :disabled="selected.state === 'FINISHED'" @click="finish">结束并保存结果</el-button>
        </section>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { DevTestWorkspace } from '@narrative-os/contracts/dev-testing'
import { devTestingClient } from '@/services/dev-testing-client'

interface StepDraft { title: string; status: 'PASS' | 'FAIL' | 'NOT_TESTED' | 'INCONCLUSIVE'; note: string }

const route = useRoute()
const router = useRouter()
const workspaces = ref<DevTestWorkspace[]>([])
const selectedId = ref('')
const loading = ref(false)
const starting = ref(false)
const finishing = ref(false)
const error = ref<string | null>(null)
const steps = ref<StepDraft[]>([{ title: '打开隔离现场并确认作品/分支/数据源', status: 'NOT_TESTED', note: '' }])

const selected = computed(() => workspaces.value.find((item) => item.workspaceId === selectedId.value) ?? null)
const load = async () => {
  loading.value = true
  try {
    const response = await devTestingClient.workspaces()
    workspaces.value = response.workspaces
    const fromQuery = typeof route.query.workspace === 'string' ? route.query.workspace : ''
    if (fromQuery && workspaces.value.some((item) => item.workspaceId === fromQuery)) selectedId.value = fromQuery
    else if (!selectedId.value && workspaces.value.length) selectedId.value = workspaces.value[0]!.workspaceId
    const workspace = selected.value
    if (workspace?.steps?.length) steps.value = workspace.steps.map((step) => ({ title: step.title, status: step.status, note: step.note }))
    error.value = null
  } catch (caught) { error.value = caught instanceof Error ? caught.message : String(caught) }
  finally { loading.value = false }
}
const select = (workspaceId: string) => {
  selectedId.value = workspaceId
  const workspace = selected.value
  steps.value = workspace?.steps?.length
    ? workspace.steps.map((step) => ({ title: step.title, status: step.status, note: step.note }))
    : [{ title: '打开隔离现场并确认作品/分支/数据源', status: 'NOT_TESTED', note: '' }]
}
const addStep = () => { steps.value.push({ title: '', status: 'NOT_TESTED', note: '' }) }
const start = async () => {
  if (!selected.value) return
  starting.value = true
  try {
    const response = await devTestingClient.startWorkspace(selected.value.workspaceId)
    const index = workspaces.value.findIndex((item) => item.workspaceId === response.workspace.workspaceId)
    if (index >= 0) workspaces.value.splice(index, 1, response.workspace)
    ElMessage.success('隔离 Runtime/Studio 已启动')
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
  finally { starting.value = false }
}
const finish = async () => {
  if (!selected.value) return
  finishing.value = true
  try {
    await devTestingClient.finishWorkspace(selected.value.workspaceId, steps.value)
    ElMessage.success('人工验收结果已保存；child run 已结束')
    await load()
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
  finally { finishing.value = false }
}
const openChildRun = () => { if (selected.value) void router.push('/testing/runs/' + selected.value.childRunId) }
const openSourceRun = () => { if (selected.value) void router.push('/testing/runs/' + selected.value.runId) }

const disconnectBeacon = () => {
  const workspace = selected.value
  if (workspace?.state === 'RUNNING') {
    navigator.sendBeacon(devTestingClient.disconnectBeaconUrl(workspace.workspaceId))
  }
}
onMounted(async () => {
  window.addEventListener('beforeunload', disconnectBeacon)
  await load()
})
onBeforeUnmount(() => { window.removeEventListener('beforeunload', disconnectBeacon) })
</script>

<style scoped lang="scss">
.workspaces-page { display: flex; flex-direction: column; gap: 14px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
h2 { margin: 0 0 4px; font-size: 18px; }
p { margin: 0; color: var(--ink-sec); font-size: 12px; }
.workspace-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 14px; align-items: start; }
.workspace-list { padding: 8px; display: flex; flex-direction: column; gap: 4px; max-height: 70vh; overflow: auto; }
.workspace-item { display: flex; flex-direction: column; gap: 2px; padding: 8px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; }
.workspace-item:hover, .workspace-item.active { border-color: var(--ink-accent); }
.workspace-item strong { font-size: 12px; }
.workspace-item small { color: var(--ink-sec); font-size: 10px; word-break: break-all; }
.workspace-detail { display: flex; flex-direction: column; gap: 14px; }
.block { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.detail-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
h3 { margin: 0; font-size: 14px; }
.meta-grid { display: grid; grid-template-columns: 90px 1fr; gap: 6px; font-size: 12px; }
.meta-grid span { color: var(--ink-sec); }
.meta-grid code { font-size: 10px; word-break: break-all; }
.link-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.studio-link { color: var(--ink-accent); font-size: 12px; }
.step-row { display: grid; grid-template-columns: minmax(220px, 1.4fr) 130px minmax(180px, 1fr); gap: 8px; align-items: center; padding: 5px 0; }
.step-head { color: var(--ink-sec); font-size: 11px; }
.muted { color: var(--ink-sec); font-size: 11px; }
</style>
