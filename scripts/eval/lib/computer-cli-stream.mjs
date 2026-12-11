export const computerCliTools = new Set(['Computer', ...['Snapshot', 'Screenshot', 'Click', 'Type', 'Shortcut', 'Scroll', 'Move', 'WaitFor']
  .map(name => 'Computer' + name)])

/** Evaluation metadata only. Never return typed text, screen content or arbitrary arguments. */
export function safeComputerCall(call, expectedText) {
  const result = { name: computerCliTools.has(call.name) ? call.name : '<outside-desktop>' }
  if (typeof call.id === 'string' && /^[\w-]{1,100}$/.test(call.id)) result.id = call.id
  if (typeof call.firstDeltaMs === 'number') result.firstDeltaMs = call.firstDeltaMs
  let input
  try { input = JSON.parse(call.arguments || '{}') } catch { return { ...result, argumentsIncomplete: true } }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ...result, argumentsInvalid: true }
  if (typeof input.action === 'string' && (['windows', 'select', 'activate', 'status', 'stop',
    'snapshot', 'screenshot', 'click', 'type', 'scroll', 'move', 'shortcut', 'waitfor'].includes(input.action.toLowerCase()) ||
    computerCliTools.has(input.action))) result.action = input.action
  if (typeof input.window === 'string' && /^\d+$/.test(input.window)) result.window = input.window
  for (const key of ['loc', 'from_loc']) {
    let value = input[key]
    if (typeof value === 'string') { try { value = JSON.parse(value) } catch { value = undefined } }
    if (Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)) result[key] = value
  }
  if (Number.isInteger(input.label) || input.label === null || typeof input.label === 'string' && /^\d{1,8}$/.test(input.label)) result.label = input.label
  for (const key of ['use_vision', 'use_ui_tree', 'update_labels', 'clear', 'press_enter', 'drag'])
    if (typeof input[key] === 'boolean') result[key] = input[key]
  for (const key of ['button', 'clicks']) if (Object.hasOwn(input, key)) result[key] = input[key] === null ||
    typeof input[key] === 'boolean' || Number.isFinite(input[key]) ||
    typeof input[key] === 'string' && /^[\w -]{1,32}$/.test(input[key]) ? input[key] : '<invalid>'
  if (typeof input.text === 'string') {
    result.textLength = input.text.length
    result.textMatchesExpected = input.text === expectedText
  }
  return result
}

export function safeComputerHistory(messages, expectedText) {
  return messages.flatMap(message => message.role === 'assistant' ? message.tool_calls ?? [] : [])
    .slice(-24).map(call => safeComputerCall({ id: call.id, name: call.function?.name, arguments: call.function?.arguments }, expectedText))
}

/** Observe finish_reason before forwarding its chunk: consumers may then close a valid SSE stream. */
export function createComputerCliStreamObserver(expectedText, startedMs = performance.now()) {
  const decoder = new TextDecoder()
  const calls = new Map()
  let tail = '', completed = false, finishReason, usage, malformed = 0
  function line(value) {
    if (!value.startsWith('data:')) return
    const payload = value.slice(5).trim()
    if (!payload) return
    if (payload === '[DONE]') { completed = true; return }
    let data
    try { data = JSON.parse(payload) } catch { malformed++; return }
    if (data.usage) usage = { input: data.usage.prompt_tokens, output: data.usage.completion_tokens }
    const choice = data.choices?.[0]
    for (const call of choice?.delta?.tool_calls ?? []) {
      let record = calls.get(call.index ?? 0)
      if (!record) {
        record = { name: '', arguments: '', firstDeltaMs: Math.round(performance.now() - startedMs) }
        calls.set(call.index ?? 0, record)
      }
      if (call.id && !record.id) record.id = call.id
      record.name += call.function?.name ?? ''
      record.arguments += call.function?.arguments ?? ''
    }
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason) { completed = true; finishReason = choice.finish_reason }
  }
  return {
    get completed() { return completed },
    consume(chunk) {
      tail += decoder.decode(chunk, { stream: true })
      const lines = tail.split('\n'); tail = lines.pop() ?? ''
      for (const value of lines) line(value)
    },
    finish() { tail += decoder.decode(); if (tail) line(tail); tail = '' },
    snapshot() {
      return { calls: [...calls.values()].map(call => safeComputerCall(call, expectedText)),
        usage, streamCompleted: completed, finishReason, malformedSse: malformed }
    }
  }
}
