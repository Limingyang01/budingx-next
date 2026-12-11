import assert from 'node:assert/strict'
import test from 'node:test'
import { createProvisioningController } from '../../tui/dist/computer/provisioning.js'

const runtime = { command: 'python.exe', args: [], env: {} }
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function fakeEnsure(behavior = {}) {
  const calls = []
  const ensure = async (home, options) => {
    calls.push({ home, options })
    behavior.onStart?.(options, calls.length)
    if (behavior.phases) {
      for (const phase of behavior.phases) options.onPhase?.(phase)
    }
    if (behavior.progress) options.onProgress?.(behavior.progress)
    if (behavior.hang) await new Promise((resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      if (behavior.resolveAfter) delay(behavior.resolveAfter).then(resolve)
    })
    if (behavior.fail) throw new Error(behavior.fail)
    return runtime
  }
  return { ensure, calls }
}

function controller(behavior) {
  const fake = fakeEnsure(behavior)
  const events = []
  const subject = createProvisioningController({ home: 'C:\\fixture-home', ensureRuntime: fake.ensure })
  const unsubscribe = subject.subscribe(event => events.push(event))
  return { subject, events, unsubscribe, calls: fake.calls }
}

test('start provisions in background once and ensureReady resolves the cached runtime', async () => {
  const c = controller({ resolveAfter: 20, hang: true })
  assert.equal(c.subject.state, 'idle')
  c.subject.start()
  c.subject.start()
  assert.equal(c.subject.state, 'provisioning')
  assert.equal(c.calls.length, 1)
  const ready = await c.subject.ensureReady()
  assert.equal(ready, runtime)
  assert.equal(c.subject.state, 'ready')
  await c.subject.ensureReady()
  assert.equal(c.calls.length, 1, 'ready fast path must not reinstall')
  assert.ok(c.events.some(event => event.state === 'provisioning'))
  assert.ok(c.events.at(-1).state === 'ready')
})

test('phase and progress events are forwarded to subscribers and unsubscribe stops them', async () => {
  const phases = [
    { id: 'proxy', index: 1, total: 7, label: '读取系统网络路由', status: 'running' },
    { id: 'proxy', index: 1, total: 7, label: '读取系统网络路由', status: 'done' }
  ]
  const c = controller({ phases, progress: '[下载官方 uv 归档] 开始', resolveAfter: 5, hang: true })
  c.subject.start()
  await c.subject.ensureReady()
  assert.deepEqual(c.events.filter(event => event.phase).map(event => event.phase.id + ':' + event.phase.status),
    ['proxy:running', 'proxy:done'])
  assert.ok(c.events.some(event => event.text === '[下载官方 uv 归档] 开始'))
  assert.equal(c.subject.phase?.id, 'proxy')
  c.unsubscribe()
  const before = c.events.length
  c.subject.start()
  await delay(10)
  assert.equal(c.events.length, before, 'unsubscribed listener must not receive events')
})

test('turn signal abort rejects the waiter without cancelling background provisioning', async () => {
  const c = controller({ hang: true, resolveAfter: 30 })
  c.subject.start()
  const turn = new AbortController()
  const waiting = c.subject.ensureReady(turn.signal)
  turn.abort(new Error('turn cancelled'))
  await assert.rejects(waiting, /turn cancelled/)
  assert.equal(c.subject.state, 'provisioning', 'background provisioning survives turn cancel')
  await delay(40)
  assert.equal(c.subject.state, 'ready')
})

test('failure exposes the reason, keeps capability off and allows retry via start', async () => {
  let attempt = 0
  const c = controller({})
  // replace ensure with attempt-aware fake
  const subject = createProvisioningController({
    home: 'C:\\fixture-home',
    ensureRuntime: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('官方 uv 下载失败（GitHub: timeout）')
      return runtime
    }
  })
  subject.start()
  await assert.rejects(subject.ensureReady(), /官方 uv 下载失败/)
  assert.equal(subject.state, 'failed')
  assert.match(subject.error, /官方 uv 下载失败/)
  subject.start()
  assert.equal(await subject.ensureReady(), runtime)
  assert.equal(subject.state, 'ready')
  assert.equal(attempt, 2)
  void c
})

test('cancel aborts the install, returns to idle and ignores the stale settlement', async () => {
  let settle
  const subject = createProvisioningController({
    home: 'C:\\fixture-home',
    ensureRuntime: (home, options) => new Promise((resolve, reject) => {
      settle = resolve
      options.signal?.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    })
  })
  subject.start()
  assert.equal(subject.state, 'provisioning')
  subject.cancel()
  assert.equal(subject.state, 'idle')
  settle(runtime)
  await delay(5)
  assert.equal(subject.state, 'idle', 'stale settlement must not flip state after cancel')
  subject.start()
  assert.equal(subject.state, 'provisioning')
  subject.cancel()
})

test('ensureReady on idle starts provisioning; on failed it throws without reinstalling', async () => {
  const subject = createProvisioningController({
    home: 'C:\\fixture-home',
    ensureRuntime: async () => { throw new Error('受管运行时目录不完整') }
  })
  await assert.rejects(subject.ensureReady(), /受管运行时目录不完整/)
  assert.equal(subject.state, 'failed')
  await assert.rejects(subject.ensureReady(), /受管运行时目录不完整/)
})

test('default runtime provisioning resolves the user home instead of failing on missing configuration', async () => {
  const os = await import('node:os')
  const { homedir } = os
  let received
  const subject = createProvisioningController({
    ensureRuntime: async (home) => { received = home; return runtime }
  })
  subject.start()
  await subject.ensureReady()
  assert.equal(subject.state, 'ready')
  assert.equal(received, homedir(), 'default provisioning must target the current user home')
})
