import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Persist HTTP debits before dispatch, including attempts that never produce a task receipt. */
export function createLiveBudget(dir, { maxRequests, maxCost, price }, resume) {
  const file = join(dir, 'budget.json')
  if (resume && !existsSync(file)) throw new Error('拒绝续跑：缺少累计预算回执')
  const state = resume
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { requestsUsed: 0, tokens: 0, pendingUsage: false }
  state.estimatedTokens ??= 0
  if (![state.requestsUsed, state.tokens, state.estimatedTokens].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      typeof state.pendingUsage !== 'boolean') {
    throw new Error('拒绝续跑：累计预算回执损坏')
  }
  const save = () => {
    const temporary = file + '.tmp'
    writeFileSync(temporary, JSON.stringify(state) + '\n', 'utf8')
    renameSync(temporary, file)
  }
  save()

  const enforceCost = Number.isFinite(maxCost)
  const costUsed = (additionalTokens = 0) => price === undefined ? null
    : (state.tokens + state.estimatedTokens + additionalTokens) / 1000 * price
  const stopReason = () => {
    if (state.requestsUsed >= maxRequests) return 'requests'
    if (maxCost === 0 || (enforceCost && costUsed() >= maxCost)) return 'cost'
    if (enforceCost && state.pendingUsage) return 'cost-usage'
    return undefined
  }
  let denied
  let taskStart = state.requestsUsed
  let taskRequestCap = Infinity
  let outputCap
  let inFlightReservation

  function requestReservation(body) {
    if (typeof body !== 'string') return undefined
    try {
      const payload = JSON.parse(body)
      const limit = payload.max_completion_tokens ?? payload.max_tokens
      if (Number.isSafeInteger(limit) && limit > 0 && limit <= outputCap) {
        return Buffer.byteLength(body, 'utf8') + limit
      }
    } catch {
      // An unrecognized payload cannot support a bounded estimate.
    }
  }

  return {
    stopReason,
    startTask(maxRequests, { maxOutputTokens } = {}) {
      denied = undefined
      taskStart = state.requestsUsed
      taskRequestCap = maxRequests ?? Infinity
      outputCap = enforceCost ? maxOutputTokens : undefined
    },
    settleCancelledRequest() {
      if (!state.pendingUsage || inFlightReservation === undefined) return
      state.estimatedTokens += inFlightReservation
      state.pendingUsage = false
      inFlightReservation = undefined
      save()
    },
    taskBudgetExceeded() {
      return denied ?? (enforceCost && costUsed() > maxCost ? 'cost' : undefined)
    },
    summary() {
      return {
        maxRequests, maxCost, pricePerThousandTokens: price, requestsUsed: state.requestsUsed,
        costUsed: costUsed(), tokens: state.tokens, estimatedTokens: state.estimatedTokens,
        stopped: stopReason() !== undefined, stopReason: stopReason()
      }
    },
    async fetch(input, init) {
      let reason = stopReason() ?? (state.requestsUsed - taskStart >= taskRequestCap ? 'requests' : undefined)
      let reservation
      if (!reason && outputCap !== undefined) {
        // Text payload bytes plus the transmitted output cap estimate an interrupted request.
        reservation = requestReservation(init?.body)
        if (reservation === undefined) reason = 'cost-usage'
        else if (costUsed(reservation) > maxCost) reason = 'cost'
      }
      if (reason) {
        denied = reason
        throw new Error('Evaluation batch budget exhausted: ' + reason)
      }
      init?.signal?.throwIfAborted()
      state.requestsUsed++
      state.pendingUsage = enforceCost
      inFlightReservation = reservation
      save()
      const response = await fetch(input, init)
      if (!response.ok && state.pendingUsage) {
        state.pendingUsage = false
        inFlightReservation = undefined
        save()
      }
      return response
    },
    meter(provider) {
      return {
        preserveToolReasoning: provider.preserveToolReasoning?.bind(provider),
        async *stream(request) {
          const bounded = outputCap === undefined ? request
            : { ...request, maxTokens: Math.min(request.maxTokens ?? outputCap, outputCap) }
          for await (const event of provider.stream(bounded)) {
            if (event.type === 'message_completed' && event.usage &&
                [event.usage.inputTokens, event.usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) {
              state.tokens += event.usage.inputTokens + event.usage.outputTokens
              state.pendingUsage = false
              inFlightReservation = undefined
              save()
            }
            yield event
          }
        }
      }
    }
  }
}
