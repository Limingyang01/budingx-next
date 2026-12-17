import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, readdir, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { createBrowserHost } from '../../../tui/dist/browser/tools.js'
import { CdpConnection } from '../../../tui/dist/browser/cdp.js'
import { createWindowsMcpToolHost } from '../../../tui/dist/computer/windows-mcp.js'
import { workbook, excelMime } from '../workbook.mjs'

test('controlled native export, authenticated links and desktop download receipts', {
  skip: process.env.BUDINGX_BROWSER_E2E !== '1', timeout: 60000
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'bx-export-'))
  const body = workbook()
  let allowed = true
  const host = createBrowserHost({ home, getMode: () => 'full_access', checkPolicy: () => allowed, validateUpload: () => { throw Error() } })
  let authenticated = 0
  const server = createServer((req, res) => {
    if (req.url === '/public') {
      assert.equal(req.headers.cookie, undefined)
      res.writeHead(200, { 'Content-Type': excelMime, 'Content-Disposition': 'attachment; filename="report.xlsx"' })
      return res.end(body)
    }
    if (req.url.startsWith('/file')) {
      if (req.headers.cookie !== 'session=fixture') { res.writeHead(401); return res.end() }
      authenticated++
      res.writeHead(200, { 'Content-Type': excelMime, 'Content-Disposition': 'attachment; filename="report.xlsx"' })
      return res.end(body)
    }
    res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'session=fixture; HttpOnly; SameSite=Strict' })
    res.end(`<form onsubmit="event.preventDefault(); result.textContent += query.value"><input id="query" value="old"><output id="result"></output></form><button id="save">Export</button><button id="nothing">Nothing</button><button id="slow">Later</button><button id="bad">Fake</button><a id="file" href="/file">Report</a>
      <a id="generated" download="100% complete.csv">Generated CSV</a>
      <script>
      generated.href = URL.createObjectURL(new Blob(['value,42'], {type:'text/csv'}))
      function exportFile(bytes) {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(new Blob([bytes], {type:'${excelMime}'}))
        a.download = 'report.xlsx'
        a.click()
      }
      save.onclick = () => setTimeout(() => exportFile(Uint8Array.from(atob('${body.toString('base64')}'), c=>c.charCodeAt(0))), 100)
      slow.onclick = () => { slow.textContent += '!'; setTimeout(save.onclick, 4100) }
      bad.onclick = () => exportFile('not a workbook')
      </script>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await host.dispose()
    server.closeAllConnections()
    server.close()
    await rm(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const receipts = []
  const ctx = { sessionId: 'fixture', turnId: 'turn', permissionMode: 'full_access', browserTask: true, signal: new AbortController().signal,
    downloadReceipt: receipt => receipts.push(receipt) }
  const run = async input => {
    const result = await host.tool.execute(input, ctx)
    return JSON.parse(typeof result === 'string' ? result : result.text)
  }
  await run({ action: 'open', url: origin })
  const plain = await run({ action:'click',selector:'#query',expectDownload:false })
  assert.equal(plain.metrics.downloadWatch, false)
  const filled = await run({ action: 'fill', selector: '#query', text: 'a123' })
  assert.equal(filled.inputMode, 'replace')
  assert.equal(filled.enterSent, false)
  await run({ action: 'keypress', keys: ['Ctrl+A'] })
  await run({ action: 'keypress', keys: ['ctrl', 'a'] })
  await run({ action: 'type', text: 'other' })
  await run({ action: 'pressKey', key: 'Command+A' })
  await run({ action: 'type', text: 'a123' })
  await assert.rejects(run({ action: 'keypress', keys: ['ctrl', 'x'] }), /clear/)
  await assert.rejects(run({ action: 'pressKey', key: 'Enter', keys: ['Escape'] }), /key/)
  await assert.rejects(run({ action: 'unknown' }), /pressKey/)
  await run({ action: 'keypress', keys: ['Return'] })
  const submitted = (await run({ action: 'snapshot' })).text
  assert.match(submitted, /a123/)
  assert.doesNotMatch(submitted, /old|other|a123a123/)
  const second = await run({ action: 'fill', selector: '#query', text: 'b456', submit: true })
  assert.equal(second.enterSent, true)
  assert.match((await run({ action: 'snapshot' })).text, /a123b456/)
  const search = await run({ action: 'find', text: 'Export' })
  assert.equal(search.refs.length, 1)
  const result = await run({ action: 'click', selector: '#save', expectDownload: true })
  assert.equal(result.download?.state, 'completed')
  assert.equal(result.download.source, 'blob')
  assert.equal(result.download.persistent, true)
  assert.match(result.message,/Chrome/)
  assert.equal(result.nextAction,'report_saved_file')
  const card = await host.command(ctx.sessionId, 'downloads')
  assert.match(card,/report.xlsx/)
  assert.match(card,/openFile/)
  assert.ok(!host.tool.parameters.properties.action.enum.includes('openFile'))
  await assert.rejects(run({action:'openFile'}), {code:'BROWSER_UNSUPPORTED'})
  const file = result.download.artifact
  assert.equal(dirname(file.path), join(home, 'Downloads', 'BudingX'))
  assert.equal(result.download.persistent, true)
  assert.deepEqual(await readFile(file.path), body)
  assert.equal(file.sha256, createHash('sha256').update(body).digest('hex'))
  assert.equal(file.bytes, body.length)
  const next = await run({ action: 'click', selector: '#file' })
  assert.equal(next.download.state, 'completed')
  assert.equal(next.download.persistent, false)
  assert.notEqual(next.download.artifact.path, file.path)
  await assert.rejects(run({ action: 'download', url: origin + '/file' }), { code: 'BROWSER_DOWNLOAD_AUTH_REQUIRED' })
  const session = await run({ action: 'download', url: origin + '/file', useSession: true })
  assert.equal(session.artifact.sha256, file.sha256)
  assert.equal(authenticated, 2)
  assert.ok(receipts.some(r => r.code === 'BROWSER_DOWNLOAD_AUTH_REQUIRED'))
  const bad = await run({ action: 'click', selector: '#bad', expectDownload: true })
  assert.equal(bad.download.state, 'failed')
  assert.equal(bad.download.code, 'BROWSER_DOWNLOAD_DENIED')
  assert.equal(bad.download.artifact, undefined)
  const history = await run({ action: 'downloads' })
  assert.equal(history.downloads.length, 4)
  assert.equal((await readdir(dirname(file.path))).length, 2)
  assert.doesNotMatch(JSON.stringify(history), /session=fixture|blob:http/)
  const link = (await run({ action: 'find', text: 'Generated CSV' })).refs[0]
  assert.equal(link.downloadLink, true)
  const csv = await run({ action: 'download', ref: link.ref })
  assert.ok(csv.artifact.path.endsWith('100% complete.csv'))
  assert.equal(await readFile(csv.artifact.path, 'utf8'), 'value,42')
  await assert.rejects(run({ action: 'download', useSession: true, url: 'https://other.invalid/file' }),
    { code: 'BROWSER_DOWNLOAD_DENIED' })
  const sessions = join(home, '.budingx', 'browser', 'fixture')
  const root = join(sessions, (await readdir(sessions))[0])
  const { browserPid } = JSON.parse(await readFile(join(root, '.active.json'), 'utf8'))
  const [port, path] = (await readFile(join(root, 'profile', 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/)
  const cdp = await CdpConnection.connect('ws://127.0.0.1:' + port + path, 3000)
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: result.pageId, flatten: true })
    const trigger = () => cdp.send('Runtime.evaluate', { expression: 'document.querySelector("#save").click()' }, sessionId)
    const window = { hwnd: '1', pid: browserPid, processStartedAt: 'test', app: 'fixture', path: 'C:\\fixture.exe',
      title: 'Browser', foreground: true, bounds: { left: 0, top: 0, width: 1200, height: 800 } }
    let clicks = 0
    const computer = createWindowsMcpToolHost({
      home, permissions: { enabled: true, isAppEnabled: path => path === window.path }, checkPolicy: () => true,
      getMode: () => 'full_access', watchDesktopDownload: host.watchDesktopDownload,
      nativeDriver: () => ({ windows: async () => [window], inspectWindow: async () => window,
        hasProtectedContent: async () => false, stop: async () => {}, close: async () => {} }),
      overlay: () => ({ show: async () => {}, close: async () => {} }),
      connect: async () => ({
        tools: ['snapshot', 'screenshot', 'click', 'type_text'].map(name => ({ name: 'windows_computer_use_' + name })),
        async callTool(name) {
          if (name.endsWith('_click')) { clicks++; await trigger() }
          return { content: [{ type: 'text', text: '{"ok":true}' }] }
        },
        async close() {}
      })
    })
    let desktop
    try {
      await computer.prepare()
      const tool = short => computer.tools.find(t => t.name === 'computer_' + short)
      await tool('snapshot').execute({}, { ...ctx, callId: 'desktop-snapshot' })
      desktop = JSON.parse(await tool('click').execute({ x: 20, y: 20, expectDownload: true }, { ...ctx, callId: 'desktop-click' }))
    } finally { await computer.close() }
    assert.equal(clicks, 1)
    assert.equal(desktop.download.callId, 'desktop-click')
    assert.equal(desktop.download.artifact.sha256, file.sha256)
    assert.notEqual(desktop.download.artifact.path, file.path)
    const check = await run({ action: 'downloads' })
    assert.equal(check.downloads[0].id, desktop.download.id)
    let deniedClicks = 0
    const denied = (overrides = {}) => assert.rejects(host.watchDesktopDownload(browserPid,
      { ...ctx, callId: 'denied', ...overrides }, async () => { deniedClicks++ }, true),
      { code: 'BROWSER_DOWNLOAD_DENIED' })
    await denied({ sessionId: 'other' })
    await denied({ browserTask: false })
    allowed = false
    await denied()
    allowed = true
    assert.equal(deniedClicks, 0)
    const other = await host.watchDesktopDownload(browserPid, { ...ctx, sessionId: 'other' }, async () => 'not owned')
    assert.deepEqual(other, { result: 'not owned' })
  } finally { cdp.close() }
  const direct = await run({ action: 'download', url: origin + '/public' })
  assert.deepEqual(direct.artifact, direct.download.artifact)
  assert.equal(direct.download.persistent, true)
  assert.equal(direct.artifact.sha256, file.sha256)
  assert.match(direct.artifact.path, /report \(\d+\)\.xlsx$/)
  const config = join(home, '.budingx', 'browser.json')
  const alternate = join(home, 'alternate')
  await mkdir(alternate)
  const redirect = deliveryRoot => writeFile(config, JSON.stringify({ downloads: { deliveryRoot } }))
  await redirect(join(home, 'missing'))
  const request = () => run({ action: 'download', url: origin + '/public' })
  const retry = result => run({ action: 'retryDelivery', downloadId: result.download.id })
  const lost = await request()
  assert.equal(lost.download.recoverable, true)
  await host.command(ctx.sessionId, 'revoke')
  await redirect(alternate)
  await assert.rejects(retry(lost), { code: 'BROWSER_APPROVAL_REQUIRED' })
  await redirect(join(home, 'missing'))
  const restored = await request()
  await redirect(alternate)
  assert.equal(dirname((await retry(restored)).artifact.path), join(alternate, 'BudingX'))
  await rm(config)
  const trigger = { action: 'download', mode: 'trigger', selector: '#slow', timeout: 10000 }
  const pending = await run(trigger)
  assert.equal(pending.download.state, 'pending')
  const downloadId = pending.download.id
  await assert.rejects(run({action:'click',selector:'#query',expectDownload:false}), {code:'BROWSER_DOWNLOAD_BUSY'})
  assert.equal((await run(trigger)).download.id, downloadId)
  assert.equal((await run({ action: 'downloadStatus', downloadId })).download.state, 'pending')
  assert.equal((await run({ action: 'waitDownload', downloadId, timeout: 5 })).download.state, 'pending')
  const done = await run({ action: 'waitDownload', downloadId, timeout: 5000 })
  assert.equal(done.download.state, 'completed')
  assert.deepEqual(done.artifact, done.download.artifact)
  assert.equal((await run(trigger)).download.id, downloadId)
  assert.match((await run({ action: 'snapshot' })).text, /Later!(?!!)/)
  await rm(done.artifact.path)
  assert.equal((await run({ action: 'downloadStatus', downloadId })).download.availability, 'missing')
  const missing = await run({ action: 'download', mode: 'trigger', selector: '#nothing', timeout: 1200 })
  assert.equal(missing.ok, false)
  assert.equal(missing.download.state, 'timeout')
  assert.equal(missing.download.phase, 'waiting')
  await assert.rejects(run({ action: 'download', mode: 'trigger', selector: '#generated' }),
    { code: 'BROWSER_DOWNLOAD_UNCERTAIN' })
  const count = (await readdir(dirname(file.path))).length
  for (const cancel of ['revoke', 'navigate']) {
    await host.tool.execute({ action: 'newTab', url: origin }, { ...ctx, userRequest: 'new tab' })
    const start = await run(trigger)
    assert.equal(start.download.state, 'pending')
    if (cancel === 'revoke') await host.command(ctx.sessionId, 'revoke')
    else await run({ action: 'navigate', url: origin + '/other' })
    const end = await run({ action: 'waitDownload', downloadId: start.download.id, timeout: 2500 })
    assert.equal(end.download.state, 'cancelled')
    assert.equal(end.ok, false)
  }
  assert.equal((await readdir(dirname(file.path))).length, count)
  await host.dispose()
  assert.deepEqual(await readFile(file.path), body)
})
