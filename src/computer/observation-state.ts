import { isDeepStrictEqual } from 'node:util'
import type { DesktopWindow } from './driver.js'
import type { TaskCounters } from './efficiency-report.js'

export const observeAfterSchema = {
  description: '附带同一窗口的新观察，无需另一次工具调用。true 为 compact，full 为快照，screenshot 为图片。派发结果未知时不要重放。',
  anyOf: [{ type: 'boolean' }, { type: 'string', enum: ['compact','full','screenshot'] }, {
    type: 'object', additionalProperties: false, properties: {
      mode: { type: 'string', enum: ['compact','full','screenshot'] }, maxNodes: { type: 'integer', minimum: 1, maximum: 500 }
    }
  }]
}

export const batchSchema = {
  type: 'array', minItems: 1, maxItems: 20,
  description: '仅用于同窗多步 run 或 batch，默认上限 12。每步传 tool（完整 computer_* 工具名）和 input（该工具参数），不传窗口。单个动作直接用原生工具，双击用 computer_double_click 而非两次单击。末尾可加一次观察。',
  items: { type: 'object', additionalProperties: false, required: ['tool','input'],
    properties: { tool: { type: 'string' }, input: { type: 'object' } } }
}

type ElementInfo = {
  elementId?: string; id?: string; value?: string; children?: ElementInfo[]
  controlType?: string; name?: string; isEnabled?: boolean; isOffscreen?: boolean
  hasKeyboardFocus?: boolean; focused?: boolean; isPassword?: boolean
  disabled?: boolean | null; offscreen?: boolean | null
}
const runtimeId = /^uia:rt:-?\d+(?:--?\d+)+$/
type TreeResult = {
  elements?: ElementInfo[]; tree?: ElementInfo; treeId?: string; truncated?: boolean; unreadable?: boolean
  hasUnreadableElements?: boolean
  delta?: { base?: string; fallback?: string; added?: ElementInfo[]; changed?: ElementInfo[]; removed?: string[] }
}

export class ObservationState {
  private view?: string
  private treeId?: string
  private elements = new Map<string, ElementInfo>()
  private lastIds = new Set<string>()
  generation = 0
  incomplete = false
  focusedId?: string
  private scopedFind?: Set<string>

  reset() {
    this.view = this.treeId = undefined
    this.elements.clear()
    this.lastIds.clear()
    this.incomplete = false
    this.focusedId = undefined
    this.scopedFind = undefined
  }

  element(id: string) { return this.elements.get(id) }
  visibleTarget(request: string) {
    if (this.incomplete || !request || this.scopedFind) return
    const source = request.normalize('NFC').toLowerCase()
    let match: string | undefined
    for (const [id, element] of this.elements) {
      if (element.isOffscreen !== false || element.isPassword || element.isEnabled !== true ||
          !['ListItem','TreeItem','DataItem','TabItem','MenuItem','Button','Hyperlink'].includes(element.controlType ?? '') ||
          typeof element.name !== 'string') continue
      const name = element.name.normalize('NFC').trim().toLowerCase()
      if (name.length < 2 || name.length > 120 || !source.includes(name) || /…|\.\.\./.test(name)) continue
      const offset = source.indexOf(name)
      if (/^[a-z0-9_]/.test(name) && /[a-z0-9_]$/.test(source.slice(0, offset)) ||
          /[a-z0-9_]$/.test(name) && /^[a-z0-9_]/.test(source.slice(offset + name.length))) continue
      if (match || !runtimeId.test(id)) return 'ambiguous'
      match = id
    }
    return match
  }
  inspectFocus(element: ElementInfo | undefined, expected: unknown) {
    this.focusedId = undefined
    if (element?.hasKeyboardFocus !== true || element.isEnabled !== true || element.isOffscreen || element.isPassword ||
        typeof element.id !== 'string' || !runtimeId.test(element.id) || expected !== undefined && expected !== element.id) return
    this.focusedId = element.id
  }
  captureImage() {
    this.focusedId = undefined
    this.scopedFind = undefined
    for (const id of this.elements.keys()) {
      if (runtimeId.test(id)) continue
      this.lastIds.add(id)
      this.elements.delete(id)
    }
  }
  get fromFind() { return this.scopedFind !== undefined }
  permitsFoundTarget(input: Record<string, unknown>) {
    return !this.scopedFind || typeof input.elementId === 'string' && this.scopedFind.has(input.elementId) &&
      !['x','y','path','coordinateSpace'].some(key => key in input)
  }

  found(rows: ElementInfo[], counters: TaskCounters, scoped: boolean) {
    const targets = rows.filter(row => typeof row?.elementId === 'string' && row.id === row.elementId &&
      runtimeId.test(row.elementId) && row.isEnabled !== false && !row.isOffscreen)
    if (!targets.length) return false
    if (!scoped) {
      this.generation++
      this.treeId = undefined
      for (const row of targets) this.elements.set(row.elementId!, row)
      return true
    }
    this.update({ elements: targets }, false, counters)
    this.scopedFind = new Set(targets.map(row => row.elementId!))
    return true
  }
  expired(id: string) { return this.lastIds.has(id) && !this.elements.has(id) }

  compactSince(previous: ReadonlyMap<string, ElementInfo>) {
    const changes = []
    for (const [id, current] of this.elements) {
      const before = previous.get(id)
      if (before && isDeepStrictEqual(before, current)) continue
      changes.push(current)
    }
    const removed = this.incomplete ? [] : [...previous.keys()].filter(id => !this.elements.has(id))
    return JSON.stringify({ generation: this.generation, changed: changes.slice(0, 50), removed: removed.slice(0, 50),
      truncated: this.incomplete || changes.length > 50 || removed.length > 50 })
  }

  snapshot() { return new Map(this.elements) }
  get size() { return this.elements.size }

  base(window: DesktopWindow, input: Record<string, unknown>) {
    const view = JSON.stringify([window.hwnd, window.pid, window.processStartedAt, window.bounds, window.desktopLayout,
      window.windowRole, window.ownerHwnd, Object.entries(input).sort(([left], [right]) => left.localeCompare(right))])
    if (this.view !== view) this.treeId = undefined
    this.view = view
    return this.treeId ?? 'start'
  }

  update(data: TreeResult, diff: boolean, counters: TaskCounters) {
    this.generation++
    this.scopedFind = undefined
    const partial = data.truncated || data.unreadable || data.hasUnreadableElements
    const delta = diff && !partial && !data.delta?.fallback && data.treeId && this.treeId &&
      data.delta?.base === this.treeId ? data.delta : undefined
    this.incomplete = !!partial || !!data.delta && !delta && !data.tree && !data.elements
    if (diff) {
      if (delta) counters.diffHits++
      else counters.diffFallbacks++
    }
    this.treeId = diff && !partial && !data.delta?.fallback && (data.tree || delta) ? data.treeId : undefined
    this.lastIds = new Set([...this.lastIds, ...this.elements.keys()].slice(-6000))
    if (!delta) this.elements.clear()
    for (const key of delta?.removed ?? []) this.elements.delete(key)
    const pending = [...(data.elements ?? []), ...(data.tree ? [data.tree] : []), ...(delta?.added ?? []), ...(delta?.changed ?? [])]
    while (pending.length) {
      const node = pending.pop()!
      const id = node?.elementId ?? node?.id
      if (typeof id === 'string') {
        const { children, ...fields } = node
        if ('disabled' in fields && fields.isEnabled === undefined) fields.isEnabled = !fields.disabled
        if ('offscreen' in fields && fields.isOffscreen === undefined) fields.isOffscreen = !!fields.offscreen
        this.elements.set(id, { ...this.elements.get(id), ...fields })
      }
      if (Array.isArray(node?.children)) pending.push(...node.children)
    }
    this.focusedId = undefined
    if (this.incomplete) return
    for (const [id, element] of this.elements) {
      if (element.hasKeyboardFocus !== true && element.focused !== true) continue
      if (this.focusedId || !runtimeId.test(id) || element.isEnabled === false || element.isOffscreen || element.isPassword) {
        this.focusedId = undefined
        break
      }
      this.focusedId = id
    }
  }
}
