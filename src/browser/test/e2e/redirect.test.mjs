import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrowserHost } from '../../../tui/dist/browser/tools.js'

test('a redirect to an unapproved origin is blocked before the destination receives the request', {
  skip: process.env.BUDINGX_BROWSER_E2E !== '1', timeout: 45000
}, async t => {
  async function site(handler) {
    const server = createServer(handler)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
    return 'http://127.0.0.1:' + server.address().port
  }
  const home = await mkdtemp(join(tmpdir(), 'budingx-browser-redirect-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }))
  let requests = 0
  const destination = await site((_, res) => { requests++; res.end('fixture') })
  const origin = await site((_, res) => { res.writeHead(302, { Location: destination }); res.end() })
  await mkdir(join(home, '.budingx'))
  await writeFile(join(home, '.budingx', 'browser.json'), JSON.stringify({ allowedOrigins: [origin] }))
  const host = createBrowserHost({ home, getMode: () => 'full_access', checkPolicy: () => true, validateUpload: () => { throw Error('unused') } })
  t.after(() => host.dispose())
  const result = JSON.parse(await host.command('redirect-owner', 'open ' + origin))
  assert.equal(result.code, 'BROWSER_URL_BLOCKED', JSON.stringify(result))
  assert.equal(requests, 0)
})
