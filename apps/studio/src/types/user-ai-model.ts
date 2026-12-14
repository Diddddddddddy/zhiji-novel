/** 思考模式：off=关闭 / default=跟随模型默认 / on=开启；请求层按供应商翻译成各家参数 */
export type AiThinkingMode = 'off' | 'default' | 'on'

export interface UserAiModelSavePayload {
  /** Runtime profile id. Legacy views may still carry a numeric id until migrated. */
  id?: string | number
  name: string
  scene: 'text' | 'image'
  provider: string
  protocol: 'openai_compatible'
  modelCode: string
  baseUrl: string
  apiKey?: string
  maxContext: number
  maxOutputTokens: number
  bypassVpn?: boolean
  status: number
  sort?: number
  thinking?: AiThinkingMode
  /** 保留旧表单兼容；Runtime 当前不会把它透传给 Provider。 */
  extraParams?: string
}

export interface UserAiModelTestResult {
  ok: boolean
  message: string
  latency: number
  url: string
  testedAt: string
}

export interface UserAiRemoteModelListResult {
  models: string[]
  total: number
  url: string
  latency: number
  testedAt: string
}
