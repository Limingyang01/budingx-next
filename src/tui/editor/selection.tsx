import { cloneElement, createContext, useContext, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Box, Text, measureElement, renderToString, type DOMElement } from 'ink'
import { stripVTControlCharacters } from 'node:util'
import stringWidth from 'string-width'
import type { Pointer } from './mouse.js'

type Message = { node: ReactElement; inset: number }
type Registry = Map<DOMElement, Message>
export const SelectionContext = createContext<Registry | undefined>(undefined)

export function Selectable({ children, inset }: { children: ReactElement; inset: number }) {
  const registry = useContext(SelectionContext)
  if (!registry) return children
  return cloneElement(children as ReactElement<React.ComponentProps<typeof Box>>, {
    ref: (element: DOMElement | null) => {
      if (!element) return
      registry.set(element, { node: children, inset })
      return () => { registry.delete(element) }
    }
  })
}

type Line = { text: string; x: number; y: number }
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Reuse Ink's wrapping and Markdown layout only on drag, never on streaming frames.
function visibleLines(registry: Registry, offset: number, height: number) {
  const lines = new Map<number, Line>()
  for (const [element, { node, inset }] of registry) {
    const box = measureElement(element)
    const top = box.y - offset
    if (top >= height || top + box.height <= 0 || !box.width) continue
    const content = cloneElement(node as ReactElement<React.ComponentProps<typeof Box>>, { marginTop: 0 })
    const rows = stripVTControlCharacters(renderToString(content, { columns: box.width })).split('\n')
    for (let i = Math.max(0, -top); i < rows.length && top + i < height; i++) {
      lines.set(top + i, { text: rows[i].slice(inset).trimEnd(), x: box.x + inset, y: top + i })
    }
  }
  return lines
}

function select(lines: Map<number, Line>, a: Pointer, b: Pointer) {
  const [start, end] = a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a]
  const result: Line[] = []
  for (let y = start.y; y <= end.y; y++) {
    const line = lines.get(y)
    if (!line) continue
    let x = line.x
    let left = x
    let text = ''
    for (const { segment } of graphemes.segment(line.text)) {
      if (y === end.y && x > end.x) break
      x += stringWidth(segment)
      if (y === start.y && x <= start.x) left = x
      else text += segment
    }
    if (text) result.push({ x: left, y, text })
  }
  return result
}

export function useSelection(offset: number, height: number, width: number, copy: (text: string) => boolean) {
  const [registry] = useState<Registry>(() => new Map())
  const drag = useRef<{ anchor: Pointer; lines?: Map<number, Line> }>(undefined)
  const [highlight, renderHighlight] = useState<Line[]>([])
  const current = useRef<Line[]>([])
  // A mouse release and copy key can arrive before React commits the next frame.
  function setHighlight(lines: Line[]) {
    current.current = lines
    renderHighlight(lines)
  }
  function clear() {
    drag.current = undefined
    if (current.current.length) setHighlight([])
  }
  useLayoutEffect(clear, [offset, height, width])
  function copySelection() {
    const rows = current.current
    if (!rows.length) return
    const text = rows.map((row, i) => (i ? '\n'.repeat(row.y - rows[i - 1].y) : '') + row.text).join('')
    if (copy(text)) clear()
  }
  function pointer(event: Pointer) {
    if (event.kind === 'copy') return copySelection()
    if (event.kind === 'start') {
      clear()
      if (event.y >= 0 && event.y < height) drag.current = { anchor: event }
      return
    }
    const state = drag.current
    if (!state) return
    if (event.kind === 'end') drag.current = undefined
    event.y = Math.max(0, Math.min(height - 1, event.y))
    const { anchor } = state
    if (event.x === anchor.x && event.y === anchor.y) {
      if (current.current.length) setHighlight([])
      return
    }
    state.lines ??= visibleLines(registry, offset, height)
    setHighlight(select(state.lines, anchor, event))
  }
  const overlay = highlight.map(({ x, y, text }) => (
    <Box key={y} position="absolute" left={x} top={y} height={1} width={stringWidth(text)}>
      <Text inverse wrap="truncate-end">{text}</Text>
    </Box>
  ))
  return { registry, overlay, pointer, clear, copySelection, active: () => current.current.length > 0 }
}
