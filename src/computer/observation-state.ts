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
  description: 'action=run 或 batch。当前窗口内按序执行确定步骤，默认上限 12，不嵌套或换窗。run 示例：[{"tool":"computer_click","input":{"elementId":"当前 ID"}},{"tool":"computer_type_text","input":{"text":"草稿"}}]。可在末尾加一次观察。',
  items: { type: 'object', additionalProperties: false, required: ['tool','input'],
    properties: { tool: { type: 'string' }, input: { type: 'object' } } }
}

type ElementInfo = {
  elementId?: string; id?: string; value?: string; children?: ElementInfo[]
  controlType?: string; name?: string; isEnabled?: boolean; isOffscreen?: boolean
}
type TreeResult = {
  elements?: ElementInfo[]; tree?: ElementInfo; treeId?: string; truncated?: boolean; unreadable?: boolean
  delta?: { fallback?: string; added?: ElementInfo[]; changed?: ElementInfo[]; removed?: string[] }
}

export class ObservationState {
  private view?: string
  private treeId?: string
  private elements = new Map<string, ElementInfo>()
  private lastIds = new Set<string>()
  generation = 0
  incomplete = false
  private scopedFind?: Set<string>

  reset() {
    this.view = this.treeId = undefined
    this.elements.clear()
    this.lastIds.clear()
    this.incomplete = false
    this.scopedFind = undefined
  }

  element(id: string) { return this.elements.get(id) }
  captureImage() {
    this.scopedFind = undefined
    for (const id of this.elements.keys()) {
      if (/^uia:rt:-?\d+(?:--?\d+)+$/.test(id)) continue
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
      /^uia:rt:-?\d+(?:--?\d+)+$/.test(row.elementId) && row.isEnabled !== false && !row.isOffscreen)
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
    const partial = data.truncated || data.unreadable
    this.incomplete = !!partial
    const delta = diff && !partial && !data.delta?.fallback && data.treeId && this.treeId ? data.delta : undefined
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
        this.elements.set(id, { ...this.elements.get(id), ...fields })
      }
      if (Array.isArray(node?.children)) pending.push(...node.children)
    }
  }
}
