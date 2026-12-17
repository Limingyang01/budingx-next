import { randomUUID } from 'node:crypto'
import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { createPrivateFileExclusive } from '../storage/private-file.js'
import { loadBrowserConfig } from './config.js'
import { BrowserError } from './errors.js'
import { availability, deliver, systemDownloads } from './delivery.js'
import type { DownloadReceipt } from './native-download.js'

type File = Pick<NonNullable<DownloadReceipt['artifact']>, 'path' | 'bytes' | 'sha256'>
type Input = Record<string, unknown>

export function budget(value: unknown, fallback = 60000) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 300000)
    throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'Download timeout must be 1 to 300000 ms')
  return value
}

export function outcome(download: DownloadReceipt) {
  const ok = download.state === 'completed' && (!download.availability || download.availability === 'available')
  return {
    ok,
    verification: ok ? 'verified' : download.state === 'pending' ? 'pending' : 'failed',
    download, artifact: ok ? download.artifact : undefined,
    ...(download.state === 'pending' ? { pending: true, next: { action: 'waitDownload', downloadId: download.id } } : {}),
    ...(ok && download.persistent && download.artifact ? {
      nextAction: 'report_saved_file',
      message: '已校验并保存至 ' + download.artifact.path +
        '。Chrome 的临时下载项可能显示已删除，正式文件已保留。直接报告此路径或继续用户要求的交付，无需再查询下载状态。'
    } : {})
  }
}

export async function waitFor<T>(promise: Promise<T>, ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  let timer: NodeJS.Timeout | undefined
  let abort!: () => void
  try {
    return await Promise.race([promise, new Promise<undefined>((resolve, reject) => {
      abort = () => reject(new BrowserError('BROWSER_CANCELLED', 'Wait cancelled'))
      signal.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => resolve(undefined), ms)
    })])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export class Downloads {
  recent: DownloadReceipt[] = []
  active?: { task: DownloadReceipt; done: Promise<unknown>; stop: AbortController; origin: string; expect: boolean }
  uncertain = new Set<string>()
  private retries = new Map<string, (verify: () => void) => Promise<DownloadReceipt>>()
  constructor(private home?: string, private directory?: string) {}

  // No replay on resume. Recover only the requested publication in this owner's
  // private, retention-limited run directories, never a path supplied by the caller.
  private async restore(id: string) {
    const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
    if (!this.directory || !uuid.test(id)) return
    const owner = dirname(this.directory)
    const config = loadBrowserConfig(this.home)
    if (!config.downloads.enabled) return
    const runs = await readdir(owner, { withFileTypes: true }).catch(() => [])
    for (const run of runs) {
      if (!run.isDirectory() || !uuid.test(run.name)) continue
      const path = join(owner, run.name, 'published-' + id + '.json')
      try {
        const info = await lstat(path)
        if (!info.isFile() || info.size > 16384 || info.nlink !== 1 ||
            Date.now() - info.mtimeMs > config.artifacts.retentionDays * 86400000) continue
        const row: DownloadReceipt = JSON.parse(await readFile(path, 'utf8'))
        const file = row.artifact
        if (row.id !== id || row.state !== 'completed' || row.persistent !== true || !file ||
            !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > config.downloads.maxBytes ||
            !/^[a-f0-9]{64}$/.test(file.sha256)) continue
        const root = config.downloads.deliveryRoot ?? await systemDownloads(this.home)
        if (relative(join(root, 'BudingX'), dirname(file.path)) || basename(file.path).startsWith('.')) continue
        this.remember({ ...row, restored: true })
        return
      } catch { /* An absent or incomplete receipt is not a verified download. */ }
    }
  }

  remember(receipt: DownloadReceipt) {
    this.recent = [receipt, ...this.recent.filter(row => row.id !== receipt.id)]
    if (this.recent.length > 20) this.retries.delete(this.recent.pop()!.id)
    return receipt
  }

  async publish(task: DownloadReceipt, file: File, verify: () => void, record: (artifact: object) => string, retryGuard = verify) {
    const save = async (check: () => void): Promise<DownloadReceipt> => {
      let published: File
      try {
        const root = loadBrowserConfig(this.home).downloads.deliveryRoot
        published = await deliver(file, root ?? await systemDownloads(this.home), () => {
          check()
          const current = loadBrowserConfig(this.home).downloads
          if (!current.enabled || current.deliveryRoot !== root || file.bytes > current.maxBytes)
            throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Download configuration changed')
        }, root !== null)
      } catch {
        check()
        this.retries.set(task.id, current => save(() => {
          current()
          retryGuard()
        }))
        return { ...task, state: 'failed', recoverable: true, code: 'BROWSER_DELIVERY_FAILED',
          message: 'Restore Downloads access and use retryDelivery with this downloadId. Do not export again.' }
      }
      const artifact = { artifactId: randomUUID(), ...published, downloadId: task.id }
      const receipt: DownloadReceipt = { ...task, persistent: true, state: 'completed' }
      try {
        receipt.artifact = { ...artifact, at: record(artifact) }
      } catch {
        // The validated inode already belongs to the user. Never delete it on manifest failure.
        receipt.artifact = { ...artifact, at: new Date().toISOString() }
        receipt.code = 'BROWSER_RECEIPT_WRITE_FAILED'
      }
      if (this.directory) {
        try {
          createPrivateFileExclusive(join(this.directory, 'published-' + task.id + '.json'), JSON.stringify(receipt))
        } catch { receipt.code = 'BROWSER_RECEIPT_WRITE_FAILED' }
      }
      await rm(file.path, { force: true }).catch(() => {})
      return receipt
    }
    return save(verify)
  }

  async query(action: string, input: Input, signal: AbortSignal, verify: () => void) {
    const describe = async (row: DownloadReceipt) => row.artifact
      ? { ...row, availability: await availability(row.artifact) } : row
    if (action === 'downloads') {
      const downloads = []
      for (const row of this.recent) {
        signal.throwIfAborted()
        if (!input.pageId || row.pageId === input.pageId) downloads.push(await describe(row))
      }
      return { ok: true, downloads }
    }
    const id = String(input.downloadId ?? '')
    if (action === 'downloadStatus' && !this.recent.some(row => row.id === id)) {
      await this.restore(id)
      signal.throwIfAborted()
      verify()
    }
    const find = () => {
      const row = this.recent.find(item => item.id === id && (!input.pageId || item.pageId === input.pageId))
      if (!row) throw new BrowserError('BROWSER_UNKNOWN_DOWNLOAD', 'Choose a downloadId from downloads')
      return row
    }
    find()
    if (action === 'waitDownload' && this.active?.task.id === id)
      await waitFor(this.active.done, budget(input.timeout, 10000), signal)
    if (action === 'retryDelivery') {
      const retry = this.retries.get(id)
      if (!retry) throw new BrowserError('BROWSER_DOWNLOAD_RETRY_BLOCKED', 'No verified file pending delivery')
      verify()
      this.retries.delete(id)
      this.remember(await retry(verify))
    }
    return outcome(await describe(find()))
  }
}
