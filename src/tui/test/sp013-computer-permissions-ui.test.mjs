import assert from 'node:assert/strict'
import test from 'node:test'
import { mountTty } from './helpers/mount-tty.mjs'

test('/computer-permissions opens read-only, lists on opt-in, and edits separate window scopes', async (t) => {
  let enabled = false
  let reads = 0
  let requests = 0
  const operations = []
  const windows = [
    { id: 'first', app: 'Fixture editor', title: 'Primary document', foreground: true, observe: false, input: false },
    { id: 'second', app: 'Fixture editor', title: 'Secondary document', foreground: false, minimized: true, observe: false, input: false }
  ]
  const controller = {
    platformSupported: true,
    get enabled() { return enabled },
    async setEnabled(value) { operations.push(['switch', value]); enabled = value },
    async list() {
      assert.equal(enabled, true)
      reads++
      return { applications: [{ id: 'fixture', name: 'Fixture editor' }, { id: 'closed', name: 'Closed fixture app' }],
        windows: windows.map(window => ({ ...window })) }
    },
    async setGrant(id, action, value) {
      operations.push([id, action, value])
      windows.find(window => window.id === id)[action] = value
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
  await tty.waitFor(frame => frame.includes('开启 (ON)') && frame.includes('Secondary document'))
  assert.match(tty.last(), /Secondary document[^\n]*已最小化/)
  await tty.send('\x1b[B')
  await tty.waitFor(frame => frame.includes('> Fixture editor / Secondary document'))
  const beforeRefresh = reads
  await tty.send('r')
  await tty.waitFor(frame => reads > beforeRefresh && frame.includes('> Fixture editor / Secondary document'))
  await tty.send('o')
  await tty.waitFor(frame => /Secondary document[^\n]*观察 开/.test(frame) && operations.length >= 2)
  await tty.send('i')
  await tty.waitFor(frame => /Secondary document[^\n]*输入 开/.test(frame) && operations.length >= 3)
  await tty.send('o')
  await tty.waitFor(frame => /Secondary document[^\n]*观察 关[^\n]*输入 开/.test(frame) && operations.length >= 4)
  await tty.send('\t')
  await tty.waitFor(frame => frame.includes('Closed fixture app') && frame.includes('[应用清单]'))
  await tty.send('i')
  assert.equal(operations.length, 4)
  await tty.send(' ')
  await tty.waitFor(frame => frame.includes('关闭 (OFF)') && !frame.includes('Closed fixture app'))
  await tty.send('\x1b')
  await tty.waitFor(frame => !frame.includes('Computer Use 权限'))
  assert.deepEqual(operations, [['switch', true], ['second', 'observe', true], ['second', 'input', true],
    ['second', 'observe', false], ['switch', false]])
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
  await tty.waitFor(frame => frame.includes('Computer Use permissions') && frame.includes('Requires an interactive Windows session'))
  await tty.send(' ')
  await tty.send('r')
  await tty.send('\x1b')
  await tty.waitFor(frame => !frame.includes('Computer Use permissions'))
  assert.deepEqual(operations, [])
})
