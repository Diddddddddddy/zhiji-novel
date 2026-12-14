import { ref, computed, onMounted, onUnmounted } from 'vue'
import { usePiWorkbenchStore } from '@/stores/pi-workbench'
import type { LogicalRole } from '@narrative-os/studio/http'

export function usePiDock() {
  const store = usePiWorkbenchStore()
  const isDragging = ref(false)
  const startX = ref(0)
  const startWidth = ref(0)

  const isVisible = computed(() => store.dockVisible)
  const width = computed(() => store.dockWidth)
  const activeSession = computed(() => store.activeSession)
  const isStreaming = computed(() => store.isCurrentStreaming)

  function toggle() {
    store.toggleDock()
  }

  function open() {
    store.openDock()
  }

  function close() {
    store.closeDock()
  }

  function startResize(e: MouseEvent) {
    isDragging.value = true
    startX.value = e.clientX
    startWidth.value = store.dockWidth
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  function onMouseMove(e: MouseEvent) {
    if (!isDragging.value) return
    // Resizing from the left edge of a right-docked panel
    const deltaX = startX.value - e.clientX
    const newWidth = startWidth.value + deltaX
    store.setDockWidth(newWidth)
  }

  function onMouseUp() {
    if (!isDragging.value) return
    isDragging.value = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''

    window.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('mouseup', onMouseUp)
  }

  /**
   * Unified page-level AI shortcut helper.
   * Mandated by Section 3 of SPEC-W5-L03:
   * "Clicking an 'AI Planner' shortcut must open/focus the same Pi Dock, bind current scope,
   * select/suggest PLANNER role, and prefill a task. It must NOT use a second backend AI path."
   */
  function focusWithRole(
    role: LogicalRole,
    initialTask?: string,
    options?: { expectedBeatCard?: { chapterId: string; cardVersion: number }; autoSend?: boolean }
  ) {
    store.openDock()
    store.setCurrentRole(role)
    if (options?.expectedBeatCard) {
      store.setPendingExpectedBeatCard(options.expectedBeatCard)
    } else {
      store.setPendingExpectedBeatCard(null)
    }
    if (initialTask) {
      store.setInputDraft(initialTask, Boolean(options?.autoSend))
    }
  }

  return {
    isVisible,
    width,
    isDragging,
    activeSession,
    isStreaming,
    toggle,
    open,
    close,
    startResize,
    focusWithRole
  }
}
