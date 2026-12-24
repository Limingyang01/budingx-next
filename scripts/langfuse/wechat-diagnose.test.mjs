import test from 'node:test'
import assert from 'node:assert/strict'
import { runDiagnostic, diagnosticReport } from './wechat-diagnose.mjs'

const row = (name, traceId, attributes = {}) => ({
  traceId, name, startTime:'1770000001000000000', endTime:'1770000001200000000',
  attributes, level:'DEFAULT', input:'PRIVATE_TEXT', output:'PRIVATE_FILE'
})
const prefix = 'langfuse.observation.metadata.'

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
    [prefix+'engineRetrySafety']:'unsafe',[prefix+'axTruncation']:'depth_children',
    [prefix+'dispatchState']:'unknown',[prefix+'engineUnits']:2,[prefix+'recipient']:'PRIVATE_NAME'
  })],'live')
  const event=result.runs[0].events.at(-1)
  assert.equal(event.engineState,'partial')
  assert.equal(event.engineUnits,2)
  assert.equal(event.dispatchState,'unknown')
  assert.equal(event.axTruncation,'depth_children')
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
})

test('file readiness, picker identification and blocked reason remain independent in exports',()=>{
  const result=diagnosticReport([row('agent.run','t'),row('tool.computer_keypress','t',{
    [prefix+'attachmentStage']:'awaiting_picker',[prefix+'pickerAction']:'go_to_folder',[prefix+'attachmentFileReady']:'true',
    [prefix+'filePicker']:'false',[prefix+'attachmentBlockedReason']:'picker_unconfirmed'
  })],'live')
  const event=result.runs[0].events.at(-1)
  assert.equal(event.attachmentFileReady,true)
  assert.equal(event.pickerAction,'go_to_folder')
  assert.equal(event.filePicker,false)
  assert.equal(event.attachmentBlockedReason,'picker_unconfirmed')
})
