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
  let appEnabled = false
  const controller = {
    platformSupported: true,
    get enabled() { return enabled },
    async setEnabled(value) { operations.push(['switch', value]); enabled = value },
    async list() {
      assert.equal(enabled, true)
      reads++
      return { applications: [{ id: 'fixture', name: 'Fixture editor', path: 'C:\\Fixture.exe', enabled: appEnabled },
        { id: 'closed', name: 'Closed fixture app', path: 'C:\\Closed.exe', enabled: false }],
        windows: windows.map(window => ({ ...window })) }
    },
    async setAppEnabled(path, value) {
      operations.push([path, value])
      appEnabled = value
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
  await tty.waitFor(frame => frame.includes('开启 (ON)') && frame.includes('Closed fixture app'))
  assert.doesNotMatch(tty.last(), /观察 开|输入 开|o 切换|i 切换/)
  await tty.send('\r')
  await tty.waitFor(frame => /Fixture editor[^\n]*应用 开/.test(frame))
  await tty.send('\t')
  await tty.waitFor(frame => frame.includes('Secondary document'))
  assert.match(tty.last(), /Secondary document[^\n]*已最小化/)
  assert.match(tty.last(), /Primary document[^\n]*应用 开/)
  await tty.send('\x1b[B')
  await tty.waitFor(frame => frame.includes('> Fixture editor / Secondary document'))
  const beforeRefresh = reads
  await tty.send('r')
  await tty.waitFor(frame => reads > beforeRefresh && frame.includes('> Fixture editor / Secondary document'))
  await tty.send('\r')
  await tty.waitFor(frame => /Secondary document[^\n]*应用 关/.test(frame) && operations.length >= 3)
  await tty.send('\t')
  await tty.waitFor(frame => frame.includes('Closed fixture app') && frame.includes('[应用清单]'))
  await tty.send('\x1b[B')
  await tty.waitFor(frame => frame.includes('> Closed fixture app'))
  await tty.send('\r')
  await tty.waitFor(() => operations.length === 4)
  await tty.send(' ')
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
  await tty.waitFor(frame => frame.includes('Computer Use permissions') && frame.includes('Requires an interactive Windows session'))
  await tty.send(' ')
  await tty.send('r')
  await tty.send('\x1b')
  await tty.waitFor(frame => !frame.includes('Computer Use permissions'))
  assert.deepEqual(operations, [])
})
