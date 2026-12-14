import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRuntime, RuntimeHttpServer } from '@narrative-os/runtime'
import { HttpStudioTransport } from '@narrative-os/studio'
import { MockModelProvider } from '@narrative-os/agent-adapter'

describe('W4-L03 Agent Console decommissioning & Pi Workbench unification', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => { while (cleanups.length) await cleanups.pop()?.() })

  it('rejects legacy AGENT_CONSOLE commands with COMMAND_NOT_FOUND', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'w4-l03-console-decom-'))
    const runtime = await createRuntime({ dataDir })
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true })
    const baseUrl = await server.start()
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }) })
    const transport = new HttpStudioTransport({ baseUrl })

    // Legacy AGENT_CONSOLE_SESSION_CREATE must be rejected
    await expect(transport.sendCommand<any>({
      command: 'AGENT_CONSOLE_SESSION_CREATE' as any,
      projectId: 'project-console',
      branchId: 'main',
      title: 'Continuity',
      activeRole: 'CRITIC',
    })).rejects.toThrow(/\[COMMAND_NOT_FOUND\].*AGENT_CONSOLE_SESSION_CREATE/i)

    // Legacy AGENT_CONSOLE_TURN_RUN must be rejected
    await expect(transport.sendCommand<any>({
      command: 'AGENT_CONSOLE_TURN_RUN' as any,
      sessionId: 'fake-session',
      scope: { projectId: 'project-console', branchId: 'main' },
      chapterId: 'chapter-1',
      userText: 'Review boundary',
      role: 'CRITIC',
    })).rejects.toThrow(/\[COMMAND_NOT_FOUND\].*AGENT_CONSOLE_TURN_RUN/i)

    // Legacy AGENT_CONSOLE_TURNS_LIST query must be rejected
    await expect(transport.sendQuery<any>({
      query: 'AGENT_CONSOLE_TURNS_LIST' as any,
      sessionId: 'fake-session',
    })).rejects.toThrow(/\[COMMAND_NOT_FOUND\].*AGENT_CONSOLE_TURNS_LIST/i)
  })

  it('handles unified Pi session lifecycle with durable persistence', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'w4-l03-pi-session-'))
    const runtime = await createRuntime({ dataDir })
    const provider = new MockModelProvider()
    provider.enqueueResponse({
      message: {
        role: 'assistant',
        content: 'I have analyzed the continuity requirements.',
      },
    })
    runtime.providerFactory.getProvider = async () => provider
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true })
    const baseUrl = await server.start()
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }) })
    const transport = new HttpStudioTransport({ baseUrl })

    // Create session via unified Pi session API
    const session = await transport.sendCommand<any>({
      command: 'PI_SESSION_CREATE',
      projectId: 'project-pi',
      branchId: 'main',
      title: 'Continuity',
      defaultRole: 'CRITIC',
    })
    expect(session.sessionId).toBeDefined()
    expect(session.projectId).toBe('project-pi')

    // Send a message via unified Pi session API
    const turn = await transport.sendCommand<any>({
      command: 'PI_SESSION_SEND',
      sessionId: session.sessionId,
      text: 'Review the boundary.',
      role: 'CRITIC',
    })
    expect(turn.text).toContain('analyzed the continuity requirements')

    // List sessions via unified Pi query
    const sessions = await transport.sendQuery<any>({
      query: 'PI_SESSION_LIST',
      projectId: 'project-pi',
      branchId: 'main',
    })
    expect(sessions).toHaveLength(1)
    expect(sessions[0].sessionId).toBe(session.sessionId)
  })
})
