// SP011 团队存储（design §4）：一团队一目录，团队文档 + 任务/邮箱/游标/事件。
// 写操作统一走「团队锁 → 读 → 校验 revision/租约 → 原子写 → 释放」。
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { writeJsonAtomic } from '../storage/atomic.js'
import { appendPrivateLine, ensurePrivateDirectory } from '../storage/private-file.js'
import { teamDir, teamsDir } from '../storage/paths.js'
import { realPathOf } from '../workspace/paths.js'
import { acquireTeamLock, type TeamLockOptions } from './lock.js'
import {
  assertAcyclic,
  buildTaskGraph,
  cancelTask as cancelTaskDomain,
  claimTask as claimTaskDomain,
  recoverExpiredLease,
  reopenTask as reopenTaskDomain,
  renewTaskLease as renewTaskLeaseDomain,
  submitTask as submitTaskDomain,
  taskReadiness,
  updateTaskProgress as updateTaskProgressDomain,
  verifyTask as verifyTaskDomain,
  type SubmissionInput,
  type VerificationInput
} from './domain.js'
import {
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_MAX_MEMBERS,
  DEFAULT_MAX_RUNNING,
  MAX_MESSAGE_BYTES,
  MEMBER_ID_PATTERN,
  TASK_ID_PATTERN,
  TEAM_ID_PATTERN,
  TEAM_SCHEMA,
  TeamError,
  type MemberRecord,
  type TaskNote,
  type TeamEvent,
  type TeamEventType,
  type TeamLimits,
  type TeamMessage,
  type TeamMessageKind,
  type TeamRecord,
  type TeamRole,
  type TeamTask
} from './types.js'
import type { PermissionMode } from '../core/permissions.js'

export const TEAM_FILE = 'team.json'
export const EVENTS_FILE = 'events.jsonl'
export const TASKS_DIR = 'tasks'
export const MAILBOX_DIR = 'mailbox'
export const CURSORS_DIR = 'cursors'

export type NewTeamInput = {
  name: string
  leadSessionId: string
  workspaceRoot: string
  originBranch?: string
  leadMode?: PermissionMode
  limits?: Partial<TeamLimits>
  hostId?: string
  pid?: number
}

export type NewTaskInput = {
  subject: string
  description?: string
  createdBy: string
  dependsOn?: string[]
  assignee?: string
  verifier?: string
}

export type TaskUpdateContext = {
  team: TeamRecord
  tasks: TeamTask[]
}

export type TeamStoreOptions = {
  home?: string
  now?: () => number
  hostId?: string
  lock?: TeamLockOptions
  onEvent?: (type: TeamEventType) => void
}

export type UpdateTeamOptions = {
  ifRevision?: number
}

export type UpdateTaskOptions = {
  ifRevision?: number
}

export type ClaimOptions = {
  workspace?: TeamTask['workspace']
}

export type SendMessageInput = {
  from: string
  to: string
  kind?: TeamMessageKind
  text: string
  refs?: TeamMessage['refs']
}

export type InboxOptions = {
  /** lead 审计读取其他成员收件箱；成员只能读自己。 */
  member?: string
  afterSeq?: number
  limit?: number
}

export type InboxResult = {
  messages: TeamMessage[]
  cursor: number
  hasMore: boolean
  latestSeq?: number
}

export interface TeamStore {
  readonly root: string
  teamPath(teamId: string): string
  removeTeamWithCheckouts(teamId: string, operation: (team: TeamRecord, checkpoint: (memberId: string, kind: 'member' | 'review') => void) => Promise<void>): Promise<void>
  listTeams(): TeamRecord[]
  createTeam(input: NewTeamInput): Promise<TeamRecord>
  readTeam(teamId: string): TeamRecord
  updateTeam(teamId: string, mutate: (team: TeamRecord) => void, options?: UpdateTeamOptions): Promise<TeamRecord>
  appendEvent(teamId: string, event: Omit<TeamEvent, 'at' | 'teamId'>): Promise<TeamEvent>
  readEvents(teamId: string, limit?: number): TeamEvent[]
  taskPath(teamId: string, taskId: string): string
  listTasks(teamId: string): TeamTask[]
  readTask(teamId: string, taskId: string): TeamTask
  createTask(teamId: string, input: NewTaskInput): Promise<TeamTask>
  updateTask(
    teamId: string,
    taskId: string,
    mutate: (task: TeamTask, context: TaskUpdateContext) => void,
    options?: UpdateTaskOptions
  ): Promise<TeamTask>
  claimTask(teamId: string, taskId: string, memberId: string, options?: ClaimOptions): Promise<TeamTask>
  renewTaskLease(teamId: string, taskId: string, memberId: string, leaseId: string): Promise<TeamTask>
  updateTaskProgress(teamId: string, taskId: string, memberId: string, leaseId: string, note: string): Promise<TeamTask>
  submitTask(
    teamId: string,
    taskId: string,
    memberId: string,
    leaseId: string,
    submission: SubmissionInput
  ): Promise<{ task: TeamTask; duplicate: boolean }>
  verifyTask(
    teamId: string,
    taskId: string,
    actor: string,
    verification: VerificationInput
  ): Promise<{ task: TeamTask; duplicate: boolean }>
  cancelTask(teamId: string, taskId: string, actor: string, reason: string): Promise<TeamTask>
  cancelTaskWithOwner(teamId: string, taskId: string, actor: string, reason: string): Promise<{ task: TeamTask; ownerId?: string }>
  reopenTask(teamId: string, taskId: string, actor: string): Promise<TeamTask>
  recoverExpiredLeases(teamId: string): Promise<TeamTask[]>
  sendMessage(teamId: string, input: SendMessageInput): Promise<{ messages: TeamMessage[]; broadcastId?: string }>
  readInbox(teamId: string, readerId: string, options?: InboxOptions): InboxResult
  ackMessages(teamId: string, readerId: string, upToSeq: number): Promise<number>
}

/** 团队名 → 目录 slug；无法转写时使用名字哈希，保证唯一可寻址。 */
export function teamSlug(name: string): string {
  const normalized = name.trim().toLowerCase()
  if (!normalized) throw new TeamError('TEAM_NAME_INVALID', '团队名不能为空')
  const transliterated = normalized
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+/, '')
    .replace(/[-_]+$/, '')
  if (transliterated && transliterated.length <= 32) return transliterated
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 12)
  return `team-${digest}`
}

export function normalizeTeamLimits(input: Partial<TeamLimits> = {}): TeamLimits {
  const maxMembers = input.maxMembers ?? DEFAULT_MAX_MEMBERS
  const maxRunning = input.maxRunning ?? Math.min(DEFAULT_MAX_RUNNING, maxMembers)
  const leaseTtlMs = input.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS
  for (const [key, value] of Object.entries({ maxMembers, maxRunning, leaseTtlMs })) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', `团队限额 ${key} 必须是正整数`)
    }
  }
  if (maxMembers > 50) throw new TeamError('TEAM_INVALID_ARGUMENT', 'maxMembers 不能超过 50')
  if (maxRunning > maxMembers) throw new TeamError('TEAM_INVALID_ARGUMENT', 'maxRunning 不能超过 maxMembers')
  if (leaseTtlMs < 1_000) throw new TeamError('TEAM_INVALID_ARGUMENT', 'leaseTtlMs 不能小于 1000')
  const limits: TeamLimits = { maxMembers, maxRunning, leaseTtlMs }
  if (input.tokenBudgetMode !== undefined) {
    if (!['default', 'unlimited'].includes(input.tokenBudgetMode) || input.tokenBudget !== undefined) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', '请选择默认、无上限或具体 token 上限之一')
    }
    if (input.tokenBudgetMode === 'unlimited') limits.tokenBudgetMode = 'unlimited'
  }
  if (input.tokenBudget !== undefined) {
    if (!Number.isSafeInteger(input.tokenBudget) || input.tokenBudget <= 0) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', 'tokenBudget 必须是正整数')
    }
    limits.tokenBudget = input.tokenBudget
  }
  return limits
}

function readTeamFile(file: string, teamId: string): TeamRecord {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new TeamError('TEAM_NOT_FOUND', `团队不存在：${teamId}`)
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new TeamError('TEAM_CORRUPT', `团队文件不是合法 JSON：${file}`)
  }
  const record = parsed as Partial<TeamRecord>
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    throw new TeamError('TEAM_CORRUPT', `团队文件结构无效：${file}`)
  }
  if (record.schema !== TEAM_SCHEMA) {
    throw new TeamError('TEAM_SCHEMA_UNSUPPORTED', `团队 schema 不支持：${String(record.schema)}（期望 ${TEAM_SCHEMA}）`)
  }
  if (typeof record.id !== 'string' || !TEAM_ID_PATTERN.test(record.id) || record.id !== teamId) {
    throw new TeamError('TEAM_CORRUPT', `团队 ID 与目录不符：${file}`)
  }
  if (!Array.isArray(record.members) || typeof record.revision !== 'number' ||
    typeof record.updatedAt !== 'number' || typeof record.createdAt !== 'number') {
    throw new TeamError('TEAM_CORRUPT', `团队文件缺少必需字段：${file}`)
  }
  for (const member of record.members as MemberRecord[]) {
    if (typeof member.id !== 'string' || !MEMBER_ID_PATTERN.test(member.id)) {
      throw new TeamError('TEAM_CORRUPT', `成员 ID 非法：${file}`)
    }
  }
  return record as TeamRecord
}

function readTaskFile(file: string, teamId: string, taskId: string): TeamTask {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new TeamError('TEAM_NOT_FOUND', `任务不存在：${taskId}`)
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new TeamError('TEAM_CORRUPT', `任务文件不是合法 JSON：${file}`)
  }
  const task = parsed as Partial<TeamTask>
  if (typeof task !== 'object' || task === null || task.schema !== TEAM_SCHEMA) {
    throw new TeamError('TEAM_SCHEMA_UNSUPPORTED', `任务 schema 不支持：${file}`)
  }
  if (task.id !== taskId || task.teamId !== teamId || typeof task.revision !== 'number') {
    throw new TeamError('TEAM_CORRUPT', `任务 ID/团队不符：${file}`)
  }
  if (typeof task.subject !== 'string' || !Array.isArray(task.dependsOn) ||
    !Array.isArray(task.blocks) || !Array.isArray(task.progress?.notes)) {
    throw new TeamError('TEAM_CORRUPT', `任务文件缺少必需字段：${file}`)
  }
  return task as TeamTask
}

function normalizedTaskSubject(subject: string): string {
  return subject.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

function assertUniqueActiveTaskSubject(subject: string, tasks: TeamTask[], excludedTaskId?: string): void {
  const normalized = normalizedTaskSubject(subject)
  const existing = tasks.find((task) =>
    task.id !== excludedTaskId &&
    (task.status === 'pending' || task.status === 'in_progress' || task.status === 'review') &&
    normalizedTaskSubject(task.subject) === normalized
  )
  if (existing) {
    throw new TeamError(
      'TEAM_DUPLICATE_TASK',
      `团队已有同标题的活动任务 ${existing.id}。请查看该任务并协调范围，或给不同范围使用具体标题。`,
      { taskId: existing.id, status: existing.status }
    )
  }
}

export function createTeamStore(options: TeamStoreOptions = {}): TeamStore {
  const home = options.home
  const now = options.now ?? Date.now
  const hostId = options.hostId ?? hostname()
  const root = teamsDir(home)
  const lockOptions = options.lock ?? {}

  const teamPath = (teamId: string): string => {
    if (!TEAM_ID_PATTERN.test(teamId)) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', `非法团队 ID：${JSON.stringify(teamId)}`)
    }
    return teamDir(teamId, home)
  }

  const taskPath = (teamId: string, taskId: string): string => {
    if (!TASK_ID_PATTERN.test(taskId)) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', `非法任务 ID：${JSON.stringify(taskId)}`)
    }
    return join(teamPath(teamId), TASKS_DIR, `${taskId}.json`)
  }

  function readTeam(teamId: string): TeamRecord {
    return readTeamFile(join(teamPath(teamId), TEAM_FILE), teamId)
  }

  function listTasks(teamId: string): TeamTask[] {
    const directory = join(teamPath(teamId), TASKS_DIR)
    if (!existsSync(directory)) return []
    const tasks: TeamTask[] = []
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const taskId = entry.name.slice(0, -'.json'.length)
      if (!TASK_ID_PATTERN.test(taskId)) continue
      tasks.push(readTaskFile(join(directory, entry.name), teamId, taskId))
    }
    return tasks.sort((a, b) => Number(a.id.slice(2)) - Number(b.id.slice(2)))
  }

  function readTask(teamId: string, taskId: string): TeamTask {
    return readTaskFile(taskPath(teamId, taskId), teamId, taskId)
  }

  const messagePath = (teamId: string, memberId: string): string =>
    join(teamPath(teamId), MAILBOX_DIR, `${memberId}.jsonl`)

  const cursorPath = (teamId: string, memberId: string): string =>
    join(teamPath(teamId), CURSORS_DIR, `${memberId}.json`)

  function readMailboxMessages(teamId: string, memberId: string): TeamMessage[] {
    let text: string
    try {
      text = readFileSync(messagePath(teamId, memberId), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const messages: TeamMessage[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as TeamMessage
        if (parsed?.schema === TEAM_SCHEMA && typeof parsed.id === 'string' &&
          typeof parsed.seq === 'number' && parsed.teamId === teamId) {
          messages.push(parsed)
        }
      } catch {
        // 坏行跳过；读取方继续消费其余消息（design §10）。
      }
    }
    return messages.sort((a, b) => a.seq - b.seq)
  }

  function readCursor(teamId: string, memberId: string): number {
    try {
      const parsed = JSON.parse(readFileSync(cursorPath(teamId, memberId), 'utf8')) as { seq?: unknown }
      return typeof parsed.seq === 'number' && Number.isInteger(parsed.seq) && parsed.seq >= 0 ? parsed.seq : 0
    } catch {
      return 0
    }
  }

  function writeCursor(teamId: string, memberId: string, seq: number): void {
    writeJsonAtomic(cursorPath(teamId, memberId), { seq, updatedAt: now() })
  }

  function listTeams(): TeamRecord[] {
    if (!existsSync(root)) return []
    const teams: TeamRecord[] = []
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (!TEAM_ID_PATTERN.test(entry.name)) continue
      const file = join(root, entry.name, TEAM_FILE)
      if (!existsSync(file)) continue
      teams.push(readTeamFile(file, entry.name))
    }
    return teams.sort((a, b) => a.createdAt - b.createdAt)
  }

  function appendEventLine(directory: string, teamId: string, type: TeamEventType, extra: {
    memberId?: string
    taskId?: string
    detail?: string
  } = {}): TeamEvent {
    const event: TeamEvent = { at: now(), teamId, type, ...extra }
    appendPrivateLine(join(directory, EVENTS_FILE), JSON.stringify(event) + '\n')
    try {
      options.onEvent?.(type)
    } catch {
      // Observing a stored event must not change the operation's result.
    }
    return event
  }

  function memberOf(team: TeamRecord, memberId: string): MemberRecord {
    const member = team.members.find((candidate) => candidate.id === memberId)
    if (!member) throw new TeamError('TEAM_MEMBER_NOT_FOUND', `团队成员不存在：${memberId}`)
    if (member.status === 'stopped' || member.status === 'lost') {
      throw new TeamError('TEAM_FORBIDDEN', `成员已停止或丢失：${memberId}`)
    }
    return member
  }

  async function createTeam(input: NewTeamInput): Promise<TeamRecord> {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new TeamError('TEAM_NAME_INVALID', '团队名不能为空')
    if (name.length > 80) throw new TeamError('TEAM_NAME_INVALID', '团队名不能超过 80 字符')
    if (typeof input.leadSessionId !== 'string' || !input.leadSessionId) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', 'leadSessionId 不能为空')
    }
    if (typeof input.workspaceRoot !== 'string' || !input.workspaceRoot) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', 'workspaceRoot 不能为空')
    }
    const slug = teamSlug(name)
    const limits = normalizeTeamLimits(input.limits)
    ensurePrivateDirectory(root)
    const rootLock = await acquireTeamLock(root, lockOptions)
    try {
      if (listTeams().some((team) => team.slug === slug)) {
        throw new TeamError('TEAM_NAME_TAKEN', `团队名已被使用：${name}`)
      }
      const id = `${slug}-${randomBytes(4).toString('hex')}`
      const directory = join(root, id)
      if (existsSync(directory)) {
        throw new TeamError('TEAM_BUSY', `团队目录已存在，请重试：${id}`)
      }
      ensurePrivateDirectory(directory)
      ensurePrivateDirectory(join(directory, TASKS_DIR))
      ensurePrivateDirectory(join(directory, MAILBOX_DIR))
      ensurePrivateDirectory(join(directory, CURSORS_DIR))
      const timestamp = now()
      const lead: MemberRecord = {
        id: 'm-lead',
        name: 'lead',
        role: 'lead',
        status: 'running',
        mode: input.leadMode ?? 'workspace_edit',
        incarnation: 1,
        joinedAt: timestamp,
        lastSeenAt: timestamp,
        usage: { tokens: 0, toolUses: 0 }
      }
      const team: TeamRecord = {
        schema: TEAM_SCHEMA,
        id,
        name,
        slug,
        createdAt: timestamp,
        updatedAt: timestamp,
        revision: 1,
        status: 'active',
        host: {
          pid: input.pid ?? process.pid,
          hostId: input.hostId ?? hostId,
          workspaceRoot: realPathOf(input.workspaceRoot) ?? input.workspaceRoot,
          ...(input.originBranch ? { originBranch: input.originBranch } : {})
        },
        lead: { memberId: lead.id, sessionId: input.leadSessionId },
        limits,
        usage: { tokens: 0, tasks: 0 },
        counters: { nextTask: 1 },
        members: [lead]
      }
      writeJsonAtomic(join(directory, TEAM_FILE), team)
      appendEventLine(directory, id, 'team_created', { detail: name })
      if (rootLock.tookOver) appendEventLine(directory, id, 'lock_taken_over', { detail: rootLock.path })
      return team
    } finally {
      rootLock.release()
    }
  }

  async function removeTeamWithCheckouts(teamId: string, operation: Parameters<TeamStore['removeTeamWithCheckouts']>[1]) {
    const directory = teamPath(teamId)
    const checkDirectory = (path: string) => {
      if (relative(resolve(root), dirname(resolve(path))) !== '' ||
          lstatSync(root).isSymbolicLink() || lstatSync(dirname(root)).isSymbolicLink() ||
          lstatSync(path).isSymbolicLink() ||
          relative(realpathSync.native(path), join(realpathSync.native(root), basename(path))) !== '') {
        throw new TeamError('TEAM_INVALID_ARGUMENT', '团队目录归属不符')
      }
    }
    checkDirectory(directory)
    const handles = [await acquireTeamLock(root, lockOptions)]
    try {
      const owner = readTeam(teamId)
      // Prevent a competing team from acquiring the same managed checkout while Git removes it.
      // Existing preparations happen outside the lock and must finish before this operation.
      const peers = owner.members.some(member => member.review || member.worktree)
        ? listTeams().filter(peer => peer.host.workspaceRoot === owner.host.workspaceRoot)
        : [owner]
      for (const peer of peers.sort((a,b) => a.id.localeCompare(b.id))) {
        const folder = teamPath(peer.id)
        checkDirectory(folder)
        handles.push(await acquireTeamLock(folder, lockOptions))
        if (readTeam(peer.id).members.some(member => member.workspacePending))
          throw new TeamError('TEAM_BUSY', '团队仍在准备成员工作树，请稍后重试')
      }
      const current = readTeam(teamId)
      await operation(current, (id,kind) => {
        const member = current.members.find(m => m.id === id)!
        if (kind === 'member') delete member.worktree
        else delete member.review
        current.revision++
        current.updatedAt = now()
        writeJsonAtomic(join(directory, TEAM_FILE),current)
      })
      if (current.status !== 'closed' || current.members.some(m => m.worktree || m.review || m.workspacePending) || listTasks(teamId).some(t => t.lease))
        throw new TeamError('TEAM_BUSY','团队状态已变化，请重新确认')
      checkDirectory(directory)
      const retired = join(root,'.removing-' + teamId + '-' + randomUUID())
      renameSync(directory,retired)
      try {
        checkDirectory(retired)
        rmSync(retired,{recursive:true,force:true,maxRetries:4,retryDelay:80})
      } catch(error) {
        // The Git work completed; preserve a discoverable closed record for a cleanup retry.
        if (existsSync(retired)) {
          writeJsonAtomic(join(retired,TEAM_FILE),current)
          renameSync(retired,directory)
        }
        throw error
      }
    } finally {
      for (const handle of handles.reverse()) handle.release()
    }
  }

  async function updateTeam(
    teamId: string,
    mutate: (team: TeamRecord) => void,
    updateOptions: UpdateTeamOptions = {}
  ): Promise<TeamRecord> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      if (handle.tookOver) appendEventLine(directory, teamId, 'lock_taken_over', { detail: handle.path })
      if (updateOptions.ifRevision !== undefined && updateOptions.ifRevision !== team.revision) {
        throw new TeamError('TEAM_STALE_REVISION', `团队已被其他写者更新：${teamId}`, {
          expected: updateOptions.ifRevision,
          current: team.revision
        })
      }
      mutate(team)
      team.revision += 1
      team.updatedAt = now()
      writeJsonAtomic(join(directory, TEAM_FILE), team)
      return team
    } finally {
      handle.release()
    }
  }

  async function appendEvent(
    teamId: string,
    event: Omit<TeamEvent, 'at' | 'teamId'>
  ): Promise<TeamEvent> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      readTeam(teamId)
      const { type, ...extra } = event
      return appendEventLine(directory, teamId, type, extra)
    } finally {
      handle.release()
    }
  }

  function readEvents(teamId: string, limit = 100): TeamEvent[] {
    const file = join(teamPath(teamId), EVENTS_FILE)
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const events: TeamEvent[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as TeamEvent
        if (parsed && typeof parsed.at === 'number' && typeof parsed.type === 'string') events.push(parsed)
      } catch {
        // 事件只用于审计，坏行跳过，不阻塞读取。
      }
    }
    return events.slice(-Math.max(1, limit))
  }

  async function createTask(teamId: string, input: NewTaskInput): Promise<TeamTask> {
    const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
    if (!subject) throw new TeamError('TEAM_INVALID_ARGUMENT', '任务 subject 不能为空')
    if (subject.length > 200) throw new TeamError('TEAM_INVALID_ARGUMENT', '任务 subject 不能超过 200 字符')
    if (typeof input.createdBy !== 'string' || !input.createdBy) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', 'createdBy 不能为空')
    }
    const description = typeof input.description === 'string' ? input.description.trim().slice(0, 10_000) : ''
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, input.createdBy)
      const tasks = listTasks(teamId)
      const known = new Set(tasks.map((task) => task.id))
      const dependsOn = [...new Set(input.dependsOn ?? [])]
      for (const dependency of dependsOn) {
        if (!TASK_ID_PATTERN.test(dependency) || !known.has(dependency)) {
          throw new TeamError('TEAM_INVALID_ARGUMENT', `依赖任务不存在：${dependency}`)
        }
      }
      if (input.assignee !== undefined) memberOf(team, input.assignee)
      if (input.verifier !== undefined) memberOf(team, input.verifier)
      assertUniqueActiveTaskSubject(subject, tasks)
      const taskId = `t-${team.counters.nextTask}`
      if (dependsOn.includes(taskId)) {
        throw new TeamError('TEAM_INVALID_ARGUMENT', '任务不能依赖自己')
      }
      const timestamp = now()
      const notes: TaskNote[] = []
      const task: TeamTask = {
        schema: TEAM_SCHEMA,
        id: taskId,
        teamId,
        revision: 1,
        subject,
        description,
        status: 'pending',
        createdBy: input.createdBy,
        createdAt: timestamp,
        updatedAt: timestamp,
        dependsOn,
        blocks: [],
        progress: { attempts: 0, notes },
        ...(input.assignee ? { assignee: input.assignee } : {}),
        ...(input.verifier ? { verifier: input.verifier } : {})
      }
      for (const dependencyId of dependsOn) {
        const dependency = tasks.find((candidate) => candidate.id === dependencyId)!
        if (!dependency.blocks.includes(taskId)) {
          dependency.blocks.push(taskId)
          dependency.revision += 1
          dependency.updatedAt = timestamp
          writeJsonAtomic(taskPath(teamId, dependency.id), dependency)
        }
      }
      assertAcyclic([...tasks, task])
      team.counters.nextTask += 1
      team.usage.tasks += 1
      team.revision += 1
      team.updatedAt = timestamp
      writeJsonAtomic(taskPath(teamId, taskId), task)
      writeJsonAtomic(join(directory, TEAM_FILE), team)
      appendEventLine(directory, teamId, 'task_created', { memberId: input.createdBy, taskId })
      return task
    } finally {
      handle.release()
    }
  }

  async function updateTask(
    teamId: string,
    taskId: string,
    mutate: (task: TeamTask, context: TaskUpdateContext) => void,
    updateOptions: UpdateTaskOptions = {}
  ): Promise<TeamTask> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      const task = readTask(teamId, taskId)
      if (updateOptions.ifRevision !== undefined && updateOptions.ifRevision !== task.revision) {
        throw new TeamError('TEAM_STALE_REVISION', `任务已被其他写者更新：${taskId}`, {
          expected: updateOptions.ifRevision,
          current: task.revision
        })
      }
      mutate(task, { team, tasks: listTasks(teamId) })
      task.revision += 1
      task.updatedAt = now()
      writeJsonAtomic(taskPath(teamId, taskId), task)
      return task
    } finally {
      handle.release()
    }
  }

  async function claimTask(
    teamId: string,
    taskId: string,
    memberId: string,
    claimOptions: ClaimOptions = {}
  ): Promise<TeamTask> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, memberId)
      if (team.status !== 'active') throw new TeamError('TEAM_FORBIDDEN', `团队当前不能认领任务：${team.status}`)
      const task = readTask(teamId, taskId)
      if (recoverExpiredLease(task, now())) {
        appendEventLine(directory, teamId, 'lease_expired', { taskId })
      }
      const tasks = listTasks(teamId).map((candidate) => candidate.id === taskId ? task : candidate)
      const readiness = taskReadiness(task, buildTaskGraph(tasks))
      if (readiness.state === 'waiting') {
        throw new TeamError('TEAM_NOT_READY', `任务依赖未完成：${taskId}`, { waiting: readiness.waiting })
      }
      if (readiness.state === 'blocked') {
        throw new TeamError('TEAM_BLOCKED', `任务依赖失败：${taskId}`, { blocked: readiness.blocked })
      }
      claimTaskDomain(task, memberId, now(), team.limits.leaseTtlMs, claimOptions.workspace)
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      appendEventLine(directory, teamId, 'task_claimed', { memberId, taskId })
      return task
    } finally {
      handle.release()
    }
  }

  async function renewTaskLease(
    teamId: string,
    taskId: string,
    memberId: string,
    leaseId: string
  ): Promise<TeamTask> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, memberId)
      const task = readTask(teamId, taskId)
      renewTaskLeaseDomain(task, memberId, leaseId, now(), team.limits.leaseTtlMs)
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      return task
    } finally {
      handle.release()
    }
  }

  async function updateTaskProgress(
    teamId: string,
    taskId: string,
    memberId: string,
    leaseId: string,
    note: string
  ): Promise<TeamTask> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, memberId)
      const task = readTask(teamId, taskId)
      updateTaskProgressDomain(task, memberId, leaseId, note, now(), team.limits.leaseTtlMs)
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      appendEventLine(directory, teamId, 'task_updated', { memberId, taskId })
      return task
    } finally {
      handle.release()
    }
  }

  async function submitTask(
    teamId: string,
    taskId: string,
    memberId: string,
    leaseId: string,
    submission: SubmissionInput
  ): Promise<{ task: TeamTask; duplicate: boolean }> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, memberId)
      const task = readTask(teamId, taskId)
      const result = submitTaskDomain(task, memberId, leaseId, submission, now())
      if (result.duplicate) return { task, duplicate: true }
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      appendEventLine(directory, teamId, 'task_submitted', { memberId, taskId })
      return { task, duplicate: false }
    } finally {
      handle.release()
    }
  }

  async function verifyTask(
    teamId: string,
    taskId: string,
    actor: string,
    verification: VerificationInput
  ): Promise<{ task: TeamTask; duplicate: boolean }> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      const member = memberOf(team, actor)
      const task = readTask(teamId, taskId)
      const result = verifyTaskDomain(task, actor, member.role as TeamRole, verification, now())
      if (result.duplicate) return { task, duplicate: true }
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      appendEventLine(directory, teamId, 'task_verified', { memberId: actor, taskId, detail: verification.verdict })
      return { task, duplicate: false }
    } finally {
      handle.release()
    }
  }

  async function cancelTaskWithOwner(
    teamId: string,
    taskId: string,
    actor: string,
    reason: string
  ): Promise<{ task: TeamTask; ownerId?: string }> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      const member = memberOf(team, actor)
      const task = readTask(teamId, taskId)
      const ownerId = task.lease?.memberId
      cancelTaskDomain(task, actor, member.role as TeamRole, reason, now())
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      appendEventLine(directory, teamId, 'task_cancelled', { memberId: actor, taskId })
      return { task, ownerId }
    } finally {
      handle.release()
    }
  }

  async function reopenTask(teamId: string, taskId: string, actor: string): Promise<TeamTask> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      const member = memberOf(team, actor)
      const task = readTask(teamId, taskId)
      reopenTaskDomain(task, actor, member.role as TeamRole, now())
      assertUniqueActiveTaskSubject(task.subject, listTasks(teamId), taskId)
      task.revision += 1
      writeJsonAtomic(taskPath(teamId, taskId), task)
      appendEventLine(directory, teamId, 'task_updated', { memberId: actor, taskId, detail: 'reopened' })
      return task
    } finally {
      handle.release()
    }
  }

  async function sendMessage(
    teamId: string,
    input: SendMessageInput
  ): Promise<{ messages: TeamMessage[]; broadcastId?: string }> {
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!text) throw new TeamError('TEAM_INVALID_ARGUMENT', '消息正文不能为空')
    if (Buffer.byteLength(text, 'utf8') > MAX_MESSAGE_BYTES) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', `消息超过 ${MAX_MESSAGE_BYTES} 字节上限，请拆分`)
    }
    const kinds: TeamMessageKind[] = ['note', 'question', 'answer', 'handoff', 'system']
    const kind = input.kind ?? 'note'
    if (!kinds.includes(kind)) throw new TeamError('TEAM_INVALID_ARGUMENT', `非法消息类型：${String(kind)}`)
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, input.from)
      const recipients = input.to === '*'
        ? team.members.filter((member) => member.id !== input.from && member.status !== 'stopped' && member.status !== 'lost')
        : [memberOf(team, input.to)]
      const broadcastId = input.to === '*' ? randomUUID() : undefined
      const messages: TeamMessage[] = []
      for (const recipient of recipients) {
        const existing = readMailboxMessages(teamId, recipient.id)
        const seq = (existing.at(-1)?.seq ?? 0) + 1
        const message: TeamMessage = {
          schema: TEAM_SCHEMA,
          id: randomUUID(),
          seq,
          teamId,
          from: input.from,
          to: recipient.id,
          ...(broadcastId ? { broadcastId } : {}),
          kind,
          text,
          ...(input.refs ? { refs: input.refs } : {}),
          createdAt: now()
        }
        appendPrivateLine(messagePath(teamId, recipient.id), JSON.stringify(message) + '\n')
        messages.push(message)
      }
      if (messages.length > 0) {
        appendEventLine(directory, teamId, 'message_sent', {
          memberId: input.from,
          ...(broadcastId ? { detail: `broadcast:${messages.length}` } : { detail: input.to })
        })
      }
      return { messages, ...(broadcastId ? { broadcastId } : {}) }
    } finally {
      handle.release()
    }
  }

  function readInbox(teamId: string, readerId: string, inboxOptions: InboxOptions = {}): InboxResult {
    const team = readTeam(teamId)
    const reader = memberOf(team, readerId)
    const targetId = inboxOptions.member ?? readerId
    if (targetId !== readerId && reader.role !== 'lead') {
      throw new TeamError('TEAM_FORBIDDEN', '只有 lead 可以读取其他成员的收件箱')
    }
    if (!team.members.some((member) => member.id === targetId)) {
      throw new TeamError('TEAM_MEMBER_NOT_FOUND', `团队成员不存在：${targetId}`)
    }
    const cursor = readCursor(teamId, targetId)
    const afterSeq = inboxOptions.afterSeq ?? cursor
    const limit = Math.min(100, Math.max(1, inboxOptions.limit ?? 20))
    const pending = readMailboxMessages(teamId, targetId).filter((message) => message.seq > afterSeq)
    return {
      messages: pending.slice(0, limit),
      cursor,
      hasMore: pending.length > limit,
      latestSeq: pending.at(-1)?.seq
    }
  }

  async function ackMessages(teamId: string, readerId: string, upToSeq: number): Promise<number> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      const team = readTeam(teamId)
      memberOf(team, readerId)
      if (!Number.isInteger(upToSeq) || upToSeq < 0) {
        throw new TeamError('TEAM_INVALID_ARGUMENT', 'upToSeq 必须是非负整数')
      }
      const lastSeq = readMailboxMessages(teamId, readerId).at(-1)?.seq ?? 0
      const next = Math.min(upToSeq, lastSeq)
      const current = readCursor(teamId, readerId)
      if (next > current) writeCursor(teamId, readerId, next)
      return Math.max(current, next)
    } finally {
      handle.release()
    }
  }

  async function recoverExpiredLeases(teamId: string): Promise<TeamTask[]> {
    const directory = teamPath(teamId)
    const handle = await acquireTeamLock(directory, lockOptions)
    try {
      readTeam(teamId)
      const recovered: TeamTask[] = []
      for (const task of listTasks(teamId)) {
        if (!task.lease) continue
        if (!recoverExpiredLease(task, now())) continue
        task.revision += 1
        writeJsonAtomic(taskPath(teamId, task.id), task)
        appendEventLine(directory, teamId, 'lease_expired', { taskId: task.id })
        recovered.push(task)
      }
      return recovered
    } finally {
      handle.release()
    }
  }

  return {
    root,
    teamPath,
    listTeams,
    removeTeamWithCheckouts,
    createTeam,
    readTeam,
    updateTeam,
    appendEvent,
    readEvents,
    taskPath,
    listTasks,
    readTask,
    createTask,
    updateTask,
    claimTask,
    renewTaskLease,
    updateTaskProgress,
    submitTask,
    verifyTask,
    cancelTask: async (...args) => (await cancelTaskWithOwner(...args)).task,
    cancelTaskWithOwner,
    reopenTask,
    recoverExpiredLeases,
    sendMessage,
    readInbox,
    ackMessages
  }
}
