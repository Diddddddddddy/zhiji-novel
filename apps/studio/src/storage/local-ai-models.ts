import type { AiModelGroupCode, AiModelOption } from '@/types/ai-model'
import type { AiThinkingMode, UserAiModelSavePayload, UserAiModelTestResult } from '@/types/user-ai-model'
import { narrativeOsClient } from '@/services/narrative-os-client'

/** Runtime-backed compatibility facade. It intentionally has no browser
 * storage, API-key field, or renderer-side provider request. */
export interface LocalAiModel {
  id: string | number
  name: string
  scene: 'text' | 'image'
  provider: string
  protocol: 'openai_compatible'
  modelCode: string
  baseUrl: string
  apiKey: ''
  maxContext: number
  maxOutputTokens: number
  status: number
  sort: number
  createTime: string
  thinking?: AiThinkingMode
  extraParams?: string
}

type ModelProfile = Awaited<ReturnType<typeof narrativeOsClient.listProfiles>>[number]
type TestedProfile = Pick<UserAiModelTestResult, 'ok' | 'message' | 'latency' | 'url' | 'testedAt'>

const testResults = new Map<string, TestedProfile>()
let lastProfiles: readonly ModelProfile[] = []

export const defaultThinkingFor = (_provider: string | undefined): AiThinkingMode => 'default'
export const localAiModelCode = (id: string | number) => String(id)

const toOption = (profile: ModelProfile): AiModelOption => {
  const tested = testResults.get(profile.id)
  return {
    id: profile.id,
    name: profile.name,
    code: profile.id,
    modelCode: profile.modelId,
    scene: 'text',
    provider: profile.providerId,
    protocol: 'openai_compatible',
    baseUrl: profile.baseUrl ?? '',
    ownerType: 'user',
    isMine: true,
    maxContext: 4096,
    maxOutputTokens: profile.generation?.maxOutputTokens ?? 8192,
    bypassVpn: Boolean(profile.generation?.bypassVpn),
    thinking: 'default',
    status: profile.isEnabled ? 1 : 0,
    isDefault: profile.isDefault,
    testStatus: tested ? (tested.ok ? 1 : 2) : 0,
    lastTestAt: tested?.testedAt,
    lastLatency: tested?.latency,
    lastError: tested && !tested.ok ? tested.message : undefined,
  }
}

export const listLocalAiModels = async (_params?: { scene?: string }) => {
  const profiles = await narrativeOsClient.listProfiles()
  lastProfiles = profiles
  return { data: profiles.map(toOption) }
}

export const saveLocalAiModel = async (payload: UserAiModelSavePayload) => {
  const existing = payload.id !== undefined && payload.id !== ''
    ? (await narrativeOsClient.listProfiles()).find(item => item.id === String(payload.id))
    : undefined
  const profile = await narrativeOsClient.saveProfile({
    ...(payload.id !== undefined && payload.id !== '' ? { id: String(payload.id) } : {}),
    name: payload.name,
    providerId: payload.provider,
    modelId: payload.modelCode,
    baseUrl: payload.baseUrl,
    ...(payload.apiKey ? { apiKey: payload.apiKey } : {}),
    isEnabled: payload.status === 1,
    generation: {
      ...(existing?.generation?.temperature !== undefined ? { temperature: existing.generation.temperature } : {}),
      maxOutputTokens: payload.maxOutputTokens,
      ...(payload.bypassVpn ? { bypassVpn: true } : {}),
    },
  })
  lastProfiles = await narrativeOsClient.listProfiles()
  return { data: toOption(profile) }
}

/** Enabling a profile must never silently change the active model. */
export const setLocalAiModelStatus = async (id: string | number, status: number) => {
  const profile = (await narrativeOsClient.listProfiles()).find(item => item.id === String(id))
  if (!profile) throw new Error('Runtime 模型配置不存在')
  const updated = await narrativeOsClient.saveProfile({
    id: profile.id,
    name: profile.name,
    providerId: profile.providerId,
    modelId: profile.modelId,
    baseUrl: profile.baseUrl,
    isEnabled: status === 1,
    generation: profile.generation,
  })
  lastProfiles = await narrativeOsClient.listProfiles()
  return { data: toOption(updated) }
}

export const setLocalAiModelActive = async (id: string | number) => {
  await narrativeOsClient.setActiveProfile(String(id))
  lastProfiles = await narrativeOsClient.listProfiles()
  return { data: lastProfiles.map(toOption) }
}

export const deleteLocalAiModel = async (id: string | number) => {
  await narrativeOsClient.deleteProfile(String(id))
  testResults.delete(String(id))
  lastProfiles = await narrativeOsClient.listProfiles()
  return { data: true }
}

/** Tests an already-saved Runtime profile. New form values are never auto-saved. */
export const testLocalAiModel = async (payload: Partial<UserAiModelSavePayload>) => {
  if (payload.id == null || payload.id === '') {
    throw new Error('请先保存模型，再测试已保存配置')
  }
  return testSavedLocalAiModel(String(payload.id))
}

export const testSavedLocalAiModel = async (id: string | number) => {
  const profileId = String(id)
  const profile = (await narrativeOsClient.listProfiles()).find(item => item.id === profileId)
  if (!profile) throw new Error('Runtime 模型配置不存在')
  const tested = await narrativeOsClient.testProfile(profileId)
  const data: TestedProfile = {
    ok: tested.success,
    message: tested.success ? '连接成功' : (tested.error ?? '连接失败'),
    latency: tested.latencyMs ?? 0,
    url: profile.baseUrl ?? '',
    testedAt: new Date().toISOString(),
  }
  testResults.set(profileId, data)
  return { data }
}

/** Runtime has no remote model enumeration command; the production UI no longer exposes it. */
export const listLocalAiRemoteModels = async (_payload: Partial<UserAiModelSavePayload>): Promise<{ data: { models: string[] } }> => {
  throw new Error('Runtime 当前不提供远程模型枚举；请手动填写模型代码')
}

/** Renderer code cannot retrieve Runtime credentials. */
export const getLocalAiModelSecret = (_code: string): LocalAiModel | null => null
export const getLocalAiModelDisplayName = (code: string): string => code
export const sceneOfGroup = (groupCode: AiModelGroupCode): 'text' | 'image' => groupCode === 'image_generation' ? 'image' : 'text'
export const getLocalAiPreference = (_groupCode: AiModelGroupCode): string => {
  const active = lastProfiles.find(profile => profile.isDefault && profile.isEnabled)
  return active?.id ?? ''
}
export const saveLocalAiPreference = async (_groupCode: AiModelGroupCode, modelCode: string) => {
  if (modelCode) await setLocalAiModelActive(modelCode)
}
