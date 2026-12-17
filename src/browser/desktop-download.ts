import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AttachmentTarget, ToolContext } from '../core/tools.js'
import { availability } from './delivery.js'
import { BrowserError } from './errors.js'
import { checkContent, checkName } from './transfers.js'
import { excelMime, validateWorkbook } from './xlsx.js'

type Receipt = Parameters<NonNullable<ToolContext['downloadReceipt']>>[0]
type File = { path: string; bytes: number; sha256: string }
type Watch = {
  directory: string
  signal: AbortSignal
  allowed: () => boolean
  confirm: (name: string, bytes: number) => Promise<boolean>
  limit: number
  timeout: number
}

// An unmanaged browser supplies no CDP provenance. Never infer it from mtime.
export async function observeDownload(options: Watch, perform: () => Promise<unknown>) {
  const { directory, signal, allowed, limit } = options
  const id = randomUUID()
  const source = 'desktop' as const
  const check = () => {
    signal.throwIfAborted()
    if (!allowed()) throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Download access revoked')
  }
  check()
  if (relative(directory, await realpath(directory)) || !(await lstat(directory)).isDirectory())
    throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Cannot verify system Downloads folder')
  const baseline = new Set(await readdir(directory))
  check()
  const result = await perform()
  // After dispatch, a monitoring failure must not cause a second click.
  const unknown = (code: string) => ({ result, download: { id, source, state: 'unconfirmed' as const,
    code, message: '已派发，文件归属未确认。请核对下载结果，不要重复点击或发送。' } })
  const deadline = Date.now() + options.timeout
  const candidates = async () => (await readdir(directory, { withFileTypes: true })).filter(entry =>
    !baseline.has(entry.name) && entry.isFile() && !entry.name.startsWith('.') &&
    !/\.(?:crdownload|part|tmp|download)$/i.test(entry.name))
  try {
    let previous = ''
    while (Date.now() < deadline) {
      await delay(250, undefined, { signal })
      check()
      const list = await candidates()
      if (list.length > 1) return unknown('BROWSER_DOWNLOAD_AMBIGUOUS')
      if (!list.length) { previous = ''; continue }
      const name = list[0]!.name
      if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)) return unknown('BROWSER_DOWNLOAD_DENIED')
      const path = join(directory, name)
      const mime = checkName(name, 'DOWNLOAD')
      const stat = await lstat(path)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || relative(path, await realpath(path)))
        return unknown('BROWSER_DOWNLOAD_DENIED')
      const signature = JSON.stringify([name, stat.dev, stat.ino, stat.size, stat.mtimeMs])
      if (!stat.size || previous !== signature) { previous = signature; continue }
      if (!await options.confirm(name, stat.size)) return unknown('BROWSER_DOWNLOAD_UNCONFIRMED')
      check()
      if ((await candidates()).length !== 1) return unknown('BROWSER_DOWNLOAD_AMBIGUOUS')
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const current = await handle.stat()
        if (current.ino !== stat.ino || current.dev !== stat.dev || current.size !== stat.size ||
            current.mtimeMs !== stat.mtimeMs || current.nlink !== 1) return unknown('BROWSER_DOWNLOAD_CHANGED')
        const data = Buffer.alloc(stat.size)
        let offset = 0
        while (offset < data.length) {
          check()
          const read = await handle.read(data, offset, data.length - offset, offset)
          if (!read.bytesRead) return unknown('BROWSER_DOWNLOAD_CHANGED')
          offset += read.bytesRead
        }
        if (mime === excelMime) await validateWorkbook(data, signal)
        else checkContent(data, mime, 'DOWNLOAD')
        const artifact = { artifactId: randomUUID(), path, bytes: data.length,
          sha256: createHash('sha256').update(data).digest('hex'), at: new Date().toISOString() }
        if (await availability(artifact) !== 'available') return unknown('BROWSER_DOWNLOAD_CHANGED')
        check()
        return { result, download: { id, source, state: 'completed' as const, persistent: true, artifact } }
      } finally { await handle.close() }
    }
    return unknown('BROWSER_DOWNLOAD_TIMEOUT')
  } catch {
    signal.throwIfAborted()
    return unknown('BROWSER_DOWNLOAD_UNCONFIRMED')
  }
}

export function createAttachmentGuard(strict = false) {
  let current: File | undefined
  let selected: File | undefined
  let dialog: AttachmentTarget | undefined
  let observed: AttachmentTarget | undefined
  let sent = false
  const wechat = (w: AttachmentTarget) => /^(?:wechat|weixin|微信|com.tencent.xinwechat)(?:\.exe|\.app)?$/i.test(w.app)
  const reject = () => {
    throw new BrowserError('BROWSER_ATTACHMENT_UNVERIFIED', '附件与本次已校验的下载不一致或已变化。请核对下载回执和附件，不要发送。')
  }
  return {
    observe(target: AttachmentTarget, visual: boolean) {
      observed = visual && wechat(target) ? target : undefined
    },
    record(receipt: Receipt) {
      const file = receipt.artifact
      current = receipt.state === 'completed' && file?.path && file.sha256
        ? { path: file.path, bytes: file.bytes, sha256: file.sha256 } : undefined
    },
    async verify(action: string, input: unknown, target?: AttachmentTarget, confirmation?: unknown) {
      const args = input as { value?: unknown; text?: unknown }
      const text = action === 'set_value' ? args.value : action === 'type_text' ? args.text : undefined
      if (typeof text === 'string' && isAbsolute(text) && (strict || current)) {
        if (!current || current.path !== text) return reject()
        if (strict && target && wechat(target)) {
          if (sent || (!target.ownerHwnd && !/^(选择文件|打开|open|choose file|选择要发送的文件)$/i.test(target.title))) return reject()
          dialog = target
          observed = undefined
        }
        selected = current
      }
      if (selected && (selected.sha256 !== current?.sha256 || await availability(selected) !== 'available')) return reject()
      if (!strict || !target || !wechat(target)) return
      if (!current || sent) return reject()
      const keys = (input as {keys?: string[]}).keys ?? []
      if ((input as {thenKeys?: unknown}).thenKeys || keys.some(k => /^(?:v|insert)$/i.test(k))) return reject()
      if (dialog && target.hwnd === dialog.hwnd && target.pid === dialog.pid &&
          target.processStartedAt === dialog.processStartedAt) return
      if (!dialog) {
        if (confirmation || (action === 'keypress' && keys.some(k => /^(enter|return)$/i.test(k)))) return reject()
        return
      }
      // In the parent chat, only one explicitly verified send may follow the picker.
      // Reserve it before native dispatch. Unknown outcomes cannot be replayed.
      const proof = confirmation as {recipient?: string; fileName?: string; bytes?: number} | undefined
      if (!selected || !observed || observed.hwnd !== target.hwnd || observed.pid !== target.pid ||
          observed.processStartedAt !== target.processStartedAt || target.pid !== dialog.pid ||
          target.processStartedAt !== dialog.processStartedAt || (dialog.ownerHwnd && dialog.ownerHwnd !== target.hwnd) ||
          proof?.fileName !== basename(selected.path) || proof.bytes !== selected.bytes ||
          !['文件传输助手', 'File Transfer'].includes(proof.recipient ?? '') ||
          !(action === 'click' || action === 'invoke' || (action === 'keypress' && keys.length === 1 && /^(enter|return)$/i.test(keys[0]!))))
        return reject()
      sent = true
      observed = undefined
    }
  }
}
