<template>
  <NosPage class="prompt-studio">
    <header class="page-header">
      <div>
        <p class="eyebrow">Prompt Registry</p>
        <h1>提示词中心</h1>
        <p>Prompt 约束模型行为，Tool Gate 决定真实权限。保存会创建 Draft revision，只有激活（Activate）后才会作用于新的运行。</p>
      </div>
      <button type="button" class="ink-btn ink-btn-outline" @click="reload">
        <i class="fa-solid fa-rotate"></i>
        <span>刷新</span>
      </button>
    </header>

    <div class="layout">
      <aside class="fusion-card registry-sidebar">
        <div class="sidebar-title">已注册提示词 ({{ definitions.length }})</div>
        <div class="definition-list">
          <button
            v-for="definition in definitions"
            :key="definition.promptKey"
            type="button"
            class="definition"
            :class="{ active: selected?.promptKey === definition.promptKey }"
            @click="selectDefinition(definition)"
          >
            <strong>{{ definition.displayName }}</strong>
            <small class="status-tag" :class="{ active: activeByKey[definition.promptKey]?.status === 'ACTIVE' }">
              {{ promptStatusLabel(definition.promptKey) }}
            </small>
          </button>
        </div>
      </aside>

      <main v-if="selected" class="fusion-card editor-card">
        <div class="editor-head">
          <div class="editor-title-block">
            <h2>{{ selected.displayName }}</h2>
            <p v-if="selected.requiredVariables.length" class="vars-row">
              <span>必须保留变量：</span>
              <code v-for="name in selected.requiredVariables" :key="name">{{ promptVariableLabel(name) }}</code>
            </p>
          </div>
          <div class="editor-actions">
            <button type="button" class="ink-btn ink-btn-outline" @click="restoreDefault">恢复默认</button>
            <button type="button" class="ink-btn ink-btn-primary" :disabled="saving" @click="saveDraft">
              {{ saving ? '保存中…' : '创建 Revision' }}
            </button>
          </div>
        </div>

        <textarea v-model="content" class="prompt-textarea" spellcheck="false" />

        <section class="revisions">
          <h3>Revision 历史 ({{ revisions.length }})</h3>
          <div class="revision-list">
            <div v-for="revision in revisions" :key="revision.promptRevisionId" class="revision">
              <span class="rev-ver font-mono">v{{ revision.version }}</span>
              <span class="rev-status" :class="revision.status.toLowerCase()">{{ revision.status }}</span>
              <time class="font-mono">{{ new Date(revision.createdAt).toLocaleString() }}</time>
              <div class="rev-actions">
                <button
                  v-if="revision.status !== 'ACTIVE'"
                  type="button"
                  class="ink-btn ink-btn-sm ink-btn-accent"
                  @click="activate(revision.promptRevisionId)"
                >
                  激活
                </button>
                <button
                  v-if="revision.status === 'DRAFT'"
                  type="button"
                  class="ink-btn ink-btn-sm ink-btn-outline"
                  @click="archive(revision.promptRevisionId)"
                >
                  归档
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <main v-else class="fusion-card empty-card">
        <i class="fa-solid fa-spinner fa-spin"></i>
        <span>正在读取 Runtime Prompt Registry…</span>
      </main>
    </div>
  </NosPage>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { narrativeOsClient } from '@/services/narrative-os-client'
import type { PromptDefinition, PromptRevision } from '@narrative-os/studio/http'
import NosPage from '@/components/nos/NosPage.vue'

const definitions = ref<readonly PromptDefinition[]>([])
const selected = ref<PromptDefinition | null>(null)
const revisions = ref<readonly PromptRevision[]>([])
const activeByKey = ref<Record<string, PromptRevision | null>>({})
const content = ref('')
const saving = ref(false)

const loadSelected = async () => {
  if (!selected.value) return
  revisions.value = await narrativeOsClient.listPromptRevisions(selected.value.promptKey)
  const active = await narrativeOsClient.getActivePrompt(selected.value.promptKey)
  activeByKey.value = { ...activeByKey.value, [selected.value.promptKey]: active }
  content.value = active?.content ?? revisions.value[0]?.content ?? ''
}

const promptVariableLabel = (name: string) => '{' + '{' + name + '}' + '}'
const promptStatusLabel = (promptKey: string) => {
  const active = activeByKey.value[promptKey]
  return active?.status === 'ACTIVE' ? `Active v${active.version}` : '未激活'
}

const selectDefinition = async (definition: PromptDefinition) => {
  selected.value = definition
  await loadSelected()
}

const reload = async () => {
  definitions.value = await narrativeOsClient.listPromptDefinitions()
  const entries = await Promise.all(
    definitions.value.map(async definition => [definition.promptKey, await narrativeOsClient.getActivePrompt(definition.promptKey)] as const)
  )
  activeByKey.value = Object.fromEntries(entries)
  if (!selected.value && definitions.value[0]) await selectDefinition(definitions.value[0])
  else await loadSelected()
}

const saveDraft = async () => {
  if (!selected.value) return
  saving.value = true
  try {
    const active = activeByKey.value[selected.value.promptKey]
    await narrativeOsClient.createPromptRevision({
      promptKey: selected.value.promptKey,
      layerKind: selected.value.layerKind,
      ...(selected.value.role ? { role: selected.value.role } : {}),
      content: content.value,
      ...(active ? { parentRevisionId: active.promptRevisionId } : {})
    })
    await loadSelected()
    ElMessage.success('Draft revision 已创建')
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  } finally {
    saving.value = false
  }
}

const activate = async (id: string) => {
  try {
    await narrativeOsClient.activatePromptRevision(id)
    await loadSelected()
    ElMessage.success('已激活；仅影响之后创建的 Operation')
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

const archive = async (id: string) => {
  try {
    await narrativeOsClient.archivePromptRevision(id)
    await loadSelected()
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

const restoreDefault = async () => {
  if (!selected.value) return
  try {
    await narrativeOsClient.restoreDefaultPrompt(selected.value.promptKey)
    await loadSelected()
    ElMessage.success('已恢复默认 revision')
  } catch (error) {
    ElMessage.error(String(error instanceof Error ? error.message : error))
  }
}

onMounted(() => {
  void reload().catch(error => ElMessage.error(String(error instanceof Error ? error.message : error)))
})
</script>

<style scoped lang="scss">
.prompt-studio {
  min-height: 100%;
  padding: 24px 28px 36px;
  color: var(--nos-text-primary);
  max-width: 1200px;
  margin: 0 auto;
}

.page-header {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: flex-start;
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
  max-width: 740px;
  line-height: 1.5;
}

.layout {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.registry-sidebar {
  overflow: hidden;
}

.sidebar-title {
  padding: 11px 14px;
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-secondary);
  background: var(--nos-surface-2);
  border-bottom: 1px solid var(--nos-border);
}

.definition-list {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.definition {
  display: flex;
  width: 100%;
  border: 1px solid transparent;
  border-radius: var(--nos-radius-md);
  padding: 10px 12px;
  background: transparent;
  text-align: left;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  color: var(--nos-text-primary);
  transition: all 0.14s ease;

  strong {
    font-size: 13px;
    font-weight: 600;
  }

  &:hover:not(.active) {
    background: var(--nos-surface-2);
  }

  &.active {
    background: var(--nav-active-bg);
    border-color: var(--nos-accent-border);
    box-shadow: inset 3px 0 0 var(--nos-accent);
  }
}

.status-tag {
  font-size: 11px;
  font-family: var(--nos-font-mono);
  color: var(--nos-text-muted);

  &.active {
    color: var(--nos-accent);
    font-weight: 600;
  }
}

.editor-card {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.editor-head {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  align-items: flex-start;
  flex-wrap: wrap;

  h2 {
    margin: 0 0 6px;
    font-size: 17px;
    font-weight: 700;
  }
}

.vars-row {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--nos-text-secondary);

  code {
    padding: 2px 6px;
    border-radius: var(--nos-radius-xs);
    background: var(--nos-accent-bg);
    color: var(--nos-accent);
    border: 1px solid var(--nos-accent-border);
    font-size: 11px;
  }
}

.editor-actions {
  display: flex;
  gap: 8px;
}

.prompt-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 340px;
  resize: vertical;
  border: 1px solid var(--input-border);
  border-radius: var(--nos-radius-md);
  padding: 14px;
  font-family: var(--nos-font-mono);
  font-size: 13px;
  line-height: 1.6;
  color: var(--nos-text-primary);
  background: var(--input-bg);
  outline: none;

  &:focus {
    border-color: var(--nos-accent);
    box-shadow: 0 0 0 3px var(--nos-accent-bg);
  }
}

.revisions {
  border-top: 1px solid var(--nos-border);
  padding-top: 14px;

  h3 {
    margin: 0 0 10px;
    font-size: 14px;
    font-weight: 700;
  }
}

.revision-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.revision {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 9px 12px;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border-subtle);
  font-size: 12px;

  time {
    margin-right: auto;
    color: var(--nos-text-muted);
    font-size: 11px;
  }
}

.rev-ver {
  font-weight: 700;
  color: var(--nos-text-primary);
}

.rev-status {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: var(--nos-radius-pill);
  background: var(--nos-surface-3);
  color: var(--nos-text-secondary);

  &.active {
    background: var(--state-success-surface);
    color: var(--state-success-on);
  }
  &.draft {
    background: var(--state-warning-surface);
    color: var(--state-warning-on);
  }
}

.rev-actions {
  display: flex;
  gap: 6px;
}

.empty-card {
  padding: 40px 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--nos-text-muted);
}

@media (max-width: 820px) {
  .prompt-studio { padding: 16px; }
  .layout { grid-template-columns: 1fr; }
}
</style>
