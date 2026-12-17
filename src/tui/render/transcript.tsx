import { stripVTControlCharacters } from 'node:util'
import { Box, Text } from 'ink'
import { Marked, type Token, type Tokens } from 'marked'
import { Fragment, memo, useEffect, useState, type ReactNode } from 'react'
import stringWidth from 'string-width'
import { ACCENT } from './header.js'
import { Selectable } from '../editor/selection.js'
import { displayThinkingText, thinkingBody } from './thinking.js'
import { toolResultDisplay } from './tool-summary.js'
import type { ThinkingTranscriptEntry, ToolTranscriptEntry, TranscriptEntry } from './types.js'

const markdown = new Marked({ gfm: true })

/**
 * Markdown token cache for assistant messages.
 *
 * The live assistant message is re-rendered on every stream delta. Parsing
 * the whole answer again each time was quadratic in the answer length and was
 * the second cause of the long-session lag (SP005 review, 0.5.2 lag fix).
 * Completed paragraphs never change, so their tokens are reused and only the
 * trailing (still growing) paragraph is re-parsed.
 */
type MarkdownCacheEntry = {
  /** Text of the completed part that the cached tokens were built from. */
  complete: string
  /** Text of the trailing part that the cached tokens were built from. */
  partial: string
  /** Tokens of the completed part (stable). */
  stable: Token[]
  /** Cached prefix of a fenced block that crosses the tentative paragraph split. */
  pendingBlock: string
  /** Tokens of the trailing part (rebuilt on every change). */
  tail: Token[]
}
const markdownCache = new WeakMap<object, MarkdownCacheEntry>()

/** Split text into stable blocks: complete paragraphs and a trailing partial one. */
function blocksOf(text: string): { complete: string; partial: string } {
  const lastBreak = text.lastIndexOf('\n\n')
  if (lastBreak < 0) return { complete: '', partial: text }
  return { complete: text.slice(0, lastBreak), partial: text.slice(lastBreak + 2) }
}

function inline(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => (
    <Fragment key={index}>{inlineToken(token)}</Fragment>
  ))
}

function inlineToken(token: Token): ReactNode {
  switch (token.type) {
    case 'strong': return <Text bold>{inline((token as Tokens.Strong).tokens)}</Text>
    case 'em': return <Text italic>{inline((token as Tokens.Em).tokens)}</Text>
    case 'del': return <Text strikethrough>{inline((token as Tokens.Del).tokens)}</Text>
    case 'codespan': return <Text color="cyan">{(token as Tokens.Codespan).text}</Text>
    case 'link': {
      const { tokens, href, text } = token as Tokens.Link
      return <Text color="cyan">{inline(tokens)}{text !== href && ` (${href})`}</Text>
    }
    case 'image': return (token as Tokens.Image).text
    case 'br': return '\n'
    case 'paragraph':
    case 'text': {
      const { text, tokens } = token as Tokens.Paragraph | Tokens.Text
      return tokens ? inline(tokens) : text
    }
    case 'escape': return (token as Tokens.Escape).text
    default: return token.raw
  }
}

const minimumCellWidth = 5

/** Infer the model's separator-free table only from a complete, rectangular paragraph. */
function looseTable(text: string): Tokens.Table | undefined {
  if (!/[ \t]\|[ \t]/.test(text)) return undefined
  const lines = text.trim().split('\n')
  if (lines.length < 3) return undefined
  const cells = lines.map((line) => line.trim().replace(/^\||\|$/g, '').trim()
    .split(/[ \t]+\|[ \t]+/).map((cell) => cell.trim()))
  const columns = cells[0].length
  if (columns < 2 || cells.some((row) => row.length !== columns || row.some((cell) => !cell))) return undefined
  const [header, ...rows] = lines
  const divider = '| ' + cells[0].map(() => '---').join(' | ') + ' |'
  const parsed = markdown.lexer([header, divider, ...rows].join('\n'))[0]
  if (parsed?.type !== 'table') return undefined
  const table = parsed as Tokens.Table
  return table.header.length === columns && table.rows.length === rows.length ? table : undefined
}

function cellText(tokens: Token[]): string {
  return tokens.map((token) => {
    switch (token.type) {
      case 'strong':
      case 'em':
      case 'del': return cellText((token as Tokens.Strong | Tokens.Em | Tokens.Del).tokens)
      case 'link': {
        const { tokens, text, href } = token as Tokens.Link
        return cellText(tokens) + (text !== href ? ' (' + href + ')' : '')
      }
      case 'br': return '\n'
      case 'text': {
        const { text, tokens } = token as Tokens.Text
        return tokens ? cellText(tokens) : text
      }
      case 'codespan':
      case 'image':
      case 'escape': return (token as Tokens.Codespan | Tokens.Image | Tokens.Escape).text
      default: return token.raw
    }
  }).join('')
}

function MarkdownTable({ token, ascii, width }: { token: Tokens.Table; ascii: boolean; width: number }) {
  const { header, rows, align } = token
  const rowCells = [header, ...rows]
  const available = width - 1 - header.length * 3
  if (available < header.length * minimumCellWidth) {
    if (rows.length === 0) return <Text bold>{header.map((cell) => cellText(cell.tokens)).join(' | ')}</Text>
    return <Box flexDirection="column">
      {rows.map((row, index) => <Box key={index} marginTop={index === 0 ? 0 : 1} flexDirection="column">
        {row.map((cell, column) => <Text key={column}>
          <Text bold>{inline(header[column].tokens)}{ascii ? ': ' : '：'}</Text>{inline(cell.tokens)}
        </Text>)}
      </Box>)}
    </Box>
  }

  const measured = rowCells.map((row) => row.map((cell) => {
    const lines = cellText(cell.tokens).split('\n')
    return { width: Math.max(...lines.map((line) => stringWidth(line))), singleLine: lines.length === 1 }
  }))
  const ideal = header.map((_, column) => measured.reduce(
    (widest, row) => Math.max(widest, row[column].width), minimumCellWidth
  ))
  const extras = ideal.reduce((total, size) => total + size - minimumCellWidth, 0)
  const budget = Math.min(extras, available - header.length * minimumCellWidth)
  let allocated = 0
  let idealExtra = 0
  const widths = ideal.map((size) => {
    idealExtra += size - minimumCellWidth
    const next = extras === 0 ? 0 : Math.floor(idealExtra * budget / extras)
    const width = minimumCellWidth + next - allocated
    allocated = next
    return width
  })
  const border = (glyphs: string) => {
    const [left, dash, joint, right] = ascii ? '+-++' : glyphs
    return <Text dimColor>{left + widths.map((size) => dash.repeat(size + 2)).join(joint) + right}</Text>
  }
  const borderStyle = ascii ? 'classic' : 'single'

  return <Box flexDirection="column">
    {border('┌─┬┐')}
    {rowCells.map((row, index) => <Fragment key={index}>
      <Box borderStyle={borderStyle} borderTop={false} borderBottom={false} borderRight={false} borderDimColor>
        {row.map((cell, column) => {
          const size = widths[column]
          const measurement = measured[index][column]
          const space = measurement.singleLine ? Math.max(0, size - measurement.width) : 0
          const offset = align[column] === 'right' ? space : align[column] === 'center' ? Math.floor(space / 2) : 0
          return <Box key={column} width={size + 3} flexShrink={0} flexDirection="column"
            paddingLeft={1 + offset} paddingRight={1} borderStyle={borderStyle}
            borderTop={false} borderBottom={false} borderLeft={false} borderDimColor>
            <Text bold={index === 0}>{inline(cell.tokens)}</Text>
          </Box>
        })}
      </Box>
      {index === 0 && rows.length > 0 && border('├─┼┤')}
    </Fragment>)}
    {border('└─┴┘')}
  </Box>
}

function blocks(tokens: Token[], ascii: boolean, width: number): ReactNode {
  return tokens.map((token, index) => {
    switch (token.type) {
      case 'space': return <Text key={index}>{' '}</Text>
      case 'def': return null
      case 'paragraph': {
        const table = looseTable((token as Tokens.Paragraph).text)
        if (table) return <MarkdownTable key={index} token={table} ascii={ascii} width={width} />
        return <Text key={index}>{inlineToken(token)}</Text>
      }
      case 'text':
        return <Text key={index}>{inlineToken(token)}</Text>
      case 'heading':
        return <Text key={index} bold>{inline((token as Tokens.Heading).tokens)}</Text>
      case 'code':
        return <Box key={index} paddingLeft={2}><Text color="cyan">{(token as Tokens.Code).text}</Text></Box>
      case 'blockquote':
        return <Box key={index} paddingLeft={2} flexDirection="column">{blocks((token as Tokens.Blockquote).tokens, ascii, width - 2)}</Box>
      case 'list': {
        const { ordered, start, items } = token as Tokens.List
        return <Box key={index} flexDirection="column">
          {items.map((item, i) => (
            <Box key={i}>
              <Text>{ordered ? `${Number(start) + i}. ` : ascii ? '- ' : '• '}</Text>
              <Box flexDirection="column" flexShrink={1}>
                {blocks(item.tokens, ascii, width - (ordered ? String(Number(start) + i).length + 2 : 2))}
              </Box>
            </Box>
          ))}
        </Box>
      }
      case 'table':
        return <MarkdownTable key={index} token={token as Tokens.Table} ascii={ascii} width={width} />
      case 'hr': return <Text key={index} dimColor>---</Text>
      default: return <Text key={index}>{token.raw}</Text>
    }
  })
}

const toolPulse = [ACCENT, '#9a75dd', '#8160bd', '#9a75dd']

function ToolMessage({ entry, ascii, expanded }: { entry: ToolTranscriptEntry; ascii: boolean; expanded: boolean }) {
  const [pulse, setPulse] = useState(0)
  useEffect(() => {
    if (entry.status !== 'pending' || ascii) return
    const timer = setInterval(() => setPulse((frame) => (frame + 1) % toolPulse.length), 220)
    return () => clearInterval(timer)
  }, [entry.status, ascii])
  const color = {
    pending: toolPulse[pulse],
    success: '#62c981',
    error: '#ff6b6b',
    interrupted: 'gray'
  }[entry.status]
  const glyph = ascii
    ? { pending: '*', success: '+', error: '!', interrupted: '-' }[entry.status]
    : '●'
  const detail = toolResultDisplay(entry, ascii, expanded)
  const published = !expanded && detail.startsWith('下载完成 · ') && detail.includes('\n')
  return (
    <Box marginTop={1} paddingX={1} flexDirection="column">
      <Box>
        <Text color={color}>{glyph + ' '}</Text>
        <Text bold wrap="truncate-end">{stripVTControlCharacters(entry.text)}</Text>
        {entry.elapsedMs !== undefined && <Text dimColor>{` · ${(entry.elapsedMs / 1000).toFixed(1)}s`}</Text>}
      </Box>
      {detail && (
        <Box paddingLeft={2}>
          <Text color={published ? '#62c981' : entry.status === 'error' ? color : undefined}
            dimColor={!published && entry.status !== 'error'} wrap={expanded || published ? 'wrap' : 'truncate-end'}>
            {(ascii ? '  ' : '└ ')}{detail}
          </Text>
        </Box>
      )}
    </Box>
  )
}

function ThinkingMessage({
  entry, ascii, expanded, selected
}: {
  entry: ThinkingTranscriptEntry
  ascii: boolean
  expanded: boolean
  selected: boolean
}) {
  const text = displayThinkingText(entry)
  const label = text
    ? (ascii ? 'Thinking' : '思考')
    : (ascii ? 'Thinking text unavailable' : '思考内容缺失')
  const summary = !expanded && text ? (ascii ? ' - ' : ' · ') + text.split('\n', 1)[0] : ''
  const prefix = selected ? (ascii ? '> ' : '› ') : '  '
  return (
    <Box marginTop={1} paddingX={1} flexDirection="column">
      <Text wrap="truncate-end" color={selected ? ACCENT : undefined} dimColor={!selected} italic>
        {prefix}{label}{summary}
      </Text>
      {expanded && text && <Box paddingLeft={2}><Text dimColor>{thinkingBody(entry, text, ascii)}</Text></Box>}
    </Box>
  )
}


const isContentBlock = (token: Token) => token.type !== 'space'

function endsInOpenFence(last: Token | undefined): boolean {
  if (last?.type === 'blockquote') return endsInOpenFence((last as Tokens.Blockquote).tokens.findLast(isContentBlock))
  if (last?.type === 'list') return endsInOpenFence((last as Tokens.List).items.at(-1)?.tokens.findLast(isContentBlock))
  if (last?.type !== 'code') return false

  const lines = last.raw.trimEnd().split('\n')
  const opener = /^ {0,3}(~{3,}|\x60{3,})/.exec(lines[0])?.[1]
  if (!opener) return false
  const closer = /^ {0,3}(~+|\x60+)[ \t]*$/.exec(lines.at(-1) ?? '')?.[1]
  return lines.length === 1 || !closer || closer[0] !== opener[0] || closer.length < opener.length
}

/**
 * Parse an assistant message into render tokens, reusing the tokens of the
 * already completed part. The cache key is the entry object, so it is freed
 * together with the transcript entry.
 */
function assistantTokens(entry: TranscriptEntry, text: string): Token[] {
  const { complete, partial } = blocksOf(text)
  const cached = markdownCache.get(entry)
  if (cached && cached.complete === complete) {
    if (cached.partial !== partial) {
      cached.partial = partial
      cached.tail = markdown.lexer(cached.pendingBlock + partial)
    }
    return [...cached.stable, ...cached.tail]
  }
  const stable = complete ? markdown.lexer(complete) : []
  // An empty line inside a fence is part of the code, not a Markdown block boundary.
  const lastBlock = stable.findLastIndex(isContentBlock)
  const pendingBlock = endsInOpenFence(stable[lastBlock])
    ? stable.splice(lastBlock).map((token) => token.raw).join('') + '\n\n'
    : ''
  const tail = markdown.lexer(pendingBlock + partial)
  markdownCache.set(entry, { complete, partial, stable, pendingBlock, tail })
  return [...stable, ...tail]
}

export const TranscriptMessage = memo(function TranscriptMessage({
  entry, ascii, width, expanded = false, selected = false
}: { entry: TranscriptEntry; ascii: boolean; width: number; expanded?: boolean; selected?: boolean }) {
  if (entry.kind === 'tool') return <ToolMessage entry={entry} ascii={ascii} expanded={expanded} />
  if (entry.kind === 'thinking') return <ThinkingMessage entry={entry} ascii={ascii} expanded={expanded} selected={selected} />
  const text = stripVTControlCharacters(entry.text)
  if (entry.kind === 'user') {
    return (
      <Selectable inset={3}><Box backgroundColor="#282231" paddingX={1} marginTop={1}>
        <Text color="#af87ff">{ascii ? '> ' : '› '}</Text>
        <Box flexShrink={1}><Text bold>{text}</Text></Box>
      </Box></Selectable>
    )
  }
  if (entry.kind === 'assistant') {
    return (
      <Selectable inset={1}><Box marginTop={1} paddingX={1} flexDirection="column">
        {blocks(assistantTokens(entry, text), ascii, width - 2)}
      </Box></Selectable>
    )
  }
  if (entry.kind === 'meta') {
    return <Box marginTop={1} paddingX={1}><Text dimColor>{text}</Text></Box>
  }
  return <Text>{text}</Text>
})
