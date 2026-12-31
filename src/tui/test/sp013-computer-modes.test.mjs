import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { commandHelp, runCommand } from '../dist/tui/commands.js'
import { mountTty } from './helpers/mount-tty.mjs'
import { Session } from '../dist/core/session.js'

test('AC20 伪 TTY：发送后追问，OCR 失败再观察，显示最新气泡和勾并限定核验范围', async context => {
  const steps = [
    ['computer_click', { submit: true }], '已发送。',
    ['computer_ocr', {}], ['Computer', { action: 'observe' }],
    '', '当前聊天对象与目标一致。右侧可见文件气泡和勾，所以发送成功，对方已收到。'
  ]
  const executed = []
  let index = 0
  const tty = await mountTty(context, {
    columns: 120, rows: 48, config: { model: 'fixture' }, commandOverrides: { lang: 'zh' },
    sessionFactory: ({ gateway }) => new Session({
      approval: gateway,
      permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
      resolveComputerCapability: () => ({ supported: true, enabled: true, hasApplications: true, platform: 'Windows' }),
      resolveSnapshot: () => ({ modelId: 'fixture', model: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
      tools: ['Computer', 'computer_click', 'computer_ocr'].map(name => ({
        name, desktopTool: true, describe: () => name,
        async execute(input, owner) {
          executed.push(name)
          if (name === 'computer_ocr') throw new Error('OCR unavailable')
          if (name === 'computer_click') {
            owner.desktopProgress('attempted')
            owner.desktopReceipt({ status: 'sent' })
          } else {
            owner.desktopObserved()
            owner.desktopObservationState('ready')
            owner.desktopReceipt({ status: 'observed' })
          }
          return 'fixture'
        }
      })),
      provider: { async *stream() {
        const step = steps[index++]
        if (Array.isArray(step)) {
          yield { type: 'tool_call_delta', index: 0, callId: 'call-' + index, nameDelta: step[0], argsDelta: JSON.stringify(step[1]) }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
          return
        }
        if (step === '') yield { type: 'thinking_delta', text: 'PRIVATE-REASONING' }
        if (step) yield { type: 'text_delta', text: step }
        yield { type: 'message_completed', finishReason: 'stop' }
      } }
    })
  })
  context.after(() => rm(tty.root, { recursive: true, force: true }))
  await tty.send('把附件发送给收件人\r')
  await tty.waitFor(frame => frame.includes('未核实') || frame.includes('未确认'))
  await tty.send('查看发送成功了吗\r')
  await tty.waitFor(frame => frame.includes('右侧可见文件气泡和勾'))
  assert.match(tty.last(), /当前聊天对象与目标一致/)
  assert.match(tty.last(), /派发/)
  assert.match(tty.last(), /未确认送达|无法确认对方是否收到/)
  assert.match(tty.last(), /未核实|未确认/)
  assert.doesNotMatch(tty.raw(), /PRIVATE-REASONING|所以发送成功|对方已收到/)
  assert.deepEqual(executed, ['computer_click', 'computer_ocr', 'Computer'])
  assert.equal(index, steps.length)
})

function fixture(overrides = {}) {
  const calls = []
  const context = {
    lang: 'zh', interactive: true, skills: [],
    session: { planMode: { active: false } },
    permission: { policy: { getMode: () => 'full_access' } },
    computerSupported: true, computerPermissions: { enabled: true, platformSupported: true },
    computer: async args => { calls.push(['control', args]); return 'control receipt' },
    computerQuick: async (...args) => { calls.push(['quick', ...args]); return 'quick receipt' },
    computerEfficiencyReport: () => { calls.push(['report']); return 'report receipt' },
    confirm: async () => { calls.push(['confirm']); return false },
    ...overrides
  }
  return { calls, context, run: input => runCommand(input, context) }
}

test('/computer 普通、转义、auto、dry-run 只提交对应任务选项', async () => {
  const { run, calls } = fixture()
  for (const [args, text, options] of [
    ['填写表格', '填写表格', {}],
    ['-- --quick screenshot', '--quick screenshot', {}],
    ['--auto 填写表格', '填写表格', { computerMode: 'auto' }],
    ['--dry-run 核对', '核对', { computerMode: 'dry-run' }]
  ]) {
    const result = await run('/computer ' + args)
    assert.deepEqual(result.prompt, { text, options: { computerTask: true, ...options } })
  }
  assert.deepEqual(calls, [])
})

test('/computer 控制命令继续本地执行，关闭开关或计划模式不阻断急停', async () => {
  const { run, calls } = fixture({
    computerPermissions: { enabled: false }, session: { planMode: { active: true } }, permission: undefined
  })
  const controls = ['', 'status', 'stop', 'revoke', 'allow Fixture', 'resolve']
  for (const args of controls)
    assert.deepEqual(await run('/computer ' + args), { handled: true, message: 'control receipt' })
  assert.deepEqual(calls, controls.map(args => ['control', args]))
})

test('/computer --quick 只调用本地快捷端口，仅滚动传递命令确认回调', async () => {
  const { run, calls, context } = fixture()
  for (const action of ['screenshot', 'scroll up', 'scroll down'])
    assert.deepEqual(await run('/computer --quick ' + action), { handled: true, message: 'quick receipt' })
  assert.deepEqual(calls, [
    ['quick', { kind: 'screenshot' }],
    ['quick', { kind: 'scroll', direction: 'up' }, context.confirm],
    ['quick', { kind: 'scroll', direction: 'down' }, context.confirm]
  ])
})

test('/computer 非法参数只显示用法，快捷端口不可用也不回退到模型或普通控制', async () => {
  const { run, calls } = fixture()
  for (const args of ['--unknown', '--auto', '--dry-run --auto x', '--quick click', '--quick scroll up 2']) {
    const result = await run('/computer ' + args)
    assert.equal(result.handled, true)
    assert.equal(result.prompt, undefined)
    assert.match(result.message, /用法.*\/computer/)
  }
  assert.deepEqual(calls, [])
  const missing = fixture({ computerQuick: undefined })
  const result = await missing.run('/computer --quick screenshot')
  assert.equal(result.prompt, undefined)
  assert.ok(result.message)
  assert.deepEqual(missing.calls, [])
})

test('/computer 任务和快捷操作共同检查平台、开关、完全权限与计划模式', async () => {
  for (const overrides of [
    { computerSupported: false }, { computerPermissions: { enabled: true, platformSupported: false } },
    { computerPermissions: { enabled: false } }, { permission: undefined },
    { permission: { policy: { getMode: () => 'workspace_edit' } } }, { session: { planMode: { active: true } } }
  ]) {
    const { run, calls } = fixture(overrides)
    for (const args of ['task', '--auto task', '--dry-run task', '--quick screenshot', '--quick scroll down']) {
      const result = await run('/computer ' + args)
      assert.equal(result.prompt, undefined)
      assert.ok(result.message)
    }
    assert.deepEqual(calls, [])
  }
})

test('/doctor computer 只读取本会话报告，不打开常规诊断或调用模型', async () => {
  const { run, calls } = fixture()
  assert.deepEqual(await run('/doctor computer'), { handled: true, message: 'report receipt' })
  assert.deepEqual(calls, [['report']])
  const missing = fixture({ computerEfficiencyReport: undefined, lang: 'en' })
  assert.deepEqual(await missing.run('/doctor computer'), { handled: true, message: 'Diagnostics unavailable.' })
  assert.deepEqual(await run('/doctor'), { handled: true, message: '诊断数据不可用。' })
  assert.deepEqual(calls, [['report']])
})

test('中英文帮助包含 Computer 新参数、诊断和旧入口', () => {
  for (const lang of ['zh', 'en']) {
    const help = commandHelp(lang, true)
    for (const entry of ['--auto', '--dry-run', '--quick', '/computer -- ', '/doctor computer',
      '/computer stop', '/computer resolve', '/computer-permissions']) assert.ok(help.includes(entry), lang + ': ' + entry)
  }
})

test('伪 TTY：滚动经真实确认控件拒绝，截图与报告直接返回，模型请求和历史均为空', async context => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-tty-'))
  context.after(() => rm(home, { recursive: true, force: true }))
  let requests = 0
  const tty = await mountTty(context, {
    provider: { async *stream() { requests++ } },
    commandOverrides: {
      home, cwd: home, skills: [], computerSupported: true, computerPermissions: { enabled: true },
      permission: { policy: { getMode: () => 'full_access' }, workspace: { root: home }, checkpointChanges: () => [] },
      computer: async () => 'control receipt',
      computerQuick: async (request, confirm) => {
        if (request.kind === 'screenshot') return 'capture receipt'
        const accepted = await confirm({ summary: 'Confirm fixture scroll?', preview: [] })
        return accepted ? 'scroll accepted' : 'scroll declined'
      },
      computerEfficiencyReport: () => 'fixture report'
    }
  })
  context.after(() => rm(tty.root, { recursive: true, force: true }))
  await tty.send('/computer --quick scroll down\r')
  await tty.waitFor(frame => frame.includes('Confirm fixture scroll?'))
  await tty.send('n')
  await tty.waitFor(frame => frame.includes('scroll declined'))
  await tty.send('/computer --quick screenshot\r')
  await tty.waitFor(frame => frame.includes('capture receipt'))
  await tty.send('/doctor computer\r')
  await tty.waitFor(frame => frame.includes('fixture report'))
  assert.equal(requests, 0)
  assert.equal(tty.session.history.length, 0)
})
