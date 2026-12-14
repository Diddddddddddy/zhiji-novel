import { narrativeOsClient } from '@/services/narrative-os-client'
import { getActiveNarrativeScope } from '@/services/project-scope'

/**
 * LEGACY ONLY — compatibility facade until P8 removes Easy-writing call sites.
 * The Easy-writing UI still supplies
 * chat-shaped prompts, but generation now crosses the Runtime Agent boundary.
 * The model profile and credentials never enter renderer memory.
 */
export const NO_MODEL_MESSAGE = '还没有可用的 Runtime 模型配置：请先到「模型管理」添加并启用一个模型'
export const LONG_COMPLETION_TIMEOUT_MS = 10 * 60_000

export interface LocalChatMessageInput {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LocalAiSceneTag {
  scene?: string
  sceneLabel?: string
}

export interface LocalChatStreamCallbacks {
  onDelta: (text: string) => void
  onDone: () => void
  onError: (message: string) => void
}

const promptFromMessages = (messages: LocalChatMessageInput[], tag?: LocalAiSceneTag) => {
  const rendered = messages.map(item => `${item.role.toUpperCase()}:\n${item.content}`).join('\n\n')
  return [tag?.sceneLabel ? `Studio 场景：${tag.sceneLabel}` : '', rendered].filter(Boolean).join('\n\n')
}

export const requestLocalChatCompletion = async (options: {
  /** Kept for Easy-writing call-site compatibility; Runtime selects the active profile. */
  modelCode: string
  messages: LocalChatMessageInput[]
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
  timeoutMs?: number
} & LocalAiSceneTag): Promise<string> => {
  if (options.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
  const scope = await getActiveNarrativeScope()
  const result = await narrativeOsClient.runTextCandidate(
    { projectId: scope.projectId, branchId: scope.branchId },
    scope.chapterId,
    promptFromMessages(options.messages, options),
    options.modelCode ? `studio-${options.modelCode}` : undefined,
  )
  const output = (result as { output?: { kind?: string; text?: string; reason?: string } }).output
  if (output?.kind === 'TEXT_CANDIDATE' && output.text?.trim()) return output.text.trim()
  if (output?.kind === 'BLOCKED') throw new Error(output.reason || NO_MODEL_MESSAGE)
  throw new Error('Runtime 未返回可插入的文本候选')
}

/** Runtime operations are durable rather than renderer-SSE.  Preserve the
 * existing callback interface and insert the completed candidate atomically. */
export const streamLocalChatCompletion = async (
  options: Parameters<typeof requestLocalChatCompletion>[0],
  callbacks: LocalChatStreamCallbacks,
) => {
  try {
    const text = await requestLocalChatCompletion(options)
    if (text) callbacks.onDelta(text)
    callbacks.onDone()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      callbacks.onDone()
      return
    }
    callbacks.onError(error instanceof Error ? error.message : String(error))
  }
}
