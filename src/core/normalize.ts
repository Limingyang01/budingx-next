// Message normalization for the provider boundary (SP002 design §3.3).
import type { ApiContentPart, ApiMessage } from './provider.js'
import type { Message, MessageBlock } from './events.js'

const SYNTHETIC_TOOL_RESULT = '[tool call did not complete]'

// The display projection is not a valid example of how to invoke the tool.
// This also handles restored transcripts that predate the per-turn input cache.
export function modelToolInput(name: string, input: unknown): unknown {
  if ((name === 'Computer' || name.startsWith('computer_') || name.startsWith('windows_computer_use_')) &&
      input && typeof input === 'object' && Object.hasOwn(input, 'redactedFields')) {
    const copy = { ...input } as Record<string, unknown>
    delete copy.redactedFields
    return copy
  }
  return input ?? {}
}

function textOf(blocks: MessageBlock[]): string {
  return blocks
    .filter((block): block is Extract<MessageBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

export function normalizeForApi(
  messages: Message[],
  preserveToolReasoning?: (message: Message) => boolean,
  vision = true,
  turnInputs?: WeakMap<MessageBlock, string>,
  privateResults?: WeakMap<MessageBlock, string>
): ApiMessage[] {
  const result: ApiMessage[] = []
  type ImageBlock = Extract<MessageBlock, { type: 'tool_image' }>
  const batch = new Map<string, { answered: boolean; images: ImageBlock[] }>()
  function flushToolBatch(): void {
    const parts: ApiContentPart[] = []
    for (const [callId, entry] of batch) {
      if (!entry.answered) result.push({ role: 'tool', tool_call_id: callId, content: SYNTHETIC_TOOL_RESULT })
      for (const image of entry.images) {
        const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
          .replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        const caption = image.caption ? ' caption="' + escape(image.caption) + '"' : ''
        parts.push({ type: 'text', text: '<tool_image call_id="' + escape(callId) + '"' + caption + '/>' })
        if (vision) parts.push({ type: 'image_url', image_url: { url: 'data:' + image.mediaType + ';base64,' + image.data } })
        else parts.push({ type: 'text', text: '[当前请求仅发送文字，工具图片已省略]' })
      }
    }
    if (parts.length) result.push({ role: 'user', content: parts })
    batch.clear()
  }

  for (const message of messages) {
    if (message.role !== 'tool') flushToolBatch()
    if (message.role === 'user') {
      // Context references (SP003 AC FC-04) are wrapped separately so file
      // content never blurs into the user's own words.
      const contextBlocks = message.blocks.filter(
        (block): block is Extract<MessageBlock, { type: 'context' }> =>
          block.type === 'context'
      )
      const text = textOf(message.blocks)
      // Skills arrive as context blocks so the body reaches the model without
      // being rendered as something the user typed (SP009 skill display).
      const prefix = contextBlocks
        .map((block) =>
          block.source.startsWith('skill:')
            ? `<skill name="${block.source.slice('skill:'.length)}">\n${block.content}\n</skill>`
            : `<file_context source="${block.source}">\n${block.content}\n</file_context>`
        )
        .join('\n\n')
      const combined = prefix ? `${prefix}\n\n${text}` : text
      // SP007 MM-07: user images become OpenAI-shaped content parts
      // (text first, images after). The pure-text path stays byte-identical.
      const images = message.blocks.filter(
        (block): block is Extract<MessageBlock, { type: 'image' }> => block.type === 'image'
      )
      if (images.length === 0) {
        result.push({ role: 'user', content: combined })
      } else if (!vision) {
        result.push({ role: 'user', content: [combined, `[当前请求仅发送文字，省略历史图片 ${images.length} 张]`].filter(Boolean).join('\n') })
      } else {
        const parts: ApiContentPart[] = []
        if (combined) parts.push({ type: 'text', text: combined })
        for (const image of images) {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${image.mediaType};base64,${image.data}` }
          })
        }
        result.push({ role: 'user', content: parts })
      }
      continue
    }
    if (message.role === 'tool') {
      for (const block of message.blocks) {
        if (block.type !== 'tool_result') continue
        // Orphan tool results (no matching tool call) never reach the model.
        const entry = batch.get(block.callId)
        if (!entry || entry.answered) continue
        entry.answered = true
        entry.images = message.blocks.filter((image): image is ImageBlock => image.type === 'tool_image' && image.callId === block.callId)
        const content = block.isError && !block.content.startsWith('<tool_use_error>')
          ? '<tool_use_error>' + block.content + '</tool_use_error>'
          : block.content
        result.push({ role: 'tool', tool_call_id: block.callId, content: privateResults?.get(block) ?? content })
      }
      continue
    }
    // assistant
    const toolCalls: { id: string; type: 'function'; function: { name: string; arguments: string } }[] = []
    for (const block of message.blocks) {
      if (block.type !== 'tool_use') continue
      if (batch.has(block.id)) continue
      batch.set(block.id, { answered: false, images: [] })
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: turnInputs?.get(block) ?? JSON.stringify(modelToolInput(block.name, block.input))
        }
      })
    }
    const text = textOf(message.blocks)
    if (toolCalls.length > 0) {
      const reasoning = preserveToolReasoning?.(message)
        ? message.blocks
            .filter((block): block is Extract<MessageBlock, { type: 'thinking' }> => block.type === 'thinking')
            .map((block) => block.text)
            .join('')
        : ''
      result.push({
        role: 'assistant',
        content: text || null,
        tool_calls: toolCalls,
        ...(reasoning ? { reasoning_content: reasoning } : {})
      })
    } else if (text) {
      result.push({ role: 'assistant', content: text })
    }
  }

  // Tool calls without a result get a synthetic error result so the model
  // never sees a dangling tool_use.
  flushToolBatch()
  return result
}
