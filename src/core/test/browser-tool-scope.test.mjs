import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

test('exclusive user tool scope survives clarification, dispatch, aliases and explicit skill restrictions', async t => {
  const seen = []
  let shell = 0
  let prepared = 0
  let attack = true
  const tool = name => ({ name, desktopTool: name === 'Computer' || name.startsWith('computer_'),
    describe: () => name, execute: async () => { shell++; return 'ran' } })
  const session = new Session({
    provider: { async *stream(request) {
      seen.push(request.tools?.map(t => t.name) ?? [])
      if (attack) {
        attack = false
        yield { type:'tool_call_delta', index:0, callId:'blocked', nameDelta:'PowerShell', argsDelta:'{}' }
        yield { type:'message_completed', finishReason:'tool_calls' }
        return
      }
      yield { type:'text_delta', text:'done' }
      yield { type:'message_completed', finishReason:'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model:'fixture', modelId:'fixture', baseUrlHost:'fixture', capabilities:{tools:true} }),
    tools:['Browser','Computer','PowerShell','Agent','ToolSearch'].map(tool),
    prepareComputerTools:async () => { prepared++; return [tool('Computer'),tool('computer_click')] },
    resolveComputerCapability:() => ({supported:true,enabled:true,hasApplications:true})
  })
  t.after(() => session.dispose())
  const run = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(seen.at(-1)) } })
    session.submit(text, options)
  })
  assert.deepEqual(await run('不要用电脑操作，只用浏览器下载'), ['Browser'])
  assert.equal(shell, 0)
  assert.deepEqual(await run('我已经成功登录'), ['Browser'])
  assert.deepEqual(await run('use only the browser', {browserTask:true}), ['Browser'])
  assert.deepEqual(await run('使用浏览器下载，禁止使用桌面和命令行'), ['Browser'])
  assert.deepEqual(await run('Browser only'), ['Browser'])
  assert.equal(prepared, 0)
  assert.deepEqual(await run('用浏览器下载报表并发送给微信文件传输助手'), ['Browser','Computer','computer_click'])
  assert.deepEqual(await run('只用电脑操作'), ['Computer','computer_click'])
  assert.deepEqual(await run('仅用浏览器下载', {allowedSkillTools:['Read']}), [])
  assert.ok((await run('修复代码')).includes('PowerShell'))
})
