import { defineStore } from 'pinia'
import {
  piWorkbenchClient
} from '@/services/pi-workbench-client'
import { narrativeOsClient } from '@/services/narrative-os-client'
import { useWorkingContextStore } from '@/stores/working-context'
import { useWorkingContextBridge } from '@/composables/useWorkingContextBridge'
import { workingContextScopeKey } from '@narrative-os/studio/http'
import type {
  PiSessionRecord,
  PiSessionHistoryEntry,
  PiStreamEvent,
  LogicalRole,
  NarrativeTaskMode,
  NarrativeArtifact,
  ArtifactApplyResult
} from '@narrative-os/studio/http'

export interface LiveToolCall {
  toolCallId: string
  name: string
  args?: Record<string, unknown>
  result?: unknown
  status: 'running' | 'success' | 'error'
  error?: string
}

export interface PiWorkbenchState {
  dockVisible: boolean
  dockWidth: number
  sessions: PiSessionRecord[]
  activeSessionId: string | null
  historyBySession: Record<string, PiSessionHistoryEntry[]>
  historyEpochBySession: Record<string, number>
  isStreaming: Record<string, boolean>
  streamingDelta: Record<string, string>
  streamingTools: Record<string, LiveToolCall[]>
  commands: Array<{ name: string; description: string }>
  skills: any[]
  hasWriterLease: Record<string, boolean>
  availableRoles: LogicalRole[]
  currentRole: LogicalRole
  pendingInputDraft: string | null
  pendingInputAutoSend: boolean
  selectedSkillName: string | null
  sessionLoadGeneration: number
  selectionGeneration: number
  latestAuditCompletionByChapter: Record<string, { auditId: string; draftSnapshotId: string }>
  includeDraftOverlay: boolean
  pinnedWikiIds: string[]
  pinnedThreadIds: string[]
  pendingExpectedBeatCard: { chapterId: string; cardVersion: number } | null
  messageScopeBySessionAndIndex: Record<string, Record<number, { projectId?: string; branchId?: string; chapterId?: string }>>
}

export const usePiWorkbenchStore = defineStore('piWorkbench', {
  state: (): PiWorkbenchState => ({
    dockVisible: true,
    dockWidth: 360,
    sessions: [],
    activeSessionId: null,
    historyBySession: {},
    historyEpochBySession: {},
    isStreaming: {},
    streamingDelta: {},
    streamingTools: {},
    commands: [],
    skills: [],
    hasWriterLease: {},
    availableRoles: ['ARCHITECT', 'PLANNER', 'WRITER', 'CRITIC', 'RESEARCHER', 'REVISION_ANALYST', 'EXTRACTOR', 'DIRECTOR_ROUTER'],
    currentRole: 'ARCHITECT',
    pendingInputDraft: null,
    pendingInputAutoSend: false,
    selectedSkillName: null,
    sessionLoadGeneration: 0,
    selectionGeneration: 0,
    latestAuditCompletionByChapter: {},
    includeDraftOverlay: true,
    pinnedWikiIds: [],
    pinnedThreadIds: [],
    pendingExpectedBeatCard: null,
    messageScopeBySessionAndIndex: {}
  }),

  getters: {
    activeSession: (state): PiSessionRecord | null => {
      if (!state.activeSessionId) return null
      return state.sessions.find((s) => s.sessionId === state.activeSessionId) ?? null
    },
    activeHistory: (state): readonly PiSessionHistoryEntry[] => {
      if (!state.activeSessionId) return []
      return state.historyBySession[state.activeSessionId] ?? []
    },
    currentStreamingText: (state): string => {
      if (!state.activeSessionId) return ''
      return state.streamingDelta[state.activeSessionId] ?? ''
    },
    currentStreamingTools: (state): LiveToolCall[] => {
      if (!state.activeSessionId) return []
      return state.streamingTools[state.activeSessionId] ?? []
    },
    isCurrentStreaming: (state): boolean => {
      if (!state.activeSessionId) return false
      return Boolean(state.isStreaming[state.activeSessionId])
    },
    currentHasWriterLease: (state): boolean => {
      if (!state.activeSessionId) return false
      return Boolean(state.hasWriterLease[state.activeSessionId])
    }
  },

  actions: {
    recordAuditCompletion(input: { projectId: string; branchId: string; chapterId: string; auditId: string; draftSnapshotId: string }) {
      const key = JSON.stringify([input.projectId, input.branchId, input.chapterId]);
      if (this.latestAuditCompletionByChapter[key]?.auditId === input.auditId) return;
      this.latestAuditCompletionByChapter[key] = { auditId: input.auditId, draftSnapshotId: input.draftSnapshotId };
    },
    toggleDock() {
      this.dockVisible = !this.dockVisible
    },

    openDock() {
      this.dockVisible = true
    },

    closeDock() {
      this.dockVisible = false
    },

    setDockWidth(width: number) {
      this.dockWidth = Math.min(Math.max(width, 320), 720)
    },

    setCurrentRole(role: LogicalRole) {
      this.currentRole = role
    },

    setInputDraft(text: string, autoSend = false) {
      this.pendingInputDraft = text
      this.pendingInputAutoSend = autoSend
    },

    setPendingExpectedBeatCard(card: { chapterId: string; cardVersion: number } | null) {
      this.pendingExpectedBeatCard = card
    },

    selectSkill(name: string | null) {
      this.selectedSkillName = name
    },

    consumeInputDraft(): string | null {
      const draft = this.pendingInputDraft
      this.pendingInputDraft = null
      this.pendingInputAutoSend = false
      return draft
    },

    async loadCommands() {
      try {
        const [cmds, skills] = await Promise.all([
          piWorkbenchClient.listCommands(),
          piWorkbenchClient.listSkills()
        ])
        this.commands = (cmds as any[]) || []
        this.skills = (skills as any[]) || []
      } catch {
        // non-blocking discovery
      }
    },

    async loadSessions(projectId?: string, branchId?: string) {
      const generation = ++this.sessionLoadGeneration
      const scope = useWorkingContextStore()
      try {
        const list = await piWorkbenchClient.listSessions({ projectId, branchId })
        if (generation !== this.sessionLoadGeneration ||
            (projectId && scope.projectId && scope.projectId !== projectId) ||
            (branchId && scope.branchId && scope.branchId !== branchId)) return
        this.sessions = [...list]
        const hasActive = this.sessions.some((s) => s.sessionId === this.activeSessionId)
        if (!hasActive) {
          this.activeSessionId = null
          if (this.sessions.length > 0) {
            await this.selectSession(this.sessions[0].sessionId)
          }
        }
      } catch (error) {
        console.error('Failed to load Pi sessions:', error)
      }
    },

    async selectSession(sessionId: string) {
      const generation = ++this.selectionGeneration
      this.activeSessionId = sessionId
      const s = this.sessions.find((item) => item.sessionId === sessionId)
      if (s?.defaultRole && this.availableRoles.includes(s.defaultRole as LogicalRole)) {
        this.currentRole = s.defaultRole as LogicalRole
      }

      await this.loadHistory(sessionId)
      try {
        const artifacts = await narrativeOsClient.listArtifacts({ sessionId })
        if (generation === this.selectionGeneration && this.activeSessionId === sessionId) {
          useWorkingContextStore().setArtifacts(artifacts)
        }
      } catch (error) {
        console.error(`Failed to load artifacts for session ${sessionId}:`, error)
      }
    },

    async loadHistory(sessionId: string) {
      const epoch = this.historyEpochBySession[sessionId] ?? 0
      try {
        const entries = await piWorkbenchClient.getHistory(sessionId)
        if (this.activeSessionId === sessionId && (this.historyEpochBySession[sessionId] ?? 0) === epoch && !this.isStreaming[sessionId]) {
          this.historyBySession[sessionId] = [...entries]
        }
      } catch (error) {
        console.error(`Failed to load history for session ${sessionId}:`, error)
      }
    },

    async createSession(options?: {
      projectId?: string | null
      branchId?: string | null
      title?: string
      defaultRole?: LogicalRole
      modelProfileId?: string | null
    }): Promise<PiSessionRecord> {
      const session = await piWorkbenchClient.createSession({
        projectId: options?.projectId ?? null,
        branchId: options?.branchId ?? null,
        title: options?.title ?? 'Narrative Session',
        defaultRole: options?.defaultRole ?? this.currentRole,
        modelProfileId: options?.modelProfileId ?? null
      })
      this.sessions.push(session)
      await this.selectSession(session.sessionId)
      return session
    },

    async forkSession(sessionId: string, newTitle?: string): Promise<PiSessionRecord> {
      const forked = await piWorkbenchClient.forkSession(sessionId, newTitle)
      this.sessions.push(forked)
      await this.selectSession(forked.sessionId)
      return forked
    },

    closeSession(sessionId: string) {
      const index = this.sessions.findIndex((s) => s.sessionId === sessionId)
      if (index >= 0) {
        this.sessions.splice(index, 1)
        delete this.historyBySession[sessionId]
        delete this.historyEpochBySession[sessionId]
        delete this.isStreaming[sessionId]
        delete this.streamingDelta[sessionId]
        delete this.streamingTools[sessionId]
        delete this.hasWriterLease[sessionId]

        if (this.activeSessionId === sessionId) {
          this.activeSessionId = this.sessions[0]?.sessionId ?? null
        }
      }
    },

    async sendTurn(text: string, options?: {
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
      expectedBeatCard?: { chapterId: string; cardVersion: number }
    }) {
      if (!text.trim()) return

      if (!this.activeSessionId || !this.sessions.some((s) => s.sessionId === this.activeSessionId)) {
        if (this.sessions.length > 0) {
          await this.selectSession(this.sessions[0].sessionId)
        } else {
          const newSession = await this.createSession({
            title: '主创作会话',
            defaultRole: this.currentRole
          })
          this.activeSessionId = newSession.sessionId
        }
      }

      const sessionId = this.activeSessionId
      if (!sessionId) {
        throw new Error('没有可用的会话，请先创建会话')
      }
      const role = options?.role ?? this.currentRole
      const session = this.sessions.find((item) => item.sessionId === sessionId)
      let workingContextSnapshotId = options?.workingContextSnapshotId
      const workingContextStore = useWorkingContextStore()
      const isDiscussion = options?.intent === 'DISCUSSION'
      const contextChapterId = options?.contextChapterId
        ?? (workingContextStore.focusedObjectType === 'CHAPTER' ? workingContextStore.focusedObjectId ?? undefined : undefined)

      if (!isDiscussion) {
        if (workingContextSnapshotId && session?.projectId && session.branchId) {
          const explicitSnapshot = await narrativeOsClient.getWorkingContextSnapshot(workingContextSnapshotId)
          if (!explicitSnapshot || explicitSnapshot.projectId !== session.projectId || explicitSnapshot.branchId !== session.branchId) {
            throw new Error('WORKING_CONTEXT_SCOPE_MISMATCH: explicit task snapshot does not belong to the session project/branch.')
          }
        } else if (session?.projectId && session.branchId) {
          workingContextStore.setScope(session.projectId, session.branchId)
          const revisions = await narrativeOsClient.getRevisionVector({ projectId: session.projectId, branchId: session.branchId })
          const snapshot = await useWorkingContextBridge().flushPublish({
            projectId: session.projectId,
            branchId: session.branchId,
            baseRevisions: {
              canonRevisionId: revisions.canonRevisionId,
              designRevisionId: revisions.designRevisionId,
              planRevisionId: revisions.planRevisionId,
              sourceRevisionId: revisions.sourceRevisionId
            },
            summary: `Pi task context (${role})`
          })
          workingContextSnapshotId = snapshot.snapshotId
        }
      } else {
        workingContextSnapshotId = undefined
      }

      // 1. Optimistic user message in history
      this.historyEpochBySession[sessionId] = (this.historyEpochBySession[sessionId] ?? 0) + 1
      const currentHistory = this.historyBySession[sessionId] ?? []
      const userEntry: PiSessionHistoryEntry = {
        id: `msg-${Date.now()}`,
        role: 'user',
        content: text,
        timestamp: Date.now()
      }
      this.historyBySession[sessionId] = [...currentHistory, userEntry]

      // 2. Setup streaming buffers
      this.isStreaming[sessionId] = true
      this.streamingDelta[sessionId] = ''
      this.streamingTools[sessionId] = []

      // 3. Subscribe to SSE events
      const unsubscribe = piWorkbenchClient.subscribeSessionEvents(sessionId, (event: PiStreamEvent) => {
        if (event.type === 'text_delta') {
          this.streamingDelta[sessionId] = (this.streamingDelta[sessionId] ?? '') + event.text
        } else if (event.type === 'tool_start') {
          const list = this.streamingTools[sessionId] ?? []
          list.push({
            toolCallId: event.toolCallId,
            name: event.toolName,
            args: event.args,
            status: 'running'
          })
          this.streamingTools[sessionId] = [...list]
        } else if (event.type === 'tool_end') {
          const list = this.streamingTools[sessionId] ?? []
          const existing = list.find((t) => t.toolCallId === event.toolCallId)
          if (existing) {
            existing.status = event.success ? 'success' : 'error'
            existing.result = event.result
          }
          this.streamingTools[sessionId] = [...list]
        } else if (event.type === 'chapter_audit_completed') {
          this.recordAuditCompletion(event)
        } else if (event.type === 'artifact_created') {
          useWorkingContextStore().addArtifact(event.artifact)
        }
      })

      try {
        const expectedBeatCard =
          options?.expectedBeatCard ??
          (this.pendingExpectedBeatCard && this.pendingExpectedBeatCard.chapterId === contextChapterId
            ? this.pendingExpectedBeatCard
            : undefined)
        this.pendingExpectedBeatCard = null

        const scopeMap = (this.messageScopeBySessionAndIndex[sessionId] ??= {})
        const baseLen = (this.historyBySession[sessionId] ?? []).length
        scopeMap[baseLen - 1] = {
          ...(session?.projectId ? { projectId: session.projectId } : {}),
          ...(session?.branchId ? { branchId: session.branchId } : {}),
          ...(contextChapterId ? { chapterId: contextChapterId } : {}),
        }
        scopeMap[baseLen] = {
          ...(session?.projectId ? { projectId: session.projectId } : {}),
          ...(session?.branchId ? { branchId: session.branchId } : {}),
          ...(contextChapterId ? { chapterId: contextChapterId } : {}),
        }

        // Send turn to runtime
        const result = await piWorkbenchClient.sendTurn({
          sessionId,
          text,
          role,
          workingContextSnapshotId,
          contextChapterId,
          intent: options?.intent,
          taskMode: options?.taskMode,
          resumeTaskId: options?.resumeTaskId,
          attachmentIds: options?.attachmentIds,
          selectedSkillId: options?.selectedSkillId ?? undefined,
          includeDraftOverlay: options?.includeDraftOverlay ?? this.includeDraftOverlay,
          pinnedWikiIds: options?.pinnedWikiIds ?? this.pinnedWikiIds,
          pinnedThreadIds: options?.pinnedThreadIds ?? this.pinnedThreadIds,
          ...(expectedBeatCard ? { expectedBeatCard } : {})
        })
        if (result.chapterAudit && session?.projectId && session.branchId) {
          this.recordAuditCompletion({ ...result.chapterAudit, projectId: session.projectId, branchId: session.branchId });
        }
        this.hasWriterLease[sessionId] = true
      } catch (err: any) {
        if (err?.message?.includes('WRITER_LEASE_CONFLICT')) {
          this.hasWriterLease[sessionId] = false
        }
        const errorHistory = this.historyBySession[sessionId] ?? []
        this.historyBySession[sessionId] = [
          ...errorHistory,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            content: `⚠️ 请求失败: ${err?.message || String(err)}`,
            timestamp: Date.now()
          }
        ]
        throw err
      } finally {
        unsubscribe()
        this.isStreaming[sessionId] = false
        this.streamingDelta[sessionId] = ''
        this.streamingTools[sessionId] = []
        // Refresh authoritative history after turn completes
        await this.loadHistory(sessionId)
      }
    },

    async abortTurn() {
      const sessionId = this.activeSessionId
      if (!sessionId) return
      try {
        await piWorkbenchClient.abortTurn(sessionId)
      } catch (err) {
        console.error('Failed to abort turn:', err)
      }
    },

    async compactSession() {
      if (!this.activeSessionId) return
      try {
        await piWorkbenchClient.compactSession(this.activeSessionId)
        await this.loadHistory(this.activeSessionId)
      } catch (err) {
        console.error('Failed to compact session:', err)
        throw err
      }
    },

    async acquireWriterLease() {
      if (!this.activeSessionId) return
      try {
        await piWorkbenchClient.acquireWriterLease(this.activeSessionId)
        this.hasWriterLease[this.activeSessionId] = true
      } catch (err) {
        console.error('Failed to acquire writer lease:', err)
      }
    },

    async releaseWriterLease() {
      if (!this.activeSessionId) return
      try {
        await piWorkbenchClient.releaseWriterLease(this.activeSessionId)
        this.hasWriterLease[this.activeSessionId] = false
      } catch (err) {
        console.error('Failed to release writer lease:', err)
      }
    },

    async applyArtifact(artifact: NarrativeArtifact, selectedChanges?: Record<string, boolean>): Promise<ArtifactApplyResult> {
      const workingContextStore = useWorkingContextStore()
      const priorAttempts = await narrativeOsClient.listArtifactApplyAttempts(artifact.artifactId)
      const requestedSelectionHash = selectedChanges
        ? JSON.stringify(Object.keys(selectedChanges).sort().map((key) => [key, selectedChanges[key]]))
        : undefined
      const appliedAttempt = priorAttempts.find((attempt) =>
        attempt.state === 'APPLIED' && attempt.preparation && attempt.preparation.selectionHash === requestedSelectionHash
      )
      if (appliedAttempt?.preparation && appliedAttempt.resultSnapshotId && appliedAttempt.resultWorkingVersion !== null && appliedAttempt.resultContentHash) {
        return {
          success: true,
          isStale: false,
          targetSurface: appliedAttempt.preparation.targetSurface,
          appliedPayload: appliedAttempt.preparation.appliedPayload,
          applyId: appliedAttempt.applyId,
          resultSnapshotId: appliedAttempt.resultSnapshotId,
          message: 'Artifact was already applied; returning the durable receipt without rerunning the reducer.'
        }
      }
      if (priorAttempts.some((attempt) =>
        (attempt.state === 'PREPARED' || attempt.state === 'APPLYING') &&
        attempt.resultSnapshotId && attempt.resultWorkingVersion !== null && attempt.resultContentHash
      )) {
        return this.recoverPendingArtifactApply(artifact.artifactId)
      }
      const currentSnapshot = workingContextStore.currentSnapshot
      if (!currentSnapshot) {
        return {
          success: false,
          isStale: false,
          targetSurface: narrativeOsClient.targetSurfaceForArtifact(artifact.kind),
          appliedPayload: artifact.payload,
          message: 'WORKING_CONTEXT_REQUIRED: apply needs a current persisted WorkingContext snapshot.'
        }
      }
      if (workingContextStore.scopeKey !== workingContextScopeKey(currentSnapshot) ||
          workingContextStore.workingVersion !== currentSnapshot.workingVersion) {
        return {
          success: false,
          isStale: true,
          targetSurface: narrativeOsClient.targetSurfaceForArtifact(artifact.kind),
          appliedPayload: artifact.payload,
          message: 'WORKING_CONTEXT_OUT_OF_SYNC: refresh the editor context before applying this artifact.'
        }
      }
      if (artifact.baseSnapshotId && artifact.baseSnapshotId !== currentSnapshot.snapshotId) {
        return {
          success: false,
          isStale: true,
          targetSurface: narrativeOsClient.targetSurfaceForArtifact(artifact.kind),
          appliedPayload: artifact.payload,
          message: 'STALE_ARTIFACT: the current Working Context is not the artifact base snapshot.'
        }
      }
      const expectedVersion = currentSnapshot.workingVersion
      const preparation = await narrativeOsClient.prepareArtifactApply(artifact.artifactId, expectedVersion, selectedChanges)
      if (preparation.baseSnapshotId && preparation.baseSnapshotId !== currentSnapshot.snapshotId) {
        await narrativeOsClient.failArtifactApply(preparation.applyId, 'STALE_ARTIFACT: current Working Context changed before reducer execution.')
        return {
          success: false,
          isStale: true,
          targetSurface: preparation.targetSurface,
          appliedPayload: preparation.appliedPayload,
          applyId: preparation.applyId,
          message: 'STALE_ARTIFACT: the current Working Context is not the artifact base snapshot.'
        }
      }
      const reduced = workingContextStore.applyPreparedArtifact(preparation)
      if (!reduced) {
        await narrativeOsClient.failArtifactApply(preparation.applyId, 'APPLY_REDUCER_REQUIRED: Studio reducer rejected the prepared artifact.')
        return {
          success: false,
          isStale: false,
          targetSurface: preparation.targetSurface,
          appliedPayload: preparation.appliedPayload,
          applyId: preparation.applyId,
          message: 'APPLY_REDUCER_REQUIRED: Studio reducer rejected the prepared artifact.'
        }
      }

      let saveReceipt: Awaited<ReturnType<typeof narrativeOsClient.saveArtifactApplyResult>>
      try {
        const resultState = JSON.parse(JSON.stringify(workingContextStore.localWorkingCopy)) as Record<string, unknown>
        saveReceipt = await narrativeOsClient.saveArtifactApplyResult(
          preparation.applyId,
          resultState,
          preparation.expectedWorkingVersion
        )
      } catch (error) {
        // SAVE may have committed while its HTTP response was lost. Never mark
        // that durable result FAILED or run the reducer a second time.
        try {
          const durable = await narrativeOsClient.getArtifactApplyAttempt(preparation.applyId)
          if (durable?.resultSnapshotId && durable.receiptId) {
            return this.recoverPendingArtifactApply(artifact.artifactId)
          }
        } catch (lookupError) {
          console.warn('Could not determine whether apply result was saved:', lookupError)
          throw error
        }
        try {
          await narrativeOsClient.failArtifactApply(preparation.applyId, error instanceof Error ? error.message : String(error))
        } catch (failureError) {
          console.error('Failed to persist apply failure state:', failureError)
        }
        throw error
      }

      // The reducer changed the local draft, and SAVE made that exact result
      // durable. Advance the bound snapshot before another artifact can apply.
      try {
        const resultSnapshot = await narrativeOsClient.getWorkingContextSnapshot(saveReceipt.resultSnapshotId)
        if (resultSnapshot && workingContextStore.scopeKey === workingContextScopeKey(resultSnapshot)) {
          workingContextStore.setSnapshot(resultSnapshot)
        }
      } catch (error) {
        console.warn('Apply result is durable but the Studio snapshot could not be refreshed:', error)
      }

      try {
        const applied = await narrativeOsClient.ackArtifactApply(
          preparation.applyId,
          saveReceipt.receiptId,
          saveReceipt.resultSnapshotId,
          saveReceipt.resultWorkingVersion,
          saveReceipt.resultContentHash
        )
        workingContextStore.addArtifact(applied)
        return {
          success: true,
          isStale: false,
          targetSurface: preparation.targetSurface,
          appliedPayload: preparation.appliedPayload,
          applyId: preparation.applyId,
          resultSnapshotId: saveReceipt.resultSnapshotId,
          message: 'Artifact applied by Studio reducer and acknowledged. It remains uncommitted to Authority.'
        }
      } catch (error) {
        return {
          success: false,
          isStale: false,
          targetSurface: preparation.targetSurface,
          appliedPayload: preparation.appliedPayload,
          applyId: preparation.applyId,
          resultSnapshotId: saveReceipt.resultSnapshotId,
          message: `APPLY_ACK_PENDING: result snapshot ${saveReceipt.resultSnapshotId} is durable; retry ACK without rerunning the reducer. ${error instanceof Error ? error.message : String(error)}`
        }
      }
    },

    async recoverPendingArtifactApply(artifactId: string): Promise<ArtifactApplyResult> {
      const attempts = await narrativeOsClient.listArtifactApplyAttempts(artifactId)
      const pending = attempts.find((attempt) =>
        attempt.state === 'APPLYING' && attempt.receiptId && attempt.resultSnapshotId
      )
      if (!pending || !pending.receiptId) {
        return {
          success: false,
          isStale: false,
          targetSurface: 'MANUSCRIPT',
          message: 'APPLY_RECOVERY_NOT_READY: no durable receipt is available for ACK recovery.'
        }
      }
      try {
        const applied = await narrativeOsClient.ackArtifactApply(
          pending.applyId,
          pending.receiptId,
          pending.resultSnapshotId ?? undefined,
          pending.resultWorkingVersion ?? undefined,
          pending.resultContentHash ?? undefined
        )
        const workingContextStore = useWorkingContextStore()
        workingContextStore.addArtifact(applied)
        if (pending.resultSnapshotId) {
          try {
            const snapshot = await narrativeOsClient.getWorkingContextSnapshot(pending.resultSnapshotId)
            if (snapshot && workingContextStore.scopeKey === workingContextScopeKey(snapshot)) {
              workingContextStore.setSnapshot(snapshot)
            }
          } catch (error) {
            console.warn('Recovered apply but the Studio snapshot could not be refreshed:', error)
          }
        }
        return {
          success: true,
          isStale: false,
          targetSurface: pending.preparation?.targetSurface ?? 'MANUSCRIPT',
          appliedPayload: pending.preparation?.appliedPayload,
          applyId: pending.applyId,
          resultSnapshotId: pending.resultSnapshotId ?? undefined,
          message: 'Recovered pending apply via server receipt.'
        }
      } catch (error) {
        return {
          success: false,
          isStale: false,
          targetSurface: pending.preparation?.targetSurface ?? 'MANUSCRIPT',
          applyId: pending.applyId,
          message: `Failed to recover pending apply: ${error instanceof Error ? error.message : String(error)}`
        }
      }
    }
  }
})
