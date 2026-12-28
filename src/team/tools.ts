// SP011 团队工具（design §6.2/§9.1）：Team / TeamTask / TeamMessage。
// 身份由闭包绑定（teamId + memberId + role），不接受模型传入；协调元数据
// 写入沿用 Agent 派发先例，声明 capability='read'，不绕过工作区权限。
import { randomUUID } from 'node:crypto'
import { sliceToolOutput, type ToolHandler } from '../core/tools.js'
import type { PermissionMode } from '../core/permissions.js'
import {
  TeamError,
  type TaskReadiness,
  type TeamLimits,
  type TeamMessageKind,
  type TeamRecord,
  type TeamRole,
  type TeamTask
} from './types.js'
import { discoverTeams, uniquePurposeMatch } from './discovery.js'
import type { TeamStore } from './store.js'

export type TeamToolIdentity = {
  teamId?: string
  memberId: string
  role: TeamRole
}

export type TeamSpawnRequest = {
  name: string
  role: 'worker' | 'reviewer'
  prompt: string
  isolation?: 'worktree' | 'shared'
  reviewTask?: string
}

export type TeamToolOptions = {
  store: TeamStore
  identity: TeamToolIdentity
  bindTeam?: (teamId: string) => void
  leadSessionId?: string
  chooseTeam?: (
    candidates: readonly { id: string; name: string }[],
    context: { turnId?: string; callId?: string }
  ) => Promise<{kind: 'cancelled'} | {kind: 'other'; prompt: string} | {kind: 'existing'; id: string}>
  onBudgetExhausted?(team: TeamRecord): void
  onTeamUsed?(id: string): void
  currentLeadSession?: () => string
  useTeam?: (teamId: string) => Promise<TeamRecord>
  isReleased?: (team: TeamRecord) => boolean
  workspaceRoot?: string
  resolveOriginBranch?: () => Promise<string | undefined>
  leadMode?: PermissionMode
  createTeam?: (request: { name: string; originBranch?: string } & Partial<TeamLimits>) => Promise<TeamRecord>
  closeTeam?: (teamId: string) => Promise<TeamRecord>
  resolveWorkspace?: () => TeamTask['workspace'] | undefined
  onTaskSubmitted?: (task: TeamTask) => void
  spawnMember?: (request: TeamSpawnRequest) => Promise<{ memberId: string; agentId?: string }>
  stopMember?: (memberName: string) => Promise<{ stopping: boolean }>
  /** 取消任务时停止对应成员运行（按成员 id，不要求调用者是 lead）。 */
  stopRun?: (memberId: string) => Promise<void>
  now?: () => number
}

const TEAM_ACTIONS = ['list', 'use', 'create', 'status', 'close', 'spawn', 'stop'] as const
const TASK_ACTIONS = [
  'create', 'list', 'get', 'claim', 'update', 'submit', 'verify', 'cancel', 'reopen', 'note'
] as const
const MESSAGE_ACTIONS = ['send', 'inbox', 'ack'] as const

function text(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function invalid(message: string): never {
  throw new TeamError('TEAM_INVALID_ARGUMENT', message)
}

function readString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function requireString(input: Record<string, unknown>, key: string): string {
  const value = readString(input, key)
  if (!value) invalid(`缺少参数 ${key}`)
  return value
}

function readInteger(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value)) invalid(`参数 ${key} 必须是整数`)
  return value
}

function readStringArray(input: Record<string, unknown>, key: string): string[] | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    invalid(`参数 ${key} 必须是字符串数组`)
  }
  return value as string[]
}

function readAction<T extends readonly string[]>(input: Record<string, unknown>, actions: T): T[number] {
  const action = readString(input, 'action')
  if (!action || !actions.includes(action)) {
    invalid(`action 必须是 ${actions.join('/')}，实际 ${JSON.stringify(action)}`)
  }
  return action as T[number]
}

function teamIdOf(options: TeamToolOptions): string {
  const teamId = options.identity.teamId
  if (!teamId) {
    throw new TeamError('TEAM_NOT_FOUND', '当前会话没有活动团队；先用 Team list 发现已有团队，再用 Team use 绑定')
  }
  return teamId
}

function currentTaskOf(team: TeamRecord, tasks: TeamTask[], memberId: string): TeamTask | undefined {
  return tasks.find((task) => task.lease?.memberId === memberId)
}

function readinessOf(task: TeamTask, tasks: TeamTask[]): TaskReadiness {
  const byId = new Map(tasks.map((candidate) => [candidate.id, candidate]))
  let waiting = false
  for (const dependencyId of task.dependsOn) {
    const dependency = byId.get(dependencyId)
    if (!dependency) return 'blocked'
    if (dependency.status === 'failed' || dependency.status === 'cancelled') return 'blocked'
    if (dependency.status !== 'done') waiting = true
  }
  return waiting ? 'waiting' : 'ready'
}

function summarizeTask(task: TeamTask, tasks: TeamTask[]) {
  return {
    id: task.id,
    subject: task.subject,
    description: task.description,
    status: task.status,
    readiness: task.status === 'pending' ? readinessOf(task, tasks) : undefined,
    owner: task.lease?.memberId ?? task.submission?.by,
    assignee: task.assignee,
    verifier: task.verifier,
    dependsOn: task.dependsOn,
    blocks: task.blocks,
    leaseExpiresAt: task.lease?.expiresAt,
    attempts: task.progress.attempts,
    lastError: task.lastError?.code
  }
}

function submissionDetail(submission: TeamTask['submission']) {
  if (!submission) return undefined
  const { leaseId: _leaseId, ...detail } = submission
  if (!detail.tests) return detail
  const maxTestTextLength = 500
  const tests = detail.tests.slice(0, 10).map((test) => {
    const command = sliceToolOutput(test.command, maxTestTextLength)
    const note = test.note === undefined ? undefined : sliceToolOutput(test.note, maxTestTextLength)
    const truncated = command !== test.command || note !== test.note
    return { command, exitCode: test.exitCode, note, ...(truncated ? { truncated } : {}) }
  })
  const omittedTests = detail.tests.length - tests.length
  return { ...detail, tests, ...(omittedTests ? { omittedTests } : {}) }
}

function verificationDetail(task: TeamTask) {
  const { verification, submission } = task
  if (!verification || verification.submissionId !== submission?.id || task.status === 'review') return undefined
  if (!verification.command || verification.command.length <= 500) return verification
  return { ...verification, command: sliceToolOutput(verification.command, 500), commandTruncated: true }
}

function summarizeTeam(team: TeamRecord, tasks: TeamTask[]) {
  return {
    id: team.id,
    name: team.name,
    status: team.status,
    revision: team.revision,
    limits: team.limits,
    usage: team.usage,
    members: team.members.map((member) => ({
      id: member.id,
      name: member.name,
      role: member.role,
      status: member.status,
      mode: member.mode,
      worktree: member.worktree?.branch,
      currentTask: currentTaskOf(team, tasks, member.id)?.id
    })),
    tasks: tasks.map((task) => summarizeTask(task, tasks))
  }
}

export function createTeamTools(options: TeamToolOptions): ToolHandler[] {
  const { store, identity } = options
  const now = options.now ?? Date.now

  let reviewedCatalog = ''
  let selection: { turnId: string; owner: string; kind: 'other' | 'cancelled' } | undefined
  const teamTool: ToolHandler = {
    name: 'Team',
    traceActions: TEAM_ACTIONS,
    coordinatorOnly: true,
    summary: 'Use persistent teams only when the user requests one. Ordinary parallel multi-agent work uses Agent. When asked to use an existing team, call use with its name, ID or purpose. It discovers and binds a clear match across all workspaces in one call. Use list to compare names, roles and recent tasks before creating a separate team. When unsure, use the team chooser: one option per existing candidate plus Other for a free-form new-team brief. Never add a separate Create option or choose a default for the user. If asked for an existing team, never create one on a miss. Only create for distinct work. Plan distinct tasks before spawning, and give each member its task ID. Submissions notify the lead automatically. While waiting, finish your turn instead of polling with shell sleeps or file searches. Read each reported result with TeamTask get.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...TEAM_ACTIONS],
          description: 'create requires name. Lead-only spawn requires member_name and prompt. stop needs member_name. Use list before choosing an existing team with use.' },
        name: { type: 'string', description: 'Display name or slug for use, proposed team name for create.' },
        team_id: { type: 'string', description: 'Exact candidate ID for use.' },
        query: { type: 'string', description: 'Search names, members and recent task topics in list/use.' },
        purpose: { type: 'string', description: 'Work the user wants the team to do.' },
        explicit_new: { type: 'boolean', description: 'Set only after the user explicitly requests a separate new team despite related candidates.' },
        max_members: { type: 'integer', minimum: 1, maximum: 50 },
        max_running: { type: 'integer', minimum: 1, maximum: 50 },
        token_budget: {
          anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', enum: ['unlimited'] }],
          description: 'Team-wide token cap. Omit for the default (no limit). Supply a positive number only when the user specifies a finite budget; never invent a cap. Use unlimited for an explicitly unlimited team.'
        },
        lease_ttl_ms: { type: 'integer', minimum: 1000 },
        member_name: { type: 'string', description: 'Member name for spawn/stop.' },
        role: { type: 'string', enum: ['worker', 'reviewer'] },
        prompt: { type: 'string', description: 'For implementation, give the existing TeamTask ID and its distinct scope, or ask the member to wait for an assignment.' },
        isolation: { type: 'string', enum: ['worktree', 'shared'] },
        review_task: { type: 'string' }
      },
      required: ['action']
    },
    capability: () => 'read',
    describe: (input) => `Team(${String((input as Record<string, unknown>).action ?? '?')})`,
    async execute(input: Record<string, unknown>, context): Promise<string> {
      const action = readAction(input, TEAM_ACTIONS)
      if (action === 'list' || action === 'use' || action === 'create') {
        if (identity.role !== 'lead' || !options.bindTeam) throw new TeamError('TEAM_FORBIDDEN', '只有 lead 可以发现或绑定团队')
        const query = readString(input, 'team_id') ?? readString(input,'name') ?? readString(input,'query') ?? ''
        if (action === 'create') requireString(input,'name')
        const purpose = readString(input, 'purpose') ?? ''
        const owner = options.currentLeadSession?.() ?? options.leadSessionId ?? ''
        const rows = discoverTeams(store, owner, query, purpose, options.isReleased ?? (()=>false))
        const catalog = JSON.stringify([owner,...rows.map(r=>r.id + ":" + r.availability).sort()])
        if (selection && (selection.owner !== owner || selection.turnId !== context?.turnId)) selection = undefined
        if (selection?.kind === 'cancelled' && action !== 'list') {
          return text({ status: 'cancelled', next: 'The user cancelled team selection. Wait for a new request.' })
        }
        const creatingFromBrief = selection?.kind === 'other'
        if (creatingFromBrief && action === 'use') {
          return text({ status: 'custom_request', next: 'The user chose Other to describe a new team. Follow that brief; do not bind a previous candidate.' })
        }
        const exactId = rows.find(r=>r.id === query)
        let exact = exactId ? [exactId] : rows.filter(r=>r.exact)
        const related = rows.filter(r=>r.score > 0 && !r.exact)
        const available = rows.filter(r=>r.availability === 'available' || r.availability === 'current')
        const choices = async (status: string, candidates: typeof rows): Promise<string> => {
          if (status === 'requires_choice' && options.chooseTeam && candidates.length) {
            const answer = await options.chooseTeam(candidates, { turnId: context.turnId, callId: context.callId })
            if (context.turnId && answer.kind !== 'existing') {
              selection = { turnId: context.turnId, owner, kind: answer.kind }
            }
            if (answer.kind === 'cancelled') {
              return text({ status: 'cancelled', next: 'Stop team selection and wait for a new request.' })
            }
            if (answer.kind === 'other') {
              reviewedCatalog = catalog
              return text({ status: 'custom_request', prompt: answer.prompt,
                next: 'Follow the user’s free-form brief. If it requests a new team, call create with explicit_new=true and configure the team as requested.' })
            }
            // Re-read ownership and availability after the user answers.
            return await teamTool.execute({ action: 'use', team_id: answer.id }, context) as string
          }
          return text({
            status, activeTeamId: identity.teamId ?? null,
            candidates: candidates.slice(0, 20).map(({ score, exact, strongPurpose, ...summary }) => summary),
            total: candidates.length,
            next: status === 'listed'
              ? 'Listing does not bind. Call use with the requested purpose to resolve a match or open the chooser.'
              : status === 'requires_choice'
                ? 'Ask the user with one option per candidate and exactly one Other (free text) option. Explain they can describe a new team in Other. Wait for their reply; do not add a separate Create or default option.'
                : undefined
          })
        }
        if (action === 'list') {
          reviewedCatalog = catalog
          return choices('listed',rows)
        }
        if (action === 'use' && !exact.length && !readString(input,'team_id')) {
          const match = uniquePurposeMatch(rows.filter(row => available.includes(row) || row.availability === 'budget_exhausted'))
          if (match) exact = [match]
        }
        if (exact.length === 1) {
          const selected = exact[0]
          if (action === 'create' && creatingFromBrief) {
            return text({ status: 'name_in_use', name: selected.name, next: 'Choose a distinct name for the requested new team.' })
          }
          if (selected.availability === 'budget_exhausted') {
            options.onBudgetExhausted?.(store.readTeam(selected.id))
            return text({ status: 'budget_exhausted', teamId: selected.id, next: 'Wait for the user to adjust the budget or explicitly choose another approach.' })
          }
          if (selected.availability !== 'available' && selected.availability !== 'current') return choices('unavailable',exact)
          if (action === 'create' && identity.teamId && identity.teamId !== selected.id) return choices('requires_choice',exact)
          if (!options.useTeam && selected.availability !== 'current') return choices('unavailable',exact)
          const team = identity.teamId === selected.id ? store.readTeam(selected.id)
            : options.useTeam ? await options.useTeam(selected.id) : store.readTeam(selected.id)
          if (!options.useTeam && identity.teamId !== team.id) options.bindTeam(team.id)
          identity.teamId = team.id
          options.onTeamUsed?.(team.id)
          return text({teamId:team.id,name:team.name,limits:team.limits,reused:true,workspaceRoot:team.host.workspaceRoot,
            next:'Inspect TeamTask list for existing work.'})
        }
        if (exact.length > 1) return choices('requires_choice',exact)
        if (action === 'use') {
          const candidates = query || purpose ? related : available
          return choices(candidates.length ? 'requires_choice' : 'not_found',candidates)
        }
        if (!identity.teamId && available.length) {
          const similar = related.filter(r=>available.includes(r))
          if (catalog !== reviewedCatalog || (similar.length && !creatingFromBrief && input.explicit_new !== true)) {
            return choices('requires_choice',similar.length ? similar : available)
          }
        }
      }
      if (action === 'create') {
        if (!options.bindTeam) throw new TeamError('TEAM_FORBIDDEN', '只有 lead 会话可以创建团队')
        if (identity.teamId) throw new TeamError('TEAM_LIMIT', '当前会话已有活动团队；先关闭再创建')
        const name = requireString(input, 'name')
        const maxMembers = readInteger(input, 'max_members')
        const maxRunning = readInteger(input, 'max_running')
        const explicitUnlimited = input.token_budget === 'unlimited'
        const tokenBudget = explicitUnlimited ? undefined : readInteger(input, 'token_budget')
        const leaseTtl = readInteger(input, 'lease_ttl_ms')
        if (!options.workspaceRoot) invalid('宿主未提供工作区根目录，无法创建团队')
        if (!options.leadSessionId) invalid('宿主未提供 lead 会话身份，无法创建团队')
        const limits = {
          ...(maxMembers !== undefined ? { maxMembers } : {}),
          ...(maxRunning !== undefined ? { maxRunning } : {}),
          ...(explicitUnlimited ? { tokenBudgetMode: 'unlimited' as const } : {}),
          ...(tokenBudget !== undefined ? { tokenBudget } : {}),
          ...(leaseTtl !== undefined ? { leaseTtlMs: leaseTtl } : {})
        }
        const team = options.createTeam
          ? await options.createTeam({ name, ...limits })
          : await store.createTeam({
            name,
            leadSessionId: options.leadSessionId,
            workspaceRoot: options.workspaceRoot,
            originBranch: await options.resolveOriginBranch?.(),
            leadMode: options.leadMode,
            limits
          })
        if (!options.createTeam) options.bindTeam(team.id)
        selection = undefined
        identity.teamId = team.id
        return text({
          teamId: team.id,
          name: team.name,
          limits: team.limits,
          next: 'Use TeamTask list to check existing work and create tasks with distinct scopes. Use Team spawn to delegate by task ID.'
        })
      }
      const teamId = teamIdOf(options)
      if (action === 'status') {
        const team = store.readTeam(teamId)
        return text(summarizeTeam(team, store.listTasks(teamId)))
      }
      if (action === 'close') {
        if (identity.role !== 'lead') throw new TeamError('TEAM_FORBIDDEN', '只有 lead 可以关闭团队')
        const tasks = store.listTasks(teamId)
        const active = tasks.filter((task) => task.lease !== undefined)
        if (options.closeTeam) {
          const team = await options.closeTeam(teamId)
          return text({ teamId, status: team.status, cancelledTasks: active.length })
        }
        for (const task of active) {
          await store.cancelTask(teamId, task.id, identity.memberId, '团队关闭')
        }
        const team = await store.updateTeam(teamId, (record) => {
          record.status = 'closed'
        })
        return text({ teamId, status: team.status, cancelledTasks: active.length })
      }
      if (action === 'spawn') {
        const target = store.readTeam(teamId)
        if (target.limits.tokenBudget !== undefined && target.usage.tokens >= target.limits.tokenBudget) {
          options.onBudgetExhausted?.(target)
          return text({status:'budget_exhausted',teamId})
        }
        if (identity.role !== 'lead') throw new TeamError('TEAM_FORBIDDEN', '只有 lead 可以派发成员')
        if (!options.spawnMember) invalid('宿主尚未接入成员派发')
        const memberName = requireString(input, 'member_name')
        const role = readString(input, 'role') ?? 'worker'
        if (role !== 'worker' && role !== 'reviewer') invalid('role 必须是 worker 或 reviewer')
        const prompt = requireString(input, 'prompt')
        const isolation = readString(input, 'isolation')
        if (isolation && isolation !== 'worktree' && isolation !== 'shared') invalid('isolation 必须是 worktree 或 shared')
        const result = await options.spawnMember({
          name: memberName,
          role,
          prompt,
          ...(isolation ? { isolation: isolation as 'worktree' | 'shared' } : {}),
          ...(readString(input, 'review_task') ? { reviewTask: readString(input, 'review_task')! } : {})
        })
        return text({ memberId: result.memberId, agentId: result.agentId, status: 'running' })
      }
      if (!options.stopMember) invalid('宿主尚未接入成员停止')
      if (identity.role !== 'lead') throw new TeamError('TEAM_FORBIDDEN', '只有 lead 可以停止成员')
      const memberName = requireString(input, 'member_name')
      const stopped = await options.stopMember(memberName)
      return text({ member: memberName, ...stopped })
    }
  }

  const taskTool: ToolHandler = {
    name: 'TeamTask',
    traceActions: TASK_ACTIONS,
    coordinatorOnly: true,
    summary: 'Coordinate shared team tasks. List existing work before creating a task. Reuse matching tasks, give distinct scopes specific titles, and claim an eligible task before editing. Submit using its lease. Use get by task ID to read saved findings, submission ID, and relevant verification evidence.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...TASK_ACTIONS],
          description: 'create requires subject. For actions other than create/list supply task_id. claim returns a lease. update, note and submit require lease_id. submit also needs summary. verify needs submission_id, verdict and evidence.' },
        task_id: { type: 'string' },
        expected_team_id: { type: 'string', description: 'For get: team ID from a submission notice. Checks the current binding before reading.' },
        subject: { type: 'string', description: 'A short title identifying one distinct scope. If an active task has this title, use its existing ID.' },
        description: { type: 'string', description: 'State what to change, the boundaries with other tasks, and the expected outcome.' },
        depends_on: { type: 'array', items: { type: 'string' } },
        assignee: { type: 'string', description: 'Optional member ID. Only that member may claim this task.' },
        verifier: { type: 'string', description: 'Optional independent reviewer member ID.' },
        lease_id: { type: 'string', description: 'Copy leaseId from the current claim result. Do not use the task ID.' },
        note: { type: 'string' },
        submission_id: { type: 'string', description: 'Use a new ID for each new submission. Reuse it only to retry the original submit.' },
        summary: { type: 'string', description: 'For submit: the result, supporting evidence, and source references the lead needs to use or verify the work.' },
        commit: { type: 'string' },
        branch: { type: 'string' },
        tests: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              command: { type: 'string' },
              exit_code: { type: 'integer' },
              note: { type: 'string' }
            },
            required: ['command', 'exit_code']
          }
        },
        verdict: { type: 'string', enum: ['accepted', 'rejected'] },
        evidence: { type: 'string' },
        command: { type: 'string' },
        exit_code: { type: 'integer' },
        reason: { type: 'string' },
        status: { type: 'string' }
      },
      required: ['action']
    },
    capability: () => 'read',
    concurrencySafe: false,
    describe: (input) => `TeamTask(${String((input as Record<string, unknown>).action ?? '?')})`,
    async execute(input: Record<string, unknown>): Promise<string> {
      const action = readAction(input, TASK_ACTIONS)
      const teamId = teamIdOf(options)
      if (action === 'create') {
        const dependencies = readStringArray(input, 'depends_on')
        const task = await store.createTask(teamId, {
          subject: requireString(input, 'subject'),
          ...(readString(input, 'description') ? { description: readString(input, 'description')! } : {}),
          createdBy: identity.memberId,
          ...(dependencies ? { dependsOn: dependencies } : {}),
          ...(readString(input, 'assignee') ? { assignee: readString(input, 'assignee')! } : {}),
          ...(readString(input, 'verifier') ? { verifier: readString(input, 'verifier')! } : {})
        })
        return text({ task: summarizeTask(task, store.listTasks(teamId)) })
      }
      if (action === 'list') {
        const tasks = store.listTasks(teamId)
        return text({ tasks: tasks.map((task) => summarizeTask(task, tasks)) })
      }
      if (action === 'get') {
        const taskId = requireString(input, 'task_id')
        if (input.expected_team_id !== undefined && requireString(input, 'expected_team_id') !== teamId) {
          throw new TeamError('TEAM_FORBIDDEN', '任务通知属于另一个团队。请选择通知中的团队后重试。')
        }
        const tasks = store.listTasks(teamId)
        const task = store.readTask(teamId, taskId)
        return text({
          teamId,
          task: { ...summarizeTask(task, tasks), submission: submissionDetail(task.submission), verification: verificationDetail(task) }
        })
      }
      if (action === 'claim') {
        const taskId = requireString(input, 'task_id')
        const task = await store.claimTask(teamId, taskId, identity.memberId,
          options.resolveWorkspace ? { workspace: options.resolveWorkspace() } : {})
        return text({
          task: summarizeTask(task, store.listTasks(teamId)),
          leaseId: task.lease?.id,
          expiresAt: task.lease?.expiresAt
        })
      }
      if (action === 'update' || action === 'note') {
        const taskId = requireString(input, 'task_id')
        const leaseId = requireString(input, 'lease_id')
        const note = readString(input, 'note') ?? (action === 'update' ? '' : '')
        const task = await store.updateTaskProgress(teamId, taskId, identity.memberId, leaseId, note)
        return text({ task: summarizeTask(task, store.listTasks(teamId)), leaseExpiresAt: task.lease?.expiresAt })
      }
      if (action === 'submit') {
        const taskId = requireString(input, 'task_id')
        const leaseId = requireString(input, 'lease_id')
        const submissionId = readString(input, 'submission_id') ?? randomUUID()
        const rawTests = input.tests
        const tests = Array.isArray(rawTests)
          ? rawTests.map((entry) => {
              const test = entry as Record<string, unknown>
              return {
                command: requireString(test, 'command'),
                exitCode: readInteger(test, 'exit_code') ?? invalid('tests.exit_code 必须是整数')
              }
            })
          : undefined
        const result = await store.submitTask(teamId, taskId, identity.memberId, leaseId, {
          id: submissionId,
          summary: requireString(input, 'summary'),
          ...(readString(input, 'commit') ? { commit: readString(input, 'commit')! } : {}),
          ...(readString(input, 'branch') ? { branch: readString(input, 'branch')! } : {}),
          ...(tests ? { tests } : {})
        })
        if (!result.duplicate) options.onTaskSubmitted?.(result.task)
        return text({
          duplicate: result.duplicate,
          submissionId,
          task: summarizeTask(result.task, store.listTasks(teamId))
        })
      }
      if (action === 'verify') {
        const taskId = requireString(input, 'task_id')
        const verdict = readString(input, 'verdict')
        if (verdict !== 'accepted' && verdict !== 'rejected') invalid('verdict 必须是 accepted 或 rejected')
        const result = await store.verifyTask(teamId, taskId, identity.memberId, {
          submissionId: requireString(input, 'submission_id'),
          verdict,
          evidence: requireString(input, 'evidence'),
          ...(readString(input, 'command') ? { command: readString(input, 'command')! } : {}),
          ...(readInteger(input, 'exit_code') !== undefined ? { exitCode: readInteger(input, 'exit_code')! } : {})
        })
        return text({
          duplicate: result.duplicate,
          task: summarizeTask(result.task, store.listTasks(teamId))
        })
      }
      if (action === 'cancel') {
        const taskId = requireString(input, 'task_id')
        const { task, ownerId } = await store.cancelTaskWithOwner(teamId, taskId, identity.memberId, readString(input, 'reason') ?? '')
        if (ownerId && options.stopRun) {
          try {
            await options.stopRun(ownerId)
          } catch {
            // 取消已完成；停止失败由监督器/宿主记录，不吞掉任务状态。
          }
        }
        return text({ task: summarizeTask(task, store.listTasks(teamId)) })
      }
      const taskId = requireString(input, 'task_id')
      const task = await store.reopenTask(teamId, taskId, identity.memberId)
      return text({ task: summarizeTask(task, store.listTasks(teamId)) })
    }
  }

  const messageTool: ToolHandler = {
    name: 'TeamMessage',
    traceActions: MESSAGE_ACTIONS,
    coordinatorOnly: true,
    summary: 'Send or read durable team messages. Read your inbox, act, then ack up to the last seq.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...MESSAGE_ACTIONS],
          description: 'send requires to and text. Read inbox before ack and set up_to_seq to the last processed sequence number.' },
        to: { type: 'string', description: 'Member id or * for broadcast.' },
        kind: { type: 'string', enum: ['note', 'question', 'answer', 'handoff', 'system'] },
        text: { type: 'string' },
        task_id: { type: 'string' },
        commit: { type: 'string' },
        path: { type: 'string' },
        member: { type: 'string', description: 'Lead-only audit read of another inbox.' },
        after_seq: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        up_to_seq: { type: 'integer', minimum: 0 }
      },
      required: ['action']
    },
    capability: () => 'read',
    concurrencySafe: false,
    describe: (input) => `TeamMessage(${String((input as Record<string, unknown>).action ?? '?')})`,
    async execute(input: Record<string, unknown>): Promise<string> {
      const action = readAction(input, MESSAGE_ACTIONS)
      const teamId = teamIdOf(options)
      if (action === 'send') {
        const refs = {
          ...(readString(input, 'task_id') ? { taskId: readString(input, 'task_id')! } : {}),
          ...(readString(input, 'commit') ? { commit: readString(input, 'commit')! } : {}),
          ...(readString(input, 'path') ? { path: readString(input, 'path')! } : {})
        }
        const sent = await store.sendMessage(teamId, {
          from: identity.memberId,
          to: requireString(input, 'to'),
          text: requireString(input, 'text'),
          ...(readString(input, 'kind') ? { kind: readString(input, 'kind') as never } : {}),
          ...(Object.keys(refs).length > 0 ? { refs } : {})
        })
        return text({
          broadcastId: sent.broadcastId,
          messages: sent.messages.map((message) => ({ id: message.id, seq: message.seq, to: message.to }))
        })
      }
      if (action === 'inbox') {
        const inbox = store.readInbox(teamId, identity.memberId, {
          ...(readString(input, 'member') ? { member: readString(input, 'member')! } : {}),
          ...(readInteger(input, 'after_seq') !== undefined ? { afterSeq: readInteger(input, 'after_seq')! } : {}),
          ...(readInteger(input, 'limit') !== undefined ? { limit: readInteger(input, 'limit')! } : {})
        })
        return text(inbox)
      }
      const upToSeq = readInteger(input, 'up_to_seq')
      if (upToSeq === undefined) invalid('ack 需要 up_to_seq')
      const cursor = await store.ackMessages(teamId, identity.memberId, upToSeq)
      return text({ cursor })
    }
  }

  return [teamTool, taskTool, messageTool]
}
