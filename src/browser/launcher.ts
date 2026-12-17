import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join, resolve, dirname, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ensurePrivateDirectory } from '../storage/private-file.js'
import { terminateProcessTree } from '../exec/process-tree.js'
import { CdpConnection } from './cdp.js'
import { BrowserError } from './errors.js'
import type { BrowserConfig } from './config.js'

function executable(configured: string | null) {
  const candidates = configured
    ? [configured]
    : process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
          .filter((dir): dir is string => Boolean(dir))
          .flatMap((dir) => [
            join(dir, 'Google/Chrome/Application/chrome.exe'),
            join(dir, 'Microsoft/Edge/Application/msedge.exe')
          ])
      : [
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/google-chrome',
          '/usr/bin/microsoft-edge',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
        ]
  const path = candidates.find(existsSync)
  if (!path)
    throw new BrowserError(
      'BROWSER_BROWSER_NOT_FOUND',
      'Install Chrome/Edge or set BUDINGX_BROWSER_EXECUTABLE'
    )
  return path
}

export async function launchBrowser(directory: string, config: BrowserConfig, signal: AbortSignal) {
  const binary = executable(config.executablePath)
  const profile = resolve(directory, 'profile')
  if (dirname(profile) !== resolve(directory) || basename(profile) !== 'profile' || existsSync(profile)) {
    throw new BrowserError('BROWSER_CDP_FAILED', 'Expected a new isolated browser profile')
  }
  ensurePrivateDirectory(profile)
  // Edge can relaunch itself without the Windows compatibility layer, leaving
  // us with an exited child before CDP is ready and no process to reap.
  const windowsEdge = process.platform === 'win32' && basename(binary).toLowerCase() === 'msedge.exe'
  const child = spawn(
    binary,
    [
      ...(config.headless ? ['--headless=new'] : []),
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + profile,
      '--window-size=' + config.viewport.width + ',' + config.viewport.height,
      '--no-first-run',
      '--no-default-browser-check',
      ...(windowsEdge ? ['--edge-skip-compat-layer-relaunch'] : []),
      // The controlled window can be occluded by the user's terminal.
      ...(!config.headless ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] : []),
      '--disable-background-networking',
      '--disable-sync',
      '--disable-extensions',
      '--disable-component-update',
      'about:blank'
    ],
    { windowsHide: config.headless, detached: process.platform !== 'win32', stdio: 'ignore' }
  )
  let failed = false
  const ended = new Promise<void>((done) => {
    child.once('error', () => {
      failed = true
      done()
    })
    child.once('exit', () => done())
  })
  let cdp: CdpConnection | undefined
  let closing: Promise<void> | undefined
  function close() {
    return (closing ??= (async () => {
      if (child.exitCode === null && child.signalCode === null && !failed) {
        terminateProcessTree(child)
        await ended
      }
      cdp?.close()
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
    })())
  }
  try {
    const deadline = Date.now() + config.navigationTimeoutMs
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      if (failed || child.exitCode !== null || child.signalCode !== null)
        throw new BrowserError('BROWSER_CDP_FAILED', 'Browser exited during startup')
      const marker = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')
      const match = /^(\d+)\r?\n(\/devtools\/browser\/[a-zA-Z0-9-]+)\s*$/.exec(marker)
      if (match && +match[1] <= 65535) {
        cdp = await CdpConnection.connect('ws://127.0.0.1:' + match[1] + match[2], config.actionTimeoutMs)
        const version = await cdp.send('Browser.getVersion')
        await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' })
        return { cdp, close, version: String(version.product), pid: child.pid, debugPort: Number(match[1]) }
      }
      await delay(40, undefined, { signal })
    }
    throw new BrowserError('BROWSER_START_TIMEOUT', 'Isolated browser startup timed out')
  } catch (error) {
    await close()
    throw error
  }
}
