<template>
  <el-popover
    placement="bottom-end"
    :width="300"
    trigger="click"
    popper-class="skin-popover"
    :show-after="0"
    :offset="8"
  >
    <template #reference>
      <button type="button" class="icon-button theme-btn skin-btn" title="背景画布设置">
        <i class="fa-regular fa-image"></i>
      </button>
    </template>

    <div class="skin-panel">
      <div class="skin-header">
        <span class="title">背景画布</span>
        <button type="button" class="reset-btn" @click="handleResetSkin">恢复纯净</button>
      </div>

      <div class="skin-content">
        <div v-for="(group, index) in themeStore.skinGroups" :key="index" class="skin-group">
          <div class="skin-grid">
            <div
              v-for="skin in group.skins"
              :key="skin.name"
              class="skin-card"
              :class="{ active: themeStore.currentSkin === skin.name }"
              @click="handleSkinChange(skin.name)"
            >
              <img v-if="skin.img" :src="skin.img" class="skin-img" :alt="skin.name" :style="skin.style" />
              <div v-else class="skin-clean-preview">
                <i class="fa-solid fa-wand-sparkles"></i>
                <span>纯净无图</span>
              </div>
              <div class="check-mark" v-if="themeStore.currentSkin === skin.name">
                <i class="fa-solid fa-check"></i>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="skin-footer">
        <button class="custom-bg-btn" type="button" @click="triggerCustomBgUpload">
          <i class="fa-solid fa-upload"></i> 上传自定义背景
        </button>
        <input ref="customBgInputRef" type="file" accept="image/*" class="hidden-upload" @change="handleCustomBgChange" />
      </div>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useThemeStore } from '@/stores/theme'

const themeStore = useThemeStore()
const customBgInputRef = ref<HTMLInputElement | null>(null)

const handleSkinChange = (skinName: string) => {
  themeStore.switchSkin(skinName)
}

const handleResetSkin = () => {
  const defaultSkin = themeStore.skinGroups[0].skins[0].name
  themeStore.switchSkin(defaultSkin)
}

const triggerCustomBgUpload = () => {
  customBgInputRef.value?.click()
}

const CUSTOM_BG_MAX_MB = 10

const readFileAsDataUrl = (file: File) => {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

const handleCustomBgChange = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    if (!file.type.startsWith('image/')) {
      ElMessage.warning('请选择图片文件')
      return
    }
    if (file.size > CUSTOM_BG_MAX_MB * 1024 * 1024) {
      ElMessage.warning(`图片不能超过 ${CUSTOM_BG_MAX_MB}MB`)
      return
    }
    const dataUrl = await readFileAsDataUrl(file)
    if (!dataUrl) {
      ElMessage.error('图片读取失败，请换一张试试')
      return
    }
    themeStore.setCustomSkin(dataUrl)
    ElMessage.success('自定义背景已应用')
  } catch (error: unknown) {
    console.error('read custom background failed', error)
    ElMessage.error('图片读取失败，请换一张试试')
  } finally {
    input.value = ''
  }
}
</script>

<style scoped lang="scss">
.icon-button {
  width: 32px;
  height: 32px;
  border-radius: var(--nos-radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);
  color: var(--nos-text-secondary);
  transition: all var(--nos-duration-fast) var(--nos-ease);

  &:hover {
    background: var(--nos-surface-3);
    border-color: var(--nos-border-strong);
    color: var(--nos-text-primary);
  }

  i {
    font-size: 14px;
  }
}

.hidden-upload {
  display: none;
}
</style>

<style>
.skin-panel {
  width: 100%;
  color: var(--nos-text-primary);
}

.skin-header {
  padding: 4px 4px 10px;
  border-bottom: 1px solid var(--nos-border);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.skin-header .title {
  font-size: 13px;
  font-weight: 600;
  color: var(--nos-text-primary);
}

.skin-header .reset-btn {
  background: transparent;
  border: none;
  font-size: 12px;
  color: var(--nos-text-muted);
  cursor: pointer;
  padding: 2px 4px;
}

.skin-header .reset-btn:hover {
  color: var(--nos-accent);
}

.skin-content {
  padding: 12px 0;
}

.skin-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
}

.skin-card {
  position: relative;
  height: 64px;
  border-radius: var(--nos-radius-md);
  overflow: hidden;
  cursor: pointer;
  border: 1.5px solid var(--nos-border);
  background: var(--nos-surface-2);
  transition: border-color 0.15s ease;
}

.skin-card.active {
  border-color: var(--nos-accent);
}

.skin-clean-preview {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 12px;
  color: var(--nos-text-secondary);
}

.skin-card .check-mark {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--nos-accent);
  color: var(--nos-on-accent);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
}

.skin-footer {
  padding-top: 8px;
  border-top: 1px solid var(--nos-border);
}

.custom-bg-btn {
  width: 100%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: var(--nos-radius-sm);
  border: 1px dashed var(--nos-border-strong);
  background: transparent;
  color: var(--nos-text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.custom-bg-btn:hover {
  border-color: var(--nos-accent);
  color: var(--nos-accent);
  background: var(--nos-accent-bg);
}
</style>
