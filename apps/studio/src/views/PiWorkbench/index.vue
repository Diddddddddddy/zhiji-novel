<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import { useAppConfigStore } from '@/stores/app-config'
import { usePiDock } from '@/composables/usePiDock'
import PiSessionTabs from './PiSessionTabs.vue'
import PiTranscript from './PiTranscript.vue'
import PiInputBar from './PiInputBar.vue'
import PiResourcePanel from './components/PiResourcePanel.vue'

const route = useRoute()
const store = usePiWorkbenchStore()
const appConfig = useAppConfigStore()
const { isVisible, width, isDragging, startResize, close } = usePiDock()
const showResourcePanel = ref(false)

const projectId = computed(() => String(route.params.projectId ?? ''))
const branchId = computed(() => String(route.params.branchId ?? 'main'))

let syncGeneration = 0
let narrowViewport: MediaQueryList | null = null
const collapseForNarrowViewport = () => {
  if (narrowViewport?.matches) store.closeDock()
}
const syncSessions = async () => {
  const currentGen = ++syncGeneration
  const p = projectId.value || undefined
  const b = branchId.value || undefined
  await store.loadSessions(p, b)
  if (currentGen !== syncGeneration) return
  if (store.sessions.length === 0) {
    await store.createSession({
      projectId: projectId.value || null,
      branchId: branchId.value || null,
      title: '主创作会话',
      defaultRole: 'ARCHITECT'
    })
  }
}

onMounted(() => {
  void syncSessions()
  narrowViewport = window.matchMedia('(max-width: 900px)')
  narrowViewport.addEventListener('change', collapseForNarrowViewport)
  collapseForNarrowViewport()
})
onBeforeUnmount(() => {
  narrowViewport?.removeEventListener('change', collapseForNarrowViewport)
  void store.releaseWriterLease()
})

watch([projectId, branchId], async ([newP, newB], [oldP, oldB]) => {
  if (newP !== oldP || newB !== oldB) {
    await syncSessions()
  }
})

const handleReloadResources = async () => {
  await store.loadCommands()
}

const handleSelectSkill = (skillName: string) => {
  showResourcePanel.value = false
  store.selectSkill(skillName)
  ElMessage.info(`已选定技能 ${skillName}，下一条消息将使用它`)
}
</script>

<template>
  <aside
    class="nos-pi-dock"
    :class="{ collapsed: !isVisible }"
    :style="{ width: isVisible ? `${width}px` : '0px' }"
  >
    <!-- 左侧可拖拽调整宽度的边框把手 -->
    <div
      v-if="isVisible"
      class="nos-dock-resizer"
      :class="{ dragging: isDragging }"
      @mousedown="startResize"
    ></div>

    <div v-if="isVisible" class="dock-container">
      <!-- 顶部控制条: 多会话 Tabs + 工具操作 -->
      <div class="dock-header">
        <PiSessionTabs />
        <div class="dock-header-actions">
          <button
            v-if="appConfig.developerMode"
            type="button"
            class="action-btn"
            title="开发者：技能与 MCP 连接管理"
            @click="showResourcePanel = true"
          >
            <i class="fa-solid fa-puzzle-piece"></i>
          </button>
          <button
            v-if="appConfig.developerMode"
            type="button"
            class="action-btn"
            title="重新加载扩展与技能"
            @click="handleReloadResources"
          >
            <i class="fa-solid fa-arrows-rotate"></i>
          </button>
          <button
            type="button"
            class="action-btn"
            title="收起 AI 助手"
            @click="close"
          >
            <i class="fa-solid fa-chevron-right"></i>
          </button>
        </div>
      </div>

      <!-- 实时流式对话与工具调用区 -->
      <PiTranscript />

      <!-- 底部输入与命令执行条 -->
      <PiInputBar />
    </div>

    <!-- 技能与连接管理弹窗 -->
    <el-dialog
      v-model="showResourcePanel"
      width="860px"
      append-to-body
      destroy-on-close
      class="resource-panel-dialog"
    >
      <PiResourcePanel
        :project-id="projectId"
        @close="showResourcePanel = false"
        @select-skill="handleSelectSkill"
      />
    </el-dialog>
  </aside>
</template>

<style scoped lang="scss">
.dock-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  overflow: hidden;
  background-color: var(--nos-surface-1);
}

.dock-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--nos-border);
  background-color: var(--nos-surface-2);

  :deep(.pi-session-tabs) {
    flex: 1;
    border-bottom: none;
  }
}

.dock-header-actions {
  display: flex;
  align-items: center;
  padding: 0 var(--nos-space-2);
  gap: 2px;
}

.action-btn {
  background: transparent;
  border: none;
  color: var(--nos-text-muted);
  cursor: pointer;
  width: 26px;
  height: 26px;
  border-radius: var(--nos-radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  transition: all 0.15s ease;

  &:hover {
    background-color: var(--nos-surface-3);
    color: var(--nos-text-primary);
  }
}
</style>
