import {
  HttpStudioTransport,
  type PiSessionRecord,
  type PiSessionHistoryEntry,
  type PiStreamEvent,
  type PiSessionTurnResult,
  type LogicalRole,
  type NarrativeTaskMode,
  type PiIntentPreview
} from '@narrative-os/studio/http'
import { getRuntimeTransport } from '@/services/narrative-os-client'

export class PiWorkbenchClient {
  #transport: HttpStudioTransport | null
  readonly #clientId: string

  constructor(transport?: HttpStudioTransport) {
    this.#transport = transport ?? null
    // A writer lease belongs to this tab, not to one JavaScript document load.
    // Keep the identity across HMR/reload while separate tabs remain distinct.
    let storage: Storage | null = null
    try { storage = typeof window !== 'undefined' ? window.sessionStorage : null } catch { /* storage may be disabled */ }
    let stored: string | null = null
    try { stored = storage?.getItem('narrative_pi_client_id') ?? null } catch { /* storage may be disabled */ }
    this.#clientId = stored && /^studio-[a-z0-9]+$/.test(stored)
      ? stored
      : `studio-${Math.random().toString(36).slice(2, 12)}`
    try { storage?.setItem('narrative_pi_client_id', this.#clientId) } catch { /* session remains usable until reload */ }
  }

  setTransport(transport: HttpStudioTransport) {
    this.#transport = transport
  }

  get transport(): HttpStudioTransport {
    return this.#transport ?? getRuntimeTransport()
  }

  get clientId(): string {
    return this.#clientId
  }

  createSession(input: {
    projectId?: string | null
    branchId?: string | null
    title?: string
    defaultRole?: LogicalRole
    modelProfileId?: string | null
  }): Promise<PiSessionRecord> {
    return this.transport.sendCommand<PiSessionRecord>({
      command: 'PI_SESSION_CREATE',
      projectId: input.projectId,
      branchId: input.branchId,
      title: input.title,
      defaultRole: input.defaultRole,
      modelProfileId: input.modelProfileId
    })
  }

  listSessions(filter?: { projectId?: string; branchId?: string }): Promise<readonly PiSessionRecord[]> {
    return this.transport.sendQuery<readonly PiSessionRecord[]>({
      query: 'PI_SESSION_LIST',
      projectId: filter?.projectId,
      branchId: filter?.branchId
    })
  }

  getSession(sessionId: string): Promise<PiSessionRecord | null> {
    return this.transport.sendQuery<PiSessionRecord | null>({
      query: 'PI_SESSION_GET',
      sessionId
    })
  }

  getHistory(sessionId: string): Promise<readonly PiSessionHistoryEntry[]> {
    return this.transport.sendQuery<readonly PiSessionHistoryEntry[]>({
      query: 'PI_SESSION_HISTORY',
      sessionId
    })
  }

  previewIntent(text: string, projectId?: string): Promise<PiIntentPreview> {
    return this.transport.sendQuery<PiIntentPreview>({ query: 'PI_INTENT_PREVIEW', text, projectId })
  }

  sendTurn(input: {
    sessionId: string
    text: string
    role?: LogicalRole
    workingContextSnapshotId?: string
    contextChapterId?: string
    intent?: 'DISCUSSION' | 'BOUND_TASK'
    taskMode?: NarrativeTaskMode
    resumeTaskId?: string
    attachmentIds?: readonly string[]
    selectedSkillId?: string | null
    includeDraftOverlay?: boolean
    pinnedWikiIds?: readonly string[]
    pinnedThreadIds?: readonly string[]
    expectedBeatCard?: { readonly chapterId: string; readonly cardVersion: number }
  }): Promise<PiSessionTurnResult> {
    return this.transport.sendCommand({
      command: 'PI_SESSION_SEND',
      sessionId: input.sessionId,
      text: input.text,
      role: input.role,
      workingContextSnapshotId: input.workingContextSnapshotId,
      contextChapterId: input.contextChapterId,
      intent: input.intent,
      taskMode: input.taskMode,
      resumeTaskId: input.resumeTaskId,
      attachmentIds: input.attachmentIds,
      ...(input.selectedSkillId ? { selectedSkillId: input.selectedSkillId } : {}),
      ...(input.includeDraftOverlay !== undefined ? { includeDraftOverlay: input.includeDraftOverlay } : {}),
      ...(input.pinnedWikiIds && input.pinnedWikiIds.length > 0 ? { pinnedWikiIds: input.pinnedWikiIds } : {}),
      ...(input.pinnedThreadIds && input.pinnedThreadIds.length > 0 ? { pinnedThreadIds: input.pinnedThreadIds } : {}),
      ...(input.expectedBeatCard ? { expectedBeatCard: input.expectedBeatCard } : {}),
      clientId: this.#clientId
    })
  }

  abortTurn(sessionId: string): Promise<{ success: boolean }> {
    return this.transport.sendCommand<{ success: boolean }>({
      command: 'PI_SESSION_ABORT',
      sessionId
    })
  }

  forkSession(sessionId: string, newTitle?: string): Promise<PiSessionRecord> {
    return this.transport.sendCommand<PiSessionRecord>({
      command: 'PI_SESSION_FORK',
      sessionId,
      newTitle: newTitle || `${sessionId} (Fork)`
    })
  }

  compactSession(sessionId: string, customInstructions?: string): Promise<{ success: boolean }> {
    return this.transport.sendCommand<{ success: boolean }>({
      command: 'PI_SESSION_COMPACT',
      sessionId,
      customInstructions
    })
  }

  acquireWriterLease(sessionId: string): Promise<{ success: boolean; leaseExpiresAt: number }> {
    return this.transport.sendCommand<{ success: boolean; leaseExpiresAt: number }>({
      command: 'PI_SESSION_ACQUIRE_WRITER',
      sessionId,
      clientId: this.#clientId
    })
  }

  releaseWriterLease(sessionId: string): Promise<{ success: boolean }> {
    return this.transport.sendCommand<{ success: boolean }>({
      command: 'PI_SESSION_RELEASE_WRITER',
      sessionId,
      clientId: this.#clientId
    })
  }

  listCommands(): Promise<readonly any[]> {
    return this.transport.sendQuery<readonly any[]>({ query: 'PI_COMMAND_LIST' })
  }

  listSkills(): Promise<readonly any[]> {
    return this.transport.sendQuery<readonly any[]>({ query: 'PI_SKILL_LIST' })
  }

  listExtensions(): Promise<readonly any[]> {
    return this.transport.sendQuery<readonly any[]>({ query: 'PI_EXTENSION_LIST' })
  }

  reloadResources(): Promise<{ success: boolean }> {
    return this.transport.sendCommand<{ success: boolean }>({ command: 'PI_RESOURCE_RELOAD' })
  }

  /**
   * Connect to server-sent events for live streaming tokens and tool calls.
   */
  subscribeSessionEvents(sessionId: string, onEvent: (event: PiStreamEvent) => void): () => void {
    const transport = this.transport
    const baseUrl = transport.baseUrl || 'http://localhost:8787'
    const token = transport.sessionId
    const tokenParam = token ? `?sessionId=${encodeURIComponent(token)}` : ''
    const url = `${baseUrl}/api/pi/sessions/${encodeURIComponent(sessionId)}/events${tokenParam}`
    
    if (typeof EventSource === 'undefined') {
      return () => {}
    }

    const es = new EventSource(url)
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data) as PiStreamEvent
        onEvent(data)
      } catch {
        // ignore malformed SSE
      }
    }

    es.onerror = () => {
      // EventSource reconnects automatically
    }

    return () => {
      es.close()
    }
  }
}

export const piWorkbenchClient = new PiWorkbenchClient()
