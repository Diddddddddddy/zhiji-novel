<template>
  <div class="evidence-trace-view">
    <div class="trace-header">
      <div class="header-summary">
        <h2 class="section-title">证据链溯源 (Evidence Trace)</h2>
        <p class="section-desc">
          查验叙事事实的客观证据链条：断言/状态/认知 → 正典权威事实 → EvidenceAnchor (证据锚点) → 不可变 SourceRevision (手稿版本) → 确切原文引段。
        </p>
      </div>

      <div class="search-anchor-box">
        <input
          v-model="anchorIdInput"
          class="ink-input anchor-input"
          type="text"
          placeholder="输入 EvidenceAnchor ID (例如: anchor-123)"
        />
        <button type="button" class="ink-btn ink-btn-primary" :disabled="loading || !anchorIdInput.trim()" @click="loadAnchor">
          溯源查验
        </button>
      </div>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在读取证据锚点与手稿版本链...</p>
    </div>

    <div v-else-if="!anchor && !error" class="empty-state">
      <p>请输入 EvidenceAnchor ID 或从“正典时间线”/“搜索”中点击证据链接进入溯源。</p>
    </div>

    <div v-else-if="error" class="error-state">
      <p>❌ {{ error }}</p>
    </div>

    <div v-else-if="anchor" class="trace-flow">
      <!-- Step 1: Claim / Assertion -->
      <div class="trace-step">
        <div class="step-badge">1. 正典断言 / 事实</div>
        <div class="step-card">
          <div class="card-line">
            <span class="label">断言类型:</span>
            <span class="val">{{ claimInfo.type }}</span>
          </div>
          <div class="card-line">
            <span class="label">断言概要:</span>
            <span class="val strong">{{ claimInfo.summary }}</span>
          </div>
        </div>
      </div>

      <div class="trace-connector">⬇️ 绑定证据锚点</div>

      <!-- Step 2: Evidence Anchor -->
      <div class="trace-step">
        <div class="step-badge">2. 证据锚点 (EvidenceAnchor)</div>
        <div class="step-card anchor-card">
          <div class="card-line">
            <span class="label">锚点 ID:</span>
            <code class="val mono">{{ anchor.id }}</code>
          </div>
          <div class="card-line">
            <span class="label">偏移范围:</span>
            <span class="val mono">[{{ anchor.startOffset }}, {{ anchor.endOffset }}]</span>
          </div>
          <div class="card-line">
            <span class="label">引用哈希:</span>
            <span class="val mono">{{ anchor.quoteHash }}</span>
          </div>
          <div class="card-line">
            <span class="label">创建时间:</span>
            <span class="val">{{ new Date(anchor.createdAt).toLocaleString() }}</span>
          </div>
        </div>
      </div>

      <div class="trace-connector">⬇️ 索引手稿不可变版本</div>

      <!-- Step 3: Source Revision -->
      <div class="trace-step">
        <div class="step-badge">3. 不可变手稿版本 (SourceRevision)</div>
        <div class="step-card source-card">
          <div class="card-line">
            <span class="label">版本 ID:</span>
            <code class="val mono">{{ anchor.sourceRevisionId }}</code>
          </div>
          <div class="card-line">
            <span class="label">来源渠道:</span>
            <span class="val">{{ anchor.origin?.source ?? 'MANUSCRIPT' }}</span>
          </div>
        </div>
      </div>

      <div class="trace-connector">⬇️ 确切手稿原文</div>

      <!-- Step 4: Exact Manuscript Quote -->
      <div class="trace-step">
        <div class="step-badge">4. 确切原文引段 (Exact Manuscript Quote)</div>
        <div class="step-card quote-card">
          <blockquote class="manuscript-quote">
            “{{ anchor.quotedText }}”
          </blockquote>
          <div class="quote-footer">
            <span>字符数: {{ anchor.quotedText.length }} 字</span>
            <button type="button" class="bind-pi-btn" @click="bindAnchorToPi">
              将证据锚点聚焦到 Pi Workbench
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type { EvidenceAnchor, SourceRevision } from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
  initialAnchorId?: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const loading = ref(false)
const error = ref<string | null>(null)
const anchorIdInput = ref(props.initialAnchorId ?? '')
const anchor = ref<EvidenceAnchor | null>(null)
const sourceRevision = ref<SourceRevision | null>(null)

const claimInfo = ref<{ type: string; summary: string }>({
  type: 'CANON_FACT',
  summary: '正典事实由该证据支持'
})

const loadAnchor = async () => {
  if (!anchorIdInput.value.trim()) return
  loading.value = true
  error.value = null
  try {
    const res = await narrativeOsClient.getEvidenceAnchor(anchorIdInput.value.trim())
    if (!res) {
      error.value = `未找到 ID 为 '${anchorIdInput.value.trim()}' 的证据锚点。`
      anchor.value = null
      return
    }
    anchor.value = res
  } catch (err: any) {
    error.value = String(err.message ?? err)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  if (props.initialAnchorId) {
    loadAnchor()
  }
})

watch(() => props.initialAnchorId, (newId) => {
  if (newId) {
    anchorIdInput.value = newId
    loadAnchor()
  }
})

const bindAnchorToPi = () => {
  if (!anchor.value) return
  workingContextStore.setFocusedObject('EVIDENCE_ANCHOR', anchor.value.id)
  emit('selectObject', 'EVIDENCE_ANCHOR', anchor.value.id)
}
</script>

<style scoped>
.evidence-trace-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.trace-header {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 16px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}

.section-title {
  margin: 0 0 6px 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.section-desc {
  margin: 0;
  font-size: 13px;
  color: var(--ink-muted, #64748b);
  line-height: 1.5;
}

.search-anchor-box {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.anchor-input {
  width: 240px;
  padding: 8px 12px;
  border: 1px solid var(--ui-border, #cbd5e1);
  border-radius: 6px;
  font-size: 13px;
}

.loading-state, .empty-state, .error-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.error-state {
  color: var(--state-danger-on);
}

.trace-flow {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: 720px;
  margin: 0 auto;
  width: 100%;
}

.trace-step {
  width: 100%;
}

.step-badge {
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-secondary);
  margin-bottom: 4px;
}

.step-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.anchor-card { border-left: 4px solid #f59e0b; }
.source-card { border-left: 4px solid #3b82f6; }
.quote-card { border-left: 4px solid #10b981; background: var(--state-success-surface); }

.card-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.label {
  color: var(--ink-muted, #64748b);
  min-width: 80px;
}

.val.mono {
  font-family: monospace;
}

.val.strong {
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.verified-badge {
  background: var(--state-success-surface);
  color: var(--state-success-on);
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
}

.trace-connector {
  font-size: 12px;
  color: var(--nos-text-muted);
  font-weight: 500;
}

.manuscript-quote {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--state-success-on);
  font-style: italic;
}

.quote-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-top: 1px dashed #bbf7d0;
  padding-top: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--state-success-on);
}

.bind-pi-btn {
  background: transparent;
  border: none;
  color: var(--state-success-on);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}
</style>
