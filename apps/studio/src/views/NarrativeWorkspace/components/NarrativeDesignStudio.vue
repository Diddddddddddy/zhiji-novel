<template>
  <div class="narrative-design-studio" :class="{ 'is-compact': compact }">
    <!-- 顶部状态与工具条 -->
    <header class="studio-header">
      <div class="header-left">
        <div class="studio-title-badge">
          <i class="fa-solid fa-book-atlas text-accent"></i>
          <span class="studio-title">Wiki 设定集</span>
          <span class="revision-tag">{{ entries.length }} 个词条</span>
          <span v-if="isDirty" class="dirty-badge">未保存更改</span>
        </div>
        <span class="runtime-status-pill" :class="`status-${health.status.toLowerCase()}`">
          {{ runtimeLabel }}
        </span>
      </div>

      <div class="header-actions">
        <button
          v-if="deliveryStore.lastUndo"
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          @click="deliveryStore.triggerUndo()"
        >
          <i class="fa-solid fa-rotate-left"></i> 撤回投送
        </button>

        <button
          v-if="!focusLayout.focusMode"
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          @click="focusLayout.toggleWikiSidebar()"
        >
          <i class="fa-solid" :class="focusLayout.wikiSidebarCollapsed ? 'fa-angles-right' : 'fa-angles-left'"></i>
          {{ focusLayout.wikiSidebarCollapsed ? '展开目录' : '收起目录' }}
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          :class="{ 'is-active-inbox': showProposalInbox }"
          title="查看 AI 从章节中提取的新实体提案，决定是否收录进正式 Wiki"
          @click="showProposalInbox = !showProposalInbox"
        >
          <i class="fa-solid fa-inbox"></i>
          待确认新词条
          <span v-if="proposals.length > 0" class="proposal-badge">{{ proposals.length }}</span>
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          title="前往探索中心查看 DeepWiki 线索专题与全书关系网络"
          :disabled="!scope"
          @click="goExplore"
        >
          <i class="fa-solid fa-diagram-project"></i>
          作品网络与线索
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          title="刷新 Wiki 词条"
          :disabled="loading"
          @click="loadData"
        >
          <i class="fa-solid fa-rotate" :class="{ 'fa-spin': loading }"></i>
          刷新
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-secondary ink-btn-sm"
          title="不限固定模板，直接新建一篇自由 Markdown 设定/笔记/隐藏暗线"
          @click="createNewEntry"
        >
          <i class="fa-solid fa-plus"></i>
          新建自由设定
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-secondary ink-btn-sm"
          title="在右侧 AI 助手中讨论或整理当前设定"
          :disabled="!runtimeReady"
          @click="askPiForDesign"
        >
          <i class="fa-solid fa-wand-magic-sparkles"></i>
          让 AI 帮我整理
        </button>

        <button
          type="button"
          class="ink-btn ink-btn-primary ink-btn-sm save-button"
          :disabled="!runtimeReady || saving || !activeDraft"
          @click="saveActiveEntry"
        >
          <i class="fa-solid fa-floppy-disk"></i>
          {{ saving ? '保存中…' : '保存词条' }}
        </button>
      </div>
    </header>

    <!-- 4 分类 Wiki 标签页 -->
    <nav class="wiki-category-tabs" aria-label="Wiki 分类">
      <button
        v-for="cat in WIKI_CATEGORIES"
        :key="cat"
        type="button"
        class="wiki-tab-btn"
        :class="{ 'is-active': currentCategory === cat }"
        @click="selectCategory(cat)"
      >
        <i :class="categoryIcon(cat)"></i>
        <span>{{ WIKI_CATEGORY_LABELS[cat] }}</span>
        <span class="tab-count">{{ cat === 'SECRET_FORESHADOW' ? activeLoops.length : (countByCategory[cat] ?? 0) }}</span>
      </button>
    </nav>

    <!-- 待确认新词条收件箱（Pending Proposal Inbox） -->
    <section v-if="showProposalInbox" class="proposal-inbox-panel">
      <div class="proposal-inbox-head">
        <div class="inbox-title-wrap">
          <i class="fa-solid fa-inbox text-accent"></i>
          <strong>待确认新词条收件箱（{{ proposals.length }}）</strong>
          <span class="inbox-hint">AI 抽取的新实体不再直接污染正式 Wiki，请确认收录、合并为别名或忽略。</span>
        </div>
        <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="showProposalInbox = false">
          收起
        </button>
      </div>
      <div v-if="proposals.length === 0" class="proposal-empty">
        当前没有待确认的新词条提案。
      </div>
      <div v-else class="proposal-list">
        <article v-for="prop in proposals" :key="prop.id" class="proposal-card">
          <div class="proposal-main">
            <div class="proposal-head-row">
              <strong class="proposal-title">{{ prop.title }}</strong>
              <span class="kind-pill">{{ entityKindLabel(prop.entityKind) }}</span>
              <span class="sig-pill" :class="`sig-${prop.significance.toLowerCase()}`">
                {{ prop.significance === 'MAJOR' ? '核心' : '常驻/重要' }}
              </span>
              <span class="chapter-pill">第 {{ prop.sourceChapterOrder }} 章</span>
            </div>
            <p class="proposal-summary">{{ prop.summary }}</p>
            <p v-if="prop.evidenceQuote" class="proposal-quote">“{{ prop.evidenceQuote }}”</p>
          </div>
          <div class="proposal-actions">
            <div class="action-group">
              <select v-model="proposalCategoryDraft[prop.id]" class="ink-select ink-select-sm">
                <option v-for="cat in WIKI_CATEGORIES" :key="cat" :value="cat">
                  {{ WIKI_CATEGORY_LABELS[cat] }}
                </option>
              </select>
              <button
                type="button"
                class="ink-btn ink-btn-primary ink-btn-sm"
                :disabled="decidingProposalId === prop.id"
                @click="acceptProposal(prop)"
              >
                收录进 Wiki
              </button>
            </div>
            <div class="action-group">
              <select v-model="proposalMergeTarget[prop.id]" class="ink-select ink-select-sm">
                <option value="">选择已有词条…</option>
                <option v-for="e in entries" :key="e.id" :value="e.id">
                  {{ e.title }} ({{ WIKI_CATEGORY_LABELS[e.category] }})
                </option>
              </select>
              <button
                type="button"
                class="ink-btn ink-btn-secondary ink-btn-sm"
                :disabled="decidingProposalId === prop.id || !proposalMergeTarget[prop.id]"
                @click="mergeProposal(prop)"
              >
                合并为别名
              </button>
              <button
                type="button"
                class="ink-btn ink-btn-ghost ink-btn-sm"
                :disabled="decidingProposalId === prop.id"
                @click="dismissProposal(prop)"
              >
                忽略
              </button>
            </div>
          </div>
        </article>
      </div>
    </section>

    <!-- 伏笔台账视图（SECRET_FORESHADOW 默认模式） -->
    <section v-if="currentCategory === 'SECRET_FORESHADOW' && !showLegacySecretWiki" class="hook-ledger-panel">
      <div class="hook-ledger-toolbar">
        <div class="hook-filter-tabs">
          <button
            type="button"
            class="hook-filter-btn"
            :class="{ 'is-active': hookFilter === 'ACTIVE' }"
            @click="hookFilter = 'ACTIVE'"
          >
            活跃中 ({{ activeLoops.length }})
          </button>
          <button
            type="button"
            class="hook-filter-btn"
            :class="{ 'is-active': hookFilter === 'RESOLVED' }"
            @click="hookFilter = 'RESOLVED'"
          >
            已回收 ({{ resolvedLoops.length }})
          </button>
          <button
            type="button"
            class="hook-filter-btn"
            :class="{ 'is-active': hookFilter === 'SUPERSEDED' }"
            @click="hookFilter = 'SUPERSEDED'"
          >
            已废止 ({{ supersededLoops.length }})
          </button>
        </div>
        <button
          type="button"
          class="ink-btn ink-btn-ghost ink-btn-sm"
          @click="showLegacySecretWiki = true"
        >
          <i class="fa-solid fa-lock"></i>
          隐藏设定词条 ({{ countByCategory.SECRET_FORESHADOW ?? 0 }})
        </button>
      </div>

      <div v-if="pendingReviewOverrides.length > 0" class="pending-review-banner">
        <div class="pending-review-head">
          <i class="fa-solid fa-triangle-exclamation"></i>
          <strong>待确认的跨章伏笔覆盖（{{ pendingReviewOverrides.length }}）</strong>
          <span>以下记录由旧版本自动回填，确认生效章节前不会在 WRITER 防剧透视图中提前关闭伏笔。</span>
        </div>
        <div v-for="item in pendingReviewOverrides" :key="item.loopId" class="pending-review-row">
          <span class="pending-review-text">
            {{ item.loopId }}（{{ item.reason }} · 建议第 {{ item.effectiveChapterOrder }} 章{{ item.status === 'RESOLVED' ? '回收' : '生效' }}）
          </span>
          <button
            type="button"
            class="ink-btn ink-btn-secondary ink-btn-sm"
            :disabled="updatingLoopId === item.loopId"
            @click="confirmPendingLoopReview(item)"
          >
            确认生效章
          </button>
        </div>
      </div>

      <div v-if="hookFilter === 'ACTIVE'" class="hook-card-list">
        <div v-if="activeLoops.length === 0" class="hook-empty">暂无活跃伏笔。</div>
        <article v-for="loop in activeLoops" :key="loop.id" class="hook-card">
          <div class="hook-card-body">
            <div class="hook-meta">
              <span class="hook-id">{{ loop.id }}</span>
              <span class="hook-priority" :class="loop.priority === 'HIGH' ? 'is-high' : 'is-normal'">
                {{ loop.priority === 'HIGH' ? '高优悬念' : '常规伏笔' }}
              </span>
              <span class="hook-ch">第 {{ loop.openedChapterOrder }} 章埋设</span>
            </div>
            <p class="hook-text">{{ loop.text }}</p>
          </div>
          <div class="hook-card-actions">
            <button
              type="button"
              class="ink-btn ink-btn-secondary ink-btn-sm"
              :disabled="updatingLoopId === loop.id"
              @click="setHookStatus(loop.id, 'RESOLVED')"
            >
              标记已回收
            </button>
            <button
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-sm"
              :disabled="updatingLoopId === loop.id"
              @click="setHookStatus(loop.id, 'SUPERSEDED')"
            >
              废止
            </button>
          </div>
        </article>
      </div>

      <div v-else-if="hookFilter === 'RESOLVED'" class="hook-card-list">
        <div v-if="resolvedLoops.length === 0" class="hook-empty">暂无已回收伏笔。</div>
        <article v-for="loop in resolvedLoops" :key="loop.id" class="hook-card is-resolved">
          <div class="hook-card-body">
            <div class="hook-meta">
              <span class="hook-id">{{ loop.id }}</span>
              <span class="hook-ch">第 {{ loop.openedChapterOrder }} 章埋设 → 第 {{ loop.resolvedChapterOrder }} 章回收</span>
            </div>
            <p class="hook-text">{{ loop.text }}</p>
            <p v-if="loop.resolvedByText" class="hook-note">回收依据：{{ loop.resolvedByText }}</p>
          </div>
          <div class="hook-card-actions">
            <button
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-sm"
              :disabled="updatingLoopId === loop.id"
              @click="setHookStatus(loop.id, 'ACTIVE')"
            >
              恢复活跃
            </button>
          </div>
        </article>
      </div>

      <div v-else class="hook-card-list">
        <div v-if="supersededLoops.length === 0" class="hook-empty">暂无已废止伏笔。</div>
        <article v-for="loop in supersededLoops" :key="loop.id" class="hook-card is-superseded">
          <div class="hook-card-body">
            <div class="hook-meta">
              <span class="hook-id">{{ loop.id }}</span>
              <span class="hook-ch">第 {{ loop.openedChapterOrder }} 章埋设 · 已废止</span>
            </div>
            <p class="hook-text">{{ loop.text }}</p>
            <p v-if="loop.note" class="hook-note">原因：{{ loop.note }}</p>
          </div>
          <div class="hook-card-actions">
            <button
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-sm"
              :disabled="updatingLoopId === loop.id"
              @click="setHookStatus(loop.id, 'ACTIVE')"
            >
              恢复活跃
            </button>
          </div>
        </article>
      </div>
    </section>

    <!-- 主工作区：左侧词条列表 + 右侧 Markdown 编辑器 -->
    <div
      v-else
      class="wiki-codex-body"
      :class="{ 'is-collapsed-sidebar': focusLayout.focusMode || focusLayout.wikiSidebarCollapsed }"
    >
      <aside v-if="!focusLayout.focusMode && !focusLayout.wikiSidebarCollapsed" class="wiki-sidebar">
        <div class="wiki-sidebar-top">
          <div class="wiki-search-box">
            <i class="fa-solid fa-magnifying-glass"></i>
            <input
              v-model="searchQuery"
              type="text"
              class="wiki-search-input"
              placeholder="搜索标题 / 别名 / 正文…"
            />
          </div>
          <button
            v-if="currentCategory === 'SECRET_FORESHADOW' && showLegacySecretWiki"
            type="button"
            class="ink-btn ink-btn-ghost ink-btn-sm"
            style="width: 100%"
            @click="showLegacySecretWiki = false"
          >
            <i class="fa-solid fa-arrow-left"></i> 返回伏笔台账
          </button>
          <button
            type="button"
            class="ink-btn ink-btn-primary ink-btn-sm"
            :disabled="!runtimeReady"
            @click="createNewEntry"
          >
            <i class="fa-solid fa-plus"></i> 新建词条
          </button>
        </div>

        <div v-if="filteredEntries.length === 0" class="wiki-empty-list">
          <p>当前分类暂无词条</p>
          <button type="button" class="ink-btn ink-btn-ghost ink-btn-sm" @click="createNewEntry">
            + 创建第一个{{ WIKI_CATEGORY_LABELS[currentCategory] }}词条
          </button>
        </div>

        <ul v-else class="wiki-entry-list">
          <li
            v-for="entry in filteredEntries"
            :key="entry.id"
            class="wiki-entry-item"
            :class="{ 'is-selected': activeEntryId === entry.id }"
            @click="selectEntry(entry.id)"
          >
            <div class="entry-item-head">
              <span class="entry-title">{{ entry.title }}</span>
              <span v-if="entry.visibility === 'SPOILER_HIDDEN'" class="spoiler-badge" title="防剧透隐藏设定">
                <i class="fa-solid fa-lock"></i>
              </span>
              <span class="tier-pill" :class="entry.authorityTier === 'CANON' ? 'tier-canon' : 'tier-draft'">
                {{ entry.authorityTier === 'CANON' ? '定稿' : '初稿' }}
              </span>
            </div>
            <p class="entry-summary-l0">{{ entry.summaryL0 }}</p>
            <div v-if="entry.aliases.length > 0 || entry.progressions.length > 0" class="entry-meta-line">
              <span v-if="entry.aliases.length > 0">别名: {{ entry.aliases.join(' / ') }}</span>
              <span v-if="entry.progressions.length > 0">{{ entry.progressions.length }} 条演变</span>
            </div>
          </li>
        </ul>
      </aside>

      <main class="wiki-editor-pane">
        <div v-if="!activeDraft" class="wiki-editor-empty">
          <i class="fa-solid fa-feather-pointed"></i>
          <h3>选择左侧词条或点击“新建词条”</h3>
          <p>支持 Markdown 正文、别名自动触发与 <code>[[词条名]]</code> 双向引用，并可按章节记录状态演变。</p>
        </div>

        <div v-else class="wiki-editor-form">
          <div class="editor-top-row">
            <input
              v-model="activeDraft.title"
              type="text"
              class="wiki-title-input"
              placeholder="词条名称（如：林渊、灵气法则、青玄宗）"
              @input="markDirty"
            />

            <select v-model="activeDraft.category" class="ink-select" @change="markDirty">
              <option v-for="cat in WIKI_CATEGORIES" :key="cat" :value="cat">
                {{ WIKI_CATEGORY_LABELS[cat] }}
              </option>
            </select>

            <select v-model="activeDraft.authorityTier" class="ink-select" @change="markDirty">
              <option value="CANON">已入典 (CANON)</option>
              <option value="DRAFT">初稿暂定 (DRAFT)</option>
            </select>

            <button
              v-if="activeEntryId"
              type="button"
              class="ink-btn ink-btn-ghost ink-btn-sm danger-btn"
              title="删除此词条"
              @click="deleteActiveEntry"
            >
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>

          <div class="editor-meta-grid">
            <label class="field-label">
              <span>别名 / 自动触发关键词（逗号分隔）</span>
              <input
                v-model="aliasesText"
                type="text"
                class="ink-input"
                placeholder="例如：林师兄, 渊哥, 青衫剑客"
                @input="markDirty"
              />
            </label>

            <label class="field-label">
              <span>一句话摘要 L0（留空则自动提取）</span>
              <input
                v-model="activeDraft.summaryL0"
                type="text"
                class="ink-input"
                placeholder="用于全书索引目录的 30~80 字概述"
                @input="markDirty"
              />
            </label>
          </div>

          <!-- 防剧透隐藏设定开关 -->
          <div class="spoiler-control-box">
            <label class="spoiler-toggle">
              <input
                type="checkbox"
                :checked="activeDraft.visibility === 'SPOILER_HIDDEN'"
                @change="toggleSpoiler($event)"
              />
              <span><i class="fa-solid fa-lock"></i> 防剧透隐藏设定（未到揭晓章节前对 AI 写作脱敏）</span>
            </label>

            <div v-if="activeDraft.visibility === 'SPOILER_HIDDEN'" class="spoiler-fields">
              <label class="field-label inline-num">
                <span>预计揭晓章号</span>
                <input
                  v-model.number="activeDraft.revealChapterOrder"
                  type="number"
                  min="1"
                  class="ink-input"
                  placeholder="例如 24"
                  @input="markDirty"
                />
              </label>
              <label class="field-label flex-1">
                <span>未揭晓前的表层行为约束</span>
                <input
                  v-model="activeDraft.safeSummaryPrompt"
                  type="text"
                  class="ink-input"
                  placeholder="例如：表面只是普通杂役，写作时切勿暴露其宗主继承人身份"
                  @input="markDirty"
                />
              </label>
            </div>
          </div>

          <!-- Markdown 正文 -->
          <div class="markdown-editor-wrap">
            <div class="markdown-head">
              <span>Markdown 设定正文（可用 <code>[[词条名]]</code> 建立双向引用）</span>
              <span v-if="parsedOutboundLinks.length > 0" class="outbound-links">
                外链：
                <button
                  v-for="link in parsedOutboundLinks"
                  :key="link"
                  type="button"
                  class="wikilink-chip"
                  @click="jumpToEntryByTitle(link)"
                >
                  [[{{ link }}]]
                </button>
              </span>
            </div>
            <textarea
              v-model="activeDraft.contentMarkdown"
              rows="11"
              class="wiki-markdown-textarea"
              placeholder="自由撰写人物小传、能力体系、势力关系、核心秘密……"
              @input="markDirty"
            ></textarea>
          </div>

          <!-- 双向引用与章节演变时间线 -->
          <div class="wiki-lower-panels">
            <section class="wiki-subpanel">
              <h4><i class="fa-solid fa-diagram-project"></i> 反向引用 (Backlinks · {{ activeBacklinks.length }})</h4>
              <div v-if="activeBacklinks.length === 0" class="subpanel-empty">暂无其他词条或章节引用此条目</div>
              <ul v-else class="backlinks-list">
                <li v-for="refItem in activeBacklinks" :key="`${refItem.sourceType}-${refItem.sourceId}`">
                  <span class="ref-kind">{{ refItem.sourceType === 'CHAPTER' ? '章节' : '词条' }}</span>
                  <button
                    v-if="refItem.sourceType === 'WIKI'"
                    type="button"
                    class="wikilink-chip"
                    @click="selectEntry(refItem.sourceId)"
                  >
                    {{ refItem.sourceTitle }}
                  </button>
                  <span v-else class="ref-chapter">第{{ refItem.chapterOrder ?? '?' }}章《{{ refItem.sourceTitle }}》</span>
                </li>
              </ul>
            </section>

            <section class="wiki-subpanel">
              <div class="subpanel-head">
                <h4><i class="fa-solid fa-clock-rotate-left"></i> 剧情演变时间线 ({{ activeProgressions.length }})</h4>
              </div>
              <div v-if="activeProgressions.length === 0" class="subpanel-empty">
                在写作台提炼章节摘要后，涉及本词条的状态变化会自动按章追加到此处。
              </div>
              <ul v-else class="progression-list">
                <li v-for="prog in activeProgressions" :key="prog.id" class="progression-item">
                  <span class="prog-chap">第{{ prog.chapterOrder }}章</span>
                  <span class="tier-pill" :class="prog.authorityTier === 'CANON' ? 'tier-canon' : 'tier-draft'">
                    {{ prog.authorityTier === 'CANON' ? '定稿' : '初稿' }}
                  </span>
                  <span class="prog-summary">{{ prog.summary }}</span>
                </li>
              </ul>
            </section>
          </div>

          <!-- 可折叠旧版 DesignRevision 兼容参考 -->
          <details v-if="currentRevision && currentRevision.artifacts.length > 0" class="legacy-compat-details">
            <summary>兼容档案：已入典 DesignRevision #{{ currentRevision.revisionNumber }}（{{ currentRevision.artifacts.length }} 项）</summary>
            <div class="legacy-list">
              <div v-for="art in currentRevision.artifacts" :key="art.id" class="legacy-row">
                <strong>[{{ art.domain }}] {{ art.name }}</strong>
                <span>{{ art.naturalLanguageDesc }}</span>
              </div>
            </div>
          </details>
        </div>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  WIKI_CATEGORIES,
  WIKI_CATEGORY_LABELS,
  mapDesignDomainToWikiCategory,
  narrativeOsClient,
  useNarrativeStatus,
  type ChapterOpenLoopItem,
  type DesignArtifact,
  type DesignDomain,
  type DesignRevision,
  type OpenLoopOverrideStatus,
  type ProjectBranch,
  type ResolvedOpenLoopRecord,
  type RevisionVector,
  type SupersededOpenLoopRecord,
  type TemporalWikiEntry,
  type WikiCategory,
  type WikiEntityProposal,
  type WikiProposalEntityKind,
  type WikiVisibility,
  type WikiAuthorityTier,
} from '@/services/narrative-os-client'
import { resolveLegacyProjectBranch } from '@/services/project-scope'
import { usePiDock } from '@/composables/usePiDock'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkbenchDeliveryStore } from '@/stores/workbench-delivery'
import { useFocusLayoutStore } from '@/stores/focus-layout'
import { clonePlain, useWorkingContextBridge } from '@/composables/useWorkingContextBridge'
import { applyDesignWorkingChanges } from '@narrative-os/studio/http'

const props = defineProps<{
  bookId?: string | number
  scopeOverride?: ProjectBranch
  initialDomain?: DesignDomain
  compact?: boolean
  revisionVector?: RevisionVector | null
}>()

const emit = defineEmits<{
  (e: 'revision-updated', rev: DesignRevision): void
}>()

interface EditableWikiDraft {
  id?: string
  category: WikiCategory
  title: string
  summaryL0: string
  contentMarkdown: string
  visibility: WikiVisibility
  revealChapterOrder?: number
  safeSummaryPrompt: string
  authorityTier: WikiAuthorityTier
}

const { state: health } = useNarrativeStatus()
const runtimeReady = computed(() => health.status === 'HEALTHY' || health.status === 'DEGRADED')
const runtimeLabel = computed(() => {
  if (health.status === 'HEALTHY') return '权威就绪'
  if (health.status === 'DEGRADED') return '部分可用'
  if (health.status === 'STALE_SESSION') return '会话失效'
  return '离线'
})

const piDock = usePiDock()
const router = useRouter()
const workingContextStore = useWorkingContextStore()
const focusLayout = useFocusLayoutStore()
const workingContextBridge = useWorkingContextBridge()
const deliveryStore = useWorkbenchDeliveryStore()

const scope = ref<ProjectBranch | null>(null)
const currentRevision = ref<DesignRevision | null>(null)
const entries = ref<TemporalWikiEntry[]>([])
const currentCategory = ref<WikiCategory>(
  props.initialDomain ? mapDesignDomainToWikiCategory(props.initialDomain) : 'CHARACTER'
)
const activeEntryId = ref<string | null>(null)
const activeDraft = ref<EditableWikiDraft | null>(null)
const aliasesText = ref('')
const searchQuery = ref('')
const loading = ref(false)
const saving = ref(false)
const isDirty = ref(false)

// Wave 9: Pending Proposal Inbox & Hook Ledger
const proposals = ref<WikiEntityProposal[]>([])
const showProposalInbox = ref(false)
const proposalCategoryDraft = ref<Record<string, WikiCategory>>({})
const proposalMergeTarget = ref<Record<string, string>>({})
const decidingProposalId = ref<string | null>(null)

const showLegacySecretWiki = ref(false)
const hookFilter = ref<'ACTIVE' | 'RESOLVED' | 'SUPERSEDED'>('ACTIVE')
const activeLoops = ref<ChapterOpenLoopItem[]>([])
const resolvedLoops = ref<ResolvedOpenLoopRecord[]>([])
const supersededLoops = ref<SupersededOpenLoopRecord[]>([])
const pendingReviewOverrides = ref<Array<{
  loopId: string
  status: OpenLoopOverrideStatus
  effectiveChapterOrder: number
  reason: string
  note?: string
}>>([])
const latestBoundaryOrder = ref(1)
const updatingLoopId = ref<string | null>(null)

const entityKindLabel = (kind: WikiProposalEntityKind): string => {
  switch (kind) {
    case 'PERSON':
      return '人物'
    case 'LOCATION':
      return '地点'
    case 'FACTION':
      return '势力'
    case 'ITEM':
      return '物品'
    case 'RULE':
      return '规则'
    default:
      return kind
  }
}

const categoryIcon = (cat: WikiCategory): string => {
  switch (cat) {
    case 'CHARACTER':
      return 'fa-solid fa-user-astronaut'
    case 'WORLD_RULE':
      return 'fa-solid fa-globe'
    case 'LOCATION_FACTION':
      return 'fa-solid fa-landmark'
    case 'SECRET_FORESHADOW':
      return 'fa-solid fa-eye-slash'
  }
}

const countByCategory = computed(() => {
  const counts: Record<WikiCategory, number> = {
    CHARACTER: 0,
    WORLD_RULE: 0,
    LOCATION_FACTION: 0,
    SECRET_FORESHADOW: 0,
  }
  for (const item of entries.value) {
    counts[item.category] = (counts[item.category] ?? 0) + 1
  }
  return counts
})

const filteredEntries = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return entries.value.filter((item) => {
    if (item.category !== currentCategory.value) return false
    if (!q) return true
    return (
      item.title.toLowerCase().includes(q) ||
      item.aliases.some((a) => a.toLowerCase().includes(q)) ||
      item.summaryL0.toLowerCase().includes(q) ||
      item.contentMarkdown.toLowerCase().includes(q)
    )
  })
})

const activeEntry = computed(() =>
  activeEntryId.value ? entries.value.find((e) => e.id === activeEntryId.value) ?? null : null
)

const activeBacklinks = computed(() => activeEntry.value?.backlinks ?? [])
const activeProgressions = computed(() => activeEntry.value?.progressions ?? [])

const parsedOutboundLinks = computed(() => {
  const text = activeDraft.value?.contentMarkdown ?? ''
  const links: string[] = []
  const seen = new Set<string>()
  for (const m of text.matchAll(/\[\[([^[\]|#\\]+?)(?:#[^[\]|\\]+)?(?:\|[^[\]]+?)?\]\]/g)) {
    const target = (m[1] ?? '').trim()
    if (target && !seen.has(target)) {
      seen.add(target)
      links.push(target)
    }
  }
  return links
})

const resolveScope = async (): Promise<ProjectBranch | null> => {
  if (props.scopeOverride?.projectId && props.scopeOverride?.branchId) {
    return props.scopeOverride
  }
  if (props.bookId) {
    return await resolveLegacyProjectBranch(String(props.bookId))
  }
  return null
}

const toDraftFromEntry = (entry: TemporalWikiEntry): EditableWikiDraft => ({
  id: entry.id,
  category: entry.category,
  title: entry.title,
  summaryL0: entry.summaryL0,
  contentMarkdown: entry.contentMarkdown,
  visibility: entry.visibility,
  ...(entry.revealChapterOrder !== undefined ? { revealChapterOrder: entry.revealChapterOrder } : {}),
  safeSummaryPrompt: entry.safeSummaryPrompt ?? '',
  authorityTier: entry.authorityTier,
})

const selectEntry = (id: string) => {
  const found = entries.value.find((e) => e.id === id)
  if (!found) return
  currentCategory.value = found.category
  activeEntryId.value = found.id
  activeDraft.value = toDraftFromEntry(found)
  aliasesText.value = found.aliases.join(', ')
  isDirty.value = false
  workingContextStore.setFocusedObject('DESIGN_ARTIFACT', found.id)
}

const selectCategory = (cat: WikiCategory) => {
  currentCategory.value = cat
  const firstInCat = entries.value.find((e) => e.category === cat)
  if (firstInCat) {
    selectEntry(firstInCat.id)
  } else {
    activeEntryId.value = null
    activeDraft.value = null
    aliasesText.value = ''
    isDirty.value = false
  }
}

const createNewEntry = () => {
  if (currentCategory.value === 'SECRET_FORESHADOW') {
    showLegacySecretWiki.value = true
  }
  activeEntryId.value = null
  activeDraft.value = {
    category: currentCategory.value,
    title: '',
    summaryL0: '',
    contentMarkdown: '',
    visibility: currentCategory.value === 'SECRET_FORESHADOW' ? 'SPOILER_HIDDEN' : 'PUBLIC',
    safeSummaryPrompt: '',
    authorityTier: 'CANON',
  }
  aliasesText.value = ''
  isDirty.value = true
}

const jumpToEntryByTitle = (title: string) => {
  const norm = title.trim().toLowerCase()
  const found = entries.value.find(
    (e) => e.title.toLowerCase() === norm || e.aliases.some((a) => a.toLowerCase() === norm)
  )
  if (found) {
    selectEntry(found.id)
  } else {
    ElMessage.info(`尚未找到词条「${title}」，可点击“新建词条”创建`)
  }
}

const markDirty = () => {
  isDirty.value = true
}

const acceptProposal = async (prop: WikiEntityProposal) => {
  decidingProposalId.value = prop.id
  try {
    await narrativeOsClient.decideWikiProposal({
      proposalId: prop.id,
      action: 'ACCEPT',
      scope: scope.value ?? undefined,
      ...(prop.evidenceId ? { evidenceId: prop.evidenceId } : {}),
      evidenceChapterId: prop.sourceChapterId,
      ...(prop.sourceContentHash ? { expectedSourceContentHash: prop.sourceContentHash } : {}),
      category: proposalCategoryDraft.value[prop.id] ?? prop.suggestedCategory,
    })
    ElMessage.success(`已收录「${prop.title}」进 Wiki`)
    await loadData()
  } catch (err: any) {
    ElMessage.error(err?.message || '收录词条失败')
  } finally {
    decidingProposalId.value = null
  }
}

const mergeProposal = async (prop: WikiEntityProposal) => {
  const targetEntryId = proposalMergeTarget.value[prop.id]
  if (!targetEntryId) return
  decidingProposalId.value = prop.id
  try {
    await narrativeOsClient.decideWikiProposal({
      proposalId: prop.id,
      action: 'MERGE_ALIAS',
      scope: scope.value ?? undefined,
      ...(prop.evidenceId ? { evidenceId: prop.evidenceId } : {}),
      evidenceChapterId: prop.sourceChapterId,
      ...(prop.sourceContentHash ? { expectedSourceContentHash: prop.sourceContentHash } : {}),
      targetEntryId,
    })
    ElMessage.success(`已将「${prop.title}」合并为已有词条别名`)
    await loadData()
  } catch (err: any) {
    ElMessage.error(err?.message || '合并别名失败')
  } finally {
    decidingProposalId.value = null
  }
}

const dismissProposal = async (prop: WikiEntityProposal) => {
  decidingProposalId.value = prop.id
  try {
    await narrativeOsClient.decideWikiProposal({
      proposalId: prop.id,
      action: 'DISMISS',
    })
    ElMessage.success(`已忽略「${prop.title}」`)
    await loadData()
  } catch (err: any) {
    ElMessage.error(err?.message || '忽略提案失败')
  } finally {
    decidingProposalId.value = null
  }
}

const setHookStatus = async (loopId: string, status: OpenLoopOverrideStatus) => {
  if (!scope.value) return
  updatingLoopId.value = loopId
  try {
    await narrativeOsClient.setOpenLoopStatus(scope.value, loopId, status, {
      ...(status === 'RESOLVED' ? { resolvedChapterOrder: latestBoundaryOrder.value, note: '作者在伏笔台账标记已回收' } : {}),
      ...(status === 'SUPERSEDED' ? { note: '作者标记已废止（大纲/路线调整）' } : {}),
    })
    await loadData()
    ElMessage.success(status === 'RESOLVED' ? '已标记伏笔回收' : status === 'SUPERSEDED' ? '已废止该伏笔' : '已恢复活跃状态')
  } catch (err: any) {
    ElMessage.error(err?.message || '更新伏笔状态失败')
  } finally {
    updatingLoopId.value = null
  }
}

const confirmPendingLoopReview = async (item: {
  loopId: string
  status: OpenLoopOverrideStatus
  effectiveChapterOrder: number
}) => {
  if (!scope.value) return
  updatingLoopId.value = item.loopId
  try {
    await narrativeOsClient.setOpenLoopStatus(scope.value, item.loopId, item.status, {
      effectiveChapterOrder: item.effectiveChapterOrder,
      ...(item.status === 'RESOLVED' ? { resolvedChapterOrder: item.effectiveChapterOrder } : {}),
    })
    await loadData()
    ElMessage.success(`已确认伏笔在第 ${item.effectiveChapterOrder} 章生效`)
  } catch (err: any) {
    ElMessage.error(err?.message || '确认伏笔生效章失败')
  } finally {
    updatingLoopId.value = null
  }
}

const toggleSpoiler = (evt: Event) => {
  if (!activeDraft.value) return
  const checked = (evt.target as HTMLInputElement).checked
  activeDraft.value.visibility = checked ? 'SPOILER_HIDDEN' : 'PUBLIC'
  markDirty()
}

let designLoadSeq = 0
const loadData = async () => {
  const reqId = ++designLoadSeq
  const resolved = await resolveScope()
  if (reqId !== designLoadSeq) return
  scope.value = resolved
  if (!resolved || !runtimeReady.value) return
  loading.value = true
  try {
    const [wikiList, rev, pendingProps, ledger] = await Promise.all([
      narrativeOsClient.listTemporalWikiEntries({
        projectId: resolved.projectId,
        branchId: resolved.branchId,
        includeDraftOverlay: true,
      }),
      narrativeOsClient.getCurrentDesignRevision(resolved).catch(() => null),
      narrativeOsClient.listWikiProposals(resolved, 'PENDING', { onlyValidEvidence: true }),
      narrativeOsClient.getStoryProgressLedger(resolved, {
        includeDraftOverlay: true,
        includeBoundaryState: true,
      }),
    ])
    if (reqId !== designLoadSeq) return
    entries.value = [...wikiList]
    currentRevision.value = rev
    proposals.value = [...pendingProps]
    for (const p of pendingProps) {
      if (!proposalCategoryDraft.value[p.id]) {
        proposalCategoryDraft.value[p.id] = p.suggestedCategory
      }
    }
    activeLoops.value = [...(ledger.activeOpenLoopItems ?? [])]
    resolvedLoops.value = [...(ledger.resolvedOpenLoopItems ?? [])]
    supersededLoops.value = [...(ledger.supersededOpenLoopItems ?? [])]
    pendingReviewOverrides.value = [...(ledger.pendingReviewOverrides ?? [])]
    latestBoundaryOrder.value = ledger.boundaryChapterOrder || 1
    if (activeEntryId.value) {
      const stillExists = entries.value.find((e) => e.id === activeEntryId.value)
      if (stillExists) {
        selectEntry(stillExists.id)
        return
      }
    }
    const focusedWiki = workingContextStore.focusedObjectType === 'DESIGN_ARTIFACT' && workingContextStore.focusedObjectId
      ? entries.value.find((e) => e.id === workingContextStore.focusedObjectId)
      : undefined
    const first = focusedWiki ?? entries.value.find((e) => e.category === currentCategory.value) ?? entries.value[0]
    if (first) {
      selectEntry(first.id)
    } else {
      activeEntryId.value = null
      activeDraft.value = null
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '读取 Wiki 设定集失败')
  } finally {
    loading.value = false
  }
}

const saveActiveEntry = async () => {
  if (!scope.value || !activeDraft.value) return
  const title = activeDraft.value.title.trim()
  if (!title) {
    ElMessage.warning('请先填写词条名称')
    return
  }
  saving.value = true
  try {
    const aliases = aliasesText.value
      .split(/[,，、;；]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const saved = await narrativeOsClient.upsertTemporalWikiEntry({
      ...(activeDraft.value.id ? { id: activeDraft.value.id } : {}),
      projectId: scope.value.projectId,
      branchId: scope.value.branchId,
      category: activeDraft.value.category,
      title,
      aliases,
      ...(activeDraft.value.summaryL0.trim() ? { summaryL0: activeDraft.value.summaryL0.trim() } : {}),
      contentMarkdown: activeDraft.value.contentMarkdown,
      visibility: activeDraft.value.visibility,
      ...(activeDraft.value.visibility === 'SPOILER_HIDDEN' && activeDraft.value.revealChapterOrder
        ? { revealChapterOrder: activeDraft.value.revealChapterOrder }
        : {}),
      ...(activeDraft.value.visibility === 'SPOILER_HIDDEN' && activeDraft.value.safeSummaryPrompt.trim()
        ? { safeSummaryPrompt: activeDraft.value.safeSummaryPrompt.trim() }
        : {}),
      authorityTier: activeDraft.value.authorityTier,
    })
    await loadData()
    selectEntry(saved.id)
    ElMessage.success(`已保存词条「${saved.title}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || '保存词条失败')
  } finally {
    saving.value = false
  }
}

const deleteActiveEntry = async () => {
  if (!activeEntryId.value || !activeDraft.value) return
  try {
    await ElMessageBox.confirm(`确认删除词条「${activeDraft.value.title}」？`, '删除词条', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
    await narrativeOsClient.deleteTemporalWikiEntry(activeEntryId.value)
    activeEntryId.value = null
    activeDraft.value = null
    await loadData()
    ElMessage.success('已删除词条')
  } catch {
    // cancelled
  }
}

const askPiForDesign = () => {
  const focusName = activeDraft.value?.title?.trim()
  const prompt = focusName
    ? `请结合已有设定，帮我完善词条「${focusName}」（${WIKI_CATEGORY_LABELS[currentCategory.value]}）的细节与潜在冲突：`
    : `请帮我构思当前作品的${WIKI_CATEGORY_LABELS[currentCategory.value]}设定：`
  piDock.focusWithRole('ARCHITECT', prompt)
}

const goExplore = () => {
  if (!scope.value) return
  void router?.push({
    name: 'NarrativeExplore',
    params: { projectId: scope.value.projectId, branchId: scope.value.branchId },
  })
}

// Channel B consumer: create or append Wiki entry from Pi message
watch(
  () => deliveryStore.pendingDeliveries.length,
  async () => {
    if (!scope.value) return
    const items = deliveryStore.consumeDeliveriesFor(['wiki_create_or_append'])
    for (const item of items) {
      const targetTitle = (item.title || activeDraft.value?.title || 'AI 构思设定').trim()
      const existing = entries.value.find(
        (e) => e.title.toLowerCase() === targetTitle.toLowerCase()
      )
      if (existing) {
        const previousSnapshot = { ...existing }
        const merged = existing.contentMarkdown.trim()
          ? `${existing.contentMarkdown.trim()}\n\n${item.text.trim()}`
          : item.text.trim()
        const saved = await narrativeOsClient.upsertTemporalWikiEntry({
          id: existing.id,
          projectId: scope.value.projectId,
          branchId: scope.value.branchId,
          category: existing.category,
          title: existing.title,
          aliases: existing.aliases,
          contentMarkdown: merged,
          visibility: existing.visibility,
          authorityTier: existing.authorityTier,
        })
        await loadData()
        selectEntry(saved.id)
        deliveryStore.registerUndo(`追加内容到设定「${saved.title}」`, async () => {
          if (!scope.value) return
          await narrativeOsClient.upsertTemporalWikiEntry({
            id: previousSnapshot.id,
            projectId: scope.value.projectId,
            branchId: scope.value.branchId,
            category: previousSnapshot.category,
            title: previousSnapshot.title,
            aliases: previousSnapshot.aliases,
            summaryL0: previousSnapshot.summaryL0,
            contentMarkdown: previousSnapshot.contentMarkdown,
            visibility: previousSnapshot.visibility,
            authorityTier: previousSnapshot.authorityTier,
          })
          await loadData()
          selectEntry(previousSnapshot.id)
        })
      } else {
        const created = await narrativeOsClient.upsertTemporalWikiEntry({
          projectId: scope.value.projectId,
          branchId: scope.value.branchId,
          category: item.category ?? currentCategory.value,
          title: targetTitle,
          contentMarkdown: item.text.trim(),
          visibility: 'PUBLIC',
          authorityTier: 'DRAFT',
        })
        await loadData()
        selectEntry(created.id)
        deliveryStore.registerUndo(`新建设定词条「${created.title}」`, async () => {
          await narrativeOsClient.deleteTemporalWikiEntry(created.id)
          await loadData()
        })
      }
      ElMessage.success(`已投送到设定集「${targetTitle}」`)
    }
  },
  { immediate: true }
)

// Keep compatibility surface reducer for Channel A DesignProposal apply
let unregisterReducer: (() => void) | null = null
let unregisterCapture: (() => void) | null = null

onMounted(() => {
  void loadData()
  unregisterCapture = workingContextBridge.registerCapture(() => ({
    surface: 'DESIGN',
    wikiEntryCount: entries.value.length,
    activeWikiEntry: activeDraft.value ? clonePlain(activeDraft.value) : null,
  }))
  unregisterReducer = workingContextStore.registerReducer('DESIGN', (changes) => {
    const currentCopy = workingContextStore.localWorkingCopy
    const base = {
      revisionId: currentRevision.value?.id ?? null,
      artifacts: [...(currentRevision.value?.artifacts ?? [])] as DesignArtifact[],
    }
    const reduced = applyDesignWorkingChanges(
      ((currentCopy?.design as any) ?? base) as Parameters<typeof applyDesignWorkingChanges>[0],
      changes as Parameters<typeof applyDesignWorkingChanges>[1]
    )
    return { ...currentCopy, design: reduced }
  })
})

onBeforeUnmount(() => {
  unregisterReducer?.()
  unregisterCapture?.()
})

watch(
  () => [props.bookId, props.scopeOverride?.projectId, props.scopeOverride?.branchId, runtimeReady.value],
  () => {
    void loadData()
  }
)
</script>

<style scoped>
.narrative-design-studio {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 520px;
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  gap: 12px;
  padding: 12px 16px;
}

.studio-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--nos-border);
}

.header-left,
.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.studio-title-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}

.revision-tag,
.dirty-badge,
.runtime-status-pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
}

.dirty-badge {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
  border-color: var(--state-warning-border);
}

.wiki-category-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.wiki-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  transition: all 0.14s ease;
}

.wiki-tab-btn.is-active {
  background: var(--nos-accent);
  color: var(--nos-on-accent);
  border-color: var(--nos-accent);
}

.tab-count {
  font-size: 11px;
  opacity: 0.85;
}

.wiki-codex-body {
  display: grid;
  grid-template-columns: 270px 1fr;
  gap: 14px;

  &.is-collapsed-sidebar {
    grid-template-columns: 1fr;
  }
  flex: 1;
  min-height: 0;
}

@media (max-width: 900px) {
  .wiki-codex-body {
    grid-template-columns: 1fr;
  }
}

.wiki-sidebar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 10px;
  overflow: hidden;
}

.wiki-sidebar-top {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wiki-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-bg);
}

.wiki-search-input {
  border: none;
  background: transparent;
  color: var(--nos-text-primary);
  width: 100%;
  outline: none;
  font-size: 12px;
}

.wiki-entry-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wiki-entry-item {
  padding: 9px 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  cursor: pointer;
}

.wiki-entry-item.is-selected {
  border-color: var(--nos-accent);
  background: var(--nos-accent-bg);
}

.entry-item-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.entry-title {
  font-weight: 600;
  font-size: 13px;
  flex: 1;
}

.entry-summary-l0 {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--nos-text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.entry-meta-line {
  margin-top: 4px;
  display: flex;
  gap: 8px;
  font-size: 11px;
  color: var(--nos-text-muted);
}

.tier-pill {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
}

.tier-canon {
  background: var(--nos-ns-plan-bg);
  color: var(--nos-ns-plan);
}

.tier-draft {
  background: var(--state-warning-surface);
  color: var(--state-warning-on);
}

.wiki-editor-pane {
  background: var(--nos-surface-1);
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-md);
  padding: 14px;
  overflow-y: auto;
}

.wiki-editor-empty,
.wiki-empty-list {
  text-align: center;
  padding: 32px 16px;
  color: var(--nos-text-muted);
}

.wiki-editor-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.editor-top-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.wiki-title-input {
  flex: 1;
  min-width: 180px;
  font-size: 16px;
  font-weight: 700;
  padding: 7px 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
}

.ink-select,
.ink-input {
  padding: 6px 10px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  font-size: 13px;
}

.editor-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}

.field-label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.spoiler-control-box {
  padding: 10px 12px;
  border: 1px dashed var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-bg);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.spoiler-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.spoiler-fields {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.inline-num {
  width: 130px;
}

.flex-1 {
  flex: 1;
}

.markdown-editor-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.markdown-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.wiki-markdown-textarea {
  width: 100%;
  min-height: 220px;
  padding: 10px 12px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-border);
  background: var(--nos-bg);
  color: var(--nos-text-primary);
  font-family: var(--nos-font-manuscript);
  font-size: 14px;
  line-height: 1.7;
  resize: vertical;
}

.wikilink-chip {
  font-size: 11px;
  padding: 2px 7px;
  margin-left: 4px;
  border-radius: var(--nos-radius-sm);
  border: 1px solid var(--nos-accent-border);
  background: var(--nos-accent-bg);
  color: var(--nos-accent);
  cursor: pointer;
}

.wiki-lower-panels {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
}

.wiki-subpanel {
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  background: var(--nos-bg);
  padding: 10px;
}

.wiki-subpanel h4 {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.subpanel-empty {
  font-size: 12px;
  color: var(--nos-text-muted);
}

.backlinks-list,
.progression-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}

.progression-item {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.prog-chap {
  font-weight: 600;
  white-space: nowrap;
}

.legacy-compat-details {
  font-size: 12px;
  color: var(--nos-text-muted);
  border-top: 1px solid var(--nos-border);
  padding-top: 8px;
}

.legacy-row {
  display: flex;
  gap: 8px;
  padding: 3px 0;
}

.is-active-inbox {
  border-color: var(--nos-accent);
  color: var(--nos-accent);
}

.proposal-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--nos-accent);
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}

.proposal-inbox-panel {
  border: 1px solid var(--nos-border);
  border-radius: 10px;
  background: var(--nos-surface);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 320px;
  overflow-y: auto;
}

.proposal-inbox-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.inbox-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inbox-hint {
  font-size: 12px;
  color: var(--nos-text-muted);
}

.proposal-empty,
.hook-empty {
  padding: 20px;
  text-align: center;
  font-size: 13px;
  color: var(--nos-text-muted);
}

.proposal-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.proposal-card {
  border: 1px solid var(--nos-border);
  border-radius: 8px;
  background: var(--nos-bg);
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.proposal-main {
  flex: 1 1 320px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.proposal-head-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.proposal-title {
  font-size: 14px;
}

.kind-pill,
.sig-pill,
.chapter-pill,
.hook-id,
.hook-priority,
.hook-ch {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--nos-surface-elevated, var(--nos-surface));
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
}

.sig-pill.sig-major,
.hook-priority.is-high {
  border-color: var(--nos-accent);
  color: var(--nos-accent);
  font-weight: 600;
}

.proposal-summary {
  margin: 0;
  font-size: 12.5px;
  color: var(--nos-text-primary);
}

.proposal-quote {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-muted);
  font-style: italic;
}

.proposal-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-end;
  justify-content: center;
}

.action-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ink-select-sm {
  font-size: 12px;
  padding: 4px 8px;
}

.hook-ledger-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.hook-ledger-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.hook-filter-tabs {
  display: flex;
  gap: 6px;
}

.hook-filter-btn {
  padding: 5px 12px;
  border-radius: 8px;
  border: 1px solid var(--nos-border);
  background: var(--nos-surface);
  color: var(--nos-text-secondary);
  font-size: 12.5px;
  cursor: pointer;
}

.hook-filter-btn.is-active {
  background: var(--nos-accent);
  border-color: var(--nos-accent);
  color: #fff;
  font-weight: 600;
}

.hook-card-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 4px;
}

.hook-card {
  border: 1px solid var(--nos-border);
  border-radius: 9px;
  background: var(--nos-surface);
  padding: 10px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.hook-card.is-resolved {
  opacity: 0.85;
}

.hook-card.is-superseded {
  opacity: 0.7;
  border-style: dashed;
}

.hook-card-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.hook-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.hook-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--nos-text-primary);
}

.hook-note {
  margin: 0;
  font-size: 12px;
  color: var(--nos-text-muted);
}

.hook-card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
</style>
