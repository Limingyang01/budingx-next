import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Persist HTTP debits before dispatch, including attempts that never produce a task receipt. */
export function createLiveBudget(dir, { maxRequests, maxCost, price }, resume) {
  const file = join(dir, 'budget.json')
  if (resume && !existsSync(file)) throw new Error('拒绝续跑：缺少累计预算回执')
  const state = resume
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { requestsUsed: 0, tokens: 0, pendingUsage: false }
  if (![state.requestsUsed, state.tokens].every((n) => Number.isSafeInteger(n) && n >= 0) ||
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
  const costUsed = () => price === undefined ? null : state.tokens / 1000 * price
  const stopReason = () => {
    if (state.requestsUsed >= maxRequests) return 'requests'
    if (maxCost === 0 || (enforceCost && costUsed() >= maxCost)) return 'cost'
    if (enforceCost && state.pendingUsage) return 'cost-usage'
    return undefined
  }
  let denied
  let taskStart = state.requestsUsed
  let taskRequestCap = Infinity

  return {
    stopReason,
    startTask(maxRequests) {
      denied = undefined
      taskStart = state.requestsUsed
      taskRequestCap = maxRequests ?? Infinity
    },
    taskBudgetExceeded() {
      return denied ?? (enforceCost && costUsed() > maxCost ? 'cost' : undefined)
    },
    summary() {
      return {
        maxRequests, maxCost, pricePerThousandTokens: price, requestsUsed: state.requestsUsed,
        costUsed: costUsed(), tokens: state.tokens, stopped: stopReason() !== undefined, stopReason: stopReason()
      }
    },
    async fetch(input, init) {
      const reason = stopReason() ?? (state.requestsUsed - taskStart >= taskRequestCap ? 'requests' : undefined)
      if (reason) {
        denied = reason
        throw new Error('Evaluation batch budget exhausted: ' + reason)
      }
      init?.signal?.throwIfAborted()
      state.requestsUsed++
      state.pendingUsage = enforceCost
      save()
      const response = await fetch(input, init)
      if (!response.ok && state.pendingUsage) {
        state.pendingUsage = false
        save()
      }
      return response
    },
    meter(provider) {
      return {
        preserveToolReasoning: provider.preserveToolReasoning?.bind(provider),
        async *stream(request) {
          for await (const event of provider.stream(request)) {
            if (event.type === 'message_completed' && event.usage &&
                [event.usage.inputTokens, event.usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0)) {
              state.tokens += event.usage.inputTokens + event.usage.outputTokens
              state.pendingUsage = false
              save()
            }
            yield event
          }
        }
      }
    }
  }
}
