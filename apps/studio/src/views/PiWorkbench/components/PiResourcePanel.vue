<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { narrativeOsClient } from '@/services/narrative-os-client'
import type {
  NormalizedSkillResource,
  NormalizedResource,
  McpServerConfig,
  ResourceScope
} from '@narrative-os/studio/http'
import PiSkillEditor from './PiSkillEditor.vue'

const props = defineProps<{
  projectId?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select-skill', skillName: string): void
}>()

const activeTab = ref<'skills' | 'extensions' | 'mcp' | 'commands'>('skills')
const loading = ref(false)

// Skills state
const skills = ref<NormalizedSkillResource[]>([])
const skillSearch = ref('')
const scopeFilter = ref<'all' | 'bundled' | 'global' | 'project'>('all')
const editingSkill = ref<{ id: string | null; scope: ResourceScope | 'bundled' } | null>(null)

// Extensions state
const extensions = ref<NormalizedResource[]>([])

// MCP state
const mcpServers = ref<McpServerConfig[]>([])
const showMcpDialog = ref(false)
const mcpForm = ref<McpServerConfig>({
  id: '',
  name: '',
  transport: 'stdio',
  command: '',
  args: [],
  url: '',
  enabled: true,
  scope: 'global'
})
const mcpArgsInput = ref('')
const mcpApprovedReadToolsInput = ref('')

// Commands state
const commands = ref<any[]>([])

const loadAll = async () => {
  loading.value = true
  try {
    const [allSkills, allExts, allMcp, allCmds] = await Promise.all([
      narrativeOsClient.listPiSkills({ projectId: props.projectId }),
      narrativeOsClient.listPiResources(),
      narrativeOsClient.listMcpServers(),
      narrativeOsClient.listCommands()
    ])
    skills.value = [...allSkills]
    extensions.value = allExts.filter((r: any) => r.kind === 'extension')
    mcpServers.value = [...allMcp]
    commands.value = [...allCmds]
  } catch (err: any) {
    ElMessage.error(err?.message || '读取资源列表失败')
  } finally {
    loading.value = false
  }
}

onMounted(loadAll)

const filteredSkills = computed(() => {
  return skills.value.filter((s) => {
    if (scopeFilter.value !== 'all') {
      if (scopeFilter.value === 'bundled' && s.source !== 'bundled') return false
      if (scopeFilter.value === 'global' && s.source !== 'global') return false
      if (scopeFilter.value === 'project' && s.source !== 'project') return false
    }
    if (skillSearch.value.trim()) {
      const q = skillSearch.value.toLowerCase()
      return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)
    }
    return true
  })
})

const handleToggleSkill = async (skill: NormalizedSkillResource) => {
  try {
    const nextState = !skill.enabled
    await narrativeOsClient.togglePiSkill({
      id: skill.id,
      enabled: nextState,
      scope: skill.scope,
      projectId: props.projectId
    })
    skills.value = skills.value.map((s) =>
      s.id === skill.id
        ? { ...s, enabled: nextState, loadState: nextState ? 'loaded' : 'disabled' }
        : s
    )
    ElMessage.success(`技能 [${skill.name}] 已${nextState ? '启用' : '禁用'}`)
  } catch (err: any) {
    ElMessage.error(err?.message || '操作失败')
  }
}

const handleDeleteSkill = async (skill: NormalizedSkillResource) => {
  try {
    await ElMessageBox.confirm(`确定要删除技能 [${skill.name}] 吗？此操作无法撤销。`, '确认删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning'
    })
    await narrativeOsClient.deletePiSkill({
      id: skill.id,
      scope: skill.scope,
      projectId: props.projectId
    })
    ElMessage.success(`技能 [${skill.name}] 已删除`)
    await loadAll()
  } catch {
    // cancelled or error
  }
}

const handleReload = async () => {
  loading.value = true
  try {
    await narrativeOsClient.reloadPiResources()
    await loadAll()
    ElMessage.success('已重新读取全部资源与技能')
  } catch (err: any) {
    ElMessage.error(err?.message || '重新读取失败')
  } finally {
    loading.value = false
  }
}

// MCP Actions
const handleOpenAddMcp = () => {
  mcpForm.value = {
    id: `mcp-${Date.now()}`,
    name: '',
    transport: 'stdio',
    command: '',
    args: [],
    url: '',
    enabled: true,
    scope: props.projectId ? 'project' : 'global',
    projectId: props.projectId
  }
  mcpArgsInput.value = ''
  mcpApprovedReadToolsInput.value = ''
  showMcpDialog.value = true
}

const handleEditMcp = (server: McpServerConfig) => {
  mcpForm.value = { ...server }
  mcpArgsInput.value = (server.args || []).join(' ')
  mcpApprovedReadToolsInput.value = (server.approvedReadTools || []).join(', ')
  showMcpDialog.value = true
}

const handleSaveMcp = async () => {
  if (!mcpForm.value.name.trim()) {
    ElMessage.warning('请输入 MCP 服务名称')
    return
  }
  const args = mcpArgsInput.value.trim() ? mcpArgsInput.value.trim().split(/\s+/) : []
  try {
    await narrativeOsClient.saveMcpServer({
      ...mcpForm.value,
      args,
      approvedReadTools: mcpApprovedReadToolsInput.value.split(',').map(name => name.trim()).filter(Boolean)
    })
    ElMessage.success('MCP 服务已保存')
    showMcpDialog.value = false
    await loadAll()
  } catch (err: any) {
    ElMessage.error(err?.message || '保存 MCP 服务失败')
  }
}

const handleToggleMcp = async (server: McpServerConfig) => {
  try {
    const nextState = !server.enabled
    await narrativeOsClient.toggleMcpServer(server.id, nextState)
    mcpServers.value = mcpServers.value.map((s) =>
      s.id === server.id ? { ...s, enabled: nextState } : s
    )
    ElMessage.success(`MCP 服务 [${server.name}] 已${nextState ? '启用' : '禁用'}`)
  } catch (err: any) {
    ElMessage.error(err?.message || '操作失败')
  }
}

const handleDeleteMcp = async (server: McpServerConfig) => {
  try {
    await ElMessageBox.confirm(`确定要移除 MCP 服务 [${server.name}] 吗？`, '确认移除', {
      confirmButtonText: '移除',
      cancelButtonText: '取消',
      type: 'warning'
    })
    await narrativeOsClient.deleteMcpServer(server.id)
    ElMessage.success('MCP 服务已移除')
    await loadAll()
  } catch {
    // cancelled
  }
}

const handleTestMcp = async (server: McpServerConfig) => {
  try {
    const res = await narrativeOsClient.testMcpServer(server.id)
    if (res.success) {
      ElMessage.success(`${res.message}；可审核只读工具：${res.readToolNames?.join(', ') || '无'}`)
      await loadAll()
    } else {
      ElMessage.error(res.message || '连接测试未通过')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '连接测试异常')
  }
}
</script>

<template>
  <div class="pi-resource-panel">
    <!-- 头部导航与操作 -->
    <div class="panel-header">
      <div class="header-title">
        <i class="fa-solid fa-puzzle-piece icon"></i>
        <h2>Pi 原生生态与连接管理</h2>
        <span class="subtitle">统一管理小说技能、扩展插件与 MCP 外部服务</span>
      </div>

      <div class="header-actions">
        <button type="button" class="action-btn" title="重新扫描并加载" @click="handleReload">
          <i class="fa-solid fa-arrows-rotate"></i>
          <span>重载</span>
        </button>
        <button type="button" class="action-btn close-btn" @click="emit('close')">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>

    <!-- 选项卡切换 -->
    <div class="panel-tabs">
      <button
        type="button"
        class="tab-item"
        :class="{ active: activeTab === 'skills' }"
        @click="activeTab = 'skills'"
      >
        <i class="fa-solid fa-wand-magic-sparkles"></i>
        <span>小说技能 ({{ skills.length }})</span>
      </button>
      <button
        type="button"
        class="tab-item"
        :class="{ active: activeTab === 'extensions' }"
        @click="activeTab = 'extensions'"
      >
        <i class="fa-solid fa-plug"></i>
        <span>扩展插件 ({{ extensions.length }})</span>
      </button>
      <button
        type="button"
        class="tab-item"
        :class="{ active: activeTab === 'mcp' }"
        @click="activeTab = 'mcp'"
      >
        <i class="fa-solid fa-network-wired"></i>
        <span>MCP 外部连接 ({{ mcpServers.length }})</span>
      </button>
      <button
        type="button"
        class="tab-item"
        :class="{ active: activeTab === 'commands' }"
        @click="activeTab = 'commands'"
      >
        <i class="fa-solid fa-terminal"></i>
        <span>原生命令 ({{ commands.length }})</span>
      </button>
    </div>

    <!-- 主面板内容区 -->
    <div v-loading="loading" class="panel-content">
      <!-- 技能标签页 -->
      <section v-if="activeTab === 'skills'" class="skills-tab">
        <div class="toolbar">
          <div class="search-box">
            <i class="fa-solid fa-magnifying-glass"></i>
            <input
              v-model="skillSearch"
              type="text"
              placeholder="搜索技能名称或描述..."
            />
          </div>

          <div class="filters">
            <select v-model="scopeFilter" class="select-scope">
              <option value="all">全部来源</option>
              <option value="bundled">内置官方</option>
              <option value="global">全局通用</option>
              <option value="project">本作专属</option>
            </select>

            <button
              type="button"
              class="ink-btn ink-btn-primary"
              @click="editingSkill = { id: null, scope: props.projectId ? 'project' : 'global' }"
            >
              <i class="fa-solid fa-plus"></i> 新建技能
            </button>
          </div>
        </div>

        <div class="skills-grid">
          <article
            v-for="skill in filteredSkills"
            :key="skill.id"
            class="skill-card"
            :class="{ disabled: !skill.enabled, error: skill.loadState === 'error' }"
          >
            <div class="card-top">
              <div class="skill-name-row">
                <span class="skill-name">{{ skill.name }}</span>
                <span class="badge" :class="skill.source">
                  {{ skill.source === 'bundled' ? '内置' : (skill.source === 'project' ? '本作' : '全局') }}
                </span>
                <span v-if="skill.version" class="version-tag">v{{ skill.version }}</span>
              </div>

              <div class="switch-col">
                <el-switch
                  :model-value="skill.enabled"
                  size="small"
                  @change="() => handleToggleSkill(skill)"
                />
              </div>
            </div>

            <p class="skill-desc">{{ skill.description }}</p>

            <div v-if="skill.diagnostics && skill.diagnostics.length > 0" class="diagnostic-tag">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <span>{{ skill.diagnostics[0] }}</span>
            </div>

            <div class="card-footer">
              <div class="footer-left">
                <button
                  type="button"
                  class="btn-text"
                  @click="editingSkill = { id: skill.id, scope: skill.scope }"
                >
                  <i class="fa-solid fa-pen-to-square"></i>
                  {{ skill.isReadOnly ? '查看详情' : '编辑' }}
                </button>
                <button
                  v-if="skill.isReadOnly"
                  type="button"
                  class="btn-text"
                  @click="editingSkill = { id: skill.id, scope: 'bundled' }"
                >
                  <i class="fa-solid fa-copy"></i> 复制为自定义
                </button>
                <button
                  v-if="!skill.isReadOnly"
                  type="button"
                  class="btn-text danger"
                  @click="handleDeleteSkill(skill)"
                >
                  <i class="fa-solid fa-trash-can"></i> 删除
                </button>
              </div>

              <button
                type="button"
                class="btn-invoke"
                title="在当前对话中调用此技能"
                @click="emit('select-skill', skill.name)"
              >
                <span>/skill:{{ skill.name }}</span>
              </button>
            </div>
          </article>
        </div>
      </section>

      <!-- 扩展插件标签页 -->
      <section v-else-if="activeTab === 'extensions'" class="extensions-tab">
        <div class="tab-note">
          <i class="fa-solid fa-info-circle"></i>
          <span>扩展插件运行于受控运行时中，只允许经官方适配的扩展访问故事提案边界，严禁暴露底层数据库或内核可变对象。</span>
        </div>

        <div class="resource-table-wrapper">
          <table class="resource-table">
            <thead>
              <tr>
                <th>插件名称</th>
                <th>来源</th>
                <th>版本</th>
                <th>状态</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ext in extensions" :key="ext.id">
                <td>
                  <strong>{{ ext.name }}</strong>
                </td>
                <td>
                  <span class="badge" :class="ext.source">{{ ext.source }}</span>
                </td>
                <td>{{ ext.version }}</td>
                <td>
                  <span class="status-indicator-dot online"></span> 已就绪
                </td>
                <td>{{ ext.description }}</td>
              </tr>
              <tr v-if="extensions.length === 0">
                <td colspan="5" class="empty-cell">未发现外部加载的插件</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- MCP 标签页 -->
      <section v-else-if="activeTab === 'mcp'" class="mcp-tab">
        <div class="tab-toolbar">
          <div class="tab-note">
            <i class="fa-solid fa-shield-halved"></i>
            <span>模型上下文协议 (MCP)：连接外部本地工具或远程知识服务。MCP 工具输出仅作为参考资料，不直接写入 Canon。</span>
          </div>
          <button type="button" class="ink-btn ink-btn-primary" @click="handleOpenAddMcp">
            <i class="fa-solid fa-plus"></i> 添加 MCP 连接
          </button>
        </div>

        <div class="mcp-grid">
          <article v-for="srv in mcpServers" :key="srv.id" class="mcp-card">
            <div class="card-top">
              <div>
                <h4 class="mcp-name">{{ srv.name }}</h4>
                <span class="transport-tag">{{ srv.transport.toUpperCase() }}</span>
              </div>
              <el-switch :model-value="srv.enabled" size="small" @change="() => handleToggleMcp(srv)" />
            </div>

            <p class="mcp-endpoint">
              <code>{{ srv.transport === 'http' ? srv.url : `${srv.command} ${(srv.args || []).join(' ')}` }}</code>
            </p>
            <p class="mcp-endpoint">授权给研究任务的只读工具：{{ srv.approvedReadTools?.join(', ') || '无' }}</p>
            <p class="mcp-endpoint">已发现的只读工具：{{ srv.discoveredReadTools?.join(', ') || '请先测试连接' }}</p>

            <div class="card-actions">
              <button type="button" class="ink-btn ink-btn-outline btn-sm" @click="handleTestMcp(srv)">
                <i class="fa-solid fa-bolt"></i> 测试连接
              </button>
              <button type="button" class="ink-btn ink-btn-outline btn-sm" @click="handleEditMcp(srv)">
                <i class="fa-solid fa-pen"></i> 编辑
              </button>
              <button type="button" class="ink-btn ink-btn-outline btn-sm danger" @click="handleDeleteMcp(srv)">
                <i class="fa-solid fa-trash"></i> 移除
              </button>
            </div>
          </article>

          <div v-if="mcpServers.length === 0" class="empty-mcp-box">
            <i class="fa-solid fa-network-wired"></i>
            <p>暂未配置 MCP 外部服务，点击右上角“添加 MCP 连接”以接入外部工具。</p>
          </div>
        </div>
      </section>

      <!-- 原生命令标签页 -->
      <section v-else-if="activeTab === 'commands'" class="commands-tab">
        <div class="resource-table-wrapper">
          <table class="resource-table">
            <thead>
              <tr>
                <th>命令名称</th>
                <th>类别</th>
                <th>中文说明与用途</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="cmd in commands" :key="cmd.name">
                <td>
                  <code>/{{ cmd.name }}</code>
                </td>
                <td>
                  <span class="badge bundled">官方命令</span>
                </td>
                <td>{{ cmd.description }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <!-- Skill 编辑器弹窗模态框 -->
    <el-dialog
      :model-value="!!editingSkill"
      :show-close="false"
      width="780px"
      append-to-body
      destroy-on-close
      class="skill-modal"
      @update:model-value="(val: boolean) => { if (!val) editingSkill = null }"
    >
      <PiSkillEditor
        v-if="editingSkill"
        :skill-id="editingSkill.id"
        :skill-scope="editingSkill.scope"
        :project-id="props.projectId"
        @close="editingSkill = null"
        @saved="loadAll"
      />
    </el-dialog>

    <!-- MCP 添加/编辑弹窗 -->
    <el-dialog
      v-model="showMcpDialog"
      title="配置 MCP 外部服务"
      width="560px"
      append-to-body
      destroy-on-close
    >
      <div class="mcp-form">
        <div class="form-item">
          <label>服务名称 <span class="required">*</span></label>
          <input v-model="mcpForm.name" type="text" placeholder="例如: Local Memory Search" class="form-input" />
        </div>

        <div class="form-item">
          <label>通信模式 (Transport)</label>
          <select v-model="mcpForm.transport" class="form-select">
            <option value="stdio">本地进程标准输入输出 (stdio)</option>
            <option value="http">远程 HTTP / SSE 服务</option>
          </select>
        </div>

        <template v-if="mcpForm.transport === 'stdio'">
          <div class="form-item">
            <label>执行命令 (Command) <span class="required">*</span></label>
            <input v-model="mcpForm.command" type="text" placeholder="例如: npx, python, uvx" class="form-input" />
          </div>
          <div class="form-item">
            <label>运行参数 (Arguments，空格分隔)</label>
            <input v-model="mcpArgsInput" type="text" placeholder="-y @modelcontextprotocol/server-memory" class="form-input" />
          </div>
        </template>

        <template v-else>
          <div class="form-item">
            <label>服务端点 (URL) <span class="required">*</span></label>
            <input v-model="mcpForm.url" type="text" placeholder="http://127.0.0.1:8000/sse" class="form-input" />
          </div>
        </template>
        <div class="form-item">
          <label>允许研究任务调用的只读工具名（逗号分隔）</label>
          <input v-model="mcpApprovedReadToolsInput" type="text" placeholder="先测试连接并确认工具名，再明确填写" class="form-input" />
        </div>
      </div>

      <template #footer>
        <button type="button" class="ink-btn ink-btn-ghost" @click="showMcpDialog = false">取消</button>
        <button type="button" class="ink-btn ink-btn-primary" @click="handleSaveMcp">保存</button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.pi-resource-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background-color: var(--nos-surface-1, #ffffff);
  color: var(--nos-text-primary, #172033);
  overflow: hidden;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid var(--nos-border, #e3e8ef);
  background-color: var(--nos-surface-2, #f8fafc);

  .header-title {
    display: flex;
    align-items: center;
    gap: 10px;

    .icon {
      font-size: 18px;
      color: var(--nos-accent, #2563eb);
    }

    h2 {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
    }

    .subtitle {
      font-size: 12px;
      color: var(--nos-text-secondary, #566176);
      margin-left: 8px;
    }
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;

    .action-btn {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 5px 10px;
      border: 1px solid var(--nos-border, #e3e8ef);
      background-color: var(--nos-surface-1, #ffffff);
      border-radius: var(--nos-radius-sm, 4px);
      cursor: pointer;
      font-size: 12px;
      color: var(--nos-text-secondary, #566176);

      &:hover {
        border-color: var(--nos-accent, #2563eb);
        color: var(--nos-accent, #2563eb);
      }
    }

    .close-btn {
      border: none;
      background: transparent;
      font-size: 16px;
    }
  }
}

.panel-tabs {
  display: flex;
  background-color: var(--nos-surface-2, #f8fafc);
  border-bottom: 1px solid var(--nos-border, #e3e8ef);
  padding: 0 16px;

  .tab-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    border: none;
    background: transparent;
    font-size: 13px;
    color: var(--nos-text-secondary, #566176);
    cursor: pointer;
    border-bottom: 2px solid transparent;

    &.active {
      color: var(--nos-accent, #2563eb);
      font-weight: 600;
      border-bottom-color: var(--nos-accent, #2563eb);
    }
  }
}

.panel-content {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
  gap: 12px;

  .search-box {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    height: 32px;
    border: 1px solid var(--nos-border, #e3e8ef);
    border-radius: var(--nos-radius-sm, 4px);
    background-color: var(--nos-surface-0, #f8fafc);
    flex: 1;
    max-width: 320px;

    input {
      border: none;
      background: transparent;
      outline: none;
      width: 100%;
      font-size: 13px;
    }
  }

  .filters {
    display: flex;
    align-items: center;
    gap: 8px;

    .select-scope {
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--nos-border, #e3e8ef);
      border-radius: var(--nos-radius-sm, 4px);
      background-color: var(--nos-surface-1, #ffffff);
      font-size: 13px;
    }
  }
}

.skills-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
}

.skill-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--nos-border, #e3e8ef);
  border-radius: var(--nos-radius-md, 6px);
  padding: 14px;
  background-color: var(--nos-surface-1, #ffffff);
  transition: all 0.2s ease;

  &.disabled {
    opacity: 0.6;
    background-color: var(--nos-surface-0, #f8fafc);
  }

  &.error {
    border-color: #fca5a5;
  }

  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;

    .skill-name-row {
      display: flex;
      align-items: center;
      gap: 8px;

      .skill-name {
        font-weight: 600;
        font-size: 14px;
      }
    }
  }

  .skill-desc {
    font-size: 12px;
    color: var(--nos-text-secondary, #566176);
    margin: 0 0 12px 0;
    line-height: 1.4;
    flex: 1;
  }

  .diagnostic-tag {
    font-size: 11px;
    color: #b91c1c;
    background-color: #fee2e2;
    padding: 4px 8px;
    border-radius: 4px;
    margin-bottom: 8px;
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-top: 1px solid var(--nos-border, #e3e8ef);
    padding-top: 10px;
    margin-top: auto;

    .footer-left {
      display: flex;
      gap: 10px;
    }

    .btn-text {
      border: none;
      background: transparent;
      font-size: 12px;
      color: var(--nos-accent, #2563eb);
      cursor: pointer;
      padding: 0;

      &.danger {
        color: #ef4444;
      }
    }

    .btn-invoke {
      border: 1px solid var(--nos-border, #e3e8ef);
      background-color: var(--nos-surface-0, #f8fafc);
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 11px;
      font-family: var(--nos-font-mono, monospace);
      cursor: pointer;
      color: var(--nos-text-secondary, #566176);

      &:hover {
        background-color: var(--nos-accent, #2563eb);
        color: #ffffff;
        border-color: var(--nos-accent, #2563eb);
      }
    }
  }
}

.badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  font-weight: 500;

  &.bundled {
    background-color: #e0e7ff;
    color: #3730a3;
  }

  &.global {
    background-color: #ecfdf5;
    color: #065f46;
  }

  &.project {
    background-color: #fef3c7;
    color: #92400e;
  }
}

.version-tag {
  font-size: 11px;
  color: var(--nos-text-muted, #8993a5);
}

.tab-note {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--nos-text-secondary, #566176);
  padding: 8px 12px;
  background-color: var(--nos-surface-0, #f8fafc);
  border-radius: 4px;
  margin-bottom: 14px;
}

.tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
  gap: 12px;

  .tab-note {
    margin-bottom: 0;
    flex: 1;
  }
}

.resource-table-wrapper {
  border: 1px solid var(--nos-border, #e3e8ef);
  border-radius: var(--nos-radius-md, 6px);
  overflow: hidden;
}

.resource-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;

  th, td {
    padding: 10px 14px;
    text-align: left;
    border-bottom: 1px solid var(--nos-border, #e3e8ef);
  }

  th {
    background-color: var(--nos-surface-2, #f8fafc);
    color: var(--nos-text-secondary, #566176);
    font-weight: 600;
  }

  .empty-cell {
    text-align: center;
    color: var(--nos-text-muted, #8993a5);
    padding: 24px;
  }
}

.status-indicator-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 4px;

  &.online {
    background-color: #10b981;
  }
}

.mcp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
}

.mcp-card {
  border: 1px solid var(--nos-border, #e3e8ef);
  border-radius: var(--nos-radius-md, 6px);
  padding: 14px;
  background-color: var(--nos-surface-1, #ffffff);

  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;

    .mcp-name {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }

    .transport-tag {
      font-size: 10px;
      background-color: #f1f5f9;
      padding: 1px 4px;
      border-radius: 3px;
      color: #64748b;
    }
  }

  .mcp-endpoint {
    margin: 8px 0 14px 0;
    font-size: 12px;
    color: var(--nos-text-secondary, #566176);
    word-break: break-all;
  }

  .card-actions {
    display: flex;
    gap: 8px;
    border-top: 1px solid var(--nos-border, #e3e8ef);
    padding-top: 10px;
  }
}

.btn-sm {
  height: 26px;
  padding: 0 8px;
  font-size: 11px;

  &.danger {
    color: #ef4444;
  }
}

.empty-mcp-box {
  grid-column: 1 / -1;
  text-align: center;
  padding: 36px;
  color: var(--nos-text-muted, #8993a5);

  i {
    font-size: 32px;
    margin-bottom: 12px;
  }
}

.mcp-form {
  display: flex;
  flex-direction: column;
  gap: 12px;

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
      font-size: 13px;
    }
  }
}
</style>
