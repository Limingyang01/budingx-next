import { basename, extname } from 'node:path'
import type { Rectangle } from './driver.js'

type Label = { text: string; x: number; y: number; left: number; height: number; confidence: number }
export type ConversationMatch =
  | { state: 'selected' | 'ambiguous' | 'not_found' }
  | { state: 'unavailable'; reason: string }
  | { state: 'row'; x: number; y: number }
  | { state: 'header'; x: number; y: number }

function normalized(text: string) {
  return text.normalize('NFC').trim().replace(/\s+/gu, ' ')
}

// Reject shortened names inside a longer recipient. Chinese instructions often
// have no separating whitespace, so accept explicit contact delimiters as well.
export function namesContact(request: string | undefined, name: string) {
  const text = request?.normalize('NFC') ?? ''
  if (!name || /^(微信|wechat|搜索|文件|消息|通讯录|公众号|服务号)$/i.test(name)) return false
  let offset = text.indexOf(name)
  while (offset !== -1) {
    const left = text.slice(0, offset)
    const right = text.slice(offset + name.length)
    const channel = /(?:发给|发送给|传给|发至|发送至)\s*(?:微信|wechat|weixin)$/iu.test(left)
    if ((channel || !left || /(?:[^\p{L}\p{N}_]|给|向|与|打开|选择|找到|查找|进入|联系|联系人(?:是|叫|为)?|(?:微信|列表|通讯录)(?:(?:里|中)的?|的)|名为|点击|搜索|发送至|发至|切换到|切到)$/u.test(left)) &&
        (!right || /^(?:[^\p{L}\p{N}_]|的(?:微信|聊天|会话|对话)|发送|发(?:消息|条消息|个|一|文|图)|聊天|说|并|进行|对话)/u.test(right))) return true
    offset = text.indexOf(name, offset + 1)
  }
  return false
}

// All positions come from the current window capture in logical screen points.
// Identify the two columns by their actual headers. Never click arbitrary body
// text, message previews or a fixed row number.
export function locateConversation(data: unknown, contact: string, bounds: Rectangle, allowRowWithoutHeader = false): ConversationMatch {
  const frame = data as { source?: string; complete?: boolean; lines?: unknown[] }
  if (frame?.source !== 'ocr' || !Array.isArray(frame.lines)) return { state: 'unavailable', reason: 'ocr_invalid' }
  if (frame.complete !== true) return { state: 'unavailable', reason: 'ocr_incomplete' }
  const rows = visibleLabels(frame.lines, bounds)
  return matchLabels(rows, normalized(contact), bounds, allowRowWithoutHeader)
}

function visibleLabels(lines: unknown[], bounds: Rectangle) {
  const rows: Label[] = []
  for (const value of lines) {
    const line = value as { text?: string; bounds?: Rectangle & { x: number; y: number }; confidence?: number }
    const b = line?.bounds
    if (!b || typeof line.text !== 'string' || typeof line.confidence !== 'number' ||
        ![b.x, b.y, b.width, b.height, line.confidence].every(Number.isFinite) ||
        b.width <= 0 || b.height <= 0 || b.x < bounds.left || b.y < bounds.top ||
        b.x + b.width > bounds.left + bounds.width || b.y + b.height > bounds.top + bounds.height) continue
    rows.push({ text: normalized(line.text), x: Math.floor(b.x + b.width / 2), y: Math.floor(b.y + b.height / 2),
      left: b.x, height: b.height, confidence: line.confidence })
  }
  return rows
}

function isHeader(r: Label, bounds: Rectangle) {
  return r.left >= bounds.left + bounds.width * 0.30 && r.left < bounds.left + bounds.width * 0.65 &&
    r.y - bounds.top < Math.min(60, bounds.height * 0.09) && r.confidence >= 0.85
}

// Use the existing AX snapshot, never a generic static text match from the chat body.
export function accessibleConversation(data: unknown, contact: string, bounds: Rectangle): ConversationMatch | undefined {
  const tree = data as { truncated?: boolean; elements?: unknown[] }
  if (tree?.truncated !== false || !Array.isArray(tree.elements)) return
  const elements = tree.elements
  const labels = (role: string) => visibleLabels(elements.flatMap(item => {
    const node = item as { role?: string; secure?: boolean; enabled?: boolean; label?: string; title?: string; bounds?: unknown }
    if (node?.role !== role || node.secure || node.enabled === false) return []
    return [{ text: node.label || node.title, confidence: 1, bounds: node.bounds }]
  }), bounds)
  const headings = labels('AXHeading').filter(r => isHeader(r, bounds))
  if (headings.length !== 1) return
  const heading = headings[0]
  const target = normalized(contact)
  const rows = labels('AXRow').filter(r => r.text === target && r.x < heading.left &&
    r.y > heading.y + heading.height && r.x < bounds.left + bounds.width * 0.35)
  if (rows.length > 1) return { state: 'ambiguous' }
  if (heading.text === target) return { state: 'header', x: heading.x, y: heading.y }
  if (rows.length) return { state: 'row', x: rows[0].x, y: rows[0].y }
}

function matchLabels(rows: Label[], target: string, bounds: Rectangle, allowRowWithoutHeader: boolean): ConversationMatch {
  if (!rows.length) return { state: 'unavailable', reason: 'ocr_empty' }
  // Align with Peekaboo's OCR element floor (0.3): an OCR label such as
  // "Q 搜索" can legitimately score below 0.6 while still being a strong
  // spatial anchor. Keep the geometric and exact-name checks below.
  const top = rows.filter(r => r.y - bounds.top < Math.min(76, bounds.height * 0.1) && r.confidence >= 0.3)
  const search = top.filter(r => r.left < bounds.left + 0.35 * bounds.width &&
    /^(?:[QO🔍]\s*)?(?:搜\s*[索尋]|Search)$/iu.test(r.text))
  if (rows.some(r => /^(搜索网络结果|搜尋網路結果|Searchtheweb)$/iu.test(r.text.replace(/\s+/gu, ''))))
    return { state: 'unavailable', reason: 'search_results' }
  if (search.length > 1) return { state: 'unavailable', reason: 'search_multiple' }
  const anchor = search[0]
  const headings = top.filter(r => r.confidence >= 0.6 && !/^[+…•·⋯.]+$/.test(r.text) && (anchor
    ? r.left > anchor.left + 5 * anchor.height && r.left < bounds.left + bounds.width * 0.65 &&
      Math.abs(r.y - anchor.y) <= anchor.height
    : isHeader(r, bounds))).sort((a,b) => a.left - b.left)
  if (anchor && headings.length > 1) return { state: 'ambiguous' }
  if (!anchor && headings.length !== 1) return { state: 'unavailable', reason: 'search_missing' }
  const heading = headings[0]
  if (!heading && !allowRowWithoutHeader) return { state: 'unavailable', reason: 'heading_missing' }
  // A missing title cannot verify a recipient. It can still be safe to
  // navigate a stable left-column row with both preview and timestamp.
  const columnEnd = heading?.left ?? bounds.left + bounds.width * 0.35
  const column = rows.filter(r => r.x < columnEnd && (anchor
    ? r.left >= anchor.left - anchor.height && r.y > anchor.y + anchor.height
    : r.x < bounds.left + bounds.width * 0.35 && r.y > heading.y + heading.height))
  const timestamp = /^(?:\d{1,2}[:：]\d{2}|昨天|星期[一二三四五六日天]|Yesterday)$/i
  const candidates = column.filter(r => {
    const preview = column.some(item => Math.abs(item.left - r.left) <= r.height &&
      item.y > r.y + 0.65 * r.height && item.y <= r.y + 1.85 * r.height && item.height <= r.height * 1.2)
    // Vision sometimes merges the time and the title. Require a second line
    // as well to avoid treating a message ending in a timestamp as a name.
    if (r.text.startsWith(target + ' ')) return preview && timestamp.test(r.text.slice(target.length + 1))
    if (r.text !== target) return false
    const timed = column.some(time => time.left > r.x &&
      Math.abs(time.y - r.y) <= r.height * 0.55 && timestamp.test(time.text))
    return heading ? preview || timed : preview && timed
  })
  if (candidates.length > 1) return { state:'ambiguous' }
  if (!heading) {
    const candidate = candidates[0]
    if (anchor && candidate?.confidence >= 0.85 && candidate.left < bounds.left + bounds.width * 0.25)
      return { state: 'row', x: candidate.x, y: candidate.y }
    return { state: 'unavailable', reason: 'heading_missing' }
  }
  if ((!anchor || anchor.confidence < 0.6) && heading.text === target && heading.confidence >= 0.8) return { state: 'header', x: heading.x, y: heading.y }
  if (!anchor && !candidates.length) return { state: 'unavailable', reason: 'target_row_missing' }
  if (heading.text === target && heading.confidence >= 0.8) return { state:'selected' }
  if (!candidates.length || candidates[0].confidence < 0.75) return { state:'not_found' }
  return { state:'row', x:candidates[0].x, y:candidates[0].y }
}

// Only infer a recipient when the instruction has one complete destination.
// Never infer it from window titles, search results or attachment metadata.
export function desktopTransferRecipient(request: string): string | undefined {
  const text = request.normalize('NFC').trim()
  const destinations = [...text.matchAll(/(?:发给|发送给|传给|发至|发送至|\bto\s+)\s*/giu)]
  if (destinations.length !== 1 || !/(?:发给|发送给|传给|发至|发送至|\bsend\b|\bshare\b)/iu.test(text)) return
  const verb = destinations[0]
  const rest = text.slice(verb.index! + verb[0].length)
    .replace(/^(?:微信|wechat|weixin)(?:(?:里|中)的?|的)?\s*/iu, '')
    .replace(/[。.!！?？]+$/u, '').trim()
  const quoted = /^[「“‘"'](.+)[」”’"']$/u.exec(rest)
  const name = quoted?.[1] ?? rest
  if (!quoted && /[，,、;；\n]|以及|还有|同时|然后|并且/u.test(name)) return
  if (name.length <= 40 && namesContact(text, name)) return name
}

// Preserve the original filename token so an inferred extension always
// requires a unique filesystem match, even if the model supplied it.
export function desktopTransferReference(request: string, file: string, contact: string) {
  const text = request.normalize('NFC')
  const fullName = file.normalize('NFC')
  const stem = basename(fullName, extname(fullName))
  const name = text.includes(fullName) ? fullName : stem
  const at = text.indexOf(name)
  if (!name || at < 0 || !contact || basename(fullName) !== fullName || desktopTransferRecipient(text) !== contact ||
      !/(微信|wechat|weixin)/i.test(text) ||
      /不要|禁止|别发|勿发|不发|不要传|别将|勿将|别把|勿把|do not send|don't send/i.test(text) ||
      /下载目录|下载文件夹|文档目录|downloads[\\/]|documents[\\/]/i.test(text)) return
  const before = text.slice(0, at)
  const after = text.slice(at + name.length)
  if (/[\p{L}\p{N}_.\/\\-]$/u.test(before) && !/(?:桌面上?的?|名为|叫做|将|把)$/u.test(before)) return
  if (!/(桌面|desktop)/i.test(text) && !/^(?:请|帮我|请帮我|麻烦)?(?:将|把)?\s*[「“‘"']?$/u.test(before)) return
  if (/^[\p{L}\p{N}_.-]/u.test(after) && !/^(?:的|通过|文件|发给|发送)/u.test(after)) return
  return { fileName: fullName, stem: name === fullName && extname(name) ? undefined : stem }
}

export function namesDesktopTransfer(request: string, file: string, contact: string) {
  return !!desktopTransferReference(request, file, contact)
}
