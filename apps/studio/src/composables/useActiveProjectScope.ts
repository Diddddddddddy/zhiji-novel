import { computed, reactive, watch } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { narrativeOsClient } from '@/services/narrative-os-client'

const LAST_SCOPE_KEY = 'nos-last-project-scope'

const readLastScope = (): { projectId: string; branchId: string } => {
  if (typeof window === 'undefined') return { projectId: '', branchId: 'main' }
  try {
    const raw = window.localStorage.getItem(LAST_SCOPE_KEY)
    if (!raw) return { projectId: '', branchId: 'main' }
    const parsed = JSON.parse(raw) as { projectId?: string; branchId?: string }
    return {
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : '',
      branchId: typeof parsed.branchId === 'string' && parsed.branchId ? parsed.branchId : 'main',
    }
  } catch {
    return { projectId: '', branchId: 'main' }
  }
}

const initialLast = readLastScope()
const state = reactive({
  projectId: '',
  branchId: '',
  projectTitle: '',
  lastProjectId: initialLast.projectId,
  lastBranchId: initialLast.branchId,
})

/** A route-derived UI context only; Narrative authority remains in Runtime. */
export const useActiveProjectScope = (route: RouteLocationNormalizedLoaded) => {
  const sync = async () => {
    const projectId = typeof route.params.projectId === 'string' ? route.params.projectId : ''
    const branchId = typeof route.params.branchId === 'string' ? route.params.branchId : ''
    state.projectId = projectId; state.branchId = branchId; state.projectTitle = ''
    if (!projectId) return
    state.lastProjectId = projectId
    state.lastBranchId = branchId || 'main'
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(LAST_SCOPE_KEY, JSON.stringify({ projectId, branchId: state.lastBranchId }))
      }
    } catch { /* ignore storage errors */ }
    try { state.projectTitle = (await narrativeOsClient.getProjectSummary(projectId))?.metadata.displayTitle ?? '' } catch { /* Runtime status renders the failure */ }
  }
  watch(() => [route.params.projectId, route.params.branchId], () => { void sync() }, { immediate: true })
  return {
    state,
    hasActiveProject: computed(() => Boolean(state.projectId && state.branchId)),
    effectiveProjectId: computed(() => state.projectId || state.lastProjectId),
    effectiveBranchId: computed(() => state.branchId || state.lastBranchId || 'main'),
  }
}
