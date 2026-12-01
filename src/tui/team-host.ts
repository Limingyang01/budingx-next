// SP011 TUI TeamHost（design §6.2/§9）：把团队监督器接到真实 Session/AgentRegistry，
// 组装成员工具表与权限策略、审批桥，并提供 lead 侧 Team 工具。
import type { AgentDefinition } from '../core/agent-definitions.js'
import type { PermissionMode, PermissionPolicy } from '../core/permissions.js'
import type { Session } from '../core/session.js'
import type { SessionEvent } from '../core/events.js'
import type { TraceOutcome } from '../core/observability.js'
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
  type MemberRecord,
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
  notify: (text: string) => void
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

export type TuiTeamSurface = {
  traceOperation?(action: string, source?: 'tui' | 'system'): (outcome: TraceOutcome, error?: unknown) => void
  list(): TeamRecord[]
  read(teamId: string): TeamRecord
  tasks(teamId: string): TeamTask[]
  activeTeamId(): string | undefined
  createTeam(request: CreateTeamRequest): Promise<TeamRecord>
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
  delete(teamId: string): Promise<void>
  prepareMerge(teamId: string, taskId: string): Promise<TeamMergePreview>
  merge(teamId: string, taskId: string): Promise<TeamMergePreview>
  prepareMemberRemoval(teamId: string, ref: string): Promise<TeamRemovalPreview>
  removeMember(teamId: string, ref: string, removal: {
    authorizationId: string
    discardChanges: boolean
    expected?: { path?: string; head?: string }
  }): Promise<{ path: string; discardedFiles: number; discardedCommits: number }>
  prepareReviewRemoval(teamId: string, ref: string): Promise<TeamReviewRemovalPreview>
  removeReview(teamId: string, ref: string, removal: {
    authorizationId: string
    discardChanges: boolean
    expectedCommit?: string
  }): Promise<{ path: string; discardedFiles: number }>
}

export type TuiTeamHost = {
  store: TeamStore
  supervisor: TeamSupervisor
  leadTools: ToolHandler[]
  activeTeamId: () => string | undefined
  createTeam: (request: CreateTeamRequest) => Promise<TeamRecord>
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
      submit: (agentId, prompt) => {
        const record = options.registry.get(agentId)
        if (!record?.session) return false
        try {
          record.session.submit(prompt)
          return true
        } catch {
          return false
        }
      },
      stop: (agentId) => options.registry.stop(agentId).ok,
      onSettled: (listener) => {
        const unsubscribe = options.session.on((event) => {
          if (event.type !== 'agent_finished') return
          listener({
            agentId: event.agentId,
            status: settleStatus(event),
            tokens: event.tokens,
            toolUses: event.toolUses
          })
        })
        return unsubscribe
      },
      notify: (text) => options.notify(text)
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
    const member = await supervisor.spawnMember(teamId, {
      name: request.name,
      role: request.role,
      prompt: request.prompt,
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
    bindTeam: (teamId) => {
      identity.teamId = teamId
      supervisor.start(teamId)
    },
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
    const originBranch = request.originBranch ?? await resolveOriginBranch()
    const team = await store.createTeam({
      name: request.name,
      leadSessionId: options.session.id,
      workspaceRoot: options.workspaceRoot,
      ...(originBranch ? { originBranch } : {}),
      limits: {
        ...(request.maxMembers !== undefined ? { maxMembers: request.maxMembers } : {}),
        ...(request.maxRunning !== undefined ? { maxRunning: request.maxRunning } : {}),
        ...(request.leaseTtlMs !== undefined ? { leaseTtlMs: request.leaseTtlMs } : {}),
        ...(request.tokenBudget !== undefined ? { tokenBudget: request.tokenBudget } : {})
      }
    })
    identity.teamId = team.id
    supervisor.start(team.id)
    return team
  }

  const bindTeam = (teamId: string): void => {
    identity.teamId = teamId
    supervisor.start(teamId)
  }

  const dispose = (): void => supervisor.dispose()
  return {
    store,
    supervisor,
    leadTools,
    activeTeamId: () => identity.teamId,
    createTeam,
    bindTeam,
    spawnMember,
    dispose
  }
}

/** 成员环境文本（供宿主装配时复用；避免 TUI 层重复拼装）。 */
export { memberEnvironmentText }
