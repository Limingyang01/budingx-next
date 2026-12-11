import assert from 'node:assert/strict'
import test from 'node:test'
import { mountTty } from './helpers/mount-tty.mjs'

test('panel shows provisioning progress and warning, gates ON until ready, and offers retry on failure', async (t) => {
  let enabled = false
  let state = 'idle'
  let phase
  let error
  let starts = 0
  const listeners = new Set()
  const emit = (event) => { for (const listener of [...listeners]) listener(event) }
  const controller = {
    platformSupported: true,
    get enabled() { return enabled },
    get provisioningState() { return state },
    get provisioningPhase() { return phase },
    get provisioningError() { return error },
    subscribeProvisioning(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    startProvisioning() { starts++ },
    async setEnabled(value) {
      enabled = value
      state = value ? 'provisioning' : 'idle'
      phase = undefined
      error = undefined
      emit({ state })
    },
    async list() {
      return { applications: [{ id: 'fixture', name: 'Fixture editor', path: 'C:\\\\Fixture.exe', enabled: true }], windows: [] }
    }
  }
  const tty = await mountTty(t, {
    columns: 72, strategy: 'pixel',
    provider: { async *stream() {} },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    commandOverrides: { lang: 'zh', computerPermissions: controller }
  })
  await tty.send('/computer-permissions\r')
  await tty.waitFor(frame => frame.includes('Computer Use 权限') && frame.includes('关闭 (OFF)'))
  await tty.send(' ')
  await tty.waitFor(frame => frame.includes('准备中 (PREPARING)') && frame.includes('正在准备桌面执行环境…') &&
    frame.includes('准备期间请勿操作桌面或重复开关'))
  assert.doesNotMatch(tty.last(), /开启 \(ON\)/)
  assert.doesNotMatch(tty.last(), /Fixture editor/)
  await tty.send(' ')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(enabled, true, 'Space must be ignored while provisioning')
  assert.equal(state, 'provisioning')
  phase = { id: 'python-install', index: 4, total: 7, label: '安装受管 Python 3.14.2', status: 'running' }
  emit({ state: 'provisioning', phase })
  await tty.waitFor(frame => frame.includes('[███░░░░] 4/7 安装受管 Python 3.14.2'))
  assert.doesNotMatch(tty.last(), /开启 \(ON\)/)
  state = 'failed'
  error = '官方 uv 下载失败（GitHub: timeout）'
  emit({ state: 'failed', error })
  await tty.waitFor(frame => frame.includes('准备失败：') && frame.includes('官方 uv 下载失败') && frame.includes('按 r 或 Space 重试准备'))
  await tty.send('r')
  await tty.waitFor(() => starts === 1)
  state = 'failed'
  emit({ state: 'failed', error })
  await tty.waitFor(frame => frame.includes('准备失败：'))
  await tty.send(' ')
  await tty.waitFor(() => starts === 2)
  assert.equal(enabled, true, 'Space retries instead of disabling when preparation failed')
  state = 'ready'
  phase = undefined
  emit({ state: 'ready' })
  await tty.waitFor(frame => frame.includes('开启 (ON)') && frame.includes('Fixture editor'))
  await tty.send('\x1b')
  await tty.waitFor(frame => !frame.includes('Computer Use 权限'))
  assert.equal(listeners.size, 0, 'panel must unsubscribe on close')
})
