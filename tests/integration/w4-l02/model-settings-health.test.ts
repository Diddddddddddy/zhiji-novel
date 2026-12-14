import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRuntime, RuntimeHttpServer } from '@narrative-os/runtime'
import { HttpStudioTransport } from '@narrative-os/studio'

describe('W4-L02 model configuration and health semantics', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => { while (cleanups.length) await cleanups.pop()?.() })

  it('treats loopback profiles without credentials as configured and reports a disabled active profile explicitly', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'w4-l02-model-health-'))
    const runtime = await createRuntime({ dataDir })
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true })
    const baseUrl = await server.start()
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }) })
    const transport = new HttpStudioTransport({ baseUrl })

    await transport.sendCommand({
      command: 'PROFILE_SAVE',
      profile: {
        id: 'local-ollama',
        name: 'Local Ollama',
        providerId: 'local',
        modelId: 'qwen3:8b',
        baseUrl: 'http://127.0.0.1:11434/v1',
        isEnabled: true,
        isDefault: true,
      },
    })

    const healthy = await transport.sendQuery<any>({ query: 'HEALTH_GET' })
    expect(healthy.status).toBe('HEALTHY')
    expect(healthy.modelConfigured).toBe(true)
    expect(healthy.activeProfileId).toBe('local-ollama')
    expect(healthy.reasons).toEqual([])

    await transport.sendCommand({
      command: 'PROFILE_SAVE',
      profile: {
        id: 'local-ollama',
        name: 'Local Ollama',
        providerId: 'local',
        modelId: 'qwen3:8b',
        baseUrl: 'http://127.0.0.1:11434/v1',
        isEnabled: false,
      },
    })

    const degraded = await transport.sendQuery<any>({ query: 'HEALTH_GET' })
    expect(degraded.status).toBe('DEGRADED')
    expect(degraded.activeProfileId).toBe('local-ollama')
    expect(degraded.reasons).toContain('MODEL_PROFILE_DISABLED')
  })

  it('keeps the Runtime profile facade independent: enable, active selection, save, and test are separate actions', async () => {
    const source = await readFile(join(process.cwd(), 'apps', 'studio', 'src', 'storage', 'local-ai-models.ts'), 'utf8')
    expect(source).toContain('profiles.map(toOption)')
    expect(source).not.toContain('profiles.filter(profile => /^studio-')
    expect(source).not.toContain('if (status === 1) await narrativeOsClient.setActiveProfile')
    expect(source).toContain('export const setLocalAiModelActive')
    expect(source).toContain('请先保存模型，再测试已保存配置')
  })

  it('does not allow a disabled profile to become the activeRuntime profile', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'w4-l02-model-active-'))
    const runtime = await createRuntime({ dataDir })
    const server = new RuntimeHttpServer({ runtime, port: 0, allowUnauthenticatedRequests: true })
    const baseUrl = await server.start()
    cleanups.push(async () => { await server.stop(); await runtime.close(); await rm(dataDir, { recursive: true, force: true }) })
    const transport = new HttpStudioTransport({ baseUrl })

    await transport.sendCommand({
      command: 'PROFILE_SAVE',
      profile: {
        id: 'disabled-profile',
        name: 'Disabled',
        providerId: 'local',
        modelId: 'disabled-model',
        baseUrl: 'http://localhost:11434/v1',
        isEnabled: false,
      },
    })

    await expect(transport.sendCommand({ command: 'PROFILE_SET_ACTIVE', profileId: 'disabled-profile' })).rejects.toThrow(/disabled/i)
  })
})


