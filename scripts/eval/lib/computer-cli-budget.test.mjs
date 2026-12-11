import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileComputerCliBudget } from './computer-cli-budget.mjs'

test('reconciles provider usage across prior roots without rewriting old ledgers', () => {
  const ledgers = {
    first: { pricePerThousand: 0.01, estimatedUsd: 1.27211, requests: [
      { reservedTokens: 127211, usage: { input: 41200, output: 54 } }
    ] },
    second: { pricePerThousand: 0.01, priorRoot: 'first', priorRequests: 1, estimatedUsd: 2.9063,
      requests: [{ reservedTokens: 163419, usage: { input: 163000, output: 419 } }] },
    last: { pricePerThousand: 0.01, priorRoot: 'second', priorRequests: 2, estimatedUsd: 4.07923,
      requests: [{ reservedTokens: 117293, usage: { input: 117000, output: 293 } }] }
  }
  const before = JSON.stringify(ledgers)
  const result = reconcileComputerCliBudget('last', 0.01, root => ({ root, ledger: ledgers[root] }))
  assert.equal(result.tokens, 321966)
  assert.equal(result.accounting.originalUsd, 4.07923)
  assert.equal(result.accounting.reconciledUsd, 3.21966)
  assert.equal(result.accounting.releasedReserveUsd, 0.85957)
  assert.deepEqual(result.sources.map(source => source.withUsage), [1, 1, 1])
  assert.equal(JSON.stringify(ledgers), before)
})

test('incomplete usage retains its full reservation', () => {
  const ledger = { pricePerThousand: 0.01, estimatedUsd: 0.5, requests: [
    { reservedTokens: 50000, usage: { input: 100 } }
  ] }
  const result = reconcileComputerCliBudget('fixture', 0.01, root => ({ root, ledger }))
  assert.equal(result.tokens, 50000)
  assert.equal(result.sources[0].retainedReservations, 1)
  assert.equal(result.accounting.releasedReserveUsd, 0)
})

test('a changed price or cyclic history cannot create a cheaper budget', () => {
  const ledger = { pricePerThousand: 0.01, estimatedUsd: 0, priorRoot: 'fixture', priorRequests: 0, requests: [] }
  assert.throws(() => reconcileComputerCliBudget('fixture', 0.02, root => ({ root, ledger })), /SAME_CONSERVATIVE/)
  assert.throws(() => reconcileComputerCliBudget('fixture', 0.01, root => ({ root, ledger })), /LEDGER_CYCLE/)
})
