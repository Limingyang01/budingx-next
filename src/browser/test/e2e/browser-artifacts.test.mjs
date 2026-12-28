import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createArtifactStore } from '../../../tui/dist/browser/artifacts.js'
import { launchBrowser } from '../../../tui/dist/browser/launcher.js'
import { loadBrowserConfig, checkBrowserUrl } from '../../../tui/dist/browser/config.js'
import { createPage } from '../../../tui/dist/browser/page.js'
import { imageDimensions } from '../../../tui/dist/imaging/png.js'

const hash = (buffer) => createHash('sha256').update(buffer).digest('hex')

test(
  'SP012 browser artifacts through an isolated Chromium page',
  { skip: process.env.BUDINGX_BROWSER_E2E !== '1' },
  async (t) => {
    const payload = Buffer.from('verified bytes')
    const received = []
    const server = createServer(async (req, res) => {
      if (req.url === '/received' && req.method === 'POST') {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        received.push(hash(Buffer.concat(chunks)))
        res.end('OK')
      } else if (req.url === '/file.txt') {
        res.writeHead(200, {
          'Content-Type': 'text/plain',
          'Content-Disposition': 'attachment; filename="../../file.txt"'
        })
        res.end(payload)
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(
          '<!doctype html><title>Artifact fixture</title><input type="file" id="file">' +
            '<button id="send">Upload</button><a id="download" href="/file.txt"><span role="menuitem" id="label">Download</span></a>' +
            '<button role="menuitem" id="export" onclick="this.textContent=123">Export</button>' +
            '<output id="result"></output><div style="height:2400px;background:#530">End</div>' +
            '<script>send.onclick=async()=>{result.textContent=await (await fetch("/received",{method:"POST",body:file.files[0]})).text()}</script>'
        )
      }
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    })
    const root = await mkdtemp(join(tmpdir(), 'budingx-sp012-artifact-e2e-'))
    const directory = join(root, 'browser')
    let browser
    t.after(async () => {
      await browser?.close()
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })
    const signal = new AbortController().signal
    const config = loadBrowserConfig(root)
    browser = await launchBrowser(directory, config, signal)
    t.diagnostic(browser.version)
    const cdp = browser.cdp
    const { targetInfos } = await cdp.send('Target.getTargets')
    const pageId = targetInfos.find((info) => info.type === 'page').targetId
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: pageId, flatten: true })
    const page = await createPage(cdp, sessionId, pageId)
    t.after(() => page.dispose())
    const origin = 'http://127.0.0.1:' + server.address().port
    await page.run('navigate', { url: origin, wait: 'load' }, signal)
    const store = createArtifactStore(directory, config)
    const upload = join(root, 'allow.txt')
    await writeFile(upload, payload)
    const context = {
      cdp,
      page,
      pageId,
      sessionId,
      signal,
      checkUrl: (u) => checkBrowserUrl(u, config),
      validateUpload: (p) => {
        assert.equal(p, upload)
        return p
      },
      callId: 'fixture'
    }
    await store.record('navigate', pageId, page.url, context.callId)
    await t.test('AC-BA-01/02 full-page PNG and its model derivative', async () => {
      const normal = await store.run('screenshot', {}, context)
      const full = await store.run('screenshot', { full_page: true }, context)
      assert.ok(full.artifact.height > normal.artifact.height)
      assert.ok(full.artifact.height >= 2400)
      assert.ok(full.images[0].height <= 1568)
      const original = await readFile(full.artifact.path)
      assert.equal(hash(original), full.artifact.sha256)
      assert.equal(imageDimensions(original).height, full.artifact.height)
      assert.equal(hash(Buffer.from(full.images[0].data, 'base64')), full.artifact.modelImage.sha256)
    })
    await t.test('AC-BA-03 selected upload submits the validated bytes after source changes', async () => {
      const result = await store.run('upload', { selector: '#file', path: upload }, context)
      assert.equal(result.artifact.sha256, hash(payload))
      await writeFile(upload, 'different')
      await page.run('click', { selector: '#send' }, signal)
      await page.run('wait', { for: 'text', value: 'OK' }, signal)
      assert.deepEqual(received, [hash(payload)])
    })
    await t.test('dynamic menu item is not a download link and is never clicked implicitly', async () => {
      const snapshot = () => page.run('snapshot', {}, signal)
      const item = (await snapshot()).refs.find(row => row.name === 'Export')
      await assert.rejects(store.run('download', { ref: item.ref, path: 'unused.txt' }, context), {
        code: 'BROWSER_DOWNLOAD_LINK_REQUIRED', message: /path.*not retry/i
      })
      assert.ok((await snapshot()).refs.some(row => row.name === 'Export'))
      await assert.rejects(store.run('download', { path: 'unused.txt' }, context), {
        code: 'BROWSER_DOWNLOAD_LINK_REQUIRED', message: /url.*ref/i
      })
    })
    await t.test(
      'AC-BA-04/05 ref-resolved download stores the served bytes inside downloads and records manifest',
      async () => {
        const { refs } = await page.run('snapshot', {}, signal)
        const label = refs.find(row => row.role === 'menuitem' && row.name === 'Download')
        assert.equal(label.downloadLink, true)
        assert.equal(refs.find(row => row.name === 'Export').downloadLink, undefined)
        const result = await store.run('download', { ref: label.ref }, context)
        assert.equal(result.artifact.path, join(directory, 'downloads', 'file.txt'))
        assert.equal(hash(await readFile(result.artifact.path)), hash(payload))
        const events = (await readFile(join(directory, 'manifest.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .map(JSON.parse)
        const download = events.find((e) => e.action === 'download')
        assert.equal(download.artifact.sha256, result.artifact.sha256)
        assert.equal(download.pageId, pageId)
        assert.equal(download.callId, 'fixture')
        assert.deepEqual(await readdir(join(directory, 'downloads')), ['file.txt'])
      }
    )
  }
)
