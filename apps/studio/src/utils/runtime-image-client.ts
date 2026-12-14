import { narrativeOsClient } from '@/services/narrative-os-client'

export const NO_MODEL_MESSAGE = '还没有可用的 Runtime 模型配置：请先到「模型管理」添加并启用一个模型'

const base64ToBlob = (b64: string, type = 'image/png') => {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes], { type })
}

export const generateRuntimeImage = async (options: { modelCode: string; prompt: string; size?: string; quality?: string }) => {
  const result = await narrativeOsClient.generateImage(options.prompt, options.modelCode ? `studio-${options.modelCode}` : undefined, options.size, options.quality)
  if (result.b64Json) return { blob: base64ToBlob(result.b64Json) }
  if (result.remoteUrl) return { remoteUrl: result.remoteUrl }
  throw new Error('Runtime 未返回图片数据')
}
