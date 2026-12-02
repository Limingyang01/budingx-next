// SP011 TUI TeamHost（design §6.2/§9）：把团队监督器接到真实 Session/AgentRegistry，
// 组装成员工具表与权限策略、审批桥，并提供 lead 侧 Team 工具。
import type { AgentDefinition } from '../core/agent-definitions.js'
import type { PermissionMode, PermissionPolicy } from '../core/permissions.js'
import type { Session } from '../core/session.js'
import type { SessionEvent } from '../core/events.js'
import type { TraceOutcome } from '../core/observability.js'
import { join } from 'node:path'
import { hostname } from 'node:os'
import type { TeamDeletePreview } from '../team/delete.js'
import { getWorktreeBranch } from '../git/worktree.js'
import type { AgentRegistry } from '../core/agent-runtime.js'
import type { ApprovalDecision, ApprovalGateway, ApprovalRequest, ToolHandler } from '../core/tools.js'
import {
  createTeamStore,
  createTeamSupervisor,
  createTeamTools,
  createMemberWorktree,
  createReviewCheckout,
  memberEnvironmentText,
  normalizeTeamLimits,
  teamSlug,
  TeamError,
  type MemberRecord,
  type ExecuteMemberRemovalOptions,
  type ExecuteReviewRemovalOptions,
  type TeamMergePreview,
  type TeamRecord,
  type TeamRemovalPreview,
  type TeamReviewRemovalPreview,
  type TeamStore,
  type TeamStoreOptions,
  type TeamSupervisor,
  type TeamTask
} from '../team/index.js'

export type MemberEnvironment = {
  tools: ToolHandler[]
  policy: PermissionPolicy
  environment: string
}

export type TeamHostOptions = {
  session: Session
  registry: AgentRegistry
  approval: ApprovalGateway
  workspaceRoot: string
  definitions: readonly AgentDefinition[]
  leadMode: () => PermissionMode
  createMemberEnvironment: (member: MemberRecord, team: TeamRecord) => Promise<MemberEnvironment>
  notify: (text: string, display?: string, shouldDeliver?: () => boolean) => void
  home?: string
  approvalTimeoutMs?: number
  onEvent?: TeamStoreOptions['onEvent']
}

export type CreateTeamRequest = {
  name: string
  originBranch?: string
  maxMembers?: number
  maxRunning?: number
  leaseTtlMs?: number
  tokenBudget?: number
}

export type TeamSettings = Pick<CreateTeamRequest, 'name' | 'maxMembers' | 'maxRunning' | 'tokenBudget'>

export type TuiTeamSurface = {
  traceOperation?(action: string, source?: 'tui' | 'system'): (outcome: TraceOutcome, error?: unknown) => void
  list(): TeamRecord[]
  read(teamId: string): TeamRecord
  tasks(teamId: string): TeamTask[]
  activeTeamId(): string | undefined
  createTeam(request: CreateTeamRequest): Promise<TeamRecord>
  updateTeamSettings(teamId: string, settings: TeamSettings): Promise<TeamRecord>
  bindTeam(teamId: string): void
  spawnMember(request: {
    name: string
    role: 'worker' | 'reviewer'
    prompt: string
    isolation?: 'worktree' | 'shared'
    reviewTask?: string
  }): Promise<{ memberId: string; agentId?: string }>
  resume(teamId: string): Promise<MemberRecord[]>
  stopMember(teamId: string, ref: string): Promise<MemberRecord>
  cancelTask(teamId: string, taskId: string, reason: string): Promise<TeamTask>
  close(teamId: string): Promise<TeamRecord>
  prepareDelete(teamId: string): Promise<TeamDeletePreview>
  delete(teamId: string, expected?: TeamDeletePreview): Promise<void>
  prepareMerge(teamId: string, taskId: string): Promise<TeamMergePreview>
  merge(teamId: string, taskId: string, expected?: TeamMergePreview): Promise<TeamMergePreview>
  prepareMemberRemoval(teamId: string, ref: string): Promise<TeamRemovalPreview>
  removeMember(teamId: string, ref: string, removal: ExecuteMemberRemovalOptions): Promise<{ path: string; discardedFiles: number; discardedCommits: number }>
  prepareReviewRemoval(teamId: string, ref: string): Promise<TeamReviewRemovalPreview>
  removeReview(teamId: string, ref: string, removal: ExecuteReviewRemovalOptions): Promise<{ path: string; discardedFiles: number }>
}

export type TuiTeamHost = {
  store: TeamStore
  supervisor: TeamSupervisor
  leadTools: ToolHandler[]
  activeTeamId: () => string | undefined
  createTeam: (request: CreateTeamRequest) => Promise<TeamRecord>
  updateTeamSettings: TuiTeamSurface['updateTeamSettings']
  resumeTeam: TuiTeamSurface['resume']
  closeTeam: TuiTeamSurface['close']
  assertOwnedTeam: (team: TeamRecord) => void
  unbindSession: () => void
  bindTeam: (teamId: string) => void
  spawnMember: (request: {
    name: string
    role: 'worker' | 'reviewer'
    prompt: string
    isolation?: 'worktree' | 'shared'
    reviewTask?: string
  }) => Promise<{ memberId: string; agentId?: string }>
  dispose: () => void
}

// A live process can host several consecutive sessions. Only the supervisor that
// actually relinquished a binding can mark its prior local owner as released.
const relinquishedLeads = new Map<string, string>()

const DEFAULT_APPROVAL_TIMEOUT_MS = 300_000

function fallbackDefinition(): AgentDefinition {
  return {
    name: 'general-purpose',
    description: 'team member',
    source: 'built-in',
    body: 'You are a team member. Work only on the tasks you claim.'
  } as AgentDefinition
}

export function createTuiTeamHost(options: TeamHostOptions): TuiTeamHost {
  const store = createTeamStore({ home: options.home, onEvent: options.onEvent })
  const identity: { teamId?: string; memberId: string; role: 'lead' } = {
    memberId: 'm-lead',
    role: 'lead'
  }
  const approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS
  let approvalChain: Promise<unknown> = Promise.resolve()
  let creating = false
  const supervisedOwners = new Map<string,string>()

  function memberApproval(team: TeamRecord, member: MemberRecord): ApprovalGateway {
    return {
      request(request: ApprovalRequest): Promise<ApprovalDecision> {
        const run = approvalChain.then(async () => {
          const decision = options.approval.request({
            ...request,
            summary: `[团队 ${team.name}/${member.name}] ${request.summary}`
          })
          const timeout = new Promise<ApprovalDecision>((resolve) => {
            const timer = setTimeout(() => resolve({
              outcome: 'deny',
              via: 'policy',
              feedback: 'TEAM_APPROVAL_TIMEOUT'
            }), approvalTimeoutMs)
            timer.unref?.()
          })
          return Promise.race([decision, timeout])
        })
        approvalChain = run.then(() => undefined, () => undefined)
        return run
      }
    }
  }

  function settleStatus(event: SessionEvent): 'completed' | 'failed' | 'cancelled' | 'budget' {
    if (event.type !== 'agent_finished') return 'failed'
    const record = options.registry.get(event.agentId)
    if (record?.error === 'token budget exceeded') return 'budget'
    if (event.outcome === 'completed' || event.outcome === 'max_turns') return 'completed'
    if (event.outcome === 'cancelled') return 'cancelled'
    return 'failed'
  }

  const supervisor = createTeamSupervisor({
    store,
    host: {
      launch: async ({ team, member, prompt }) => {
        const environment = await options.createMemberEnvironment(member, team)
        const definition = options.definitions.find((candidate) => candidate.name === 'general-purpose') ??
          options.definitions[0] ?? fallbackDefinition()
        const result = await options.registry.spawn({
          definition,
          prompt,
          description: `team ${team.name}/${member.name}`,
          callId: `team-${team.id}-${member.id}`,
          turnId: `team-${team.id}`,
          runInBackground: true,
          traceScope: 'team_member',
          tools: environment.tools,
          permissionPolicy: environment.policy,
          environment: environment.environment,
          approval: memberApproval(team, member)
        })
        if (result.status !== 'async_launched') {
          throw new Error(`成员启动失败：${result.status}`)
        }
        return { agentId: result.agentId }
      },
      submit: (agentId, prompt) => options.registry.resumeTeamMember(agentId, prompt),
      stop: (agentId) => options.registry.stop(agentId).ok,
      onSettled: (listener) => {
        const unsubscribe = options.session.on((event) => {
          if (event.type !== 'agent_finished' || !event.teamMember) return
          listener({
            agentId: event.agentId,
            status: settleStatus(event),
            tokens: event.tokens,
            toolUses: event.toolUses
          })
        })
        return unsubscribe
      },
      notify: (text, display, scope) => options.notify(text, display, scope
        ? () => identity.teamId === scope.teamId && (scope.isCurrent?.() ?? true)
        : undefined)
    }
  })

  async function spawnMember(request: {
    name: string
    role: 'worker' | 'reviewer'
    prompt: string
    isolation?: 'worktree' | 'shared'
    reviewTask?: string
  }): Promise<{ memberId: string; agentId?: string }> {
    const teamId = identity.teamId
    if (!teamId) throw new Error('当前会话没有活动团队')
    assertOwnedTeam(store.readTeam(teamId))
    const member = await supervisor.spawnMember(teamId, {
      name: request.name,
      role: request.role,
      prompt: request.prompt,
      mode: options.leadMode(),
      prepareWorkspace: async (team, name, workspace) => {
        const reviewTask = request.role === 'reviewer' && request.reviewTask
          ? store.readTask(teamId, request.reviewTask)
          : undefined
        const commit = reviewTask?.submission?.commit
        if (reviewTask && !commit) throw new Error('审查任务缺少提交，不能派发审查成员')
        if (request.isolation !== 'shared') {
          workspace.worktree = await createMemberWorktree({ team, memberName: name, home: options.home })
        }
        if (reviewTask && commit) {
          workspace.review = await createReviewCheckout({
            team, taskId: reviewTask.id, commit, home: options.home
          })
        }
      }
    })
    return { memberId: member.id, ...(member.agentId ? { agentId: member.agentId } : {}) }
  }

  const resolveOriginBranch = () => getWorktreeBranch(options.workspaceRoot)
  const leadTools = createTeamTools({
    store,
    identity,
    bindTeam,
    createTeam,
    useTeam: async teamId => {
      await resumeTeam(teamId)
      return store.readTeam(teamId)
    },
    isReleased,
    currentLeadSession: () => options.session.id,
    closeTeam,
    leadSessionId: options.session.id,
    workspaceRoot: options.workspaceRoot,
    resolveOriginBranch,
    leadMode: options.leadMode(),
    spawnMember,
    stopMember: async (memberName) => {
      if (!identity.teamId) throw new Error('当前会话没有活动团队')
      const member = await supervisor.stopMember(identity.teamId, memberName)
      return { stopping: member.status === 'stopped' }
    },
    stopRun: async (memberId) => {
      if (!identity.teamId) return
      await supervisor.stopMember(identity.teamId, memberId)
    }
  })

  async function createTeam(request: CreateTeamRequest): Promise<TeamRecord> {
    if (creating || identity.teamId) throw new TeamError('TEAM_LIMIT', '当前会话已有活动团队；先关闭再创建')
    creating = true
    try {
      const originBranch = request.originBranch ?? await resolveOriginBranch()
      const team = await store.createTeam({
        name: request.name,
        leadSessionId: options.session.id,
        workspaceRoot: options.workspaceRoot,
        leadMode: options.leadMode(),
        ...(originBranch ? { originBranch } : {}),
        limits: {
          maxMembers: request.maxMembers,
          maxRunning: request.maxRunning,
          leaseTtlMs: request.leaseTtlMs,
          tokenBudget: request.tokenBudget
        }
      })
      bindTeam(team.id)
      return team
    } finally {
      creating = false
    }
  }

  function assertOwnedTeam(team: TeamRecord): void {
    if (team.host.hostId !== hostname()) throw new TeamError('TEAM_FOREIGN_HOST','团队属于另一台主机')
    if (team.lead.sessionId !== options.session.id || team.host.pid !== process.pid) {
      throw new TeamError('TEAM_FORBIDDEN', '团队不属于当前会话，请先在面板中接管')
    }
  }

  function bindTeam(teamId: string): void {
    assertOwnedTeam(store.readTeam(teamId))
    supervisor.start(teamId)
    supervisedOwners.set(teamId, options.session.id)
    identity.teamId = teamId
  }

  async function resumeTeam(teamId: string): Promise<MemberRecord[]> {
    const target = store.readTeam(teamId)
    if (target.host.hostId !== hostname()) throw new TeamError('TEAM_FOREIGN_HOST', '团队属于另一台主机')
    return supervisor.resume(teamId, options.session.id, () => {
      supervisedOwners.set(teamId, options.session.id)
      relinquishedLeads.delete(join(store.root, teamId))
      identity.teamId = teamId
    }, isReleased)
  }

  async function updateTeamSettings(teamId: string, settings: TeamSettings): Promise<TeamRecord> {
    return store.updateTeam(teamId, (team) => {
      assertOwnedTeam(team)
      if (team.status === 'closed') throw new TeamError('TEAM_FORBIDDEN', '已关闭的团队不能编辑')
      const name = settings.name.trim()
      if (!name || name.length > 80) throw new TeamError('TEAM_NAME_INVALID', '团队名必须包含 1 至 80 个字符')
      const slug = teamSlug(name)
      if (slug !== team.slug && store.listTeams().some((other) => other.id !== team.id && other.slug === slug)) {
        throw new TeamError('TEAM_NAME_TAKEN', `团队名已被使用：${name}`)
      }
      team.limits = normalizeTeamLimits({
        ...team.limits,
        maxMembers: settings.maxMembers ?? team.limits.maxMembers,
        maxRunning: settings.maxRunning ?? team.limits.maxRunning,
        tokenBudget: settings.tokenBudget
      })
      if (team.limits.maxMembers < team.members.length) {
        throw new TeamError('TEAM_INVALID_ARGUMENT', '成员上限不能小于现有成员数')
      }
      team.name = name
      team.slug = slug
    })
  }

  async function closeTeam(teamId: string): Promise<TeamRecord> {
    const closing = await store.updateTeam(teamId, (team) => {
      assertOwnedTeam(team)
      team.status = 'closed'
    })
    for (const task of store.listTasks(teamId)) {
      if (task.lease) await store.cancelTask(teamId, task.id, closing.lead.memberId, '团队关闭')
    }
    for (const member of closing.members) {
      if (member.role !== 'lead' && (member.status === 'running' || member.status === 'starting' || member.status === 'idle')) {
        await supervisor.stopMember(teamId, member.id)
      }
    }
    if (identity.teamId === teamId) delete identity.teamId
    return store.readTeam(teamId)
  }

  function isReleased(team: TeamRecord): boolean {
    return team.host.pid === process.pid && relinquishedLeads.get(join(store.root,team.id)) === team.lead.sessionId
  }

  function unbindSession(): void {
    for (const [teamId, owner] of supervisedOwners) {
      if (supervisor.isRunning(teamId)) {
        supervisor.stop(teamId)
        relinquishedLeads.set(join(store.root,teamId),owner)
      }
    }
    supervisedOwners.clear()
    delete identity.teamId
  }

  const dispose = (): void => {
    unbindSession()
    supervisor.dispose()
  }
  return {
    store,
    supervisor,
    leadTools,
    activeTeamId: () => identity.teamId,
    createTeam,
    updateTeamSettings,
    resumeTeam,
    closeTeam,
    assertOwnedTeam,
    unbindSession,
    bindTeam,
    spawnMember,
    dispose
  }
}

/** 成员环境文本（供宿主装配时复用；避免 TUI 层重复拼装）。 */
export { memberEnvironmentText }
