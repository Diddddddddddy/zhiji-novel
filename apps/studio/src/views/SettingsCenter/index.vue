<template>
  <main class="general-settings-page">
    <header class="page-header">
      <div>
        <p class="eyebrow">织机写作台</p>
        <h1>设置</h1>
        <p>在这里配置 AI 模型、正文排版与写作风格。常用设置修改后即时生效。</p>
      </div>
      <div v-if="activeSection === 'writing'" class="header-actions">
        <button class="ink-btn ink-btn-outline" type="button" :disabled="loading" @click="loadSettings">重新读取</button>
        <button class="ink-btn ink-btn-primary" type="button" :disabled="saving || loading" @click="saveSettings">
          <i v-if="saving" class="fa-solid fa-spinner fa-spin"></i>
          {{ saving ? '保存中…' : '保存写作与外观设置' }}
        </button>
      </div>
    </header>

    <div v-if="error" class="error-banner" role="alert">{{ error }}</div>

    <div class="settings-layout">
      <aside class="settings-nav">
        <button type="button" :class="{ active: activeSection === 'models' }" @click="activeSection = 'models'">
          <i class="fa-solid fa-microchip"></i><span>模型与分配</span>
        </button>
        <button type="button" :class="{ active: activeSection === 'writing' }" @click="activeSection = 'writing'">
          <i class="fa-regular fa-pen-to-square"></i><span>写作与外观</span>
        </button>
        <button type="button" :class="{ active: activeSection === 'skills' }" @click="activeSection = 'skills'">
          <i class="fa-solid fa-wand-magic-sparkles"></i><span>写作风格与规则</span>
        </button>
        <button type="button" :class="{ active: activeSection === 'advanced' }" @click="activeSection = 'advanced'">
          <i class="fa-solid fa-screwdriver-wrench"></i><span>高级与开发者选项</span>
        </button>

        <template v-if="appConfig.developerMode">
          <div class="nav-divider"></div>
          <router-link to="/settings/models"><i class="fa-solid fa-cube"></i><span>独立模型页</span></router-link>
          <router-link to="/settings/prompts"><i class="fa-solid fa-scroll"></i><span>Prompt Studio</span></router-link>
          <router-link to="/diagnostics"><i class="fa-solid fa-stethoscope"></i><span>系统诊断</span></router-link>
        </template>
      </aside>

      <section class="settings-panel">
        <!-- 1. 模型与场景分配 -->
        <template v-if="activeSection === 'models'">
          <article class="settings-card">
            <div class="section-head compact-head">
              <div>
                <h2>按任务自动分配模型</h2>
                <p>默认全部使用下方选中的主模型；若配置了多个模型，可为“审稿”指定更强模型、为“后台记忆整理”指定低成本轻量模型。</p>
              </div>
              <button type="button" class="text-button" :disabled="roleRoutingLoading" @click="loadRoleRouting">
                刷新分配
              </button>
            </div>

            <div v-if="roleRoutingLoading" class="muted-hint">正在读取模型分配…</div>
            <div v-else class="role-routing-list">
              <label v-for="slot in roleRoutingSlots" :key="slot.role" class="setting-row">
                <span>
                  <strong>{{ slot.label }}</strong>
                  <small>{{ slot.desc }}</small>
                </span>
                <select
                  :value="roleOverrides[slot.role] ?? ''"
                  :disabled="roleRoutingSaving === slot.role"
                  @change="handleRoleOverrideChange(slot.role, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">跟随默认主模型</option>
                  <option
                    v-for="profile in enabledProfiles"
                    :key="profile.id"
                    :value="profile.id"
                  >
                    {{ profile.name }}（{{ profile.modelId }}）
                  </option>
                </select>
              </label>
            </div>
          </article>

          <article class="settings-card model-pane-card">
            <AiModelSettingsPane :show-head="true" mode="page" />
          </article>
        </template>

        <!-- 2. 写作与外观（直接驱动正文编辑器） -->
        <template v-else-if="activeSection === 'writing'">
          <div class="section-head">
            <div>
              <h2>写作与外观</h2>
              <p>修改后立即预览并同步到正文写作台，点击右上角保存即可长期记住。</p>
            </div>
            <button class="text-button" type="button" @click="restoreWritingDefaults">恢复默认</button>
          </div>

          <article class="settings-card">
            <h3>主题配色</h3>
            <div class="theme-grid">
              <button
                v-for="theme in themeStore.themes"
                :key="theme.value"
                type="button"
                class="theme-card"
                :class="{ active: selectedTheme === theme.value }"
                @click="previewTheme(theme.value)"
              >
                <span class="theme-swatch" :style="{ background: theme.colors.bg, color: theme.colors.main }">
                  <span class="swatch-accent-bar" :style="{ background: theme.colors.accent }"></span>
                  <span class="swatch-glyph">织</span>
                </span>
                <strong>{{ theme.label }}</strong>
                <small>{{ theme.value === 'zhiji' ? '温润米白宣纸 · 青碧墨韵' : theme.value === 'dark' ? '夜墨深炭 · 沉浸护眼' : '清朗蓝白 · 现代清爽' }}</small>
              </button>
            </div>
          </article>

          <article class="settings-card">
            <h3>正文排版</h3>
            <label class="setting-row">
              <span><strong>正文字体</strong><small>作用于正文编辑器与章节阅读</small></span>
              <select v-model="editorDraft.fontFamily" @change="applyEditorStore()">
                <option v-for="option in fontOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </label>
            <label class="setting-row">
              <span><strong>字号</strong><small>{{ editorDraft.fontSize }}px</small></span>
              <input v-model.number="editorDraft.fontSize" type="range" min="14" max="24" step="1" @input="applyEditorStore()" />
            </label>
            <label class="setting-row">
              <span><strong>行距</strong><small>{{ editorDraft.fontLineHeight.toFixed(2) }}</small></span>
              <input v-model.number="editorDraft.fontLineHeight" type="range" min="1.4" max="2.4" step="0.05" @input="applyEditorStore()" />
            </label>
            <label class="setting-row">
              <span><strong>版心宽度</strong><small>约 {{ editorDraft.contentWidth }}%（约 {{ Math.round(editorDraft.contentWidth * 0.6) }} 字/行）</small></span>
              <input v-model.number="editorDraft.contentWidth" type="range" min="48" max="96" step="2" @input="applyEditorStore()" />
            </label>
            <label class="setting-row">
              <span><strong>正文对齐</strong><small>仅影响编辑与阅读排版</small></span>
              <select v-model="editorDraft.alignMode" @change="applyEditorStore()">
                <option value="left">左对齐</option>
                <option value="justify">两端对齐</option>
                <option value="center">居中</option>
              </select>
            </label>
            <label class="setting-row">
              <span><strong>段间空行</strong><small>每个自然段之间增加呼吸间距</small></span>
              <el-switch v-model="editorDraft.isParagraphGap" @change="applyEditorStore()" />
            </label>
          </article>

          <article class="settings-card">
            <h3>写作辅助</h3>
            <label class="setting-row">
              <span><strong>划词快捷润色条</strong><small>在正文中选中句子时，弹出「润色 / 扩写 / 讨论」轻浮条</small></span>
              <el-switch v-model="editorDraft.quickPolishToolbarEnabled" @change="applyEditorStore()" />
            </label>
            <label class="setting-row">
              <span><strong>角色名高亮</strong><small>正文中轻柔标记百科已收录的人物名</small></span>
              <el-switch v-model="editorDraft.entityHighlightEnabled" @change="applyEditorStore()" />
            </label>
            <label class="setting-row">
              <span><strong>打字提示音</strong><small>不影响正文内容</small></span>
              <select v-model="editorDraft.typingSound" @change="applyEditorStore()">
                <option value="none">静音</option>
                <option value="typewriter">老式打字机</option>
                <option value="crisp">青轴机械键</option>
                <option value="drop">茶轴机械键</option>
              </select>
            </label>
          </article>
        </template>

        <!-- 3. 写作风格与规则（作者友好开关；开发者模式展开完整技能/MCP管理） -->
        <template v-else-if="activeSection === 'skills'">
          <article class="settings-card">
            <div class="section-head compact-head">
              <div>
                <h2>写作风格与类型规则</h2>
                <p>开启后，AI 助手在帮您构思、执笔与审稿时会自动遵守对应规则（如去 AI 味、类型节奏、设定防崩）。</p>
              </div>
              <button type="button" class="text-button" :disabled="skillsLoading" @click="loadSkills">
                {{ skillsLoading ? '刷新中…' : '刷新列表' }}
              </button>
            </div>

            <div v-if="skillsLoading" class="muted-hint">正在读取写作规则…</div>
            <div v-else-if="authorSkills.length === 0" class="muted-hint">暂无可用的写作规则包。</div>
            <div v-else class="skills-toggle-list">
              <div v-for="skill in authorSkills" :key="skill.id" class="setting-row">
                <span>
                  <strong>{{ skill.name }}</strong>
                  <small>{{ skill.description || '内置写作辅助规则' }}</small>
                </span>
                <el-switch
                  :model-value="skill.enabled"
                  :loading="togglingSkillId === skill.id"
                  @change="toggleAuthorSkill(skill)"
                />
              </div>
            </div>
          </article>

          <article v-if="appConfig.developerMode" class="settings-card">
            <h3>开发者：技能源码与 MCP 外部连接管理</h3>
            <PiResourcePanel />
          </article>
        </template>

        <!-- 4. 高级与开发者选项（默认折叠隐藏所有技术工具） -->
        <template v-else-if="activeSection === 'advanced'">
          <article class="settings-card">
            <div class="section-head compact-head">
              <div>
                <h2>高级与开发者选项</h2>
                <p>普通写作完全不需要打开此项。开启后将显示底层诊断、提示词源码、分支切换与内核探察工具。</p>
              </div>
            </div>

            <label class="setting-row">
              <span>
                <strong>启用开发者模式</strong>
                <small>{{ appConfig.developerMode ? '已开启：左侧导航和写作区将展示高级调试与底层视图' : '已关闭（推荐）：界面保持纯净写作体验' }}</small>
              </span>
              <el-switch
                :model-value="appConfig.developerMode"
                @change="onToggleDeveloperMode"
              />
            </label>

            <div v-if="appConfig.developerMode" class="dev-tools-grid">
              <router-link to="/settings/prompts" class="dev-tool-card">
                <i class="fa-solid fa-scroll"></i>
                <div>
                  <strong>Prompt Studio</strong>
                  <small>查看与覆写底层角色提示词</small>
                </div>
              </router-link>
              <router-link to="/diagnostics" class="dev-tool-card">
                <i class="fa-solid fa-stethoscope"></i>
                <div>
                  <strong>系统诊断与运行日志</strong>
                  <small>检查本地数据库、Runtime 与日志事件</small>
                </div>
              </router-link>
              <router-link to="/settings/models" class="dev-tool-card">
                <i class="fa-solid fa-cube"></i>
                <div>
                  <strong>独立模型配置页</strong>
                  <small>查看完整 Profile ID 与测试明细</small>
                </div>
              </router-link>
              <button type="button" class="dev-tool-card" @click="activeSection = 'skills'">
                <i class="fa-solid fa-network-wired"></i>
                <div>
                  <strong>MCP 与 SKILL.md 源码管理</strong>
                  <small>管理外部 MCP 工具与自定义技能文件</small>
                </div>
              </button>
            </div>
          </article>
        </template>
      </section>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, reactive, ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { getLocalBackupService } from '@/storage/local-backup-service'
import { normalizeLocalWritingSettings, type LocalWritingSettings } from '@/storage'
import { useThemeStore } from '@/stores/theme'
import { useWritingEditorStore } from '@/stores/writing-editor'
import { useAppConfigStore } from '@/stores/app-config'
import { narrativeOsClient } from '@/services/narrative-os-client'
import AiModelSettingsPane from '@/views/SettingsCenter/panes/AiModelSettingsPane.vue'
import PiResourcePanel from '@/views/PiWorkbench/components/PiResourcePanel.vue'
import type { LogicalRole, ModelProfileView, NormalizedSkillResource } from '@narrative-os/studio/http'

type SettingsSection = 'models' | 'writing' | 'skills' | 'advanced'
const backupService = getLocalBackupService()
const themeStore = useThemeStore()
const editorStore = useWritingEditorStore()
const appConfig = useAppConfigStore()

const activeSection = ref<SettingsSection>('models')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const settingsDraft = ref<LocalWritingSettings>(normalizeLocalWritingSettings())
const selectedTheme = ref(themeStore.currentTheme)
const selectedSkin = ref(themeStore.currentSkin)
const editorDraft = reactive({
  fontFamily: '',
  fontSize: 16,
  fontLineHeight: 1.85,
  contentWidth: 68,
  isParagraphGap: true,
  alignMode: 'left' as 'left' | 'center' | 'justify',
  entityHighlightEnabled: true,
  quickPolishToolbarEnabled: true,
  typingSound: 'typewriter' as LocalWritingSettings['typingSound'],
  typingEffect: 'ripple' as LocalWritingSettings['typingEffect'],
  selfDestructMode: 'off' as LocalWritingSettings['selfDestructMode'],
})

const fontOptions = [
  { label: '思源宋体（推荐长篇阅读）', value: '"Noto Serif SC", "Songti SC", SimSun, serif' },
  { label: '系统黑体（清爽现代）', value: 'system-ui, -apple-system, Segoe UI, Roboto, Noto Sans, Arial, PingFang SC, Microsoft YaHei' },
  { label: '楷体（纸墨手稿感）', value: '"Kaiti SC", "KaiTi", "STKaiti", serif' },
  { label: '仿宋', value: 'FangSong, STFangsong, "Noto Serif SC", serif' },
]

// Role model routing
const roleRoutingSlots: Array<{ role: LogicalRole; label: string; desc: string }> = [
  { role: 'WRITER', label: '正文执笔与扩写润色', desc: '写章节正文、划词润色、整章顺稿时使用' },
  { role: 'CRITIC', label: '独立审稿与挑刺', desc: '建议选用推理能力强的独立模型，避免自己夸自己' },
  { role: 'ARCHITECT', label: '构思讨论与世界观设定', desc: '聊剧情、梳理设定与人物关系时使用' },
  { role: 'PLANNER', label: '大纲与细纲规划', desc: '拆解分卷目标、推演本章细纲时使用' },
  { role: 'EXTRACTOR', label: '后台记忆与百科整理', desc: '保存后自动提炼摘要与伏笔，可选用轻量低价模型' },
]

const profiles = ref<readonly ModelProfileView[]>([])
const roleOverrides = ref<Record<string, string>>({})
const roleRoutingLoading = ref(false)
const roleRoutingSaving = ref<string | null>(null)
const enabledProfiles = computed(() => profiles.value.filter((p) => p.isEnabled))

const loadRoleRouting = async () => {
  roleRoutingLoading.value = true
  try {
    const [list, overrides] = await Promise.all([
      narrativeOsClient.listProfiles().catch(() => [] as readonly ModelProfileView[]),
      narrativeOsClient.getRoleModelOverrides().catch(() => ({} as Record<string, string>)),
    ])
    profiles.value = list
    roleOverrides.value = overrides
  } finally {
    roleRoutingLoading.value = false
  }
}

const handleRoleOverrideChange = async (role: LogicalRole, profileId: string) => {
  roleRoutingSaving.value = role
  try {
    const updated = await narrativeOsClient.setRoleModelOverride(role, profileId || null)
    roleOverrides.value = updated
    ElMessage.success('已更新该写作场景的模型分配')
  } catch (err: any) {
    ElMessage.error(err?.message || '更新模型分配失败')
  } finally {
    roleRoutingSaving.value = null
  }
}

// Simplified author skills list
const authorSkills = ref<NormalizedSkillResource[]>([])
const skillsLoading = ref(false)
const togglingSkillId = ref<string | null>(null)

const loadSkills = async () => {
  skillsLoading.value = true
  try {
    const list = await narrativeOsClient.listPiSkills()
    authorSkills.value = [...list]
  } catch {
    authorSkills.value = []
  } finally {
    skillsLoading.value = false
  }
}

const toggleAuthorSkill = async (skill: NormalizedSkillResource) => {
  togglingSkillId.value = skill.id
  const nextState = !skill.enabled
  try {
    await narrativeOsClient.togglePiSkill({
      id: skill.id,
      enabled: nextState,
      scope: skill.scope,
    })
    authorSkills.value = authorSkills.value.map((s) =>
      s.id === skill.id ? { ...s, enabled: nextState } : s
    )
    ElMessage.success(`已${nextState ? '开启' : '关闭'}「${skill.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || '切换失败')
  } finally {
    togglingSkillId.value = null
  }
}

const onToggleDeveloperMode = (val: string | number | boolean) => {
  const enabled = Boolean(val)
  appConfig.setDeveloperMode(enabled)
  ElMessage.success(enabled ? '已开启开发者模式' : '已关闭开发者模式，回到极简写作界面')
}

const applyEditorStore = () => {
  editorStore.setFontFamily(editorDraft.fontFamily)
  editorStore.setFontSize(editorDraft.fontSize)
  editorStore.setFontLineHeight(editorDraft.fontLineHeight)
  editorStore.setContentWidth(editorDraft.contentWidth)
  editorStore.setIsParagraphGap(editorDraft.isParagraphGap)
  editorStore.setAlignMode(editorDraft.alignMode)
  editorStore.setEntityHighlightEnabled(editorDraft.entityHighlightEnabled)
  editorStore.setQuickPolishToolbarEnabled(editorDraft.quickPolishToolbarEnabled)
  editorStore.setTypingSound(editorDraft.typingSound)
  editorStore.setTypingEffect(editorDraft.typingEffect)
  editorStore.setSelfDestructMode(editorDraft.selfDestructMode)
}

const loadSettings = async () => {
  loading.value = true
  error.value = ''
  try {
    settingsDraft.value = normalizeLocalWritingSettings(await backupService.getSettings())
    selectedTheme.value = themeStore.currentTheme
    selectedSkin.value = themeStore.currentSkin
    Object.assign(editorDraft, {
      fontFamily: editorStore.fontFamily,
      fontSize: editorStore.fontSize,
      fontLineHeight: editorStore.fontLineHeight,
      contentWidth: editorStore.contentWidth,
      isParagraphGap: editorStore.isParagraphGap,
      alignMode: editorStore.alignMode,
      entityHighlightEnabled: editorStore.entityHighlightEnabled,
      quickPolishToolbarEnabled: editorStore.quickPolishToolbarEnabled,
      typingSound: settingsDraft.value.typingSound,
      typingEffect: settingsDraft.value.typingEffect,
      selfDestructMode: settingsDraft.value.selfDestructMode,
    })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    loading.value = false
  }
}

const saveSettings = async () => {
  saving.value = true
  error.value = ''
  try {
    if (selectedTheme.value !== themeStore.currentTheme) themeStore.switchTheme(selectedTheme.value)
    if (selectedSkin.value !== themeStore.currentSkin && selectedSkin.value !== '__custom__') themeStore.switchSkin(selectedSkin.value)
    applyEditorStore()
    const saved = await backupService.saveSettings({
      ...settingsDraft.value,
      typingSound: editorDraft.typingSound,
      typingEffect: editorDraft.typingEffect,
      selfDestructMode: editorDraft.selfDestructMode,
    })
    settingsDraft.value = normalizeLocalWritingSettings(saved)
    ElMessage.success('写作与外观设置已保存')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

const restoreWritingDefaults = () => {
  Object.assign(editorDraft, {
    fontFamily: '"Noto Serif SC", "Songti SC", SimSun, serif',
    fontSize: 16,
    fontLineHeight: 1.85,
    contentWidth: 68,
    isParagraphGap: true,
    alignMode: 'left',
    entityHighlightEnabled: true,
    quickPolishToolbarEnabled: true,
    typingSound: 'typewriter',
    typingEffect: 'ripple',
    selfDestructMode: 'off',
  })
  applyEditorStore()
}

const previewTheme = (value: string) => {
  selectedTheme.value = value
  themeStore.switchTheme(value)
}

onMounted(() => {
  void loadSettings()
  void loadRoleRouting()
  void loadSkills()
})
</script>

<style scoped lang="scss">
.general-settings-page {
  max-width: 1120px;
  margin: 0 auto;
  padding: 22px 26px 40px;
  color: var(--nos-text-primary);
}

.page-header, .section-head, .setting-row, .header-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.page-header {
  margin-bottom: 20px;
}

.page-header h1, .page-header p, .section-head h2, .section-head p, .settings-card h3 {
  margin: 0;
}

.page-header h1 {
  margin: 4px 0 6px;
  font-size: 24px;
  font-family: var(--nos-font-manuscript);
}

.page-header p, .section-head p, .setting-row small, .theme-card small, .muted-hint {
  color: var(--nos-text-secondary);
  font-size: 12px;
}

.compact-head {
  margin-bottom: 12px;
}

.eyebrow {
  color: var(--nos-accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.settings-layout {
  display: grid;
  grid-template-columns: 204px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

.settings-nav, .settings-card {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  box-shadow: var(--nos-shadow-xs);
}

.settings-nav {
  border-radius: var(--nos-radius-lg);
  padding: 8px;
  display: grid;
  gap: 3px;
  position: sticky;
  top: 16px;
}

.settings-nav button, .settings-nav a {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 0;
  border-radius: var(--nos-radius-sm);
  padding: 9px 11px;
  color: var(--nos-text-secondary);
  background: transparent;
  text-decoration: none;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  transition: all 0.14s ease;
}

.settings-nav button:hover, .settings-nav a:hover {
  color: var(--nos-text-primary);
  background: var(--nos-surface-2);
}

.settings-nav button.active {
  color: var(--nos-accent);
  background: var(--nos-accent-bg);
  font-weight: 600;
}

.nav-divider {
  height: 1px;
  background: var(--nos-border-subtle);
  margin: 6px 8px;
}

.settings-panel {
  border: 0;
  background: transparent;
  display: grid;
  gap: 14px;
}

.section-head h2 {
  font-size: 17px;
  font-weight: 700;
  margin-bottom: 4px;
}

.settings-card {
  border-radius: var(--nos-radius-lg);
  padding: 18px 20px;
}

.model-pane-card {
  padding: 18px;
}

.settings-card h3 {
  font-size: 14px;
  font-weight: 700;
  margin-bottom: 12px;
  color: var(--nos-text-primary);
}

.setting-row {
  padding: 12px 0;
  border-top: 1px solid var(--nos-border-subtle);
}

.setting-row:first-of-type {
  border-top: 0;
  padding-top: 0;
}

.setting-row > span {
  display: grid;
  gap: 3px;
}

.setting-row select, .setting-row input[type="range"] {
  max-width: 280px;
  min-width: 190px;
}

.setting-row select {
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  color: var(--nos-text-primary);
  border-radius: var(--nos-radius-sm);
  padding: 7px 10px;
  font-size: 13px;
}

.setting-row input[type="range"] {
  flex: 1;
  accent-color: var(--nos-accent);
}

.text-button {
  border: 0;
  background: transparent;
  color: var(--nos-accent);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }
}

.error-banner {
  margin-bottom: 14px;
  padding: 10px 14px;
  border: 1px solid var(--state-danger-border);
  background: var(--state-danger-surface);
  color: var(--state-danger-on);
  border-radius: var(--nos-radius-md);
  font-size: 13px;
}

.theme-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
}

.theme-card {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  border-radius: var(--nos-radius-md);
  padding: 12px;
  cursor: pointer;
  display: grid;
  gap: 8px;
  text-align: left;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;

  &:hover {
    border-color: var(--nos-border-strong);
  }

  &.active {
    border-color: var(--nos-accent);
    box-shadow: 0 0 0 2px var(--nos-accent-bg), inset 0 0 0 1px var(--nos-accent);
  }
}

.theme-swatch {
  position: relative;
  width: 100%;
  min-height: 74px;
  border-radius: var(--nos-radius-sm);
  display: grid;
  place-items: center;
  border: 1px solid var(--nos-border);
  overflow: hidden;
}

.swatch-accent-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 5px;
}

.swatch-glyph {
  font-size: 26px;
  font-weight: 700;
  font-family: var(--nos-font-manuscript);
}

.dev-tools-grid {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px dashed var(--nos-border);
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
}

.dev-tool-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--nos-radius-md);
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  text-decoration: none;
  text-align: left;
  cursor: pointer;
  font: inherit;
  transition: border-color 0.14s ease, background-color 0.14s ease;

  &:hover {
    border-color: var(--nos-accent);
    background: var(--nos-accent-bg);
  }

  i {
    font-size: 16px;
    color: var(--nos-accent);
  }

  div {
    display: grid;
    gap: 2px;
  }

  strong {
    font-size: 13px;
  }

  small {
    font-size: 11px;
    color: var(--nos-text-secondary);
  }
}

@media (max-width: 780px) {
  .general-settings-page { padding: 16px; }
  .page-header, .section-head, .setting-row { align-items: stretch; flex-direction: column; }
  .settings-layout { grid-template-columns: 1fr; }
  .settings-nav { position: static; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .nav-divider { display: none; }
  .setting-row select, .setting-row input[type="range"] { max-width: none; width: 100%; }
}
</style>
