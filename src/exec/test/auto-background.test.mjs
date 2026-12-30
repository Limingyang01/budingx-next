// SP004 T19 · 前台阻塞预算自动转后台（design §4.4，CE-16）。
// 真实进程证据：测试注入缩短预算（生产默认 EXEC_BLOCKING_BUDGET_MS=15000）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Windows 下刚退出的 shell 可能短暂占用临时目录：清理带重试并最终忽略失败。 */
async function cleanupDir(dir) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}
import { createCommandRunner } from '../../tui/dist/exec/runner.js'
import { createSandboxPolicy } from '../../tui/dist/exec/sandbox-policy.js'
import { createExecTools } from '../../tui/dist/exec/tools.js'
import { Session } from '../../tui/dist/core/session.js'
import { createAgentTools } from '../../tui/dist/core/agent-tools.js'

const verifiedBackend = {
  id: 'synthetic-backend',
  label: '合成验收后端',
  verified: true,
  capabilities: {
    allowWrite: [],
    denyWrite: [],
    allowRead: [],
    denyRead: [],
    networkDomains: [],
    canEnforceNetwork: true
  }
}

test('Windows mixed Session: default command yields once, TaskOutput checks the same live process and final result',
  { skip: process.platform !== 'win32', timeout: 20000 }, async context => {
    const home = mkdtempSync(join(tmpdir(), 'budingx-mixed-'))
    const runner = makeRunner(home, { blockingBudgetMs: undefined })
    const shell = createExecTools({ runner, defaultCwd: home }).find(tool => tool.name === 'PowerShell')
    const [, output] = createAgentTools({}, [], (owner, id) => owner === 'session-auto' ? runner.status(id) : undefined)
    const events = []
    const desktop = { name: 'Computer', desktopTool: true, capability: () => 'execute',
      describe: () => 'Computer', execute: async () => 'windows' }
    let step = 0
    const session = new Session({
      id: 'session-auto', tools: [desktop, shell, output],
      permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
      resolveComputerCapability: () => ({ supported: true, enabled: true, hasApplications: true, platform: 'Windows' }),
      resolveSnapshot: () => ({ modelId: 'fixture', model: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
      approval: { request: async () => assert.fail('unexpected approval') },
      provider: { async *stream() {
        step++
        if (step > 5) {
          yield { type: 'message_completed', finishReason: 'stop' }
          return
        }
        const name = step === 1 ? 'Computer' : step <= 3 ? 'PowerShell' : 'TaskOutput'
        const id = /background_task_id: (task-[\w-]+)/.exec(events.find(event =>
          event.type === 'tool_result' && event.callId === 'step2')?.content)?.[1]
        if (step === 5 && id) await waitForDone(runner, id)
        const args = step === 1 ? { action: 'windows' } : step <= 3 ?
          { command: "[Threading.Thread]::Sleep(4000); Write-Output 'fixture-completed'" } : { background_task_id: id }
        yield { type: 'tool_call_delta', index: 0, callId: 'step' + step, nameDelta: name, argsDelta: JSON.stringify(args) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } }
    })
    try {
      await new Promise(resolve => {
        session.on(event => {
          events.push(event)
          if (event.type === 'turn_finalized') resolve()
        })
        session.submit('check the isolated window and fixture')
      })
      const results = events.filter(event => event.type === 'tool_result')
      assert.equal(events.at(-1).outcome, 'completed')
      assert.equal(events.filter(event => event.type === 'command_started').length, 1)
      assert.match(results[1].content, /auto_backgrounded: true/)
      assert.match(results[2].content, /未重复/)
      assert.match(results[3].content, /status: running/)
      assert.match(results[4].content, /status: completed[\s\S]*fixture-completed/)
      assert.equal(session.computerUsageSummary().commandCalls, 2)
      assert.equal(runner.list().length, 1)
    } finally {
      session.dispose()
      runner.dispose()
      await cleanupDir(home)
    }
  })

function makeRunner(home, extra = {}) {
  return createCommandRunner({
    defaultCwd: home,
    sandboxPolicy: createSandboxPolicy({ backend: verifiedBackend }),
    sessionId: 'session-auto',
    home,
    blockingBudgetMs: 300,
    ...extra
  })
}

async function waitForDone(runner, taskId, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snap = runner.status(taskId)
    if (snap && snap.outcome !== 'running') return snap
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`任务 ${taskId} 未在 ${timeoutMs}ms 内结束`)
}

test('T19-1 超过阻塞预算：立即返回 running+autoBackgrounded，回合不被阻塞', async () => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-auto-bg-'))
  const runner = makeRunner(home)
  try {
    const started = Date.now()
    const result = await runner.run(
      { command: `node -e "setTimeout(() => process.stdout.write('late-output'), 1200)"` },
      { signal: new AbortController().signal, cwd: home }
    )
    const elapsed = Date.now() - started
    assert.equal(result.outcome, 'running')
    assert.equal(result.autoBackgrounded, true)
    assert.ok(result.taskId, '自动转后台必须回填 taskId')
    assert.ok(elapsed < 1100, `回合应立即返回（实测 ${elapsed}ms）`)
    assert.match(result.reason ?? '', /阻塞预算/)
    assert.match(result.reason ?? '', /后台/)
    // 完成后经 status 查询终态，完整输出落盘回传。
    const done = await waitForDone(runner, result.taskId)
    assert.equal(done.outcome, 'completed')
    assert.equal(done.exitCode, 0)
    assert.ok(done.stdout.includes('late-output'))
    assert.ok(done.persistedOutputPath, '自动后台任务输出应落盘')
    assert.equal(readFileSync(done.persistedOutputPath, 'utf8').includes('late-output'), true)
    assert.ok(done.persistedOutputPath.startsWith(home))
  } finally {
    runner.dispose()
    await cleanupDir(home)
  }
})

test('T19-2 预算内完成：completed 不误转后台', async () => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-auto-bg-fast-'))
  // 预算放宽到 3000ms：并行测试负载下 node 启动可能超过 300ms，本用例只验证「预算内不误转」。
  const runner = makeRunner(home, { blockingBudgetMs: 3000 })
  try {
    const result = await runner.run(
      { command: `node -e "process.stdout.write('quick')"` },
      { signal: new AbortController().signal, cwd: home }
    )
    assert.equal(result.outcome, 'completed')
    assert.equal(result.exitCode, 0)
    assert.ok(result.stdout.includes('quick'))
    assert.equal(result.autoBackgrounded, undefined)
    assert.equal(result.taskId, undefined)
  } finally {
    runner.dispose()
    await cleanupDir(home)
  }
})

test('T19-3 自动转后台后 status/cancel 可用且取消幂等', async () => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-auto-bg-cancel-'))
  const runner = makeRunner(home, { blockingBudgetMs: 200 })
  try {
    const result = await runner.run(
      { command: `node -e "setTimeout(() => {}, 30000)"` },
      { signal: new AbortController().signal, cwd: home }
    )
    assert.equal(result.outcome, 'running')
    assert.equal(result.autoBackgrounded, true)
    const snap = runner.status(result.taskId)
    assert.ok(snap)
    assert.equal(snap.outcome, 'running')
    assert.equal(runner.cancel(result.taskId), true)
    const done = await waitForDone(runner, result.taskId)
    assert.equal(done.outcome, 'cancelled')
    assert.equal(runner.cancel(result.taskId), false, '已终态取消应幂等返回 false')
  } finally {
    runner.dispose()
    await cleanupDir(home)
  }
})

test('自动移交保留原超时起点，短前台预算不缩短或重置执行时限', context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const child = new EventEmitter()
  const runner = makeRunner(process.cwd(), { spawn: () => child, sessionId: undefined, blockingBudgetMs: 500 })
  const execution = runner.run(
    { command: 'echo fixture', timeoutMs: 1200 },
    { signal: new AbortController().signal, cwd: process.cwd(), blockingBudgetMs: 2000 }
  )
  context.mock.timers.tick(500)
  return execution.then(result => {
    assert.equal(result.outcome, 'running')
    context.mock.timers.tick(699)
    assert.equal(runner.status(result.taskId).interrupted, undefined)
    context.mock.timers.tick(1)
    child.emit('close', 0)
    const final = runner.status(result.taskId)
    assert.equal(final.outcome, 'timeout')
    assert.equal(final.durationMs, 1200)
    assert.match(final.reason, /1200ms/)
  })
})

test('超时已触发且进程仍在退出时，预算到期不得重新移交', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const child = new EventEmitter()
  const runner = makeRunner(process.cwd(), { spawn: () => child, sessionId: undefined })
  const execution = runner.run(
    { command: 'echo fixture', timeoutMs: 250 },
    { signal: new AbortController().signal, cwd: process.cwd() }
  )
  context.mock.timers.tick(300)
  child.emit('close', 0)
  assert.equal((await execution).outcome, 'timeout')
  assert.deepEqual(runner.list(), [])
})

test('桌面 PowerShell 在两秒预算移交同一进程，重复调用可查未完成任务及最终失败输出',
  { skip: process.platform !== 'win32' }, async context => {
    const home = mkdtempSync(join(tmpdir(), 'budingx-auto-desktop-'))
    const runner = makeRunner(home, { blockingBudgetMs: undefined })
    const shell = createExecTools({ runner, defaultCwd: home }).find(tool => tool.name === 'PowerShell')
    const events = []
    const receipts = []
    const owner = {
      signal: new AbortController().signal, desktopCommand: true, permissionMode: 'full_access',
      sessionId: 'session-auto', turnId: 'turn-1', callId: 'call-1',
      emit: event => events.push(event), commandReceipt: result => receipts.push(result)
    }
    const input = { command: "Write-Output 'fixture-early'; [Threading.Thread]::Sleep(3500); Write-Output 'fixture-late'; exit 3" }
    try {
      const started = performance.now()
      const first = await shell.execute(input, owner)
      const elapsed = Math.round(performance.now() - started)
      context.diagnostic('PowerShell foreground ' + elapsed + 'ms')
      assert.equal(receipts[0].outcome, 'running')
      assert.ok(elapsed < 3200)
      const taskId = receipts[0].taskId
      const repeat = await shell.execute(input, { ...owner, callId: 'call-2' })
      for (const text of [first, repeat]) {
        assert.match(text, /exit_code: <pending>/)
        assert.match(text, /auto_backgrounded: true/)
        assert.match(text, /running/)
        assert.match(text, /未完成/)
        assert.match(text, /\/tasks.*输出/)
        assert.ok(text.includes(taskId))
        assert.ok(!text.includes(home))
        assert.doesNotMatch(text, /fixture-|exit_code: 0/)
      }
      assert.equal(events.filter(event => event.type === 'command_started').length, 1)
      assert.equal(runner.list().length, 1)
      assert.equal(receipts[1].taskId, taskId)
      assert.ok(!JSON.stringify(receipts).includes('fixture-'))
      assert.ok(!JSON.stringify(receipts).includes('budingx-auto-desktop-'))
      const done = await waitForDone(runner, taskId)
      assert.equal(done.ownerSessionId, owner.sessionId)
      assert.equal(done.outcome, 'failed')
      assert.equal(done.exitCode, 3)
      assert.match(readFileSync(done.persistedOutputPath, 'utf8'), /fixture-early\s+fixture-late/)
    } finally {
      runner.dispose()
      await cleanupDir(home)
    }
  })
