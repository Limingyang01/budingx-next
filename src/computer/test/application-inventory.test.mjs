import assert from 'node:assert/strict'
import test from 'node:test'

test('registered Windows applications expose bounded, unique display metadata', { timeout: 15_000 }, async () => {
  const { listComputerApplications } = await import('../../tui/dist/computer/application-inventory.js')
  const apps = await listComputerApplications()
  if (process.platform !== 'win32') {
    assert.deepEqual(apps, [])
    return
  }
  assert.ok(Array.isArray(apps) && apps.length <= 512)
  if (process.env.BUDINGX_COMPUTER_INVENTORY_E2E === '1') assert.ok(apps.length > 0)
  assert.equal(new Set(apps.map(app => app.id.toLowerCase())).size, apps.length)
  assert.ok(apps.every((app, index) => index === 0 || apps[index - 1].name.localeCompare(app.name) <= 0))
  for (const app of apps) {
    assert.equal(app.path, app.id)
    assert.match(app.path, /^[a-z]:\\.*\.exe$/i)
    assert.equal(app.registered, true)
    if (app.packageId) assert.match(app.packageId, /^[\w.-]+![\w.-]+$/)
    for (const value of [app.id, app.name]) {
      assert.equal(typeof value, 'string')
      assert.ok(value.length > 0 && value.length <= 512)
      assert.doesNotMatch(value, /[\p{Cc}\p{Bidi_Control}]/u)
    }
  }
})

test('application inventory returns no entries when Windows system location is unavailable', async () => {
  const { listComputerApplications } = await import('../../tui/dist/computer/application-inventory.js')
  const original = process.env.SystemRoot
  process.env.SystemRoot = '.'
  try {
    assert.deepEqual(await listComputerApplications(), [])
  } finally {
    if (original === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = original
  }
})
