import { deriveModelPng } from './png.js'

// 产品图片通道上限（core/tool-images.ts）：模型可接收的最大边与 base64 长度。
const MODEL_MAX_EDGE = 1568
const MODEL_MAX_ENCODED = 1_572_864

/** 判定结果里是否仍有超出产品图片通道的 PNG（用于重取一次更大压缩）。 */
export function oversizedImage(raw: unknown): boolean {
  const content = (raw as { content?: unknown[] } | null)?.content
  if (!Array.isArray(content)) return false
  for (const block of content) {
    const item = block as { type?: string; mimeType?: string; data?: unknown }
    if (item.type !== 'image' || item.mimeType !== 'image/png' || typeof item.data !== 'string') continue
    if (item.data.length > MODEL_MAX_ENCODED) return true
    const bytes = Buffer.from(item.data, 'base64')
    if (bytes.length < 24 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') return true
    if (bytes.readUInt32BE(16) > MODEL_MAX_EDGE || bytes.readUInt32BE(20) > MODEL_MAX_EDGE) return true
  }
  return false
}

/**
 * wincu 按自身默认输出截图（宽 1600px）；产品图片通道上限为 1568px/1.5MB base64。
 * 用产品已有的 deriveModelPng（与粘贴图片同一管线）把图压到通道预算内，
 * 不修改引擎参数，也不影响 wincu 自己在 DSH 里的 file 模式。
 */
export function normalizeToolImages(raw: unknown): unknown {
  const result = raw as { content?: unknown[] } | null
  if (!result || !Array.isArray(result.content)) return raw
  let changed = false
  const content = result.content.map(block => {
    const item = block as { type?: string; mimeType?: string; data?: unknown }
    if (item.type !== 'image' || item.mimeType !== 'image/png' || typeof item.data !== 'string') return block
    try {
      const derived = deriveModelPng(Buffer.from(item.data, 'base64'), MODEL_MAX_EDGE, MODEL_MAX_ENCODED)
      const data = derived.toString('base64')
      if (data === item.data) return block
      changed = true
      return { ...item, data }
    } catch {
      return block
    }
  })
  return changed ? { ...result, content } : raw
}
