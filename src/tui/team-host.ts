// SP011 TUI TeamHost（design §6.2/§9）：把团队监督器接到真实 Session/AgentRegistry，
// 组装成员工具表与权限策略、审批桥，并提供 lead 侧 Team 工具。
import type { AgentDefinition } from '../core/agent-definitions.js'
import type { PermissionMode, PermissionPolicy } from '../core/permissions.js'
import type { Session } from '../core/session.js'
import type { SessionEvent } from '../core/events.js'
import type { TraceOutcome } from '../core/observability.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { hostname } from 'node:os'
import type { TeamDeletePreview } from '../team/delete.js'
import { getWorktreeBranch } from '../git/worktree.js'
import type { AgentRegistry } from '../core/agent-runtime.js'
import type { ApprovalDecision, ApprovalGateway, ApprovalRequest, ToolHandler } from '../core/tools.js'
import {
  createTeamStore,
  isProcessAlive,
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
  interactiveTeamChoices?: boolean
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
  tokenBudgetMode?: 'default' | 'unlimited'
}

export type TeamSettings = Pick<CreateTeamRequest, 'name' | 'maxMembers' | 'maxRunning' | 'tokenBudget' | 'tokenBudgetMode'>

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
  closeTeam: (teamId: string, allowAbandoned?: boolean) => Promise<TeamRecord>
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

/** Ordinary parallel agents are task-scoped. Explicit team instructions retain the full team toolset. */
function ordinaryParallelAgents(request: string): boolean {
  const text = request.normalize('NFKC').toLowerCase()
  const agents = /(?:多|若干|几|两|[二三四五六]|\d+)\s*(?:个|名|位)?\s*(?:agents?\b|子?代理|智能体)|(?:并行|独立).{0,10}(?:agents?\b|子?代理|智能体)|\b(?:multi[- ]?|multiple |parallel |independent |several |two |three |four |five |sub[- ]?)agents?\b|\bagents?\b.{0,16}\bparallel\b/iu
  if (!agents.test(text)) return false
  if (/(?:不要|无需|不用|不建|别建).{0,7}(?:团队|小组)|\b(?:without|no) (?:a )?(?:persistent )?team\b/u.test(text)) return true
  const namedTeam = /(?:新建|创建|建立|组成|组建|复用|启用|使用|恢复|重开|重启|切换到?|换成|交给|用)\s*(?:(?:一个|已有|现有|原来的|原|既有|那个|这个|当前|上次的|我的|持久|专门的|之前的)\s*)*(?:(?!agents?\b)[a-z][\w-]*\s+)?(?:团队|小组)/iu
  const englishTeam = /\b(?:create|form|start|launch|use|reuse|switch to|resume|activate|reopen)\s+(?:(?:a|an|the|our|my|that|this|existing|new|persistent|previous|named)\s+)*(?:team\b|[\w-]+ team\b)/u
  const teamCommand = /(?:^|\s)\/team(?:\s|$)/u.test(text)
  return !teamCommand && !namedTeam.test(text) && !englishTeam.test(text)

}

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

  let usedTeamId: string | undefined
  const untrackTurn = options.session.on(event => {
    if (event.type === 'turn_started' || event.type === 'turn_finalized') usedTeamId = undefined
    if (event.type !== 'tool_call_completed') return
    const action = (event.input as {action?:unknown} | null)?.action
    if (event.name === 'TeamTask' || event.name === 'TeamMessage' ||
        (event.name === 'Team' && ['spawn','stop','status','close'].includes(String(action)))) usedTeamId = identity.teamId
  })
  function requestBudgetDecision(team: TeamRecord, explicit: boolean) {
    const question = '团队“' + team.name + '”的 token 预算已用尽（' + team.usage.tokens + '/' + team.limits.tokenBudget +
      '）。你希望调整这个团队的预算，还是明确切换为其他执行方式？'
    options.session.askForUserDecision(question, explicit || usedTeamId === team.id)
  }

  // Team spawn and resume can both launch members after asynchronous store work.
  // Keep each lead call's tool restriction local to that call.
  const leadAllowlist = new AsyncLocalStorage<readonly string[]>()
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
          allowedToolNames: leadAllowlist.getStore(),
          isCurrentTeamMember(agentId, root) {
            if (identity.teamId !== team.id || team.host.workspaceRoot !== root ||
                member.worktree || member.review) return false
            const live = store.readTeam(team.id)
            assertOwnedTeam(live)
            const current = live.members.find(item => item.id === member.id)
            if (live.status !== 'active' || live.host.workspaceRoot !== root || !current ||
                current.incarnation !== member.incarnation || current.role !== member.role ||
                current.worktree || current.review) return false
            // The supervisor persists agentId immediately after launch returns.
            if (current.status === 'starting') return !current.agentId && !current.workspacePending
            return current.agentId === agentId && (current.status === 'running' || current.status === 'idle')
          },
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
      notify: (text, display, scope) => {
        if (scope?.budgetDecision) {
          if (identity.teamId === scope.teamId) requestBudgetDecision(store.readTeam(scope.teamId), false)
          return
        }
        options.notify(text, display, scope
          ? () => identity.teamId === scope.teamId && (scope.isCurrent?.() ?? true) &&
            store.readTeam(scope.teamId).status !== 'paused'
          : undefined)
      }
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
    onTeamUsed: id => { usedTeamId = id },
    onBudgetExhausted: team => requestBudgetDecision(team, true),
    store,
    identity,
    bindTeam,
    chooseTeam: options.interactiveTeamChoices ? async (candidates, context) => {
      const question = '要使用哪个已有团队？也可以选“其他”，输入希望 AI 创建的团队及其职责。'
      const labels = candidates.map(team => candidates.some(other => other.id !== team.id && other.name === team.name)
        ? team.name + ' (' + team.id + ')' : team.name)
      const result = await options.session.askQuestionOutcome([{
        question, header: '选择团队', multiSelect: false,
        options: candidates.map((team, i) => ({ label: labels[i], description: team.id }))
      }], { ...context, forwardCustomPrompt: true })
      if (result.status === 'cancelled') return { kind: 'cancelled' }
      const answer = result.answers[question]
      const index = result.annotations?.[question]?.freeText ? -1 : labels.indexOf(answer)
      return index < 0 ? { kind: 'other', prompt: answer } : { kind: 'existing', id: candidates[index].id }
    } : undefined,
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
          tokenBudget: request.tokenBudget,
          tokenBudgetMode: request.tokenBudgetMode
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
      // The previous lead may have exited while capped. Resume refuses an exhausted
      // team, so allow a human to repair only that cap before explicitly resuming.
      const released = team.host.hostId === hostname() && (!isProcessAlive(team.host.pid) || isReleased(team))
      const exhausted = team.status === 'paused' && team.limits.tokenBudget !== undefined &&
        team.usage.tokens >= team.limits.tokenBudget
      const raisingBudget = settings.tokenBudgetMode !== undefined ||
        (settings.tokenBudget !== undefined && settings.tokenBudget > team.usage.tokens)
      const budgetOnly = settings.name === team.name &&
        (settings.maxMembers === undefined || settings.maxMembers === team.limits.maxMembers) &&
        (settings.maxRunning === undefined || settings.maxRunning === team.limits.maxRunning)
      if (!(released && exhausted && budgetOnly && raisingBudget)) assertOwnedTeam(team)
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
        ...(settings.tokenBudget !== undefined || settings.tokenBudgetMode !== undefined
          ? { tokenBudget: settings.tokenBudget, tokenBudgetMode: settings.tokenBudgetMode }
          : {})
      })
      if (team.limits.maxMembers < team.members.length) {
        throw new TeamError('TEAM_INVALID_ARGUMENT', '成员上限不能小于现有成员数')
      }
      team.name = name
      team.slug = slug
    })
  }

  async function closeTeam(teamId: string, allowAbandoned = false): Promise<TeamRecord> {
    const closing = await store.updateTeam(teamId, (team) => {
      // The interactive host may close a local team whose owner has exited without
      // resuming its members. Recheck under the team lock in case another session took it over.
      const abandoned = allowAbandoned && team.host.hostId === hostname() &&
        Number.isSafeInteger(team.host.pid) && team.host.pid >= 0 && !isProcessAlive(team.host.pid)
      if (!abandoned) assertOwnedTeam(team)
      if (team.members.some(member => member.workspacePending)) {
        throw new TeamError('TEAM_BUSY', '团队有尚未完成的工作树准备，请先核对成员工作树')
      }
      team.status = 'closed'
      if (abandoned) {
        for (const member of team.members) {
          if (member.role === 'lead') continue
          if (['running', 'starting', 'idle'].includes(member.status)) member.status = 'stopped'
          delete member.agentId
        }
      }
    })
    supervisor.stop(teamId)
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
    untrackTurn()
    unbindSession()
    supervisor.dispose()
  }
  return {
    store,
    supervisor,
    leadTools: leadTools.map(tool => ({
      ...tool,
      availableForRequest: request => !ordinaryParallelAgents(request),
      execute: (input, context) => context.allowedToolNames && tool.name === 'Team'
        ? leadAllowlist.run(context.allowedToolNames, () => tool.execute(input, context))
        : tool.execute(input, context)
    })),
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
