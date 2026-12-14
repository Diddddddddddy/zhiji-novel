<template>
  <div class="knowledge-view">
    <div class="knowledge-header">
      <div class="header-summary">
        <h2 class="section-title">知识与认知边界矩阵 (Knowledge Matrix)</h2>
        <p class="section-desc">
          严格区分 World Truth (世界客观事实)、Character Knowledge (特定角色所知)、Reader Knowledge (读者已知) 以及 Author-only Design Secrets (作者绝密设定)。
        </p>
      </div>

      <div class="layer-tabs">
        <button
          v-for="l in layers"
          :key="l.key"
          type="button"
          class="layer-tab-btn"
          :class="{ active: activeLayer === l.key }"
          @click="activeLayer = l.key"
        >
          {{ l.label }}
        </button>
      </div>
    </div>

    <!-- Character Selector for Character Knowledge -->
    <div v-if="activeLayer === 'CHARACTER'" class="character-selector-bar">
      <span class="selector-label">选择角色实体:</span>
      <select v-model="selectedCharacterId" class="ink-select char-select" @change="loadCharacterKnowledge">
        <option v-for="char in characters" :key="char.id" :value="char.id">
          {{ char.displayName ?? char.id }} ({{ char.id }})
        </option>
      </select>
    </div>

    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
      <p>正在加载认知与知识数据...</p>
    </div>

    <!-- Layer 1: World Truth -->
    <div v-else-if="activeLayer === 'WORLD'" class="layer-content">
      <div v-if="worldTruthEvents.length === 0" class="empty-state">
        <p>暂无已生效的世界客观事实 (World Truth 由正典事件投影生成)。</p>
      </div>
      <div v-else class="cards-grid">
        <article
          v-for="ev in worldTruthEvents"
          :key="ev.id"
          class="knowledge-card world-card"
          @click="selectKnowledge('WORLD_TRUTH', ev.id)"
        >
          <div class="card-tag-row">
            <span class="truth-badge">世界客观事实</span>
            <span class="chapter-tag">{{ ev.narrativeBoundary?.chapterId ?? '通用' }}</span>
          </div>
          <h4 class="card-title">{{ (ev as any).summary ?? ev.eventType }}</h4>
          <div class="payload-preview">
            <pre>{{ JSON.stringify(ev.payload, null, 2) }}</pre>
          </div>
        </article>
      </div>
    </div>

    <!-- Layer 2: Character Knowledge -->
    <div v-else-if="activeLayer === 'CHARACTER'" class="layer-content">
      <div v-if="charKnowledgeList.length === 0" class="empty-state">
        <p>该角色暂无记录的知晓命题或事件认知记录。</p>
      </div>
      <div v-else class="cards-grid">
        <article
          v-for="item in charKnowledgeList"
          :key="item.id ?? item.propositionId"
          class="knowledge-card char-card"
          @click="selectKnowledge('CHARACTER_KNOWLEDGE', item.id ?? item.propositionId)"
        >
          <div class="card-tag-row">
            <span class="char-badge">角色认知</span>
            <span class="state-badge" :class="item.state?.toLowerCase()">{{ item.state ?? 'KNOWN' }}</span>
          </div>
          <h4 class="card-title">命题: {{ item.propositionId }}</h4>
          <p class="belief-desc">信念状态: {{ item.state }} (来源正典事件: {{ item.sourceCanonEventId }})</p>
          <div class="card-footer">
            <span>生效章节: {{ item.effectiveChapterId }}</span>
          </div>
        </article>
      </div>
    </div>

    <!-- Layer 3: Reader Knowledge -->
    <div v-else-if="activeLayer === 'READER'" class="layer-content">
      <div v-if="readerKnowledgeList.length === 0" class="empty-state">
        <p>暂无读者已知信息记录。读者知识随着章节手稿发布/生效而逐步公开。</p>
      </div>
      <div v-else class="cards-grid">
        <article
          v-for="item in readerKnowledgeList"
          :key="item.id ?? item.propositionId"
          class="knowledge-card reader-card"
          @click="selectKnowledge('READER_KNOWLEDGE', item.id ?? item.propositionId)"
        >
          <div class="card-tag-row">
            <span class="reader-badge">读者认知</span>
            <span class="chapter-tag">揭晓章节: {{ item.disclosedAtChapterId ?? '全书' }}</span>
          </div>
          <h4 class="card-title">揭晓命题: {{ item.propositionId }}</h4>
          <p class="belief-desc">读者认知状态: {{ item.state }}</p>
        </article>
      </div>
    </div>

    <!-- Layer 4: Author-only Secrets -->
    <div v-else-if="activeLayer === 'SECRET'" class="layer-content">
      <div v-if="authorSecrets.length === 0" class="empty-state">
        <p>暂无作者绝密设定 (AUTHOR_ONLY 设定在角色与读者视角均被严格隔离隐藏)。</p>
      </div>
      <div v-else class="cards-grid">
        <article
          v-for="secret in authorSecrets"
          :key="secret.id"
          class="knowledge-card secret-card"
          @click="selectKnowledge('DESIGN_SECRET', secret.id)"
        >
          <div class="card-tag-row">
            <span class="secret-badge">🔒 作者绝密 (AUTHOR_ONLY)</span>
            <span class="domain-tag">{{ secret.domain }}</span>
          </div>
          <h4 class="card-title">{{ secret.name }}</h4>
          <p class="secret-content">{{ secret.naturalLanguageDesc }}</p>
          <div v-if="secret.secretMetadata?.revealedAtChapterId" class="reveal-plan">
            计划揭晓于: {{ secret.secretMetadata.revealedAtChapterId }}
          </div>
          <div v-else-if="secret.secretMetadata?.safeBehaviorPrompt" class="reveal-plan">
            安全提示: {{ secret.secretMetadata.safeBehaviorPrompt }}
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, watch } from 'vue'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import type {
  CanonEvent,
  CharacterKnowledge,
  ReaderKnowledge,
  DesignArtifact,
  Entity
} from '@narrative-os/studio/http'

const props = defineProps<{
  projectId: string
  branchId: string
}>()

const emit = defineEmits<{
  (e: 'selectObject', type: string, id: string): void
}>()

const workingContextStore = useWorkingContextStore()

const layers = [
  { key: 'WORLD', label: '🌍 世界客观事实 (World Truth)' },
  { key: 'CHARACTER', label: '👤 角色认知 (Character Knowledge)' },
  { key: 'READER', label: '📖 读者认知 (Reader Knowledge)' },
  { key: 'SECRET', label: '🔒 作者绝密 (Design Secrets)' }
]

const activeLayer = ref('WORLD')
const loading = ref(false)

const characters = ref<Entity[]>([])
const selectedCharacterId = ref<string>('')

const worldTruthEvents = ref<CanonEvent[]>([])
const charKnowledgeList = ref<CharacterKnowledge[]>([])
const readerKnowledgeList = ref<ReaderKnowledge[]>([])
const authorSecrets = ref<DesignArtifact[]>([])

const loadData = async () => {
  if (!props.projectId) return
  loading.value = true
  try {
    const scope = { projectId: props.projectId, branchId: props.branchId }
    // 1. Entities (for character selector)
    const allEntities = await narrativeOsClient.listEntities(scope)
    characters.value = allEntities.filter(
      (e) => e.type.toLowerCase() === 'character'
    )
    if (characters.value.length > 0 && !selectedCharacterId.value) {
      selectedCharacterId.value = characters.value[0].id
    }

    // 2. World truth (canon events)
    worldTruthEvents.value = [...(await narrativeOsClient.getCanonTimeline(scope))]

    // 3. Reader knowledge
    readerKnowledgeList.value = [...(await narrativeOsClient.listReaderKnowledge(scope))]

    // 4. Design secrets
    const design = await narrativeOsClient.getCurrentDesignRevision(scope)
    if (design?.artifacts) {
      authorSecrets.value = design.artifacts.filter(
        (a: DesignArtifact) => a.secretMetadata?.visibilityLevel === 'AUTHOR_ONLY' || a.domain === 'SECRET'
      )
    }

    // 5. Character knowledge for active selected char
    if (selectedCharacterId.value) {
      await loadCharacterKnowledge()
    }
  } catch (err) {
    console.error('Failed to load knowledge data:', err)
  } finally {
    loading.value = false
  }
}

const loadCharacterKnowledge = async () => {
  if (!props.projectId || !selectedCharacterId.value) return
  try {
    const list = await narrativeOsClient.listCharacterKnowledge(
      { projectId: props.projectId, branchId: props.branchId },
      selectedCharacterId.value
    )
    charKnowledgeList.value = [...list]
  } catch (err) {
    console.error('Failed to load character knowledge:', err)
  }
}

onMounted(loadData)
watch(() => [props.projectId, props.branchId], loadData)

const selectKnowledge = (type: string, id: string) => {
  workingContextStore.setFocusedObject(type, id)
  emit('selectObject', type, id)
}
</script>

<style scoped>
.knowledge-view {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.knowledge-header {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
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

.layer-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.layer-tab-btn {
  border: 1px solid var(--ui-border, #cbd5e1);
  background: var(--bg-tag, #f8fafc);
  padding: 6px 12px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  color: var(--nos-text-secondary);
  transition: all 0.15s ease;
}

.layer-tab-btn.active {
  background: #1e293b;
  color: #ffffff;
  border-color: var(--nos-text-primary);
}

.character-selector-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 10px 16px;
}

.selector-label {
  font-size: 13px;
  color: var(--ink-muted, #64748b);
}

.char-select {
  padding: 6px 10px;
  border: 1px solid var(--ui-border, #cbd5e1);
  border-radius: 4px;
  background: var(--nos-surface-1);
  font-size: 13px;
  min-width: 220px;
}

.loading-state, .empty-state {
  text-align: center;
  padding: 48px;
  color: var(--ink-muted, #64748b);
}

.cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
}

.knowledge-card {
  background: var(--bg-card, #ffffff);
  border: 1px solid var(--ui-border, #e2e8f0);
  border-radius: 8px;
  padding: 14px 16px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.knowledge-card:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
}

.world-card { border-left: 3px solid #3b82f6; }
.char-card { border-left: 3px solid #10b981; }
.reader-card { border-left: 3px solid #8b5cf6; }
.secret-card { border-left: 3px solid #e11d48; background: var(--state-danger-surface); }

.card-tag-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.truth-badge { background: var(--nos-accent-bg); color: var(--nos-accent); font-size: 11px; padding: 2px 6px; border-radius: 4px; font-weight: 600; }
.char-badge { background: var(--state-success-surface); color: var(--state-success-on); font-size: 11px; padding: 2px 6px; border-radius: 4px; font-weight: 600; }
.reader-badge { background: var(--nos-ns-knowledge-bg); color: var(--nos-ns-knowledge); font-size: 11px; padding: 2px 6px; border-radius: 4px; font-weight: 600; }
.secret-badge { background: var(--state-danger-surface); color: var(--state-danger-on); font-size: 11px; padding: 2px 6px; border-radius: 4px; font-weight: 600; }

.chapter-tag, .domain-tag, .state-badge {
  font-size: 11px;
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
  padding: 1px 6px;
  border-radius: 3px;
}

.card-title {
  margin: 0 0 8px 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-main, #0f172a);
}

.payload-preview pre {
  margin: 0;
  font-size: 11px;
  background: var(--nos-surface-2);
  padding: 8px;
  border-radius: 4px;
  overflow-x: auto;
  font-family: monospace;
}

.belief-desc, .secret-content {
  font-size: 13px;
  color: var(--ink-main, #334155);
  line-height: 1.4;
  margin: 0 0 8px 0;
}

.reveal-plan {
  font-size: 12px;
  color: var(--state-danger-on);
  background: #fecdd3;
  padding: 4px 8px;
  border-radius: 4px;
}

.card-footer {
  border-top: 1px dashed var(--ui-border, #e2e8f0);
  padding-top: 6px;
  font-size: 11px;
  color: var(--ink-muted, #64748b);
}
</style>
