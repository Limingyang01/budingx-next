// SP011 团队层：数据结构、错误码与常量（design §4）。
// 团队层允许文件 IO 与子进程，不依赖 tui/host（scripts/checks/module-boundaries.mjs）。
import type { PermissionMode } from '../core/permissions.js'

export const TEAM_SCHEMA = 1
export const TEAM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const MEMBER_ID_PATTERN = /^m-[a-z0-9][a-z0-9_-]{0,31}$/
export const TASK_ID_PATTERN = /^t-[0-9]{1,6}$/

export const DEFAULT_MAX_MEMBERS = 5
export const DEFAULT_MAX_RUNNING = 3
export const DEFAULT_LEASE_TTL_MS = 120_000
export const MAX_MESSAGE_BYTES = 4 * 1024

export type TeamRole = 'lead' | 'worker' | 'reviewer'
export type TeamStatus = 'active' | 'paused' | 'closed'
export type MemberStatus = 'starting' | 'idle' | 'running' | 'failed' | 'lost' | 'stopped'
export type TaskStatus = 'pending' | 'in_progress' | 'review' | 'done' | 'failed' | 'cancelled'
export type TaskReadiness = 'ready' | 'waiting' | 'blocked'

export type TeamLimits = {
  maxMembers: number
  maxRunning: number
  /** 团队 token 预算；缺省表示不设团队级上限。 */
  tokenBudget?: number
  /** Absence uses the default; an explicit unlimited setting is retained. */
  tokenBudgetMode?: 'default' | 'unlimited'
  leaseTtlMs: number
}

export type TeamHostInfo = {
  pid: number
  hostId: string
  workspaceRoot: string
  originBranch?: string
}

export type MemberWorktree = { path: string; branch: string; baseBranch: string }
export type MemberReviewCheckout = { taskId: string; path: string; commit: string }

export type MemberRecord = {
  workspacePending?: boolean
  id: string
  name: string
  role: TeamRole
  status: MemberStatus
  mode: PermissionMode
  agentId?: string
  sessionId?: string
  incarnation: number
  worktree?: MemberWorktree
  review?: MemberReviewCheckout
  /** 成员简报（用于重启后 /team resume 重建）。 */
  prompt?: string
  joinedAt: number
  lastSeenAt: number
  usage: { tokens: number; toolUses: number }
  error?: string
}

export type TeamRecord = {
  schema: number
  id: string
  name: string
  slug: string
  createdAt: number
  updatedAt: number
  revision: number
  status: TeamStatus
  host: TeamHostInfo
  lead: { memberId: string; sessionId: string }
  limits: TeamLimits
  usage: { tokens: number; tasks: number }
  counters: { nextTask: number }
  members: MemberRecord[]
}

export type TeamLease = {
  id: string
  memberId: string
  kind: 'work'
  acquiredAt: number
  renewedAt: number
  expiresAt: number
  attempt: number
}

export type TaskNote = { at: number; by: string; text: string }

export type TeamTask = {
  schema: number
  id: string
  teamId: string
  revision: number
  subject: string
  description: string
  status: TaskStatus
  createdBy: string
  createdAt: number
  updatedAt: number
  assignee?: string
  verifier?: string
  dependsOn: string[]
  blocks: string[]
  lease?: TeamLease
  workspace?: { memberId: string; path: string; branch?: string }
  progress: { attempts: number; notes: TaskNote[] }
  retiredSubmissionIds?: string[]
  submission?: {
    leaseId?: string
    id: string
    by: string
    at: number
    summary: string
    commit?: string
    branch?: string
    tests?: Array<{ command: string; exitCode: number; note?: string }>
  }
  verification?: {
    submissionId: string
    by: string
    at: number
    verdict: 'accepted' | 'rejected'
    evidence: string
    command?: string
    exitCode?: number
  }
  lastError?: { code: string; message: string; at: number }
}

export type TeamMessageKind = 'note' | 'question' | 'answer' | 'handoff' | 'system'

export type TeamMessage = {
  schema: number
  id: string
  seq: number
  teamId: string
  from: string
  to: string
  broadcastId?: string
  kind: TeamMessageKind
  text: string
  refs?: { taskId?: string; commit?: string; path?: string }
  createdAt: number
}

export type TeamEventType =
  | 'team_created'
  | 'team_updated'
  | 'team_closed'
  | 'member_added'
  | 'member_status'
  | 'member_removed'
  | 'task_created'
  | 'task_claimed'
  | 'task_updated'
  | 'task_submitted'
  | 'task_verified'
  | 'task_cancelled'
  | 'task_merged'
  | 'worktree_removed'
  | 'review_removed'
  | 'lease_expired'
  | 'lock_taken_over'
  | 'budget_exhausted'
  | 'team_reaped'
  | 'message_sent'
  | 'message_corrupt_line'

export type TeamEvent = {
  at: number
  type: TeamEventType
  teamId: string
  memberId?: string
  taskId?: string
  detail?: string
}

export type TeamErrorCode =
  | 'TEAM_NOT_FOUND'
  | 'TEAM_NAME_INVALID'
  | 'TEAM_NAME_TAKEN'
  | 'TEAM_SCHEMA_UNSUPPORTED'
  | 'TEAM_CORRUPT'
  | 'TEAM_BUSY'
  | 'TEAM_FOREIGN_HOST'
  | 'TEAM_STALE_REVISION'
  | 'TEAM_MEMBER_NOT_FOUND'
  | 'TEAM_MEMBER_EXISTS'
  | 'TEAM_FORBIDDEN'
  | 'TEAM_LIMIT'
  | 'TEAM_CONCURRENCY'
  | 'TEAM_NOT_READY'
  | 'TEAM_BLOCKED'
  | 'TEAM_CLAIMED'
  | 'TEAM_DUPLICATE_TASK'
  | 'TEAM_LEASE_LOST'
  | 'TEAM_NOT_REVIEWER'
  | 'TEAM_ALREADY_VERIFIED'
  | 'TEAM_ALREADY_SUBMITTED'
  | 'TEAM_NO_CHANGES'
  | 'TEAM_APPROVAL_TIMEOUT'
  | 'TEAM_INVALID_ARGUMENT'
  | 'WORKTREE_UNAVAILABLE'
  | 'WORKTREE_CONFLICT'

export class TeamError extends Error {
  readonly code: TeamErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: TeamErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'TeamError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

export function isTeamError(value: unknown): value is TeamError {
  return value instanceof TeamError
}

export function assertTeamId(teamId: string): string {
  if (!TEAM_ID_PATTERN.test(teamId)) {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `非法团队 ID：${JSON.stringify(teamId)}`)
  }
  return teamId
}

export function assertMemberId(memberId: string): string {
  if (!MEMBER_ID_PATTERN.test(memberId)) {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `非法成员 ID：${JSON.stringify(memberId)}`)
  }
  return memberId
}
