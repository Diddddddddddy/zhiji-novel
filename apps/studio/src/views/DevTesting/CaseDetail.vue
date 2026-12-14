<template>
  <section class="case-page" v-if="detail">
    <header class="page-head">
      <div>
        <button class="back-link" @click="backToRun">← 返回运行</button>
        <h2>{{ detail.result.title }}</h2>
        <div class="sub-line">
          <el-tag size="small" :type="verdictType(detail.result.verdict)">{{ detail.result.verdict }}</el-tag>
          <el-tag size="small" :type="detail.result.executionState === 'FINISHED' ? 'success' : 'info'">{{ detail.result.executionState }}</el-tag>
          <span>{{ detail.result.suiteId }}</span>
          <code>{{ detail.result.caseId }}</code>
        </div>
      </div>
      <div class="head-actions">
        <el-button size="small" @click="createWorkspace">创建隔离交互副本</el-button>
        <el-button size="small" :loading="loading" @click="load">刷新</el-button>
      </div>
    </header>

    <el-alert v-if="error" type="error" :title="error" :closable="false" show-icon />

    <el-tabs v-model="activeTab" class="case-tabs">
      <el-tab-pane label="结果" name="result">
        <div class="tab-grid">
          <section class="fusion-card block">
            <h3>目的、预期与实际</h3>
            <p class="muted">目的：{{ detail.result.testId }}</p>
            <p class="muted">预期：必需断言与必需证据齐全且通过才 PASS；退出码 0 不是唯一条件。</p>
            <p>{{ detail.result.summary ?? '无摘要' }}</p>
            <div class="meta-grid">
              <span>退出码</span><strong>{{ detail.result.exitCode ?? '—' }}</strong>
              <span>失败类</span><strong>{{ detail.result.failureClass ?? '—' }}</strong>
              <span>必需证据</span><strong>{{ detail.result.requiredEvidenceComplete ? '齐全' : '不齐全' }}</strong>
              <span>耗时</span><strong>{{ detail.result.durationMs === null ? '—' : Math.round(detail.result.durationMs) + 'ms' }}</strong>
            </div>
            <h4>断言</h4>
            <div v-for="assertion in detail.result.assertions" :key="assertion.assertionId" class="assertion">
              <el-tag size="small" :type="assertion.status === 'PASS' ? 'success' : assertion.status === 'FAIL' ? 'danger' : 'info'">{{ assertion.status }}</el-tag>
              <strong>{{ assertion.title }}</strong>
              <pre v-if="assertion.message">{{ assertion.message }}</pre>
            </div>
            <p v-if="!detail.result.assertions.length" class="muted">没有断言记录。</p>
            <div v-if="detail.result.skippedReasons.length" class="tag-row">
              <el-tag v-for="reason in detail.result.skippedReasons" :key="reason" size="small" type="warning">{{ reason }}</el-tag>
            </div>
          </section>

          <section class="fusion-card block">
            <h3>关联链路</h3>
            <p class="muted">只显示同 case/scope 的确定关系；人工补充只作 annotation，不提升为事实。</p>
            <div v-for="group in correlationGroups" :key="group.kind" class="correlation-group">
              <strong>{{ group.kind }}</strong>
              <div v-for="ref in group.items" :key="ref.kind + ref.id" class="correlation-row">
                <el-tag size="small" effect="plain">{{ ref.linkBasis }}</el-tag>
                <code>{{ ref.id }}</code>
                <span>{{ ref.label }}</span>
              </div>
            </div>
            <p v-if="!detail.result.correlations.length" class="muted">没有可证实的关联。</p>
          </section>
        </div>
      </el-tab-pane>

      <el-tab-pane label="原文与抽取" name="extraction">
        <section class="fusion-card block" v-if="detail.sourceExtraction">
          <h3>抽取视图</h3>
          <div class="tag-row">
            <el-tag size="small">{{ detail.sourceExtraction.mode }}</el-tag>
            <el-tag v-for="note in detail.sourceExtraction.notes" :key="note" size="small" type="info">{{ note }}</el-tag>
          </div>
          <div class="metric-grid">
            <div v-for="(value, key) in detail.sourceExtraction.metrics" :key="key" class="metric">
              <span>{{ key }}</span><strong>{{ value }}</strong>
            </div>
          </div>
          <p class="muted">strict span、supported joint、assertion/entity linking 分别呈现；没有标注的通道为 N/A，不用 0/0 表示满分。</p>
        </section>
        <section class="fusion-card block" v-else>
          <p class="muted">该案例没有 source/gold/模型候选抽取视图。模型评测的逐例请求/响应见证据与日志。</p>
        </section>
      </el-tab-pane>

      <el-tab-pane label="Pi 会话" name="pi">
        <section class="fusion-card block">
          <div class="pi-toolbar">
            <el-select v-model="selectedSession" size="small" placeholder="选择 Pi 会话" @change="loadPi">
              <el-option v-for="session in detail.piSessions" :key="session.sessionId" :label="(session.title ?? session.sessionId) + ' · ' + session.entryCount + ' entries'" :value="session.sessionId" />
            </el-select>
            <el-select v-model="selectedLeaf" size="small" clearable placeholder="分支 leaf（默认最近）" @change="loadPi">
              <el-option label="全部分支 / 全部条目" value="all" />
              <el-option v-for="leaf in piLeaves" :key="leaf" :label="leaf" :value="leaf" />
            </el-select>
            <el-tag v-if="pi?.summary" size="small" :type="pi.summary.parseStatus === 'PARSED' ? 'success' : 'warning'">{{ pi.summary.parseStatus }}</el-tag>
          </div>
          <p class="muted">Pi JSONL 按 session header 与 entry id/parentId 重建 branch/leaf；未知版本保留原文，不改写旧格式。</p>
          <div v-if="piEntries.length" class="pi-entries">
            <article v-for="entry in piEntries" :key="entry.id" class="pi-entry" :class="{ error: entry.isError }">
              <div class="pi-entry-head">
                <el-tag size="small" effect="plain">{{ entry.type }}</el-tag>
                <strong>{{ entry.role ?? '—' }}</strong>
                <span v-if="entry.toolName" class="tool">{{ entry.toolName }}</span>
                <span class="time">{{ formatTime(entry.timestamp) }}</span>
                <span class="id">{{ entry.id }} ← {{ entry.parentId ?? 'root' }}</span>
              </div>
              <pre v-if="entry.text">{{ entry.text }}</pre>
              <details>
                <summary>原始条目</summary>
                <pre>{{ JSON.stringify(entry.raw, null, 2) }}</pre>
              </details>
            </article>
          </div>
          <p v-else class="muted">该案例没有可关联的 Pi 会话，或会话文件不可用。历史缺失不会被伪造成 transcript。</p>
        </section>
      </el-tab-pane>

      <el-tab-pane label="工作区变化" name="workspace">
        <section class="fusion-card block">
          <h3>Working context snapshots</h3>
          <div class="table">
            <div class="tr th"><span>snapshot</span><span>surface</span><span>version</span><span>hash</span><span>创建</span></div>
            <div v-for="change in detail.workspaceChanges" :key="change.snapshotId" class="tr">
              <code>{{ change.snapshotId }}</code><span>{{ change.surface }}</span><span>{{ change.workingVersion ?? '—' }}</span><span>{{ change.contentHash ?? '—' }}</span><span>{{ formatTime(change.createdAt) }}</span>
            </div>
            <p v-if="!detail.workspaceChanges.length" class="muted">没有保留 before/after snapshot；不能从摘要反造工作区变化。</p>
          </div>
        </section>
      </el-tab-pane>

      <el-tab-pane label="作者决策与入典" name="decisions">
        <section class="fusion-card block">
          <h3>知识作者决策</h3>
          <div class="decision" v-for="decision in detail.decisions" :key="decision.decisionId">
            <div class="decision-head">
              <el-tag size="small" :type="decision.outcome === 'CONFIRM' ? 'success' : decision.outcome === 'REJECT' ? 'danger' : 'info'">{{ decision.outcome }}</el-tag>
              <code>{{ decision.decisionId }}</code>
              <span>{{ decision.actor ?? 'unknown actor' }}</span>
              <span>{{ formatTime(decision.createdAt) }}</span>
            </div>
            <p>{{ decision.summary }}</p>
            <small>candidate {{ decision.candidateId ?? '—' }} · {{ decision.linkBasis }}</small>
          </div>
          <p v-if="!detail.decisions.length" class="muted">没有可证实的作者决策。</p>
          <p class="muted">candidate → decision → Source/review/proposal → revision/events 状态不同，不能合并；人工 PASS 不是知识候选确认，也不触发 Canon activation。</p>
        </section>
      </el-tab-pane>

      <el-tab-pane label="证据与日志" name="evidence">
        <section class="fusion-card block">
          <h3>证据文件</h3>
          <p class="muted">按已登记 artifactId resolve + realpath 校验；所有输出正文/模型 HTML 当文本，不执行为页面。</p>
          <div class="evidence-row" v-for="file in detail.evidence" :key="file.artifactId">
            <el-tag size="small" effect="plain">{{ file.mimeType.split(';')[0] }}</el-tag>
            <strong>{{ file.label }}</strong>
            <span>{{ formatBytes(file.bytes) }}</span>
            <span class="actions">
              <el-button size="small" text @click="preview(file.artifactId)">摘要</el-button>
              <el-button v-if="file.mimeType === 'application/zip'" size="small" text @click="openTrace(file.artifactId)">Trace viewer</el-button>
              <a :href="artifactUrl(file.artifactId)" target="_blank" rel="noopener">打开</a>
              <a :href="artifactUrl(file.artifactId, true)">下载</a>
            </span>
          </div>
          <p v-if="!detail.evidence.length" class="muted">没有可读取的证据文件。</p>
        </section>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="previewDialog" title="证据摘要" width="760px">
      <pre class="preview">{{ previewText }}</pre>
    </el-dialog>
  </section>
  <section v-else class="fusion-card empty-state"><p>案例不存在或尚未加载。</p></section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import type { CaseDetailResponse, PiEntryView, PiSessionSummary, Verdict } from '@narrative-os/contracts/dev-testing'
import { devTestingClient } from '@/services/dev-testing-client'

interface PiResponse {
  summary: PiSessionSummary
  leaves: string[]
  branch: { sessionId: string; leafId: string; entries: PiEntryView[] } | null
  entries: PiEntryView[]
  totalEntries: number
}
interface CorrelationGroup { kind: string; items: CaseDetailResponse['result']['correlations'] }

const route = useRoute()
const router = useRouter()
const detail = ref<CaseDetailResponse | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const activeTab = ref('result')
const selectedSession = ref('')
const selectedLeaf = ref('')
const pi = ref<PiResponse | null>(null)
const previewText = ref('')
const previewDialog = ref(false)

const runId = computed(() => String(route.params.runId ?? ''))
const caseId = computed(() => String(route.params.caseId ?? ''))
const piLeaves = computed(() => pi.value?.leaves ?? [])
const piEntries = computed(() => pi.value?.branch?.entries ?? pi.value?.entries ?? [])
const correlationGroups = computed<CorrelationGroup[]>(() => {
  const groups = new Map<string, CaseDetailResponse['result']['correlations']>()
  for (const ref of detail.value?.result.correlations ?? []) {
    const list = groups.get(ref.kind) ?? []
    groups.set(ref.kind, [...list, ref])
  }
  return Array.from(groups.entries()).map(([kind, items]) => ({ kind, items }))
})

const load = async () => {
  loading.value = true
  try {
    detail.value = await devTestingClient.case(runId.value, caseId.value)
    if (!selectedSession.value && detail.value.piSessions.length) selectedSession.value = detail.value.piSessions[0]!.sessionId
    if (selectedSession.value) await loadPi()
    error.value = null
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  } finally { loading.value = false }
}
const loadPi = async () => {
  if (!selectedSession.value) { pi.value = null; return }
  try {
    pi.value = await devTestingClient.pi(runId.value, caseId.value, selectedSession.value, selectedLeaf.value || undefined) as PiResponse
  } catch (caught) {
    ElMessage.warning(caught instanceof Error ? caught.message : String(caught))
    pi.value = null
  }
}
const preview = async (artifactId: string) => {
  try {
    previewText.value = JSON.stringify(await devTestingClient.artifactSummary(artifactId), null, 2)
    previewDialog.value = true
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const openTrace = async (artifactId: string) => {
  try {
    const viewer = await devTestingClient.openTraceViewer(artifactId)
    window.open(viewer.url, '_blank', 'noopener')
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const createWorkspace = async () => {
  try {
    const response = await devTestingClient.createWorkspace(runId.value, caseId.value)
    ElMessage.success('已创建隔离副本与 child run')
    void router.push('/testing/workspaces?workspace=' + encodeURIComponent(response.workspace.workspaceId))
  } catch (caught) { ElMessage.error(caught instanceof Error ? caught.message : String(caught)) }
}
const backToRun = () => { void router.push('/testing/runs/' + runId.value) }
const artifactUrl = (artifactId: string, download = false) => devTestingClient.artifactUrl(artifactId, download)
const formatTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const formatBytes = (bytes: number) => bytes > 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : bytes > 1024 ? (bytes / 1024).toFixed(1) + ' KB' : bytes + ' B'
const verdictType = (verdict: Verdict) => verdict === 'PASS' ? 'success' : verdict === 'FAIL' ? 'danger' : verdict === 'PARTIAL' ? 'warning' : verdict === 'ENVIRONMENT_ERROR' ? 'danger' : 'info'

onMounted(async () => { await load() })
watch(() => [runId.value, caseId.value], async () => { selectedSession.value = ''; selectedLeaf.value = ''; pi.value = null; await load() })
</script>

<style scoped lang="scss">
.case-page { display: flex; flex-direction: column; gap: 14px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.back-link { border: 0; background: transparent; color: var(--ink-accent); cursor: pointer; padding: 0 0 6px; font-size: 12px; }
h2 { margin: 0 0 6px; font-size: 18px; }
.sub-line { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; color: var(--ink-sec); font-size: 12px; }
.sub-line code { font-size: 10px; }
.head-actions { display: flex; gap: 8px; }
.tab-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 14px; }
.block { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
h3 { margin: 0; font-size: 14px; }
h4 { margin: 12px 0 6px; font-size: 13px; }
.muted { color: var(--ink-sec); font-size: 11px; }
.meta-grid { display: grid; grid-template-columns: 100px 1fr; gap: 6px; font-size: 12px; }
.meta-grid span { color: var(--ink-sec); }
.assertion { display: flex; flex-direction: column; gap: 4px; padding: 7px 0; border-bottom: 1px solid var(--ui-border); font-size: 12px; }
.assertion pre { margin: 0; max-height: 220px; overflow: auto; font-size: 11px; white-space: pre-wrap; background: var(--bg-subtle, rgba(127,127,127,.06)); padding: 8px; border-radius: 6px; }
.correlation-group { display: flex; flex-direction: column; gap: 4px; }
.correlation-row { display: flex; gap: 6px; align-items: center; font-size: 11px; }
.correlation-row code { font-size: 10px; }
.tag-row { display: flex; gap: 4px; flex-wrap: wrap; }
.metric-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 6px; }
.metric { display: flex; justify-content: space-between; gap: 8px; padding: 5px 8px; border: 1px solid var(--ui-border); border-radius: 6px; font-size: 11px; }
.metric span { color: var(--ink-sec); }
.pi-toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.pi-entries { display: flex; flex-direction: column; gap: 10px; max-height: 70vh; overflow: auto; }
.pi-entry {
  border: 1px solid var(--nos-border);
  border-left: 3px solid var(--nos-accent);
  border-radius: var(--nos-radius-md);
  padding: 10px 12px;
  background: var(--nos-surface-1);
}
.pi-entry.error { border-color: var(--state-danger-border); border-left-color: var(--state-danger); }
.pi-entry-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 11px; }
.pi-entry-head .tool { color: var(--nos-accent); font-family: var(--nos-font-mono); font-weight: 600; }
.pi-entry-head .time, .pi-entry-head .id { color: var(--nos-text-muted); font-family: var(--nos-font-mono); }
.pi-entry pre {
  margin: 8px 0 0;
  max-height: 320px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.55;
  font-family: var(--nos-font-mono);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border-subtle);
  color: var(--nos-text-primary);
  padding: 10px 12px;
  border-radius: var(--nos-radius-sm);
}
.table { display: flex; flex-direction: column; }
.tr { display: grid; grid-template-columns: minmax(180px, 1.6fr) 100px 80px 130px 160px; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--ui-border); font-size: 11px; align-items: center; }
.th { color: var(--ink-sec); }
.decision { padding: 8px 0; border-bottom: 1px solid var(--ui-border); font-size: 12px; }
.decision-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.decision p { margin: 6px 0 2px; }
.decision small { color: var(--ink-sec); }
.evidence-row { display: flex; gap: 8px; align-items: center; padding: 7px 0; border-bottom: 1px solid var(--ui-border); font-size: 11px; }
.evidence-row strong { flex: 1; }
.evidence-row .actions { display: flex; gap: 8px; align-items: center; }
.evidence-row a { color: var(--ink-accent); }
.preview { max-height: 60vh; overflow: auto; white-space: pre-wrap; font-size: 11px; }
.empty-state { padding: 30px; }
</style>
