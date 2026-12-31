// OpenAI compatible provider client (SP002 design §3.4, AC PS-03 … PS-06).
// Generic by design: base URL + key + model name, no vendor specific paths.
import { ERROR_CODES } from '../core/constants.js'
import { DEFAULT_REASONING_EFFORT } from '../core/provider.js'
import type { ErrorClass, Usage } from '../core/events.js'
import type {
  ChatRequest,
  FinishReason,
  ModelProvider,
  ProviderError,
  ProviderEvent,
  ToolSpec
} from '../core/provider.js'
import { classifyHttpStatus, providerError, sanitize } from './errors.js'
import { SseParser } from './sse.js'
import { setTimeout as wait } from 'node:timers/promises'

export async function readJsonLimited(
  response: Response,
  signal: AbortSignal,
  limit = 16384
): Promise<any> {
  if (!response.body) throw new Error('Missing response body')
  const reader = response.body.getReader()
  const abort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    let text = ''
    const decoder = new TextDecoder()
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) break
      text += decoder.decode(chunk.value, { stream: true })
      if (text.length > limit) throw new Error('Response exceeds JSON size limit')
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    signal.removeEventListener('abort', abort)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function responseErrorClass(status: number, payload: any): ErrorClass {
  const code = String(payload?.error?.code ?? payload?.error?.type ?? '').toLowerCase()
  if (status === 400 || status === 422) {
    if (/context.*(length|limit|overflow)|too_many_tokens/.test(code))
      return 'context_overflow'
    if (/unsupported.*tool|tool.*(unsupported|not_supported)/.test(code))
      return 'tool_unsupported'
  }
  return classifyHttpStatus(status)
}

export type ProviderLimits = {
  eventBufferBytes: number
  maxResponseChars: number
  connectTimeoutMs: number
  idleStreamTimeoutMs: number
  maxAttempts: number
}

export const DEFAULT_LIMITS: ProviderLimits = {
  eventBufferBytes: 1048576,
  maxResponseChars: 65536,
  connectTimeoutMs: 30000,
  idleStreamTimeoutMs: 120000,
  maxAttempts: 5
}

export type ProviderOptions = {
  baseUrl: string
  apiKey?: string
  limits?: Partial<ProviderLimits>
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** SP012 0.12.2：Anthropic 缓存断点开关（默认 auto＝开启）；off 或 BUDINGX_PROMPT_CACHE=off 关闭。 */
  promptCache?: 'auto' | 'off'
  /** SP012 0.12.2：OpenAI 兼容路径显式开启时发送稳定 prompt_cache_key（会话身份）。 */
  promptCacheKey?: string
}

export type ProbeProfile = {
  baseUrl: string
  model: string
  apiKey?: string
}

export type ProbeOptions = {
  signal?: AbortSignal
  tools?: boolean
  timeoutMs?: number
  limits?: Partial<ProviderLimits>
  fetchImpl?: typeof fetch
}

export type ProbeResult = {
  ok: boolean
  errorClass?: ErrorClass
  message: string
  supportsTools?: boolean
  reasoningOnly?: boolean
}

class IdleTimeoutError extends Error {
  code = ERROR_CODES.providerIdleTimeout
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

export function backoffDelay(attempt: number): number {
  const base = Math.min(500 * 2 ** (attempt - 1), 8000)
  const jitter = base * 0.2 * (Math.random() * 2 - 1)
  return Math.max(50, Math.round(base + jitter))
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(header)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}

function finishReasonOf(value: unknown): FinishReason {
  switch (value) {
    case 'stop':
      return 'stop'
    case 'tool_calls':
      return 'tool_calls'
    case 'length':
      return 'length'
    case 'content_filter':
      return 'content_filter'
    default:
      return 'unknown'
  }
}

function toolSpecs(tools: ToolSpec[] | undefined) {
  if (!tools || tools.length === 0) return undefined
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: 'object', properties: {} }
    }
  }))
}

function miniMaxModel(baseUrl: string, model: string): boolean {
  let host: string
  try { host = new URL(baseUrl).hostname }
  catch { return false }
  return /^(api\.minimax\.(cn|io)|api\.minimaxi\.com)$/.test(host) &&
    /^minimax-m3(?:\.1-flash(?:-preview)?)?$/i.test(model)
}

function miniMaxDefaultEffort(model: string) {
  return /^minimax-m3\.1-flash/i.test(model) ? DEFAULT_REASONING_EFFORT : undefined
}

function miniMaxProbeParameters(model: string) {
  return {
    max_completion_tokens: 512,
    reasoning_split: true,
    reasoning_effort: miniMaxDefaultEffort(model)
  }
}

export function createOpenAiProvider(options: ProviderOptions): ModelProvider {
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const fetchImpl = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? defaultSleep
  const secrets = options.apiKey ? [options.apiKey] : []

  async function readWithIdleTimeout(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    ms: number,
    controller: AbortController
  ) {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort()
            reject(new IdleTimeoutError('Provider stream stalled'))
          }, ms)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function* attempt(
    request: ChatRequest,
    context: { retryAfter?: number }
  ): AsyncGenerator<ProviderEvent> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      stream: request.stream !== false
    }
    // 观测用量：OpenAI 兼容端点默认不在流式响应里回 usage，需要显式请求。
    // 不支持的端点会在下面按 400 回退一次，不影响正常对话。
    const wantUsage = body.stream === true
    if (wantUsage) body.stream_options = { include_usage: true }
    const miniMax = miniMaxModel(options.baseUrl, request.model)
    if (miniMax) body.reasoning_split = true
    const effort = request.reasoningEffort ?? miniMaxDefaultEffort(request.model)
    if (effort !== undefined) body.reasoning_effort = effort
    if (request.maxTokens !== undefined) {
      body[miniMax ? 'max_completion_tokens' : 'max_tokens'] = request.maxTokens
    }
    const specs = toolSpecs(request.tools)
    if (specs) body.tools = specs
    // SP012 0.12.2：仅在档案显式提供稳定会话 key 时发送；默认不发，避免网关 400。
    if (options.promptCacheKey) body.prompt_cache_key = options.promptCacheKey

    const controller = new AbortController()
    const signals: AbortSignal[] = [controller.signal]
    if (request.signal) signals.push(request.signal)
    const combined = AbortSignal.any(signals)

    let response: Response
    let firstError: unknown
    const connectTimer = setTimeout(() => controller.abort(), limits.connectTimeoutMs)
    const send = async (): Promise<Response> => {
      const payload = JSON.stringify(body)
      const metrics = request.diagnostics
      if (metrics) {
        metrics.httpAttempts = (metrics.httpAttempts ?? 0) + 1
        metrics.wireBytes = Buffer.byteLength(payload)
        metrics.wireEffort = body.reasoning_effort === undefined ? 'omitted' : effort
        delete metrics.responseHeadersMs
      }
      const started = performance.now()
      const reply = await fetchImpl(`${options.baseUrl}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        signal: combined,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {})
        },
        body: payload
      })
      if (metrics) metrics.responseHeadersMs = Math.round(performance.now() - started)
      return reply
    }
    try {
      response = await send()
      while (response.status === 400 && (body.stream_options || body.reasoning_effort)) {
        let rejectedEffort = false
        if (body.stream_options && body.reasoning_effort) {
          const payload = await readJsonLimited(response, combined).catch(() => undefined)
          combined.throwIfAborted()
          if (responseErrorClass(400, payload) !== 'bad_request') {
            firstError = payload
            break
          }
          rejectedEffort = payload?.error?.param === 'reasoning_effort' ||
            /\breasoning_effort\b/i.test(String(payload?.error?.message ?? payload?.message ?? ''))
        } else await response.body?.cancel().catch(() => {})
        if (!body.stream_options || rejectedEffort) delete body.reasoning_effort
        else delete body.stream_options
        response = await send()
      }
    } catch (error) {
      clearTimeout(connectTimer)
      if (request.signal?.aborted) {
        yield {
          type: 'failed',
          error: providerError('aborted', 'Request cancelled by the user', {
            code: ERROR_CODES.providerAborted,
            secrets
          })
        }
        return
      }
      const timedOut = controller.signal.aborted
      const errorClass: ErrorClass = timedOut ? 'timeout' : 'network'
      yield {
        type: 'failed',
        error: providerError(
          errorClass,
          timedOut
            ? 'Connection timed out; check the endpoint and network'
            : 'Connection failed; check endpoint and network',
          { secrets }
        )
      }
      return
    }
    clearTimeout(connectTimer)

    if (!response.ok) {
      let payload
      try {
        payload = firstError ?? await readJsonLimited(
          response,
          AbortSignal.any([combined, AbortSignal.timeout(limits.idleStreamTimeoutMs)])
        )
      } catch {
        /* Fall back to HTTP classification, never echo response text. */
      }
      context.retryAfter = parseRetryAfter(response.headers.get('retry-after'))
      const errorClass = responseErrorClass(response.status, payload)
      // 0.13.4：把服务端给出的脱敏原因带出来（截断），否则 400 只剩通用文案无法排查。
      const reason = typeof payload?.error?.message === 'string' ? payload.error.message
        : typeof payload?.message === 'string' ? payload.message : undefined
      const message = miniMax && response.status === 422 &&
        payload?.error?.message === 'input new_sensitive (1026)'
        ? 'Provider rejected the input under its content policy (MiniMax 1026)'
        : `Provider HTTP ${response.status}; check credentials, model and endpoint` +
          (reason ? ' — ' + sanitize(String(reason).slice(0, 240), secrets) : '')
      yield {
        type: 'failed',
        error: providerError(
          errorClass,
          message,
          { status: response.status, secrets }
        )
      }
      return
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (!response.body || !contentType.includes('text/event-stream')) {
      await response.body?.cancel().catch(() => {})
      yield {
        type: 'failed',
        error: providerError('invalid_stream', 'Provider did not return an SSE stream', {
          code: ERROR_CODES.providerInvalidStream,
          secrets
        })
      }
      return
    }

    const parser = new SseParser(limits.eventBufferBytes)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let total = 0
    let received = false
    let finishReason: FinishReason | undefined
    // SP004/SP005 观测：真实端点建议在流末尾单独回一条 usage 帧。
    let usage: Usage | undefined
    type WireUsage = {
      prompt_tokens?: number
      completion_tokens?: number
      total_tokens?: number
      prompt_cache_hit_tokens?: number
      prompt_cache_miss_tokens?: number
      prompt_tokens_details?: { cached_tokens?: number } | null
      input_tokens_details?: { cached_tokens?: number } | null
    }
    let wireUsage: WireUsage = {}
    let done = false
    const pending: ProviderEvent[] = []

    const handleFrame = (data: string): boolean => {
      if (data.trim() === '[DONE]') {
        done = true
        return true
      }
      let payload: {
        error?: unknown
        usage?: WireUsage | null
        choices?: {
          delta?: {
            content?: unknown
            reasoning_content?: unknown
            reasoning?: unknown
            tool_calls?: {
              index?: number
              id?: string
              function?: { name?: string; arguments?: string | Record<string, unknown> }
            }[]
          }
          finish_reason?: unknown
        }[]
      }
      try {
        payload = JSON.parse(data)
      } catch {
        throw providerError('invalid_stream', 'Malformed or invalid provider event', {
          code: ERROR_CODES.providerInvalidStream,
          secrets
        })
      }
      if (!payload || payload.error) {
        throw providerError('bad_request', 'Provider reported an error', { secrets })
      }
      if (payload.usage) {
        // Gateway frames can report input and output separately. Merge raw snapshots
        // within this request so a completion-only frame cannot erase cache data.
        wireUsage = { ...wireUsage, ...payload.usage }
        const count = (value: unknown): number | undefined =>
          typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
        const nativeHit = count(wireUsage.prompt_cache_hit_tokens)
        const nativeMiss = count(wireUsage.prompt_cache_miss_tokens)
        const nativeTotal = nativeHit !== undefined && nativeMiss !== undefined ? count(nativeHit + nativeMiss) : undefined
        const prompt = count(wireUsage.prompt_tokens) ?? nativeTotal
        const reportedRead = nativeHit !== undefined && (nativeTotal === undefined || nativeTotal === prompt)
          ? nativeHit
          : count(wireUsage.prompt_tokens_details?.cached_tokens) ?? count(wireUsage.input_tokens_details?.cached_tokens)
        const cached = prompt !== undefined && reportedRead !== undefined && reportedRead <= prompt ? reportedRead : undefined
        const output = count(wireUsage.completion_tokens)
        const total = count(wireUsage.total_tokens)
        if (prompt !== undefined || output !== undefined || total !== undefined) {
          usage = {
            ...(prompt === undefined ? {} : { inputTokens: prompt - (cached ?? 0) }),
            ...(cached === undefined ? {} : { cacheReadTokens: cached }),
            ...(output === undefined ? {} : { outputTokens: output }),
            ...(total === undefined ? {} : { totalTokens: total })
          }
          pending.push({ type: 'usage', usage })
        }
      }
      const choice = payload.choices?.[0]
      const delta = choice?.delta
      if (typeof delta?.content === 'string' && delta.content) {
        total += delta.content.length
        if (total > limits.maxResponseChars) {
          throw providerError(
            'context_overflow',
            'Answer exceeds the configured response limit',
            { code: ERROR_CODES.providerResponseTooLong, secrets }
          )
        }
        received = true
        pending.push({ type: 'text_delta', text: delta.content })
      }
      const thinking = delta?.reasoning_content ?? delta?.reasoning
      if (typeof thinking === 'string' && thinking) {
        total += thinking.length
        if (total > limits.maxResponseChars)
          throw providerError(
            'context_overflow',
            'Answer exceeds the configured response limit',
            { code: ERROR_CODES.providerResponseTooLong, secrets }
          )
        received = true
        pending.push({ type: 'thinking_delta', text: thinking })
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const call of delta.tool_calls) {
          const raw = call.function?.arguments
          const argsDelta = raw == null || typeof raw === 'string' ? raw : JSON.stringify(raw)
          total +=
            (argsDelta?.length ?? 0) +
            (call.function?.name?.length ?? 0) +
            (call.id?.length ?? 0)
          if (total > limits.maxResponseChars)
            throw providerError(
              'context_overflow',
              'Answer exceeds the configured response limit',
              { code: ERROR_CODES.providerResponseTooLong, secrets }
            )
          received = true
          pending.push({
            type: 'tool_call_delta',
            ...(typeof call.index === 'number' ? { index: call.index } : {}),
            callId: call.id,
            nameDelta: call.function?.name,
            argsDelta,
            ...(raw === null ? { argumentFormat: 'null' as const } :
              typeof raw === 'object' ? { argumentFormat: 'object' as const } : {})
          })
        }
      }
      if (choice?.finish_reason) {
        finishReason = finishReasonOf(choice.finish_reason)
        received = true
      }
      return false
    }

    try {
      while (!done) {
        const chunk = await readWithIdleTimeout(
          reader,
          limits.idleStreamTimeoutMs,
          controller
        )
        if (chunk.done) {
          for (const frame of parser.end()) {
            if (handleFrame(frame.data)) break
          }
          break
        }
        let frames
        try {
          frames = parser.push(decoder.decode(chunk.value, { stream: true }))
        } catch (error) {
          yield {
            type: 'failed',
            error: providerError('invalid_stream', 'Provider event exceeds size limit', {
              code:
                error && typeof error === 'object' && 'code' in error
                  ? String((error as { code: string }).code)
                  : ERROR_CODES.providerEventTooLarge,
              secrets
            })
          }
          return
        }
        for (const frame of frames) {
          handleFrame(frame.data)
          if (done) break
        }
        while (pending.length > 0) {
          const event = pending.shift() as ProviderEvent
          yield event
        }
      }
      while (pending.length > 0) {
        const event = pending.shift() as ProviderEvent
        yield event
      }
    } catch (error) {
      if (request.signal?.aborted) {
        yield {
          type: 'failed',
          error: providerError('aborted', 'Request cancelled by the user', {
            code: ERROR_CODES.providerAborted,
            secrets
          })
        }
        return
      }
      if (error instanceof IdleTimeoutError) {
        yield {
          type: 'failed',
          error: providerError('timeout', error.message, {
            code: ERROR_CODES.providerIdleTimeout,
            secrets
          })
        }
        return
      }
      if (error && typeof error === 'object' && 'class' in error && 'code' in error) {
        yield { type: 'failed', error: error as ProviderError }
        return
      }
      yield {
        type: 'failed',
        error: providerError('network', 'Connection failed while streaming', { secrets })
      }
      return
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }

    if (!done && !finishReason) {
      yield {
        type: 'failed',
        error: providerError(
          'invalid_stream',
          'Provider stream incomplete or truncated',
          {
            code: ERROR_CODES.providerInvalidStream,
            secrets
          }
        )
      }
      return
    }
    if (!received) {
      yield {
        type: 'failed',
        error: providerError('invalid_stream', 'Provider returned no content', {
          code: ERROR_CODES.providerInvalidStream,
          secrets
        })
      }
      return
    }
    yield {
      type: 'message_completed',
      finishReason: finishReason ?? 'stop',
      ...(usage ? { usage } : {})
    }
  }

  return {
    protocol: 'openai-compatible',
    preserveToolReasoning: (model) => miniMaxModel(options.baseUrl, model),
    async *stream(request: ChatRequest): AsyncGenerator<ProviderEvent> {
      let attemptNumber = 0
      while (attemptNumber < limits.maxAttempts) {
        attemptNumber++
        const context: { retryAfter?: number } = {}
        let emitted = false
        let retryDelay: number | undefined
        let retryClass: ErrorClass | undefined
        for await (const event of attempt(request, context)) {
          if (event.type === 'failed') {
            if (event.error.retryable && !emitted && attemptNumber < limits.maxAttempts) {
              retryDelay = context.retryAfter ?? backoffDelay(attemptNumber)
              retryClass = event.error.class
              break
            }
            yield event
            return
          }
          emitted = true
          yield event
        }
        if (retryDelay === undefined) return
        yield {
          type: 'retry',
          attempt: attemptNumber,
          maxAttempts: limits.maxAttempts,
          delayMs: retryDelay,
          errorClass: retryClass as ErrorClass
        }
        try {
          if (options.sleep) {
            request.signal?.throwIfAborted()
            await sleep(retryDelay)
            request.signal?.throwIfAborted()
          } else {
            await wait(Math.min(retryDelay, 2147483647), undefined, {
              signal: request.signal
            })
          }
        } catch {
          yield {
            type: 'failed',
            error: providerError('aborted', 'Request cancelled by the user', { secrets })
          }
          return
        }
      }
    }
  }
}

export type ModelMetadata = {
  id: string
  /** Context window in tokens when the endpoint reports one. */
  contextWindow?: number
}

/** Largest context window we trust from a provider payload. */
const MAX_TRUSTED_CONTEXT_WINDOW = 10_000_000

/**
 * Read the context window a provider advertises for one model. Several
 * OpenAI-compatible gateways use different field names for the same fact, so
 * the common ones are accepted. Non-integer or out-of-range values are ignored
 * rather than clamped, because a wrong window silently breaks budgeting.
 */
function contextWindowOf(model: unknown): number | undefined {
  if (!model || typeof model !== 'object') return undefined
  const record = model as Record<string, unknown>
  const candidates = [
    record.context_length,
    record.context_window,
    record.max_input_tokens,
    record.max_context_length
  ]
  for (const candidate of candidates) {
    if (typeof candidate !== 'number') continue
    if (!Number.isInteger(candidate) || candidate <= 0) continue
    if (candidate > MAX_TRUSTED_CONTEXT_WINDOW) continue
    return candidate
  }
  return undefined
}

/**
 * Fetch the model list together with the context window each model reports.
 * Same endpoint and credentials as {@link discoverModels}; kept separate so the
 * plain id list keeps its existing shape for every other consumer.
 */
export async function discoverModelMetadata(
  endpoint: string,
  apiKey: string,
  options: Pick<ProbeOptions, 'signal' | 'timeoutMs' | 'fetchImpl'> = {}
): Promise<ModelMetadata[]> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10000)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  const response = await (options.fetchImpl ?? fetch)(endpoint, {
    method: 'GET',
    redirect: 'error',
    signal,
    headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {}
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${response.status}`)
  }
  const payload = await readJsonLimited(response, signal, 4 * 1024 * 1024)
  const models = Array.isArray(payload?.data)
    ? payload.data
    : payload?.data?.models ?? payload?.output?.models
  if (!Array.isArray(models)) throw new Error('Invalid model list')
  const result: ModelMetadata[] = []
  const seen = new Set<string>()
  for (const model of models) {
    const id = model?.id ?? model?.model_id ?? model?.modelId ?? model?.model
    if (typeof id !== 'string' || !id.trim() || id.length > 256) continue
    if (/[\x00-\x1f\x7f]/.test(id)) continue
    if (seen.has(id)) continue
    seen.add(id)
    const contextWindow = contextWindowOf(model)
    result.push(contextWindow === undefined ? { id } : { id, contextWindow })
  }
  return result
}

export async function discoverModels(
  endpoint: string,
  apiKey: string,
  options: Pick<ProbeOptions, 'signal' | 'timeoutMs' | 'fetchImpl'> = {}
): Promise<string[]> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10000)
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
  const response = await (options.fetchImpl ?? fetch)(endpoint, {
    method: 'GET',
    redirect: 'error',
    signal,
    headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {}
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${response.status}`)
  }
  const payload = await readJsonLimited(response, signal, 4 * 1024 * 1024)
  const models = Array.isArray(payload?.data)
    ? payload.data
    : payload?.data?.models ?? payload?.output?.models
  if (!Array.isArray(models)) throw new Error('Invalid model list')
  const keys = new Set<string>()
  for (const model of models) {
    const id = model?.id ?? model?.model_id ?? model?.modelId ?? model?.model
    if (typeof id === 'string' && id.trim() && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id)) {
      keys.add(id)
    }
  }
  return [...keys]
}

export async function probe(
  profile: ProbeProfile,
  options: ProbeOptions = {}
): Promise<ProbeResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const secrets = profile.apiKey ? [profile.apiKey] : []
  const timeoutMs = options.timeoutMs ?? 10000
  const miniMax = miniMaxModel(profile.baseUrl, profile.model)

  const call = async (body: Record<string, unknown>) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
    try {
      const response = await fetchImpl(`${profile.baseUrl}/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/json',
          ...(profile.apiKey ? { Authorization: `Bearer ${profile.apiKey}` } : {})
        },
        body: JSON.stringify(body)
      })
      let payload
      try {
        payload = await readJsonLimited(response, signal)
      } catch {
        if (controller.signal.aborted)
          throw providerError('timeout', 'Provider probe timed out')
        if (response.ok)
          throw providerError('invalid_stream', 'Provider returned an invalid response')
      }
      return { response, payload }
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    const { response, payload } = await call({
      model: profile.model,
      messages: [{ role: 'user', content: 'ok' }],
      ...(miniMax ? miniMaxProbeParameters(profile.model) : { max_tokens: 1 }),
      stream: false
    })
    if (!response.ok) {
      const errorClass = responseErrorClass(response.status, payload)
      return {
        ok: false,
        errorClass,
        message: sanitize(
          `Provider HTTP ${response.status}; check credentials, model and endpoint`,
          secrets
        )
      }
    }
    const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
    const reasoningOnly = miniMax && choice?.finish_reason === 'length' &&
      !choice.message?.content && typeof choice.message?.reasoning_content === 'string' &&
      Boolean(choice.message.reasoning_content.trim())
    if (payload?.error || (typeof choice?.message?.content !== 'string' && !reasoningOnly)) {
      return {
        ok: false,
        errorClass: 'invalid_stream',
        message: 'Provider response is not a chat completion'
      }
    }
    if (!options.tools) {
      return reasoningOnly
        ? { ok: true, reasoningOnly: true, message: 'Provider reachable; the probe returned reasoning without an answer' }
        : { ok: true, message: 'Provider reachable' }
    }
    const { response: toolResponse, payload: toolPayload } = await call({
      model: profile.model,
      messages: [{ role: 'user', content: 'ok' }],
      ...(miniMax ? miniMaxProbeParameters(profile.model) : { max_tokens: 64 }),
      stream: false,
      tool_choice: { type: 'function', function: { name: 'echo' } },
      tools: [
        {
          type: 'function',
          function: {
            name: 'echo',
            description: 'Echo the input back.',
            parameters: { type: 'object', properties: {} }
          }
        }
      ]
    })
    if (!toolResponse.ok) {
      return {
        ok: false,
        errorClass: responseErrorClass(toolResponse.status, toolPayload),
        message: sanitize(
          `Provider HTTP ${toolResponse.status}; tool capability check failed`,
          secrets
        )
      }
    }
    const calls = toolPayload?.choices?.[0]?.message?.tool_calls
    const valid =
      Array.isArray(calls) &&
      calls.some((c: any) => {
        if (
          !c.id ||
          c.type !== 'function' ||
          c.function?.name !== 'echo' ||
          typeof c.function.arguments !== 'string'
        )
          return false
        try {
          JSON.parse(c.function.arguments)
          return true
        } catch {
          return false
        }
      })
    if (!valid)
      return {
        ok: false,
        errorClass: 'tool_unsupported',
        message: 'Provider did not return the requested tool call',
        supportsTools: false
      }
    return { ok: true, message: 'Provider reachable', supportsTools: true }
  } catch (error) {
    return {
      ok: false,
      errorClass:
        error && typeof error === 'object' && 'class' in error
          ? (error as ProviderError).class
          : error instanceof Error && error.name === 'AbortError'
            ? 'timeout'
            : 'network',
      message: sanitize(
        error instanceof Error ? error.message : 'Connection failed',
        secrets
      )
    }
  }
}
