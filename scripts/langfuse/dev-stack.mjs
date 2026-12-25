import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

const root = fileURLToPath(new URL('../../', import.meta.url))
const execute = promisify(execFile)

async function healthy(url) {
  try {
    const response = await fetch(new URL('/api/public/health', url), {
      redirect: 'error', signal: AbortSignal.timeout(1500)
    })
    return response.ok && (await response.json()).status === 'OK'
  } catch { return false }
}

export async function ensureLocalStack(url, {
  managed, platform = process.platform, check = healthy, run = execute
}) {
  if (await check(url)) return true
  if (!managed || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) return false
  const options = { cwd: root, windowsHide: true, timeout: 60_000 }
  try {
    if (platform === 'win32') {
      await run('powershell.exe', ['-NoProfile', '-File', 'scripts/langfuse/control.ps1', '-Action', 'start'], options)
    } else {
      if (platform === 'darwin') {
        // Non-login shells may omit user-local and Homebrew executables.
        options.env = { ...process.env, PATH: [process.env.PATH, join(homedir(), '.local', 'bin'),
          '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':') }
        try { await run('docker', ['info'], { ...options, timeout: 5000 }) }
        catch (error) {
          if (error.code === 'ENOENT') return false
          await run('colima', ['start'], options)
        }
      }
      await run('docker', ['compose', '-p', 'budingx-langfuse', '--env-file', '.runtime/langfuse/local.env',
        '-f', 'ops/langfuse/compose.yaml', 'up', '-d'], options)
    }
  } catch { return false }
  const deadline = Date.now() + 30_000
  do {
    if (await check(url)) return true
    await delay(1000)
  } while (Date.now() < deadline)
  return false
}
