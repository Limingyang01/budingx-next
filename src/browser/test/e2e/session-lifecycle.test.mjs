import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, access } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createBrowserHost } from '../../../tui/dist/browser/tools.js'
import { CdpConnection } from '../../../tui/dist/browser/cdp.js'

async function until(condition, timeout = 7000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await condition()
    if (result) return result
    await delay(25)
  }
  assert.fail('Browser session did not reach the expected state')
}

test(
  'SP012 isolated sessions through browser host command and tool',
  { skip: process.env.BUDINGX_BROWSER_E2E !== '1', timeout: 90000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'budingx-sp012-host-'))
    const root = join(home, '.budingx')
    await mkdir(root)
    const config = join(root, 'browser.json')
    let mode = 'full_access'
    const host = createBrowserHost({
      home,
      getMode: () => mode,
      checkPolicy: () => true,
      validateUpload: () => {
        throw Error('not used')
      }
    })
    t.after(async () => {
      await host.dispose()
      await rm(home, { force: true, recursive: true, retryDelay: 100, maxRetries: 5 })
    })
    let visits = 0
    const server = createServer((req, res) => {
      if (req.url === '/count') {
        visits++
        res.end('counted')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(
        '<title>Session lifecycle</title><button id=save>Save</button><div id=state></div>' +
          '<script>save.onclick=()=>{localStorage.saved="yes"; fetch("/count")};' +
          'setTimeout(()=>{state.innerHTML="<button id=ready>Ready</button>"},90)</script>'
      )
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    })
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    const command = async (owner, action, input = {}) =>
      JSON.parse(await host.command(owner, action + ' ' + JSON.stringify(input)))
    const runDir = async (owner) => {
      const ownerDir = join(root, 'browser', owner)
      for (const run of await readdir(ownerDir)) {
        const dir = join(ownerDir, run)
        if (
          await access(join(dir, 'profile', 'DevToolsActivePort')).then(
            () => true,
            () => false
          )
        )
          return dir
      }
      throw Error('No live isolated profile')
    }
    await t.test('open reuses the same browser and newTab creates a separate page', async () => {
      const first = await command('tab-owner', 'open', { url, headless: true })
      assert.equal(first.ok, true)
      assert.equal(first.headless, true)
      const second = await command('tab-owner', 'open', { url })
      assert.equal(second.pageId, first.pageId)
      assert.equal(second.reused, true)
      const tab = await command('tab-owner', 'newTab', { url })
      assert.equal(tab.ok, true)
      assert.notEqual(tab.pageId, first.pageId)
      assert.equal(tab.pages.length, 2)
      assert.ok(tab.pages.some(page => page.pageId === first.pageId))
      await command('tab-owner', 'close')
    })

    await t.test('later calls reuse the selected browser and accept returned identifiers', async () => {
      const initial = await command('routing-owner', 'open', { url })
      const selected = await command('routing-owner', 'open', { session: 'selected', url })
      assert.equal(selected.ok, true, JSON.stringify(selected))
      assert.notEqual(selected.pageId, initial.pageId)
      assert.equal((await command('routing-owner', 'snapshot', { sessionId: selected.sessionId })).pageId, selected.pageId)
      assert.equal((await command('routing-owner', 'snapshot', { pageId: selected.pageId })).pageId, selected.pageId)
      assert.equal((await command('routing-owner', 'snapshot')).pageId, selected.pageId)
      const reused = await command('routing-owner', 'open', { url })
      assert.equal(reused.pageId, selected.pageId)
      assert.equal(reused.reused, true)
      assert.equal(reused.pages.length, 1)
      assert.equal((await command('routing-owner', 'snapshot', {
        sessionId: initial.sessionId, pageId: selected.pageId
      })).code, 'BROWSER_UNKNOWN_PAGE')
      assert.equal((await command('routing-other', 'snapshot', { pageId: selected.pageId })).ok, false)
      await command('routing-owner', 'close')
      assert.equal((await command('routing-owner', 'snapshot')).pageId, initial.pageId)
      await command('routing-owner', 'close')
    })

    const processTrees = new Map()
    async function inspectProcess(dir) {
      const [port, path] = (await readFile(join(dir, 'profile', 'DevToolsActivePort'), 'utf8'))
        .trim()
        .split(/\r?\n/)
      const cdp = await CdpConnection.connect('ws://127.0.0.1:' + port + path, 3000)
      try {
        const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
        const browserPid = processInfo.find((p) => p.type.toLowerCase() === 'browser').id
        processTrees.set(
          browserPid,
          processInfo.map((p) => p.id).filter((id) => id > 0)
        )
        return browserPid
      } finally {
        cdp.close()
      }
    }
    const gone = async (dir, pid) => {
      await until(async () => {
        const profileExists = await access(join(dir, 'profile')).then(
          () => true,
          () => false
        )
        const running = processTrees.get(pid).some((id) => {
          try {
            process.kill(id, 0)
            return true
          } catch (error) {
            return error.code !== 'ESRCH'
          }
        })
        return !running && !profileExists
      })
    }

    await t.test(
      'AC-BS-01/02/03/04 private sessions, owner isolation, dynamic readiness, crash and recovery',
      async () => {
        const a = await command('primary', 'open', { session: 'a', url })
        assert.equal(a.ok, true, JSON.stringify(a))
        assert.ok(a.version && a.pageId)
        t.diagnostic(a.version)
        await writeFile(config, JSON.stringify({ maxSessions: 1 }))
        const b = await command('child', 'open', { session: 'b', url })
        assert.equal(b.ok, true, JSON.stringify(b))
        const dirA = await runDir('primary'),
          dirB = await runDir('child')
        const pidA = await inspectProcess(dirA),
          pidB = await inspectProcess(dirB)
        assert.notEqual(pidA, pidB)
        assert.notEqual(a.pageId, b.pageId)
        assert.equal((await command('primary', 'status', { session: 'b' })).code, 'BROWSER_NOT_OWNER')
        assert.equal((await command('child', 'open', { session: 'extra' })).code, 'BROWSER_SESSION_LIMIT')
        for (const wait of ['domcontentloaded', 'load', 'networkidle']) {
          const navigation = await command('primary', 'navigate', { session: 'a', url, wait })
          assert.equal(navigation.ok, true, JSON.stringify(navigation))
        }
        for (const [kind, value] of [
          ['selector', '#ready'],
          ['text', 'Ready'],
          ['url', url],
          ['network_idle', '']
        ]) {
          const result = await command('primary', 'wait', { session: 'a', for: kind, value })
          assert.equal(result.ok, true, JSON.stringify(result))
        }
        assert.equal(
          (await command('primary', 'wait', { session: 'a', for: 'selector', value: '#never', timeout: 200 }))
            .code,
          'BROWSER_TIMEOUT'
        )
        await command('primary', 'allow', { session: 'a' })
        const grantState = await command('child', 'status', { session: 'b' })
        assert.equal(grantState.pages[0].authorized, false)
        await host.dispose('child')
        await gone(dirB, pidB)
        assert.equal((await command('primary', 'status', { session: 'a' })).state, 'ready')
        assert.equal((await command('primary', 'click', { session: 'a', selector: '#save' })).ok, true)
        await until(() => visits === 1)
        const pending = command('primary', 'wait', {
          session: 'a',
          for: 'selector',
          value: '#missing',
          timeout: 10000
        })
        await delay(80)
        process.kill(pidA)
        const failed = await pending
        assert.equal(failed.code, 'BROWSER_DISCONNECTED', JSON.stringify(failed))
        await until(async () => (await command('primary', 'status', { session: 'a' })).state === 'crashed')
        await gone(dirA, pidA)
        const restarted = await command('primary', 'open', { session: 'a', url })
        assert.equal(restarted.ok, true)
        assert.notEqual(restarted.pageId, a.pageId)
        assert.equal(restarted.pages[0].authorized, false)
        assert.equal(visits, 1)
        await command('primary', 'close', { session: 'a' })
        assert.equal((await command('primary', 'close', { session: 'a' })).state, 'closed')
      }
    )

    await t.test('AC-BS-05 short idle lease cleans the isolated profile and process', async () => {
      await writeFile(config, JSON.stringify({ idleTimeoutMs: 750 }))
      const opened = await command('idle', 'open', { url })
      assert.equal(opened.ok, true, JSON.stringify(opened))
      const dir = await runDir('idle'),
        pid = await inspectProcess(dir)
      await until(async () => (await command('idle', 'status')).state === 'closed')
      assert.equal((await command('idle', 'status')).reason, 'idle')
      assert.equal((await command('idle', 'snapshot')).code, 'BROWSER_SESSION_CLOSED')
      await gone(dir, pid)
    })

    await t.test(
      'AC-BS-06 lower modes reject both public entry points before starting a browser',
      async () => {
        for (const disallowed of ['read_only', 'workspace_edit']) {
          mode = disallowed
          assert.equal(await host.command('blocked', 'open ' + url), '该命令只有全自动模式才能使用')
          await assert.rejects(
            host.tool.execute(
              { action: 'open', url },
              { sessionId: 'blocked', permissionMode: mode, signal: new AbortController().signal }
            ),
            { code: 'BROWSER_MODE_REQUIRED' }
          )
        }
        await assert.rejects(access(join(root, 'browser', 'blocked')), { code: 'ENOENT' })
        mode = 'full_access'
      }
    )

    await t.test(
      'AC-BS-08 runtime permission change cancels queued input, revokes grants and reaps the process',
      async () => {
        const { createAgentRuntime } = await import('../../../tui/dist/tui/runtime.js')
        const runtime = createAgentRuntime({
          home,
          cwd: home,
          mode: 'full_access',
          configStore: { load: () => ({ models: [] }) },
          getConfig: () => ({ apiKey: '', model: 'fixture', baseUrl: 'http://localhost', timeoutMs: 1000 }),
          approval: {
            request() {
              throw Error('Direct browser commands do not require an approval prompt')
            }
          }
        })
        try {
          await writeFile(config, JSON.stringify({ idleTimeoutMs: 10000 }))
          const opened = JSON.parse(await runtime.browser('open ' + url))
          assert.equal(opened.ok, true, JSON.stringify(opened))
          const dir = await runDir(runtime.session.id),
            pid = await inspectProcess(dir)
          assert.equal(JSON.parse(await runtime.browser('allow')).pages[0].authorized, true)
          const before = visits
          const waiting = runtime.browser('wait {"for":"selector","value":"#absent","timeout":5000}')
          const queued = runtime.browser('click {"selector":"#save"}')
          runtime.setPermissionMode('workspace_edit')
          assert.equal(await runtime.browser('status'), '该命令只有全自动模式才能使用')
          assert.equal(JSON.parse(await waiting).ok, false)
          assert.equal(JSON.parse(await queued).ok, false)
          await gone(dir, pid)
          assert.equal(visits, before)
          runtime.setPermissionMode('full_access')
          assert.equal(JSON.parse(await runtime.browser('open ' + url)).pages[0].authorized, false)
          assert.equal(JSON.parse(await runtime.browser('close')).state, 'closed')
        } finally {
          runtime.session.dispose()
        }
      }
    )

    await t.test('AC-BS-07 configuration, unavailable executable, and startup timeout', async (t) => {
      const executable = process.env.BUDINGX_BROWSER_EXECUTABLE
      delete process.env.BUDINGX_BROWSER_EXECUTABLE
      t.after(() => {
        if (executable !== undefined) process.env.BUDINGX_BROWSER_EXECUTABLE = executable
      })
      await assert.rejects(CdpConnection.connect(url.replace('http:', 'ws:'), 3000), {
        code: 'BROWSER_CDP_FAILED'
      })
      await writeFile(config, '{"maxSessions":false}')
      assert.equal((await command('badconfig', 'open')).code, 'BROWSER_CONFIG_INVALID')
      await writeFile(config, JSON.stringify({ executablePath: join(home, 'nonexistent-chromium') }))
      assert.equal((await command('missing', 'open')).code, 'BROWSER_BROWSER_NOT_FOUND')
      await writeFile(config, JSON.stringify({ executablePath: process.execPath }))
      assert.equal((await command('exits', 'open')).code, 'BROWSER_CDP_FAILED')
      await writeFile(config, JSON.stringify({ navigationTimeoutMs: 1 }))
      assert.equal((await command('timeout', 'open')).code, 'BROWSER_START_TIMEOUT')
    })
  }
)
