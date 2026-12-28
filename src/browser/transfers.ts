import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { link, lstat, mkdir, open, readFile, rm, stat, type FileHandle } from 'node:fs/promises'
import { basename, extname, join, win32 } from 'node:path'
import { ensurePrivateDirectory } from '../storage/private-file.js'
import { BrowserError } from './errors.js'
import { excelMime, validateWorkbook } from './xlsx.js'

const extensions: Record<string, string> = {
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf'
}

type Transfer = 'UPLOAD' | 'DOWNLOAD'

function reject(kind: Transfer, detail: string): never {
  throw new BrowserError('BROWSER_' + kind + '_DENIED', detail)
}
function tooLarge(kind: Transfer): never {
  throw new BrowserError('BROWSER_' + kind + '_TOO_LARGE', 'File exceeds transfer size limit')
}

export function checkName(name: string, kind: Transfer, mime?: string | null): string {
  const extension = extname(name).toLowerCase()
  const expected = kind === 'DOWNLOAD' && extension === '.xlsx' ? excelMime : extensions[extension]
  const reported = mime?.split(';')[0]?.trim().toLowerCase()
  if (!expected || (reported && reported !== 'application/octet-stream' && reported !== expected)) {
    reject(kind, 'Unsupported or mismatched file type')
  }
  return expected
}

export function checkContent(file: Buffer, mime: string, kind: Transfer): void {
  if (mime === 'image/png' && file.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return
  if (mime === 'image/jpeg' && file.subarray(0, 3).toString('hex') === 'ffd8ff') return
  if (mime === 'application/pdf' && file.subarray(0, 5).toString() === '%PDF-') return
  if ((mime.startsWith('text/') || mime === 'application/json') && !file.includes(0)) {
    try {
      const value = new TextDecoder('utf-8', { fatal: true }).decode(file)
      if (/^\s*(?:<!doctype\s+html|<html\b|<script\b|#!|MZ)/i.test(value))
        reject(kind, 'Active content is not supported')
      if (mime === 'application/json') JSON.parse(value)
      return
    } catch {
      reject(kind, 'Content does not match the declared text format')
    }
  }
  reject(kind, 'File signature does not match its extension')
}

function safeFilename(url: URL, disposition: string | null): string {
  let supplied =
    disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1] ??
    disposition?.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ??
    disposition?.match(/filename\s*=\s*([^;\s]+)/i)?.[1] ??
    url.pathname.split('/').pop() ??
    ''
  try {
    supplied = decodeURIComponent(supplied)
  } catch {
    reject('DOWNLOAD', 'Invalid filename encoding')
  }
  return cleanFilename(supplied)
}

function cleanFilename(supplied: string): string {
  const name = win32
    .basename(supplied)
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/[. ]+$/g, '')
  if (
    !name ||
    name.length > 180 ||
    name.startsWith('.') ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
  ) {
    reject('DOWNLOAD', 'Unsafe download name')
  }
  return name
}

async function writeLimited(
  target: FileHandle,
  source: AsyncIterable<Uint8Array>,
  limit: number,
  kind: Transfer,
  signal: AbortSignal
) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of source) {
    signal.throwIfAborted()
    if (chunk.length > limit - bytes) tooLarge(kind)
    await target.writeFile(chunk)
    hash.update(chunk)
    bytes += chunk.length
  }
  signal.throwIfAborted()
  return { bytes, sha256: hash.digest('hex') }
}

async function publishDownload(temp: string, dir: string, name: string) {
  const suffix = extname(name)
  const stem = basename(name, suffix)
  for (let i = 0; ; i++) {
    const target = join(dir, i ? stem + '-' + i + suffix : name)
    try {
      await link(temp, target)
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export async function downloadResource(options: {
  url: string
  origin: string
  directory: string
  limit: number
  signal: AbortSignal
  checkUrl: (value: string) => URL
  beforeDispatch?: () => void
}) {
  let url = options.checkUrl(options.url)
  const dir = ensurePrivateDirectory(options.directory)
  for (let hops = 0; hops <= 10; hops++) {
    if (url.origin !== options.origin) reject('DOWNLOAD', 'Download requires the approved page origin')
    options.signal.throwIfAborted()
    options.beforeDispatch?.()
    const response = await fetch(url, { redirect: 'manual', signal: options.signal, credentials: 'omit' })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      const location = response.headers.get('location')
      if (!location) reject('DOWNLOAD', 'Redirect is missing its target')
      url = options.checkUrl(new URL(location, url).href)
      continue
    }
    const temp = join(dir, '.partial-' + randomUUID())
    let handle: FileHandle | undefined
    try {
      if (response.status === 401 || response.status === 403)
        throw new BrowserError('BROWSER_DOWNLOAD_AUTH_REQUIRED',
          'HTTP ' + response.status + ': direct downloads omit browser cookies. For an authorized same-origin export use useSession=true once. Never extract credentials.')
      if (!response.ok || !response.body)
        throw new BrowserError('BROWSER_DOWNLOAD_FAILED', 'HTTP ' + response.status)
      if (Number(response.headers.get('content-length')) > options.limit) tooLarge('DOWNLOAD')
      const name = safeFilename(url, response.headers.get('content-disposition'))
      const mime = checkName(name, 'DOWNLOAD', response.headers.get('content-type'))
      handle = await open(temp, 'wx', 0o600)
      const summary = await writeLimited(handle, response.body, options.limit, 'DOWNLOAD', options.signal)
      await handle.close()
      handle = undefined
      const bytes = await readFile(temp)
      if (mime === excelMime) await validateWorkbook(bytes, options.signal)
      else checkContent(bytes, mime, 'DOWNLOAD')
      options.signal.throwIfAborted()
      options.beforeDispatch?.()
      const path = await publishDownload(temp, dir, name)
      return { path, ...summary }
    } finally {
      await response.body?.cancel().catch(() => {})
      await handle?.close()
      await rm(temp, { force: true })
    }
  }
  reject('DOWNLOAD', 'Too many redirects')
}

export async function importNativeDownload(options: {
  source: string; suggestedName: string; directory: string; signal: AbortSignal
  limit: number; expected: number; verify: () => void
}) {
  // Chrome already decoded the suggested filename, including literal percent signs.
  const name = cleanFilename(options.suggestedName)
  const mime = checkName(name, 'DOWNLOAD')
  const dir = ensurePrivateDirectory(options.directory)
  const temp = join(dir, '.partial-' + randomUUID())
  const info = await lstat(options.source)
  if (!info.isFile() || info.size !== options.expected) reject('DOWNLOAD', 'Incomplete browser download')
  if (info.size > options.limit) tooLarge('DOWNLOAD')
  const output = await open(temp, 'wx', 0o600)
  try {
    const source = createReadStream(options.source, { signal: options.signal })
    const summary = await writeLimited(output, source, options.limit, 'DOWNLOAD', options.signal)
    await output.close()
    if (summary.bytes !== info.size) reject('DOWNLOAD', 'Download size changed')
    const bytes = await readFile(temp)
    if (mime === excelMime) await validateWorkbook(bytes, options.signal)
    else checkContent(bytes, mime, 'DOWNLOAD')
    options.signal.throwIfAborted()
    options.verify()
    return { path: await publishDownload(temp, dir, name), ...summary }
  } finally {
    await output.close()
    await rm(temp, { force: true })
  }
}

export async function stageUpload(options: {
  inputPath: string
  profile: string
  limit: number
  signal: AbortSignal
  validate: (value: string) => string | Promise<string>
}) {
  const checked = await options.validate(options.inputPath)
  const before = await lstat(checked)
  if (!before.isFile()) reject('UPLOAD', 'A regular workspace file is required')
  if (before.size > options.limit) tooLarge('UPLOAD')
  const name = basename(checked)
  const mime = checkName(name, 'UPLOAD')
  const folder = join(ensurePrivateDirectory(join(options.profile, 'upload-staging')), randomUUID())
  await mkdir(folder, { mode: 0o700 })
  const snapshot = join(folder, name)
  try {
    const input = await open(checked, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const after = await stat(await options.validate(options.inputPath))
      const actual = await input.stat()
      if (
        !actual.isFile() ||
        after.dev !== actual.dev ||
        after.ino !== actual.ino ||
        before.dev !== actual.dev ||
        before.ino !== actual.ino
      )
        reject('UPLOAD', 'Workspace file changed during validation')
      const output = await open(snapshot, 'wx', 0o600)
      try {
        const stream = createReadStream(checked, { fd: input.fd, autoClose: false, signal: options.signal })
        const summary = await writeLimited(output, stream, options.limit, 'UPLOAD', options.signal)
        checkContent(await readFile(snapshot), mime, 'UPLOAD')
        return { snapshot, folder, name, ...summary }
      } finally {
        await output.close()
      }
    } finally {
      await input.close()
    }
  } catch (error) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}
