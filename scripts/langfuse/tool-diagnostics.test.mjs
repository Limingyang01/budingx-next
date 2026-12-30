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

test('existing Langfuse traces show validated desktop program results and shell task status only', () => {
  const [program, malformed, shell] = toolDiagnostics([
    { name: 'tool.Computer', metadata: { desktopStepKinds: 'click,type_text', desktopStoppedReason: 'target_changed',
      desktopStoppedIndex: '1', desktopEfficiencyOutcome: 'stopped', desktopReadbackMode: 'screenshot' } },
    { name: 'tool.Computer', metadata: { desktopStepKinds: 'click,private', desktopStoppedReason: 'private',
      desktopStoppedIndex: -2, desktopReadbackMode: 'private' } },
    { name: 'tool.TaskOutput', metadata: { commandPending: true, commandAutoBackgrounded: true, taskId: 'private' } }
  ])
  assert.equal(program.desktopStepKinds, 'click,type_text')
  assert.equal(program.desktopStoppedReason, 'target_changed')
  assert.equal(program.desktopStoppedIndex, 1)
  assert.equal(program.desktopEfficiencyOutcome, 'stopped')
  assert.equal(program.desktopReadbackMode, 'screenshot')
  assert.equal(malformed.desktopStoppedIndex, undefined)
  assert.equal(shell.commandPending, true)
  assert.equal(shell.commandAutoBackgrounded, true)
  assert.doesNotMatch(JSON.stringify([malformed, shell]), /private/)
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

test('legacy receiver attributes keep diagnostic types, failure causes and nanosecond order without content', () => {
  const prefix = 'langfuse.observation.metadata.'
  const rows = toolDiagnostics([
    { name:'tool.Computer', startTime:'1770000002000000000', metadata:{outcome:'success'}, attributes:{
      [prefix+'action']:'open_conversation', [prefix+'conversationVerified']:'false',
      [prefix+'conversationState']:'ambiguous', [prefix+'modelRequest']:'12',
      [prefix+'contact']:'PRIVATE', 'langfuse.observation.output':'PRIVATE'
    }},
    { name:'tool.Read', startTime:'1770000001000000000', level:'ERROR', statusMessage:'BUDINGX_CORE_010',
      metadata:{originalErrorCode:'BUDINGX_WORKSPACE_002'} }
  ])
  assert.equal(rows[0].tool,'Read')
  assert.equal(rows[0].code,'BUDINGX_CORE_010')
  assert.equal(rows[0].originalErrorCode,'BUDINGX_WORKSPACE_002')
  assert.equal(rows[1].conversationVerified,false)
  assert.equal(rows[1].action,'open_conversation')
  assert.equal(rows[1].modelRequest,12)
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE/)
})

test('combined diagnostics surface model and root failures with no raw IO', async () => {
  const { observationDiagnostics } = await import('./query-traces.mjs')
  const rows = observationDiagnostics([
    { name:'tool.Computer', startTime:'1770000001000000000', metadata:{conversationVerified:false},input:'PRIVATE' },
    { name:'model.request', startTime:'1770000000000000000', metadata:{computerOffered:true,retryCount:2},
      usageDetails:{input:10,output:2},output:'PRIVATE' },
    { name:'agent.run', startTime:'1769999999000000000', metadata:{outcome:'error'},statusMessage:'BUDINGX_CORE_010' }
  ])
  assert.deepEqual(rows.map(r=>r.tool),['agent.run','model.request','Computer'])
  assert.equal(rows[1].computerOffered,true)
  assert.equal(rows[1].usageDetails.input,10)
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE/)
})
