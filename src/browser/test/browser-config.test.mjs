import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkBrowserUrl, loadBrowserConfig } from '../../tui/dist/browser/config.js'

test('browser navigation policy validates initial URLs and explicit origins', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-browser-policy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const config = loadBrowserConfig(home)
  assert.equal(checkBrowserUrl('http://127.0.0.1:8080/page', config).origin, 'http://127.0.0.1:8080')
  for (const value of ['about:blank', 'file:///example', 'data:text/plain,fixture',
    'https://fixture:fixture@example.test/', 'http://192.168.0.1/', 'http://[fd00::1]/']) {
    assert.throws(() => checkBrowserUrl(value, config), { code: 'BROWSER_URL_BLOCKED' })
  }
  await mkdir(join(home, '.budingx'))
  const file = join(home, '.budingx', 'browser.json')
  await writeFile(file, JSON.stringify({ allowedOrigins: ['https://example.test'], futureOption: 2 }))
  assert.throws(() => checkBrowserUrl('https://other.test/', loadBrowserConfig(home)), { code: 'BROWSER_URL_BLOCKED' })
  assert.equal(checkBrowserUrl('https://example.test/page', loadBrowserConfig(home)).pathname, '/page')
  await writeFile(file, JSON.stringify({ uploads: { maxBytes: -1 } }))
  assert.throws(() => loadBrowserConfig(home), { code: 'BROWSER_CONFIG_INVALID' })
})
