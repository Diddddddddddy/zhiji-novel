<template>
  <section class="beat-card-panel" :class="{ 'is-locked': status === 'LOCKED' }">
    <div class="beat-card-bar">
      <div class="bar-left" @click="expanded = !expanded">
        <i class="fa-solid" :class="expanded ? 'fa-chevron-down' : 'fa-chevron-right'"></i>
        <span class="bar-title">本章细纲</span>
        <span class="status-pill" :class="statusClass">{{ statusLabel }}</span>
        <span v-if="coreGoal.trim()" class="goal-preview">{{ coreGoal.trim() }}</span>
        <span v-else class="goal-placeholder">尚未填写本章细纲，可点击展开填写或让 AI 助手帮您梳理</span>
      </div>
      <div class="bar-actions">
        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          title="让 AI 助手一起打磨本章细纲"
          @click="askPiRefineBeatCard"
        >
          <i class="fa-solid fa-comments"></i> 找 AI 磨细纲
        </button>
        <button
          type="button"
          class="ink-btn ink-btn-secondary ink-btn-sm"
          :disabled="checkingDrift"
          title="对照本章细纲检查正文是否跑偏"
          @click="runDriftCheck"
        >
          <i class="fa-solid fa-shield-halved"></i>
          {{ checkingDrift ? '检查中…' : '对照细纲' }}
        </button>
      </div>
    </div>

    <p v-if="loadError" class="beat-error-bar" role="alert">
      <i class="fa-solid fa-circle-exclamation"></i> {{ loadError }}
    </p>

    <!-- Pi 口语细纲差异预览条 -->
    <div v-if="pendingPiDraft" class="pi-diff-box">
      <div class="pi-diff-head">
        <strong><i class="fa-solid fa-wand-magic-sparkles text-accent"></i> Pi 建议更新本章细纲卡（差异预览）</strong>
        <div class="pi-diff-actions">
          <button type="button" class="ink-btn ink-btn-primary ink-btn-sm" :disabled="saving" @click="applyPiDraft(true)">
            确认采纳并锁定
          </button>
          <button type="button" class="ink-btn ink-btn-secondary ink-btn-sm" :disabled="saving" @click="applyPiDraft(false)">
            填入草稿
          </button>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="pendingPiDraft = null">
            忽略
          </button>
        </div>
      </div>
      <ul class="pi-diff-list">
        <li v-if="pendingPiDraft.coreGoal !== undefined">
          <span class="diff-key">核心目标：</span>
          <span class="diff-old">{{ coreGoal || '（空）' }}</span> → <span class="diff-new">{{ pendingPiDraft.coreGoal }}</span>
        </li>
        <li v-if="pendingPiDraft.beats">
          <span class="diff-key">情节点：</span>
          <span class="diff-new">{{ pendingPiDraft.beats.join(' / ') }}</span>
        </li>
        <li v-if="pendingPiDraft.povChoiceAndEmotion !== undefined">
          <span class="diff-key">选择与情绪：</span>
          <span class="diff-new">{{ pendingPiDraft.povChoiceAndEmotion }}</span>
        </li>
        <li v-if="pendingPiDraft.mustHonorRules">
          <span class="diff-key">必兑现规则：</span>
          <span class="diff-new">{{ pendingPiDraft.mustHonorRules.join(', ') }}</span>
        </li>
        <li v-if="pendingPiDraft.forbiddenSpoilers">
          <span class="diff-key">禁止剧透：</span>
          <span class="diff-new">{{ pendingPiDraft.forbiddenSpoilers.join(', ') }}</span>
        </li>
      </ul>
    </div>

    <div v-if="expanded" class="beat-card-body">
      <div class="beat-grid">
        <label class="beat-field beat-span-2">
          <span class="field-label">1. 本章核心目标与冲突</span>
          <input
            v-model="coreGoal"
            type="text"
            class="ink-input"
            placeholder="例如：江渡用铁钎测出灰幕规律，并在渡口与艾琳达成三日交易"
          />
        </label>

        <label class="beat-field beat-span-2">
          <span class="field-label">2. 情节点推进（每行一条，2–4 条即可）</span>
          <textarea
            v-model="beatsText"
            rows="3"
            class="ink-textarea"
            placeholder="例如：&#10;1) 发现灰幕对静止物体推进、对重复动作忽略&#10;2) 与艾琳爆发路线争执，主动抛出三天粮交易"
          ></textarea>
        </label>

        <label class="beat-field">
          <span class="field-label">3. 主角选择与目标情绪</span>
          <input
            v-model="povChoiceAndEmotion"
            type="text"
            class="ink-input"
            placeholder="例如：压抑冷静中的第一次主动托底"
          />
        </label>

        <label class="beat-field">
          <span class="field-label">4. 必兑现设定 / 规则（逗号分隔）</span>
          <input
            v-model="mustHonorRulesText"
            type="text"
            class="ink-input"
            placeholder="例如：铁钎已撬弯, 词条会低概率误判"
          />
        </label>

        <label class="beat-field beat-span-2">
          <span class="field-label">5. 本章禁止提前剧透 / 禁止破坏的底线（逗号分隔）</span>
          <input
            v-model="forbiddenSpoilersText"
            type="text"
            class="ink-input"
            placeholder="例如：不能提前点破江渡是 AI, 已死的老霍克不能再出场"
          />
        </label>

        <div v-if="enteringOpenLoopItems.length > 0" class="beat-field beat-span-2">
          <span class="field-label">6. 本章计划推进 / 回收的伏笔（点击勾选）</span>
          <div class="loop-chip-list">
            <button
              v-for="loop in enteringOpenLoopItems.slice(0, 12)"
              :key="loop.id"
              type="button"
              class="loop-chip"
              :class="{ 'is-selected': targetLoopIds.includes(loop.id) }"
              :title="loop.text"
              @click="toggleTargetLoop(loop.id)"
            >
              <span class="loop-chip-id">{{ loop.id }}</span>
              <span class="loop-chip-text">{{ loop.text }}</span>
            </button>
          </div>
        </div>
      </div>

      <div class="beat-footer">
        <div class="footer-left">
          <button
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            :disabled="saving"
            @click="saveCard('DRAFT')"
          >
            <i class="fa-solid fa-floppy-disk"></i> 保存细纲草稿
          </button>
          <button
            type="button"
            class="ink-btn ink-btn-primary ink-btn-sm"
            :disabled="saving"
            @click="saveCard(status === 'LOCKED' ? 'DRAFT' : 'LOCKED')"
          >
            <i class="fa-solid" :class="status === 'LOCKED' ? 'fa-lock-open' : 'fa-lock'"></i>
            {{ status === 'LOCKED' ? '解锁修改' : '锁定本张细纲契约' }}
          </button>
        </div>
        <div class="footer-right">
          <button
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :disabled="saving"
            @click="askPiWriteByBeatCard"
          >
            <i class="fa-solid fa-pen-nib"></i> 按细纲生成正文
          </button>
        </div>
      </div>
    </div>

    <p v-if="driftError" class="beat-error-bar" role="alert">
      <i class="fa-solid fa-circle-exclamation"></i> {{ driftError }}
      <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="runDriftCheck">重试快检</button>
    </p>

    <!-- 防跑偏快检结果区 -->
    <div
      v-if="driftResult"
      class="drift-result-box"
      :class="[
        driftResult.aligned && !isDriftStale && !driftError ? 'is-aligned' : 'is-drifted',
        { 'is-stale': isDriftStale || Boolean(driftError) }
      ]"
    >
      <div class="drift-head">
        <span>
          <i class="fa-solid" :class="isDriftStale || driftError ? 'fa-clock-rotate-left' : driftResult.aligned ? 'fa-circle-check' : 'fa-triangle-exclamation'"></i>
          <strong>{{ isDriftStale || driftError ? `上次报告已过期（细纲 v${driftResult.checkedCardVersion} · 请重新快检）` : driftResult.summary }}</strong>
          <small class="drift-mode">
            {{
              driftResult.verificationMode === 'FULL_LLM'
                ? 'LLM 全量比对'
                : driftResult.verificationMode === 'TRUNCATED_LLM'
                  ? '部分覆盖（末尾未检）'
                  : driftResult.verificationMode === 'PARTIAL_KEYWORD_ONLY'
                    ? '部分关键词兜底'
                    : driftResult.verificationMode
            }}
            · 细纲 v{{ driftResult.checkedCardVersion }}
            <template v-if="driftResult.totalChars > 0">
              · 覆盖 {{ driftResult.evaluatedChars }}/{{ driftResult.totalChars }} 字
            </template>
          </small>
        </span>
        <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="driftResult = null">关闭</button>
      </div>
      <ul v-if="driftResult.findings.length > 0" class="drift-list">
        <li v-for="(f, idx) in driftResult.findings" :key="idx" class="drift-item" :class="`sev-${f.severity.toLowerCase()}`">
          <span class="sev-badge">{{ f.severity }}</span>
          <div class="drift-detail-wrap">
            <strong>{{ f.title }}</strong>
            <p>{{ f.detail }}</p>
            <small v-if="f.evidenceQuote">原文依据：“{{ f.evidenceQuote }}”</small>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  computeWorkingTextHash,
  narrativeOsClient,
  type ChapterBeatCard,
  type ChapterBeatCardStatus,
  type ChapterDriftCheckResult,
  type ChapterOpenLoopItem,
  type ProjectBranch,
} from '@/services/narrative-os-client'
import { usePiDock } from '@/composables/usePiDock'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import type { ExtractedBeatCardDraft } from '@/utils/pi-content-format'

const props = defineProps<{
  projectBranch: ProjectBranch
  chapterId: string
  chapterOrder: number
  enteringOpenLoopItems: readonly ChapterOpenLoopItem[]
  currentDraftContent: string
  currentDraftVersion: number
  ensureDraftSaved?: () => Promise<void>
}>()

const piDock = usePiDock()
const deliveryStore = useWorkbenchDeliveryStore()

const expanded = ref(false)
const saving = ref(false)
const checkingDrift = ref(false)
const loadError = ref('')
const driftError = ref('')
const loadedCard = ref<ChapterBeatCard | null>(null)
const cardVersion = ref(0)
const driftResult = ref<ChapterDriftCheckResult | null>(null)
const pendingPiDraft = ref<ExtractedBeatCardDraft | null>(null)

const status = ref<ChapterBeatCardStatus>('DRAFT')
const coreGoal = ref('')
const beatsText = ref('')
const povChoiceAndEmotion = ref('')
const mustHonorRulesText = ref('')
const forbiddenSpoilersText = ref('')
const targetLoopIds = ref<string[]>([])

const splitTokens = (raw: string): string[] =>
  raw
    .split(/[\n,，、;；]/)
    .map((s) => s.trim())
    .filter(Boolean)

const splitLines = (raw: string): string[] =>
  raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

const isCardDirty = computed(() => {
  if (!loadedCard.value) {
    return Boolean(
      coreGoal.value.trim() ||
        beatsText.value.trim() ||
        povChoiceAndEmotion.value.trim() ||
        mustHonorRulesText.value.trim() ||
        forbiddenSpoilersText.value.trim() ||
        targetLoopIds.value.length > 0
    )
  }
  const c = loadedCard.value
  return (
    coreGoal.value.trim() !== c.coreGoal.trim() ||
    JSON.stringify(splitLines(beatsText.value)) !== JSON.stringify(c.beats) ||
    povChoiceAndEmotion.value.trim() !== c.povChoiceAndEmotion.trim() ||
    JSON.stringify(splitTokens(mustHonorRulesText.value)) !== JSON.stringify(c.mustHonorRules) ||
    JSON.stringify(splitTokens(forbiddenSpoilersText.value)) !== JSON.stringify(c.forbiddenSpoilers) ||
    JSON.stringify([...targetLoopIds.value].sort()) !== JSON.stringify([...c.targetLoopIds].sort())
  )
})

const currentDraftHash = computed(() => computeWorkingTextHash(props.currentDraftContent.trim()))
const isDriftStale = computed(() => {
  if (!driftResult.value) return false
  if (isCardDirty.value) return true
  if (driftResult.value.checkedCardVersion !== cardVersion.value) return true
  if (driftResult.value.checkedContentHash !== currentDraftHash.value) return true
  return false
})

const statusLabel = computed(() => {
  if (!loadedCard.value) return '未建细纲'
  return status.value === 'LOCKED' ? '已定稿细纲' : '细纲草稿'
})

const statusClass = computed(() => {
  if (!loadedCard.value) return 'is-empty'
  return status.value === 'LOCKED' ? 'is-locked' : 'is-draft'
})

const resetFields = () => {
  loadedCard.value = null
  cardVersion.value = 0
  status.value = 'DRAFT'
  coreGoal.value = ''
  beatsText.value = ''
  povChoiceAndEmotion.value = ''
  mustHonorRulesText.value = ''
  forbiddenSpoilersText.value = ''
  targetLoopIds.value = []
  driftResult.value = null
  driftError.value = ''
  pendingPiDraft.value = null
  loadError.value = ''
}

let loadSeq = 0
const loadBeatCard = async () => {
  const reqId = ++loadSeq
  const targetChapterId = props.chapterId
  resetFields()
  try {
    const card = await narrativeOsClient.getChapterBeatCard(props.projectBranch, targetChapterId)
    if (reqId !== loadSeq || props.chapterId !== targetChapterId) return
    loadedCard.value = card
    if (card) {
      cardVersion.value = card.cardVersion ?? 1
      status.value = card.status
      coreGoal.value = card.coreGoal
      beatsText.value = card.beats.join('\n')
      povChoiceAndEmotion.value = card.povChoiceAndEmotion
      mustHonorRulesText.value = card.mustHonorRules.join(', ')
      forbiddenSpoilersText.value = card.forbiddenSpoilers.join(', ')
      targetLoopIds.value = [...card.targetLoopIds]
    }
  } catch (err: any) {
    if (reqId !== loadSeq || props.chapterId !== targetChapterId) return
    loadError.value = err?.message || '读取本章细纲卡失败'
  }
}

const toggleTargetLoop = (id: string) => {
  if (targetLoopIds.value.includes(id)) {
    targetLoopIds.value = targetLoopIds.value.filter((x) => x !== id)
  } else {
    targetLoopIds.value = [...targetLoopIds.value, id]
  }
}

const saveCard = async (nextStatus: ChapterBeatCardStatus): Promise<boolean> => {
  saving.value = true
  const targetProjectId = props.projectBranch.projectId
  const targetBranchId = props.projectBranch.branchId
  const targetChapterId = props.chapterId
  try {
    const saved = await narrativeOsClient.saveChapterBeatCard({
      projectId: targetProjectId,
      branchId: targetBranchId,
      chapterId: targetChapterId,
      chapterOrder: props.chapterOrder,
      ...(loadedCard.value ? { expectedCardVersion: cardVersion.value } : {}),
      status: nextStatus,
      coreGoal: coreGoal.value,
      beats: splitLines(beatsText.value),
      povChoiceAndEmotion: povChoiceAndEmotion.value,
      mustHonorRules: splitTokens(mustHonorRulesText.value),
      forbiddenSpoilers: splitTokens(forbiddenSpoilersText.value),
      targetLoopIds: targetLoopIds.value,
    })
    if (
      props.projectBranch.projectId !== targetProjectId ||
      props.projectBranch.branchId !== targetBranchId ||
      props.chapterId !== targetChapterId
    ) {
      return false
    }
    loadedCard.value = saved
    cardVersion.value = saved.cardVersion ?? cardVersion.value + 1
    status.value = saved.status
    ElMessage.success(nextStatus === 'LOCKED' ? `已锁定本章细纲微契约 (v${cardVersion.value})` : `已保存细纲草稿 (v${cardVersion.value})`)
    return true
  } catch (err: any) {
    ElMessage.error(err?.message || '保存细纲卡失败')
    return false
  } finally {
    saving.value = false
  }
}

const applyPiDraft = async (andLock: boolean) => {
  const d = pendingPiDraft.value
  if (!d) return
  if (d.coreGoal !== undefined) coreGoal.value = d.coreGoal
  if (d.beats) beatsText.value = d.beats.join('\n')
  if (d.povChoiceAndEmotion !== undefined) povChoiceAndEmotion.value = d.povChoiceAndEmotion
  if (d.mustHonorRules) mustHonorRulesText.value = d.mustHonorRules.join(', ')
  if (d.forbiddenSpoilers) forbiddenSpoilersText.value = d.forbiddenSpoilers.join(', ')
  if (d.targetLoopIds) targetLoopIds.value = [...d.targetLoopIds]
  const ok = await saveCard(andLock ? 'LOCKED' : 'DRAFT')
  if (ok) {
    pendingPiDraft.value = null
  }
}

const runDriftCheck = async () => {
  checkingDrift.value = true
  driftError.value = ''
  const targetProjectId = props.projectBranch.projectId
  const targetBranchId = props.projectBranch.branchId
  const targetChapterId = props.chapterId
  try {
    if (props.ensureDraftSaved) {
      await props.ensureDraftSaved()
    }
    const result = await narrativeOsClient.checkChapterBeatDrift(
      { projectId: targetProjectId, branchId: targetBranchId },
      targetChapterId,
      {
        expectedDraftVersion: props.currentDraftVersion,
        ...(loadedCard.value ? { expectedCardVersion: cardVersion.value } : {}),
      }
    )
    if (
      props.projectBranch.projectId !== targetProjectId ||
      props.projectBranch.branchId !== targetBranchId ||
      props.chapterId !== targetChapterId
    ) {
      return
    }
    driftResult.value = result
  } catch (err: any) {
    if (props.chapterId === targetChapterId) {
      driftError.value = err?.message || '防跑偏快检失败'
    }
    ElMessage.error(err?.message || '防跑偏快检失败')
  } finally {
    checkingDrift.value = false
  }
}

const askPiRefineBeatCard = () => {
  const prompt = coreGoal.value.trim()
    ? `我们一起磨一下第${props.chapterOrder}章的细纲卡：目前核心目标是「${coreGoal.value.trim()}」，帮我拆成 3 个有冲突、有转折的情节点，提醒我哪些伏笔和硬状态别写崩，并在末尾附带 beatCardDraft JSON 方便我一键采纳。`
    : `我准备写第${props.chapterOrder}章，还没定细纲。结合上一章结尾和目前还没回收的伏笔，你用口语给我出 1 个本章细纲卡建议并在末尾附带 beatCardDraft JSON，我确认后直接锁定开写。`
  piDock.focusWithRole('PLANNER', prompt)
}

const askPiWriteByBeatCard = async () => {
  if (!coreGoal.value.trim()) {
    ElMessage.warning('请先填写本章核心目标，再按细纲生成正文')
    expanded.value = true
    return
  }
  if (!loadedCard.value || status.value !== 'LOCKED' || isCardDirty.value) {
    const locked = await saveCard('LOCKED')
    if (!locked) return
  }
  const prompt = `请严格按照第${props.chapterOrder}章已锁定的「本章细纲微契约 v${cardVersion.value}」起草本章正文：注意别破坏禁止剧透底线，并把必兑现设定自然融进动作和对话里，别写创作说明。`
  piDock.focusWithRole('WRITER', prompt, {
    expectedBeatCard: { chapterId: props.chapterId, cardVersion: cardVersion.value },
  })
}

watch(
  () => deliveryStore.pendingDeliveries.length,
  () => {
    const matched = deliveryStore.pendingDeliveries.filter(
      (item) =>
        item.target === 'beat_card_apply_draft' &&
        (!item.projectId || item.projectId === props.projectBranch.projectId) &&
        (!item.branchId || item.branchId === props.projectBranch.branchId) &&
        (!item.chapterId || item.chapterId === props.chapterId)
    )
    if (matched.length === 0) return
    const consumed = deliveryStore.consumeDeliveriesFor(['beat_card_apply_draft'], {
      projectId: props.projectBranch.projectId,
      branchId: props.projectBranch.branchId,
      chapterId: props.chapterId,
    })
    const latest = consumed[consumed.length - 1]
    if (latest?.beatCardDraft) {
      pendingPiDraft.value = latest.beatCardDraft
      expanded.value = true
    }
  },
  { immediate: true }
)

watch(
  () => [props.projectBranch.projectId, props.projectBranch.branchId, props.chapterId],
  () => {
    void loadBeatCard()
  },
  { immediate: true }
)

defineExpose({ runDriftCheck, driftResult })
</script>

<style scoped>
.beat-card-panel {
  border: 1px solid var(--nos-border);
  border-radius: 10px;
  background: var(--nos-surface);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 10px;
}

.beat-card-panel.is-locked {
  border-color: var(--nos-accent);
}

.beat-card-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.bar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 220px;
  cursor: pointer;
}

.bar-title {
  font-weight: 600;
  font-size: 13px;
  white-space: nowrap;
}

.status-pill,
.ver-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--nos-border);
  white-space: nowrap;
}

.status-pill.is-locked {
  background: var(--nos-accent);
  border-color: var(--nos-accent);
  color: #fff;
  font-weight: 600;
}

.status-pill.is-draft {
  color: var(--nos-accent);
  border-color: var(--nos-accent);
}

.goal-preview {
  font-size: 12.5px;
  color: var(--nos-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.goal-placeholder {
  font-size: 12px;
  color: var(--nos-text-muted);
}

.bar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.beat-error-bar {
  margin: 0;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(220, 38, 38, 0.1);
  color: #dc2626;
  font-size: 12px;
}

.pi-diff-box {
  border: 1px solid var(--nos-accent);
  border-radius: 8px;
  background: var(--nos-bg);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pi-diff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
}

.pi-diff-actions {
  display: flex;
  gap: 6px;
}

.pi-diff-list {
  margin: 0;
  padding-left: 16px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.diff-key {
  font-weight: 600;
}

.diff-old {
  color: var(--nos-text-muted);
  text-decoration: line-through;
}

.diff-new {
  color: var(--nos-accent);
  font-weight: 500;
}

.beat-card-body {
  border-top: 1px solid var(--nos-border);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.beat-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.beat-span-2 {
  grid-column: span 2;
}

.beat-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-label {
  font-size: 12px;
  color: var(--nos-text-secondary);
  font-weight: 500;
}

.ink-input,
.ink-textarea {
  width: 100%;
  border: 1px solid var(--nos-border);
  border-radius: 7px;
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  padding: 6px 9px;
  font-size: 12.5px;
}

.loop-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.loop-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 320px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-secondary);
  font-size: 11.5px;
  cursor: pointer;
}

.loop-chip.is-selected {
  border-color: var(--nos-accent);
  background: color-mix(in srgb, var(--nos-accent) 14%, transparent);
  color: var(--nos-text-primary);
}

.loop-chip-id {
  font-weight: 600;
  color: var(--nos-accent);
}

.loop-chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.beat-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.footer-left,
.footer-right {
  display: flex;
  align-items: center;
  gap: 6px;
}

.drift-result-box {
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.drift-result-box.is-aligned {
  border-color: #16a34a;
}

.drift-result-box.is-drifted {
  border-color: #dc2626;
}

.drift-result-box.is-stale {
  border-color: #d97706;
  opacity: 0.9;
}

.drift-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
}

.drift-mode {
  margin-left: 8px;
  color: var(--nos-text-muted);
}

.drift-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.drift-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--nos-surface);
}

.sev-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--nos-border);
}

.drift-item.sev-blocking .sev-badge {
  background: #dc2626;
  color: #fff;
}

.drift-item.sev-warning .sev-badge {
  background: #d97706;
  color: #fff;
}

.drift-detail-wrap p {
  margin: 2px 0;
  color: var(--nos-text-secondary);
}

.drift-detail-wrap small {
  color: var(--nos-text-muted);
}
</style>
