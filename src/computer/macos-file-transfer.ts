import { basename, extname } from 'node:path'
import type { AttachmentTarget, FileDirectory } from '../core/tools.js'
import { invalidMacInput } from './macos-tool-policy.js'

const directories: Record<FileDirectory, RegExp> = {
  desktop: /桌面|\bdesktop\b/i,
  documents: /文稿|文档(?:目录|文件夹)|\bdocuments\b/i,
  downloads: /下载(?:目录|文件夹|里|中)|\bdownloads\b/i,
  workspace: /工作区|项目(?:根目录|目录|里|中)|\bworkspace\b/i
}

// Only the current instruction can name a file. The model may supply the
// extension of a stem, but the host must still resolve that stem uniquely.
export function macFileReference(input: Record<string, unknown>, request: string) {
  if (Object.keys(input).some(key => !['action', 'fileName', 'directory'].includes(key)))
    return invalidMacInput('resolve_file 只接收 fileName 和可选的 directory，不传路径。')
  const fileName = typeof input.fileName === 'string' ? input.fileName.normalize('NFC') : ''
  if (!fileName.trim() || fileName.startsWith('.') || /[\\/:\p{Cc}\p{Cf}]/u.test(fileName))
    return invalidMacInput('resolve_file 必填 fileName，仅传任务中的文件名。')
  const text = request.normalize('NFC')
  const named = (Object.keys(directories) as FileDirectory[]).filter(key => directories[key].test(text))
  const directory = named[0] ?? 'desktop'
  if (named.length > 1 || (input.directory !== undefined && input.directory !== directory))
    return invalidMacInput('directory 必须对应原请求中的唯一来源目录。未指定时仅查桌面。')
  if (!/(打开|导入|选择|上传|附加|添加|发送|发给|插入|载入|\b(open|attach|upload|import|select|send)\b)/i.test(text) ||
      /不要|禁止|请勿|别发|不要传|do not|don't/i.test(text))
    return invalidMacInput('无法核实本轮文件操作意图，请核对原请求。')
  function mentions(name: string) {
    const at = text.indexOf(name)
    if (!name || at < 0) return false
    const before = text.slice(0, at)
    const after = text.slice(at + name.length)
    return (!/[\p{L}\p{N}_./\\-]$/u.test(before) || /(?:的|将|把|名为|打开|导入|选择|上传|附加|添加|发送|插入|载入)$/u.test(before)) &&
      (!/^[\p{L}\p{N}_.-]/u.test(after) || /^(?:的|文件|发给|发送|上传|导入)/u.test(after))
  }
  const stem = basename(fileName, extname(fileName))
  if (mentions(fileName)) return { fileName, directory, stem: extname(fileName) ? undefined : stem }
  if (mentions(stem)) return { fileName, directory, stem }
  return invalidMacInput('fileName 与本轮原始请求不匹配。按原文传文件名，不从窗口内容猜测。')
}

export function pickerFacts(target: AttachmentTarget) {
  const open = target.filePicker === true && target.foreground === true && target.onScreen !== false
  return { open, ...(open ? { dialogId: target.hwnd } : {}) }
}

export const openFileEntry = {
  nextAction: 'computer_click',
  status: '文件已核验，当前未识别到文件面板。用 computer_click 单击当前应用工具栏中已核实的文件夹、附件或上传入口，然后用 computer_screenshot 确认面板。入口不明时先用 computer_find 定位，不猜坐标。'
}

export function fileEntryHint(elements: unknown) {
  if (!Array.isArray(elements)) return openFileEntry.status
  const buttons = elements.filter(item => item?.enabled === true && item.isActionable === true && !item.secure &&
    typeof item.elementId === 'string' && item.elementId.length > 0 && /^(?:AX)?button$/i.test(item.role) &&
    /^(?:添加附件|添加文件|选择文件|上传文件|附加文件|发送文件|attach file|choose file|upload file)$/i.test(item.label || item.title))
  if (buttons.length !== 1) return openFileEntry.status
  return '当前未识别到文件面板。核对本次快照中的文件入口后，用 computer_invoke 传 ' +
    JSON.stringify({ elementId: buttons[0].elementId }) + '，然后用 computer_screenshot 确认面板。'
}
