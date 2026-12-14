<template>
  <main class="narrative-projects">
    <header class="page-header">
      <div>
        <p class="eyebrow">织机写作台</p>
        <h1>我的书架</h1>
        <p>本地安全保存全部书稿、大纲与人物百科，随时续写。</p>
        <p
          v-if="appConfig.developerMode || health.status !== 'HEALTHY'"
          class="runtime-status"
          :class="`status-${health.status.toLowerCase()}`"
        >
          {{ appConfig.developerMode ? `本地服务：${statusLabel}` : statusLabel }}
        </p>
      </div>
      <button type="button" class="refresh-button" :disabled="loading" @click="refresh">
        {{ loading ? '刷新中…' : '刷新书架' }}
      </button>
    </header>

    <form class="create-project" @submit.prevent="createProject">
      <label for="narrative-project-name">新作品</label>
      <input id="narrative-project-name" v-model.trim="newProjectName" placeholder="例如：星海纪事" :disabled="creating" />
      <button type="submit" :disabled="creating || !newProjectName || !runtimeReady">
      {{ creating ? '创建中…' : '创建作品' }}
      </button>
    </form>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="!loading && projects.length === 0" class="empty">还没有作品，创建第一部作品开始吧。</p>

    <section v-else class="project-list" aria-label="作品书架">
      <article v-for="summary in projects" :key="summary.project.projectId" class="project-card">
        <div class="cover" :class="{ placeholder: !coverUrls[summary.project.projectId] }">
          <img v-if="coverUrls[summary.project.projectId]" :src="coverUrls[summary.project.projectId]" alt="作品封面" />
          <span v-else>{{ summary.metadata.displayTitle.slice(0, 1) }}</span>
        </div>
        <div>
          <h2>{{ summary.metadata.displayTitle }}</h2>
          <p class="summary">{{ summary.metadata.genre || '未分类' }} · 共 {{ summary.chapterCount }} 章 · {{ summary.workingWordCount.toLocaleString() }} 字</p>
          <p v-if="summary.metadata.synopsis" class="summary">{{ summary.metadata.synopsis }}</p>
          <p class="summary status-summary">
            {{ lifecycleLabel(summary.metadata.lifecycleStatus) }} · 已定稿 {{ summary.acceptedWordCount.toLocaleString() }} 字
            <template v-if="summary.pendingReviewCount"> · 待确认 {{ summary.pendingReviewCount }}</template>
            <template v-if="appConfig.developerMode && summary.driftCount"> · 偏离 {{ summary.driftCount }}</template>
          </p>
          <p class="summary">最近编辑：{{ new Date(summary.lastEditedAt).toLocaleString() }}</p>
        </div>
        <div class="card-actions">
          <button type="button" class="btn-primary-action" @click="openBranch(summary.project.projectId, summary.defaultBranchId)">继续写作</button>
          <button type="button" class="btn-secondary-action" @click="openWiki(summary.project.projectId, summary.defaultBranchId)">作品百科</button>
          <button type="button" class="btn-secondary-action" @click="toggleProject(summary.project.projectId)">作品信息</button>
        </div>
        <ul v-if="expandedProjectId === summary.project.projectId" class="branch-list">
          <li class="metadata-editor">
            <label>书名<input v-model.trim="metadataDraft.displayTitle" /></label>
            <label>类型<input v-model.trim="metadataDraft.genre" placeholder="例如：科幻" /></label>
            <label>标签<input v-model.trim="metadataDraft.tags" placeholder="用逗号分隔" /></label>
            <label>目标字数<input v-model.number="metadataDraft.targetWordCount" type="number" min="0" /></label>
            <label class="wide">简介<textarea v-model.trim="metadataDraft.synopsis" rows="2" /></label>
            <label>状态
              <select v-model="metadataDraft.lifecycleStatus">
                <option value="DRAFTING">创作中</option><option value="PAUSED">已暂停</option><option value="COMPLETED">已完成</option><option value="ARCHIVED">已归档</option>
              </select>
            </label>
            <label class="wide">封面<input accept="image/png,image/jpeg,image/webp" type="file" :disabled="uploadingCover" @change="uploadCover(summary, $event)" /></label>
            <button type="button" :disabled="savingMetadata || !metadataDraft.displayTitle" @click="saveMetadata(summary)">{{ savingMetadata ? '保存中…' : '保存作品信息' }}</button>
          </li>
          <template v-if="appConfig.developerMode || branches.length > 1">
            <li v-for="branch in branches" :key="branch.branchId" class="branch-row">
              <span>{{ branch.name }}<small v-if="branch.isDefault">默认版本线</small></span>
              <button type="button" @click="openBranch(summary.project.projectId, branch.branchId)">进入写作</button>
            </li>
            <li v-if="branches.length === 0">暂无其他版本线</li>
          </template>
        </ul>
      </article>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useNarrativeStatus } from '@/services/narrative-os-client'
import { useAppConfigStore } from '@/stores/app-config'
import type { BranchRecord, ProjectSummary, ProjectLifecycleStatus } from '@narrative-os/studio/http'

const appConfig = useAppConfigStore()
const projects = ref<readonly ProjectSummary[]>([])
const router = useRouter()
const branches = ref<readonly BranchRecord[]>([])
const expandedProjectId = ref<string | null>(null)
const newProjectName = ref('')
const loading = ref(false)
const creating = ref(false)
const error = ref('')
const savingMetadata = ref(false)
const uploadingCover = ref(false)
const coverUrls = ref<Record<string, string>>({})
const metadataDraft = ref({ displayTitle: '', genre: '', tags: '', synopsis: '', targetWordCount: null as number | null, lifecycleStatus: 'DRAFTING' as ProjectLifecycleStatus })
const { state: health, refresh: refreshHealth } = useNarrativeStatus()
const runtimeReady = computed(() => health.status === 'HEALTHY' || health.status === 'DEGRADED')
const statusLabel = computed(() => {
  if (health.status === 'HEALTHY') return '已连接'
  if (health.status === 'DEGRADED') return '尚未配置 AI 模型（可先码字，AI 功能需前往设置配置）'
  if (health.status === 'STALE_SESSION') return '页面会话已过期，请刷新页面'
  if (health.status === 'RECONNECTING') return '本地服务重连中…'
  return '本地服务未启动'
})
const lifecycleMap: Record<ProjectLifecycleStatus, string> = { DRAFTING: '创作中', PAUSED: '已暂停', COMPLETED: '已完成', ARCHIVED: '已归档' }
const lifecycleLabel = (status: ProjectLifecycleStatus) => lifecycleMap[status] ?? status

const refresh = async () => {
  loading.value = true; error.value = ''
  try {
    projects.value = await narrativeOsClient.listProjectSummaries()
    await Promise.all(projects.value.map(async summary => {
      if (!summary.metadata.coverAssetRef || coverUrls.value[summary.project.projectId]) return
      try { coverUrls.value[summary.project.projectId] = await narrativeOsClient.loadProjectCover(summary.project.projectId, summary.metadata.coverAssetRef) } catch { /* metadata remains usable without a preview */ }
    }))
    if (expandedProjectId.value) {
      branches.value = await narrativeOsClient.listBranches(expandedProjectId.value)
    }
  } catch (cause: any) {
    error.value = cause?.message || '无法读取 Runtime 项目目录'
  } finally { loading.value = false }
}

const uploadCover = async (summary: ProjectSummary, event: Event) => {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  uploadingCover.value = true; error.value = ''
  try {
    const coverAssetRef = await narrativeOsClient.uploadProjectCover(summary.project.projectId, file)
    await narrativeOsClient.updateProjectMetadata({ ...summary.metadata, coverAssetRef })
    const prior = coverUrls.value[summary.project.projectId]
    if (prior) URL.revokeObjectURL(prior)
    coverUrls.value[summary.project.projectId] = await narrativeOsClient.loadProjectCover(summary.project.projectId, coverAssetRef)
    await refresh()
  } catch (cause: any) { error.value = cause?.message || '无法上传作品封面' }
  finally { uploadingCover.value = false }
}

const createProject = async () => {
  if (!newProjectName.value) return
  creating.value = true; error.value = ''
  try {
    const result = await narrativeOsClient.createProject(newProjectName.value, `studio-project-${crypto.randomUUID()}`)
    newProjectName.value = ''
    await refresh()
    expandedProjectId.value = result.project.projectId
    branches.value = await narrativeOsClient.listBranches(result.project.projectId)
  } catch (cause: any) {
    error.value = cause?.message || '无法创建 Runtime Narrative 项目'
  } finally { creating.value = false }
}

const toggleProject = async (projectId: string) => {
  if (expandedProjectId.value === projectId) { expandedProjectId.value = null; branches.value = []; return }
  expandedProjectId.value = projectId
  const summary = projects.value.find(item => item.project.projectId === projectId)
  if (summary) {
    metadataDraft.value = {
      displayTitle: summary.metadata.displayTitle, genre: summary.metadata.genre || '', tags: summary.metadata.tags.join(', '),
      synopsis: summary.metadata.synopsis || '', targetWordCount: summary.metadata.targetWordCount,
      lifecycleStatus: summary.metadata.lifecycleStatus,
    }
  }
  try { branches.value = await narrativeOsClient.listBranches(projectId) }
  catch (cause: any) { error.value = cause?.message || '无法读取项目分支' }
}

const saveMetadata = async (summary: ProjectSummary) => {
  savingMetadata.value = true; error.value = ''
  try {
    await narrativeOsClient.updateProjectMetadata({
      projectId: summary.project.projectId,
      displayTitle: metadataDraft.value.displayTitle,
      coverAssetRef: summary.metadata.coverAssetRef,
      genre: metadataDraft.value.genre || null,
      tags: metadataDraft.value.tags.split(',').map(tag => tag.trim()).filter(Boolean),
      synopsis: metadataDraft.value.synopsis || null,
      targetWordCount: metadataDraft.value.targetWordCount,
      lifecycleStatus: metadataDraft.value.lifecycleStatus,
      lastOpenedAt: summary.metadata.lastOpenedAt,
    })
    await refresh()
  } catch (cause: any) { error.value = cause?.message || '无法保存作品信息' }
  finally { savingMetadata.value = false }
}

const openBranch = (projectId: string, branchId: string) => {
  router.push({ name: 'NarrativeWorkspace', params: { projectId, branchId } })
}

const openWiki = (projectId: string, branchId: string) => {
  router.push({ name: 'BookWikiOverview', params: { projectId, branchId } })
}

onMounted(() => { void refreshHealth(); void refresh() })
</script>

<style scoped lang="scss">
.narrative-projects {
  max-width: 980px;
  margin: 0 auto;
  padding: 28px 28px 44px;
  color: var(--nos-text-primary);
}

.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 22px;
}

.eyebrow {
  color: var(--nos-accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

h1 {
  font-size: 26px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
  color: var(--nos-text-primary);
  margin: 4px 0 6px;
  letter-spacing: 0.02em;
}

h2 {
  font-size: 17px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
  color: var(--nos-text-primary);
  margin: 0;
}

p {
  margin: 0;
}

.page-header p {
  color: var(--nos-text-secondary);
  font-size: 13px;
  max-width: 580px;
  line-height: 1.5;
}

.runtime-status {
  margin-top: 10px;
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: var(--nos-radius-pill);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
}

.status-healthy {
  color: var(--state-success-on) !important;
  background: var(--state-success-surface);
  border-color: var(--state-success-border);
}
.status-degraded, .status-reconnecting {
  color: var(--state-warning-on) !important;
  background: var(--state-warning-surface);
  border-color: var(--state-warning-border);
}
.status-offline, .status-stale_session, .status-unhealthy {
  color: var(--state-danger-on) !important;
  background: var(--state-danger-surface);
  border-color: var(--state-danger-border);
}

.refresh-button {
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-sm);
  padding: 0 14px;
  height: 34px;
  background: var(--nos-surface-1);
  color: var(--nos-text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s ease;

  &:hover:not(:disabled) {
    background: var(--nos-surface-2);
    color: var(--nos-text-primary);
    border-color: var(--nos-border-strong);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.create-project {
  display: grid;
  grid-template-columns: auto minmax(180px, 1fr) auto;
  align-items: center;
  gap: 12px;
  margin-bottom: 22px;
  padding: 14px 16px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  background: var(--nos-surface-1);
  box-shadow: var(--nos-shadow-xs);

  label {
    font-size: 13px;
    font-weight: 600;
    color: var(--nos-text-primary);
    white-space: nowrap;
  }

  input {
    border: 1px solid var(--input-border);
    border-radius: var(--nos-radius-sm);
    padding: 0 12px;
    height: 36px;
    background: var(--input-bg);
    color: var(--nos-text-primary);
    font-size: 13px;
    transition: border-color 0.14s ease, box-shadow 0.14s ease;

    &:focus {
      outline: none;
      border-color: var(--nos-accent);
      box-shadow: 0 0 0 3px var(--nos-accent-bg);
    }
  }

  button {
    border: 1px solid var(--btn-primary-bg);
    border-radius: var(--nos-radius-sm);
    padding: 0 18px;
    height: 36px;
    background: var(--btn-primary-bg);
    color: var(--btn-primary-color);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.14s ease;

    &:hover:not(:disabled) {
      background: var(--btn-primary-hover-bg);
      border-color: var(--btn-primary-hover-bg);
    }

    &:disabled {
      cursor: not-allowed;
      opacity: 0.45;
    }
  }
}

.project-list {
  display: grid;
  gap: 14px;
}

.project-card {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr) auto;
  gap: 18px;
  border: 1px solid var(--nos-border);
  border-radius: var(--nos-radius-lg);
  background: var(--nos-surface-1);
  padding: 18px 20px;
  box-shadow: var(--nos-shadow-xs);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;

  &:hover {
    border-color: var(--nos-accent-border);
    box-shadow: var(--nos-shadow-sm);
  }
}

.cover {
  width: 74px;
  height: 100px;
  border-radius: var(--nos-radius-md);
  overflow: hidden;
  background: linear-gradient(145deg, var(--nos-accent-bg), var(--nos-surface-2));
  border: 1px solid var(--nos-accent-border);
  display: grid;
  place-items: center;
  color: var(--nos-accent);
  font-family: var(--nos-font-manuscript);
  font-size: 28px;
  font-weight: 700;
  box-shadow: var(--nos-shadow-xs);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}

.summary {
  font-size: 13px;
  color: var(--nos-text-secondary);
  margin-top: 5px;
  line-height: 1.5;
}

.status-summary {
  color: var(--nos-text-muted);
  font-size: 12px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--nos-border-subtle);
}

.card-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: stretch;
  justify-content: flex-start;

  button {
    border-radius: var(--nos-radius-sm);
    padding: 0 14px;
    height: 34px;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.14s ease;
  }

  .btn-primary-action {
    border: 1px solid var(--btn-primary-bg);
    background: var(--btn-primary-bg);
    color: var(--btn-primary-color);
    font-weight: 600;

    &:hover {
      background: var(--btn-primary-hover-bg);
      border-color: var(--btn-primary-hover-bg);
    }
  }

  .btn-secondary-action {
    border: 1px solid var(--nos-border);
    background: var(--nos-surface-2);
    color: var(--nos-text-secondary);

    &:hover {
      background: var(--nos-surface-3);
      border-color: var(--nos-border-strong);
      color: var(--nos-text-primary);
    }
  }
}

.branch-list {
  grid-column: 1 / -1;
  list-style: none;
  margin: 6px 0 0;
  padding: 16px 0 0;
  border-top: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
}

.branch-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  margin: 4px 0;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  font-size: 13px;

  small {
    margin-left: 8px;
    font-size: 11px;
    font-weight: 600;
    color: var(--nos-accent);
    background: var(--nos-accent-bg);
    padding: 2px 7px;
    border-radius: var(--nos-radius-xs);
  }

  button {
    border: 1px solid var(--nos-border);
    background: var(--nos-surface-1);
    color: var(--nos-text-primary);
    border-radius: var(--nos-radius-sm);
    padding: 5px 12px;
    font-size: 12px;
    cursor: pointer;
    transition: all 0.14s ease;

    &:hover {
      border-color: var(--nos-accent);
      color: var(--nos-accent);
      background: var(--nos-accent-bg);
    }
  }
}

.metadata-editor {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin: 0 0 16px;
  padding: 14px;
  border-radius: var(--nos-radius-md);
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);

  label {
    display: grid;
    gap: 5px;
    font-size: 12px;
    font-weight: 500;
    color: var(--nos-text-secondary);
  }

  .wide {
    grid-column: 1 / -1;
  }

  input, textarea, select {
    border: 1px solid var(--input-border);
    border-radius: var(--nos-radius-sm);
    padding: 7px 10px;
    background: var(--input-bg);
    color: var(--nos-text-primary);
    font-size: 13px;
    font-family: inherit;
    outline: none;

    &:focus {
      border-color: var(--nos-accent);
    }
  }

  button {
    border: 1px solid var(--btn-primary-bg);
    border-radius: var(--nos-radius-sm);
    height: 34px;
    background: var(--btn-primary-bg);
    color: var(--btn-primary-color);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    align-self: end;

    &:hover:not(:disabled) {
      background: var(--btn-primary-hover-bg);
    }
  }
}

.error {
  color: var(--state-danger-on);
  background: var(--state-danger-surface);
  border: 1px solid var(--state-danger-border);
  border-radius: var(--nos-radius-md);
  padding: 10px 14px;
  font-size: 13px;
  margin: 12px 0;
}

.empty {
  color: var(--nos-text-muted);
  padding: 48px 20px;
  text-align: center;
  background: var(--nos-surface-1);
  border: 1px dashed var(--nos-border-strong);
  border-radius: var(--nos-radius-lg);
}

@media (max-width: 720px) {
  .narrative-projects {
    padding: 16px;
  }
  .page-header, .create-project {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .project-card {
    grid-template-columns: 60px minmax(0, 1fr);
  }
  .card-actions {
    grid-column: 1 / -1;
    flex-direction: row;
  }
}
</style>
