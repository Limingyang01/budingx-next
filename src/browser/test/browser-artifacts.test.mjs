import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, writeFile, readdir, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { encodePng } from '../../tui/dist/tui/image-resize.js'

const sha = (b) => createHash('sha256').update(b).digest('hex')

async function fixture(t) {
  const { createArtifactStore, pruneBrowserArtifacts } = await import('../../tui/dist/browser/artifacts.js')
  assert.equal(
    typeof createArtifactStore,
    'function',
    'browser session must store bounded, verified artifacts'
  )
  const root = await mkdtemp(join(tmpdir(), 'budingx-sp012-artifacts-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const dir = join(root, 'sessionA')
  const config = {
    screenshot: { modelMaxBytes: 1500, modelMaxEdge: 4 },
    uploads: { maxBytes: 10 },
    downloads: { enabled: true, maxBytes: 10 },
    artifacts: { retentionDays: 7, maxScreenshotBytes: 1024 }
  }
  const page = { url: 'http://localhost/', resolveFileInput: async () => ({ objectId: 'f' }) }
  const context = {
    page,
    sessionId: 's',
    pageId: 'p',
    callId: 'id',
    signal: new AbortController().signal,
    checkUrl: (url) => new URL(url),
    validateUpload: (path) => path,
    cdp: { send: async () => ({}) }
  }
  return { dir, root, config, store: createArtifactStore(dir, config), context, pruneBrowserArtifacts }
}

test('capture once, derive exact screenshot and redact sensitive URL details in evidence', async (t) => {
  const { dir, store, context } = await fixture(t)
  const original = encodePng(8, 4, Buffer.alloc(8 * 4 * 4, 255))
  let captures = 0
  context.page.url += '?token=SECRET-123#secret'
  context.cdp.send = async (method) => {
    assert.equal(method, 'Page.captureScreenshot')
    captures++
    return { data: original.toString('base64') }
  }
  const { artifact, images } = await store.run('screenshot', {}, context)
  assert.deepEqual(await readFile(artifact.path), original)
  assert.equal(captures, 1)
  assert.equal(artifact.sha256, sha(original))
  assert.equal(images[0].width, 4)
  assert.equal(artifact.modelImage.sha256, sha(Buffer.from(images[0].data, 'base64')))
  const log = await readFile(join(dir, 'manifest.jsonl'), 'utf8')
  assert.doesNotMatch(log, /SECRET-123/)
  assert.equal(JSON.parse(log).artifact.sha256, artifact.sha256)
})

test('stream download aborts before over-limit bytes reach disk; rejects mismatched types and redirects', async (t) => {
  const { dir, store, context } = await fixture(t)
  const server = createServer((req, res) => {
    if (req.url === '/private.txt') {
      res.writeHead(401)
      return res.end()
    }
    if (req.url === '/redirect.txt') {
      res.writeHead(302, { location: 'http://other.invalid/file.txt' })
      return res.end()
    }
    res.writeHead(200, { 'content-type': req.url === '/mime.txt' ? 'text/html' : 'text/plain' })
    res.write('12345')
    res.end(req.url === '/big.txt' ? '678901' : '67890')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  context.page.url = 'http://127.0.0.1:' + server.address().port + '/'
  await assert.rejects(store.run('download', { url: context.page.url + 'private.txt' }, context), {
    code: 'BROWSER_DOWNLOAD_AUTH_REQUIRED', message: /401.*cookies/i
  })
  for (const path of ['big.txt', 'mime.txt', 'redirect.txt']) {
    await assert.rejects(
      store.run('download', { url: context.page.url + path }, context),
      (error) =>
        error.code === (path === 'big.txt' ? 'BROWSER_DOWNLOAD_TOO_LARGE' : 'BROWSER_DOWNLOAD_DENIED')
    )
  }
  assert.deepEqual(await readdir(join(dir, 'downloads')).catch(() => []), [])
  const a = (await store.run('download', { url: context.page.url + 'ok.txt' }, context)).artifact
  const b = (await store.run('download', { url: context.page.url + 'ok.txt' }, context)).artifact
  assert.notEqual(a.path, b.path)
  assert.equal(await readFile(a.path, 'utf8'), '1234567890')
  assert.equal(a.sha256, sha('1234567890'))
})

test('only verified upload bytes reach selected page, preserving basename until form submit', async (t) => {
  const { root, dir, store, context } = await fixture(t)
  const file = join(root, 'upload.json')
  await writeFile(file, '{oops}')
  let selected
  context.cdp.send = async (method, params) => {
    if (method === 'DOM.setFileInputFiles') selected = params.files[0]
    return {}
  }
  await assert.rejects(store.run('upload', { path: file }, context), { code: 'BROWSER_UPLOAD_DENIED' })
  assert.equal(selected, undefined)
  await writeFile(file, '{"n":1}')
  const { artifact } = await store.run('upload', { path: file }, context)
  await writeFile(file, 'changed')
  assert.equal(await readFile(selected, 'utf8'), '{"n":1}')
  assert.ok(selected.startsWith(join(dir, 'profile')))
  assert.equal(basename(selected), 'upload.json')
  assert.equal(artifact.sha256, sha('{"n":1}'))
})

test('retention removes only expired explicitly closed sessions inside owner', async (t) => {
  const { root, dir, store, pruneBrowserArtifacts } = await fixture(t)
  await store.record('navigate', 'p', 'http://localhost/', 'id')
  await store.markClosed(100)
  await mkdir(join(root, 'unknown'))
  assert.equal(await pruneBrowserArtifacts(root, new Set([dir]), 1, 86400200), 0)
  assert.equal(await pruneBrowserArtifacts(root, new Set(), 1, 86400200), 1)
  assert.deepEqual(await readdir(root), ['unknown'])
})

test('stream cap, deadline, cancellation and disk failure leave no partial downloads', async (t) => {
  const { dir, store, config, context } = await fixture(t)
  let resume
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.write('12345')
    resume = () => res.end('678901')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  context.page.url = 'http://127.0.0.1:' + server.address().port + '/'
  const params = { url: context.page.url + 'chunked.txt' }
  const folder = join(dir, 'downloads')
  async function verifyPartial() {
    const deadline = Date.now() + 3_000
    while (Date.now() < deadline) {
      const partial = (await readdir(folder).catch(() => []))[0]
      if (partial && (await readFile(join(folder, partial)).catch(() => Buffer.alloc(0))).length === 5) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.fail('first 5 bytes never reached the private temporary file')
  }
  const overLimit = store.run('download', params, context)
  await verifyPartial()
  resume()
  await assert.rejects(overLimit, { code: 'BROWSER_DOWNLOAD_TOO_LARGE' })
  assert.deepEqual(await readdir(folder), [])

  const controller = new AbortController()
  const cancelled = store.run('download', params, { ...context, signal: controller.signal })
  await verifyPartial()
  controller.abort()
  await assert.rejects(cancelled, { code: 'BROWSER_CANCELLED' })
  assert.deepEqual(await readdir(folder), [])

  config.actionTimeoutMs = 150
  await assert.rejects(store.run('download', params, context), { code: 'BROWSER_TIMEOUT' })
  assert.deepEqual(await readdir(folder), [])
  await rm(folder, { recursive: true })
  await writeFile(folder, 'blocked directory')
  await assert.rejects(store.run('download', params, context), { code: 'BROWSER_ARTIFACT_WRITE_FAILED' })
  assert.equal(await readFile(folder, 'utf8'), 'blocked directory')
})

test('rejects explicit excess length, forbidden types, disabled downloads and changed authorization', async (t) => {
  const { dir, store, config, context } = await fixture(t)
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    if (req.url === '/big.txt') res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 1000 })
    else res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
    res.end('123')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  context.page.url = 'http://127.0.0.1:' + server.address().port + '/'
  const run = (name, extra = {}) =>
    store.run('download', { url: context.page.url + name }, { ...context, ...extra })
  await assert.rejects(run('big.txt'), { code: 'BROWSER_DOWNLOAD_TOO_LARGE' })
  await assert.rejects(run('fake.pdf'), { code: 'BROWSER_DOWNLOAD_DENIED' })
  await assert.rejects(run('active.js'), { code: 'BROWSER_DOWNLOAD_DENIED' })
  const before = requests
  config.downloads.enabled = false
  await assert.rejects(run('normal.txt'), { code: 'BROWSER_DOWNLOAD_DENIED' })
  config.downloads.enabled = true
  await assert.rejects(
    run('normal.txt', {
      beforeDispatch() {
        throw Error('grant revoked')
      }
    })
  )
  assert.equal(requests, before)
  assert.deepEqual(await readdir(join(dir, 'downloads')), [])
})

test('upload boundary and changed permissions never dispatch a refused file', async (t) => {
  const { root, store, context } = await fixture(t)
  const file = join(root, 'payload.txt')
  let deliveries = 0
  context.cdp.send = async (method) => {
    if (method === 'DOM.setFileInputFiles') deliveries++
    return {}
  }
  await writeFile(file, '12345678901')
  await assert.rejects(store.run('upload', { path: file }, context), { code: 'BROWSER_UPLOAD_TOO_LARGE' })
  await writeFile(file, '1234567890')
  await assert.rejects(
    store.run(
      'upload',
      { path: file },
      {
        ...context,
        beforeDispatch() {
          throw Error('changed permission')
        }
      }
    )
  )
  await assert.rejects(
    store.run(
      'upload',
      { path: file },
      {
        ...context,
        validateUpload() {
          throw Error('outside workspace')
        }
      }
    )
  )
  assert.equal(deliveries, 0)
  await store.run('upload', { path: file }, context)
  assert.equal(deliveries, 1)
})

test('recovery cleans stale private transfer files left by a vanished owner, preserving active runs', async (t) => {
  const { dir, root, pruneBrowserArtifacts } = await fixture(t)
  const stale = join(root, 'stale')
  await mkdir(join(stale, 'downloads'), { recursive: true })
  await writeFile(
    join(stale, '.active.json'),
    JSON.stringify({ ownerPid: 2147483646, browserPid: 2147483645 })
  )
  await writeFile(join(stale, 'downloads', '.partial-orphan'), 'incomplete')
  await writeFile(join(stale, 'downloads', 'keep.txt'), 'complete evidence')
  await mkdir(join(dir, 'downloads'), { recursive: true })
  await writeFile(join(dir, 'downloads', '.partial-active'), 'still downloading')
  await pruneBrowserArtifacts(root, new Set([dir]), 7, Date.now())
  assert.deepEqual(await readdir(join(stale, 'downloads')), ['keep.txt'])
  assert.ok((await JSON.parse(await readFile(join(stale, '.closed.json'), 'utf8'))).closedAt > 0)
  assert.equal(await readFile(join(dir, 'downloads', '.partial-active'), 'utf8'), 'still downloading')
})

test('a screenshot cannot be attributed to a page that navigated during capture', async (t) => {
  const { store, context, dir } = await fixture(t)
  const original = encodePng(3, 2, Buffer.alloc(24, 255))
  context.page.documentVersion = 1
  context.cdp.send = async () => {
    context.page.documentVersion++
    context.page.url += 'new'
    return { data: original.toString('base64') }
  }
  await assert.rejects(store.run('screenshot', {}, context), { code: 'BROWSER_STALE_REF' })
  assert.deepEqual(await readdir(join(dir, 'artifacts')).catch(() => []), [])
  await assert.rejects(readFile(join(dir, 'manifest.jsonl')), { code: 'ENOENT' })
})

test('browser-root retention collects expired closed runs across owners, protects live and recent runs and skips junctions', async (t) => {
  const { root, config } = await fixture(t)
  const { createArtifactStore, pruneBrowserRoot } = await import('../../tui/dist/browser/artifacts.js')
  assert.equal(
    typeof pruneBrowserRoot,
    'function',
    'retention must scan previous owners as well as the current owner'
  )
  const browser = join(root, 'browser')
  const old = join(browser, 'old-owner', 'old')
  const live = join(browser, 'current-owner', 'live')
  const recent = join(browser, 'other-owner', 'recent')
  const outside = join(root, 'external-owner', 'old')
  const now = Date.now(),
    expired = now - 8 * 86_400_000
  createArtifactStore(old, config).markClosed(expired)
  createArtifactStore(outside, config).markClosed(expired)
  createArtifactStore(recent, config).markClosed(now)
  createArtifactStore(live, config)
  const { symlink } = await import('node:fs/promises')
  await symlink(
    join(root, 'external-owner'),
    join(browser, 'linked-owner'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  assert.equal(await pruneBrowserRoot(browser, 7, now), 1)
  assert.deepEqual(await readdir(join(browser, 'old-owner')), [])
  assert.deepEqual(await readdir(join(browser, 'other-owner')), ['recent'])
  assert.deepEqual(await readdir(join(browser, 'current-owner')), ['live'])
  assert.deepEqual(await readdir(join(root, 'external-owner')), ['old'])
})
