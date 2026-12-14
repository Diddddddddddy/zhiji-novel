<template>
  <section class="review-inbox">
    <header class="page-header">
      <div>
        <p class="eyebrow">Authority Review Gate</p>
        <h1>审阅收件箱</h1>
        <p>所有接受、拒绝与 Finding 裁决均通过 Runtime Review Gate 执行，确保正典变更可追溯。</p>
      </div>
      <button type="button" class="ink-btn ink-btn-outline" @click="load">
        <i class="fa-solid fa-rotate"></i>
        <span>刷新</span>
      </button>
    </header>

    <div class="inbox-grid">
      <aside class="fusion-card list-pane">
        <div class="pane-head">
          <span>待审列表</span>
          <span class="count-pill font-mono">{{ items.length }}</span>
        </div>
        <div class="list-body">
          <button
            v-for="item in items"
            :key="item.id"
            type="button"
            class="item"
            :class="{ active: selected?.id === item.id }"
            @click="selected = item"
          >
            <div class="item-top">
              <strong>{{ item.title }}</strong>
              <span class="status-pill" :class="item.isBlocking ? 'blocking' : 'pending'">
                {{ item.isBlocking ? '阻断' : '待审' }}
              </span>
            </div>
            <small class="item-type font-mono">{{ item.type }}</small>
            <p class="item-summary">{{ item.semanticSummary }}</p>
          </button>
          <div v-if="!items.length" class="empty-state">
            <i class="fa-regular fa-circle-check"></i>
            <p>当前没有待审项目。</p>
          </div>
        </div>
      </aside>

      <main v-if="selected" class="fusion-card detail-pane">
        <div class="detail-top">
          <div>
            <h2>{{ selected.title }}</h2>
            <p class="detail-summary">{{ selected.semanticSummary }}</p>
          </div>
          <span class="status-pill lg" :class="selected.isBlocking ? 'blocking' : 'pending'">
            {{ selected.isBlocking ? 'BLOCKING' : 'PENDING' }}
          </span>
        </div>

        <dl class="meta-grid">
          <dt>类型</dt>
          <dd class="font-mono">{{ selected.type }}</dd>
          <dt>产生者</dt>
          <dd>{{ selected.sourceRole ?? 'AUTHOR' }} · <span class="font-mono">{{ selected.sourceActor.kind }}:{{ selected.sourceActor.id }}</span></dd>
          <dt>Base Revision</dt>
          <dd class="font-mono">{{ selected.baseRevisionId ?? 'None' }}</dd>
          <dt>Scope</dt>
          <dd class="font-mono">{{ selected.scope.projectId }}/{{ selected.scope.branchId }}{{ selected.scope.chapterId ? `/${selected.scope.chapterId}` : '' }}</dd>
        </dl>

        <section v-if="selected.findings?.length" class="findings-section">
          <h3>发现与冲突 ({{ selected.findings.length }})</h3>
          <article v-for="finding in selected.findings" :key="finding.id" class="finding-item">
            <div class="finding-head">
              <strong class="font-mono">{{ finding.severity }} · {{ finding.category }}</strong>
              <button type="button" class="ink-btn ink-btn-sm ink-btn-outline" @click="resolve(finding.id)">
                作者决定解决
              </button>
            </div>
            <p>{{ finding.message }}</p>
          </article>
        </section>

        <footer class="detail-footer">
          <button type="button" class="ink-btn ink-btn-outline" @click="reject">拒绝</button>
          <button type="button" class="ink-btn ink-btn-primary" :disabled="selected.isBlocking" @click="accept">接受</button>
        </footer>
      </main>

      <main v-else class="fusion-card empty-detail">
        <i class="fa-solid fa-inbox"></i>
        <p>从左侧选择一个审阅项目，查看语义摘要、证据链并做出权威决策。</p>
      </main>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { narrativeOsClient } from '@/services/narrative-os-client'
import type { AuthorReviewItem } from '@narrative-os/studio/http'

const route = useRoute()
const items = ref<readonly AuthorReviewItem[]>([])
const selected = ref<AuthorReviewItem | null>(null)
const scope = computed(() => ({
  projectId: String(route.params.projectId ?? ''),
  branchId: String(route.params.branchId ?? 'main')
}))

const load = async () => {
  if (!scope.value.projectId) return
  items.value = await narrativeOsClient.listReviews(scope.value)
  if (selected.value) {
    selected.value = items.value.find(item => item.id === selected.value?.id) ?? null
  }
}

const accept = async () => {
  if (!selected.value) return
  try {
    await narrativeOsClient.acceptReview(selected.value.id)
    await load()
    ElMessage.success('已提交接受决定')
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

const reject = async () => {
  if (!selected.value) return
  try {
    await narrativeOsClient.rejectReview(selected.value.id, '作者拒绝该项')
    await load()
    ElMessage.success('已拒绝')
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

const resolve = async (findingId: string) => {
  if (!selected.value) return
  try {
    await narrativeOsClient.resolveFinding({
      reviewItemId: selected.value.id,
      findingId,
      scope: selected.value.scope,
      operationId: `author-resolution-${crypto.randomUUID()}`,
      resolutionType: 'AUTHOR_DECISION',
      actor: { kind: 'user', id: 'author-main' },
      note: '作者决定'
    })
    await load()
    ElMessage.success('Finding resolution 已提交')
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

onMounted(() => void load().catch(error => ElMessage.error(String(error))))
</script>

<style scoped lang="scss">
.review-inbox {
  padding: 24px 28px 36px;
  min-height: 100%;
  color: var(--nos-text-primary);
  max-width: 1200px;
  margin: 0 auto;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  margin-bottom: 20px;
}

.eyebrow {
  margin: 0 0 4px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--nos-accent);
}

h1 {
  margin: 0 0 6px;
  font-size: 22px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
}

.page-header p:last-child {
  margin: 0;
  font-size: 13px;
  color: var(--nos-text-secondary);
}

.inbox-grid {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.list-pane {
  overflow: hidden;
}

.pane-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 14px;
  background: var(--nos-surface-2);
  border-bottom: 1px solid var(--nos-border);
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-secondary);
}

.count-pill {
  padding: 1px 7px;
  border-radius: var(--nos-radius-pill);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  font-size: 11px;
}

.list-body {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 70vh;
  overflow-y: auto;
}

.item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 11px 12px;
  border: 1px solid transparent;
  border-radius: var(--nos-radius-md);
  background: transparent;
  color: var(--nos-text-primary);
  text-align: left;
  cursor: pointer;
  transition: all 0.14s ease;

  &:hover:not(.active) {
    background: var(--nos-surface-2);
  }

  &.active {
    background: var(--nav-active-bg);
    border-color: var(--nos-accent-border);
    box-shadow: inset 3px 0 0 var(--nos-accent);
  }
}

.item-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;

  strong {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.item-type {
  font-size: 11px;
  color: var(--nos-text-muted);
}

.item-summary {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.status-pill {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: var(--nos-radius-pill);
  white-space: nowrap;

  &.lg {
    font-size: 11px;
    padding: 4px 10px;
  }

  &.blocking {
    background: var(--state-danger-surface);
    color: var(--state-danger-on);
    border: 1px solid var(--state-danger-border);
  }

  &.pending {
    background: var(--state-warning-surface);
    color: var(--state-warning-on);
    border: 1px solid var(--state-warning-border);
  }
}

.detail-pane {
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.detail-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--nos-border);

  h2 {
    margin: 0 0 6px;
    font-size: 18px;
    font-family: var(--nos-font-manuscript);
  }

  .detail-summary {
    margin: 0;
    font-size: 13px;
    color: var(--nos-text-secondary);
    line-height: 1.55;
  }
}

.meta-grid {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 10px 14px;
  margin: 0;
  padding: 14px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  font-size: 12px;

  dt {
    color: var(--nos-text-muted);
    font-weight: 600;
  }

  dd {
    margin: 0;
    color: var(--nos-text-primary);
    word-break: break-all;
  }
}

.findings-section {
  display: flex;
  flex-direction: column;
  gap: 10px;

  h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
  }
}

.finding-item {
  padding: 12px 14px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  border-left: 3px solid var(--state-warning);
  border-radius: var(--nos-radius-md);
  display: flex;
  flex-direction: column;
  gap: 6px;

  p {
    margin: 0;
    font-size: 13px;
    color: var(--nos-text-secondary);
    line-height: 1.5;
  }
}

.finding-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}

.detail-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--nos-border);
}

.empty-state,
.empty-detail {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 44px 20px;
  text-align: center;
  color: var(--nos-text-muted);
  font-size: 13px;

  i {
    font-size: 28px;
    opacity: 0.45;
    color: var(--nos-accent);
  }
}

@media (max-width: 860px) {
  .review-inbox { padding: 16px; }
  .inbox-grid { grid-template-columns: 1fr; }
}
</style>
