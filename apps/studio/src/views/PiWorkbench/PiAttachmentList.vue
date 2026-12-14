<script setup lang="ts">
import { computed } from 'vue'
import type { PiAttachmentRecord, PiAttachmentIntent } from '@narrative-os/studio/http'

export interface AttachmentItem {
  id: string
  file: File | null
  record?: PiAttachmentRecord | null
  fileName: string
  byteSize: number
  charCount: number
  headings: string[]
  intent: PiAttachmentIntent
  status: 'PENDING' | 'UPLOADING' | 'READY' | 'ERROR'
  errorMessage?: string
}

const props = defineProps<{
  attachments: AttachmentItem[]
}>()

const emit = defineEmits<{
  (e: 'remove', id: string): void
  (e: 'updateIntent', id: string, intent: PiAttachmentIntent): void
}>()

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
</script>

<template>
  <div v-if="attachments.length > 0" class="attachment-list">
    <div
      v-for="item in attachments"
      :key="item.id"
      class="attachment-card"
      :class="{ 'card-error': item.status === 'ERROR', 'card-ready': item.status === 'READY' }"
    >
      <div class="card-icon">
        <i class="fa-regular fa-file-lines"></i>
      </div>

      <div class="card-body">
        <div class="card-header">
          <span class="file-name" :title="item.fileName">{{ item.fileName }}</span>
          <span class="file-meta">
            {{ formatSize(item.byteSize) }} · {{ item.charCount }} 字
          </span>
        </div>

        <div v-if="item.headings.length > 0" class="headings-preview">
          <span class="preview-label">包含大纲/标题:</span>
          <span class="heading-tags">
            <span
              v-for="(h, idx) in item.headings.slice(0, 3)"
              :key="idx"
              class="heading-tag"
            >
              {{ h }}
            </span>
            <span v-if="item.headings.length > 3" class="heading-more">
              +{{ item.headings.length - 3 }}
            </span>
          </span>
        </div>

        <div class="card-actions">
          <label class="intent-select-label">
            <span>动作:</span>
            <select
              :value="item.intent"
              class="intent-select"
              @change="emit('updateIntent', item.id, ($event.target as HTMLSelectElement).value as PiAttachmentIntent)"
            >
              <option value="DISCUSS">仅讨论 (不入设定)</option>
              <option value="EXTRACT_WORLD">整理世界观（确认后生成候选）</option>
              <option value="IMPORT_OUTLINE">导入大纲（确认后生成提案）</option>
              <option value="SAVE_AS_WORKSPACE_DOCUMENT">存项目资料 (Workspace)</option>
            </select>
          </label>
        </div>

        <div v-if="item.status === 'ERROR'" class="card-error-msg">
          <i class="fa-solid fa-triangle-exclamation"></i>
          {{ item.errorMessage || '处理失败' }}
        </div>
      </div>

      <button
        type="button"
        class="btn-remove"
        title="移除附件"
        @click="emit('remove', item.id)"
      >
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.attachment-list {
  display: flex;
  flex-direction: column;
  gap: var(--nos-space-2, 8px);
  margin-bottom: var(--nos-space-2, 8px);
}

.attachment-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  background-color: var(--nos-surface-1, #fbfbf9);
  border: 1px solid var(--nos-border, #e2e0d8);
  border-radius: var(--nos-radius-md, 6px);
  padding: 8px 12px;
  position: relative;
  transition: border-color 0.15s ease;

  &.card-ready {
    border-color: var(--nos-border-strong, #c8c5b8);
  }

  &.card-error {
    border-color: var(--state-danger-border);
    background-color: var(--state-danger-surface);
  }
}

.card-icon {
  font-size: 18px;
  color: var(--nos-text-muted, #8c897f);
  margin-top: 2px;
}

.card-body {
  flex: 1;
  min-width: 0;
}

.card-header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 4px;

  .file-name {
    font-size: 13px;
    font-weight: 500;
    color: var(--nos-text-primary, #2d2b28);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 200px;
  }

  .file-meta {
    font-size: 11px;
    color: var(--nos-text-muted, #8c897f);
  }
}

.headings-preview {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  margin-bottom: 6px;
  flex-wrap: wrap;

  .preview-label {
    color: var(--nos-text-muted, #8c897f);
  }

  .heading-tags {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    flex-wrap: wrap;
  }

  .heading-tag {
    background-color: var(--nos-surface-2, #f0eee6);
    border: 1px solid var(--nos-border, #e2e0d8);
    border-radius: 3px;
    padding: 1px 5px;
    color: var(--nos-text-secondary, #524f48);
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .heading-more {
    color: var(--nos-text-muted, #8c897f);
  }
}

.card-actions {
  display: flex;
  align-items: center;
  gap: 8px;

  .intent-select-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--nos-text-muted, #8c897f);

    .intent-select {
      background-color: var(--nos-surface-2, #f0eee6);
      border: 1px solid var(--nos-border, #e2e0d8);
      border-radius: var(--nos-radius-sm, 4px);
      padding: 2px 6px;
      font-size: 11px;
      color: var(--nos-text-primary, #2d2b28);
      outline: none;
      cursor: pointer;

      &:focus {
        border-color: var(--nos-accent);
      }
    }
  }
}

.card-error-msg {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  font-size: 11px;
  color: var(--state-danger);
}

.btn-remove {
  background: none;
  border: none;
  color: var(--nos-text-muted, #8c897f);
  cursor: pointer;
  padding: 4px;
  border-radius: var(--nos-radius-sm, 4px);
  font-size: 12px;
  line-height: 1;

  &:hover {
    color: var(--nos-text-primary, #2d2b28);
    background-color: var(--nos-surface-2, #f0eee6);
  }
}
</style>
