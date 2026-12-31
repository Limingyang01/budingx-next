import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { createComputerToolHost } from '../../tui/dist/computer/tools.js'
import { computerConfigPath, loadComputerConfig } from '../../tui/dist/computer/config.js'

const original = { hwnd: '41', pid: 41, processStartedAt: 'first', path: 'C:\\Apps\\Fixture.exe',
  app: 'Fixture.exe', title: 'Synthetic', foreground: true, bounds: { left: 0, top: 0, width: 80, height: 80 } }

async function fixture(t, inventory = async () => []) {
  const home = await mkdtemp(join(tmpdir(), 'budingx-app-permissions-'))
  const hosts = []
  let windows = [original]
  let snapshots = 0
  let pendingSnapshot
  const make = () => {
    const host = createComputerToolHost({ home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true,
      inventory, driver: () => ({ windows: async () => windows,
        inspectWindow: async target => windows.find(window => window.hwnd === target.hwnd),
        snapshot: async window => { snapshots++; await pendingSnapshot; return { window, generation: snapshots, elements: [] } },
        perform: async () => {}, stop: async () => {}, close: async () => {} }),
      overlay: () => ({ show: async () => {}, close: async () => {} }) })
    hosts.push(host)
    return host
  }
  t.after(async () => { await Promise.all(hosts.map(host => host.close())); await rm(home, { recursive: true, force: true }) })
  return { home, make, setWindows(value) { windows = value }, setPending(value) { pendingSnapshot = value }, get snapshots() { return snapshots } }
}
const context = (turnId = 'turn') => ({ sessionId: 'owner', turnId, computerTask: true,
  permissionMode: 'full_access', signal: new AbortController().signal })

test('AC16: granted names are read locally and exclude denied or replaced executables', async t => {
  const f = await fixture(t, async () => { throw new Error('must not run installed application discovery') })
  await mkdir(join(f.home, '.budingx'), { recursive: true })
  await writeFile(computerConfigPath(f.home), JSON.stringify({ schemaVersion: 1, enabled: true, applicationPermissions: [
    { path: original.path, name: 'Granted', enabled: true },
    { path: 'C:\\Apps\\disabled.exe', name: 'Disabled', enabled: false },
    { path: 'C:\\Apps\\replaced.exe', name: 'Replaced', enabled: true, localIdentity: '9:9:9:9' }
  ] }))
  const { permissions } = f.make()
  assert.deepEqual(permissions.grantedApplications().map(app => app.name), ['Granted'])
  await permissions.setAppEnabled(original.path, false)
  assert.deepEqual(permissions.grantedApplications(), [])
})

test('application switch persists full grants through host/app restart and excludes other executable paths', async t => {
  const f = await fixture(t)
  const host = f.make()
  await host.permissions.setEnabled(true)
  await host.permissions.setAppEnabled(original.path, true)
  const listed = await host.permissions.list()
  assert.equal(listed.windows[0].observe, true)
  assert.equal(listed.windows[0].input, true)
  await host.close()
  f.setWindows([{ ...original, hwnd: '99', pid: 99, processStartedAt: 'restart' },
    { ...original, hwnd: '98', pid: 99, processStartedAt: 'restart' },
    { ...original, hwnd: '100', path: 'C:\\Unrelated\\Fixture.exe' }])
  const restarted = f.make()
  const result = JSON.parse(await restarted.tool.execute({ action: 'windows' }, context()))
  assert.deepEqual(result.map(window => window.hwnd), ['99', '98'])
  const inventory = await restarted.permissions.list()
  assert.equal(inventory.windows.find(window => window.hwnd === '99').input, true)
  assert.equal(inventory.windows.find(window => window.hwnd === '100').observe, false)
  assert.equal(restarted.permissions.isAppEnabled('c:/apps/FIXTURE.exe'), true)
  assert.equal(restarted.permissions.isAppEnabled('Fixture.exe'), false)
  f.setWindows([])
  const closed = (await restarted.permissions.list()).applications.find(app => app.path?.toLowerCase() === original.path.toLowerCase())
  assert.equal(closed.enabled, true)
  await restarted.permissions.setAppEnabled(closed.path, false)
  assert.equal(loadComputerConfig(f.home).config.applicationPermissions[0].enabled, false)
})

test('global toggle retains app grants; another CLI revocation cancels in-flight observations and persists', async t => {
  const f = await fixture(t)
  const host = f.make()
  await host.permissions.setEnabled(true)
  await host.permissions.setAppEnabled(original.path, true)
  await host.permissions.setEnabled(false)
  await host.permissions.setEnabled(true)
  assert.equal((await host.permissions.list()).windows[0].input, true)
  const pending = Promise.withResolvers()
  f.setPending(pending.promise)
  const result = host.tool.execute({ action: 'snapshot' }, context())
  while (!f.snapshots) await new Promise(resolve => setImmediate(resolve))
  const other = f.make()
  await other.permissions.setAppEnabled(original.path, false)
  pending.resolve()
  await assert.rejects(result)
  await host.close()
  assert.equal((await f.make().permissions.list()).windows[0].observe, false)
})

test('persistent app grant never permits stale selected process identity and revoke clears saved grants', async t => {
  const f = await fixture(t)
  const host = f.make()
  await host.permissions.setEnabled(true)
  await host.permissions.setAppEnabled(original.path, true)
  const active = context()
  await host.tool.execute({ action: 'snapshot' }, active)
  f.setWindows([{ ...original, processStartedAt: 'replaced' }])
  await assert.rejects(host.tool.execute({ action: 'snapshot', window: original.hwnd }, active), { code: 'BUDINGX_COMPUTER_006' })
  await host.command('owner', 'revoke')
  assert.equal((await f.make().permissions.list()).windows[0].input, false)
})

test('additive application permissions preserve legacy and nested unknown fields without implicit grants', async t => {
  const f = await fixture(t)
  await mkdir(join(f.home, '.budingx'), { recursive: true })
  const raw = { schemaVersion: 1, enabled: true, future: { keep: true },
    allowedApps: [{ id: original.path, kind: 'exe', persisted: true, vendor: 'keep' }],
    screenshot: { extra: 1 }, helper: { extra: 2 }, safety: { extra: 3 },
    applicationPermissions: [{ path: 'Fixture.exe', enabled: true }, { path: original.path, enabled: 'true' },
      { path: original.path, enabled: false, extension: 'keep' }] }
  await writeFile(computerConfigPath(f.home), JSON.stringify(raw))
  const host = f.make()
  assert.equal((await host.permissions.list()).windows[0].observe, false)
  await host.permissions.setAppEnabled(original.path, true)
  const saved = JSON.parse(await readFile(computerConfigPath(f.home), 'utf8'))
  assert.deepEqual(saved.future, raw.future)
  assert.deepEqual(saved.allowedApps, raw.allowedApps)
  for (const field of ['screenshot', 'helper', 'safety']) assert.equal(saved[field].extra, raw[field].extra)
  assert.ok(saved.applicationPermissions.some(app => app.enabled === true && app.path.toLowerCase() === original.path.toLowerCase()))
  assert.equal(saved.applicationPermissions.find(app => app.path.toLowerCase() === original.path.toLowerCase()).extension, 'keep')
})

test('first additive migration keeps an exact backup and leaves no atomic temporary files', async t => {
  const f = await fixture(t)
  await mkdir(join(f.home, '.budingx'), { recursive: true })
  const before = '{ "schemaVersion": 1, "enabled": true, "future": 9 }\n'
  await writeFile(computerConfigPath(f.home), before)
  await f.make().permissions.setAppEnabled(original.path, true)
  assert.equal(await readFile(computerConfigPath(f.home) + '.bak', 'utf8'), before)
  assert.ok((await readdir(join(f.home, '.budingx'))).every(file => !file.endsWith('.tmp')))
})

test('a separate Node CLI host loads persisted grants and its revocation survives another process restart', async t => {
  const f = await fixture(t)
  const host = f.make()
  await host.permissions.setEnabled(true)
  await host.permissions.setAppEnabled(original.path, true)
  const module = new URL('../../tui/dist/computer/tools.js', import.meta.url).href
  const source = `import { createComputerToolHost } from ${JSON.stringify(module)};
    const host = createComputerToolHost({ home: process.argv[1], platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true });
    const path = ${JSON.stringify(original.path)};
    process.stdout.write(JSON.stringify(host.permissions.isAppEnabled(path)));
    if (process.argv[2] === 'revoke') await host.permissions.setAppEnabled(path, false);
    await host.close();`
  const run = promisify(execFile)
  const first = await run(process.execPath, ['--input-type=module', '-e', source, f.home, 'revoke'])
  assert.equal(first.stdout, 'true')
  const restarted = await run(process.execPath, ['--input-type=module', '-e', source, f.home])
  assert.equal(restarted.stdout, 'false')
  assert.equal(host.permissions.isAppEnabled(original.path), false)
})

test('concurrent CLI application updates serialize their read-modify-write and never resurrect another revoked app', async t => {
  const f = await fixture(t)
  await mkdir(join(f.home, '.budingx'), { recursive: true })
  const appA = 'C:\\Apps\\A.exe'
  const appB = 'C:\\Apps\\B.exe'
  await writeFile(computerConfigPath(f.home), JSON.stringify({ schemaVersion: 1, enabled: true,
    applicationPermissions: [{ path: appA, enabled: false }, { path: appB, enabled: true }] }))
  const staged = join(f.home, 'staged')
  const release = join(f.home, 'release')
  const module = new URL('../../tui/dist/computer/tools.js', import.meta.url).href
  const source = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const [home, path, allowed, staged, release] = process.argv.slice(1);
    const write = fs.writeFileSync; let blocked = false;
    if (staged) fs.writeFileSync = function(file, content, ...args) {
      if (!blocked && typeof content === 'string' && content.includes('applicationPermissions')) {
        blocked = true; write(staged, 'ready');
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(release)) {
          if (Date.now() > deadline) throw new Error('test write barrier timed out');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
      }
      return write(file, content, ...args);
    };
    syncBuiltinESMExports();
    const { createComputerToolHost } = await import(${JSON.stringify(module)});
    const host = createComputerToolHost({ home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true });
    await host.permissions.setAppEnabled(path, allowed === 'true'); await host.close();`
  const run = promisify(execFile)
  const first = run(process.execPath, ['--input-type=module', '-e', source, f.home, appA, 'true', staged, release])
  first.catch(() => {})
  try {
    const deadline = Date.now() + 5000
    while (!existsSync(staged)) {
      assert.ok(Date.now() < deadline, 'first CLI did not reach the atomic write barrier')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    const second = run(process.execPath, ['--input-type=module', '-e', source, f.home, appB, 'false'])
    second.catch(() => {})
    await Promise.race([second, new Promise(resolve => setTimeout(resolve, 400))])
    await writeFile(release, 'go')
    await Promise.all([first, second])
  } finally {
    await writeFile(release, 'go')
    await first
  }
  const grants = loadComputerConfig(f.home).config.applicationPermissions
  assert.equal(grants.find(app => app.path.toLowerCase() === appA.toLowerCase()).enabled, true)
  assert.equal(grants.find(app => app.path.toLowerCase() === appB.toLowerCase()).enabled, false)
})

test('enabling Computer Use starts background provisioning immediately and exposes its state', async t => {
  const f = await fixture(t)
  let starts = 0, cancels = 0, subscriptions = 0
  const provisioning = {
    state: 'idle', phase: undefined, error: undefined,
    subscribe() { subscriptions++; return () => {} },
    start() { starts++ }, cancel() { cancels++ },
    ensureReady: async () => ({ command: 'fixture', args: [], env: {} })
  }
  const host = createComputerToolHost({ home: f.home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true,
    inventory: async () => [], driver: () => ({ windows: async () => [], stop: async () => {}, close: async () => {} }),
    overlay: () => ({ show: async () => {}, close: async () => {} }), provisioning })
  t.after(() => host.close())
  assert.equal(host.permissions.provisioningState, 'idle')
  const unsubscribe = host.permissions.subscribeProvisioning(() => {})
  assert.equal(subscriptions, 1)
  unsubscribe()
  await host.permissions.setEnabled(true)
  assert.equal(starts, 1, 'enable must trigger provisioning without waiting for install')
  provisioning.state = 'provisioning'
  assert.equal(host.permissions.provisioningState, 'provisioning')
  assert.equal(host.permissions.enabled, true, 'intent semantics preserved during provisioning')
  host.permissions.startProvisioning()
  assert.equal(starts, 2)
  await host.permissions.setEnabled(false)
  assert.equal(cancels, 1, 'disable must cancel in-flight provisioning')
})

test('turning the switch on again retries provisioning instead of returning early', async t => {
  const f = await fixture(t)
  let starts = 0
  const provisioning = {
    state: 'idle', phase: undefined, error: undefined,
    subscribe: () => () => {}, start() { starts++ }, cancel() {},
    ensureReady: async () => ({ command: 'fixture', args: [], env: {} })
  }
  const host = createComputerToolHost({ home: f.home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true,
    inventory: async () => [], driver: () => ({ windows: async () => [], stop: async () => {}, close: async () => {} }),
    overlay: () => ({ show: async () => {}, close: async () => {} }), provisioning })
  t.after(() => host.close())
  await host.permissions.setEnabled(true)
  assert.equal(starts, 1)
  provisioning.state = 'failed'
  await host.permissions.setEnabled(true)
  assert.equal(starts, 2, 're-enabling a failed switch must restart provisioning')
})

test('a second host cannot miss a revoke followed by a regrant between polls', async t => {
  const f = await fixture(t)
  const writer = f.make().permissions
  await writer.setEnabled(true)
  await writer.setAppEnabled(original.path, true)
  const reader = f.make().permissions
  assert.equal(reader.isAppEnabled(original.path), true)
  const first = reader.revision
  await writer.setAppEnabled(original.path, false)
  await writer.setAppEnabled(original.path, true)
  assert.equal(reader.isAppEnabled(original.path), true)
  assert.notEqual(reader.revision, first)
})

test('offline app grants require a verified catalog path and home never scans installed apps', async t => {
  let scans = 0
  const f = await fixture(t, async () => {
    scans++
    return [{ name: '编辑器', id: 'fixture', path: original.path },
      { name: 'Terminal', id: 'bad', path: 'C:\\Windows\\System32\\cmd.exe' }]
  })
  f.setWindows([])
  const { permissions } = f.make()
  await permissions.setEnabled(true)
  assert.deepEqual((await permissions.list('granted')).applications, [])
  assert.equal(scans, 0)
  await permissions.setAppEnabled(original.path, true)
  assert.equal(f.make().permissions.isAppEnabled(original.path), true)
  await assert.rejects(permissions.setAppEnabled('C:\\Elsewhere\\Fixture.exe', true))
  await assert.rejects(permissions.setAppEnabled('C:\\Windows\\System32\\cmd.exe', true))
  f.setWindows([original, { ...original, hwnd: '43' }])
  const apps = (await permissions.list()).applications
  assert.equal(apps.length, 1)
  assert.equal(apps[0].name, '编辑器')
  assert.equal(apps[0].running, true)
})

test('manual local registration checks the executable and invalidates a replaced file', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const host = f.make()
  await host.permissions.setEnabled(true)
  const file = join(f.home, 'portable.exe')
  await assert.rejects(host.permissions.addLocalApp(file))
  await writeFile(file, 'fixture-only')
  await host.permissions.addLocalApp(file)
  assert.equal(host.permissions.isAppEnabled(file), true)
  await writeFile(file, 'different fixture')
  assert.equal(host.permissions.isAppEnabled(file), false)
  await host.permissions.setAppEnabled(file, false)
})

test('manual registration accepts Windows short paths and rejects symbolic links', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const file = join(f.home, 'portable.exe')
  await writeFile(file, 'fixture-only')
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command',
    '[Console]::Write((New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:BX_ALIAS_ROOT).ShortPath)'],
  { env: { ...process.env, BX_ALIAS_ROOT: f.home } })
  const host = f.make()
  await host.permissions.setEnabled(true)
  const alias = join(stdout.trim(), 'portable.exe')
  await host.permissions.addLocalApp(alias)
  assert.equal(host.permissions.isAppEnabled(alias), true)
  const { symlink } = await import('node:fs/promises')
  const linked = join(f.home, 'linked')
  await symlink(f.home, linked, 'junction')
  await assert.rejects(host.permissions.addLocalApp(join(linked, 'portable.exe')))
})
