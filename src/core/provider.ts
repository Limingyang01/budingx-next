// Provider port owned by Core (SP002 design §3.1/§3.4).
// The provider module implements this contract; Core never imports provider.

import type { ErrorClass, Usage } from './events.js'

export type FinishReason =
  | 'stop'
  | 'tool_calls'
  | 'length'
  | 'content_filter'
  | 'unknown'

export type ProviderError = {
  class: ErrorClass
  code: string
  message: string
  retryable: boolean
  status?: number
}

export type ToolSpec = {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

// Streaming tool call fragments, as emitted by OpenAI compatible gateways.
// `index` is optional: some gateways omit it on continuation fragments.
export type ToolFragment = {
  index?: number
  callId?: string
  nameDelta?: string
  argsDelta?: string
  argumentFormat?: 'object' | 'empty_object' | 'null'
}

export type ToolCall = {
  index: number
  id: string
  name: string
  arguments: string
  diagnostics?: {
    modelRequest: number
    argumentFragments: number
    argumentBytes: number
    argumentFormat: 'string' | 'object' | 'empty_object' | 'null' | 'omitted'
    placeholderDropped: boolean
  }
}

export type ToolCallError = {
  index: number
  code: string
  message: string
}

export type ApiToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/**
 * Multimodal user content part (SP007 MM-07). The OpenAI shape is the
 * canonical form; protocol adapters translate it (Anthropic image source
 * blocks). Pure-text requests keep using plain string content.
 */
export type ApiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type ApiMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ApiContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ApiToolCall[]; reasoning_content?: string }
  | { role: 'tool'; tool_call_id: string; content: string }

/** Reasoning effort exposed to the user (0.5.2 · /effort). */
export type ReasoningEffort = 'low' | 'medium' | 'high'
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'medium'

export type ChatRequest = {
  model: string
  diagnostics?: {
    httpAttempts?: number
    responseHeadersMs?: number
    wireBytes?: number
    wireEffort?: ReasoningEffort | 'omitted'
  }
  messages: ApiMessage[]
  tools?: ToolSpec[]
  stream?: boolean
  maxTokens?: number
  signal?: AbortSignal
  /** Requested reasoning effort; providers that do not support it ignore it. */
  reasoningEffort?: ReasoningEffort
}

export type ProviderEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | ({ type: 'tool_call_delta' } & ToolFragment)
  | { type: 'message_completed'; finishReason: FinishReason; usage?: Usage }
  | { type: 'usage'; usage: Usage }
  | {
      type: 'retry'
      attempt: number
      maxAttempts: number
      delayMs: number
      errorClass: ErrorClass
    }
  | { type: 'failed'; error: ProviderError }

export interface ModelProvider {
  readonly protocol?: 'openai-compatible' | 'anthropic'
  preserveToolReasoning?(model: string): boolean
  stream(request: ChatRequest): AsyncGenerator<ProviderEvent>
}
