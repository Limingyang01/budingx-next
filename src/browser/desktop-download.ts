import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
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

const wechat = (w: AttachmentTarget) => /^(?:wechat|weixin|微信|com\.tencent\.xinwechat)(?:\.exe|\.app)?$/i.test(w.app)
const sameProcess = (a: AttachmentTarget, b: AttachmentTarget) =>
  a.pid === b.pid && a.processStartedAt === b.processStartedAt
const sameWindow = (a: AttachmentTarget | undefined, b: AttachmentTarget) =>
  !!a && sameProcess(a, b) && a.hwnd === b.hwnd && a.windowRole === b.windowRole && a.filePicker === b.filePicker

function isPicker(target: AttachmentTarget) {
  // On macOS a sheet can share the parent's window ID. Require native evidence;
  // never infer a file panel from the title of a chat or another modal.
  if (target.windowRole || target.filePicker !== undefined) return target.filePicker === true
  return !!target.ownerHwnd || /^(选择文件|打开|open|choose file|选择要发送的文件)$/i.test(target.title)
}

export function createAttachmentGuard(strict = false, home = homedir()) {
  let localRecipient: string | undefined
  let current: File | undefined
  let selected: File | undefined
  let observed: AttachmentTarget | undefined
  let chat: AttachmentTarget | undefined
  let picker: AttachmentTarget | undefined
  let parent: string | undefined
  let attempted = false
  let navigationSheet: AttachmentTarget | undefined
  let selecting = false
  let stage = strict ? 'waiting_file' : 'inactive'
  let blocked = ''
  let rollback: (() => void) | undefined
  function reject(reason: string, message: string): never {
    blocked = reason
    throw new BrowserError('BROWSER_ATTACHMENT_UNVERIFIED', message)
  }
  function attachedSheet(target: AttachmentTarget) {
    return !!chat && target.windowRole === 'sheet' && sameProcess(chat, target) &&
      (target.ownerHwnd ? target.ownerHwnd === chat.hwnd : target.hwnd === chat.hwnd)
  }
  function trackPicker(target: AttachmentTarget) {
    if (localRecipient && chat && !picker && target.hwnd !== chat.hwnd && target.ownerHwnd !== chat.hwnd &&
        (!navigationSheet || (target.hwnd !== navigationSheet.hwnd && target.ownerHwnd !== navigationSheet.hwnd))) return false
    if (picker && !sameProcess(picker, target)) return false
    if (picker && target.hwnd !== picker.hwnd && target.ownerHwnd !== picker.hwnd &&
        picker.ownerHwnd !== target.hwnd && target.ownerHwnd !== parent && target.hwnd !== parent) return false
    if (!picker && chat && !sameProcess(chat, target)) return false
    parent ??= (localRecipient && chat?.hwnd) || target.ownerHwnd || chat?.hwnd || (target.windowRole === 'sheet' ? target.hwnd : undefined)
    if (target.windowRole && !parent) return false
    picker = target
    return true
  }
  return {
    async prepareLocal(fileName: string, recipient: string, target: AttachmentTarget, stem?: string) {
      if (strict || current || selected || attempted || !wechat(target) || target.windowRole !== 'window' ||
          !target.foreground || target.filePicker || target.focusedSearch || target.ownerHwnd ||
          !recipient || !fileName || basename(fileName) !== fileName || /^[.]/.test(fileName) ||
          /[\\/:\p{Cc}\p{Cf}]/u.test(fileName)) return reject('invalid_local_file','请先核对桌面文件与收件人。')
      const directory = join(home, 'Desktop')
      if (!(await lstat(directory)).isDirectory() || relative(directory,await realpath(directory)))
        return reject('invalid_local_file','无法确认桌面目录。')
      if (stem) {
        const matches = (await readdir(directory)).filter(entry =>
          entry === stem || basename(entry, extname(entry)) === stem)
        if (matches.length > 1)
          return reject('invalid_local_file', '桌面有多个同名文件，无法唯一确定扩展名。停止选择，核对任务指定的完整文件名。')
        if (!matches.length || (fileName !== stem && fileName !== matches[0]))
          return reject('invalid_local_file', '桌面未找到匹配的文件。核对 fileName，勿猜测扩展名。')
        fileName = matches[0]
        if (/[\\/:\p{Cc}\p{Cf}]/u.test(fileName)) return reject('invalid_local_file', '文件名包含无效字符。')
      }
      const path = join(directory, fileName)
      const stat = await lstat(path)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024)
        return reject('invalid_local_file','仅支持桌面目录下不超过 64 MiB 的普通文件。')
      const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const opened = await source.stat()
        if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size)
          return reject('file_changed','文件已变化，停止操作。')
        const file = { path, bytes: stat.size, sha256: createHash('sha256').update(await source.readFile()).digest('hex') }
        if (await availability(file) !== 'available') return reject('file_changed','文件已变化，停止操作。')
        current = file
      } finally { await source.close() }
      strict = true
      localRecipient = recipient
      chat = target
      stage = 'file_ready'
      blocked = ''
      return { path, bytes: current.bytes }
    },
    diagnostics: () => ({ attachmentStage: stage, attachmentFileReady: !!current, ...(blocked ? { attachmentBlockedReason: blocked } : {}) }),
    selectionCompleted() {
      if (!selecting || !current) return reject('no_receipt', '缺少本次选择凭据。')
      selected = current
      selecting = false
      observed = undefined
      rollback = undefined
      stage = 'path_entered'
    },
    notDispatched() {
      rollback?.()
      rollback = undefined
    },
    observe(target: AttachmentTarget, visual: boolean) {
      blocked = ''
      observed = visual && wechat(target) ? target : undefined
      if (attempted && localRecipient && observed && sameWindow(chat, target) && chat?.title === target.title) stage = 'send_recheck'
      if (!strict || attempted || !wechat(target)) return
      if (selecting) return '文件选择结果未知。用 computer_screenshot 核对界面，禁止重新选择或发送。'
      if (localRecipient && !isPicker(target) && !sameWindow(chat,target)) {
        if (selected || !attachedSheet(target)) return
        if (navigationSheet) return '仍未识别到文件面板。用 Computer list_windows 核对弹窗归属，再用 observe 指定窗口。不要重复按键、输入路径或发送。'
        return visual ? '同一会话出现附属弹窗。若确为文件选择面板，单独按 Cmd+Shift+G，再截图确认路径框。' :
          '请先截图核对弹窗，尚不能输入路径。'
      }
      if (isPicker(target)) {
        if (!trackPicker(target)) return
        stage = selected ? 'path_entered' : 'picker'
        if (localRecipient && !selected) return navigationSheet
          ? '请确认路径框，然后输入已核验的完整路径。不要重复按 Cmd+Shift+G。'
          : '已识别文件面板。直接调用 Computer {"action":"select_attachment"} 选择已核验文件，不要点击文件列表。若工具明确未派发，可单独按 Cmd+Shift+G，重新观察后输入完整路径。'
      } else if (selected) {
        stage = 'verify_attachment'
        if (localRecipient && sameWindow(chat, target) && !target.focusedSearch) {
          if (!visual) return '请用 computer_screenshot 重新核对原聊天中的收件人和待发附件，再决定是否发送。'
          return '核对当前聊天标题、待发附件名和大小。确认一致后，在同一次发送调用传 attachmentConfirmation（recipient、fileName 和准备回执的整数 bytes）。' +
            '当前快照有明确的发送按钮 elementId 时用 computer_invoke 默认动作，否则按本图用 computer_click 单击发送按钮。发送后截图核对新气泡，结果未知不得重发。'
        }
      } else if (!target.windowRole || target.windowRole === 'window') {
        if (!localRecipient) chat = target
        if (localRecipient && current) stage = 'file_ready'
        navigationSheet = undefined
        picker = undefined
        parent = undefined
        if (target.focusedSearch) stage = 'search'
      }
    },
    record(receipt: Receipt) {
      if (localRecipient) return
      const file = receipt.artifact
      current = receipt.state === 'completed' && file?.path && file.sha256
        ? { path: file.path, bytes: file.bytes, sha256: file.sha256 } : undefined
      if (strict && !selected && !attempted) stage = current ? 'file_ready' : 'waiting_file'
    },
    async verify(action: string, input: unknown, target?: AttachmentTarget, confirmation?: unknown, verifyRecipient?: (contact: string) => Promise<boolean>) {
      rollback = undefined
      blocked = ''
      const args = input as { value?: unknown; text?: unknown; keys?: string[]; thenKeys?: unknown; button?: unknown; action?: unknown }
      const text = action === 'set_value' ? args.value : action === 'type_text' ? args.text : undefined
      const sending = strict && target && wechat(target)
      const keys = (args.keys ?? []).map(k => k.trim().toLowerCase())
      const goToFolder = action === 'keypress' && keys.length === 3 &&
        keys.map(k => k === 'command' ? 'cmd' : k).sort().join('+') === 'cmd+g+shift'
      if (action === 'select_attachment') {
        if (!localRecipient || !current || !chat || !target || !sending || selected || selecting || attempted || navigationSheet ||
            !target.filePicker || !target.foreground || target.onScreen === false || !sameProcess(chat,target) ||
            !sameWindow(observed,target) || observed?.title !== target.title || observed.ownerHwnd !== target.ownerHwnd ||
            !trackPicker(target)) return reject('wrong_picker','先准备附件并重新截图确认原聊天的文件面板。已尝试选择时不能重放。')
        if (await availability(current) !== 'available') return reject('file_changed','文件已变化，停止选择。')
        selecting = true
        stage = 'selecting_file'
        rollback = () => { selecting = false; stage = 'picker' }
        return { attachmentNavigation: true, selectionPath: current.path }
      }
      if (localRecipient && !sending && text !== current?.path) return
      if (selecting) return reject('selection_unknown','上次文件选择尚未确认，用 computer_screenshot 核对。禁止重试或发送。')
      // A new AXSheet can precede recognition of NSOpenPanel. Authorize one
      // navigation chord, never a path, confirmation, click or arbitrary key.
      if (localRecipient && current && sending && !attempted && !selected &&
          !isPicker(target) && attachedSheet(target)) {
        if (!navigationSheet && goToFolder && !args.thenKeys && !confirmation && target.foreground && target.onScreen !== false &&
            sameWindow(observed, target) && observed?.title === target.title && observed.ownerHwnd === target.ownerHwnd) {
          if (await availability(current) !== 'available') return reject('file_changed', '文件已变化，请重新核对。')
          navigationSheet = target
          stage = 'awaiting_picker'
          rollback = () => { navigationSheet = undefined; stage = 'file_ready' }
          return { attachmentNavigation: true }
        }
        return reject('picker_unconfirmed', navigationSheet
          ? '已尝试前往文件夹。用 Computer list_windows 核对新弹窗，再用 observe 指定窗口，不要重复按键或输入路径。'
          : '当前弹窗未确认为文件面板。请先截图核对，若确为打开面板，仅单独按 Cmd+Shift+G，再观察路径框。')
      }
      if (localRecipient && (!chat || !target || !sending || !sameProcess(chat,target) ||
          (!isPicker(target) && !sameWindow(chat,target))))
        return reject('wrong_chat','请返回本轮核对过的收件人窗口。')
      if (sending && attempted)
        reject('already_attempted', '已尝试发送，请观察聊天记录核对结果，禁止重复发送。')
      if (localRecipient && typeof text === 'string' && (selected || text !== current?.path))
        return reject('file_mismatch', '只能在文件选择面板输入一次已核验的完整路径。')
      if (typeof text === 'string' && isAbsolute(text) && (strict || current)) {
        if (!current || current.path !== text || await availability(current) !== 'available')
          return reject('file_mismatch', '路径与本次文件回执不一致或文件已变化，请核对正式文件。')
        if (sending && (!isPicker(target) || !trackPicker(target)))
          return reject('not_picker', '请先打开并观察文件选择面板，勿把附件路径输入聊天框。')
        const previous = selected
        selected = current
        observed = undefined
        stage = 'path_entered'
        rollback = () => { selected = previous; stage = previous ? 'path_entered' : 'picker' }
        return
      }
      if (selected && (selected.sha256 !== current?.sha256 || selected.path !== current.path ||
          await availability(selected) !== 'available'))
        return reject('file_changed', '文件已变化或回执已失效，请重新核对，不要发送。')
      if (!sending) return
      if (!current) return reject('no_receipt', '请先取得本次下载完成的文件回执。')
      const enter = action === 'keypress' && keys.length === 1 && ['enter','return'].includes(keys[0]!)
      if (args.thenKeys || keys.includes('insert') || (keys.includes('v') && keys.length > 1))
        return reject('unsafe_chord', '请逐步操作并观察结果。请在文件选择面板用 type_text 输入已校验路径，勿粘贴未知剪贴板内容。')
      if (isPicker(target)) {
        if (!trackPicker(target) || confirmation) return reject('wrong_picker', '请核对文件面板归属。确认打开和发送须分开操作。')
        stage = selected ? 'path_entered' : 'picker'
        if (localRecipient && target.filePicker && goToFolder) {
          if (navigationSheet || selected || !target.foreground || target.onScreen === false ||
              !sameWindow(observed,target) || observed?.title !== target.title || observed.ownerHwnd !== target.ownerHwnd)
            return reject('picker_unconfirmed','请截图核对文件面板。已请求导航时不要重复按键。')
          if (await availability(current) !== 'available') return reject('file_changed','文件已变化，停止导航。')
          navigationSheet = target
          stage = 'awaiting_picker'
          rollback = () => { navigationSheet = undefined; stage = 'picker' }
          return { attachmentNavigation: true }
        }
        return
      }
      if (!selected) {
        if (confirmation) return reject('not_selected', '请先在文件选择面板选中本次核验的文件。')
        if (action === 'keypress' && keys.some(k => k === 'enter' || k === 'return')) {
          if (!enter || !target.focusedSearch || !sameWindow(observed, target) || !observed?.focusedSearch)
            return reject('search_focus', '未验证搜索框焦点。请先观察并点击匹配的联系人，不要在聊天输入框按回车。')
          observed = undefined
          stage = 'search'
        }
        return
      }
      if (!picker || !sameProcess(picker, target) || (chat && !sameWindow(chat, target)) || (parent && parent !== target.hwnd) ||
          !sameWindow(observed,target) || observed?.title !== target.title || target.focusedSearch)
        return reject('observe_chat', '请返回原聊天窗口，重新截图确认收件人和待发送附件。')
      const proof = confirmation as {recipient?: string; fileName?: string; bytes?: number} | undefined
      if (localRecipient && ((action === 'click' && (args.button ?? 'left') !== 'left') ||
          (action === 'invoke' && (args.action ?? 'default') !== 'default')))
        return reject('invalid_send_action', '请使用发送按钮的默认动作或左键单击。')
      if (proof?.fileName !== basename(selected.path) || proof.bytes !== selected.bytes ||
          !(localRecipient ? proof.recipient === localRecipient : ['文件传输助手', 'File Transfer'].includes(proof.recipient ?? '')) ||
          !(action === 'click' || action === 'invoke' || enter))
        return reject('proof_mismatch', '请核对收件人与附件，发送时传 attachmentConfirmation，含 recipient、fileName、bytes。')
      if (localRecipient && (!verifyRecipient || !await verifyRecipient(localRecipient)))
        return reject('recipient_mismatch','未能重新核验当前聊天收件人，已停止发送。')
      if (localRecipient && await availability(selected) !== 'available')
        return reject('file_changed','收件人核验期间文件已变化，已停止发送。')
      // Reserve before dispatch. Only an explicit no-dispatch receipt can release it.
      attempted = true
      stage = 'send_attempted'
      observed = undefined
      rollback = () => { attempted = false; stage = 'verify_attachment' }
    }
  }
}
