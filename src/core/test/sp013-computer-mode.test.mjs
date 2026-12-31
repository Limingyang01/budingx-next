import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { summaryFor } from './compaction-fixture.mjs'
import { desktopFeedback } from '../../tui/dist/core/desktop-result.js'
import { encodePng } from '../../tui/dist/imaging/png.js'
import { nativeReads } from '../../tui/dist/computer/native-policy.js'

const ordinary = ['Shell', 'Browser', 'Write', 'mcp__fixture', 'Agent', 'ToolSearch', 'computer_fake']
const reads = [...nativeReads].map(name => 'computer_' + name)
const ready = { supported: true, enabled: true, hasApplications: true, platform: 'macOS' }

function fixture(context, script, { computerActions, onDesktop, ...options } = {}) {
  const requests = []
  const prepared = []
  const executed = []
  const events = []
  const tool = (name, desktopTool = false) => ({
    name, desktopTool, describe: () => name,
    async execute(input, owner) {
      executed.push({ name, input, mode: owner.computerMode, efficiency: owner.desktopEfficiency,
        request: owner.userRequest, turnId: owner.turnId })
      if (name === 'Computer') owner.desktopToolsReady?.(catalog)
      const result = desktopTool && onDesktop?.(name, input, owner)
      if (result) return result
      if (input.action === 'uncertain') {
        owner.desktopReceipt?.({ status: 'unconfirmed' })
        owner.desktopObserved?.()
      }
      if (name === 'computer_find') throw new Error('fixture target not found')
      return 'fixture receipt: ' + name
    }
  })
  const computer = tool('Computer', true)
  const catalog = [computer, ...reads.map(name => tool(name, true)), tool('computer_click', true), tool('Shell')]
  if (computerActions) {
    computer.parameters = { type: 'object', properties: { action: { enum: computerActions }, steps: { type: 'array' } } }
    catalog.splice(-1, 0, tool('computer_type_text', true), tool('computer_set_value', true),
      { ...tool('computer_keypress', true), parameters: { properties: { thenKeys: { type: 'array' } } } })
  }
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      const step = script.shift() ?? {}
      if (step.thinking) yield { type: 'thinking_delta', text: step.thinking }
      for (const [index, entry] of (step.calls ?? []).entries()) {
        const [name, action, extra] = Array.isArray(entry) ? entry : [entry]
        yield { type: 'tool_call_delta', index, callId: requests.length + '-' + index,
          nameDelta: name, argsDelta: JSON.stringify({ action, computerMode: 'normal', ...extra }) }
      }
      if (step.snapshot) yield { type: 'usage', usage: step.snapshot }
      if (step.fail) {
        yield { type: 'failed', error: { class: 'unknown', code: 'FIXTURE', message: 'fixture', retryable: false } }
        return
      }
      if (!step.calls) yield { type: 'text_delta', text: step.reply ?? 'fixture answer' }
      yield { type: 'message_completed', finishReason: step.calls ? 'tool_calls' : 'stop', usage: step.usage }
    } },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    resolveComputerCapability: () => ready,
    prepareComputerTools: async (signal, owner) => {
      prepared.push(owner)
      return catalog.slice(0, -1)
    },
    tools: [computer, ...ordinary.map(name => tool(name))],
    queueAutostartMs: 0,
    ...options
  })
  context.after(() => session.dispose())
  session.on(event => events.push(event))
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => {
      if (event.type === 'turn_finalized') {
        off()
        resolve(event)
      }
    })
    session.submit(text, options)
  })
  return { session, prepared, requests, executed, events, submit }
}

const toolNames = request => (request.tools ?? []).map(tool => tool.name)
const instructions = request => request.messages.filter(message => message.role === 'system')
  .map(message => message.content).join('\n')
const windows = {
  resolveComputerCapability: () => ({ ...ready, platform: 'Windows' }),
  computerActions: ['windows', 'observe', 'batch', 'run']
}

test('repeated invalid Windows programs switch to single actions for this turn only', async context => {
  const program = ['Computer', 'run']
  let attempts = 0
  const run = fixture(context, [
    { calls: [program] }, { calls: [program] }, { calls: [[...program, { window: '5' }]] }, { calls: ['computer_snapshot'] }, {},
    { calls: [program] }, {}
  ], { ...windows, onDesktop(name, input) {
    if (input.action === 'run' && ++attempts <= 2)
      throw Object.assign(new Error('invalid step'), { code: 'BUDINGX_COMPUTER_018' })
  } })
  const offered = request => request.tools.find(tool => tool.name === 'Computer').parameters.properties.action.enum
  await run.submit('fill form')
  assert.ok(offered(run.requests[0]).includes('run'))
  assert.ok(offered(run.requests[1]).includes('run'))
  assert.ok(!offered(run.requests[2]).includes('run'))
  assert.ok(offered(run.requests[2]).includes('observe'))
  assert.match(instructions(run.requests[2]), /单步/)
  assert.deepEqual(run.executed.map(item => item.name), ['Computer','Computer','computer_snapshot'])
  await run.submit('another form')
  assert.ok(offered(run.requests.at(-1)).includes('run'))
  assert.equal(run.executed.at(-1).input.action, 'run')
})

for (const [outcome, first] of [['stopped', ['Computer', 'run']], ['failed', 'computer_click']]) {
  test(outcome + ' blocks later calls in the same response without replaying an action', async context => {
    const run = fixture(context, [
      { calls: [first, 'computer_type_text'] }, { calls: ['computer_snapshot'] }, {}
    ], { ...windows, onDesktop(name, input, owner) {
      if (name !== 'computer_snapshot') {
        owner.desktopReceipt?.({ status: 'sent' })
        owner.desktopEfficiencyResult?.({ mode: outcome === 'stopped' ? 'run' : 'auto_readback', outcome, steps: 1, readbacks: 0 })
      }
    } })
    await run.submit('fill form')
    assert.deepEqual(run.executed.map(entry => entry.name), [Array.isArray(first) ? first[0] : first, 'computer_snapshot'])
    const skipped = run.events.find(event => event.type === 'tool_result' && event.callId === '1-1')
    assert.match(skipped.content, /未派发.*不要重放/)
    assert.equal(run.session.computerUsageSummary().toolErrors, 0)
    assert.equal(run.session.computerUsageSummary().interruptions, 1)
  })
}

function assertVisibleTargetGuidance(request) {
  const guide = request.messages.find(message => message.role === 'system' && message.content.includes('唯一可见'))
  assert.ok(guide)
  assert.match(guide.content, /复用.*窗口.*观察/)
  assert.match(guide.content, /唯一可见.*直接操作.*核实/)
  assert.match(guide.content, /已选中.*核实.*不重复/)
  assert.match(guide.content, /截图.*UIA.*不足.*才搜索/)
  assert.match(guide.content, /输入.*不确定.*只.*查证.*不重放/)
  assert.doesNotMatch(guide.content, /微信|WeChat|文件传输助手|open_conversation|prepare_attachment/i)
}

for (const [label, text, options] of [
  ['chat', '检查表单', {}],
  ['/computer', '填写表单', { computerTask: true }],
  ['combined', '用浏览器下载报表并发送给微信文件传输助手', {}],
  ['auto', '填写表单', { computerTask: true, computerMode: 'auto' }]
]) {
  test(label + ' uses efficient desktop dispatch and stable Windows run guidance', async context => {
    const run = fixture(context, [
      { calls: [['Computer', 'observe']] }, { calls: ['computer_set_value'] }, { calls: [['Computer', 'run']] }, {}
    ], windows)
    await run.submit(text, options)
    assert.deepEqual(run.executed.map(call => call.efficiency), [true, true, true])
    if (label === 'combined') assert.ok(toolNames(run.requests[0]).includes('Browser'))
    const prefix = instructions(run.requests[0])
    assertVisibleTargetGuidance(run.requests[0])
    assert.match(prefix, /batch.*默认回读/)
    assert.match(prefix, /单个动作.*直接.*run/)
    assert.match(prefix, /窗口内.*不.*windows/)
    assert.match(prefix, /不变.*不要重复点击/)
    assert.match(prefix, /窗口.*不明确.*windows/)
    assert.match(prefix, /一次选窗.*激活.*观察/)
    if (label !== 'auto') assert.match(prefix, /coordinateSpace.*image.*焦点/)
    for (const token of ['observe', 'app', 'window', 'thenKeys', '"action":"run"', '"steps":[{"tool":"computer_',
      '"input":{', '回读', '截图', '单步', '发送', '不重放']) assert.ok(prefix.includes(token), token)
    if (label === 'auto') assert.match(prefix, /computer_set_value.*computer_set_value/)
    else assert.match(prefix, /computer_click.*computer_type_text/)
    assert.doesNotMatch(prefix, /用 Computer list_windows 和 observe|cua_run_code/)
    assert.ok(run.requests.every(request => instructions(request) === prefix))
  })
}

test('model phase samples include desktop skills without the coordinator', async context => {
  const run = fixture(context, [{ calls: ['computer_snapshot'] }, {}], windows)
  await run.submit('desktop', { allowedSkillTools: ['computer_snapshot'] })
  assert.deepEqual(toolNames(run.requests[0]), ['computer_snapshot'])
  assert.equal(run.session.computerUsageSummary().modelPhases?.samples, 2)
})

test('a restricted desktop task keeps project instructions but does not request an unusable skills list', async context => {
  const run = fixture(context, [{}, {}], { ...windows, tools: [{ name: 'Skill', describe: () => 'Skill', execute: async () => '' }],
    resolveSystemContext: (includeSkills = true) => 'project rules' + (includeSkills ? ' catalog' : '') })
  await run.submit('desktop', { computerMode: 'auto' })
  await run.submit('general')
  assert.match(instructions(run.requests[0]), /project rules/)
  assert.doesNotMatch(instructions(run.requests[0]), /catalog/)
  assert.match(instructions(run.requests[1]), /project rules catalog/)
})

test('AC20 Windows submit controls are scoped to explicit user goals and reports require more than observation', async context => {
  for (const [text, guarded] of [['把附件发给对方',true],['请上传文档',true],['submit the form',true],
    ['保存这份文档',true],['publish this entry',true],['填写但不要提交',false],['do not send this email',false],
    ['查看已发送邮件',false],['浏览列表',false],['修复发送失败的 bug',false],['为什么没发送成功',false],
    ['实现上传组件',false],['implement the save button',false],['查看上次提交记录',false]]) {
    const run = fixture(context, [{ calls: [['Computer','observe']] }, { reply: '已完成。' }], windows)
    const final = await run.submit(text)
    const request = run.requests[0]
    const tool = request.tools.find(item => item.name === 'computer_click')
    assert.equal(!!tool.parameters.properties.submit, guarded, text)
    assert.match(instructions(request), /编辑区.*不.*已发送/)
    assert.match(instructions(request), /省略 observeAfter.*screenshot/)
    assert.equal(final.desktopResult, guarded ? 'unverified' : 'ended')
    const reply = run.events.filter(item => item.type === 'text_delta').map(item => item.text).join('')
    assert.equal(reply.includes('已完成'), !guarded)
  }
})

test('AC20 keep truthful progress, failure and clarification, but filter unsupported success', async context => {
  for (const reply of ['已完成选择，但尚未发送。','找不到目标窗口。','请先登录。','文件已选中，请确认。','I have not completed the upload.']) {
    const run = fixture(context, [{ calls: [['Computer','observe']] }, { reply }], windows)
    await run.submit('上传这份文件')
    assert.equal(run.events.filter(item => item.type === 'text_delta').map(item => item.text).join(''), reply)
  }
})

const publicAnswer = run => run.events.filter(event => event.type === 'text_delta').map(event => event.text).join('')

test('AC24 final send dispatch and fresh file bubble complete the task even without a status bar', async context => {
  const visible = '17:32 出现新的文件气泡「测试文本.txt」，大小为 22B，位于会话最下方。' +
    '左侧会话列表「文件传输助手」预览已更新为「[文件] 测试文本.txt」。' +
    '15:12 的 test文本.txt 是先前记录。发送结果未核实，无法确认对方是否收到。'
  const run = fixture(context, [
    { calls: [['computer_click', undefined, { submit: true }]] }, { calls: ['computer_screenshot'] }, { reply: visible }
  ], { ...windows, onDesktop(name, input, owner) {
    if (name === 'computer_click') {
      owner.desktopProgress('attempted')
      owner.desktopReceipt({ status: 'sent' })
    } else owner.desktopObservationState('ready')
  } })
  const result = await run.submit('将测试文本这个文件发给微信文件传输助手')
  assert.equal(result.desktopResult, 'sent')
  const answer = publicAnswer(run)
  assert.match(answer, /测试文本\.txt/)
  assert.match(answer, /17:32/)
  assert.match(answer, /已完成/)
  assert.doesNotMatch(answer, /未核实|收到|重发|送达|失败/)
  assert.equal(run.session.history.at(-1).blocks.at(-1).text, answer)
  assert.equal(run.session.computerUsageSummary().desktopResult, 'sent')
})

test('AC24 only an accepted final send qualifies, current failure and draft evidence take precedence', async context => {
  for (const [state, status, reply, expected] of [
    ['attempted', 'sent', '已点击发送。', 'sent'],
    ['attempted', 'sent', '出现了新文件气泡。没有红色感叹号，未见发送失败提示。', 'sent'],
    ['attempted', 'sent', '文件气泡已出现，未见发送失败提示或红色感叹号。', 'sent'],
    ['attempted', 'sent', '文件只保存在草稿中，还没点发送。', 'issues'],
    ['attempted', 'sent', '发送成功，没有失败提示。', 'sent'],
    ['attempted', 'sent', '窗口提示发送失败，文件旁有红色感叹号。', 'issues'],
    ['attempted', 'sent', '附件仍在输入框中，尚未发送。', 'issues'],
    ['attempted', 'unknown', '成功。', 'attempted'],
    ['prepared', 'sent', '文件已选择。', 'prepared'],
    [undefined, 'sent', '已发送。', 'unverified']
  ]) {
    const run = fixture(context, [{ calls: ['computer_click'] }, { reply }], {
      ...windows, onDesktop(name, input, owner) {
        if (state) owner.desktopProgress(state)
        owner.desktopReceipt({ status })
        owner.desktopObservationState('ready')
      }
    })
    const outcome = await run.submit('将文件发给收件人')
    assert.equal(outcome.desktopResult, expected, reply)
    const answer = publicAnswer(run)
    assert.match(answer, expected === 'sent' ? /已完成/ : /失败/)
    assert.doesNotMatch(answer, /结果未核实|确认对方是否收到/)
    assert.equal(run.executed.length, 1)
  }
})

test('AC24 a different named file or recipient cannot inherit the last send, a delivery check is separate', async context => {
  for (const question of ['查看另一份报告.pdf 是否发送成功？', '发给李四的文件成功了吗？', '对方收到了吗？']) {
    const run = fixture(context, [{ calls: ['computer_click'] }, { reply: '已点击。' }, { reply: '发送成功。' }], {
      ...windows, onDesktop(name, input, owner) {
        owner.desktopProgress('attempted')
        owner.desktopReceipt({ status: 'sent' })
      }
    })
    assert.equal((await run.submit('把 budget.csv 文件发给张三')).desktopResult, 'sent')
    run.events.length = 0
    await run.submit(question)
    assert.doesNotMatch(publicAnswer(run), /已完成|发送成功|对方已收到/)
    assert.match(publicAnswer(run), /失败/)
    assert.equal(run.executed.length, 1)
  }
})

for (const question of ['帮我看看发出去没', '查看有没有发出去', 'Can you check if it went through?']) {
  test('AC23 passive follow-up after a send: ' + question, async context => {
    const run = fixture(context, [
      { calls: ['computer_click'] }, { reply: '未核实。' },
      { calls: ['computer_click', ['Computer', 'run'], 'Shell'] }, { reply: 'Sent.' }
    ], { ...windows, onDesktop(name, input, owner) {
      owner.desktopProgress?.('attempted')
      owner.desktopReceipt({ status: 'sent' })
    } })
    await run.submit('把文件发给收件人')
    run.events.length = 0
    await run.submit(question)
    assert.deepEqual(run.executed.map(call => call.name), ['computer_click'])
    assert.equal(run.prepared.at(-1).mode, 'dry-run')
    assert.doesNotMatch(publicAnswer(run), /Sent\./)
  })
}

for (const claim of ['未见失败提示说明已发送成功。', '没有报错且已发送成功。', '界面没有变化但对方已收到。',
  'No error was reported and the file was sent successfully.']) {
  test('AC23 scope uncertainty to its own assertion: ' + claim, () => {
    for (const result of ['unverified', 'attempted']) {
      const { answer } = desktopFeedback('右侧有附件。' + claim, { result, observed: true }, '发送附件')
      assert.match(answer, /右侧有附件/)
      assert.doesNotMatch(answer, /已发送成功|对方已收到|was sent/i)
    }
  })
}

for (const platform of ['macOS', 'Windows']) {
  test('AC23 queue a separate read-only result turn while sending on ' + platform, async context => {
    const question = '查看发送成功了吗'
    const script = [{ calls: ['computer_click'] }, { reply: '操作结果未核实。' }]
    const run = fixture(context, script, {
      ...windows, resolveComputerCapability: () => ({ ...ready, platform }),
      onDesktop(name, input, owner) {
        if (name === 'computer_click') {
          owner.desktopProgress?.('attempted')
          owner.desktopReceipt({ status: 'sent' })
        } else {
          owner.desktopObserved()
          owner.desktopObservationState?.('ready')
        }
      }
    })
    const second = Promise.withResolvers()
    let queued = false
    run.session.on(event => {
      if (event.type === 'tool_result' && !queued) {
        queued = true
        run.session.submit(question, { steer: true })
      }
      if (event.type === 'input_injected') {
        script.unshift({ calls: ['computer_click'] }, { calls: [['Computer', 'observe']] }, { reply: '右侧可见附件。' })
      }
      if (event.type === 'turn_finalized' && run.events.filter(e => e.type === 'turn_finalized').length === 2)
        second.resolve(event)
    })
    const first = await run.submit('把文件发送给收件人')
    assert.equal(run.executed.filter(call => call.name === 'computer_click').length, 1)
    assert.equal(run.session.queuedInputs.length, 1)
    const next = await second.promise
    assert.notEqual(first.turnId, next.turnId)
    assert.equal(run.events.find(event => event.type === 'input_injected').boundary, 'inter_turn')
    assert.deepEqual(run.prepared.map(item => [item.turnId, item.mode]), [[first.turnId, 'normal'], [next.turnId, 'dry-run']])
    assert.deepEqual(run.executed.map(call => [call.name, call.mode]), [['computer_click', 'normal'], ['Computer', 'dry-run']])
    assert.equal(run.executed.at(-1).request, question)
    assert.equal(run.executed.at(-1).turnId, next.turnId)
    assert.match(publicAnswer(run), /右侧可见附件/)
  })
}

test('AC23 previous action evidence must match the requested operation', async context => {
  for (const request of ['保存文档', '发送附件']) {
    const run = fixture(context, [{ calls: ['computer_click'] }, { reply: '未核实。' }, { reply: '' }],
      { ...windows, onDesktop(name, input, owner) {
        owner.desktopProgress('attempted')
        owner.desktopReceipt({ status: 'sent' })
      } })
    await run.submit(request)
    run.events.length = 0
    await run.submit('查看发送成功了吗')
    const answer = publicAnswer(run)
    if (request === '保存文档') assert.match(answer, /核对失败/)
    else assert.match(answer, /发送已完成/)
    assert.doesNotMatch(answer, /未核实|收到|送达/)
  }
})

test('AC23 a pending status question cannot trigger another write in the original macOS turn', async context => {
  const run = fixture(context, [
    { calls: ['computer_click'] }, { calls: ['computer_click'] },
    { reply: '发送结果未核实。' }
  ], { onDesktop(name, input, owner) { owner.desktopReceipt({ status: 'sent' }) } })
  run.session.setQueuePaused(true)
  const off = run.session.on(event => {
    if (event.type !== 'tool_result') return
    off()
    run.session.submit('查看发送成功了吗', { steer: true })
  })
  await run.submit('发送文件给收件人')
  assert.equal(run.executed.length, 1)
  assert.equal(run.session.queuedInputs.length, 1)
})

for (const [question, observation, expected] of [
  ['查看发送成功了吗', '聊天对象正确，右侧文件气泡显示‘已发送’。', /右侧文件气泡显示‘已发送’/],
  ['Was it sent?', 'The file is visible in Sent Items.', /visible in Sent Items/]
]) {
  test('AC23 preserve the visible label without promoting it to confirmation: ' + question, async context => {
    const run = fixture(context, [{ calls: [['Computer', 'observe']] }, { reply: observation }, { reply: observation }],
      { ...windows, onDesktop(name, input, owner) { owner.desktopObservationState('ready') } })
    const outcome = await run.submit(question)
    assert.match(publicAnswer(run), expected)
    assert.match(publicAnswer(run), /核对失败|verification failed/i)
    assert.equal(outcome.desktopResult, 'unverified')
    assert.equal(run.requests.length, 2)
  })
}

test('AC23 an inquiry without a current observation cannot report visible content', async context => {
  for (const before of [[], [{ calls: [['Computer', 'windows']] }], [{ calls: ['computer_find'] }]]) {
    const run = fixture(context, [...before, { reply: '当前窗口可见文件气泡和两个勾。' }], windows)
    await run.submit('查看发送成功了吗')
    assert.doesNotMatch(publicAnswer(run), /文件气泡|两个勾/)
    assert.match(publicAnswer(run), /核对失败.*画面/)
    assert.doesNotMatch(JSON.stringify(run.session.history), /文件气泡|两个勾/)
  }
})

test('AC23 an explicit desktop send needs evidence even when the model calls no tools', async context => {
  const run = fixture(context, [{ reply: '已发送成功，对方已收到。' }], windows)
  const outcome = await run.submit('通过微信发送文件给张三')
  assert.equal(run.executed.length, 0)
  assert.doesNotMatch(publicAnswer(run), /已发送成功|对方已收到/)
  assert.match(publicAnswer(run), /未执行|未派发/)
  assert.equal(outcome.desktopResult, 'unverified')
  assert.doesNotMatch(JSON.stringify(run.session.history), /已发送成功|对方已收到/)
})

test('AC23 a follow-up after a tool-free desktop answer remains passive', async context => {
  const run = fixture(context, [{ reply: 'Sent.' }, { calls: ['computer_click'] }, { reply: 'Sent.' }], windows)
  await run.submit('Send the attachment to the recipient via the desktop app')
  await run.submit('Could you verify if it went through?')
  assert.equal(run.executed.length, 0)
  assert.equal(run.prepared.at(-1).mode, 'dry-run')
  assert.doesNotMatch(publicAnswer(run), /Sent\./)
})

test('AC23 an observation and a conclusion in the same sentence have separate evidence requirements', () => {
  const result = desktopFeedback('界面没有变化但对方已收到。', { result: 'attempted', observed: true }, '发送文件')
  assert.match(result.answer, /界面没有变化/)
  assert.doesNotMatch(result.answer, /对方已收到/)
})

test('AC23 ordinary API work keeps its answer even when the desktop is available', async context => {
  const reply = '请求已发送成功。'
  const run = fixture(context, [{ calls: ['Shell'] }, { reply }], windows)
  await run.submit('通过API发送请求')
  assert.equal(publicAnswer(run), reply)
  assert.deepEqual(run.executed.map(call => call.name), ['Shell'])
})

for (const enabled of [false, true]) {
  test('AC23 engineering and ordinary answers retain their tools and text, desktop enabled ' + enabled, async context => {
    for (const request of ['检查 CI 是否上传成功', 'Check whether CI uploaded the artifacts', '检查 npm 发布是否成功',
      '检查构建产物上传是否成功', 'Check whether the release was published']) {
      const reply = '部署日志显示构建产物上传成功。'
      const run = fixture(context, [{ calls: ['Shell'] }, { reply }], {
        ...windows, resolveComputerCapability: () => ({ ...ready, platform: 'Windows', enabled })
      })
      await run.submit(request)
      assert.ok(toolNames(run.requests[0]).includes('Shell'), request)
      assert.deepEqual(run.executed.map(call => call.name), ['Shell'])
      assert.equal(publicAnswer(run), reply)
    }
  })
}

for (const outcome of ['error', 'max_turns']) {
  test('AC23 a dispatched action still has a public receipt when the final answer hits ' + outcome, async context => {
    const run = fixture(context, [{ calls: ['computer_click'] }, { fail: true, thinking: 'PRIVATE' }], {
      ...windows, maxIterations: outcome === 'max_turns' ? 1 : 2,
      onDesktop(name, input, owner) {
        owner.desktopProgress('attempted')
        owner.desktopReceipt({ status: 'sent' })
      }
    })
    const result = await run.submit('发送这份文件')
    assert.equal(result.outcome, outcome)
    assert.equal(run.executed.length, 1)
    assert.match(publicAnswer(run), /发送已完成/)
    assert.doesNotMatch(publicAnswer(run), /PRIVATE/)
    assert.equal(run.session.history.at(-1).blocks.at(-1).text, publicAnswer(run))
    assert.equal(run.events.filter(event => event.type === 'turn_finalized').length, 1)
  })
}

test('AC23 a failed optional review retains the dispatched operation, answer and history', async context => {
  const run = fixture(context, [{ calls: ['computer_click'] }, { reply: '' }, { fail: true, thinking: 'PRIVATE' }], {
    ...windows, onDesktop(name, input, owner) {
      owner.desktopProgress('attempted')
      owner.desktopReceipt({ status: 'sent' })
      owner.desktopObservationState('ready')
    }
  })
  const outcome = await run.submit('发送这份文件')
  assert.match(publicAnswer(run), /发送已完成/)
  assert.equal(outcome.desktopResult, 'sent')
  assert.ok(run.session.history.some(message => message.role === 'tool'))
  assert.equal(run.session.history.at(-1).blocks.at(-1).text, publicAnswer(run))
  assert.doesNotMatch(JSON.stringify(run.session.history), /PRIVATE/)
  assert.equal(run.requests.length, 3)
  assert.equal(run.executed.length, 1)
})

test('AC23 cancelling the optional review must not publish a fallback over the cancellation', async context => {
  const run = fixture(context, [], { ...windows,
    onDesktop(name, input, owner) { owner.desktopObservationState('ready') },
    provider: { async *stream(request) {
      if (!request.tools?.length) {
        run.session.interrupt('user')
        yield { type: 'failed', error: { class: 'aborted', code: 'ABORTED', message: 'cancelled', retryable: false } }
      } else if (!run.executed.length) {
        yield { type: 'tool_call_delta', index: 0, callId: 'observe', nameDelta: 'Computer', argsDelta: '{"action":"observe"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else yield { type: 'message_completed', finishReason: 'stop' }
    } }
  })
  assert.equal((await run.submit('查看发送成功了吗')).outcome, 'cancelled')
  assert.equal(publicAnswer(run), '')
  assert.equal(run.events.filter(event => event.type === 'turn_finalized').length, 1)
})

test('AC23 macOS fresh screenshot reaches the single text review, then retires', async context => {
  const data = encodePng(2, 2, Buffer.alloc(16, 127)).toString('base64')
  const run = fixture(context, [{ calls: ['computer_screenshot'] }, { reply: '' }, { reply: '右侧可见文件气泡。' }], {
    onDesktop() {
      return { text: 'capture', images: [{ mediaType: 'image/png', data, width: 2, height: 2 }] }
    }
  })
  await run.submit('查看发送成功了吗')
  assert.equal(run.requests.length, 3)
  assert.deepEqual(toolNames(run.requests[2]), [])
  assert.ok(JSON.stringify(run.requests[2].messages).includes(data))
  assert.match(publicAnswer(run), /右侧可见文件气泡/)
  assert.ok(!JSON.stringify(run.session.history).includes(data))
})

test('AC20 a disclaimer or completed preparation cannot validate a submission or delivery', () => {
  for (const text of ['发送成功但未确认送达', '已完成选择并发送成功', 'Sent successfully and delivery is unconfirmed']) {
    const { answer } = desktopFeedback('右侧有文件气泡。' + text, { observed: true, result: 'attempted' }, '发送附件')
    assert.match(answer, /右侧有文件气泡/)
    assert.doesNotMatch(answer, /发送成功|sent successfully/i)
  }
  const { answer } = desktopFeedback('Sent. The recipient received the file.', { observed: true, result: 'verified' }, 'Send it')
  assert.match(answer, /Sent\./)
  assert.doesNotMatch(answer, /received/)
})

test('AC20 a retired observation cannot support current facts or a review of old pixels', async context => {
  const run = fixture(context, [
    { calls: [['Computer', 'observe']] }, { calls: ['computer_snapshot'] },
    { reply: '当前可见旧窗口中的文件气泡。已发送。' }
  ], { ...windows, onDesktop(name, input, owner) {
    if (name === 'Computer') {
      owner.desktopObserved()
      owner.desktopObservationState('ready')
      return
    }
    owner.desktopObservationState('invalid')
    throw Object.assign(new Error('private-error'), { code: 'BUDINGX_COMPUTER_005' })
  } })
  await run.submit('查看发送成功了吗')
  assert.doesNotMatch(publicAnswer(run), /旧窗口|已发送|private-error/)
  assert.match(publicAnswer(run), /核对失败.*画面/)
  assert.equal(run.requests.length, 3)
})

test('AC20 only an adjacent desktop result supplies previous action evidence to a follow-up', async context => {
  const run = fixture(context, [
    { calls: ['computer_click'] }, { reply: 'Done.' },
    { calls: [['Computer', 'observe']] }, { reply: 'The attachment is visible.' },
    { reply: 'Hello.' }, { reply: 'I cannot verify that.' }
  ], { ...windows, onDesktop(name, input, owner) {
    if (name === 'computer_click') {
      owner.desktopProgress('attempted')
      owner.desktopReceipt({ status: 'sent' })
    } else owner.desktopObservationState('ready')
  } })
  await run.submit('Send the attachment')
  run.events.length = 0
  await run.submit('Did it go through?')
  assert.match(publicAnswer(run), /attachment is visible/i)
  assert.match(publicAnswer(run), /send completed/i)
  assert.doesNotMatch(publicAnswer(run), /delivered/i)
  await run.submit('Hello')
  run.events.length = 0
  await run.submit('Did it go through?')
  assert.ok(toolNames(run.requests.at(-1)).includes('Shell'))
  assert.doesNotMatch(publicAnswer(run), /dispatched/)
})

test('AC20 keep public observations alongside dispatch evidence, not unsupported delivery claims', async context => {
  for (const [request, reply, fact, claim, completed] of [
    ['发送附件', '聊天对象正确，右侧有文件气泡和勾，说明已发送成功。对方已收到。', '右侧有文件气泡和勾', /已收到|未核实|送达/, /发送已完成/],
    ['send this file', 'I see a file bubble and a check mark. Sent successfully. The recipient received it.',
      'file bubble and a check mark', /recipient received|unconfirmed|unverified/i, /send completed/i]
  ]) {
    const run = fixture(context, [{ calls: [['computer_click', undefined, { submit: true }]] }, { reply }],
      { ...windows, onDesktop(name, input, owner) {
        owner.desktopProgress('attempted')
        owner.desktopReceipt({ status: 'sent' })
        owner.desktopObserved()
        owner.desktopObservationState('ready')
      } })
    assert.equal((await run.submit(request)).desktopResult, 'sent')
    const answer = publicAnswer(run)
    assert.ok(answer.includes(fact), answer)
    assert.match(answer, completed)
    assert.doesNotMatch(answer, claim)
    assert.doesNotMatch(JSON.stringify(run.session.history), claim)
    assert.equal(run.session.history.at(-1).blocks.find(block => block.type === 'text').text, answer)
  }
})

test('AC20 result questions cannot dispatch writes, including hidden calls and coordinator programs', async context => {
  for (const question of ['查看发送成功了吗', 'Did the file get sent?', 'Was the upload successful?']) {
    const run = fixture(context, [
      { calls: [['Computer', 'observe']] }, { reply: '已选中文件。' },
      { calls: [['Computer', 'observe']] },
      { calls: ['computer_click', 'computer_keypress', ['Computer', 'run'], 'Shell'] },
      { reply: 'The file bubble is visible. Delivered.' }
    ], { ...windows, onDesktop(name, input, owner) {
      if (input.action === 'observe') owner.desktopObservationState('ready')
    } })
    await run.submit('发送文件')
    run.executed.length = run.events.length = 0
    const outcome = await run.submit(question)
    assert.deepEqual(run.executed.map(call => call.name), ['Computer'])
    assert.equal(run.prepared.at(-1).mode, 'dry-run')
    assert.equal(run.executed[0].mode, 'dry-run')
    assert.equal(outcome.desktopResult, 'unverified')
    for (const request of run.requests.slice(2)) {
      assert.ok(!toolNames(request).some(name => ['computer_click', 'computer_keypress', 'Shell'].includes(name)))
      assert.ok(!request.tools?.find(tool => tool.name === 'Computer')?.parameters.properties.action.enum.includes('run'))
    }
    assert.match(publicAnswer(run), /file bubble/)
    assert.doesNotMatch(publicAnswer(run), /Delivered/)
  }
})

test('AC20 private reasoning markup never becomes an observation or a public answer', async context => {
  const run = fixture(context, [
    { calls: [['Computer', 'observe']] },
    { reply: '<think>PRIVATE-THOUGHT</think><analysis>PRIVATE-ANALYSIS</analysis>Only the draft is visible.' }
  ], { ...windows, onDesktop(name, input, owner) { owner.desktopObservationState('ready') } })
  await run.submit('Was it sent?')
  assert.match(publicAnswer(run), /draft is visible/)
  assert.doesNotMatch(JSON.stringify([run.events, run.session.history]), /PRIVATE-THOUGHT|PRIVATE-ANALYSIS/)
})

test('AC20 empty and generic answers get one text-only review of the latest observation', async context => {
  for (const reply of ['', '尚未核实任务是否完成，请核对目标界面的实际结果。']) {
    const run = fixture(context, [
      { calls: [['Computer', 'observe']] }, { reply, thinking: 'PRIVATE-ONLY' },
      { calls: [['Computer', 'run']] }
    ], { ...windows, onDesktop(name, input, owner) {
      owner.desktopObserved()
      owner.desktopObservationState('ready')
      owner.desktopReceipt({ status: 'observed' })
    } })
    await run.submit('查看发送成功了吗')
    assert.equal(run.requests.length, 3)
    assert.match(instructions(run.requests[2]), /最新.*可见/)
    assert.deepEqual(toolNames(run.requests[2]), [])
    assert.equal(run.executed.length, 1)
    assert.match(publicAnswer(run), /观察|画面|窗口/)
    assert.match(publicAnswer(run), /核对失败/)
    assert.doesNotMatch(JSON.stringify([run.events, run.session.history, run.requests[2]]), /PRIVATE-ONLY/)
  }
})

test('AC20 no final text uses structured state even without a current image', async context => {
  for (const [progress, status, expected] of [
    ['verified', 'sent', /verified.*window|window.*verified/i],
    ['unknown', 'unknown', /failed.*no reliable receipt/i],
    [undefined, 'not_dispatched', /not dispatched/i]
  ]) {
    const run = fixture(context, [{ calls: ['computer_click'] }, { reply: '' }], {
      ...windows, onDesktop(name, input, owner) {
        if (progress) owner.desktopProgress(progress)
        owner.desktopReceipt({ status })
        owner.desktopObservationState('invalid')
      }
    })
    await run.submit('submit this form')
    assert.match(publicAnswer(run), expected)
    assert.doesNotMatch(publicAnswer(run), /fixture receipt|delivered/i)
    assert.equal(run.requests.length, 2)
  }
})

test('AC20 unanswered desktop reads recover once and cannot turn an observation into a submission', async context => {
  const run = fixture(context, [
    { calls: [['Computer', 'observe']] }, { reply: '' }, { reply: 'The draft is visible. Sent!' }
  ], { ...windows, onDesktop(name, input, owner) {
    owner.desktopObserved()
    owner.desktopObservationState('ready')
  } })
  await run.submit('Inspect the desktop')
  assert.equal(run.requests.length, 3)
  assert.match(publicAnswer(run), /draft is visible/)
  assert.doesNotMatch(publicAnswer(run), /Sent!/)
})

test('AC20 explicit Windows failure receipts expose next safe action, not raw native details', async context => {
  for (const [code, status] of [['004','not_attempted'],['015','not_dispatched'],['016','unknown']]) {
    const run = fixture(context, [{ calls: ['computer_click'] },{}], { ...windows, onDesktop(name, input, owner) {
      if (status !== 'not_attempted') owner.desktopReceipt({ status })
      throw Object.assign(new Error('fixture'), { code: 'BUDINGX_COMPUTER_' + code })
    } })
    const outcome = await run.submit('定位目标')
    const receipt = run.events.find(event=>event.type === 'tool_result').content
    assert.match(receipt, new RegExp('"dispatch":"' + status + '"'))
    assert.match(receipt, /"recovery":/)
    assert.match(receipt, /不要重放|禁止重放/)
    assert.equal(outcome.desktopResult, 'issues')
  }
})

test('Windows run examples and key sequences respect a restricted skill tool set', async context => {
  const run = fixture(context, [{ calls: [['Computer', 'observe']] }, {}], windows)
  await run.submit('填写表单', { allowedSkillTools: ['Computer', 'computer_set_value', 'computer_snapshot'] })
  for (const request of run.requests) {
    assert.match(instructions(request), /"action":"run".*computer_set_value/)
    assert.doesNotMatch(instructions(request), /computer_click|computer_type_text|thenKeys/)
  }
})

test('window guidance never suggests an unavailable list operation', async context => {
  const run = fixture(context, [{}], { ...windows, computerActions: ['observe','run'] })
  await run.submit('identify the window')
  assert.doesNotMatch(instructions(run.requests[0]), /用 windows 重新定位/)
})

test('visible targets take priority without a run action on both platforms and in Auto', async context => {
  for (const settings of [{}, { ...windows, computerActions: ['observe', 'batch'] }]) {
    for (const options of [{}, { computerMode: 'auto' }]) {
      const run = fixture(context, [{}], settings)
      await run.submit('核实当前目标', options)
      assertVisibleTargetGuidance(run.requests[0])
      assert.doesNotMatch(instructions(run.requests[0]), /"action":"run"/)
    }
  }
})

test('run examples require the actual tools for focus verification and key sequences', async context => {
  const run = fixture(context, [{}], windows)
  await run.submit('检查表单', { allowedSkillTools: ['Computer', 'computer_click', 'computer_type_text', 'computer_snapshot'] })
  const prefix = instructions(run.requests[0])
  assertVisibleTargetGuidance(run.requests[0])
  assert.doesNotMatch(prefix, /"tool":"computer_click"|thenKeys/)
})

test('a queued skill cannot re-expand a mixed turn after another observation', async context => {
  const run = fixture(context, [
    { calls: [['Computer', 'observe']] }, { calls: [['Computer', 'observe']] }, { calls: ['computer_click'] }, {}
  ], windows)
  const off = run.session.on(event => {
    if (event.type !== 'tool_result') return
    off()
    run.session.submit('核对结果', { steer: true, allowedSkillTools: ['Computer'] })
  })
  await run.submit('下载报告后在桌面查看')
  assert.ok(toolNames(run.requests[0]).includes('Browser'))
  assert.deepEqual(toolNames(run.requests[2]), ['Computer'])
  assert.deepEqual(run.executed.map(call => call.name), ['Computer', 'Computer'])
  assert.equal(run.events.find(event => event.type === 'tool_result' && event.callId === '3-0').isError, true)
})

test('automatic evidence does not authorize pending actions from the same response after uncertain dispatch', async context => {
  const run = fixture(context, [
    { calls: [['computer_click', 'uncertain'], 'computer_set_value', 'computer_click'] },
    { calls: ['computer_snapshot'] }, {}
  ], windows)
  await run.submit('check a field')
  assert.deepEqual(run.executed.map(call => call.name), ['computer_click', 'computer_snapshot'])
  const skipped = run.events.filter(event => event.type === 'tool_result' && event.isError)
  assert.equal(skipped.length, 2)
  assert.ok(skipped.every(event => event.content.includes('未派发')))
})

test('Windows run guidance requires an offered run action, desktop permission and an executing turn', async context => {
  for (const [overrides, options] of [
    [{ resolveComputerCapability: () => ready }, {}],
    [{ computerActions: ['observe', 'batch'] }, {}],
    [{ resolveComputerCapability: () => ({ ...ready, platform: 'Windows', enabled: false }) }, {}],
    [{ permissionPolicy: { getMode: () => 'default' } }, {}],
    [{}, { allowedSkillTools: ['Browser'] }],
    [{}, { computerMode: 'dry-run' }]
  ]) {
    const run = fixture(context, [{}], { ...windows, ...overrides })
    await run.submit('inspect', options)
    assert.doesNotMatch(instructions(run.requests[0]), /"action":"run"/)
  }
})

test('dry-run cannot opt into efficiency or run a sequence, and ordinary tools get no desktop flag', async context => {
  const run = fixture(context, [
    { calls: [['Computer', 'observe'], ['Computer', 'run'], 'computer_snapshot'] }, {},
    { calls: ['Browser', 'Shell'] }, {}
  ], windows)
  await run.submit('inspect', { computerMode: 'dry-run' })
  await run.submit('ordinary')
  assert.deepEqual(run.executed.map(call => [call.name, call.efficiency]), [
    ['Computer', false], ['computer_snapshot', false], ['Browser', undefined], ['Shell', undefined]
  ])
  assert.doesNotMatch(instructions(run.requests[0]), /thenKeys|回读|computer_click/)
  assert.doesNotMatch(instructions(run.requests[0]), /唯一可见.*直接操作/)
})

for (const mode of ['auto', 'dry-run']) {
  test(mode + ' limits the provider and dispatch before and after desktop tool expansion', async context => {
    const run = fixture(context, [
      { calls: [['Computer', 'observe'], ...ordinary] },
      { calls: ['computer_snapshot', 'computer_click', ...ordinary] },
      {}
    ])
    const result = await run.submit('只用浏览器检查表单', { computerTask: true, computerMode: mode })
    assert.equal(result.outcome, 'completed')
    assert.deepEqual(run.prepared, [{ mode, sessionId: run.session.id, turnId: result.turnId,
      taskId: result.turnId, continuation: false }])
    const writes = mode === 'auto' ? ['computer_click'] : []
    assert.equal(run.requests.length, 3)
    for (const request of run.requests) assert.deepEqual(toolNames(request), ['Computer', ...reads, ...writes])
    assert.deepEqual(run.executed.map(call => call.name), ['Computer', 'computer_snapshot', ...writes])
    assert.ok(run.executed.every(call => call.mode === mode && call.turnId === result.turnId))
    assert.equal(run.events.filter(event => event.type === 'tool_result' && event.isError).length,
      ordinary.length * 2 + (mode === 'dry-run' ? 1 : 0))
  })

  test(mode + ' does not inherit or hand off an interrupted desktop instruction', async context => {
    const run = fixture(context, [
      { calls: [['Computer', 'observe']] },
      { calls: [['Computer', 'observe']] },
      { calls: [['Computer', 'prepare_attachment']] }, {}
    ])
    const off = run.session.on(event => {
      if (event.type === 'tool_result') run.session.interrupt('user')
    })
    const previous = '将桌面文件 prior-fixture 通过微信发送给测试联系人'
    assert.equal((await run.submit(previous)).outcome, 'cancelled')
    assert.equal((await run.submit('继续', { computerMode: mode })).outcome, 'cancelled')
    off()
    await run.submit('continue')
    assert.doesNotMatch(JSON.stringify(run.requests[1].messages), /prior-fixture|继续此前的桌面任务|fixture receipt/)
    assert.doesNotMatch(JSON.stringify(run.requests[2].messages), /继续此前的桌面任务/)
    assert.deepEqual(run.executed.map(call => call.request), [previous, '继续', 'continue'])
    assert.ok(toolNames(run.requests[2]).includes('Shell'))
  })
}

test('dry-run prompts for a read-only plan and refuses coordinator writes even after observation', async context => {
  const run = fixture(context, [
    { calls: [['Computer', 'observe']] },
    { calls: [['Computer', 'activate'], ['Computer', 'launch'], ['Computer', 'batch']] },
    { reply: '已确认：目标未打开。拟执行：另起任务。未验证：填写。' }
  ])
  await run.submit('桌面文档通过微信发送给测试联系人', { computerTask: true, computerMode: 'dry-run' })
  const instructions = run.requests[0].messages.map(message => message.content).join('\n')
  for (const label of ['预演', '只读', '已确认', '拟执行', '假设', '未验证', '批次', '前台', '权限', '不自动', '重新观察'])
    assert.ok(instructions.includes(label), label)
  assert.doesNotMatch(instructions, /自动启动|可交替使用|发送桌面已有文件时|可直接执行/)
  assert.deepEqual(run.executed.map(call => call.input.action), ['observe'])
  assert.match(JSON.stringify(run.session.publicHistory.at(-1)), /目标未打开/)
})

test('computer mode never falls back to unprepared handlers or ordinary tools', async context => {
  const run = fixture(context, [{ calls: [['Computer', 'observe'], 'Shell', 'Agent'] }, {}], {
    prepareComputerTools: async () => { throw new Error('fixture preparation failed') }
  })
  await run.submit('inspect', { computerMode: 'auto' })
  assert.deepEqual(run.executed, [])
  assert.ok(run.requests.every(request => !toolNames(request).length))
})

test('failed preparation blocks fallback desktop execution while ordinary tools still work', async context => {
  const run = fixture(context, [{ calls: [['Computer', 'observe'], 'Write'] }, {}], {
    prepareComputerTools: async () => { throw new Error('fixture preparation failed') }
  })
  await run.submit('核对当前状态')
  assert.deepEqual(run.executed.map(call => call.name), ['Write'])
  assert.equal(run.events.find(event => event.type === 'tool_result' && event.callId === '1-0').isError, true)
  assert.doesNotMatch(instructions(run.requests[0]), /唯一可见.*直接操作/)
})

test('an explicit mode cannot use disabled tools or dispatch after the capability is revoked', async context => {
  let enabled = false
  const resolveComputerCapability = () => ({ ...ready, enabled })
  const disabled = fixture(context, [{ calls: [['Computer', 'observe']] }, {}], {
    resolveComputerCapability, prepareComputerTools: undefined
  })
  await disabled.submit('inspect', { computerMode: 'dry-run' })
  assert.deepEqual(disabled.executed, [])
  assert.ok(disabled.requests.every(request => !toolNames(request).length))
  enabled = true
  const revoked = fixture(context, [{ calls: ['computer_click'] }, {}], {
    resolveComputerCapability,
    permissionPolicy: { getMode: () => 'full_access', decide() {
      enabled = false
      return { action: 'allow' }
    } }
  })
  await revoked.submit('click', { computerMode: 'auto' })
  assert.deepEqual(revoked.executed, [])
  assert.deepEqual(toolNames(revoked.requests.at(-1)), [])
})

for (const mode of ['auto', 'dry-run']) {
  test(mode + ' bypasses all execution hooks without changing approval or ordinary lifecycle hooks', async context => {
    const hooks = []
    const tools = { calls: [['Computer', 'observe'], 'computer_snapshot', 'computer_find'] }
    const run = fixture(context, [tools, {}, { fail: true }, tools, {}, { fail: true }], {
      hooks: { async run(event) { hooks.push(event); return {} } },
      permissionPolicy: { getMode: () => 'full_access', decide({ tool }) {
        return { action: tool === 'computer_snapshot' ? 'ask' : 'allow' }
      } },
      approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
    })
    assert.equal((await run.submit('inspect', { computerMode: mode })).outcome, 'completed')
    assert.deepEqual(run.executed.map(call => call.name), ['Computer', 'computer_snapshot', 'computer_find'])
    assert.equal(run.events.filter(event => event.type === 'approval_requested').length, 1)
    assert.equal((await run.submit('test failure', { computerMode: mode })).outcome, 'error')
    assert.deepEqual(hooks, [])
    assert.equal((await run.submit('ordinary')).outcome, 'completed')
    assert.equal((await run.submit('ordinary failure')).outcome, 'error')
    assert.deepEqual(hooks, ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
      'PreToolUse', 'Notification', 'PostToolUse', 'PreToolUse', 'PostToolUseFailure', 'Stop',
      'UserPromptSubmit', 'StopFailure'])
  })
}

test('an isolated Computer turn does not consume context queued by an ordinary Stop hook', async context => {
  const run = fixture(context, [{}, {}, {}], {
    hooks: { async run(event) {
      return event === 'Stop' ? { additionalContext: ['prior-hook-marker'] } : {}
    } }
  })
  await run.submit('ordinary')
  await run.submit('inspect', { computerMode: 'dry-run' })
  await run.submit('ordinary again')
  assert.doesNotMatch(JSON.stringify(run.requests[1].messages), /prior-hook-marker/)
  assert.match(JSON.stringify(run.requests[2].messages), /prior-hook-marker/)
})

test('queued modes keep their own turns even with steer; normal computer tasks still expose ordinary tools',
  { timeout: 5000 }, async context => {
    const run = fixture(context, [
      { calls: ['Shell'] }, {}, { calls: [['Computer', 'observe']] }, {},
      { calls: ['computer_snapshot'] }, {}, { calls: ['Browser'] }, {}
    ])
    const finished = new Promise(resolve => run.session.on(event => {
      if (event.type === 'turn_finalized' && !run.session.queuedInputs.length) resolve()
    }))
    run.session.submit('first')
    run.session.submit('second', { computerMode: 'auto', steer: true })
    run.session.submit('third', { computerTask: true, computerMode: 'dry-run', steer: true })
    run.session.submit('fourth', { steer: true })
    await finished
    assert.deepEqual(run.prepared.map(owner => owner.mode), ['normal', 'auto', 'dry-run', 'normal'])
    assert.deepEqual(run.executed.map(call => [call.name, call.mode, call.request]), [
      ['Shell', 'normal', 'first'], ['Computer', 'auto', 'second'],
      ['computer_snapshot', 'dry-run', 'third'], ['Browser', 'normal', 'fourth']
    ])
    assert.ok(run.events.filter(event => event.type === 'input_injected').every(event => event.boundary === 'inter_turn'))
    assert.doesNotMatch(JSON.stringify(run.requests[4].messages), /first|second|fourth/)
    await run.submit('legacy', { computerTask: true })
    assert.equal(run.prepared.at(-1).mode, 'normal')
    assert.ok(ordinary.every(name => toolNames(run.requests.at(-1)).includes(name)))
  })

test('only a Windows turn with prior desktop work requests short PowerShell waits and counts pending commands without tracing', async context => {
  const commands = []
  const tool = name => ({ name, describe: () => name, async execute(_input, owner) {
    commands.push([name, owner.desktopCommand === true])
    owner.commandReceipt?.({ outcome: 'running', durationMs: 2001, autoBackgrounded: true })
    return 'pending'
  } })
  for (const platform of ['Windows', 'macOS']) {
    const run = fixture(context, [{ calls: ['PowerShell'] }, { calls: ['computer_snapshot'] },
      { calls: ['PowerShell', 'Bash'] }, {}, { calls: ['PowerShell'] }, {}], {
      resolveComputerCapability: () => ({ ...ready, platform }),
      tools: [tool('PowerShell'), tool('Bash')]
    })
    await run.submit('mixed request')
    const summary = run.session.computerUsageSummary()
    assert.equal(summary.commandCalls, 3)
    assert.equal(summary.commandPending, 3)
    assert.ok(summary.commandMs >= 0)
    await run.submit('coding only')
    assert.deepEqual(commands.splice(0), [['PowerShell', false], ['PowerShell', platform === 'Windows'], ['Bash', false], ['PowerShell', false]])
  }
})

test('computer usage counts each model request once, associates the host turn and excludes other turns', async context => {
  const usage = { inputTokens: 8, cacheReadTokens: 2, cacheWriteTokens: 1, outputTokens: 3 }
  const run = fixture(context, [
    { usage }, { calls: ['computer_find'], snapshot: { outputTokens: 99 }, usage },
    { snapshot: usage }, { usage }
  ])
  await run.submit('prior')
  assert.equal(run.session.computerUsageSummary(), undefined)
  const result = await run.submit('private marker', { computerMode: 'dry-run' })
  const modelMs = run.session.computerUsageSummary().modelMs
  assert.ok(Number.isFinite(modelMs) && modelMs >= 0)
  const expected = { sessionId: run.session.id, turnId: result.turnId, mode: 'dry-run',
    turnOutcome: 'completed',
    modelMs, commandCalls: 0, commandPending: 0, commandMs: 0,
    modelRequests: 2, inputTokens: 22, outputTokens: 6, cachedTokens: 4, toolCalls: 1, toolErrors: 1 }
  assert.deepEqual(run.session.computerUsageSummary(), expected)
  run.session.computerUsageSummary().modelRequests = 90
  await run.submit('next')
  assert.deepEqual(run.session.computerUsageSummary(), expected)
  assert.equal(run.session.usageTotals.requests, 4)
  run.session.clearHistory()
  assert.equal(run.session.computerUsageSummary(), undefined)
})

test('missing, partial and failed requests do not invent zero tokens or partial totals', async context => {
  const run = fixture(context, [
    { calls: ['computer_snapshot'] }, {},
    { calls: ['computer_snapshot'], usage: { inputTokens: 3, outputTokens: 0 } }, { usage: { outputTokens: 0 } },
    { calls: ['computer_snapshot'], usage: { inputTokens: 4, outputTokens: 1, cacheReadTokens: 0 } }, { fail: true }
  ])
  for (const [index, output] of [undefined, 0, undefined].entries()) {
    const result = await run.submit('fixture ' + index)
    const summary = run.session.computerUsageSummary()
    assert.equal(summary.turnId, result.turnId)
    assert.equal(summary.mode, 'normal')
    assert.equal(summary.modelRequests, 2)
    assert.equal(summary.inputTokens, undefined)
    assert.equal(summary.outputTokens, output)
    assert.equal(summary.cachedTokens, undefined)
  }
  run.session.adoptIdentity({ id: 'other-session' })
  assert.equal(run.session.computerUsageSummary(), undefined)
})

test('a cancelled request with no stream content does not fabricate a first delta or lose prior samples', async context => {
  const observations = []
  const tracer = {
    begin(name) { const span = { name, attributes: {} }; observations.push(span); return span },
    setAttributes(span, values) { Object.assign(span.attributes, values) },
    end(span, status) { span.status = status },
    setPayload() {}
  }
  let call = 0
  const run = fixture(context, [], { ...windows, tracer, provider: { async *stream(request) {
    if (++call === 1) {
      yield { type: 'tool_call_delta', index: 0, nameDelta: 'computer_snapshot', callId: 'first', argsDelta: '{}' }
      yield { type: 'message_completed', finishReason: 'tool_calls' }
    } else {
      yield { type: 'thinking_delta', text: '' }
      run.session.interrupt('user')
      yield { type: 'failed', error: { class: 'aborted', code: 'BUDINGX_PROVIDER_007', message: 'aborted', retryable: false } }
    }
  } } })
  const result = await run.submit('check the current view')
  assert.equal(result.outcome, 'cancelled')
  const [first, cancelled] = observations.filter(row => row.name === 'model.request')
  const prefix = 'langfuse.observation.metadata.'
  assert.equal(first.attributes[prefix + 'firstDeltaKind'], 'tool')
  assert.equal(first.attributes[prefix + 'firstToolMs'], first.attributes[prefix + 'firstDeltaMs'])
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.attributes[prefix + 'firstDeltaMs'], undefined)
  assert.equal(cancelled.attributes[prefix + 'afterFirstDeltaMs'], undefined)
  assert.ok(cancelled.attributes[prefix + 'providerDurationMs'] >= 0)
  const summary = run.session.computerUsageSummary()
  assert.equal(summary.modelPhases.samples, 1)
  summary.modelPhases.samples = 99
  assert.equal(run.session.computerUsageSummary().modelPhases.samples, 1)
})

test('desktop usage counts one summary and two main requests while the footer shows the latest request', async context => {
  const finalUsage = { inputTokens: 5, outputTokens: 3, cacheReadTokens: 0 }
  const run = fixture(context, [
    { reply: summaryFor('fixture history'), usage: { inputTokens: 3, outputTokens: 1, cacheReadTokens: 0 } },
    { calls: ['computer_snapshot'], usage: { inputTokens: 4, outputTokens: 2, cacheReadTokens: 0 } },
    { usage: finalUsage }
  ], { contextBudget: { maxTokens: 20000, reservedOutputTokens: 2000 } })
  run.session.restoreHistory(Array.from({ length: 24 }, (_, index) => ({
    id: String(index), role: index % 2 ? 'assistant' : 'user', blocks: [{ type: 'text', text: 'x'.repeat(2000) }]
  })))
  await run.submit('inspect')
  assert.equal(run.requests.length, 3)
  assert.match(JSON.stringify(run.requests[0].messages), /<conversation>/)
  assert.ok(toolNames(run.requests[1]).includes('computer_snapshot'))
  assert.ok(run.requests[2].messages.some(message => message.role === 'tool' && message.tool_call_id === '2-0'))
  assert.equal(run.session.usageTotals.requests, 3)
  assert.equal(run.session.usageTotals.inputTokens, 12)
  assert.equal(run.session.usageTotals.outputTokens, 6)
  assert.deepEqual(run.session.usage, finalUsage)
  const summary = run.session.computerUsageSummary()
  assert.equal(summary.modelRequests, 3)
  assert.equal(summary.inputTokens, 12)
  assert.equal(summary.outputTokens, 6)
  assert.equal(summary.cachedTokens, 0)
})
