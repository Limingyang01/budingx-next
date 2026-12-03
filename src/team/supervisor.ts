// SP011 团队监督器（design §6）：成员派发/停止/唤醒、心跳续租、预算与并发、
// 重启 reap 与显式 resume。宿主通过端口提供真实子代理与会话操作。
import {
  buildTaskGraph,
  taskReadiness
} from './domain.js'
import { hostname } from 'node:os'
import { isProcessAlive } from './lock.js'
import { TeamError, type MemberRecord, type TeamRecord, type TeamRole, type TeamTask } from './types.js'
import type { TeamStore } from './store.js'
import type { PermissionMode } from '../core/permissions.js'

const MODE_RANK: Record<PermissionMode, number> = { read_only: 0, workspace_edit: 1, full_access: 2 }

function minMode(a: PermissionMode, b: PermissionMode): PermissionMode {
  return MODE_RANK[a] <= MODE_RANK[b] ? a : b
}

export type MemberSettlement = {
  agentId: string
  status: 'completed' | 'failed' | 'cancelled' | 'budget'
  tokens: number
  toolUses: number
  text?: string
}

export type TeamSupervisorHost = {
  launch(input: { team: TeamRecord; member: MemberRecord; prompt: string }): Promise<{ agentId: string }>
  submit(agentId: string, prompt: string): boolean
  stop(agentId: string): boolean
  onSettled(listener: (settlement: MemberSettlement) => void): () => void
  notify(text: string, display?: string, scope?: { teamId: string; isCurrent?: () => boolean; budgetDecision?: boolean }): void
}

type MemberWorkspace = Pick<MemberRecord, 'worktree' | 'review'>

export type SpawnMemberRequest = {
  name: string
  role: 'worker' | 'reviewer'
  prompt: string
  mode?: PermissionMode
  worktree?: MemberRecord['worktree']
  review?: MemberRecord['review']
  prepareWorkspace?: (team: TeamRecord, name: string, workspace: MemberWorkspace) => Promise<void>
}

export type TeamSupervisorOptions = {
  store: TeamStore
  host: TeamSupervisorHost
  now?: () => number
  /** 轮询间隔（唤醒/预算检查），默认 1000 ms。 */
  pollMs?: number
  /** 心跳/续租间隔，默认 30 s。 */
  heartbeatMs?: number
  /** 本机标识（默认 hostname）。 */
  hostId?: string
  /** 同一成员两次唤醒的最小间隔，默认 2 s。 */
  minWakeIntervalMs?: number
  onError?: (error: unknown) => void
}

export type TeamSupervisor = {
  start(teamId: string): void
  stop(teamId: string): void
  notifyTaskSubmitted(teamId: string, task: TeamTask): void
  dispose(): void
  spawnMember(teamId: string, request: SpawnMemberRequest): Promise<MemberRecord>
  stopMember(teamId: string, memberIdOrName: string): Promise<MemberRecord>
  resume(teamId: string, leadSessionId?: string, onOwned?: () => void, released?: (team: TeamRecord) => boolean): Promise<MemberRecord[]>
  tick(): Promise<void>
  isRunning(teamId: string): boolean
}

type TeamRuntime = {
  timer?: NodeJS.Timeout
  lastHeartbeat: number
  submittedThisTurn: Set<string>
  lastWake: Map<string, { at: number; messageSeq: number; tasks: Map<string, number> }>
}

const NAME_PATTERN = /^[a-z][a-z0-9_-]{0,23}$/

function memberIdOf(name: string): string {
  return `m-${name}`
}

function wakePrompt(team: TeamRecord, member: MemberRecord, task?: TeamTask): string {
  return [
    `团队 ${team.name}（${team.id}）有新工作：成员 ${member.name}。`,
    '用 TeamMessage inbox 读取未读消息并用 ack 确认。',
    task ? `当前指派 ${task.id}：用 TeamTask get 核对范围并 claim，认领成功后才能开展任务。用 TeamTask submit 提交结果。`
      : '按消息中的任务编号核对范围。改动前须成功认领，勿替其他成员重复实施。'
  ].join('')
}

export function createTeamSupervisor(options: TeamSupervisorOptions): TeamSupervisor {
  const { store, host } = options
  const now = options.now ?? Date.now
  const pollMs = options.pollMs ?? 1_000
  const heartbeatMs = options.heartbeatMs ?? 30_000
  const minWakeIntervalMs = options.minWakeIntervalMs ?? 2_000
  const hostId = options.hostId ?? hostname()
  const runtimes = new Map<string, TeamRuntime>()
  let disposed = false
  let unsubscribe: (() => void) | undefined
  let inFlightTick: Promise<void> | undefined

  function runtimeOf(teamId: string): TeamRuntime {
    let runtime = runtimes.get(teamId)
    if (!runtime) {
      runtime = { lastHeartbeat: 0, lastWake: new Map(), submittedThisTurn: new Set() }
      runtimes.set(teamId, runtime)
    }
    return runtime
  }

  function report(error: unknown): void {
    options.onError?.(error)
  }

  function readMember(team: TeamRecord, memberIdOrName: string): MemberRecord {
    const member = team.members.find((candidate) => candidate.id === memberIdOrName) ??
      team.members.find((candidate) => candidate.name === memberIdOrName)
    if (!member) throw new TeamError('TEAM_MEMBER_NOT_FOUND', `团队成员不存在：${memberIdOrName}`)
    return member
  }

  function runningCount(team: TeamRecord): number {
    return team.members.filter((member) => member.role !== 'lead' &&
      (member.status === 'running' || member.status === 'starting')).length
  }

  async function releaseMemberLeases(teamId: string, member: MemberRecord, note: string): Promise<number> {
    const tasks = store.listTasks(teamId)
    let released = 0
    for (const task of tasks) {
      if (task.lease?.memberId !== member.id) continue
      await store.updateTask(teamId, task.id, (current) => {
        if (current.lease?.id !== task.lease?.id) return
        current.status = 'pending'
        delete current.lease
        current.progress.notes.push({ at: now(), by: 'system', text: note })
      })
      released += 1
    }
    return released
  }

  async function updateMember(
    teamId: string,
    memberId: string,
    mutate: (member: MemberRecord, team: TeamRecord) => void
  ): Promise<MemberRecord> {
    let updated: MemberRecord | undefined
    await store.updateTeam(teamId, (team) => {
      const member = team.members.find((candidate) => candidate.id === memberId)
      if (!member) throw new TeamError('TEAM_MEMBER_NOT_FOUND', `团队成员不存在：${memberId}`)
      mutate(member, team)
      updated = { ...member }
    })
    if (!updated) throw new TeamError('TEAM_MEMBER_NOT_FOUND', `团队成员不存在：${memberId}`)
    return updated
  }

  async function launchMember(teamId: string, memberId: string): Promise<MemberRecord> {
    const team = store.readTeam(teamId)
    const member = readMember(team, memberId)
    const canLaunch = (current: MemberRecord, record: TeamRecord) =>
      !disposed && record.status !== 'closed' && current.status === 'starting' &&
      !current.workspacePending && current.incarnation === member.incarnation
    const stopped = () => new TeamError('TEAM_FORBIDDEN', `成员派发已停止：${member.name}`)
    if (!canLaunch(member, team)) throw stopped()
    let agentId: string | undefined
    try {
      agentId = (await host.launch({ team, member, prompt: member.prompt ?? '' })).agentId
      let started = false
      const updated = await updateMember(teamId, memberId, (current, record) => {
        if (!canLaunch(current, record)) return
        started = true
        current.status = 'running'
        current.agentId = agentId
        current.lastSeenAt = now()
        delete current.error
      })
      if (!started) throw stopped()
      return updated
    } catch (error) {
      if (agentId) {
        try { host.stop(agentId) } catch (stopError) { report(stopError) }
      }
      await updateMember(teamId, memberId, (current, record) => {
        if (!canLaunch(current, record)) return
        current.status = 'failed'
        current.error = error instanceof Error ? error.message : String(error)
      })
      throw error
    }
  }

  async function spawnMember(teamId: string, request: SpawnMemberRequest): Promise<MemberRecord> {
    const name = typeof request.name === 'string' ? request.name.trim() : ''
    if (!NAME_PATTERN.test(name)) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', `非法成员名：${JSON.stringify(request.name)}（小写字母开头，≤24 字符）`)
    }
    if (request.role !== 'worker' && request.role !== 'reviewer') {
      throw new TeamError('TEAM_INVALID_ARGUMENT', '成员角色必须是 worker 或 reviewer')
    }
    if (!request.prompt.trim()) throw new TeamError('TEAM_INVALID_ARGUMENT', '成员 prompt 不能为空')
    const memberId = memberIdOf(name)
    const reservedTeam = await store.updateTeam(teamId, (team) => {
      if (team.status !== 'active') {
        throw new TeamError('TEAM_FORBIDDEN', `团队当前不能派发：${team.status}`)
      }
      if (team.members.some((member) => member.id === memberId)) {
        throw new TeamError('TEAM_MEMBER_EXISTS', `成员已存在：${name}`)
      }
      if (team.members.length + 1 > team.limits.maxMembers) {
        throw new TeamError('TEAM_LIMIT', `成员数超过上限 ${team.limits.maxMembers}`)
      }
      if (runningCount(team) + 1 > team.limits.maxRunning) {
        throw new TeamError('TEAM_CONCURRENCY', `运行中成员超过上限 ${team.limits.maxRunning}`)
      }
      const lead = team.members.find((member) => member.role === 'lead')
      const leadMode = lead?.mode ?? 'workspace_edit'
      // Persist the starting slot before any slow Git work. Other writers
      // can proceed, and concurrent spawns count this reservation.
      team.members.push({
        id: memberId,
        name,
        role: request.role as TeamRole,
        status: 'starting',
        mode: minMode(leadMode, request.mode ?? leadMode),
        incarnation: 1,
        prompt: request.prompt.trim().slice(0, 20_000),
        ...(request.worktree ? { worktree: request.worktree } : {}),
        ...(request.review ? { review: request.review } : {}),
        ...(request.prepareWorkspace ? { workspacePending: true } : {}),
        joinedAt: now(),
        lastSeenAt: now(),
        usage: { tokens: 0, toolUses: 0 }
      })
    })
    if (request.prepareWorkspace) {
      const workspace: MemberWorkspace = {}
      let preparationFailed = false
      let preparationError: string | undefined
      try {
        await request.prepareWorkspace(reservedTeam, name, workspace)
      } catch (error) {
        preparationFailed = true
        preparationError = error instanceof Error ? error.message : String(error)
        throw error
      } finally {
        await store.updateTeam(teamId, (team) => {
          const member = readMember(team, memberId)
          Object.assign(member, workspace)
          delete member.workspacePending
          if (member.status !== 'starting') return
          if (team.status === 'closed' || disposed) {
            member.status = 'stopped'
          } else if (preparationFailed && (member.worktree || member.review)) {
            member.status = 'failed'
            member.error = preparationError
          } else if (preparationFailed) {
            team.members = team.members.filter((entry) => entry.id !== memberId)
          }
        })
      }
    }
    await store.appendEvent(teamId, { type: 'member_added', memberId, detail: request.role })
    return launchMember(teamId, memberId)
  }

  async function stopMember(teamId: string, memberIdOrName: string): Promise<MemberRecord> {
    const team = store.readTeam(teamId)
    const member = readMember(team, memberIdOrName)
    if (member.role === 'lead') throw new TeamError('TEAM_FORBIDDEN', '不能停止 lead')
    const stopping = await updateMember(teamId, member.id, (current) => {
      current.status = 'stopped'
      current.lastSeenAt = now()
    })
    if (stopping.agentId) {
      try { host.stop(stopping.agentId) } catch (error) { report(error) }
    }
    await releaseMemberLeases(teamId, stopping, `成员 ${member.name} 已停止`)
    await store.appendEvent(teamId, { type: 'member_status', memberId: member.id, detail: 'stopped' })
    return stopping
  }

  function notifyTaskSubmitted(teamId: string, task: TeamTask): void {
    const runtime = runtimes.get(teamId)
    const submission = task.submission
    if (disposed || !runtime || !submission || task.status !== 'review') return
    try {
      host.notify(
        '<team-notification type="task_submitted" team_id="' + teamId + '" task_id="' + task.id + '">' +
        'Team task ' + task.id + ' has a submitted result. Use TeamTask get with task_id="' + task.id +
        '" and expected_team_id="' + teamId + '" to read its current status and result.' +
        '</team-notification>',
        '团队任务 ' + task.id + ' 已提交',
        {
          teamId,
          isCurrent: () => {
            if (store.readTeam(teamId).status === 'closed') return false
            const current = store.readTask(teamId, task.id)
            return current.submission?.id === submission.id && (current.status === 'review' || current.status === 'done')
          }
        }
      )
      runtime.submittedThisTurn.add(submission.by)
    } catch (error) {
      report(error)
    }
  }

  async function settle(settlement: MemberSettlement): Promise<void> {
    for (const [teamId, runtime] of runtimes) {
      const team = store.readTeam(teamId)
      const member = team.members.find((candidate) => candidate.agentId === settlement.agentId)
      if (!member) continue
      const state = settlement.status === 'completed' ? 'idle'
        : settlement.status === 'cancelled' ? 'stopped' : 'failed'
      const leased = store.listTasks(teamId).some((task) => task.lease?.memberId === member.id)
      if (leased && state !== 'idle') await releaseMemberLeases(teamId, member, `成员 ${member.name} 异常结束`)
      if (leased && state === 'idle') await releaseMemberLeases(teamId, member, `成员 ${member.name} 结束回合但未提交`)
      let settled = false
      await updateMember(teamId, member.id, (current, record) => {
        if (current.agentId !== settlement.agentId || (current.status !== 'running' && current.status !== 'stopped')) return
        settled = true
        if (current.status !== 'stopped') current.status = state
        if (current.status !== 'idle') delete current.agentId
        current.usage.tokens += settlement.tokens
        current.usage.toolUses += settlement.toolUses
        current.lastSeenAt = now()
        if (current.status === 'failed') current.error = settlement.text?.slice(0, 500) ?? 'member failed'
        record.usage.tokens += settlement.tokens
      })
      const submitted = settled && runtime.submittedThisTurn.delete(member.id)
      if (settled && team.status === 'active' && member.status === 'running' && !(state === 'idle' && submitted)) {
        host.notify(`<team-notification type="member_${state}" team="${team.name}" member="${member.name}" status="${settlement.status}">`, undefined, { teamId })
      }
      return
    }
  }

  function assignedReadyTask(teamId: string, member: MemberRecord, dispatched?: Map<string, number>): TeamTask | undefined {
    const tasks = store.listTasks(teamId)
    const graph = buildTaskGraph(tasks)
    return tasks.find((task) =>
      task.status === 'pending' &&
      task.assignee === member.id &&
      dispatched?.get(task.id) !== task.updatedAt &&
      taskReadiness(task, graph).state === 'ready'
    )
  }

  async function heartbeat(teamId: string, team: TeamRecord, runtime: TeamRuntime): Promise<void> {
    runtime.lastHeartbeat = now()
    for (const member of team.members) {
      if (member.status !== 'running') continue
      const leased = member.agentId
        ? store.listTasks(teamId).filter((task) => task.lease?.memberId === member.id)
        : []
      for (const task of leased) {
        try {
          await store.renewTaskLease(teamId, task.id, member.id, task.lease!.id)
        } catch (error) {
          report(error)
        }
      }
      await updateMember(teamId, member.id, (current) => {
        current.lastSeenAt = now()
      })
    }
  }

  async function enforceBudget(teamId: string, team: TeamRecord): Promise<boolean> {
    if (team.limits.tokenBudget === undefined) return false
    if (team.usage.tokens < team.limits.tokenBudget) return false
    for (const member of team.members) {
      if (member.status === 'running' || member.status === 'starting') {
        try {
          await stopMember(teamId, member.id)
        } catch (error) {
          report(error)
        }
      }
    }
    await store.updateTeam(teamId, (record) => {
      record.status = 'paused'
    })
    await store.appendEvent(teamId, {
      type: 'budget_exhausted',
      detail: `${team.usage.tokens}/${team.limits.tokenBudget}`
    })
    host.notify(`<team-notification type="budget_exhausted" team="${team.name}" usage="${team.usage.tokens}" limit="${team.limits.tokenBudget}">`, undefined, { teamId, budgetDecision: true })
    return true
  }

  async function wakeIdle(teamId: string, team: TeamRecord, runtime: TeamRuntime): Promise<void> {
    let running = runningCount(team)
    for (const member of team.members) {
      if (running >= team.limits.maxRunning) break
      if (member.status !== 'idle' || !member.agentId) continue
      const last = runtime.lastWake.get(member.id)
      if (last && now() - last.at < minWakeIntervalMs) continue
      const messageSeq = store.readInbox(teamId, member.id).latestSeq ?? 0
      const assigned = assignedReadyTask(teamId, member, last?.tasks)
      if (messageSeq <= (last?.messageSeq ?? 0) && !assigned) continue
      let reserved = false
      await updateMember(teamId, member.id, (current, record) => {
        if (disposed || record.status !== 'active' || current.status !== 'idle' || current.agentId !== member.agentId ||
            runningCount(record) >= record.limits.maxRunning) return
        reserved = true
        current.status = 'running'
        current.lastSeenAt = now()
      })
      if (!reserved) continue
      const current = readMember(store.readTeam(teamId), member.id)
      if (current.status !== 'running' || current.agentId !== member.agentId) continue
      if (!host.submit(member.agentId, wakePrompt(team, member, assigned))) {
        await updateMember(teamId, member.id, (latest) => {
          if (latest.status === 'running' && latest.agentId === member.agentId) latest.status = 'idle'
        })
        continue
      }
      running += 1
      const tasks = last?.tasks ?? new Map<string, number>()
      if (assigned) tasks.set(assigned.id, assigned.updatedAt)
      runtime.lastWake.set(member.id, { at: now(), messageSeq: Math.max(messageSeq, last?.messageSeq ?? 0), tasks })
    }
  }

  async function tickTeam(teamId: string, runtime: TeamRuntime): Promise<void> {
    const team = store.readTeam(teamId)
    if (team.status !== 'active') return
    if (await enforceBudget(teamId, team)) return
    if (now() - runtime.lastHeartbeat >= heartbeatMs) {
      await heartbeat(teamId, team, runtime)
    }
    await wakeIdle(teamId, store.readTeam(teamId), runtime)
  }

  async function tickAll(): Promise<void> {
    if (disposed) return
    for (const teamId of [...runtimes.keys()]) {
      try {
        await tickTeam(teamId, runtimeOf(teamId))
      } catch (error) {
        report(error)
      }
    }
  }

  function tick(): Promise<void> {
    inFlightTick ??= tickAll().finally(() => { inFlightTick = undefined })
    return inFlightTick
  }

  function start(teamId: string): void {
    const team = store.readTeam(teamId)
    if (team.status === 'closed') throw new TeamError('TEAM_FORBIDDEN', `团队已关闭：${team.id}`)
    if (team.host.pid !== process.pid) {
      const ownedElsewhere = team.host.pid > 0 && isProcessAlive(team.host.pid)
      throw new TeamError(
        ownedElsewhere ? 'TEAM_BUSY' : 'TEAM_FOREIGN_HOST',
        `团队由其他进程持有（pid ${team.host.pid}）；使用 /team resume ${team.name} 显式接管`
      )
    }
    const runtime = runtimeOf(teamId)
    if (runtime.timer) return
    runtime.timer = setInterval(() => {
      void tick()
    }, pollMs)
    runtime.timer.unref?.()
  }

  function stop(teamId: string): void {
    const runtime = runtimes.get(teamId)
    if (runtime?.timer) clearInterval(runtime.timer)
    runtimes.delete(teamId)
  }

  async function resume(teamId: string, leadSessionId?: string, onOwned?: () => void, released?: (team: TeamRecord) => boolean): Promise<MemberRecord[]> {
    let lost: MemberRecord[] = []
    let alreadyOwned = false
    await store.updateTeam(teamId, (record) => {
      if (record.status === 'closed') throw new TeamError('TEAM_FORBIDDEN', `团队已关闭：${record.id}`)
      if (record.status === 'paused' && record.limits.tokenBudget !== undefined && record.usage.tokens >= record.limits.tokenBudget) {
        throw new TeamError('TEAM_FORBIDDEN', '团队预算已耗尽，请先提高或清除预算上限')
      }
      if (record.host.pid > 0 && isProcessAlive(record.host.pid) && !released?.(record)) {
        if (record.host.pid !== process.pid || (leadSessionId && record.lead.sessionId !== leadSessionId)) {
          throw new TeamError('TEAM_BUSY', '团队仍由运行中的会话管理，不能接管')
        }
        if (runtimes.has(teamId)) {
          alreadyOwned = true
          record.status = 'active'
          return
        }
      }
      lost = record.members.filter((member) =>
        member.role !== 'lead' && (member.status === 'running' || member.status === 'starting' || member.status === 'idle'))
        .map((member) => ({ ...member }))
      record.host.pid = process.pid
      record.host.hostId = hostId
      if (leadSessionId) record.lead.sessionId = leadSessionId
      record.status = record.status === 'paused' ? 'active' : record.status
      for (const member of record.members) {
        if (member.role === 'lead') continue
        delete member.workspacePending
        if (member.status === 'running' || member.status === 'starting' || member.status === 'idle') {
          member.status = 'lost'
          delete member.agentId
        }
      }
    })
    if (alreadyOwned) {
      onOwned?.()
      return []
    }
    start(teamId)
    onOwned?.()
    for (const member of lost) {
      await releaseMemberLeases(teamId, member, `团队接管，成员 ${member.name} 状态作废`)
    }
    await store.appendEvent(teamId, { type: 'team_reaped', detail: 'resume' })
    const resumed: MemberRecord[] = []
    for (const member of lost) {
      if (!member.prompt || member.workspacePending) continue
      await updateMember(teamId, member.id, (current) => {
        current.status = 'starting'
        current.incarnation += 1
        delete current.error
      })
      resumed.push(await launchMember(teamId, member.id))
    }
    return resumed
  }

  unsubscribe = host.onSettled((settlement) => {
    void settle(settlement).catch(report)
  })

  return {
    start,
    stop,
    notifyTaskSubmitted,
    dispose: () => {
      disposed = true
      unsubscribe?.()
      for (const teamId of [...runtimes.keys()]) stop(teamId)
    },
    spawnMember,
    stopMember,
    resume,
    tick,
    isRunning: (teamId) => runtimes.has(teamId) && runtimes.get(teamId)!.timer !== undefined
  }
}
