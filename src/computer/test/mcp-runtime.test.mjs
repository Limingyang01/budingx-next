import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { ensureWindowsMcpRuntime } from '../../tui/dist/computer/mcp-runtime.js'

async function fixture(t, overrides = {}) {
  const home = await mkdtemp(join(tmpdir(), 'budingx mcp runtime '))
  t.after(() => rm(home, { recursive: true, force: true }))
  const archive = Buffer.from('fixture release archive')
  const digest = createHash('sha256').update(archive).digest('hex')
  const downloads = []
  const calls = []
  const options = {
    platform: 'win32', arch: 'x64',
    environment: { SystemRoot: 'C:\\Windows', OPENAI_API_KEY: 'secret', UV_INDEX_URL: 'https://private.invalid', PYTHONPATH: 'global' },
    download: async (url) => {
      downloads.push(url)
      return url.endsWith('.sha256') ? Buffer.from(digest + '  uv-x86_64-pc-windows-msvc.zip\n') : archive
    },
    execute: async (command, args, invocation) => {
      calls.push({ command, args, ...invocation })
      if (invocation.env.BUDINGX_RUNTIME_PROXY_DISCOVERY) return { stdout: '{}', stderr: '' }
      if (invocation.env.BUDINGX_UV_DESTINATION) {
        await mkdir(invocation.env.BUDINGX_UV_DESTINATION, { recursive: true })
        await writeFile(join(invocation.env.BUDINGX_UV_DESTINATION, 'uv.exe'), 'fixture uv')
      }
      if (args.includes('venv')) {
        const python = join(args.at(-1), 'Scripts', 'python.exe')
        await mkdir(dirname(python), { recursive: true })
        await writeFile(python, 'fixture Python 3.14')
      }
      return { stdout: '0.9.1\n', stderr: '' }
    },
    ...overrides
  }
  return { home, options, downloads, calls, archive }
}

test('managed runtime installs pinned upstream with private paths and hidden children, then reuses it offline', async (t) => {
  const f = await fixture(t)
  const runtime = await ensureWindowsMcpRuntime(f.home, f.options)
  assert.ok(runtime.command.startsWith(join(f.home, '.budingx', 'computer', 'runtime')))
  assert.ok(runtime.command.endsWith(join('Scripts', 'python.exe')))
  assert.deepEqual(runtime.args, ['-I', '-m', 'windows_mcp', 'serve', '--transport', 'stdio'])
  assert.deepEqual(f.downloads.sort(), [
    'https://github.com/astral-sh/uv/releases/download/0.9.18/uv-x86_64-pc-windows-msvc.zip',
    'https://github.com/astral-sh/uv/releases/download/0.9.18/uv-x86_64-pc-windows-msvc.zip.sha256'
  ])
  assert.ok(f.calls.every((call) => call.windowsHide === true && call.cwd.startsWith(join(f.home, '.budingx'))))
  const uvCalls = f.calls.filter((call) => call.command.endsWith('uv.exe'))
  assert.ok(uvCalls.length >= 3)
  assert.ok(uvCalls.every((call) => !call.args.includes('--managed-python')), 'uv 0.9.18 rejects --managed-python together with UV_PYTHON_PREFERENCE')
  const install = uvCalls.find((call) => call.args.includes('windows-mcp==0.9.1'))
  assert.ok(install)
  assert.ok(install.args.includes('--only-binary'))
  assert.ok(install.args.includes('--no-config'))
  const python = uvCalls.find((call) => call.args.includes('python') && call.args.includes('install'))
  assert.ok(python.args.includes('3.14.2'))
  assert.ok(python.args.includes('--no-bin'))
  assert.ok(python.args.includes('--no-registry'))
  assert.equal(runtime.env.UV_NO_CONFIG, '1')
  assert.equal(runtime.env.UV_PYTHON_PREFERENCE, 'only-managed')
  assert.equal(runtime.env.ANONYMIZED_TELEMETRY, 'false')
  assert.ok(runtime.env.USERPROFILE.startsWith(join(f.home, '.budingx', 'computer', 'runtime')))
  assert.equal(runtime.env.OPENAI_API_KEY, undefined)
  assert.equal(runtime.env.UV_INDEX_URL, undefined)
  assert.equal(runtime.env.PYTHONPATH, undefined)
  assert.ok(f.calls.every((call) => call.env.OPENAI_API_KEY === undefined))
  const downloaded = f.downloads.length
  assert.deepEqual(await ensureWindowsMcpRuntime(f.home, { ...f.options, download: async () => { throw new Error('offline') } }), runtime)
  assert.equal(f.downloads.length, downloaded)
  await access(runtime.command)
})

test('checksum failure never executes downloaded code or publishes a partial runtime and permits retry', async (t) => {
  const f = await fixture(t)
  const bad = { ...f.options, download: async (url) => url.endsWith('.sha256') ? Buffer.from('0'.repeat(64)) : f.archive }
  await assert.rejects(ensureWindowsMcpRuntime(f.home, bad), /SHA256/)
  assert.ok(f.calls.every((call) => call.env.BUDINGX_RUNTIME_PROXY_DISCOVERY))
  const contents = await readdir(join(f.home, '.budingx', 'computer', 'runtime'))
  assert.ok(contents.every((name) => !name.startsWith('.install-') && name !== 'install.lock'))
  const result = await ensureWindowsMcpRuntime(f.home, f.options)
  await access(result.command)
})

test('concurrent requests serialize installation and see only a completed runtime', async (t) => {
  const f = await fixture(t)
  let release
  let reached
  const gate = new Promise((resolve) => { release = resolve })
  const installing = new Promise((resolve) => { reached = resolve })
  const execute = f.options.execute
  f.options.execute = async (...args) => {
    if (args[1].includes('windows-mcp==0.9.1')) {
      reached()
      await gate
    }
    return execute(...args)
  }
  const first = ensureWindowsMcpRuntime(f.home, f.options)
  await Promise.race([
    installing,
    first.then(() => assert.fail('runtime was returned before the pinned package was installed'))
  ])
  const second = ensureWindowsMcpRuntime(f.home, f.options)
  release()
  assert.deepEqual(await first, await second)
  assert.equal(f.downloads.length, 2)
  assert.equal(f.calls.filter((call) => call.args.includes('windows-mcp==0.9.1')).length, 1)
})

test('upstream install failure stays explicit and does not fall back to a global executable', async (t) => {
  const f = await fixture(t)
  const execute = f.options.execute
  f.options.execute = async (...args) => {
    if (args[1].includes('windows-mcp==0.9.1')) throw new Error('fixture dependency unavailable')
    return execute(...args)
  }
  await assert.rejects(ensureWindowsMcpRuntime(f.home, f.options), /Windows-MCP.*fixture dependency unavailable/)
  assert.ok(f.calls.every((call) => call.command !== 'uv' && call.command !== 'python'))
  const contents = await readdir(join(f.home, '.budingx', 'computer', 'runtime'))
  assert.ok(!contents.some((name) => name.startsWith('windows-mcp-') || name.startsWith('.install-') || name === 'install.lock'))
})

test('unsupported platforms fail before making directories, downloads or child processes', async (t) => {
  const f = await fixture(t)
  await assert.rejects(ensureWindowsMcpRuntime(f.home, { ...f.options, platform: 'linux' }), /Windows/)
  assert.deepEqual(await readdir(f.home), [])
  assert.equal(f.downloads.length, 0)
  assert.equal(f.calls.length, 0)
})

test('cancelled downloads cannot start an installer after they resolve late', async (t) => {
  const f = await fixture(t)
  const controller = new AbortController()
  let release
  let reached
  const gate = new Promise((resolve) => { release = resolve })
  const downloading = new Promise((resolve) => { reached = resolve })
  const get = f.options.download
  const pending = ensureWindowsMcpRuntime(f.home, {
    ...f.options, signal: controller.signal,
    download: async (url) => { reached(); await gate; return get(url) }
  })
  await downloading
  controller.abort(new Error('fixture cancelled'))
  release()
  await assert.rejects(pending, /fixture cancelled/)
  assert.ok(f.calls.every((call) => call.env.BUDINGX_RUNTIME_PROXY_DISCOVERY))
  assert.ok(!(await readdir(join(f.home, '.budingx', 'computer', 'runtime'))).includes('install.lock'))
})

test('waiting for another install is abortable without removing the other owner lock', async (t) => {
  const f = await fixture(t)
  const controller = new AbortController()
  const lock = join(f.home, '.budingx', 'computer', 'runtime', 'install.lock')
  await mkdir(lock, { recursive: true })
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid }))
  const pending = ensureWindowsMcpRuntime(f.home, { ...f.options, signal: controller.signal })
  controller.abort(new Error('fixture lock wait cancelled'))
  await assert.rejects(pending, /fixture lock wait cancelled/)
  await access(lock)
  assert.equal(f.downloads.length, 0)
  assert.equal(f.calls.length, 0)
})

test('unavailable GitHub release uses only the pinned official PyPI wheel and rejects corrupt bytes', async (t) => {
  const f = await fixture(t)
  const urls = []
  await assert.rejects(ensureWindowsMcpRuntime(f.home, {
    ...f.options,
    download: async (url) => {
      urls.push(url)
      if (url.startsWith('https://github.com/')) throw new Error('fixture GitHub unavailable')
      return Buffer.from('corrupt wheel')
    }
  }), /SHA256/)
  assert.ok(urls.includes('https://files.pythonhosted.org/packages/11/0b/50e13ebc1eedb36d88524b7740f78351be33213073e3faf81ac8925d0c6e/uv-0.9.18-py3-none-win_amd64.whl'))
  assert.ok(f.calls.every((call) => call.env.BUDINGX_RUNTIME_PROXY_DISCOVERY))
})

test('an interrupted owner lock fails clearly without racing another installer to delete the lock', async (t) => {
  const f = await fixture(t)
  const lock = join(f.home, '.budingx', 'computer', 'runtime', 'install.lock')
  await mkdir(lock, { recursive: true })
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: 2147483647 }))
  await assert.rejects(ensureWindowsMcpRuntime(f.home, f.options), /安装锁.*中断/)
  await access(lock)
  assert.equal(f.downloads.length, 0)
  assert.equal(f.calls.length, 0)
})

test('private installer keeps explicit network proxies and verifies TLS through the native trust store', async (t) => {
  const f = await fixture(t, {
    environment: { SystemRoot: 'C:\\Windows', HTTPS_PROXY: 'http://fixture-network.invalid:3128', OPENAI_API_KEY: 'secret' }
  })
  const runtime = await ensureWindowsMcpRuntime(f.home, f.options)
  assert.equal(runtime.env.HTTPS_PROXY, 'http://fixture-network.invalid:3128')
  assert.equal(runtime.env.UV_NATIVE_TLS, 'true')
  assert.equal(runtime.env.UV_KEYRING_PROVIDER, 'disabled')
  assert.equal(runtime.env.OPENAI_API_KEY, undefined)
})

test('default Windows bootstrap downloads through native PowerShell without Node fetch or TLS overrides', async (t) => {
  const f = await fixture(t)
  t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected Node fetch bypassing Windows networking') })
  const execute = f.options.execute
  const nativeRequests = []
  const runtime = await ensureWindowsMcpRuntime(f.home, {
    ...f.options, download: undefined,
    execute: async (command, args, invocation) => {
      const url = invocation.env.BUDINGX_RUNTIME_DOWNLOAD_URL
      if (url) {
        nativeRequests.push({ command, args, ...invocation })
        await writeFile(invocation.env.BUDINGX_RUNTIME_DOWNLOAD_PATH, await f.options.download(url))
        return { stdout: '', stderr: '' }
      }
      return execute(command, args, invocation)
    }
  })
  assert.equal(nativeRequests.length, 2)
  assert.ok(nativeRequests.every((call) => call.command.endsWith('powershell.exe') && call.windowsHide === true))
  assert.ok(nativeRequests.every((call) => call.args.some((arg) => arg.includes('Invoke-WebRequest'))))
  assert.ok(nativeRequests.every((call) => call.args.every((arg) => !/SkipCertificateCheck|ServerCertificateValidationCallback|SecurityProtocol/.test(arg))))
  await access(runtime.command)
})

test('offline runtime reuse recreates private temporary and configuration directories before returning', async (t) => {
  const f = await fixture(t)
  const runtime = await ensureWindowsMcpRuntime(f.home, f.options)
  for (const key of ['TEMP', 'APPDATA', 'USERPROFILE', 'UV_CACHE_DIR']) await rm(runtime.env[key], { recursive: true, force: true })
  const reused = await ensureWindowsMcpRuntime(f.home, { ...f.options, download: async () => { throw new Error('offline') } })
  for (const key of ['TEMP', 'APPDATA', 'USERPROFILE', 'UV_CACHE_DIR']) await access(reused.env[key])
})

test('structured phase events cover every install step monotonically and skip proxy when configured', async (t) => {
  const f = await fixture(t)
  const phases = []
  await ensureWindowsMcpRuntime(f.home, { ...f.options, onPhase: (phase) => phases.push(phase) })
  const ids = ['proxy', 'uv-download', 'uv-extract', 'python-install', 'venv', 'mcp-install', 'verify']
  assert.deepEqual(phases.map((phase) => phase.id + ':' + phase.status),
    ids.flatMap((id) => [id + ':running', id + ':done']))
  assert.ok(phases.every((phase, offset) => phase.index === Math.floor(offset / 2) + 1 && phase.total === ids.length))
  assert.ok(phases.every((phase) => typeof phase.label === 'string' && phase.label.length > 0))
  const configured = await fixture(t, {
    environment: { SystemRoot: 'C:\\\\Windows', HTTPS_PROXY: 'http://fixture-network.invalid:3128' }
  })
  const skipped = []
  await ensureWindowsMcpRuntime(configured.home, { ...configured.options, onPhase: (phase) => skipped.push(phase) })
  assert.deepEqual(skipped[0], { id: 'proxy', index: 1, total: ids.length, label: skipped[0].label, status: 'done' })
  assert.ok(!skipped.some((phase) => phase.id === 'proxy' && phase.status === 'running'))
})

test('installed fast path emits no phase events and mid-install failure stops the phase sequence', async (t) => {
  const f = await fixture(t)
  await ensureWindowsMcpRuntime(f.home, f.options)
  const reused = []
  await ensureWindowsMcpRuntime(f.home, { ...f.options, onPhase: (phase) => reused.push(phase) })
  assert.deepEqual(reused, [])
  const broken = await fixture(t, {
    execute: async (command, args, invocation) => {
      if (args.includes('windows-mcp==0.9.1')) throw new Error('fixture pip failure')
      return f.options.execute(command, args, invocation)
    }
  })
  const partial = []
  await assert.rejects(ensureWindowsMcpRuntime(broken.home, { ...broken.options, onPhase: (phase) => partial.push(phase) }),
    /fixture pip failure/)
  assert.ok(partial.some((phase) => phase.id === 'mcp-install' && phase.status === 'running'))
  assert.ok(!partial.some((phase) => phase.id === 'verify'))
  assert.ok(!partial.some((phase) => phase.id === 'mcp-install' && phase.status === 'done'))
})
