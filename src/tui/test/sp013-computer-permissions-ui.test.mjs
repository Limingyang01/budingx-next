import assert from 'node:assert/strict'
import test from 'node:test'
import { mountTty } from './helpers/mount-tty.mjs'

test('/computer-permissions opens read-only and provides one persistent full-permission application switch', async (t) => {
  let enabled = false
  let reads = 0
  let requests = 0
  const operations = []
  const windows = [
    { id: 'first', app: 'Fixture editor', path: 'C:\\Fixture.exe', title: 'Primary document', foreground: true, enabled: false },
    { id: 'second', app: 'Fixture editor', path: 'C:\\Fixture.exe', title: 'Secondary document', foreground: false, minimized: true, enabled: false }
  ]
  let appEnabled = false, closed = false
  const controller = {
    platformSupported: true,
    get enabled() { return enabled },
    async setEnabled(value) { operations.push(['switch', value]); enabled = value },
    async list(scope) {
      assert.equal(scope, undefined)
      assert.equal(enabled, true)
      reads++
      return { applications: [{ id: 'fixture', name: 'Fixture editor', path: 'C:\\Fixture.exe', enabled: appEnabled },
        { id: 'closed', name: 'Closed fixture app', path: 'C:\\Closed.exe', enabled: closed }],
        windows: windows.map(window => ({ ...window })) }
    },
    async setAppEnabled(path, value) {
      operations.push([path, value])
      if (path.endsWith('Closed.exe')) closed = value
      else appEnabled = value
      for (const window of windows) if (window.path === path) window.enabled = value
    }
  }
  const tty = await mountTty(t, {
    columns: 72, strategy: 'pixel',
    provider: { async *stream() { requests++ } },
    permissionPolicy: { getMode: () => 'read_only', decide: () => ({ action: 'deny', reason: 'test read-only' }) },
    commandOverrides: { lang: 'zh', computerPermissions: controller }
  })
  await tty.send('/computer-permissions\r')
  await tty.waitFor(frame => frame.includes('Computer Use 权限') && frame.includes('关闭 (OFF)'))
  await tty.send('ignored by panel\r')
  await tty.send('r')
  assert.equal(reads, 0)
  assert.doesNotMatch(tty.last(), /Fixture editor/)
  await tty.send(' ')
  await tty.waitFor(frame => frame.includes('Closed fixture app') && !frame.includes('正在更新'))
  assert.doesNotMatch(tty.last(), /搜索|Tab 切换|先打开应用|Primary document|Secondary document/)
  await tty.send('/')
  await tty.waitFor(frame => /Fixture editor[^\n]*运行中/.test(frame))
  assert.match(tty.last(), /Closed fixture app[^\n]*OFF/)
  await tty.send('\r')
  await tty.waitFor(frame => /Fixture editor[^\n]*ON/.test(frame))
  await tty.send(' ')
  await tty.waitFor(() => operations.length === 3)
  await tty.send('\x1b[B')
  await tty.waitFor(frame => /> Closed fixture app[^\n]*未运行/.test(frame))
  await tty.send('\r')
  await tty.waitFor(frame => /Closed fixture app[^\n]*ON/.test(frame))
  await tty.send('g')
  await tty.waitFor(frame => frame.includes('关闭 (OFF)') && !frame.includes('Closed fixture app'))
  await tty.send('\x1b')
  await tty.waitFor(frame => !frame.includes('Computer Use 权限'))
  assert.deepEqual(operations, [['switch', true], ['C:\\Fixture.exe', true], ['C:\\Fixture.exe', false],
    ['C:\\Closed.exe', true], ['switch', false]])
  assert.equal(requests, 0)
  assert.doesNotMatch(tty.last(), /ignored by panel/)
})

test('/computer-permissions explains unavailable platform without enabling or enumerating', async (t) => {
  const operations = []
  const tty = await mountTty(t, {
    strategy: 'ascii', provider: { async *stream() {} },
    commandOverrides: { computerPermissions: {
      platformSupported: false, enabled: false,
      async list() { operations.push('list'); return { applications: [], windows: [] } },
      async setEnabled() { operations.push('enable') },
      async setGrant() { operations.push('grant') }
    } }
  })
  await tty.send('/computer-permissions\r')
  await tty.waitFor(frame => frame.includes('Computer Use permissions') && frame.includes('Requires an interactive desktop session'))
  await tty.send(' ')
  await tty.send('r')
  await tty.send('\x1b')
  await tty.waitFor(frame => !frame.includes('Computer Use permissions'))
  assert.deepEqual(operations, [])
})

test('first-use consent shows the complete app identity without a free-text grant', async t => {
  const question = '允许启动「编辑器」并观察、输入和发送？\nC:\\Program Files\\Long application name\\Editor\\editor.exe'
  let tty, decision, requests = 0
  tty = await mountTty(t, {
    columns: 52, strategy: 'pixel', config: { model: 'fixture' },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    tools: [{ name: 'Computer', desktopTool: true, capability: () => 'execute', describe: () => 'Computer',
      async execute(_, ctx) {
        decision = await tty.session.askQuestionOutcome([{ question, header: '应用授权', multiSelect: false,
          options: ['拒绝', '仅本次', '始终允许'].map(label => ({ label, description: label }))
        }], { callId: ctx.callId, allowFreeText: false })
        return 'observed'
      }
    }],
    provider: { async *stream() {
      if (++requests === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'app', nameDelta: 'Computer', argsDelta: '{"action":"observe"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: 'done-app' }
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    } }
  })
  await tty.send('observe\r')
  await tty.waitFor(frame => frame.includes('始终允许'))
  assert.ok(tty.last().replace(/\r?\n/g, '').includes(question.split('\n')[1]))
  assert.doesNotMatch(tty.last(), /自定义答案|custom answer/)
  await tty.send('\x1b[B')
  await tty.send('\r')
  await tty.waitFor(frame => frame.includes('done-app'))
  assert.equal(decision.answers[question], '仅本次')
})

test('all applications can be paged through without opening a search view', async t => {
  const apps = Array.from({ length: 27 }, (_, i) => ({
    id: String(i), name: 'Application-' + i, path: 'C:\\App' + i + '.exe', enabled: i === 0
  }))
  const ui = await mountTty(t, {
    rows: 18, columns: 84, strategy: 'pixel', provider: { async *stream() {} },
    commandOverrides: { lang: 'zh', computerPermissions: {
      enabled: true, platformSupported: true,
      async list() { return { applications: apps, windows: [] } },
      async setAppEnabled(path, enabled) {
        const item = apps.find(app => app.path === path)
        item.enabled = enabled
        apps.sort((a, b) => Number(b.enabled) - Number(a.enabled))
      }
    } }
  })
  await ui.send('/computer-permissions\r')
  await ui.waitFor(frame => frame.includes('全部应用 · 27'))
  for (let i = 0; i < 4; i++) await ui.send('\x1b[6~')
  await ui.waitFor(frame => frame.includes('> Application-26'))
  await ui.send(' ')
  await ui.waitFor(frame => frame.includes('2 / 27') && /> Application-26[^\n]*ON/.test(frame))
  await ui.send('\x1b[5~')
  await ui.waitFor(frame => frame.includes('> Application-0'))
})
