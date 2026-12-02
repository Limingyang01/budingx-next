// SP011 任务域（design §5）：纯状态机、依赖 readiness、租约与核验规则。
// 所有函数不读写磁盘；store 负责加锁、CAS 与持久化。
import { randomUUID } from 'node:crypto'
import {
  TeamError,
  type TaskReadiness,
  type TeamLease,
  type TeamRole,
  type TeamTask
} from './types.js'

export type TaskGraph = ReadonlyMap<string, TeamTask>

export function buildTaskGraph(tasks: readonly TeamTask[]): Map<string, TeamTask> {
  return new Map(tasks.map((task) => [task.id, task]))
}

/** 依赖图环检测：返回参与环的 id 路径；无环返回 undefined。 */
export function findDependencyCycle(tasks: readonly TeamTask[]): string[] | undefined {
  const byId = buildTaskGraph(tasks)
  const visiting = new Set<string>()
  const done = new Set<string>()
  const stack: string[] = []

  function visit(id: string): string[] | undefined {
    if (done.has(id)) return undefined
    if (visiting.has(id)) {
      const start = stack.indexOf(id)
      return [...stack.slice(start), id]
    }
    visiting.add(id)
    stack.push(id)
    const task = byId.get(id)
    for (const dependency of task?.dependsOn ?? []) {
      const cycle = visit(dependency)
      if (cycle) return cycle
    }
    stack.pop()
    visiting.delete(id)
    done.add(id)
    return undefined
  }

  for (const task of tasks) {
    const cycle = visit(task.id)
    if (cycle) return cycle
  }
  return undefined
}

export function assertAcyclic(tasks: readonly TeamTask[]): void {
  const cycle = findDependencyCycle(tasks)
  if (cycle) {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `任务依赖存在环：${cycle.join(' → ')}`, { cycle })
  }
}

export function taskReadiness(task: TeamTask, graph: TaskGraph): {
  state: TaskReadiness
  waiting: string[]
  blocked: string[]
} {
  const waiting: string[] = []
  const blocked: string[] = []
  for (const dependencyId of task.dependsOn) {
    const dependency = graph.get(dependencyId)
    if (!dependency) {
      blocked.push(dependencyId)
      continue
    }
    if (dependency.status === 'failed' || dependency.status === 'cancelled') {
      blocked.push(dependencyId)
    } else if (dependency.status !== 'done') {
      waiting.push(dependencyId)
    }
  }
  if (blocked.length > 0) return { state: 'blocked', waiting, blocked }
  if (waiting.length > 0) return { state: 'waiting', waiting, blocked }
  return { state: 'ready', waiting, blocked }
}

function leaseIsValid(lease: TeamLease | undefined, now: number): lease is TeamLease {
  return lease !== undefined && lease.expiresAt > now
}

export function createLease(memberId: string, now: number, ttlMs: number, attempt: number): TeamLease {
  return {
    id: randomUUID(),
    memberId,
    kind: 'work',
    acquiredAt: now,
    renewedAt: now,
    expiresAt: now + ttlMs,
    attempt
  }
}

/** 认领：pending + 无有效租约 + readiness ready + assignee 匹配。 */
export function claimTask(
  task: TeamTask,
  memberId: string,
  now: number,
  ttlMs: number,
  workspace?: TeamTask['workspace']
): TeamTask {
  if (task.status === 'in_progress' || task.status === 'review') {
    throw new TeamError('TEAM_CLAIMED', `任务已被占用：${task.id}`, { status: task.status })
  }
  if (task.status !== 'pending') {
    throw new TeamError('TEAM_CLAIMED', `任务不可认领（状态 ${task.status}）：${task.id}`)
  }
  if (leaseIsValid(task.lease, now)) {
    throw new TeamError('TEAM_CLAIMED', `任务仍有有效租约：${task.id}`)
  }
  if (task.assignee && task.assignee !== memberId) {
    throw new TeamError('TEAM_FORBIDDEN', `任务已指派给 ${task.assignee}：${task.id}`)
  }
  task.status = 'in_progress'
  task.lease = createLease(memberId, now, ttlMs, task.progress.attempts + 1)
  task.progress.attempts += 1
  if (workspace) task.workspace = workspace
  task.updatedAt = now
  delete task.lastError
  return task
}

function assertLease(task: TeamTask, memberId: string, leaseId: string | undefined, now: number): void {
  const lease = task.lease
  if (!lease || lease.memberId !== memberId || (leaseId !== undefined && lease.id !== leaseId) ||
    lease.expiresAt <= now) {
    throw new TeamError('TEAM_LEASE_LOST', `任务租约已失效或不属于当前成员：${task.id}`, {
      status: task.status,
      leaseId: lease?.id
    })
  }
}

export function renewTaskLease(
  task: TeamTask,
  memberId: string,
  leaseId: string,
  now: number,
  ttlMs: number
): TeamTask {
  assertLease(task, memberId, leaseId, now)
  task.lease!.renewedAt = now
  task.lease!.expiresAt = now + ttlMs
  task.updatedAt = now
  return task
}

export function updateTaskProgress(
  task: TeamTask,
  memberId: string,
  leaseId: string,
  note: string,
  now: number,
  ttlMs: number
): TeamTask {
  assertLease(task, memberId, leaseId, now)
  if (task.status !== 'in_progress') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `任务不在执行中：${task.id}`, { status: task.status })
  }
  task.lease!.renewedAt = now
  task.lease!.expiresAt = now + ttlMs
  if (note.trim()) task.progress.notes.push({ at: now, by: memberId, text: note.trim().slice(0, 2000) })
  task.updatedAt = now
  return task
}

export type SubmissionInput = {
  id: string
  summary: string
  commit?: string
  branch?: string
  tests?: Array<{ command: string; exitCode: number; note?: string }>
}

export function submitTask(
  task: TeamTask,
  memberId: string,
  leaseId: string,
  submission: SubmissionInput,
  now: number
): { task: TeamTask; duplicate: boolean } {
  const prior = task.submission
  if (prior?.id === submission.id) {
    // Older records predate lease receipts. Only their recorded submitter may
    // retry, and a fresh active lease cannot reuse the old ID.
    const legacyRetry = prior.leaseId === undefined && task.status !== 'in_progress'
    if (prior.by === memberId && (prior.leaseId === leaseId || legacyRetry)) return { task, duplicate: true }
    throw new TeamError('TEAM_ALREADY_SUBMITTED', '请为新的提交使用新的 submission_id')
  }
  if (task.retiredSubmissionIds?.includes(submission.id)) {
    throw new TeamError('TEAM_ALREADY_SUBMITTED', '请为新的提交使用新的 submission_id')
  }
  if (task.status !== 'in_progress') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `任务不在执行中，无法提交：${task.id}`, { status: task.status })
  }
  assertLease(task, memberId, leaseId, now)
  if (!submission.id || !submission.summary.trim()) {
    throw new TeamError('TEAM_INVALID_ARGUMENT', '提交需要 id 与非空 summary')
  }
  if (prior) (task.retiredSubmissionIds ??= []).push(prior.id)
  task.status = 'review'
  delete task.verification
  task.submission = {
    id: submission.id,
    leaseId,
    by: memberId,
    at: now,
    summary: submission.summary.trim().slice(0, 4000),
    ...(submission.commit ? { commit: submission.commit } : {}),
    ...(submission.branch ? { branch: submission.branch } : {}),
    ...(submission.tests ? { tests: submission.tests } : {})
  }
  delete task.lease
  task.updatedAt = now
  return { task, duplicate: false }
}

export type VerificationInput = {
  submissionId: string
  verdict: 'accepted' | 'rejected'
  evidence: string
  command?: string
  exitCode?: number
}

export function verifyTask(
  task: TeamTask,
  actor: string,
  role: TeamRole,
  verification: VerificationInput,
  now: number
): { task: TeamTask; duplicate: boolean } {
  const prior = task.verification
  if (task.status === 'done' && prior && prior.submissionId === verification.submissionId &&
    prior.verdict === verification.verdict) {
    return { task, duplicate: true }
  }
  if (task.status !== 'review' || !task.submission) {
    throw new TeamError('TEAM_ALREADY_VERIFIED', `任务不在待核验状态：${task.id}`, { status: task.status })
  }
  if (task.submission.id !== verification.submissionId) {
    throw new TeamError('TEAM_INVALID_ARGUMENT', '核验的提交与任务当前提交不一致')
  }
  if (role !== 'lead' && role !== 'reviewer') {
    throw new TeamError('TEAM_NOT_REVIEWER', '只有 lead 或 reviewer 可以核验')
  }
  if (actor === task.submission.by) {
    throw new TeamError('TEAM_NOT_REVIEWER', '不能核验自己的提交')
  }
  if (task.verifier && actor !== task.verifier && role !== 'lead') {
    throw new TeamError('TEAM_NOT_REVIEWER', `任务已指定核验人 ${task.verifier}`)
  }
  if (!verification.evidence.trim()) {
    throw new TeamError('TEAM_INVALID_ARGUMENT', '核验需要证据说明')
  }
  task.verification = {
    submissionId: verification.submissionId,
    by: actor,
    at: now,
    verdict: verification.verdict,
    evidence: verification.evidence.trim().slice(0, 4000),
    ...(verification.command ? { command: verification.command } : {}),
    ...(verification.exitCode !== undefined ? { exitCode: verification.exitCode } : {})
  }
  if (verification.verdict === 'accepted') {
    task.status = 'done'
  } else {
    task.status = 'pending'
    task.lastError = { code: 'TEAM_VERIFY_REJECTED', message: verification.evidence.trim().slice(0, 500), at: now }
  }
  task.updatedAt = now
  return { task, duplicate: false }
}

export function cancelTask(
  task: TeamTask,
  actor: string,
  role: TeamRole,
  reason: string,
  now: number
): TeamTask {
  if (task.status === 'cancelled') return task
  if (task.status === 'done') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `已完成任务不能取消：${task.id}`)
  }
  const allowed = role === 'lead' || actor === task.createdBy || (task.lease !== undefined && task.lease.memberId === actor)
  if (!allowed) throw new TeamError('TEAM_FORBIDDEN', '无权取消该任务')
  task.status = 'cancelled'
  delete task.lease
  task.updatedAt = now
  if (reason.trim()) task.progress.notes.push({ at: now, by: actor, text: `取消：${reason.trim().slice(0, 500)}` })
  return task
}

export function reopenTask(task: TeamTask, actor: string, role: TeamRole, now: number): TeamTask {
  if (role !== 'lead') throw new TeamError('TEAM_FORBIDDEN', '只有 lead 可以重新打开任务')
  if (task.status !== 'done' && task.status !== 'failed' && task.status !== 'cancelled') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `任务当前状态不能重新打开：${task.status}`)
  }
  task.status = 'pending'
  delete task.lease
  if (task.submission) (task.retiredSubmissionIds ??= []).push(task.submission.id)
  delete task.submission
  delete task.verification
  delete task.lastError
  task.progress.notes.push({ at: now, by: actor, text: '重新打开任务' })
  task.updatedAt = now
  return task
}

/** 租约过期回收：任务回 pending，保留 attempts、submission 与工作树记录。 */
export function recoverExpiredLease(task: TeamTask, now: number): boolean {
  if (!task.lease || task.lease.expiresAt > now) return false
  task.progress.notes.push({
    at: now,
    by: 'system',
    text: `租约过期：原持有者 ${task.lease.memberId}`
  })
  delete task.lease
  task.status = 'pending'
  task.updatedAt = now
  return true
}
