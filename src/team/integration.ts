// SP011 团队整合（design §8.4–8.6）：合并预览/执行与工作树受控回收。
// 复用 SP009 的合并与删除原语；任何删除都必须携带显式授权并在执行前复核身份。
import { isDeepStrictEqual } from 'node:util'
import {
  describeMergePreview,
  exitWorktree,
  mergeWorktree,
  prepareReviewWorktreeRemoval,
  prepareWorktreeMerge,
  prepareWorktreeRemoval,
  removeReviewWorktree,
  type ReviewWorktreeRemovalSnapshot,
  type WorktreeMergePlan,
  type WorktreeRemovalSnapshot,
  type WorktreeSession
} from '../git/worktree.js'
import { TeamError, type MemberRecord, type TeamRecord, type TeamTask } from './types.js'
import type { TeamStore } from './store.js'

export type MergeCheckout = { branch: string; head: string; path: string }

export type TeamMergePreview = {
  taskId: string
  source: MergeCheckout
  target: MergeCheckout
  verification: { by: string; evidence: string }
  stat: string
  files: Array<{ status: string; path: string }>
  snapshot: WorktreeMergePlan
}

export type TeamRemovalPreview = {
  memberId: string
  name: string
  path: string
  branch: string
  head: string
  pendingFiles: number
  unmergedCommits: number
  snapshot: WorktreeRemovalSnapshot
}

export type TeamReviewRemovalPreview = {
  memberId: string
  taskId: string
  path: string
  commit: string
  pendingFiles: number
  snapshot: ReviewWorktreeRemovalSnapshot
}

function wrap(error: unknown): TeamError {
  if (error instanceof TeamError) return error
  return new TeamError('TEAM_INVALID_ARGUMENT', error instanceof Error ? error.message : String(error))
}

async function teamAndTask(store: TeamStore, teamId: string, taskId: string): Promise<{
  team: TeamRecord
  task: TeamTask
}> {
  const team = store.readTeam(teamId)
  return { team, task: store.readTask(teamId, taskId) }
}

function mergeSession(team: TeamRecord, task: TeamTask, member: MemberRecord): WorktreeSession {
  const baseBranch = team.host.originBranch
  if (!baseBranch) throw new TeamError('WORKTREE_UNAVAILABLE', '团队未记录来源分支，无法合并')
  if (!member.worktree) throw new TeamError('WORKTREE_UNAVAILABLE', `成员 ${member.name} 没有工作树`)
  if (task.submission?.branch && task.submission.branch !== member.worktree.branch) {
    throw new TeamError('WORKTREE_CONFLICT', '提交分支与成员工作树不一致')
  }
  return {
    path: member.worktree.path,
    branch: member.worktree.branch,
    baseBranch,
    originalCwd: team.host.workspaceRoot
  }
}

async function resolveMerge(store: TeamStore, teamId: string, taskId: string) {
  const { team, task } = await teamAndTask(store, teamId, taskId)
  if (task.status !== 'done') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `任务未完成（${task.status}），不能合并`)
  }
  if (!task.verification || task.verification.verdict !== 'accepted') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', '任务尚未通过核验，不能合并')
  }
  const submission = task.submission
  if (!submission?.commit) throw new TeamError('TEAM_INVALID_ARGUMENT', '提交缺少 commit，不能合并')
  const member = team.members.find((candidate) => candidate.id === submission.by)
  if (!member) throw new TeamError('TEAM_MEMBER_NOT_FOUND', `提交成员不存在：${submission.by}`)
  const session = mergeSession(team, task, member)
  try {
    const plan = await prepareWorktreeMerge(session)
    if (plan.source.head !== submission.commit) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', '成员提交在核验后已变化，请重新提交与核验')
    }
    const preview = await describeMergePreview(plan)
    return { team, task, member, session, plan, preview }
  } catch (error) {
    throw wrap(error)
  }
}

/** 合并前预览：源/目标分支与 HEAD、核验证据、差异摘要。 */
export async function prepareTeamMerge(
  store: TeamStore,
  teamId: string,
  taskId: string
): Promise<TeamMergePreview> {
  return teamMergePreview(await resolveMerge(store, teamId, taskId))
}

function teamMergePreview({ plan, task, preview }: Awaited<ReturnType<typeof resolveMerge>>): TeamMergePreview {
  return {
    taskId: task.id,
    source: { branch: plan.source.branch, head: plan.source.head, path: plan.source.path },
    target: { branch: plan.target.branch, head: plan.target.head, path: plan.target.path },
    verification: { by: task.verification!.by, evidence: task.verification!.evidence },
    stat: preview.stat,
    files: preview.files,
    snapshot: plan
  }
}

/** 执行合并；重新预览并比对身份，失败时保留 Git 冲突状态且不自动 push。 */
export async function executeTeamMerge(
  store: TeamStore,
  teamId: string,
  taskId: string,
  expected?: TeamMergePreview
): Promise<TeamMergePreview> {
  const operation = await resolveMerge(store, teamId, taskId)
  const { session, plan } = operation
  const result = teamMergePreview(operation)
  if (expected && !isDeepStrictEqual(result, expected)) {
    throw new TeamError('WORKTREE_CONFLICT', '合并源、目标或核验证据与已确认的预览不一致，请重新确认')
  }
  try {
    await mergeWorktree(session, expected?.snapshot ?? plan)
  } catch (error) {
    throw wrap(error)
  }
  await store.appendEvent(teamId, {
    type: 'task_merged',
    taskId,
    detail: `${plan.source.branch}@${plan.source.head} → ${plan.target.branch}`
  })
  return result
}

function findMember(team: TeamRecord, ref: string): MemberRecord {
  const member = team.members.find((candidate) => candidate.id === ref)
    ?? team.members.find((candidate) => candidate.name === ref)
  if (!member) throw new TeamError('TEAM_MEMBER_NOT_FOUND', `团队成员不存在：${ref}`)
  return member
}

function assertRemovable(store: TeamStore, teamId: string, member: MemberRecord): void {
  if (member.role === 'lead') throw new TeamError('TEAM_FORBIDDEN', '不能删除 lead 的工作树')
  if (member.workspacePending || member.status === 'running' || member.status === 'starting') {
    throw new TeamError('TEAM_INVALID_ARGUMENT', `成员仍在运行，先停止成员：${member.name}`)
  }
  const leased = store.listTasks(teamId).some((task) => task.lease?.memberId === member.id)
  if (leased) throw new TeamError('TEAM_INVALID_ARGUMENT', `成员仍持有任务租约：${member.name}`)
}

/** 成员工作树删除预览：残留计数必须在命令面展示后才可授权。 */
export async function prepareTeamMemberRemoval(
  store: TeamStore,
  teamId: string,
  memberRef: string
): Promise<TeamRemovalPreview> {
  const team = store.readTeam(teamId)
  const member = findMember(team, memberRef)
  assertRemovable(store, teamId, member)
  if (!member.worktree) throw new TeamError('WORKTREE_UNAVAILABLE', `成员没有工作树：${member.name}`)
  const baseBranch = team.host.originBranch
  if (!baseBranch) throw new TeamError('WORKTREE_UNAVAILABLE', '团队未记录来源分支')
  const session: WorktreeSession = {
    path: member.worktree.path,
    branch: member.worktree.branch,
    baseBranch,
    originalCwd: team.host.workspaceRoot
  }
  try {
    const snapshot = await prepareWorktreeRemoval(session, true)
    return {
      memberId: member.id,
      name: member.name,
      path: session.path,
      branch: session.branch,
      head: snapshot.source.head,
      pendingFiles: snapshot.discardedFiles,
      unmergedCommits: snapshot.discardedCommits,
      snapshot
    }
  } catch (error) {
    throw wrap(error)
  }
}

export type ExecuteMemberRemovalOptions = {
  authorizationId: string
  discardChanges: boolean
  expected?: Partial<Pick<TeamRemovalPreview, 'memberId' | 'path' | 'head' | 'snapshot'>>
}

/** 执行成员工作树删除：复核路径/HEAD，残留需要显式 discard 与单次授权。 */
export async function executeTeamMemberRemoval(
  store: TeamStore,
  teamId: string,
  memberRef: string,
  options: ExecuteMemberRemovalOptions
): Promise<{ path: string; discardedFiles: number; discardedCommits: number }> {
  const team = store.readTeam(teamId)
  const member = findMember(team, memberRef)
  assertRemovable(store, teamId, member)
  if (!member.worktree) throw new TeamError('WORKTREE_UNAVAILABLE', `成员没有工作树：${member.name}`)
  const baseBranch = team.host.originBranch
  if (!baseBranch) throw new TeamError('WORKTREE_UNAVAILABLE', '团队未记录来源分支')
  const session: WorktreeSession = {
    path: member.worktree.path,
    branch: member.worktree.branch,
    baseBranch,
    originalCwd: team.host.workspaceRoot
  }
  try {
    const approved = options.expected?.snapshot
    const snapshot = await prepareWorktreeRemoval(session, approved?.changeFingerprint !== undefined)
    if (options.expected?.memberId && options.expected.memberId !== member.id) {
      throw new TeamError('WORKTREE_CONFLICT', '成员与预览不一致，请重新确认')
    }
    if (approved && !isDeepStrictEqual(snapshot, approved)) {
      throw new TeamError('WORKTREE_CONFLICT', '工作树的身份或未提交文件与预览不一致，请重新确认')
    }
    if (options.expected?.path && options.expected.path !== session.path) {
      throw new TeamError('WORKTREE_CONFLICT', '工作树路径与预览不一致，请重新确认')
    }
    if (options.expected?.head && options.expected.head !== snapshot.source.head) {
      throw new TeamError('WORKTREE_CONFLICT', '工作树 HEAD 与预览不一致，请重新确认')
    }
    if ((snapshot.discardedFiles > 0 || snapshot.discardedCommits > 0) && !options.discardChanges) {
      throw new TeamError('TEAM_INVALID_ARGUMENT',
        `存在 ${snapshot.discardedFiles} 个未提交文件、${snapshot.discardedCommits} 个未合并提交，需显式 --discard 授权`)
    }
    if (!options.authorizationId) throw new TeamError('TEAM_INVALID_ARGUMENT', '缺少单次授权 id')
    const removed = await exitWorktree({
      ...session,
      action: 'remove',
      discard_changes: options.discardChanges,
      authorization: {
        id: options.authorizationId,
        worktree: session.path,
        branch: session.branch,
        discardChanges: options.discardChanges,
        snapshot: approved ?? snapshot
      }
    })
    await store.updateTeam(teamId, (record) => {
      const current = record.members.find((candidate) => candidate.id === member.id)
      if (current) delete current.worktree
    })
    await store.appendEvent(teamId, {
      type: 'worktree_removed',
      memberId: member.id,
      detail: session.path
    })
    return {
      path: removed.path,
      discardedFiles: removed.discardedFiles ?? 0,
      discardedCommits: removed.discardedCommits ?? 0
    }
  } catch (error) {
    throw wrap(error)
  }
}

function findReviewTask(team: TeamRecord, member: MemberRecord): TeamTask['id'] | undefined {
  return member.review?.taskId
}

/** 审查工作树删除预览（detached checkout，无分支）。 */
export async function prepareTeamReviewRemoval(
  store: TeamStore,
  teamId: string,
  memberRef: string
): Promise<TeamReviewRemovalPreview> {
  const team = store.readTeam(teamId)
  const member = findMember(team, memberRef)
  if (!member.review) throw new TeamError('WORKTREE_UNAVAILABLE', `成员没有审查工作树：${member.name}`)
  try {
    const snapshot = await prepareReviewWorktreeRemoval({
      cwd: team.host.workspaceRoot,
      path: member.review.path,
      fingerprintChanges: true
    })
    return {
      memberId: member.id,
      taskId: findReviewTask(team, member) ?? member.review.taskId,
      path: snapshot.path,
      commit: snapshot.commit,
      pendingFiles: snapshot.pendingFiles,
      snapshot
    }
  } catch (error) {
    throw wrap(error)
  }
}

export type ExecuteReviewRemovalOptions = {
  authorizationId: string
  discardChanges: boolean
  expectedCommit?: string
  expected?: TeamReviewRemovalPreview
}

/** 执行审查工作树删除：提交未变化且残留改动需显式 discard。 */
export async function executeTeamReviewRemoval(
  store: TeamStore,
  teamId: string,
  memberRef: string,
  options: ExecuteReviewRemovalOptions
): Promise<{ path: string; discardedFiles: number }> {
  const team = store.readTeam(teamId)
  const member = findMember(team, memberRef)
  if (!member.review) throw new TeamError('WORKTREE_UNAVAILABLE', `成员没有审查工作树：${member.name}`)
  try {
    const approved = options.expected
    const snapshot = await prepareReviewWorktreeRemoval({
      cwd: team.host.workspaceRoot,
      path: member.review.path,
      fingerprintChanges: approved?.snapshot.changeFingerprint !== undefined
    })
    if (approved && (approved.memberId !== member.id || approved.taskId !== member.review.taskId ||
        !isDeepStrictEqual(snapshot, approved.snapshot))) {
      throw new TeamError('WORKTREE_CONFLICT', '审查工作树的身份或未提交文件与预览不一致，请重新确认')
    }
    if (options.expectedCommit && options.expectedCommit !== snapshot.commit) {
      throw new TeamError('WORKTREE_CONFLICT', '审查工作树提交与预览不一致，请重新确认')
    }
    if (snapshot.pendingFiles > 0 && !options.discardChanges) {
      throw new TeamError('TEAM_INVALID_ARGUMENT', `审查工作树有 ${snapshot.pendingFiles} 个未提交改动，需显式 --discard 授权`)
    }
    if (!options.authorizationId) throw new TeamError('TEAM_INVALID_ARGUMENT', '缺少单次授权 id')
    await removeReviewWorktree({
      cwd: team.host.workspaceRoot,
      path: snapshot.path,
      expectedCommit: snapshot.commit,
      expectedSnapshot: approved?.snapshot ?? snapshot,
      discardChanges: options.discardChanges
    })
    await store.updateTeam(teamId, (record) => {
      const current = record.members.find((candidate) => candidate.id === member.id)
      if (current) delete current.review
    })
    await store.appendEvent(teamId, {
      type: 'review_removed',
      memberId: member.id,
      taskId: member.review.taskId,
      detail: snapshot.path
    })
    return { path: snapshot.path, discardedFiles: snapshot.pendingFiles }
  } catch (error) {
    throw wrap(error)
  }
}
