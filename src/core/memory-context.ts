import type { Usage } from './events.js'
import type { ReasoningEffort } from './provider.js'

export type MemorySnapshot = {
  mode?: 'stable' | 'refresh' | 'per-turn'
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
  source: 'user-message' | 'user-evidence' | 'user-url' | 'web-fetch'
  preview: string
  available: () => boolean
  commit: (signal: AbortSignal) => Promise<void>
}

/** Live, host-owned evidence only. Never reconstructed from the transcript. */
export type MemoryEvidence = {
  inputs: readonly string[]
  webFetch: readonly string[]
}

/** Only the main runtime can supply these ports. The model cannot impersonate the source. */
export interface SessionMemory {
  snapshot(limit: number, turnId?: string, query?: string): MemorySnapshot | undefined
  declines?(text: string): boolean
  propose(text: string, turnId: string): MemoryCandidate | undefined
  suggest?(input: unknown, turnId: string, evidence: MemoryEvidence): MemoryCandidate | undefined
  record(action: string, reason?: string): void
}

export type RequestCheckpoint = {
  model: string
  effort?: ReasoningEffort
  systemHash: string
  toolsHash: string
  toolNames: string[]
  memoryHash?: string
  memoryMode?: MemorySnapshot['mode']
  /** Zero-based position among non-system messages in the Core request. */
  memoryIndex?: number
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
