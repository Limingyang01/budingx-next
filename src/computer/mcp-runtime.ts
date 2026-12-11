// Private, lazy Windows-MCP provisioning. Importing this module never starts a
// process or network request; the host calls ensure only on explicit enablement.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export type WindowsMcpRuntime = { command: string; args: string[]; env: Record<string, string> }
export type ProvisionPhase = { id: string; index: number; total: number; label: string; status: 'running' | 'done' }
// 0.13.3：固定阶段表，供面板进度条与回合准备态使用；条件跳过的阶段补 done 保证单调。
export const RUNTIME_PHASES: readonly { id: string; label: string }[] = [
  { id: 'proxy', label: '读取系统网络路由' },
  { id: 'uv-download', label: '下载官方 uv' },
  { id: 'uv-extract', label: '解压已校验 uv' },
  { id: 'python-install', label: '安装受管 Python 3.14.2' },
  { id: 'venv', label: '创建私有 venv' },
  { id: 'mcp-install', label: '安装 Windows-MCP 0.9.1' },
  { id: 'verify', label: '校验 Python 与 Windows-MCP 版本' }
]
export type RuntimeInvocation = {
  cwd: string; env: Record<string, string>; windowsHide: true; signal?: AbortSignal
  phase?: string; onProgress?: (text: string) => void
}
export type WindowsMcpRuntimeOptions = {
  platform?: NodeJS.Platform
  arch?: string
  environment?: NodeJS.ProcessEnv
  signal?: AbortSignal
  onProgress?: (text: string) => void
  onPhase?: (phase: ProvisionPhase) => void
  download?: (url: string, signal?: AbortSignal) => Promise<Uint8Array>
  execute?: (command: string, args: string[], options: RuntimeInvocation) => Promise<{ stdout: string; stderr: string }>
}

const UV_VERSION = '0.9.18'
const PYTHON_VERSION = '3.14.2'
const MCP_VERSION = '0.9.1'
const RELEASE = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}`
// Official PyPI metadata for uv==0.9.18. Wheels are extracted as ZIP archives;
// no pip bootstrap or package setup code is executed.
const UV_WHEELS = {
  x64: {
    name: 'uv-0.9.18-py3-none-win_amd64.whl',
    url: 'https://files.pythonhosted.org/packages/11/0b/50e13ebc1eedb36d88524b7740f78351be33213073e3faf81ac8925d0c6e/uv-0.9.18-py3-none-win_amd64.whl',
    sha256: 'c82b0e2e36b33e2146fba5f0ae6906b9679b3b5fe6a712e5d624e45e441e58e9'
  },
  arm64: {
    name: 'uv-0.9.18-py3-none-win_arm64.whl',
    url: 'https://files.pythonhosted.org/packages/8c/d4/0bf338d863a3d9e5545e268d77a8e6afdd75d26bffc939603042f2e739f9/uv-0.9.18-py3-none-win_arm64.whl',
    sha256: '4c4ce0ed080440bbda2377488575d426867f94f5922323af6d4728a1cd4d091d'
  }
} as const
const VERIFY_PACKAGE = `import sys, importlib.metadata as m; assert sys.version_info[:3] == (3, 14, 2), sys.version; assert m.version('windows-mcp') == '${MCP_VERSION}'; print(m.version('windows-mcp'))`

function isolatedEnvironment(root: string, parent: NodeJS.ProcessEnv): Record<string, string> {
  const systemRoot = parent.SystemRoot ?? parent.SYSTEMROOT ?? parent.WINDIR
  if (!systemRoot) throw new Error('Windows-MCP 安装失败：缺少 Windows SystemRoot')
  const env: Record<string, string> = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    COMSPEC: join(systemRoot, 'System32', 'cmd.exe'),
    PATH: [join(systemRoot, 'System32'), systemRoot].join(';'),
    USERPROFILE: join(root, 'profile'), HOME: join(root, 'profile'),
    APPDATA: join(root, 'config'), LOCALAPPDATA: join(root, 'local'),
    XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'), XDG_DATA_HOME: join(root, 'data'),
    TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'),
    UV_NO_CONFIG: '1', UV_NO_MODIFY_PATH: '1', UV_NO_PROGRESS: '1', UV_NATIVE_TLS: 'true', UV_HTTP_TIMEOUT: '120', UV_KEYRING_PROVIDER: 'disabled',
    UV_PYTHON_PREFERENCE: 'only-managed', UV_PYTHON_INSTALL_REGISTRY: '0', UV_PYTHON_INSTALL_BIN: '0',
    UV_PYTHON_INSTALL_DIR: join(root, 'python'), UV_PYTHON_BIN_DIR: join(root, 'bin'),
    UV_CACHE_DIR: join(root, 'cache'), UV_TOOL_DIR: join(root, 'tools'), UV_TOOL_BIN_DIR: join(root, 'bin'),
    PIP_CONFIG_FILE: 'NUL', PIP_DISABLE_PIP_VERSION_CHECK: '1',
    PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1',
    ANONYMIZED_TELEMETRY: 'false', WINDOWS_MCP_ANONYMIZED_TELEMETRY: 'false',
    DO_NOT_TRACK: '1', POSTHOG_DISABLED: 'true'
  }
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) {
    if (parent[key]) env[key] = parent[key]!
  }
  return env
}

function safeOutput(text: string): string {
  return text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
}

async function download(url: string, stage: string, invocation: RuntimeInvocation,
  run: (command: string, args: string[], invocation: RuntimeInvocation) => Promise<{ stdout: string; stderr: string }>
): Promise<Uint8Array> {
  const path = join(stage, `.download-${randomUUID()}`)
  await run(join(invocation.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri $env:BUDINGX_RUNTIME_DOWNLOAD_URL -OutFile $env:BUDINGX_RUNTIME_DOWNLOAD_PATH -TimeoutSec 300"
  ], { ...invocation, phase: '下载官方 uv 归档', env: { ...invocation.env, BUDINGX_RUNTIME_DOWNLOAD_URL: url, BUDINGX_RUNTIME_DOWNLOAD_PATH: path } })
  const data = await readFile(path)
  await rm(path)
  if (data.byteLength > 100 * 1024 * 1024) throw new Error('官方运行时下载超过大小限制')
  return data
}

async function execute(command: string, args: string[], options: RuntimeInvocation): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolveResult, reject) => {
    const { phase, onProgress, ...spawnOptions } = options
    const child = spawn(command, args, { ...spawnOptions, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let failure: Error | undefined
    const timeout = setTimeout(() => {
      failure = new Error(`${phase ?? '运行时安装'}阶段超时（300 秒）`)
      child.kill()
    }, 300000)
    child.stdout.on('data', (chunk) => { stdout = (stdout + String(chunk)).slice(-65536) })
    child.stderr.on('data', (chunk) => {
      const text = safeOutput(String(chunk))
      stderr = (stderr + text).slice(-65536)
      onProgress?.(`[${phase ?? '运行时安装'}] ${text.trim()}`)
    })
    // On abort Node emits error before close. Wait for close so the finally
    // cleanup never races an installer still holding Windows executable files.
    child.once('error', (error) => { failure = error })
    child.once('close', (code) => {
      clearTimeout(timeout)
      if (failure) reject(failure)
      else if (code !== 0) reject(new Error(`运行时安装进程退出（${code}）：${stderr.trim() || stdout.trim()}`))
      else resolveResult({ stdout, stderr })
    })
  })
}

/** Never auto-delete a stale lock: competing stale-lock reclaimers can steal a newly acquired lock. */
async function lockInstallation(root: string, signal?: AbortSignal): Promise<() => Promise<void>> {
  const lock = join(root, 'install.lock')
  const owner = join(lock, 'owner.json')
  const started = Date.now()
  while (true) {
    signal?.throwIfAborted()
    try {
      await mkdir(lock)
      try {
        await writeFile(owner, JSON.stringify({ pid: process.pid }))
      } catch (error) {
        await rm(lock, { recursive: true, force: true })
        throw error
      }
      return () => rm(lock, { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    let prior: { pid?: number } | undefined
    try { prior = JSON.parse(await readFile(owner, 'utf8')) } catch { /* Owner may still be publishing. */ }
    if (Number.isSafeInteger(prior?.pid) && prior!.pid! > 0) {
      let exited = false
      try { process.kill(prior!.pid!, 0) } catch (error) {
        exited = (error as NodeJS.ErrnoException).code === 'ESRCH'
      }
      if (exited) throw new Error(`Windows-MCP 安装锁属于已中断的进程；确认没有安装进行后移走该锁再重试：${lock}`)
    } else {
      const info = await stat(lock).catch(() => undefined)
      if (info && Date.now() - info.mtimeMs > 60000) {
        throw new Error(`Windows-MCP 安装锁记录不完整；确认没有安装进行后移走该锁再重试：${lock}`)
      }
    }
    if (Date.now() - started >= 600000) throw new Error('Windows-MCP 安装正被其他进程占用，请等待该安装结束后重试')
    await delay(100, undefined, { signal })
  }
}

export async function ensureWindowsMcpRuntime(home: string, options: WindowsMcpRuntimeOptions = {}): Promise<WindowsMcpRuntime> {
  options.signal?.throwIfAborted()
  const requestedSignal = options.signal
  options = { ...options, signal: AbortSignal.any([AbortSignal.timeout(600000), ...(requestedSignal ? [requestedSignal] : [])]) }
  if ((options.platform ?? process.platform) !== 'win32') throw new Error('Windows-MCP 仅支持 Windows 10/11')
  const arch = options.arch ?? process.arch
  const target = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : undefined
  if (!target) throw new Error(`Windows-MCP 不支持当前 Windows 架构：${arch}`)
  const root = resolve(home, '.budingx', 'computer', 'runtime')
  const env = isolatedEnvironment(root, options.environment ?? process.env)
  await mkdir(root, { recursive: true })
  const unlock = await lockInstallation(root, options.signal)
  let stage: string | undefined
  try {
    options.signal?.throwIfAborted()
    for (const dir of ['profile', 'config', 'local', 'data', 'tmp', 'cache', 'python', 'bin', 'tools']) {
      await mkdir(join(root, dir), { recursive: true })
    }
    const installed = join(root, `windows-mcp-${MCP_VERSION}-uv-${UV_VERSION}-${arch}`)
    const command = join(installed, 'venv', 'Scripts', 'python.exe')
    const result = { command, args: ['-I', '-m', 'windows_mcp', 'serve', '--transport', 'stdio'], env }
    try {
      const manifest = JSON.parse(await readFile(join(installed, 'ready.json'), 'utf8'))
      if (manifest.uv !== UV_VERSION || manifest.python !== PYTHON_VERSION || manifest.windowsMcp !== MCP_VERSION) {
        throw new Error('受管运行时版本记录不匹配')
      }
      await access(command)
      options.signal?.throwIfAborted()
      return result
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    // Never overwrite an unknown or damaged installation. A completed install
    // is published by a single rename only after metadata verification.
    try {
      await access(installed)
      throw new Error(`受管运行时目录不完整，请移走后重试：${installed}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    stage = join(root, `.install-${randomUUID()}`)
    await mkdir(stage)
    const run = async (command: string, args: string[], invocation: RuntimeInvocation) => {
      options.signal?.throwIfAborted()
      const phaseSignal = AbortSignal.any([options.signal!, AbortSignal.timeout(300000)])
      options.onProgress?.(`[${invocation.phase ?? '运行时安装'}] 开始`)
      const value = await (options.execute ?? execute)(command, args, { ...invocation, signal: phaseSignal, onProgress: options.onProgress })
      options.signal?.throwIfAborted()
      phaseSignal.throwIfAborted()
      options.onProgress?.(`[${invocation.phase ?? '运行时安装'}] 完成`)
      return value
    }
    const installEnv = { ...env }
    const invocation: RuntimeInvocation = { cwd: root, env: installEnv, windowsHide: true, signal: options.signal }
    const phase = (id: string, status: 'running' | 'done') => {
      const index = RUNTIME_PHASES.findIndex(item => item.id === id)
      options.onPhase?.({ id, index: index + 1, total: RUNTIME_PHASES.length, label: RUNTIME_PHASES[index].label, status })
    }
    const step = async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
      phase(id, 'running')
      const value = await fn()
      phase(id, 'done')
      return value
    }
    if (!Object.keys(installEnv).some((key) => /^(https?|all)_proxy$/i.test(key))) {
      await step('proxy', async () => {
        const network = await run(join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          "$ErrorActionPreference = 'Stop'; $result = @{}; $proxy = [System.Net.WebRequest]::DefaultWebProxy; foreach ($scheme in @('http', 'https')) { $uri = [Uri]($scheme + '://pypi.org/'); if ($proxy -and -not $proxy.IsBypassed($uri)) { $p = $proxy.GetProxy($uri); $result[$scheme] = ([UriBuilder]::new($p.Scheme, $p.Host, $p.Port)).Uri.AbsoluteUri } }; $result | ConvertTo-Json -Compress"
        ], { ...invocation, phase: '读取 Windows 系统网络路由', env: { ...installEnv, BUDINGX_RUNTIME_PROXY_DISCOVERY: '1' } })
        const proxies = JSON.parse(network.stdout.trim() || '{}') as { http?: string; https?: string }
        if (proxies.http) installEnv.HTTP_PROXY = proxies.http
        if (proxies.https) installEnv.HTTPS_PROXY = proxies.https
        options.onProgress?.(`[网络] Windows 系统代理${proxies.http || proxies.https ? '已启用' : '未启用'}（不记录地址）`)
      })
    } else {
      phase('proxy', 'done')
    }
    let archiveName = `uv-${target}-pc-windows-msvc.zip`
    let uvRelative = 'uv.exe'
    const get = async (url: string, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      const bytes = options.download ? await options.download(url, signal) : await download(url, stage!, invocation, run)
      signal?.throwIfAborted()
      return bytes
    }
    const downloaded = await step('uv-download', async () => {
      try {
        const [bytes, checksum] = await Promise.all([
          get(`${RELEASE}/${archiveName}`, options.signal), get(`${RELEASE}/${archiveName}.sha256`, options.signal)
        ])
        return { archive: bytes, expected: Buffer.from(checksum).toString('utf8').trim().split(/\s+/)[0] }
      } catch (error) {
        options.signal?.throwIfAborted()
        const wheel = UV_WHEELS[arch as keyof typeof UV_WHEELS]
        archiveName = wheel.name
        uvRelative = join(`uv-${UV_VERSION}.data`, 'scripts', 'uv.exe')
        try {
          return { archive: await get(wheel.url, options.signal), expected: wheel.sha256 }
        } catch (backupError) {
          throw new Error(`官方 uv 下载失败（GitHub: ${error instanceof Error ? error.message : String(error)}；PyPI: ${backupError instanceof Error ? backupError.message : String(backupError)}）`)
        }
      }
    })
    const archive = downloaded.archive
    const expected = downloaded.expected
    options.signal?.throwIfAborted()
    const actual = createHash('sha256').update(archive).digest('hex')
    if (!/^[a-fA-F0-9]{64}$/.test(expected) || actual !== expected.toLowerCase()) {
      throw new Error('官方 uv 压缩包 SHA256 校验失败，未执行下载内容')
    }
    const archivePath = join(stage, archiveName)
    await writeFile(archivePath, archive)
    const uvDir = join(stage, 'uv')
    await step('uv-extract', () => run(join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:BUDINGX_UV_ARCHIVE, $env:BUDINGX_UV_DESTINATION)"
    ], { ...invocation, phase: '解压已校验 uv', env: { ...installEnv, BUDINGX_UV_ARCHIVE: archivePath, BUDINGX_UV_DESTINATION: uvDir } }))
    const uv = join(uvDir, uvRelative)
    await access(uv)
    await step('python-install', () => run(uv, ['--no-config', 'python', 'install', PYTHON_VERSION, '--no-bin', '--no-registry'], { ...invocation, phase: '安装受管 Python 3.14.2' }))
    const venv = join(stage, 'venv')
    await step('venv', () => run(uv, ['--no-config', 'venv', '--python', PYTHON_VERSION, '--relocatable', venv], { ...invocation, phase: '创建私有 venv' }))
    const stagedPython = join(venv, 'Scripts', 'python.exe')
    await step('mcp-install', () => run(uv, [
      '--no-config', 'pip', 'install', '--python', stagedPython,
      '--index-url', 'https://pypi.org/simple', '--only-binary', ':all:', `windows-mcp==${MCP_VERSION}`
    ], { ...invocation, phase: '安装 Windows-MCP 0.9.1' }))
    await step('verify', () => run(stagedPython, ['-I', '-c', VERIFY_PACKAGE], { ...invocation, phase: '校验 Python 与 Windows-MCP 版本' }))
    await rm(archivePath)
    await writeFile(join(stage, 'ready.json'), JSON.stringify({ uv: UV_VERSION, python: PYTHON_VERSION, windowsMcp: MCP_VERSION, uvSha256: actual }))
    options.signal?.throwIfAborted()
    await rename(stage, installed)
    stage = undefined
    return result
  } catch (error) {
    if (requestedSignal?.aborted) throw requestedSignal.reason
    if (options.signal?.aborted) throw new Error('Windows-MCP 受管运行时安装超过总预算（10 分钟）', { cause: error })
    throw new Error(`Windows-MCP 受管运行时准备失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
  } finally {
    try {
      if (stage) await rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } finally {
      await unlock()
    }
  }
}
