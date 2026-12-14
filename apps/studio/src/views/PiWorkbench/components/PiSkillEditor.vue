<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { narrativeOsClient } from '@/services/narrative-os-client'
import type { SkillDetail, ResourceScope } from '@narrative-os/studio/http'

const props = defineProps<{
  skillId?: string | null
  skillScope?: ResourceScope | 'bundled'
  projectId?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'saved', skill: any): void
}>()

const loading = ref(false)
const saving = ref(false)
const activeTab = ref<'edit' | 'preview'>('edit')

const form = ref<{
  name: string
  description: string
  scope: ResourceScope
  version: string
  markdownBody: string
  isReadOnly: boolean
  originalId?: string
}>({
  name: '',
  description: '',
  scope: 'global',
  version: '1.0.0',
  markdownBody: '',
  isReadOnly: false
})

const isNew = computed(() => !props.skillId)

const loadSkill = async () => {
  if (!props.skillId) {
    form.value = {
      name: '',
      description: '',
      scope: props.projectId ? 'project' : 'global',
      version: '1.0.0',
      markdownBody: `# 新技能说明\n\n## 适用情境\n描述该技能在何种创作情境下生效。\n\n## 执行步骤\n1. 第一步\n2. 第二步\n`,
      isReadOnly: false
    }
    return
  }

  loading.value = true
  try {
    const detail = await narrativeOsClient.getPiSkill(
      props.skillId,
      props.skillScope,
      props.projectId
    )
    if (detail) {
      form.value = {
        name: detail.name,
        description: detail.description,
        scope: (detail.scope === 'bundled' ? (props.projectId ? 'project' : 'global') : detail.scope) as ResourceScope,
        version: detail.version || '1.0.0',
        markdownBody: detail.markdownBody,
        isReadOnly: detail.isReadOnly,
        originalId: detail.id
      }
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '读取技能详情失败')
  } finally {
    loading.value = false
  }
}

onMounted(loadSkill)
watch(() => props.skillId, loadSkill)

const handleCopyToCustom = () => {
  form.value.name = `${form.value.name}-custom`
  form.value.isReadOnly = false
  form.value.originalId = undefined
  form.value.scope = props.projectId ? 'project' : 'global'
  ElMessage.info('已转换为自定义技能草稿，请修改后保存')
}

const handleSave = async () => {
  const name = form.value.name.trim()
  if (!/^[a-z0-9][a-z0-9-_]{1,63}$/i.test(name)) {
    ElMessage.warning('技能标识须为 2-64 位字母、数字或连字符（如 my-style-guide）')
    return
  }
  if (!form.value.description.trim()) {
    ElMessage.warning('请填写技能简短描述')
    return
  }
  if (!form.value.markdownBody.trim()) {
    ElMessage.warning('技能内容正文不能为空')
    return
  }

  saving.value = true
  try {
    const result = await narrativeOsClient.savePiSkill({
      name,
      description: form.value.description.trim(),
      scope: form.value.scope,
      projectId: form.value.scope === 'project' ? props.projectId : undefined,
      markdownBody: form.value.markdownBody,
      frontmatter: {
        version: form.value.version
      }
    })
    ElMessage.success(`技能 [${result.name}] 保存成功`)
    emit('saved', result)
    emit('close')
  } catch (err: any) {
    ElMessage.error(err?.message || '保存技能失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="skill-editor-dialog">
    <div class="editor-header">
      <div class="header-left">
        <i class="fa-solid fa-wand-magic-sparkles title-icon"></i>
        <h3>{{ isNew ? '新建 Pi 技能 (SKILL.md)' : (form.isReadOnly ? '查看内置技能' : '编辑技能') }}</h3>
      </div>
      <div class="header-actions">
        <button type="button" class="btn-ghost" @click="emit('close')">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>

    <div v-if="form.isReadOnly" class="readonly-banner">
      <i class="fa-solid fa-shield-halved"></i>
      <span>此为内置官方技能模板，受系统写保护。您可以点击右侧按钮复制为专属自定义副本并修改。</span>
      <button type="button" class="ink-btn ink-btn-primary btn-sm" @click="handleCopyToCustom">
        <i class="fa-solid fa-copy"></i> 复制为自定义
      </button>
    </div>

    <div v-loading="loading" class="editor-body">
      <!-- 基础属性表单 -->
      <div class="meta-grid">
        <div class="form-item">
          <label>技能标识 (Identifier) <span class="required">*</span></label>
          <input
            v-model="form.name"
            type="text"
            placeholder="例如: zhiji-scene-pacing"
            :disabled="form.isReadOnly"
            class="form-input"
          />
        </div>

        <div class="form-item">
          <label>生效作用域 (Scope) <span class="required">*</span></label>
          <select v-model="form.scope" :disabled="form.isReadOnly" class="form-select">
            <option value="global">全局通用 (Global)</option>
            <option value="project" :disabled="!props.projectId">
              本作专属 (Project{{ props.projectId ? '' : ' - 仅项目内可用' }})
            </option>
          </select>
        </div>

        <div class="form-item full-width">
          <label>技能简述 (Description) <span class="required">*</span></label>
          <input
            v-model="form.description"
            type="text"
            placeholder="一句话说明该技能的用途与边界"
            :disabled="form.isReadOnly"
            class="form-input"
          />
        </div>
      </div>

      <!-- 内容编辑区 -->
      <div class="content-section">
        <div class="section-tabs">
          <button
            type="button"
            class="tab-btn"
            :class="{ active: activeTab === 'edit' }"
            @click="activeTab = 'edit'"
          >
            <i class="fa-solid fa-pen"></i> SKILL.md Markdown
          </button>
          <button
            type="button"
            class="tab-btn"
            :class="{ active: activeTab === 'preview' }"
            @click="activeTab = 'preview'"
          >
            <i class="fa-solid fa-eye"></i> 预览
          </button>
        </div>

        <div v-if="activeTab === 'edit'" class="editor-wrapper">
          <textarea
            v-model="form.markdownBody"
            :disabled="form.isReadOnly"
            placeholder="使用标准 Markdown 编写技能指令、边界、适用情境与正反例..."
            class="markdown-textarea"
          ></textarea>
        </div>

        <div v-else class="preview-wrapper markdown-preview">
          <pre class="raw-preview">{{ form.markdownBody }}</pre>
        </div>
      </div>
    </div>

    <!-- 底部操作按钮 -->
    <div class="editor-footer">
      <button type="button" class="ink-btn ink-btn-ghost" @click="emit('close')">
        取消
      </button>
      <button
        v-if="!form.isReadOnly"
        type="button"
        class="ink-btn ink-btn-primary"
        :disabled="saving"
        @click="handleSave"
      >
        <i v-if="saving" class="fa-solid fa-spinner fa-spin"></i>
        {{ saving ? '保存中…' : '保存技能' }}
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.skill-editor-dialog {
  display: flex;
  flex-direction: column;
  height: 100%;
  max-height: 85vh;
  background-color: var(--nos-surface-1, #ffffff);
  border-radius: var(--nos-radius-lg, 8px);
  overflow: hidden;
}

.editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--nos-space-3, 12px) var(--nos-space-4, 16px);
  border-bottom: 1px solid var(--nos-border, #e3e8ef);
  background-color: var(--nos-surface-2, #f8fafc);

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;

    .title-icon {
      color: var(--nos-accent, #2563eb);
    }

    h3 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--nos-text-primary, #172033);
    }
  }
}

.readonly-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  background-color: #fef3c7;
  color: #92400e;
  font-size: 12px;
  border-bottom: 1px solid #fde68a;

  .btn-sm {
    padding: 2px 8px;
    font-size: 11px;
    height: 26px;
    white-space: nowrap;
  }
}

.editor-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  padding: var(--nos-space-4, 16px);
  gap: var(--nos-space-3, 12px);
}

.meta-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;

  .full-width {
    grid-column: span 2;
  }

  .form-item {
    display: flex;
    flex-direction: column;
    gap: 4px;

    label {
      font-size: 12px;
      font-weight: 500;
      color: var(--nos-text-secondary, #566176);

      .required {
        color: #ef4444;
      }
    }

    .form-input, .form-select {
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--nos-border, #e3e8ef);
      border-radius: var(--nos-radius-sm, 4px);
      background-color: var(--nos-surface-0, #f8fafc);
      color: var(--nos-text-primary, #172033);
      font-size: 13px;

      &:focus {
        outline: none;
        border-color: var(--nos-accent, #2563eb);
      }

      &:disabled {
        opacity: 0.7;
        cursor: not-allowed;
      }
    }
  }
}

.content-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--nos-border, #e3e8ef);
  border-radius: var(--nos-radius-md, 6px);
  overflow: hidden;
  min-height: 280px;

  .section-tabs {
    display: flex;
    background-color: var(--nos-surface-2, #f8fafc);
    border-bottom: 1px solid var(--nos-border, #e3e8ef);

    .tab-btn {
      padding: 6px 14px;
      font-size: 12px;
      border: none;
      background: transparent;
      color: var(--nos-text-secondary, #566176);
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;

      &.active {
        color: var(--nos-accent, #2563eb);
        font-weight: 600;
        background-color: var(--nos-surface-1, #ffffff);
        border-bottom: 2px solid var(--nos-accent, #2563eb);
      }
    }
  }

  .editor-wrapper, .preview-wrapper {
    flex: 1;
    display: flex;
    overflow: auto;
  }

  .markdown-textarea {
    flex: 1;
    width: 100%;
    height: 100%;
    min-height: 250px;
    padding: 12px;
    border: none;
    resize: none;
    font-family: var(--nos-font-mono, monospace);
    font-size: 13px;
    line-height: 1.5;
    background-color: var(--nos-surface-1, #ffffff);
    color: var(--nos-text-primary, #172033);

    &:focus {
      outline: none;
    }
  }

  .raw-preview {
    margin: 0;
    padding: 12px;
    font-family: var(--nos-font-mono, monospace);
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--nos-text-primary, #172033);
  }
}

.editor-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: var(--nos-space-3, 12px) var(--nos-space-4, 16px);
  border-top: 1px solid var(--nos-border, #e3e8ef);
  background-color: var(--nos-surface-2, #f8fafc);
}

.btn-ghost {
  border: none;
  background: transparent;
  color: var(--nos-text-secondary, #566176);
  cursor: pointer;
  padding: 4px;
  font-size: 14px;
}
</style>
