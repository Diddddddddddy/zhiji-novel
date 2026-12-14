<template>
  <div class="chapter-audit-panel" :data-audit-id="report?.auditId">
    <div class="audit-header">
      <div class="header-title-row">
        <div class="title-wrap">
          <i class="fa-solid fa-clipboard-check text-accent"></i>
          <h3>章节叙事审计 (Chapter Audit)</h3>
          <span v-if="report" class="coverage-badge" :class="report.coverage === 'FULL' ? 'full' : 'partial'">
            {{ report.coverage === 'FULL' ? '完全语义覆盖' : '部分语义覆盖' }}
          </span>
        </div>
        <div class="header-actions">
          <button
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            :disabled="auditing"
            @click="runAudit('FAST')"
          >
            <i class="fa-solid fa-bolt"></i> 快速检查
          </button>
          <button
            type="button"
            class="ink-btn ink-btn-primary ink-btn-sm"
            :disabled="auditing"
            @click="runAudit('FULL')"
          >
            <i class="fa-solid fa-wand-magic-sparkles" :class="{ 'fa-spin': auditing }"></i>
            {{ auditing ? '正在深度分析…' : '深度分析本章' }}
          </button>
          <button v-if="auditing && executionSessionId" type="button" class="ink-btn ink-btn-ghost ink-btn-sm"
            :disabled="cancelling" @click="cancelAudit">{{ cancelling ? '正在取消…' : '取消分析' }}</button>
        </div>
      </div>
      <p class="panel-desc">
        先从正文客观提取“实际发生了什么”，再与设定约束、知识状态及大纲目标对齐；支持纠正系统理解，防止无证据硬判。
      </p>
    </div>

    <!-- 加载中状态 -->
    <div v-if="auditing" class="audit-loading">
      <i class="fa-solid fa-spinner fa-spin"></i>
      <p>正在执行叙事语义断言提取与大纲计划对齐…</p>
    </div>

    <!-- 错误信息 -->
    <p v-else-if="error" class="audit-error" role="alert">
      <i class="fa-solid fa-circle-exclamation"></i> {{ error }}
    </p>

    <!-- 审计报告结果 -->
    <div v-else-if="report" class="audit-results custom-scroll">
      <section v-if="report.interpretation.knowledgeChanges.length" class="knowledge-decisions" aria-label="知识候选逐条确认">
        <h4>知识候选：逐条确认后才会入典</h4>
        <p>拒绝项不会更新人物知识。未确认或暂缓项会阻止本次知识编译完成；正文修改后需要重新确认。</p>
        <div v-for="candidate in report.interpretation.knowledgeChanges" :key="candidate.candidateId" class="knowledge-decision-row">
          <p>{{ knowledgeCandidateText(candidate.propositionId) }} · {{ candidate.fromState }} → {{ candidate.toState }} · {{ candidate.channel }}</p>
          <p>知情角色：{{ knowledgeEntityLabel(candidate.characterEntityId) }}<span v-if="candidate.informerEntityId"> · 来源人物：{{ knowledgeEntityLabel(candidate.informerEntityId) }}</span></p>
          <details>
            <summary>核对命题与发生时间</summary>
            <pre>{{ knowledgeCandidateDetails(candidate) }}</pre>
          </details>
          <blockquote>{{ candidate.sourceSpans[0]?.quotedText }}</blockquote>
          <span>{{ knowledgeDecisionLabels[candidate.candidateId] ?? '待确认' }}</span>
          <button type="button" class="ink-btn ink-btn-sm" :disabled="knowledgeDecisionBusy" @click="decideKnowledge(candidate.candidateId, 'CONFIRM')">确认知识变化</button>
          <button type="button" class="ink-btn ink-btn-sm" :disabled="knowledgeDecisionBusy" @click="decideKnowledge(candidate.candidateId, 'REJECT')">拒绝</button>
          <button type="button" class="ink-btn ink-btn-sm" :disabled="knowledgeDecisionBusy" @click="decideKnowledge(candidate.candidateId, 'DEFER')">暂缓</button>
        </div>
      </section>
      <!-- 汇总指标栏 -->
      <div class="audit-summary-strip">
        <div class="summary-pill blocking" :class="{ empty: summaryCounts.blocking === 0 }">
          <span class="pill-count">{{ summaryCounts.blocking }}</span>
          <span class="pill-label">阻断违规</span>
        </div>
        <div class="summary-pill major" :class="{ empty: summaryCounts.major === 0 }">
          <span class="pill-count">{{ summaryCounts.major }}</span>
          <span class="pill-label">重大偏离</span>
        </div>
        <div class="summary-pill indeterminate" :class="{ empty: summaryCounts.indeterminate === 0 }">
          <span class="pill-count">{{ summaryCounts.indeterminate }}</span>
          <span class="pill-label">存疑/待确认</span>
        </div>
        <div class="summary-pill alignment">
          <span class="pill-count">{{ matchedPlotsCount }}/{{ report.alignment.length }}</span>
          <span class="pill-label">剧情节点匹配</span>
        </div>
      </div>

      <!-- Tab 切换 -->
      <div class="audit-tabs">
        <button
          type="button"
          class="tab-btn"
          :class="{ active: currentTab === 'findings' }"
          @click="currentTab = 'findings'"
        >
          <i class="fa-solid fa-triangle-exclamation"></i>
          发现与冲突 ({{ report.findings.length }})
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: currentTab === 'alignment' }"
          @click="currentTab = 'alignment'"
        >
          <i class="fa-solid fa-diagram-project"></i>
          计划与情节点对照 ({{ report.alignment.length }})
        </button>
        <button
          type="button"
          class="tab-btn"
          :class="{ active: currentTab === 'actual' }"
          @click="currentTab = 'actual'"
        >
          <i class="fa-solid fa-fingerprint"></i>
          正文实际发生 ({{ actualEventsCount }})
        </button>
      </div>

      <!-- Tab 1: 发现与冲突 -->
      <section v-if="currentTab === 'findings'" class="tab-content findings-list">
        <p v-if="report.findings.length === 0" class="empty-hint">
          <i class="fa-solid fa-circle-check text-success"></i> 未发现硬冲突或泄密违规，计划对照良好。
        </p>
        <article
          v-for="finding in report.findings"
          :key="finding.findingId"
          class="finding-card"
          :class="`severity-${finding.severity.toLowerCase()} det-${finding.determination.toLowerCase()}`"
        >
          <div class="card-head">
            <span class="category-badge">{{ categoryLabel(finding.category) }}</span>
            <span class="severity-badge" :class="`badge-${finding.severity.toLowerCase()}`">{{ finding.severity }}</span>
            <span class="det-badge" :class="`badge-${finding.determination.toLowerCase()}`">{{ finding.determination }}</span>
            <span class="confidence-pill">置信度: {{ finding.confidenceBand }}</span>
          </div>

          <h4 class="finding-summary">{{ finding.summary }}</h4>
          <p class="finding-explanation">{{ finding.explanation }}</p>

          <!-- 依据正文引用 -->
          <div v-if="finding.sourceSpans.length > 0" class="source-evidence">
            <span class="evidence-label"><i class="fa-solid fa-quote-left"></i> 原文证据：</span>
            <button
              v-for="(span, sidx) in finding.sourceSpans"
              :key="sidx"
              type="button"
              class="evidence-quote"
              :title="`定位到原文 ${span.startOffset}–${span.endOffset}`"
              @click="emit('evidence-selected', span)"
            >
              "{{ span.quotedText }}"
              <small class="span-loc">({{ span.startOffset }}–{{ span.endOffset }})</small>
            </button>
          </div>

          <!-- 作者纠正操作条 -->
          <div v-if="finding.requiresAuthorResolution" class="correction-action-bar">
            <button
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-xs"
              @click="openCorrectionModal(finding)"
            >
              <i class="fa-solid fa-pen-ruler"></i> 系统理解有误？纠正解释
            </button>
          </div>
          <div
            v-if="finding.affectedPlotNodeIds?.length && ['PLAN_DRIFT', 'FORBIDDEN_OUTCOME_PRESENT', 'EARLY_REALIZATION', 'LATE_REALIZATION'].includes(finding.category)"
            class="correction-action-bar"
          >
            <button type="button" class="ink-btn ink-btn-secondary ink-btn-xs" :disabled="replanPending" @click="requestReplan">
              <i class="fa-solid fa-route"></i>
              {{ replanPending ? '生成局部重规划中…' : '基于此偏离提出局部重规划' }}
            </button>
            <span v-if="replanMessage" class="replan-message" role="status">{{ replanMessage }}</span>
          </div>
        </article>
      </section>

      <!-- Tab 2: 计划与情节点对照 -->
      <section v-else-if="currentTab === 'alignment'" class="tab-content alignment-list">
        <div
          v-for="align in report.alignment"
          :key="align.plotNodeId"
          class="align-card"
          :class="`status-${align.status.toLowerCase()}`"
        >
          <div class="align-head">
            <span class="plot-node-id">节点 ID: {{ align.plotNodeId }}</span>
            <span class="align-status-tag" :class="`tag-${align.status.toLowerCase()}`">{{ align.status }}</span>
          </div>
          <p class="align-desc">{{ align.explanation }}</p>
        </div>
      </section>

      <!-- Tab 3: 本章实际提取叙事事实 -->
      <section v-else-if="currentTab === 'actual'" class="tab-content actual-facts">
        <div class="actual-section">
          <h5><i class="fa-solid fa-calendar-day"></i> 叙事事件帧 ({{ report.interpretation.events.length }})</h5>
          <ul class="fact-list">
            <li v-for="ev in report.interpretation.events" :key="ev.eventId">
              <span class="ev-type">{{ ev.eventType }}</span>
              <span class="ev-modality">模态: {{ ev.assertion.modality }} / {{ ev.assertion.polarity }}</span>
              <span v-if="ev.stateChanges.length > 0" class="ev-changes">
                变动: {{ ev.stateChanges.map(c => `${c.stateKey}→${c.toValue}`).join(', ') }}
              </span>
            </li>
          </ul>
        </div>

        <div class="actual-section">
          <h5><i class="fa-solid fa-user-tag"></i> 识别实体候选 ({{ report.interpretation.entities.length }})</h5>
          <div class="entity-chips">
            <span
              v-for="ent in report.interpretation.entities"
              :key="ent.candidateId"
              class="entity-chip"
              :class="`res-${ent.resolution.status.toLowerCase()}`"
            >
              {{ ent.mentionText }}
              <small>({{ ent.proposedType }}: {{ ent.resolution.status }})</small>
            </span>
          </div>
        </div>
      </section>
    </div>

    <!-- 初始空白指引 -->
    <div v-else class="audit-empty-guide">
      <i class="fa-solid fa-magnifying-glass-chart empty-icon"></i>
      <h4>本章尚未执行审计</h4>
      <p>点击上方“深度分析本章”或“快速检查”，验证草稿是否违反正典事实或角色知识。</p>
    </div>

    <!-- 作者纠正弹窗 -->
    <el-dialog
      v-model="showCorrectionDialog"
      title="纠正系统叙事语义解释"
      width="520px"
      append-to-body
    >
      <div v-if="activeFindingForCorrection" class="correction-form">
        <p class="dialog-tip">
          告诉系统这段文字在作品中的真实叙事语境（例如：是否是谎言、回忆或仅是怀疑），保存后将自动重审。
        </p>
        <div class="quote-preview">
          <blockquote>"{{ activeFindingForCorrection.sourceSpans[0]?.quotedText || '' }}"</blockquote>
        </div>

        <div class="form-row">
          <template v-if="activeFindingForCorrection.candidateKind === 'ENTITY'">
            <label>实体解析：</label>
            <el-select v-model="correctionForm.entityId" placeholder="选择已确认实体">
              <el-option
                v-for="candidate in entityResolutionOptions"
                :key="candidate.entityId"
                :label="candidate.displayName"
                :value="candidate.entityId"
              />
            </el-select>
          </template>
        </div>

        <div v-if="activeFindingForCorrection.candidateKind !== 'ENTITY'" class="form-row">
          <label>模态 (Modality):</label>
          <el-select v-model="correctionForm.modality" placeholder="选择模态">
            <el-option label="确凿叙述事实 (ASSERTED)" value="ASSERTED" />
            <el-option label="角色谎言 (LIED)" value="LIED" />
            <el-option label="角色转述/引语 (QUOTED)" value="QUOTED" />
            <el-option label="假设/条件 (HYPOTHETICAL)" value="HYPOTHETICAL" />
            <el-option label="回忆 (REMEMBERED)" value="REMEMBERED" />
            <el-option label="梦境/幻象 (DREAMED)" value="DREAMED" />
            <el-option label="传闻/未证实 (RUMORED)" value="RUMORED" />
          </el-select>
        </div>

        <div v-if="activeFindingForCorrection.candidateKind !== 'ENTITY'" class="form-row">
          <label>极性 (Polarity):</label>
          <el-radio-group v-model="correctionForm.polarity">
            <el-radio label="POSITIVE">肯定/发生</el-radio>
            <el-radio label="NEGATED">否定/未发生</el-radio>
          </el-radio-group>
        </div>

        <div v-if="activeFindingForCorrection.candidateKind === 'KNOWLEDGE'" class="form-row">
          <label>知识状态纠正 (Epistemic State):</label>
          <el-select v-model="correctionForm.epistemicState" placeholder="不修改或指定状态">
            <el-option label="保持原状 / 不适用" value="" />
            <el-option label="仅怀疑/推测 (SUSPECTS)" value="SUSPECTS" />
            <el-option label="误信/谣言 (BELIEVES)" value="BELIEVES" />
            <el-option label="确凿知晓 (KNOWS)" value="KNOWS" />
            <el-option label="尚未知晓 (UNKNOWN)" value="UNKNOWN" />
          </el-select>
        </div>
      </div>

      <template #footer>
        <button type="button" class="ink-btn ink-btn-ghost" @click="showCorrectionDialog = false">取消</button>
        <button type="button" class="ink-btn ink-btn-primary" :disabled="savingCorrection" @click="saveCorrection">
          {{ savingCorrection ? '保存并重审中…' : '保存纠正并重审' }}
        </button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { piWorkbenchClient } from '@/services/pi-workbench-client'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextBridge } from '@/composables/useWorkingContextBridge'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { computeWorkingTextHash } from '@narrative-os/studio/http'
import { bindChapterAuditForSourceSubmission } from '@narrative-os/studio/http'
import type {
  ChapterAuditReport,
  ChapterAuditFinding,
  ProjectBranch,
  RevisionVector,
  ChapterRecord,
  SemanticInterpretationOverride
} from '@narrative-os/studio/http'

const props = defineProps<{
  projectBranch: ProjectBranch
  chapter: ChapterRecord | null
  revisionVector: RevisionVector | null
  draftVersion: number
  draftContent: string
}>()

const emit = defineEmits<{
  (event: 'evidence-selected', span: { startOffset: number; endOffset: number; quotedText: string }): void
}>()

const bridge = useWorkingContextBridge()

const auditing = ref(false)
const executionSessionId = ref<string | null>(null)
const cancelling = ref(false)
let restoreGeneration = 0
const error = ref('')
const report = ref<ChapterAuditReport | null>(null)
const knowledgeDecisionLabels = ref<Record<string, string>>({})
const knowledgeDecisionBusy = ref(false)
watch(() => report.value?.auditId, async (auditId) => {
  knowledgeDecisionLabels.value = {}
  if (!auditId) return
  try {
    const decisions = await narrativeOsClient.listKnowledgeAuthorDecisions(props.projectBranch, auditId)
    if (report.value?.auditId !== auditId) return
    for (const decision of decisions) knowledgeDecisionLabels.value[decision.candidateId] = { CONFIRM: '已确认', REJECT: '已拒绝', DEFER: '已暂缓' }[decision.action]
  } catch (cause) { if (report.value?.auditId === auditId) error.value = cause instanceof Error ? cause.message : String(cause) }
})
function knowledgeEntityLabel(entityId: string) {
  const entity = report.value?.interpretation.entities.find(candidate => candidate.resolution.status === 'EXISTING' && candidate.resolution.entityId === entityId)
  return entity ? `${entity.mentionText} (${entityId})` : entityId
}
function knowledgeCandidateDetails(candidate: ChapterAuditReport['interpretation']['knowledgeChanges'][number]) {
  const proposition = report.value?.interpretation.propositions?.find(item => item.propositionId === candidate.propositionId)
    ?? report.value?.interpretation.claims.find(item => item.id === candidate.propositionId)
  return JSON.stringify({
    subject: proposition && ('subject' in proposition ? proposition.subject : proposition.subjectEntityRef),
    predicateId: proposition && ('predicateId' in proposition ? proposition.predicateId : proposition.canonicalization?.predicateId),
    object: proposition?.object, effectiveBoundary: candidate.boundary
  }, null, 2)
}
function knowledgeCandidateText(propositionId: string) {
  return report.value?.interpretation.propositions?.find((item) => item.propositionId === propositionId)?.canonicalText ?? propositionId
}
async function decideKnowledge(candidateId: string, action: 'CONFIRM' | 'REJECT' | 'DEFER') {
  if (!report.value) return
  knowledgeDecisionBusy.value = true
  try {
    await narrativeOsClient.decideKnowledgeCandidate({ analysisRunId: report.value.auditId, candidateId, action })
    knowledgeDecisionLabels.value[candidateId] = { CONFIRM: '已确认', REJECT: '已拒绝', DEFER: '已暂缓' }[action]
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause) }
  finally { knowledgeDecisionBusy.value = false }
}
const currentTab = ref<'findings' | 'alignment' | 'actual'>('findings')

const showCorrectionDialog = ref(false)
const activeFindingForCorrection = ref<ChapterAuditFinding | null>(null)
const savingCorrection = ref(false)
const replanPending = ref(false)
const replanMessage = ref('')
const piWorkbench = usePiWorkbenchStore()

const correctionForm = reactive({
  modality: 'ASSERTED',
  polarity: 'POSITIVE',
  epistemicState: '',
  entityId: ''
})
const lastAuditMode = ref<'FAST' | 'FULL'>('FAST')

const entityResolutionOptions = computed(() => {
  const finding = activeFindingForCorrection.value
  const candidate = finding?.candidateId
    ? report.value?.interpretation.entities.find((item) => item.candidateId === finding.candidateId)
    : undefined
  return candidate?.resolution.status === 'AMBIGUOUS' ? candidate.resolution.candidates : []
})

const summaryCounts = computed(() => {
  if (!report.value) return { blocking: 0, major: 0, indeterminate: 0 }
  return {
    blocking: report.value.findings.filter(f => f.severity === 'BLOCKING').length,
    major: report.value.findings.filter(f => f.severity === 'MAJOR').length,
    indeterminate: report.value.findings.filter(f => f.determination === 'INDETERMINATE').length
  }
})

const matchedPlotsCount = computed(() => {
  if (!report.value) return 0
  return report.value.alignment.filter(a => a.status === 'MATCHED').length
})

const actualEventsCount = computed(() => {
  return report.value?.interpretation.events.length ?? 0
})

const restoreLatestAudit = async () => {
  const generation = ++restoreGeneration
  if (!props.chapter) return
  const scope = { ...props.projectBranch }
  const chapterId = props.chapter.chapterId
  try {
    const latest = await narrativeOsClient.getLatestChapterAudit(scope, chapterId)
    if (generation !== restoreGeneration || props.chapter?.chapterId !== chapterId ||
      props.projectBranch.projectId !== scope.projectId || props.projectBranch.branchId !== scope.branchId) return
    if (!latest) return
    const snapshot = bridge.currentSnapshot.value
    if (bindChapterAuditForSourceSubmission(latest, snapshot ?? null, { ...scope, chapterId }, props.draftContent)) {
      report.value = latest.report
      error.value = ''
    } else {
      report.value = null
      error.value = '存在上一轮审计，但它对应旧 Working Context；请重新运行审计。'
    }
  } catch (cause: any) {
    if (generation === restoreGeneration) error.value = cause?.message || '无法恢复上一轮审计结果'
  }
}

onMounted(() => { void restoreLatestAudit() })
watch(() => [props.projectBranch.projectId, props.projectBranch.branchId, props.chapter?.chapterId], () => {
  report.value = null
  error.value = ''
  void restoreLatestAudit()
})
watch(() => piWorkbench.latestAuditCompletionByChapter[JSON.stringify([props.projectBranch.projectId,
  props.projectBranch.branchId, props.chapter?.chapterId])]?.auditId, () => { void restoreLatestAudit() })
// Disconnected auto-polling on bridge.currentSnapshot.snapshotId to eliminate background HTTP churn while editing.

const cancelAudit = async () => {
  const sessionId = executionSessionId.value
  if (!sessionId) return
  cancelling.value = true
  try { await piWorkbenchClient.abortTurn(sessionId) }
  catch (cause: any) { cancelling.value = false; error.value = cause?.message || '无法取消章节审计' }
}

const categoryLabel = (cat: ChapterAuditFinding['category']): string => {
  const map: Record<string, string> = {
    CANON_CONTRADICTION: '正典硬冲突',
    KNOWLEDGE_LEAK: '角色知识越界/泄露',
    DEPENDENCY_VIOLATION: '前置依赖不满足',
    REQUIRED_OUTCOME_MISSING: '规划目标缺失',
    FORBIDDEN_OUTCOME_PRESENT: '触犯禁止事件',
    PLAN_DRIFT: '大纲计划漂移',
    EARLY_REALIZATION: '剧情提前发生',
    LATE_REALIZATION: '剧情延后发生',
    UNPLANNED_EVENT: '未规划关键事件',
    TIMELINE_RISK: '时间线冲突风险',
    IDENTITY_AMBIGUITY: '实体消歧不明',
    SEMANTIC_AMBIGUITY: '语义证据不足'
  }
  return map[cat] || cat
}

const runAudit = async (mode: 'FAST' | 'FULL') => {
  if (!props.chapter || auditing.value) return
  const scope = { ...props.projectBranch }
  const chapterId = props.chapter.chapterId
  auditing.value = true
  lastAuditMode.value = mode
  error.value = ''
  try {
    const snap = await bridge.flushPublish()
    const text = (snap.structuredState.chapterDraft as { content?: unknown } | undefined)?.content
    if (snap.projectId !== scope.projectId || snap.branchId !== scope.branchId ||
      snap.surface !== 'MANUSCRIPT' || snap.focusedObjectId !== chapterId || typeof text !== 'string') {
      throw new Error('审计快照与当前章节或正文不一致。')
    }
    if (mode === 'FULL') {
      const session = await piWorkbenchClient.createSession({ ...scope, defaultRole: 'EXTRACTOR', title: `FULL 章节审计｜${chapterId}` })
      executionSessionId.value = session.sessionId
    }
    const rep = await narrativeOsClient.runChapterAudit({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId,
      draftSnapshotId: snap.snapshotId,
      draftContentHash: snap.contentHash,
      draftTextHash: computeWorkingTextHash(text),
      draftWorkingVersion: snap.workingVersion,
      baseRevisions: {
        sourceRevisionId: snap.baseRevisions.sourceRevisionId ?? null,
        canonRevisionId: snap.baseRevisions.canonRevisionId ?? null,
        designRevisionId: snap.baseRevisions.designRevisionId ?? null,
        planRevisionId: snap.baseRevisions.planRevisionId ?? null
      },
      mode,
      includeSoftDiagnostics: true
    }, mode === 'FULL' ? { executionSessionId: executionSessionId.value!, clientId: piWorkbenchClient.clientId } : undefined)
    if (props.chapter?.chapterId === chapterId && props.projectBranch.projectId === scope.projectId && props.projectBranch.branchId === scope.branchId) {
      report.value = rep
      error.value = ''
      piWorkbench.recordAuditCompletion({ ...scope, chapterId, auditId: rep.auditId, draftSnapshotId: rep.request.draftSnapshotId })
    }
  } catch (err: any) {
    if (props.chapter?.chapterId === chapterId && props.projectBranch.projectId === scope.projectId && props.projectBranch.branchId === scope.branchId) {
      error.value = err?.message?.includes('TASK_CANCELLED') ? '章节审计已取消' : err?.message || '章节审计执行失败'
    }
  } finally {
    auditing.value = false
    executionSessionId.value = null
    cancelling.value = false
  }
}

const openCorrectionModal = (finding: ChapterAuditFinding) => {
  activeFindingForCorrection.value = finding
  const span = finding.sourceSpans[0]
  const assertionCandidate = span && [...(report.value?.interpretation.claims ?? []), ...(report.value?.interpretation.events ?? [])]
    .find((candidate: any) => candidate.sourceSpans?.some((item: any) => item.startOffset === span.startOffset && item.endOffset === span.endOffset)) as any
  const knowledgeCandidate = span && report.value?.interpretation.knowledgeChanges.find((candidate: any) => candidate.sourceSpans?.some((item: any) => item.startOffset === span.startOffset && item.endOffset === span.endOffset)) as any
  correctionForm.modality = assertionCandidate?.assertion?.modality ?? 'ASSERTED'
  correctionForm.polarity = assertionCandidate?.assertion?.polarity ?? 'POSITIVE'
  correctionForm.epistemicState = knowledgeCandidate?.toState ?? ''
  correctionForm.entityId = ''
  const entityCandidate = finding.candidateId
    ? report.value?.interpretation.entities.find((candidate) => candidate.candidateId === finding.candidateId)
    : undefined
  if (entityCandidate?.resolution.status === 'EXISTING') correctionForm.entityId = entityCandidate.resolution.entityId
  showCorrectionDialog.value = true
}

const saveCorrection = async () => {
  if (!activeFindingForCorrection.value || !report.value || !props.chapter) return
  const span = activeFindingForCorrection.value.sourceSpans[0]
  const candidateKind = activeFindingForCorrection.value.candidateKind
  const candidateFingerprint = activeFindingForCorrection.value.candidateFingerprint
  if (!span || !candidateKind || !candidateFingerprint) {
    error.value = '当前 finding 缺少可追溯的候选身份，不能提交纠正。请重新运行审计。'
    return
  }
  if (!activeFindingForCorrection.value.candidateId || !report.value.interpretation.schemaVersion || !report.value.interpretation.recipeVersion) {
    error.value = '当前 finding 缺少分析运行或候选版本信息，不能提交纠正。请重新运行审计。'
    return
  }
  if (candidateKind === 'KNOWLEDGE' && !correctionForm.epistemicState) {
    error.value = '知识纠正必须明确选择 KNOWS、BELIEVES、SUSPECTS 或 UNKNOWN。'
    return
  }
  if (candidateKind === 'ENTITY' && !correctionForm.entityId) {
    error.value = '实体纠正必须选择一个当前项目/分支中的正式实体。'
    return
  }
  const assertionCandidateForFinding = candidateKind === 'CLAIM'
    ? report.value.interpretation.claims.find((candidate) => candidate.id === activeFindingForCorrection.value?.candidateId)
    : candidateKind === 'EVENT'
      ? report.value.interpretation.events.find((candidate) => candidate.eventId === activeFindingForCorrection.value?.candidateId)
      : undefined

  savingCorrection.value = true
  try {
    const override: SemanticInterpretationOverride = {
      // The Runtime owns correction identity; this value is only a request
      // placeholder for backward-compatible transport typing.
      overrideId: 'client-requested',
      projectId: props.projectBranch.projectId,
      branchId: props.projectBranch.branchId,
      sourceContentHash: span.contentHash,
      sourceSpan: span,
      candidateKind,
      candidateFingerprint,
      analysisRunId: report.value.auditId,
      candidateId: activeFindingForCorrection.value.candidateId,
      interpretationVersion: `${report.value.interpretation.schemaVersion}:${report.value.interpretation.recipeVersion}`,
      correction: candidateKind === 'KNOWLEDGE'
        ? { toState: correctionForm.epistemicState as any }
        : candidateKind === 'ENTITY'
          ? { resolution: { status: 'EXISTING', entityId: correctionForm.entityId }, entityId: correctionForm.entityId }
          : {
              assertion: {
                polarity: correctionForm.polarity as any,
                modality: correctionForm.modality as any,
                narrativeLayer: assertionCandidateForFinding?.assertion.narrativeLayer ?? 'CURRENT_SCENE',
                certainty: assertionCandidateForFinding?.assertion.certainty ?? 'EXPLICIT'
              }
            },
      createdAt: Date.now()
    }
    await narrativeOsClient.putSemanticInterpretationOverride(override)
    showCorrectionDialog.value = false
    report.value = await narrativeOsClient.reevaluateSemanticAudit(
      props.projectBranch, props.chapter.chapterId
    )
  } catch (err: any) {
    error.value = err?.message || '保存纠正失败'
  } finally {
    savingCorrection.value = false
  }
}

const requestReplan = async () => {
  if (!report.value) return
  const sessionId = piWorkbench.activeSessionId
  if (!sessionId) {
    replanMessage.value = '请先在 Pi 工作台打开一个与当前项目/分支绑定的正式会话。'
    return
  }
  replanPending.value = true
  replanMessage.value = ''
  try {
    const result = await narrativeOsClient.proposeDraftReplan({
      auditId: report.value.auditId,
      sessionId,
      idempotencyKey: `replan-${report.value.auditId}`
    }) as { affectedPlotNodeIds?: readonly string[] }
    replanMessage.value = `已生成候选提案，影响 ${result.affectedPlotNodeIds?.length ?? 0} 个剧情节点；请在 Pi 产物中审阅后再应用。`
  } catch (err: any) {
    replanMessage.value = err?.message || '局部重规划生成失败'
  } finally {
    replanPending.value = false
  }
}

defineExpose({
  runAudit,
  getAnalysisBinding: (contentHash?: string) => {
    if (!report.value || (contentHash && report.value.request.draftContentHash !== contentHash)) return null
    return {
      analysisRunId: report.value.auditId,
      interpretationVersion: `${report.value.interpretation.schemaVersion}:${report.value.interpretation.recipeVersion}`
    }
  }
})
</script>

<style scoped>
.chapter-audit-panel {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  box-shadow: var(--nos-shadow-xs);
}

.audit-header {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.header-title-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.title-wrap h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--nos-text-primary);
}

.coverage-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-pill);
  font-weight: 600;
}
.coverage-badge.full { background: var(--state-success-surface); color: var(--state-success-on); }
.coverage-badge.partial { background: var(--state-warning-surface); color: var(--state-warning-on); }

.panel-desc {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
  line-height: 1.5;
}

.header-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.audit-loading, .audit-empty-guide {
  padding: 28px 16px;
  text-align: center;
  color: var(--nos-text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.empty-icon {
  font-size: 28px;
  opacity: 0.45;
  color: var(--nos-accent);
}

.audit-error {
  color: var(--state-danger-on);
  background: var(--state-danger-surface);
  border: 1px solid var(--state-danger-border);
  border-radius: var(--nos-radius-sm);
  padding: 8px 12px;
  font-size: 12px;
  margin: 0;
}

.knowledge-decisions {
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.knowledge-decisions h4 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--nos-text-primary);
}

.knowledge-decisions > p {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.knowledge-decision-row {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}

.knowledge-decision-row p {
  margin: 0;
  color: var(--nos-text-primary);
}

.knowledge-decision-row blockquote {
  margin: 0;
  padding: 6px 10px;
  border-left: 3px solid var(--nos-accent);
  background: var(--nos-surface-2);
  border-radius: 0 var(--nos-radius-xs) var(--nos-radius-xs) 0;
  color: var(--nos-text-secondary);
  font-style: italic;
}

.audit-summary-strip {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.summary-pill {
  padding: 5px 11px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
}
.summary-pill.blocking { border-color: var(--state-danger-border); background: var(--state-danger-surface); color: var(--state-danger-on); }
.summary-pill.major { border-color: var(--state-warning-border); background: var(--state-warning-surface); color: var(--state-warning-on); }
.summary-pill.empty { opacity: 0.58; border-color: var(--nos-border); background: var(--nos-surface-2); color: var(--nos-text-muted); }

.pill-count {
  font-weight: 700;
  font-family: var(--nos-font-mono);
}

.audit-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--nos-border);
  padding-bottom: 8px;
  flex-wrap: wrap;
}

.tab-btn {
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--nos-radius-sm);
  padding: 5px 11px;
  font-size: 12px;
  color: var(--nos-text-secondary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: all 0.14s ease;
}
.tab-btn:hover:not(.active) {
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
}
.tab-btn.active {
  background: var(--nos-accent-bg);
  border-color: var(--nos-accent-border);
  color: var(--nos-accent);
  font-weight: 600;
}

.tab-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 380px;
  overflow-y: auto;
}

.finding-card {
  padding: 12px 14px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.finding-card.severity-blocking { border-left: 3px solid var(--state-danger); }
.finding-card.severity-major { border-left: 3px solid var(--state-warning); }
.finding-card.severity-soft { border-left: 3px solid var(--nos-ns-plan); }

.card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
}

.category-badge { font-weight: 600; color: var(--nos-text-primary); }
.severity-badge, .det-badge { padding: 1px 6px; border-radius: var(--nos-radius-xs); font-family: var(--nos-font-mono); font-weight: 600; }
.badge-blocking { background: var(--state-danger-surface); color: var(--state-danger-on); }
.badge-major { background: var(--state-warning-surface); color: var(--state-warning-on); }
.badge-violated { background: var(--state-danger-surface); color: var(--state-danger-on); }
.badge-indeterminate { background: var(--nos-surface-3); color: var(--nos-text-secondary); }
.confidence-pill { margin-left: auto; color: var(--nos-text-muted); font-family: var(--nos-font-mono); }

.finding-summary {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--nos-text-primary);
}

.finding-explanation {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
  line-height: 1.5;
}

.source-evidence {
  font-size: 12px;
  color: var(--nos-text-secondary);
}
.source-evidence blockquote,
.source-evidence .evidence-quote {
  margin: 4px 0 0 0;
  padding: 6px 10px;
  border-left: 2px solid var(--nos-accent);
  background: var(--nos-surface-1);
  border-radius: 0 var(--nos-radius-xs) var(--nos-radius-xs) 0;
  font-style: italic;
}
.source-evidence .evidence-quote {
  display: block;
  width: 100%;
  text-align: left;
  font: inherit;
  color: inherit;
  cursor: pointer;
  border-top: 0;
  border-right: 0;
  border-bottom: 0;
  transition: background-color 0.14s ease;
}
.source-evidence .evidence-quote:hover {
  background: var(--nos-surface-3);
}

.align-card {
  padding: 10px 12px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.align-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
}
.align-status-tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--nos-radius-xs);
  font-weight: 600;
}
.tag-matched { background: var(--state-success-surface); color: var(--state-success-on); }
.tag-diverged { background: var(--state-danger-surface); color: var(--state-danger-on); }
.tag-early, .tag-late, .tag-partial { background: var(--state-warning-surface); color: var(--state-warning-on); }
.tag-skipped { background: var(--nos-surface-3); color: var(--nos-text-secondary); }

.dialog-tip {
  font-size: 12px;
  color: var(--nos-text-secondary);
  margin-bottom: 12px;
}

.form-row {
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.form-row label {
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-primary);
}
.knowledge-decision-row pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--nos-font-mono);
  font-size: 11px;
  background: var(--nos-surface-2);
  padding: 8px;
  border-radius: var(--nos-radius-xs);
  margin: 6px 0 0;
}
</style>
