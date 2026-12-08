import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import test from 'node:test'

const output = new URL('../../tui/dist/computer/', import.meta.url)

test('T2 packages the helper beside the compiled driver', async () => {
  await assert.doesNotReject(access(new URL('helper/windows-helper.ps1', output)), 'T2 helper is missing from dist')
  await assert.doesNotReject(access(new URL('helper/WindowsDesktop.cs', output)))
  await assert.doesNotReject(access(new URL('windows-driver.js', output)))
})

test('T2 host keeps an active driver scoped to its owner', async () => {
  const { ComputerHost } = await import(new URL('host.js', output))
  const host = new ComputerHost()
  const driver = host.forOwner('a')
  await host.close('b')
  assert.equal(host.forOwner('a'), driver)
  assert.throws(() => host.forOwner('b'), { code: 'BUDINGX_COMPUTER_013' })
  await host.close('a')
  assert.notEqual(host.forOwner('b'), driver)
  await host.close('b')
})

test('T2 rejects unsupported platforms without starting a helper', async () => {
  const { WindowsComputerDriver } = await import(new URL('windows-driver.js', output))
  const driver = new WindowsComputerDriver({ platform: 'linux' })
  await assert.rejects(driver.displays(), { code: 'BUDINGX_COMPUTER_001' })
  await driver.close()
})

test('native desktop operations fail closed before dispatch on unsupported platforms', async () => {
  const { WindowsComputerDriver } = await import(new URL('windows-driver.js', output))
  const driver = new WindowsComputerDriver({ platform: 'linux' })
  const target = { hwnd: '123', pid: 1, processStartedAt: '456', app: 'fixture.exe', path: 'fixture.exe',
    title: 'Synthetic fixture', bounds: { left: 0, top: 0, width: 400, height: 300 }, foreground: true }
  await assert.rejects(driver.windows(), { code: 'BUDINGX_COMPUTER_001' })
  await assert.rejects(driver.snapshot(target), { code: 'BUDINGX_COMPUTER_001' })
  await assert.rejects(driver.perform(target, { kind: 'activate' }), { code: 'BUDINGX_COMPUTER_001' })
  await assert.rejects(driver.launch('notepad'), { code: 'BUDINGX_COMPUTER_001' })
  assert.equal(driver.diagnostics.workerPid, undefined)
  await driver.close()
})
