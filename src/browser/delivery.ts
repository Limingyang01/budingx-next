import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BrowserError } from './errors.js'

const run = promisify(execFile)
export async function systemDownloads(home?: string): Promise<string> {
  if (home && home !== homedir()) return join(home, 'Downloads')
  const options = { windowsHide: true, timeout: 3000, encoding: 'utf8' as const }
  let path: string
  if (process.platform === 'win32') {
    const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Shell.Application).NameSpace("shell:Downloads").Self.Path'
    path = (await run(shell, ['-NoProfile', '-NonInteractive', '-Command', script], options)).stdout.trim()
  } else if (process.platform === 'darwin') {
    path = (await run('/usr/bin/osascript', ['-e', 'POSIX path of (path to downloads folder)'], options)).stdout.trim()
  } else {
    try {
      path = (await run('/usr/bin/xdg-user-dir', ['DOWNLOAD'], options)).stdout.trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      path = join(homedir(), 'Downloads')
    }
  }
  if (!isAbsolute(path) || !relative(homedir(), path)) throw Error('Downloads directory unavailable')
  return path
}

type FileSummary = { path: string; sha256: string; bytes: number }

export async function verifiedDirectory(path: string): Promise<string | undefined> {
  const directory = await lstat(path, { bigint: true })
  if (!directory.isDirectory() || directory.isSymbolicLink()) return
  const physical = await realpath(path)
  if (!relative(path, physical)) return physical
  if (process.platform !== 'win32') return
  let current = dirname(resolve(path))
  while (dirname(current) !== current) {
    const parent = await lstat(current)
    if (!parent.isDirectory() || parent.isSymbolicLink()) return
    current = dirname(current)
  }
  const resolved = await lstat(physical, { bigint: true })
  if (resolved.isDirectory() && resolved.dev === directory.dev && resolved.ino === directory.ino) return physical
}

async function checkDirectory(path: string) {
  if (!await verifiedDirectory(path)) throw Error('Unsafe directory')
}

async function readVerified(file: FileSummary) {
  const info = await lstat(file.path)
  if (!info.isFile() || info.size !== file.bytes || info.nlink !== 1) throw Error('File changed')
  const input = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await input.stat()
    if (stat.dev !== info.dev || stat.ino !== info.ino) throw Error('File changed')
    const data = await input.readFile()
    if (data.length !== file.bytes || createHash('sha256').update(data).digest('hex') !== file.sha256)
      throw Error('File changed')
    return data
  } finally { await input.close() }
}

export async function availability(file: FileSummary) {
  try {
    await checkDirectory(dirname(file.path))
    await readVerified(file)
    return 'available'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'changed'
  }
}

// The target directory is selected by the host, never by the page or model.
export async function deliver(file: FileSummary, root: string, verify: () => void, configured = false) {
  const directory = join(root, 'BudingX')
  const temp = join(directory, '.' + randomUUID() + '.partial')
  let owned = false
  try {
    verify()
    if (!configured) await mkdir(root, { recursive: true, mode: 0o700 })
    await checkDirectory(root)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await checkDirectory(directory)
    const data = await readVerified(file)
    const output = await open(temp, 'wx', 0o600)
    owned = true
    try {
      await output.writeFile(data)
      await output.sync()
    } finally { await output.close() }
    await readVerified({ ...file, path: temp })
    const ext = extname(file.path)
    const stem = basename(file.path, ext)
    for (let i = 0; i < 10000; i++) {
      const path = join(directory, stem + (i ? ' (' + i + ')' : '') + ext)
      await checkDirectory(directory)
      verify()
      try {
        await link(temp, path)
        return { ...file, path }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    throw Error()
  } catch {
    verify()
    throw new BrowserError('BROWSER_DELIVERY_FAILED', 'Cannot publish verified file. Restore the Downloads folder and retry delivery without another click.')
  } finally {
    if (owned) await checkDirectory(directory).then(() => unlink(temp)).catch(() => {})
  }
}
