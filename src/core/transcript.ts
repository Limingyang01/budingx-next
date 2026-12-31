// Session transcript port (SP005 design §5, AC SR-01/SR-08).
//
// Core declares the port so the session loop can persist a transcript without
// importing storage (module boundary rule: core may not import storage).
// The storage module implements it against the filesystem.
//
// The three tool_step statuses are the "no blind replay" mechanism:
//   completed   - the side effect finished successfully
//   failed      - the tool reported a failure
//   needs_review - the outcome is unknown (interrupted); a human must check
import type { ChangeRecordSummary, ErrorInfo, Message, MessageBlock, TurnOutcome, Usage } from './events.js'
import type { PermissionMode } from './permissions.js'
import type { RequestCheckpoint } from './memory-context.js'

/** Tool step outcome recorded in the transcript. */
export type ToolStepStatus = 'completed' | 'failed' | 'needs_review'
export type SessionWorktreeBinding = { path: string; branch: string; baseBranch: string; originalCwd?: string }

export type TranscriptRecord =
  | {
      type: 'session_started'
      ts: string
      schemaVersion: number
      sessionId: string
      title?: string
      workspaceId?: string
      forkedFrom?: { sessionId: string; messageId?: string }
      /** Number of copied records immediately after this header, already billed to an ancestor. */
      inheritedRecords?: number
    }
  | {
      type: 'message'
      ts: string
      id: string
      checkpointTurnId?: string
      parentId?: string
      branchSummary?: { fromSessionId: string; fromLeafId: string; commonAncestorId?: string }
      role: Message['role']
      blocks: MessageBlock[]
      notificationDisplay?: string
      /** SP007 RD-16：assistant 消息所属模型（/stats 按模型聚合；旧转录缺省 unknown 桶）。 */
      model?: string
      effort?: string
      /** SP007 RD-04：assistant 消息本次请求用量（/stats 按模型按日累加；旧转录缺省不计）。 */
      usage?: Usage
    }
  | {
      type: 'turn'
      ts: string
      turnId: string
      outcome: TurnOutcome
      /** The live session rolled back this turn. Keep its audit and usage records only. */
      discardTurn?: boolean
      requestCheckpoints?: RequestCheckpoint[]
      error?: ErrorInfo
      usage?: Usage
    }
  | {
      type: 'tool_step'
      ts: string
      turnId: string
      callId: string
      name: string
      status: ToolStepStatus
      detail?: string
    }
  | {
      type: 'model_attempt'
      ts: string
      turnId: string
      model: string
      outcome: 'context_overflow' | 'length' | 'summary_failed'
      blocks: MessageBlock[]
      error?: ErrorInfo
      usage?: Usage
    }
  | {
      type: 'compaction'
      reason?: 'clear' | 'rewind'
      version?: number
      /** null when manual compaction consumed the only completed turn. */
      firstKeptEntryId?: string | null
      tokensBefore?: number
      tokensAfter?: number
      summaryModel?: string
      usage?: Usage
      readFiles?: string[]
      modifiedFiles?: string[]
      details?: Record<string, unknown>
      ts: string
      turnId: string
      /** Message ids removed by this compaction. */
      droppedIds: string[]
      /** Full ordered id list after compaction, including synthetic ids. */
      order: string[]
      /** Payloads for ids that were synthesised by the compactor. */
      synthetic: { id: string; role: Message['role']; blocks: MessageBlock[] }[]
    }
  | { type: 'note'; ts: string; text: string }
  | { type: 'permission_mode'; ts: string; mode: PermissionMode }
  | { type: 'change_set'; ts: string; changes: ChangeRecordSummary[] }
  | { type: 'worktree_binding'; ts: string; binding?: SessionWorktreeBinding; originBranch: string }

export type TranscriptRead = {
  records: TranscriptRecord[]
  /** Lines that could not be parsed; the original file is kept untouched. */
  corruptLines: number
  /** The file declares a schema version newer than this build supports. */
  unsupported: boolean
  /** The declared schema version, when present. */
  schemaVersion?: number
}

/**
 * Port used by the session loop. Core only appends; it never reads back to
 * drive execution, so a restored session can never replay a side effect.
 */
export interface SessionTranscript {
  append(record: TranscriptRecord): void
  read(): TranscriptRead
  directory(): string
}
