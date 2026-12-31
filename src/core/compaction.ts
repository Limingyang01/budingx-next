// Adapted from Pi, packages/coding-agent/src/core/compaction/{compaction,utils}.ts
// https://github.com/earendil-works/pi/tree/145f6b3a1f9239e82e587ad60a17290227ae1b55
// Copyright (c) 2026 Earendil Inc. (MIT). See THIRD-PARTY-NOTICES.md.
// Local message blocks, verified call results and cross-message pairing replace Pi entries.
import { isRuntimeContextMessage, type Message } from './events.js'

export type CompactionFiles = { readFiles: string[]; modifiedFiles: string[] }

export function isSummary(message: Message): boolean {
  const first = message.blocks[0]
  return message.role === 'user' && message.id.startsWith('compaction-summary-') &&
    first?.type === 'text' && first.text.startsWith('<compacted_summary>')
}

export function isPreserved(message: Message): boolean {
  const first = message.blocks[0]
  return message.role === 'user' && message.id.startsWith('preserved-') &&
    first?.type === 'text' && first.text.startsWith('<preserved_context>')
}

/** Provider call IDs are scoped to the user turn. Runtime attachments do not start a turn. */
export function startsTurn(message: Message): boolean {
  return message.role === 'user' && !isRuntimeContextMessage(message) && !isSummary(message) && !isPreserved(message)
}

// Pi findValidCutPoints. A user or assistant boundary may still be inside
// a group of out-of-order results. Never expose a result without its call.
export function safeCutPoints(messages: readonly Message[]): number[] {
  const results = new Set<string>()
  const cuts: number[] = []
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    for (const block of message.blocks) {
      if (block.type === 'tool_result') results.add(block.callId)
      if (block.type === 'tool_use') results.delete(block.id)
    }
    const start = startsTurn(message)
    // An unmatched result at the beginning of a turn cannot belong to a prior turn.
    if (start && results.size) return []
    if (!results.size && (start || message.role === 'assistant')) cuts.push(index)
  }
  return cuts.reverse()
}

// Pi findProjectedCutPoint. Prefer whole turns. A split must summarize
// at least one assistant step and keep the latest step with all its results.
export function selectCut(
  messages: Message[], keepRecentTokens: number, measure: (tail: Message[]) => number,
  manual: boolean, force: boolean
): number | undefined {
  const points = safeCutPoints(messages)
  const starts = points.filter(index => messages[index].role === 'user')
  const last = starts.at(-1)
  const startsAfterHistory = starts.filter(index => index !== points[0])
  // Binary search avoids repeatedly measuring every suffix of a long tool loop.
  function earliestFit(candidates: number[]) {
    let low = 0
    let high = candidates.length - 1
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (measure(messages.slice(candidates[middle])) <= keepRecentTokens) high = middle
      else low = middle + 1
    }
    return candidates[low]
  }
  if (startsAfterHistory.length && last !== undefined && measure(messages.slice(last)) <= keepRecentTokens) {
    return force ? last : earliestFit(startsAfterHistory)
  }
  const steps = points.filter(index => index > (last ?? -1) && messages[index].role === 'assistant')
  if (steps.length > 1) return earliestFit(steps.slice(1))
  if (startsAfterHistory.length) return last
  if (manual && points.length) return messages.length
  return undefined
}

// File state is a separate block of the synthetic message. The transcript
// replay port preserves blocks, including after a branch switch or rewind.
const filePrefix = '\nFile operations: '

export function fileBlock(files: CompactionFiles): string {
  return filePrefix + JSON.stringify(files)
}

function previousFiles(message: Message): CompactionFiles | undefined {
  const block = message.blocks[1]
  if (block?.type !== 'text' || !block.text.startsWith(filePrefix)) return
  let files: CompactionFiles
  try {
    files = JSON.parse(block.text.slice(filePrefix.length))
  } catch {
    throw new Error('摘要文件来源无效')
  }
  for (const list of [files?.readFiles, files?.modifiedFiles]) {
    if (!Array.isArray(list) || !list.every(path => typeof path === 'string')) throw new Error('摘要文件来源无效')
  }
  return files
}

// Pi extractFileOperations / computeFileLists. An attempted or denied
// workspace edit does not establish that the file was modified.
export function compactionFiles(messages: readonly Message[]): CompactionFiles {
  const read = new Set<string>()
  const written = new Set<string>()
  const edited = new Set<string>()
  const pending = new Map<string, { name: string; path?: string }>()
  for (const message of messages) {
    if (startsTurn(message)) pending.clear()
    if (isSummary(message)) {
      const previous = previousFiles(message)
      for (const path of previous?.readFiles ?? []) read.add(path)
      for (const path of previous?.modifiedFiles ?? []) edited.add(path)
    }
    for (const block of message.blocks) {
      if (message.role === 'assistant' && block.type === 'tool_use') {
        if (pending.has(block.id)) throw new Error('摘要工具调用 ID 重复')
        const args = block.input as Record<string, unknown> | undefined
        const path = args?.file_path ?? args?.path
        pending.set(block.id, {
          name: block.name.toLowerCase(),
          path: typeof path === 'string' && path.trim() ? path : undefined
        })
      }
      if (message.role !== 'tool' || block.type !== 'tool_result') continue
      const call = pending.get(block.callId)
      if (!call) throw new Error('摘要工具结果缺少调用来源')
      pending.delete(block.callId)
      if (!call.path || block.isError !== false) continue
      switch (call.name) {
        case 'read':
          read.add(call.path)
          break
        case 'write':
          written.add(call.path)
          break
        case 'edit':
          edited.add(call.path)
          break
      }
    }
  }
  const modified = new Set([...edited, ...written])
  const readOnly = [...read].filter(f => !modified.has(f)).sort()
  const modifiedFiles = [...modified].sort()
  return { readFiles: readOnly, modifiedFiles }
}
