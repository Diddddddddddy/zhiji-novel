<template>
  <section class="ai-model-settings" :class="{ 'page-mode': mode === 'page' }">
    <div v-if="showHead" class="pane-head">
      <h3>AI 模型配置</h3>
      <p>密钥仅加密保存在本机，不会上传到第三方服务器。</p>
    </div>

    <div class="settings-summary">
      <div>
        <span class="summary-label">当前默认模型</span>
        <strong>{{ activeProfile?.name || '未设置' }}</strong>
        <small>{{ activeProfile ? `${activeProfile.provider} · ${activeProfile.modelCode}` : '请在下方添加一个模型，并点击「设为默认」。' }}</small>
      </div>
      <button class="ink-btn ink-btn-outline" type="button" :disabled="loading" @click="refreshModels">
        <i class="fa-solid fa-rotate" :class="{ 'fa-spin': loading }"></i>
        刷新
      </button>
    </div>

    <div class="provider-grid">
      <button
        v-for="preset in providerPresets"
        :key="preset.provider"
        type="button"
        class="provider-card"
        :class="{ active: form.provider === preset.provider }"
        :aria-pressed="form.provider === preset.provider"
        @click="applyProvider(preset)"
      >
        <span class="provider-icon"><i class="fa-solid fa-server"></i></span>
        <span class="provider-info">
          <strong>{{ preset.label }}</strong>
          <small>{{ preset.description }}</small>
        </span>
      </button>
    </div>

    <div class="model-grid">
      <section class="model-card">
        <div class="card-head">
          <div>
            <h4>{{ editingId ? '编辑模型' : '添加模型' }}</h4>
            <p>支持 DeepSeek、通义千问、OpenAI 等主流接口，密钥仅保存在本机。</p>
          </div>
          <button v-if="editingId" class="ink-btn ink-btn-outline compact-btn" type="button" @click="resetForm">
            取消编辑
          </button>
        </div>

        <div class="form-grid">
          <label class="field">
            <span>服务商</span>
            <el-select v-model="form.provider" size="small" popper-class="ai-model-select-popper">
              <el-option v-for="preset in providerPresets" :key="preset.provider" :label="preset.label" :value="preset.provider" />
            </el-select>
          </label>
          <label class="field">
            <span>显示名称</span>
            <el-input v-model="form.name" size="small" maxlength="80" placeholder="我的 DeepSeek" />
          </label>
          <label class="field">
            <span>模型代码</span>
            <el-input v-model="form.modelCode" size="small" maxlength="120" placeholder="deepseek-chat" />
          </label>
          <label class="field">
            <span>最大输出 Tokens</span>
            <el-input-number v-model="form.maxOutputTokens" size="small" :min="128" :max="200000" :step="512" controls-position="right" />
          </label>
          <label class="field wide">
            <span>Base URL</span>
            <el-input v-model="form.baseUrl" size="small" maxlength="500" placeholder="https://api.example.com/v1" />
          </label>
          <label class="field wide">
            <span>API Key<small class="field-hint">本地免密服务可留空；编辑时留空表示不修改已保存密钥。</small></span>
            <el-input v-model="form.apiKey" size="small" type="password" show-password :placeholder="editingId ? '留空则不修改' : '请输入 API Key'" />
          </label>
        </div>

        <div class="form-footer">
          <div class="form-switches">
            <el-switch v-model="isEnabled" active-text="启用" inactive-text="禁用" />
            <el-switch v-model="form.bypassVpn" active-text="直连网卡（绕过代理 VPN）" />
          </div>
          <div class="form-actions">
            <button class="ink-btn ink-btn-outline" type="button" :disabled="!editingId || testingCurrent" @click="testCurrentModel">
              <i v-if="testingCurrent" class="fa-solid fa-spinner fa-spin"></i>
              <i v-else class="fa-solid fa-plug-circle-check"></i>
              测试已保存配置
            </button>
            <button class="ink-btn ink-btn-primary" type="button" :disabled="saving" @click="saveModel">
              <i v-if="saving" class="fa-solid fa-spinner fa-spin"></i>
              <i v-else class="fa-solid fa-floppy-disk"></i>
              {{ editingId ? '保存修改' : '保存模型' }}
            </button>
          </div>
        </div>
        <p v-if="!editingId" class="form-note">新配置需先保存，才能测试真实连接。</p>
      </section>

      <section class="model-card test-card">
        <div class="card-head">
          <div>
            <h4>连接测试</h4>
            <p>只有用户主动触发时才会请求模型服务。</p>
          </div>
        </div>
        <div class="test-result" :class="testResultClass">
          <strong>{{ testResultTitle }}</strong>
          <span>{{ testResultMessage }}</span>
        </div>
        <dl class="test-meta">
          <div><dt>请求地址</dt><dd :title="testResult?.url || '-'">{{ testResult?.url || '-' }}</dd></div>
          <div><dt>耗时</dt><dd>{{ testResult?.latency ? `${testResult.latency}ms` : '-' }}</dd></div>
          <div><dt>测试时间</dt><dd>{{ testResult?.testedAt ? new Date(testResult.testedAt).toLocaleString() : '未记录' }}</dd></div>
        </dl>
      </section>
    </div>

    <section class="model-card list-card">
      <div class="list-toolbar">
        <div>
          <h4>已保存的模型</h4>
          <p>共 {{ models.length }} 个配置</p>
        </div>
        <el-input v-model="keyword" size="small" clearable placeholder="搜索名称或模型代码" />
      </div>

      <div v-if="loading" class="empty-state">模型加载中...</div>
      <div v-else-if="!filteredModels.length" class="empty-state">尚未配置 AI 模型，请在上方添加</div>
      <div v-else class="model-table-wrap">
        <table class="model-table">
          <thead>
            <tr>
              <th>模型</th>
              <th v-if="appConfig.developerMode">Profile ID</th>
              <th>模型代码</th>
              <th>状态</th>
              <th>连接测试</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="model in filteredModels" :key="String(model.id)">
              <td>
                <strong class="cell-title">{{ model.name }}</strong>
                <small>{{ model.provider || 'custom' }}<span v-if="model.isDefault"> · 默认</span></small>
              </td>
              <td v-if="appConfig.developerMode" class="mono-cell" :title="String(model.id)">{{ model.id }}</td>
              <td class="mono-cell" :title="model.modelCode || ''">{{ model.modelCode || '未记录' }}</td>
              <td><span class="status-pill" :class="model.status === 1 ? 'enabled' : 'disabled'">{{ model.status === 1 ? '启用' : '禁用' }}</span></td>
              <td>
                <span class="status-pill" :class="getTestClass(model.testStatus)">{{ getTestLabel(model.testStatus) }}</span>
                <small v-if="model.lastLatency">{{ model.lastLatency }}ms</small>
              </td>
              <td>
                <div class="row-actions">
                  <button type="button" :disabled="model.isDefault === true || model.status !== 1" @click="setActiveModel(model)">
                    {{ model.isDefault ? '当前模型' : '设为当前' }}
                  </button>
                  <button type="button" :disabled="testingRowId === model.id" @click="testRowModel(model)">
                    {{ testingRowId === model.id ? '测试中' : '测试' }}
                  </button>
                  <button type="button" @click="editModel(model)">编辑</button>
                  <button type="button" @click="toggleStatus(model)">{{ model.status === 1 ? '禁用' : '启用' }}</button>
                  <button type="button" class="danger" @click="deleteModel(model)">删除</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useAppConfigStore } from '@/stores/app-config'
import { inkConfirm } from '@/utils/ink-confirm'
import { showApiError } from '@/utils/api-error'
import type { AiModelOption } from '@/types/ai-model'
import type { UserAiModelSavePayload, UserAiModelTestResult } from '@/types/user-ai-model'
import {
  deleteLocalAiModel as deleteUserAiModelApi,
  listLocalAiModels as getUserAiModelsApi,
  saveLocalAiModel as saveUserAiModelApi,
  setLocalAiModelActive as setUserAiModelActiveApi,
  setLocalAiModelStatus as setUserAiModelStatusApi,
  testSavedLocalAiModel as testSavedUserAiModelApi,
} from '@/storage/local-ai-models'

withDefaults(defineProps<{ showHead?: boolean; mode?: 'modal' | 'page' }>(), {
  showHead: true,
  mode: 'modal',
})

interface ProviderPreset {
  label: string
  provider: string
  baseUrl: string
  description: string
}

const providerPresets: ProviderPreset[] = [
  { label: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', description: 'OpenAI 官方兼容接口' },
  { label: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com', description: 'DeepSeek 官方接口' },
  { label: '通义千问', provider: 'aliyun', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', description: '阿里百炼兼容接口' },
  { label: '火山方舟', provider: 'volcengine', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', description: '豆包/方舟兼容接口' },
  { label: '智谱', provider: 'bigmodel', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', description: '智谱开放平台' },
  { label: '硅基流动', provider: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', description: '多模型聚合接口' },
  { label: 'OpenRouter', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', description: '路由聚合接口' },
  { label: 'Gemini 兼容', provider: 'gemini_openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', description: 'Google 兼容接口' },
  { label: 'Claude', provider: 'claude', baseUrl: 'https://api.anthropic.com/v1', description: 'Anthropic Claude 接口' },
  { label: 'xAI Grok', provider: 'xai', baseUrl: 'https://api.x.ai/v1', description: 'xAI Grok 接口' },
  { label: '本地部署', provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1', description: 'Ollama / LM Studio，无需 API Key' },
  { label: '自定义', provider: 'custom', baseUrl: '', description: '自定义 OpenAI 兼容接口' },
]

const appConfig = useAppConfigStore()
const DEFAULT_PRESET = providerPresets[0]!
const loading = ref(false)
const saving = ref(false)
const testingCurrent = ref(false)
const testingRowId = ref<string | number | null>(null)
const editingId = ref<string | null>(null)
const models = ref<AiModelOption[]>([])
const keyword = ref('')
const testResult = ref<UserAiModelTestResult | null>(null)

const form = reactive<UserAiModelSavePayload>({
  name: '',
  scene: 'text',
  provider: DEFAULT_PRESET.provider,
  protocol: 'openai_compatible',
  modelCode: '',
  baseUrl: DEFAULT_PRESET.baseUrl,
  apiKey: '',
  maxContext: 4096,
  maxOutputTokens: 8192,
  bypassVpn: false,
  status: 1,
  sort: 0,
})

const isEnabled = computed({
  get: () => form.status === 1,
  set: value => { form.status = value ? 1 : 0 },
})

const activeProfile = computed(() => models.value.find(model => model.isDefault) ?? null)
const filteredModels = computed(() => {
  const term = keyword.value.trim().toLowerCase()
  if (!term) return models.value
  return models.value.filter(model => `${model.name} ${model.id} ${model.modelCode || ''} ${model.provider || ''}`.toLowerCase().includes(term))
})

const testResultClass = computed(() => testingCurrent.value ? 'testing' : testResult.value?.ok ? 'success' : testResult.value ? 'error' : 'idle')
const testResultTitle = computed(() => testingCurrent.value ? '正在测试' : testResult.value?.ok ? '连接成功' : testResult.value ? '连接失败' : '等待测试')
const testResultMessage = computed(() => testingCurrent.value ? '正在请求已保存的 Runtime 配置' : testResult.value?.message || '选择已保存模型，或先保存当前配置。')

onMounted(() => { void refreshModels() })

const applyProvider = (preset: ProviderPreset) => {
  form.provider = preset.provider
  if (preset.baseUrl) form.baseUrl = preset.baseUrl
  testResult.value = null
}

const refreshModels = async () => {
  loading.value = true
  try {
    const { data } = await getUserAiModelsApi()
    models.value = [...(data || [])]
  } catch (error) {
    showApiError(error, '加载模型失败')
  } finally {
    loading.value = false
  }
}

const validateForm = () => {
  if (!form.name.trim()) return ElMessage.warning('请填写模型名称'), false
  if (!form.provider.trim()) return ElMessage.warning('请选择服务商'), false
  if (!form.modelCode.trim()) return ElMessage.warning('请填写模型代码'), false
  if (!form.baseUrl.trim()) return ElMessage.warning('请填写 Base URL'), false
  if (!Number.isInteger(Number(form.maxOutputTokens)) || Number(form.maxOutputTokens) < 128) return ElMessage.warning('最大输出 Tokens 必须为不小于 128 的整数'), false
  return true
}

const saveModel = async () => {
  if (!validateForm()) return
  saving.value = true
  try {
    const wasEditing = Boolean(editingId.value)
    await saveUserAiModelApi({
      ...form,
      id: editingId.value ?? undefined,
      name: form.name.trim(),
      provider: form.provider.trim(),
      modelCode: form.modelCode.trim(),
      baseUrl: form.baseUrl.trim(),
      apiKey: form.apiKey?.trim() || undefined,
      maxOutputTokens: Number(form.maxOutputTokens),
    })
    ElMessage.success(wasEditing ? '模型配置已更新' : '模型配置已保存')
    resetForm()
    await refreshModels()
  } catch (error) {
    showApiError(error, '保存模型失败')
  } finally {
    saving.value = false
  }
}

const testCurrentModel = async () => {
  if (!editingId.value) return ElMessage.info('请先保存模型再测试')
  testingCurrent.value = true
  try {
    const { data } = await testSavedUserAiModelApi(editingId.value)
    testResult.value = data
    data.ok ? ElMessage.success('连接成功') : ElMessage.error(data.message)
    await refreshModels()
  } catch (error) {
    showApiError(error, '连接测试失败')
  } finally {
    testingCurrent.value = false
  }
}

const testRowModel = async (model: AiModelOption) => {
  testingRowId.value = model.id
  try {
    const { data } = await testSavedUserAiModelApi(model.id)
    testResult.value = data
    data.ok ? ElMessage.success('连接成功') : ElMessage.error(data.message)
    await refreshModels()
  } catch (error) {
    showApiError(error, '连接测试失败')
  } finally {
    testingRowId.value = null
  }
}

const setActiveModel = async (model: AiModelOption) => {
  if (model.status !== 1) return ElMessage.warning('请先启用该模型')
  try {
    await setUserAiModelActiveApi(model.id)
    ElMessage.success('已设为当前模型')
    await refreshModels()
  } catch (error) {
    showApiError(error, '切换当前模型失败')
  }
}

const editModel = (model: AiModelOption) => {
  editingId.value = String(model.id)
  form.name = model.name || ''
  form.provider = model.provider || 'custom'
  form.modelCode = model.modelCode || ''
  form.baseUrl = model.baseUrl || ''
  form.apiKey = ''
  form.maxOutputTokens = Number(model.maxOutputTokens || 8192)
  form.bypassVpn = Boolean(model.bypassVpn)
  form.status = model.status === 0 ? 0 : 1
  testResult.value = null
  ElMessage.info('API Key 留空则不修改')
}

const toggleStatus = async (model: AiModelOption) => {
  try {
    await setUserAiModelStatusApi(model.id, model.status === 1 ? 0 : 1)
    ElMessage.success(model.status === 1 ? '模型已禁用' : '模型已启用')
    await refreshModels()
  } catch (error) {
    showApiError(error, '状态更新失败')
  }
}

const deleteModel = async (model: AiModelOption) => {
  try {
    await inkConfirm(`确定删除「${model.name}」吗？`, '删除模型', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
    })
  } catch { return }
  try {
    await deleteUserAiModelApi(model.id)
    ElMessage.success('模型已删除')
    if (editingId.value === String(model.id)) resetForm()
    await refreshModels()
  } catch (error) {
    showApiError(error, '删除模型失败')
  }
}

const resetForm = () => {
  editingId.value = null
  form.name = ''
  form.provider = DEFAULT_PRESET.provider
  form.modelCode = ''
  form.baseUrl = DEFAULT_PRESET.baseUrl
  form.apiKey = ''
  form.maxOutputTokens = 8192
  form.bypassVpn = false
  form.status = 1
  testResult.value = null
}

const getTestLabel = (status?: number) => status === 1 ? '已连接' : status === 2 ? '失败' : '未测试'
const getTestClass = (status?: number) => status === 1 ? 'success' : status === 2 ? 'error' : 'idle'
</script>

<style scoped lang="scss">
.ai-model-settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--nos-text-primary);
  max-width: 1160px;
  margin: 0 auto;
}

.pane-head h3, .pane-head p, .card-head h4, .card-head p, .list-toolbar h4, .list-toolbar p {
  margin: 0;
}

.pane-head p, .card-head p, .list-toolbar p, .field-hint, .form-note {
  color: var(--nos-text-secondary);
  font-size: 12px;
}

.settings-summary, .provider-card, .model-card {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-1);
  box-shadow: var(--nos-shadow-xs);
}

.settings-summary {
  padding: 16px 18px;
  border-radius: var(--nos-radius-lg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.settings-summary div {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.settings-summary .summary-label, .settings-summary small {
  color: var(--nos-text-secondary);
  font-size: 12px;
}

.settings-summary strong {
  font-size: 17px;
  font-family: var(--nos-font-manuscript);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(186px, 1fr));
  gap: 10px;
}

.provider-card {
  min-height: 68px;
  border-radius: var(--nos-radius-md);
  padding: 12px;
  display: flex;
  gap: 10px;
  align-items: center;
  text-align: left;
  color: var(--nos-text-primary);
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease, box-shadow 0.14s ease;

  &:hover:not(.active) {
    border-color: var(--nos-border-strong);
    background: var(--nos-surface-2);
  }

  &.active {
    border-color: var(--nos-accent);
    background: var(--nos-accent-bg);
    box-shadow: inset 0 0 0 1px var(--nos-accent);
  }
}

.provider-icon {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: var(--nos-radius-sm);
  background: var(--nos-surface-2);
  color: var(--nos-accent);
  flex: none;
}

.provider-info {
  min-width: 0;
  display: grid;
  gap: 2px;
}

.provider-info small {
  color: var(--nos-text-secondary);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(280px, 0.65fr);
  gap: 14px;
}

.model-card {
  border-radius: var(--nos-radius-lg);
  padding: 18px;
  min-width: 0;
}

.card-head, .form-footer, .list-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.card-head {
  margin-bottom: 14px;
}

.card-head h4, .list-toolbar h4 {
  font-size: 15px;
  font-weight: 700;
}

.card-head p {
  margin-top: 4px;
  line-height: 1.5;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.field {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.field > span {
  font-size: 12px;
  font-weight: 600;
  color: var(--nos-text-secondary);
}

.field.wide {
  grid-column: 1 / -1;
}

.field-hint {
  margin-left: 6px;
  font-weight: 400;
}

.form-footer {
  border-top: 1px solid var(--nos-border);
  margin-top: 16px;
  padding-top: 14px;
}

.form-switches, .form-actions, .row-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.form-note {
  margin: 8px 0 0;
  text-align: right;
}

.test-result {
  min-height: 76px;
  border-radius: var(--nos-radius-md);
  padding: 14px;
  display: grid;
  align-content: center;
  gap: 4px;
  background: var(--nos-surface-2);
  border: 1px solid var(--nos-border);

  span {
    color: var(--nos-text-secondary);
    font-size: 12px;
  }

  &.success {
    background: var(--state-success-surface);
    border-color: var(--state-success-border);
    color: var(--state-success-on);
  }
  &.error {
    background: var(--state-danger-surface);
    border-color: var(--state-danger-border);
    color: var(--state-danger-on);
  }
  &.testing {
    background: var(--state-warning-surface);
    border-color: var(--state-warning-border);
    color: var(--state-warning-on);
  }
}

.test-meta {
  margin: 14px 0 0;
  display: grid;
  gap: 10px;
}

.test-meta div {
  display: grid;
  gap: 3px;
}

.test-meta dt {
  color: var(--nos-text-muted);
  font-size: 11px;
  font-weight: 600;
}

.test-meta dd {
  margin: 0;
  font-size: 12px;
  font-family: var(--nos-font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.list-toolbar {
  align-items: flex-end;
  margin-bottom: 12px;
}

.list-toolbar p {
  margin-top: 4px;
}

.list-toolbar :deep(.el-input) {
  width: 260px;
  max-width: 100%;
}

.model-table-wrap {
  overflow-x: auto;
}

.model-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 820px;
}

.model-table th, .model-table td {
  padding: 11px 10px;
  border-bottom: 1px solid var(--nos-border-subtle);
  text-align: left;
  font-size: 13px;
  vertical-align: middle;
}

.model-table th {
  color: var(--nos-text-muted);
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.cell-title {
  display: block;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-table td small {
  display: block;
  color: var(--nos-text-muted);
  margin-top: 3px;
}

.mono-cell {
  font-family: var(--nos-font-mono);
  font-size: 12px;
}

.status-pill {
  display: inline-block;
  border-radius: var(--nos-radius-pill);
  padding: 2px 9px;
  background: var(--nos-surface-2);
  color: var(--nos-text-secondary);
  font-size: 11px;
  font-weight: 600;
}

.status-pill.enabled, .status-pill.success {
  color: var(--state-success-on);
  background: var(--state-success-surface);
}

.status-pill.disabled, .status-pill.error {
  color: var(--state-danger-on);
  background: var(--state-danger-surface);
}

.status-pill.idle {
  color: var(--state-warning-on);
  background: var(--state-warning-surface);
}

.row-actions button {
  border: 1px solid var(--nos-border);
  background: var(--nos-surface-2);
  color: var(--nos-text-primary);
  border-radius: var(--nos-radius-xs);
  padding: 4px 9px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.row-actions button:hover:not(:disabled) {
  border-color: var(--nos-accent);
  color: var(--nos-accent);
  background: var(--nos-accent-bg);
}

.row-actions button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.row-actions button.danger:hover {
  color: var(--state-danger-on);
  border-color: var(--state-danger-border);
  background: var(--state-danger-surface);
}

.empty-state {
  padding: 32px 12px;
  color: var(--nos-text-muted);
  text-align: center;
}

@media (max-width: 900px) {
  .model-grid { grid-template-columns: 1fr; }
  .settings-summary, .card-head, .form-footer, .list-toolbar { align-items: stretch; flex-direction: column; }
  .list-toolbar :deep(.el-input) { width: 100%; }
  .form-grid { grid-template-columns: 1fr; }
  .field.wide { grid-column: auto; }
}
</style>


