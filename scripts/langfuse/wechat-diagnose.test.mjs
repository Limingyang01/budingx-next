import test from 'node:test'
import assert from 'node:assert/strict'
import { runDiagnostic, diagnosticReport } from './wechat-diagnose.mjs'
import { ensureLocalStack } from './dev-stack.mjs'

const row = (name, traceId, attributes = {}) => ({
  traceId, name, startTime:'1770000001000000000', endTime:'1770000001200000000',
  attributes, level:'DEFAULT', input:'PRIVATE_TEXT', output:'PRIVATE_FILE'
})
const prefix = 'langfuse.observation.metadata.'

test('AC20 desktop results, verification corrections and recovery reasons reject untrusted metadata', () => {
  const report = diagnosticReport([
    row('agent.run','t',{[prefix+'desktopResult']:'prepared', [prefix+'desktopReviewCount']:'1'}),
    row('tool.computer_click','t',{[prefix+'desktopReadbackFailure']:'target_changed', [prefix+'desktopRecoveryAdvice']:'observe_target',
      [prefix+'desktopVisibleMatch']:'unique', [prefix+'desktopResult']:'unknown'}),
    row('tool.Computer','t',{[prefix+'desktopReadbackFailure']:'PRIVATE_REASON', [prefix+'desktopRecoveryAdvice']:'PRIVATE_ID',
      [prefix+'desktopVisibleMatch']:'PRIVATE_VALUE', [prefix+'desktopResult']:'PRIVATE_TEXT', [prefix+'desktopReviewCount']:'-1'})
  ], 'live')
  const [root, action, invalid] = report.runs[0].events
  assert.equal(root.desktopResult, 'prepared')
  assert.equal(root.desktopReviewCount, 1)
  assert.equal(action.desktopReadbackFailure, 'target_changed')
  assert.equal(action.desktopRecoveryAdvice, 'observe_target')
  assert.equal(action.desktopVisibleMatch, 'unique')
  assert.equal(action.desktopResult, 'unknown')
  assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE|desktopReviewCount/)
})

test('dev is the shared development launch command', async () => {
  const { readFile } = await import('node:fs/promises')
  const { scripts } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url)))
  assert.equal(scripts.dev, 'npm run build && node scripts/langfuse/wechat-diagnose.mjs --dev')
  assert.equal(scripts['langfuse:dev'], undefined)
  assert.equal(scripts['langfuse:wechat'], undefined)
})

test('dev reuses healthy Langfuse and starts only the managed local stack on Windows and macOS', async () => {
  const url = 'http://localhost:3000'
  for (const platform of ['win32', 'darwin']) {
    const calls = []
    const run = async (command, args) => {
      calls.push([command, ...args])
      if (args[0] === 'info') throw Error('stopped')
    }
    const options = { managed: true, platform, run, check: async () => calls.length > 0 }
    assert.equal(await ensureLocalStack(url, { ...options, check: async () => true }), true)
    assert.equal(await ensureLocalStack(url, { ...options, managed: false }), false)
    assert.equal(await ensureLocalStack('https://example.invalid', options), false)
    assert.equal(calls.length, 0)
    assert.equal(await ensureLocalStack(url, options), true)
    if (platform === 'win32') {
      assert.deepEqual(calls, [['powershell.exe', '-NoProfile', '-File', 'scripts/langfuse/control.ps1', '-Action', 'start']])
    } else {
      assert.deepEqual(calls.map(c => c.slice(0,2)), [['docker','info'], ['colima','start'], ['docker','compose']])
    }
  }
})

test('dev respects opt-out, rejects unsafe destinations and tolerates missing configuration', async () => {
  const { configuredTracing } = await import('./wechat-diagnose.mjs')
  const keys = { LANGFUSE_PUBLIC_KEY:'fixture', LANGFUSE_SECRET_KEY:'secret' }
  assert.deepEqual(await configuredTracing('', { ...keys, BUDINGX_LANGFUSE_ENABLED:'0' }), { BUDINGX_LANGFUSE_ENABLED:'0' })
  assert.equal(await configuredTracing('', {}), undefined)
  assert.equal(await configuredTracing('', { ...keys, BUDINGX_LANGFUSE_ENABLED:'1', LANGFUSE_BASE_URL:'http://example.invalid' }), undefined)
})

test('dev keeps a private desktop report and forwards each batch to the configured Langfuse', async t => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const batches = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    batches.push({ path: req.url, headers: req.headers, body })
    res.writeHead(batches.length === 1 ? 200 : 503).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const destination = {
    LANGFUSE_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    LANGFUSE_PUBLIC_KEY: 'fixture', LANGFUSE_SECRET_KEY: 'secret'
  }
  const report = await runDiagnostic(async env => {
    const authorization = 'Basic ' + Buffer.from(env.LANGFUSE_PUBLIC_KEY + ':' + env.LANGFUSE_SECRET_KEY).toString('base64')
    for (const id of ['a', 'b']) {
      const spans = [{ name: 'tool.Computer', traceId: id, spanId: id, attributes: [] }]
      await fetch(env.LANGFUSE_BASE_URL + '/api/public/otel/v1/traces', {
        method: 'POST', headers: { authorization }, body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] })
      })
    }
  }, destination)
  assert.equal(batches.length, 2)
  assert.equal(batches[0].path, '/api/public/otel/v1/traces')
  assert.equal(batches[0].headers.authorization, 'Basic ' + Buffer.from('fixture:secret').toString('base64'))
  assert.equal(batches[0].headers['x-langfuse-ingestion-version'], '4')
  assert.equal(report.runs.length, 2)
  assert.deepEqual(report.langfuse, { accepted: 1, failed: 1 })
  assert.doesNotMatch(JSON.stringify(report), /secret|fixture/)
})

test('desktop report separates pending commands and safe TaskOutput metadata from model usage', () => {
  const report = diagnosticReport([
    row('agent.run','test'), row('tool.Computer','test'),
    row('tool.PowerShell','test',{[prefix+'commandAutoBackgrounded']: 'true', [prefix+'commandPending']: 'true'}),
    row('tool.TaskOutput','test',{[prefix+'commandOutcome']: 'completed', [prefix+'taskId']: 'PRIVATE_TASK'}),
    { ...row('model.request','test'), metadata: { 'attributes.langfuse.observation.usage_details': '{"input":123,"cache_read":98}' } }
  ], 'existing')
  const events = report.runs[0].events
  assert.equal(events.find(entry => entry.event === 'tool.PowerShell').commandAutoBackgrounded, true)
  assert.equal(events.find(entry => entry.event === 'tool.TaskOutput').commandOutcome, 'completed')
  assert.deepEqual(events.find(entry => entry.event === 'model.request').usage, { input: 123, cache_read: 98 })
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/)
})

test('older receiver exports keep the latest desktop turn, not a later scripted Read', () => {
  const data = diagnosticReport([
    row('agent.run','t'), row('model.request','t',{[prefix+'computerOffered']:'true'}),
    row('tool.Computer','t',{[prefix+'action']:'open_conversation',[prefix+'contact']:'PRIVATE_NAME',
      [prefix+'conversationVerified']:'false',[prefix+'conversationState']:'ambiguous'}),
    {...row('agent.run','other'),startTime:'1770000003000000000'},row('tool.Read','other')
  ],'existing')
  assert.equal(data.runs.length,1)
  assert.equal(data.runs[0].conversationAttempted,true)
  assert.equal(data.runs[0].events.at(-1).conversationVerified,false)
  assert.equal(data.runs[0].events.at(-1).elapsedMs,200)
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|tool.Read/)
  assert.deepEqual(diagnosticReport([row('tool.Read','fake')],'existing').runs,[])
})

test('an isolated live turn without desktop calls is reported explicitly', () => {
  const summary = diagnosticReport([row('agent.run','test'),row('model.request','test')],'live')
  assert.equal(summary.runs[0].desktopCalls,0)
  assert.equal(summary.runs[0].conversationAttempted,false)
})

test('desktop efficiency travels from a scripted Session through local OTLP without masking the action', async () => {
  const { Session } = await import('../../src/tui/dist/core/session.js')
  const { setupTracing } = await import('../../src/tui/dist/tui/runtime.js')
  const attributes = []
  const report = await runDiagnostic(async env => {
    const trace = setupTracing({ sessionId: 'synthetic', env })
    const setAttributes = trace.tracer.setAttributes.bind(trace.tracer)
    trace.tracer.setAttributes = (handle, values) => {
      attributes.push(values)
      setAttributes(handle, values)
    }
    const input = { action: 'run', steps: [{ tool: 'computer_type_text', input: { text: 'PRIVATE_STEP' } }],
      observeAfter: 'PRIVATE_OPTION', showDiff: true, PRIVATE_FIELD: 1 }
    let called = false
    const session = new Session({
      id: 'synthetic', tracer: trace.tracer,
      resolveSystemContext: () => 'PRIVATE_RULE',
      resolveSnapshot: () => ({ modelId: 'm', model: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
      approval: { request: async () => ({ outcome: 'allow', via: 'user' }) },
      provider: { async *stream() {
        if (!called) {
          called = true
          yield { type: 'text_delta', text: '' }
          yield { type: 'thinking_delta', text: 'PRIVATE_THOUGHT' }
          yield { type: 'tool_call_delta', index: 0, callId: 'fixture', nameDelta: 'Computer', argsDelta: JSON.stringify(input) }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
        } else yield { type: 'message_completed', finishReason: 'stop' }
      } },
      tools: [{ name: 'Computer', desktopTool: true, traceActions: ['run'], describe: () => 'fixture',
        async execute(args, owner) {
          owner.traceToolInput?.('Computer', args)
          owner.desktopReceipt?.({ status: 'unconfirmed' })
          owner.desktopStage?.('engine')
          owner.desktopVisual?.({ state: 'unchanged', repeats: 2, privateData: 'PRIVATE_FRAME' })
          owner.desktopReceipt?.({ status: 'observed' })
          owner.desktopEfficiencyResult?.({ mode: 'run', steps: 1, readbacks: 1, outcome: 'stopped', detail: 'PRIVATE_DETAIL',
            stoppedIndex: 0, stoppedReason: 'target_changed', readbackMode: 'compact' })
          return 'PRIVATE_OUTPUT'
        } }]
    })
    try {
      await new Promise(resolve => {
        session.on(event => { if (event.type === 'turn_finalized') resolve() })
        session.submit('synthetic')
      })
    } finally { session.dispose(); await trace.shutdown() }
  })
  const event = report.runs[0].events.find(entry => entry.event === 'tool.Computer')
  assert.equal(event.desktopReceipt, 'unconfirmed')
  assert.equal(event.dispatchState, 'unconfirmed')
  assert.equal(event.outcome, 'success')
  assert.equal(event.desktopEfficiencyMode, 'run')
  assert.equal(event.desktopEfficiencySteps, 1)
  assert.equal(event.desktopEfficiencyReadbacks, 1)
  assert.equal(event.desktopEfficiencyOutcome, 'stopped')
  assert.equal(event.desktopEfficiencyFields, 'observeAfter,showDiff,steps')
  assert.equal(event.desktopStepKinds, 'type_text')
  assert.equal(event.desktopFrameChange, 'unchanged')
  assert.equal(event.desktopRepeatClicks, 2)
  const [first, last] = report.runs[0].events.filter(entry => entry.event === 'model.request')
  assert.equal(first.firstDeltaKind, 'thinking')
  assert.ok(first.firstDeltaMs >= 0 && first.firstToolMs >= first.firstDeltaMs)
  assert.equal(first.firstDeltaMs + first.afterFirstDeltaMs, first.providerDurationMs)
  assert.ok(first.modelPrepareMs >= 0)
  assert.equal(first.thinkingBytes, Buffer.byteLength('PRIVATE_THOUGHT'))
  assert.equal(first.toolCount, 1)
  assert.ok(first.desktopToolBytes > 0 && first.toolSpecBytes >= first.desktopToolBytes)
  assert.equal(first.projectBytes, Buffer.byteLength('PRIVATE_RULE'))
  assert.ok(first.systemBytes > first.projectBytes)
  assert.equal(first.imageCount, 0)
  assert.equal(first.toolResultBytes, 0)
  assert.equal(last.toolResultBytes, Buffer.byteLength('PRIVATE_OUTPUT'))
  assert.equal(last.firstDeltaMs, undefined)
  assert.equal(last.afterFirstDeltaMs, undefined)
  assert.equal(last.prefixChange, 'none')
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/)
  assert.equal(event.desktopStoppedIndex, 0)
  assert.equal(event.desktopStoppedReason, 'target_changed')
  assert.equal(event.desktopReadbackMode, 'compact')
  assert.equal(report.runs[0].events.find(entry => entry.event === 'agent.run').desktopExecutionOutcome, 'interrupted')
  const metadata = Object.assign({}, ...attributes)
  for (const key of ['parsedFields', 'effectiveFields', 'toolFields'])
    assert.equal(metadata[prefix + key], 'action,observeAfter,showDiff,steps')
  assert.equal(metadata[prefix + 'unknownFieldCount'], 1)
  assert.doesNotMatch(JSON.stringify([attributes, report]), /PRIVATE/)
})

test('model phase counts and desktop progress reject untrusted strings, bad numbers and identifiers', () => {
  const report = diagnosticReport([
    { ...row('model.request','test'), metadata: { firstDeltaKind: 'PRIVATE_KIND', thinkingBytes: -4,
      wireEffort: 'PRIVATE_EFFORT', wireBytes: 'PRIVATE_BYTES', firstDeltaMs: 5.5, prefixChange: 'PRIVATE_CHANGE' } },
    { ...row('tool.Computer','test'), metadata: { desktopFrameChange: 'PRIVATE_STATE',
      desktopRepeatClicks: 1.5, desktopFrameReused: 'PRIVATE_FLAG', digest: 'PRIVATE_DIGEST' } }
  ], 'existing')
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|firstDelta|thinkingBytes|desktopRepeatClicks/)
})

test('desktop efficiency export validates enums and counters in stored metadata and OTLP attributes', () => {
  const report = diagnosticReport([
    row('tool.computer_find', 'same', {
      [prefix + 'desktopEfficiencyMode']: 'find', [prefix + 'desktopEfficiencyOutcome']: 'completed',
      [prefix + 'desktopEfficiencySteps']: '1', [prefix + 'desktopEfficiencyReadbacks']: '0'
    }),
    { ...row('tool.Computer', 'same'), metadata: {
      desktopEfficiencyMode: 'PRIVATE_MODE', desktopEfficiencyOutcome: 'PRIVATE_OUTCOME', desktopStepKinds: 'click,PRIVATE_TOOL',
      desktopStoppedIndex: 21, desktopStoppedReason: 'PRIVATE_REASON', desktopReadbackMode: 'PRIVATE_MODE',
      desktopEfficiencySteps: -1, desktopEfficiencyReadbacks: 2.5, parsedFields: 'PRIVATE_FIELD,action'
    } }
  ], 'existing')
  const [valid, invalid] = report.runs[0].events
  assert.equal(valid.desktopEfficiencyMode, 'find')
  assert.equal(valid.desktopEfficiencyReadbacks, 0)
  assert.equal(valid.desktopEfficiencySteps, 1)
  assert.equal(valid.desktopEfficiencyOutcome, 'completed')
  assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE|desktopEfficiency/)
})

test('isolated ingestion rejects unauthenticated requests, never opens UI and forces capture off', async () => {
  const result=await runDiagnostic(async env=>{
    assert.equal(env.BUDINGX_LANGFUSE_CAPTURE_CONTENT,'0')
    assert.match(env.LANGFUSE_BASE_URL,/^http:\/\/127[.]0[.]0[.]1:/)
    const url=env.LANGFUSE_BASE_URL+'/api/public/otel/v1/traces'
    assert.equal((await fetch(url,{method:'POST'})).status,403)
    assert.equal((await fetch(env.LANGFUSE_BASE_URL+'/ui/observations')).status,403)
    const auth=Buffer.from(env.LANGFUSE_PUBLIC_KEY+':'+env.LANGFUSE_SECRET_KEY).toString('base64')
    const body=JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[
      {name:'agent.run',traceId:'t',spanId:'a',attributes:[]},
      {name:'tool.Computer',traceId:'t',spanId:'b',attributes:[
        {key:prefix+'action',value:{stringValue:'open_conversation'}},
        {key:prefix+'conversationVerified',value:{stringValue:'false'}},
        {key:'langfuse.observation.output',value:{stringValue:'PRIVATE_IMAGE'}}
      ]}
    ]}]}]})
    const response=await fetch(url,{method:'POST',body,headers:{Authorization:'Basic '+auth}})
    assert.equal(response.status,200)
  })
  assert.equal(result.runs[0].conversationAttempted,true)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|sk-lf-|pk-lf-/)
})

test('live scripted session distinguishes offered, invoked and verified without recording arguments', async () => {
  const { Session } = await import('../../src/tui/dist/core/session.js')
  const { setupTracing } = await import('../../src/tui/dist/tui/runtime.js')
  const report = await runDiagnostic(async env => {
    const trace = setupTracing({ sessionId:'synthetic', env })
    let called=false
    const session = new Session({
      id:'synthetic',tracer:trace.tracer,
      resolveSnapshot:()=>({ modelId:'m',model:'fixture',baseUrlHost:'fixture',capabilities:{tools:true} }),
      approval:{request:async()=>({outcome:'allow',via:'user'})},
      provider:{async *stream(){
        if(!called){
          called=true
          yield {type:'tool_call_delta',index:0,callId:'t1',nameDelta:'Computer',
            argsDelta:JSON.stringify({action:'open_conversation',contact:'PRIVATE_TARGET'})}
          yield {type:'message_completed',finishReason:'tool_calls'}
        }else yield {type:'message_completed',finishReason:'stop'}
      }},
      tools:[{name:'Computer',desktopTool:true,traceActions:['open_conversation'],
        parameters:{type:'object',properties:{action:{type:'string',enum:['open_conversation']}}},
        describe:()=> 'desktop',execute:async(_,ctx)=>{
          ctx.conversationResult('unconfirmed', true, false, 'heading_missing')
          return 'PRIVATE_BODY'
        }}]
    })
    try {
      await new Promise(resolve=>{
        session.on(event=>{if(event.type==='turn_finalized')resolve()})
        session.submit('PRIVATE_TARGET')
      })
    } finally {session.dispose();await trace.shutdown?.()}
  })
  const run=report.runs[0]
  assert.equal(run.conversationAttempted,true)
  assert.ok(run.events.some(e=>e.openConversationOffered===true))
  assert.ok(run.events.some(e=>e.conversationReason==='heading_missing' && e.conversationState==='unconfirmed' && e.conversationDispatched && e.conversationVerified===false))
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/)
})

test('the desktop report preserves browser and command failures without paths or arguments',()=>{
  const report=diagnosticReport([
    row('tool.Browser','same',{[prefix+'downloadState']:'timeout',[prefix+'downloadCode']:'BROWSER_DOWNLOAD_TIMEOUT'}),
    row('tool.Bash','same',{[prefix+'commandExitCode']:'1',[prefix+'commandOutcome']:'failed',
      [prefix+'command']:'PRIVATE_COMMAND'}),
    row('tool.Computer','same',{[prefix+'action']:'observe'})
  ],'existing')
  assert.equal(report.runs[0].desktopCalls,1)
  assert.equal(report.runs[0].events[0].downloadCode,'BROWSER_DOWNLOAD_TIMEOUT')
  assert.equal(report.runs[0].events[1].commandExitCode,1)
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/)
})

test('configured dev pins only the five tracing settings before loading optional TUI defaults', async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { configuredTracing } = await import('./wechat-diagnose.mjs')
  const dir = mkdtempSync(join(tmpdir(),'lf-config-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file = join(dir,'agent.env')
  writeFileSync(file,'BUDINGX_LANGFUSE_ENABLED=1\nLANGFUSE_PUBLIC_KEY=fixture\nLANGFUSE_SECRET_KEY=fixture\nNODE_OPTIONS=forbidden\n')
  const env = await configuredTracing(file,{LANGFUSE_PUBLIC_KEY:'override',OTHER:'forbidden'})
  assert.equal(env.LANGFUSE_PUBLIC_KEY,'override')
  assert.equal(env.LANGFUSE_SECRET_KEY,'fixture')
  assert.equal(env.BUDINGX_LANGFUSE_CAPTURE_CONTENT,'0')
  assert.doesNotMatch(JSON.stringify(env),/forbidden/)
})

test('desktop diagnostic export preserves native delivery and truncation evidence separately from host status',()=>{
  const result=diagnosticReport([row('agent.run','t'),row('tool.computer_click','t',{
    [prefix+'engineState']:'partial',[prefix+'engineMechanism']:'window_targeted_events',
    [prefix+'activationPhase']:'space',[prefix+'spaceState']:'verified',
    [prefix+'consecutiveSameArgs']:0,[prefix+'consecutiveSameError']:2,
    [prefix+'engineRetrySafety']:'unsafe',[prefix+'axTruncation']:'depth_children',
    [prefix+'dispatchState']:'unknown',[prefix+'engineUnits']:2,[prefix+'recipient']:'PRIVATE_NAME'
  })],'live')
  const event=result.runs[0].events.at(-1)
  assert.equal(event.engineState,'partial')
  assert.equal(event.activationPhase,'space')
  assert.equal(event.consecutiveSameArgs,0)
  assert.equal(event.consecutiveSameError,2)
  assert.equal(event.spaceState,'verified')
  assert.equal(event.engineUnits,2)
  assert.equal(event.dispatchState,'unknown')
  assert.equal(event.axTruncation,'depth_children')
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
})

test('AC16: window phases and available desktop programs are numeric or boolean only', () => {
  const result = diagnosticReport([row('model.request','t',{
    [prefix+'desktopRunOffered']:'true', [prefix+'desktopBatchOffered']:'false', [prefix+'desktopClickTypeOffered']:'true',
    [prefix+'desktopObservationReady']:'false', [prefix+'private']:'private'
  }), row('tool.Computer','t',{
    [prefix+'action']:'observe', [prefix+'windowListMs']:'10', [prefix+'windowResolveMs']:'5', [prefix+'appApprovalMs']:'20400',
    [prefix+'appLookupMs']:'0', [prefix+'appInventoryMs']:'201', [prefix+'appLaunchMs']:'12', [prefix+'appWindowWaitMs']:'100',
    [prefix+'hwnd']:'6976', [prefix+'desktopRunOffered']:'private', [prefix+'inputVerifyMs']:'-1'
  })], 'live')
  const [model, tool] = result.runs[0].events
  assert.equal(model.desktopRunOffered, true)
  assert.equal(model.desktopBatchOffered, false)
  assert.equal(model.desktopClickTypeOffered, true)
  assert.equal(model.desktopObservationReady, false)
  assert.deepEqual([tool.windowListMs, tool.windowResolveMs, tool.appLookupMs, tool.appInventoryMs, tool.appApprovalMs,
    tool.appLaunchMs, tool.appWindowWaitMs], [10,5,0,201,20400,12,100])
  assert.doesNotMatch(JSON.stringify(result), /private|6976|inputVerifyMs/)
})

test('round 12: selection and activation preserve preference, visibility and timings without handles', () => {
  const report = diagnosticReport([row('tool.Computer','t',{
    [prefix+'action']:'select', [prefix+'preferredWindow']:'true', [prefix+'mainWindow']:'false',
    [prefix+'onScreen']:'true', [prefix+'hwnd']:'6976'
  }), row('tool.Computer','t',{
    [prefix+'action']:'observe', [prefix+'activationGuardMs']:'10',
    [prefix+'activationEngineMs']:'55', [prefix+'activationCheckMs']:'12'
  })], 'live')
  const [selection, activation] = report.runs[0].events
  assert.equal(selection.preferredWindow, true)
  assert.equal(selection.mainWindow, false)
  assert.equal(selection.onScreen, true)
  assert.equal(selection.hwnd, undefined)
  assert.equal(activation.activationGuardMs, 10)
  assert.equal(activation.activationEngineMs, 55)
  assert.equal(activation.activationCheckMs, 12)
})

test('round 11: keep recipient verification and actual dispatch timing on failed clicks', () => {
  const result = diagnosticReport([row('tool.computer_click','t',{
    [prefix+'recipientCheckMs']:'17240', [prefix+'attachmentDispatchMs']:'36',
    [prefix+'reason']:'overlay_not_ready'
  })], 'live')
  const event = result.runs[0].events[0]
  assert.equal(event.recipientCheckMs, 17240)
  assert.equal(event.attachmentDispatchMs, 36)
  assert.equal(event.reason, 'overlay_not_ready')
})

test('file readiness, picker identification and blocked reason remain independent in exports',()=>{
  const result=diagnosticReport([row('agent.run','t'),row('tool.computer_keypress','t',{
    [prefix+'attachmentStage']:'awaiting_picker',[prefix+'pickerAction']:'go_to_folder',[prefix+'attachmentFileReady']:'true',
    [prefix+'filePickerState']:'open',[prefix+'fileResolveState']:'resolved',
    [prefix+'fileSelectionState']:'unconfirmed',[prefix+'transferStage']:'unknown',[prefix+'sha256']:'PRIVATE_DIGEST',
    [prefix+'filePicker']:'false',[prefix+'attachmentBlockedReason']:'picker_unconfirmed'
  })],'live')
  const event=result.runs[0].events.at(-1)
  assert.equal(event.attachmentFileReady,true)
  assert.equal(event.pickerAction,'go_to_folder')
  assert.equal(event.filePickerState,'open')
  assert.equal(event.fileResolveState,'resolved')
  assert.equal(event.fileSelectionState,'unconfirmed')
  assert.equal(event.transferStage,'unknown')
  assert.doesNotMatch(JSON.stringify(event),/PRIVATE_DIGEST/)
  assert.equal(event.filePicker,false)
  assert.equal(event.attachmentBlockedReason,'picker_unconfirmed')
})
