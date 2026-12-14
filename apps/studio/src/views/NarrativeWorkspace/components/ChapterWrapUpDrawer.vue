<template>
  <el-drawer
    :model-value="visible"
    title="检查并收尾"
    size="520px"
    @close="emit('close')"
  >
    <div class="wrap-body">
      <p v-if="errorMsg" class="wrap-error" role="alert">
        <span>{{ errorMsg }}</span>
        <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="runGateCheck">重试</button>
      </p>

      <!-- 步骤 1：秒级硬伤体检（0 模型消耗，毫秒返回） -->
      <section class="wrap-card">
        <div class="section-head">
          <div class="head-title">
            <span class="step-num">1</span>
            <strong>秒级硬伤体检</strong>
            <span class="sub-tag">零等待 · 核对时间线 / 境界 / 生死 / 道具 / 原话</span>
          </div>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" :disabled="gateLoading" @click="runGateCheck">
            <i class="fa-solid fa-rotate" :class="{ 'fa-spin': gateLoading }"></i> 重新体检
          </button>
        </div>

        <div v-if="gateLoading" class="inline-loading">
          <i class="fa-solid fa-spinner fa-spin"></i> 正在核对本章连续性与硬设定…
        </div>
        <div v-else-if="gateResult" class="gate-result" :class="gateResult.passed ? 'is-ok' : 'is-danger'">
          <div class="gate-banner">
            <i :class="gateResult.passed ? 'fa-solid fa-circle-check' : 'fa-solid fa-triangle-exclamation'"></i>
            <span>
              {{
                gateResult.passed
                  ? '未发现硬伤矛盾，可以安心收尾定稿'
                  : `发现 ${gateResult.p0Findings.length} 处必改硬伤，建议先修复再定稿`
              }}
            </span>
          </div>

          <ul v-if="gateResult.p0Findings.length > 0" class="finding-list">
            <li v-for="(item, idx) in gateResult.p0Findings" :key="`p0-${idx}`" class="finding-p0">
              <span class="sev-pill p0">硬伤</span>
              <div class="finding-copy">
                <strong>{{ gateCodeLabel(item.code) }}</strong>
                <p>{{ item.message }}</p>
                <small v-if="item.evidence">原文：“{{ item.evidence }}”</small>
              </div>
            </li>
          </ul>

          <ul v-if="gateResult.p1Findings.length > 0" class="finding-list">
            <li v-for="(item, idx) in gateResult.p1Findings" :key="`p1-${idx}`" class="finding-p1">
              <span class="sev-pill p1">留意</span>
              <div class="finding-copy">
                <strong>{{ gateCodeLabel(item.code) }}</strong>
                <p>{{ item.message }}</p>
              </div>
            </li>
          </ul>

          <div v-if="gateResult.styleAlerts.length > 0" class="style-alerts">
            <span class="style-alerts-title">文风提醒：</span>
            <span v-for="(alert, idx) in gateResult.styleAlerts" :key="`style-${idx}`" class="style-chip" :title="alert.note">
              {{ styleCodeLabel(alert.code) }}（{{ alert.count }} 处）
            </span>
          </div>

          <div v-if="!gateResult.passed || gateResult.p1Findings.length > 0" class="gate-actions">
            <button type="button" class="ink-btn ink-btn-primary ink-btn-sm" @click="askAiFixFindings">
              <i class="fa-solid fa-wand-magic-sparkles"></i> 让 AI 精准修复以上问题
            </button>
          </div>
        </div>
      </section>

      <!-- 步骤 2：请主编冷读审稿（独立跨模型文学 + 逻辑双维评审） -->
      <section class="wrap-card">
        <div class="section-head">
          <div class="head-title">
            <span class="step-num">2</span>
            <strong>主编独立冷读审稿</strong>
            <span class="sub-tag">可选 · 剧情逻辑 + 观感节奏双维度</span>
          </div>
          <button
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :disabled="reviewLoading || !draftContent.trim()"
            @click="runColdReadReview"
          >
            <i class="fa-solid" :class="reviewLoading ? 'fa-spinner fa-spin' : 'fa-glasses'"></i>
            {{ reviewLoading ? '主编审阅中…' : reviewReport ? '重新冷读' : '开始冷读审稿' }}
          </button>
        </div>

        <div v-if="reviewReport" class="review-result">
          <div class="review-score-row">
            <span class="score-badge" :class="reviewReport.verdict === 'PASS' ? 'pass' : 'revise'">
              {{ reviewReport.verdict === 'PASS' ? '建议通过' : '建议修改' }} · {{ reviewReport.score }} 分
            </span>
            <span v-if="reviewReport.literaryReview" class="literary-badge">
              阅读观感：{{ literaryVerdictLabel(reviewReport.literaryReview.literaryVerdict) }}（{{ reviewReport.literaryReview.literaryScore }} 分）
            </span>
          </div>

          <div v-if="reviewReport.literaryReview" class="literary-box">
            <p v-if="reviewReport.literaryReview.characterCharmAndVoice">
              <strong>人物魅力与语感：</strong>{{ reviewReport.literaryReview.characterCharmAndVoice }}
            </p>
            <p v-if="reviewReport.literaryReview.proseAndPacingNote">
              <strong>节奏与行文：</strong>{{ reviewReport.literaryReview.proseAndPacingNote }}
            </p>
            <div v-if="reviewReport.literaryReview.seamAndRedundancyIssues.length > 0">
              <strong>接缝与水分提示：</strong>
              <ul class="compact-bullets">
                <li v-for="(s, idx) in reviewReport.literaryReview.seamAndRedundancyIssues" :key="idx">{{ s }}</li>
              </ul>
            </div>
          </div>

          <div v-if="reviewReport.mergedP0Issues.length > 0" class="review-issues">
            <strong>发现的硬伤：</strong>
            <ul class="compact-bullets danger-bullets">
              <li v-for="(issue, idx) in reviewReport.mergedP0Issues" :key="idx">{{ issue }}</li>
            </ul>
          </div>

          <div v-if="reviewReport.modelReview?.strengthsToKeep.length" class="review-strengths">
            <strong>本章亮点（修改时保留）：</strong>
            <ul class="compact-bullets">
              <li v-for="(s, idx) in reviewReport.modelReview.strengthsToKeep" :key="idx">{{ s }}</li>
            </ul>
          </div>

          <div v-if="reviewReport.modelReview?.minimalFixPlan" class="fix-plan-box">
            <strong>最小修改方案：</strong>
            <p>{{ reviewReport.modelReview.minimalFixPlan }}</p>
            <button type="button" class="ink-btn ink-btn-outline ink-btn-sm" @click="askAiFollowReview">
              <i class="fa-solid fa-wand-magic-sparkles"></i> 按此意见让 AI 协助修改
            </button>
          </div>
        </div>
        <p v-else class="empty-hint">像真实责编一样冷读全章，挑出人物动机、节奏拖沓与 AI 腔，不会改动您的原文。</p>
      </section>

      <!-- 步骤 3：一键整章去接缝精修（可选） -->
      <section class="wrap-card">
        <div class="section-head">
          <div class="head-title">
            <span class="step-num">3</span>
            <strong>一键顺稿去接缝</strong>
            <span class="sub-tag">可选 · 消除多场拼接痕迹与水分</span>
          </div>
          <button
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :disabled="editorialLoading || !draftContent.trim()"
            @click="runEditorialPass"
          >
            <i class="fa-solid" :class="editorialLoading ? 'fa-spinner fa-spin' : 'fa-feather'"></i>
            {{ editorialLoading ? '顺稿精修中…' : '一键顺稿' }}
          </button>
        </div>

        <div v-if="editorialResult" class="editorial-box">
          <div class="editorial-meta">
            <span>{{ editorialResult.originalChars }} 字 → <strong>{{ editorialResult.editedChars }} 字</strong></span>
            <span v-if="editorialResult.compressionPct > 0">精简 {{ editorialResult.compressionPct.toFixed(1) }}%</span>
            <span :class="editorialResult.engineeringGateAfter.passed ? 'ok-text' : 'warn-text'">
              {{ editorialResult.engineeringGateAfter.passed ? '精修后硬伤体检通过' : '精修后仍有待查问题' }}
            </span>
          </div>
          <pre class="editorial-preview">{{ editorialResult.editedText.slice(0, 700) }}{{ editorialResult.editedText.length > 700 ? '\n…（采纳后可随时撤回）' : '' }}</pre>
          <div class="editorial-actions">
            <button type="button" class="ink-btn ink-btn-primary ink-btn-sm" @click="adoptEditorialPass">
              <i class="fa-solid fa-check"></i> 采纳顺稿结果
            </button>
            <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="editorialResult = null">
              放弃
            </button>
          </div>
        </div>
        <p v-else class="empty-hint">自动平滑多场过渡、压掉重复描写并严守原话与规则；生成后先预览再决定是否采纳。</p>
      </section>

      <!-- 步骤 4：新词条、伏笔与确认定稿 -->
      <section class="wrap-card">
        <div class="section-head">
          <div class="head-title">
            <span class="step-num">4</span>
            <strong>记忆整理与确认定稿</strong>
          </div>
        </div>

        <div v-if="pendingProposals.length > 0" class="sub-block">
          <div class="sub-block-title">新出现的人物 / 设定（{{ pendingProposals.length }}）</div>
          <div class="card-stack">
            <div v-for="prop in pendingProposals" :key="prop.id" class="mini-card">
              <div class="mini-head">
                <strong>{{ prop.title }}</strong>
                <span class="pill">{{ entityKindLabel(prop.entityKind) }}</span>
              </div>
              <p class="mini-desc">{{ prop.summary }}</p>
              <div class="mini-actions">
                <button
                  type="button"
                  class="ink-btn ink-btn-primary ink-btn-sm"
                  :disabled="busyId === prop.id"
                  @click="decideProp(prop.id, 'ACCEPT', prop.suggestedCategory)"
                >
                  收录进百科
                </button>
                <button
                  type="button"
                  class="ink-btn ink-btn-ghost ink-btn-sm"
                  :disabled="busyId === prop.id"
                  @click="decideProp(prop.id, 'DISMISS')"
                >
                  忽略
                </button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="activeLoops.length > 0" class="sub-block">
          <div class="sub-block-title">待回收伏笔（{{ activeLoops.length }}）</div>
          <div class="card-stack">
            <div v-for="loop in activeLoops.slice(0, 6)" :key="loop.id" class="mini-card">
              <div class="mini-head">
                <span class="pill">第 {{ loop.openedChapterOrder }} 章埋下</span>
              </div>
              <p class="mini-desc">{{ loop.text }}</p>
              <div class="mini-actions">
                <button
                  type="button"
                  class="ink-btn ink-btn-secondary ink-btn-sm"
                  :disabled="busyId === loop.id"
                  @click="setLoop(loop.id, 'RESOLVED')"
                >
                  本章已回收
                </button>
                <button
                  type="button"
                  class="ink-btn ink-btn-ghost ink-btn-sm"
                  :disabled="busyId === loop.id"
                  @click="setLoop(loop.id, 'SUPERSEDED')"
                >
                  不再使用
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="finalize-footer">
          <button
            type="button"
            class="ink-btn ink-btn-outline"
            :disabled="finalizing || savingMemoryOnly"
            @click="saveMemoryOnly"
          >
            <i class="fa-solid" :class="savingMemoryOnly ? 'fa-spinner fa-spin' : 'fa-layer-group'"></i>
            {{ savingMemoryOnly ? '正在更新本章记忆…' : '仅更新本章记忆（暂不定稿）' }}
          </button>
          <button
            type="button"
            class="ink-btn ink-btn-primary finalize-btn"
            :disabled="finalizing || savingMemoryOnly || !draftContent.trim()"
            @click="confirmFinalizeChapter"
          >
            <i class="fa-solid" :class="finalizing ? 'fa-spinner fa-spin' : 'fa-circle-check'"></i>
            {{ finalizing ? '正在定稿并同步百科…' : '确认定稿' }}
          </button>
        </div>
      </section>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { usePiDock } from '@/composables/usePiDock'
import {
  narrativeOsClient,
  type AdversarialCriticReport,
  type ChapterEditorialPassResult,
  type ChapterOpenLoopItem,
  type DeterministicChapterGateResult,
  type OpenLoopOverrideStatus,
  type ProjectBranch,
  type WikiCategory,
  type WikiEntityProposal,
} from '@/services/narrative-os-client'

const props = defineProps<{
  visible: boolean
  projectBranch: ProjectBranch
  chapterId: string
  chapterOrder: number
  chapterTitle: string
  draftContent: string
  ensureSavedAndConsolidated: () => Promise<void>
  finalizeChapter: () => Promise<void>
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'updated'): void
  (e: 'adopt-edited-text', editedText: string): void
}>()

const piDock = usePiDock()

const gateLoading = ref(false)
const gateResult = ref<DeterministicChapterGateResult | null>(null)
const reviewLoading = ref(false)
const reviewReport = ref<AdversarialCriticReport | null>(null)
const editorialLoading = ref(false)
const editorialResult = ref<ChapterEditorialPassResult | null>(null)
const finalizing = ref(false)
const savingMemoryOnly = ref(false)
const errorMsg = ref('')

const pendingProposals = ref<WikiEntityProposal[]>([])
const activeLoops = ref<ChapterOpenLoopItem[]>([])
const busyId = ref<string | null>(null)

const gateCodeLabel = (code: string): string => ({
  TIMELINE_REGRESSION: '时间线倒流',
  RELATIVE_TIME_MISMATCH: '前后时间表述冲突',
  REALM_DRIFT: '人物境界/实力前后不一致',
  DISABLED_ENTITY_REUSED: '已失效/损毁器物被再次使用',
  ITEM_PROPERTY_DRIFT: '物品材质/外观前后不一致',
  RELATION_POLARITY_FLIP: '人物关系突变缺少铺垫',
  SPOILER_LEAK: '提前泄露后续剧透',
  LITERAL_COUNT_MISMATCH: '数量/人数前后不符',
  CHAPTER_OPENING_DUPLICATION: '章首与前章结尾重复',
  DEAD_CHARACTER_ACTING: '已身亡角色再次行动',
  STATE_ANOMALY_CARRIED: '前文遗留状态异常',
  HALLUCINATED_CALLBACK_QUOTE: '回忆引用的前文原话失真',
  UNHANDLED_DEADLINE_SKIP: '时间期限已到未作交代',
  SCENE_EXIT_TELEPORT: '人物位置承接瞬移',
  PROP_APPEARANCE_DRIFT: '道具外观描写冲突',
}[code] ?? code)

const styleCodeLabel = (code: string): string => ({
  ADJECTIVE_ADVERB_STACKING: '形容词/副词堆砌',
  CLICHE_CHAPTER_ENDING: '套路化章尾',
  MODERN_MEME_INTRUSION: '出戏网络梗',
  FAKE_FLIP_SENTENCE: '“不是…而是…”套句偏多',
  RECORD_LOG_CLICHE: '流水账汇报感',
  SHORT_PARAGRAPH_STACCATO: '碎短段过多',
  SAME_SENTENCE_IDIOM_DUP: '同句成语重复',
}[code] ?? code)

const literaryVerdictLabel = (v: string): string => ({
  STRONG: '阅读流畅出色',
  ACCEPTABLE: '整体通顺可读',
  NEEDS_POLISH: '建议稍作润色',
}[v] ?? v)

const entityKindLabel = (k: string): string => ({
  PERSON: '人物',
  LOCATION: '地点',
  FACTION: '势力',
  ITEM: '物品',
  RULE: '世界规则',
  SECRET: '秘密伏笔',
}[k] ?? '设定')

let runSeq = 0
const runGateCheck = async () => {
  if (!props.visible || !props.chapterId) return
  const seq = ++runSeq
  gateLoading.value = true
  errorMsg.value = ''
  try {
    const [gate, proposals, ledger] = await Promise.all([
      narrativeOsClient
        .checkChapterDeterministicGate(props.projectBranch, props.chapterId, {
          chapterOrder: props.chapterOrder,
          draftText: props.draftContent,
          includeDraftOverlay: true,
        })
        .catch(() => null),
      narrativeOsClient
        .listWikiProposals(props.projectBranch, 'PENDING', {
          chapterId: props.chapterId,
          onlyValidEvidence: true,
        })
        .catch(() => [] as readonly WikiEntityProposal[]),
      narrativeOsClient
        .getStoryProgressLedger(props.projectBranch, {
          boundaryChapterId: props.chapterId,
          includeDraftOverlay: true,
        })
        .catch(() => null),
    ])
    if (seq !== runSeq) return
    gateResult.value = gate
    pendingProposals.value = [...proposals]
    activeLoops.value = [...(ledger?.activeOpenLoopItems ?? [])]
  } catch (err: any) {
    if (seq === runSeq) {
      errorMsg.value = err?.message || '本章体检未能完成，请重试'
    }
  } finally {
    if (seq === runSeq) gateLoading.value = false
  }
}

const runColdReadReview = async () => {
  if (!props.chapterId || reviewLoading.value) return
  reviewLoading.value = true
  errorMsg.value = ''
  try {
    reviewReport.value = await narrativeOsClient.runChapterReview(props.projectBranch, props.chapterId, {
      chapterOrder: props.chapterOrder,
      chapterTitle: props.chapterTitle,
      draftText: props.draftContent,
      includeDraftOverlay: true,
    })
    if (reviewReport.value?.deterministicGate) {
      gateResult.value = reviewReport.value.deterministicGate
    }
  } catch (err: any) {
    errorMsg.value = err?.message || '主编冷读审稿失败，请检查模型配置'
  } finally {
    reviewLoading.value = false
  }
}

const runEditorialPass = async () => {
  if (!props.chapterId || editorialLoading.value) return
  editorialLoading.value = true
  errorMsg.value = ''
  try {
    editorialResult.value = await narrativeOsClient.runChapterEditorialPass(props.projectBranch, props.chapterId, {
      chapterOrder: props.chapterOrder,
      chapterTitle: props.chapterTitle,
      draftText: props.draftContent,
      includeDraftOverlay: true,
    })
  } catch (err: any) {
    errorMsg.value = err?.message || '一键顺稿失败，请检查模型配置'
  } finally {
    editorialLoading.value = false
  }
}

const adoptEditorialPass = () => {
  if (!editorialResult.value?.editedText) return
  emit('adopt-edited-text', editorialResult.value.editedText)
  ElMessage.success('已将顺稿结果写入正文（不满意可随时撤销）')
  editorialResult.value = null
}

const askAiFixFindings = () => {
  if (!gateResult.value) return
  const lines = [
    ...gateResult.value.p0Findings.map((f, i) => `${i + 1}. [${gateCodeLabel(f.code)}] ${f.message}`),
    ...gateResult.value.p1Findings.map((f, i) => `留意 ${i + 1}. [${gateCodeLabel(f.code)}] ${f.message}`),
  ]
  const prompt = `请帮我精准修复第${props.chapterOrder}章《${props.chapterTitle}》中检测到的以下连贯性问题（只修改有问题之处，保留其余情节与文风）：\n${lines.join('\n')}`
  piDock.focusWithRole('WRITER', prompt, { autoSend: true })
  emit('close')
}

const askAiFollowReview = () => {
  if (!reviewReport.value?.modelReview) return
  const prompt = `请按照以下主编冷读意见，协助修改第${props.chapterOrder}章《${props.chapterTitle}》（保留本章亮点，不要改动既定规则）：\n${reviewReport.value.modelReview.minimalFixPlan}`
  piDock.focusWithRole('WRITER', prompt, { autoSend: true })
  emit('close')
}

const decideProp = async (
  proposalId: string,
  action: 'ACCEPT' | 'DISMISS',
  category?: WikiCategory
) => {
  const targetProp = pendingProposals.value.find((p) => p.id === proposalId)
  busyId.value = proposalId
  try {
    await narrativeOsClient.decideWikiProposal({
      proposalId,
      action,
      scope: props.projectBranch,
      evidenceChapterId: targetProp?.sourceChapterId ?? props.chapterId,
      ...(targetProp?.evidenceId ? { evidenceId: targetProp.evidenceId } : {}),
      ...(targetProp?.sourceContentHash ? { expectedSourceContentHash: targetProp.sourceContentHash } : {}),
      ...(category ? { category } : {}),
    })
    pendingProposals.value = pendingProposals.value.filter((p) => p.id !== proposalId)
    emit('updated')
    ElMessage.success(action === 'ACCEPT' ? '已收录进作品百科' : '已忽略')
  } catch (err: any) {
    ElMessage.error(err?.message || '处理失败')
  } finally {
    busyId.value = null
  }
}

const setLoop = async (loopId: string, status: OpenLoopOverrideStatus) => {
  busyId.value = loopId
  try {
    await narrativeOsClient.setOpenLoopStatus(props.projectBranch, loopId, status, {
      effectiveChapterOrder: props.chapterOrder,
      resolvedChapterOrder: props.chapterOrder,
      note: status === 'RESOLVED' ? `第${props.chapterOrder}章收尾确认回收` : `第${props.chapterOrder}章标记不再使用`,
    })
    activeLoops.value = activeLoops.value.filter((l) => l.id !== loopId)
    emit('updated')
    ElMessage.success(status === 'RESOLVED' ? '已标记本章回收' : '已移除该伏笔')
  } catch (err: any) {
    ElMessage.error(err?.message || '更新伏笔状态失败')
  } finally {
    busyId.value = null
  }
}

const saveMemoryOnly = async () => {
  savingMemoryOnly.value = true
  errorMsg.value = ''
  try {
    await props.ensureSavedAndConsolidated()
    await runGateCheck()
    emit('updated')
    ElMessage.success('已保存草稿并更新本章记忆与百科')
  } catch (err: any) {
    errorMsg.value = err?.message || '记忆更新失败'
  } finally {
    savingMemoryOnly.value = false
  }
}

const confirmFinalizeChapter = async () => {
  finalizing.value = true
  errorMsg.value = ''
  try {
    await props.finalizeChapter()
    emit('updated')
    ElMessage.success(`第 ${props.chapterOrder} 章已定稿，百科与分卷进度已同步更新`)
    emit('close')
  } catch (err: any) {
    errorMsg.value = err?.message || '定稿失败，请检查后重试'
  } finally {
    finalizing.value = false
  }
}

watch(
  () => [props.visible, props.projectBranch.projectId, props.projectBranch.branchId, props.chapterId] as const,
  ([vis]) => {
    if (vis) {
      reviewReport.value = null
      editorialResult.value = null
      void runGateCheck()
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.wrap-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.wrap-error {
  margin: 0;
  padding: 9px 12px;
  border-radius: var(--nos-radius-sm);
  background: var(--state-danger-surface);
  border: 1px solid var(--state-danger-border);
  color: var(--state-danger-on);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wrap-card {
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-1);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.head-title {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 13.5px;
}

.step-num {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.sub-tag {
  font-size: 11px;
  color: var(--nos-text-muted);
}

.inline-loading {
  font-size: 12.5px;
  color: var(--nos-text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}

.gate-result {
  border-radius: var(--nos-radius-sm);
  padding: 10px 12px;
  border: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 8px;

  &.is-ok {
    border-color: var(--state-success-border);
    background: var(--state-success-surface);
    .gate-banner { color: var(--state-success-on); }
  }

  &.is-danger {
    border-color: var(--state-danger-border);
    background: var(--state-danger-surface);
    .gate-banner { color: var(--state-danger-on); }
  }
}

.gate-banner {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
}

.finding-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.finding-p0, .finding-p1 {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 8px 10px;
  font-size: 12px;
}

.sev-pill {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: var(--nos-radius-xs);
  white-space: nowrap;
  &.p0 { background: var(--state-danger-surface); color: var(--state-danger-on); border: 1px solid var(--state-danger-border); }
  &.p1 { background: var(--state-warning-surface); color: var(--state-warning-on); border: 1px solid var(--state-warning-border); }
}

.finding-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  p { margin: 0; color: var(--nos-text-primary); line-height: 1.45; }
  small { color: var(--nos-text-muted); }
}

.style-alerts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
}

.style-alerts-title {
  color: var(--nos-text-secondary);
  font-weight: 600;
}

.style-chip {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
}

.gate-actions, .editorial-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.review-result {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 12.5px;
}

.review-score-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.score-badge {
  padding: 3px 10px;
  border-radius: 999px;
  font-weight: 700;
  font-size: 12px;
  &.pass { background: var(--state-success-surface); color: var(--state-success-on); border: 1px solid var(--state-success-border); }
  &.revise { background: var(--state-warning-surface); color: var(--state-warning-on); border: 1px solid var(--state-warning-border); }
}

.literary-badge {
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-size: 12px;
  font-weight: 600;
}

.literary-box, .fix-plan-box {
  padding: 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  display: flex;
  flex-direction: column;
  gap: 6px;
  p { margin: 0; line-height: 1.5; }
}

.compact-bullets {
  margin: 4px 0 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.danger-bullets {
  color: var(--state-danger-on);
}

.editorial-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.editorial-meta {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.ok-text { color: var(--state-success-on); font-weight: 600; }
.warn-text { color: var(--state-warning-on); font-weight: 600; }

.editorial-preview {
  margin: 0;
  padding: 10px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  font-family: var(--nos-font-manuscript);
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  max-height: 220px;
  overflow-y: auto;
}

.empty-hint {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-muted);
  line-height: 1.5;
}

.sub-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sub-block-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-secondary);
}

.card-stack {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.mini-card {
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 8px 10px;
  background: var(--nos-surface-2);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.mini-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
}

.pill {
  font-size: 11px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
}

.mini-desc {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-primary);
}

.mini-actions {
  display: flex;
  gap: 6px;
}

.finalize-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--nos-border-subtle);
  flex-wrap: wrap;
}

.finalize-btn {
  margin-left: auto;
  padding: 8px 18px;
  font-weight: 600;
}
</style>
