import type { Usage } from './events.js'
import type { ReasoningEffort } from './provider.js'

export type MemorySnapshot = {
  content: string
  hash: string
  tokens: number
  workingTokens: number
  entries: { scope: string; id: string; reason: string }[]
  version: number
  createdAt: string
  count: number
  reason: string
  truncated: boolean
}

export type MemoryCandidate = {
  action: 'memory_write' | 'memory_update'
  scope: 'project' | 'daily'
  preview: string
  commit: (signal: AbortSignal) => Promise<void>
}

/** Only the main runtime can supply these ports. The model cannot impersonate the source. */
export interface SessionMemory {
  snapshot(limit: number, turnId?: string, query?: string): MemorySnapshot | undefined
  propose(text: string, turnId: string): MemoryCandidate | undefined
  record(action: string, reason?: string): void
}

export type RequestCheckpoint = {
  model: string
  effort?: ReasoningEffort
  systemHash: string
  toolsHash: string
  toolNames: string[]
  memoryHash?: string
  memoryTokens: number
  memoryCount: number
  memoryEntries?: MemorySnapshot['entries']
  memoryReason?: string
  memoryVersion?: number
  memoryCreatedAt?: string
  inputTokens?: number
  usage?: Usage
  source: 'local' | 'provider-anchor'
  pressure: number
  estimatedTokens: number
  reservedOutputTokens: number
  breakdown: {kind: string; tokens: number}[]
}
