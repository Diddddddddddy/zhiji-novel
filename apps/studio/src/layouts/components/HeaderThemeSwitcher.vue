<template>
  <el-dropdown @command="handleThemeChange" trigger="click" placement="bottom-end">
    <button type="button" class="icon-button theme-btn" :title="`切换主题（当前：${themeStore.themeConfig.label}）`">
      <i :class="themeStore.themeConfig.icon"></i>
    </button>
    <template #dropdown>
      <el-dropdown-menu class="nos-theme-dropdown">
        <el-dropdown-item
          v-for="theme in themeStore.themes"
          :key="theme.value"
          :command="theme.value"
          :class="{ 'is-active': themeStore.currentTheme === theme.value }"
        >
          <span class="theme-option-row">
            <span
              class="theme-dot-swatch"
              :style="{ background: theme.colors.bg, borderColor: theme.colors.accent }"
            >
              <span class="dot-accent" :style="{ background: theme.colors.accent }"></span>
            </span>
            <span class="theme-option-label">{{ theme.label }}</span>
            <i v-if="themeStore.currentTheme === theme.value" class="fa-solid fa-check check-icon"></i>
          </span>
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<script setup lang="ts">
import { useThemeStore } from '@/stores/theme'

const themeStore = useThemeStore()

const handleThemeChange = (theme: string) => {
  themeStore.switchTheme(theme)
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
    color: var(--nos-accent);
  }

  i {
    font-size: 14px;
  }
}

.theme-option-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 172px;
}

.theme-dot-swatch {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;

  .dot-accent {
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }
}

.theme-option-label {
  flex: 1;
}

.check-icon {
  font-size: 11px;
  color: var(--nos-accent);
}
</style>
