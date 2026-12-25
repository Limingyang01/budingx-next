import { createHash } from 'node:crypto'
import type { MessageBlock } from './events.js'
import type { ToolImage, ToolResult } from './tools.js'

export type ToolImageBlock = Extract<MessageBlock, { type: 'tool_image' }>

export const TOOL_IMAGE_MAX_BASE64 = 1_572_864
export const TOOL_IMAGE_MAX_EDGE = 1568

/** Validate the bounded input before decoding. Buffer.from alone accepts malformed base64. */
function imageHash(image: ToolImage): string | undefined {
  if (
    !image ||
    typeof image.data !== 'string' ||
    !image.data.length ||
    image.data.length > TOOL_IMAGE_MAX_BASE64 ||
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width < 1 ||
    image.height < 1 ||
    image.width > TOOL_IMAGE_MAX_EDGE ||
    image.height > TOOL_IMAGE_MAX_EDGE
  )
    return undefined
  const bytes = Buffer.from(image.data, 'base64')
  if (bytes.toString('base64') !== image.data) return undefined
  if (image.mediaType === 'image/png') {
    if (
      bytes.length < 33 ||
      !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== image.width ||
      bytes.readUInt32BE(20) !== image.height
    )
      return undefined
  } else if (image.mediaType === 'image/jpeg') {
    if (
      bytes.length < 4 ||
      bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
    )
      return undefined
  } else return undefined
  return createHash('sha256').update(bytes).digest('hex')
}

export function toolResultContent(result: ToolResult, callId: string, vision?: boolean) {
  if (typeof result === 'string' || !result.images?.length) {
    return { text: typeof result === 'string' ? result : result.text, images: [] as ToolImageBlock[] }
  }
  let text = result.text
  const images: ToolImageBlock[] = []
  if (vision === false) {
    return { text: text + '\n[图片未附加：当前模型不支持视觉输入]', images }
  }
  for (const image of result.images) {
    if (images.length >= 2) break
    const hash = imageHash(image)
    if (!hash) continue
    images.push({
      type: 'tool_image',
      id: images.length + 1,
      callId,
      mediaType: image.mediaType,
      data: image.data,
      width: image.width,
      height: image.height,
      sha256: hash,
      ...(typeof image.caption === 'string' ? { caption: image.caption.slice(0, 256) } : {})
    })
  }
  if (images.length) text += '\n[' + images.length + ' image(s) attached]'
  if (images.length < result.images.length) text += '\n[部分图片无效或超出上限，已省略]'
  return { text, images }
}

export function restoreImageBlocks(blocks: readonly MessageBlock[]): MessageBlock[] {
  const restored = blocks.filter(
    (block) =>
      block.type !== 'tool_image' || (typeof block.sha256 === 'string' && block.sha256 === imageHash(block))
  )
  return restored.map((block) => {
    if (block.type !== 'tool_result' || !block.imageCount) return block
    const remaining = restored.filter(
      (image) => image.type === 'tool_image' && image.callId === block.callId
    ).length
    if (remaining === block.imageCount) return block
    const content =
      block.content.replace(/\n\[\d+ image\(s\) attached\]/, '') +
      (remaining ? '\n[' + remaining + ' image(s) attached]' : '') +
      '\n[工具图片缺失或损坏，已省略]'
    return { ...block, content, imageCount: remaining }
  })
}
