import assert from 'node:assert/strict'

/** Reconcile only provider-reported usage; keep reservations for requests without complete usage. */
export function reconcileComputerCliBudget(initialRoot, price, load) {
  const seen = new Set()
  const integer = value => Number.isSafeInteger(value) && value >= 0
  const usd = tokens => Number((tokens * price / 1000).toFixed(8))
  function visit(path) {
    const { root, ledger } = load(path)
    assert.ok(!seen.has(root), 'CUMULATIVE_LEDGER_CYCLE')
    seen.add(root)
    assert.equal(ledger.pricePerThousand, price, 'RETRY_MUST_USE_THE_SAME_CONSERVATIVE_TOKEN_PRICE')
    assert.ok(Array.isArray(ledger.requests), 'INVALID_PRIOR_REQUEST_LEDGER')
    const prior = ledger.priorRoot ? visit(ledger.priorRoot) : { tokens: 0, requests: 0, sources: [] }
    assert.equal(ledger.priorRequests ?? 0, prior.requests, 'PRIOR_REQUEST_COUNT_MISMATCH')
    let tokens = 0, withUsage = 0, usageTokens = 0
    for (const entry of ledger.requests) {
      if (integer(entry.usage?.input) && integer(entry.usage?.output) && integer(entry.usage.input + entry.usage.output)) {
        const measured = entry.usage.input + entry.usage.output
        tokens += measured; usageTokens += measured; withUsage++
      } else {
        assert.ok(integer(entry.reservedTokens), 'MISSING_PRIOR_USAGE_AND_RESERVATION')
        tokens += entry.reservedTokens
      }
    }
    assert.ok(integer(tokens + prior.tokens), 'INVALID_CUMULATIVE_TOKEN_COUNT')
    return { tokens: tokens + prior.tokens, requests: ledger.requests.length + prior.requests,
      sources: [...prior.sources, { root, requests: ledger.requests.length, withUsage,
        retainedReservations: ledger.requests.length - withUsage, usageTokens, chargedTokens: tokens, chargedUsd: usd(tokens) }] }
  }
  const { ledger } = load(initialRoot)
  assert.ok(Number.isFinite(ledger.estimatedUsd) && ledger.estimatedUsd >= 0, 'INVALID_PRIOR_COST')
  const result = visit(initialRoot)
  return { ...result, accounting: { originalUsd: ledger.estimatedUsd, reconciledUsd: usd(result.tokens),
    releasedReserveUsd: Number((ledger.estimatedUsd - usd(result.tokens)).toFixed(8)), sources: result.sources } }
}
