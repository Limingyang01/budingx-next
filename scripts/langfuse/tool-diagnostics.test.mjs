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

test('download and command receipts distinguish delivery, nonzero exit and pending state', () => {
  const rows = toolDiagnostics([
    { name: 'tool.Browser', metadata: { action: 'click', downloadState: 'completed', downloadSource: 'blob',
      downloadBytes: 1339, path: 'private', url: 'private' } },
    { name: 'tool.computer_click', metadata: { desktopReceipt: 'sent', downloadState: 'failed',
      downloadCode: 'BROWSER_DOWNLOAD_DENIED', filename: 'private' } },
    { name: 'tool.PowerShell', metadata: { commandExitCode: 3, commandOutcome: 'failed', command: 'private' } },
    { name: 'tool.Bash', metadata: { commandPending: true, commandOutcome: 'running' } }
  ])
  assert.equal(rows[0].downloadBytes, 1339)
  assert.equal(rows[1].desktopReceipt, 'sent')
  assert.equal(rows[1].downloadCode, 'BROWSER_DOWNLOAD_DENIED')
  assert.equal(rows[2].commandExitCode, 3)
  assert.equal(rows[3].commandPending, true)
  assert.equal(rows[3].commandExitCode, undefined)
  assert.doesNotMatch(JSON.stringify(rows), /private/)
})
