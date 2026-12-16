import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchObservations, toolDiagnostics } from './query-traces.mjs'

test('tool diagnostics only fetch metadata and exclude private and unrelated attributes', async () => {
  const rows = await fetchObservations({ baseUrl: 'http://localhost:3000', publicKey: 'test', secretKey: 'test' },
    { diagnostics: true, traceId: 'test-trace' }, async url => {
      const params = new URL(url).searchParams
      assert.equal(params.get('fields'), 'core,basic,metadata')
      assert.equal(params.get('traceId'), 'test-trace')
      return Response.json({ data: [
        { traceId: 'test-trace', name: 'tool.computer_click', level: 'ERROR', statusMessage: 'private data',
          input: 'private data', output: 'private data', metadata: {
            parsedFields: 'x,y', reason: 'missing_target', stage: 'validation', engineCalled: false,
            private: 'private data', originalErrorCode: 'BUDINGX_COMPUTER_018'
          } },
        { name: 'model.request', metadata: { reason: 'private data' } }
      ] })
    })
  const result = toolDiagnostics(rows)
  assert.equal(result.length, 1)
  assert.equal(result[0].reason, 'missing_target')
  assert.equal(result[0].engineCalled, false)
  assert.doesNotMatch(JSON.stringify(result), /private/)
})
