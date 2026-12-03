import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  exitWorktree,
  isValidWorktreeName,
  listWorktrees,
  removeReviewWorktree,
  repoSlug,
  type ReviewWorktreeRemovalSnapshot,
  type WorktreeRemovalSnapshot
} from '../git/worktree.js'
import { dataRoot } from '../storage/paths.js'
import { resolvePhysicalPath } from '../workspace/paths.js'
import { prepareTeamMemberRemoval, prepareTeamReviewRemoval } from './integration.js'
import type { TeamStore } from './store.js'
import { TeamError, type TeamRecord } from './types.js'

export type TeamDeleteTarget = {
  memberId: string
  name: string
  kind: 'member' | 'review'
  path: string
  pendingFiles: number
  unmergedCommits: number
}
export type TeamDeletePreview = {
  teamId: string
  teamName: string
  token: string
  worktrees: TeamDeleteTarget[]
}
type Target = TeamDeleteTarget & {
  branch?: string
  checkoutIdentity?: string
  reviewCommit?: string
  memberIds: string[]
  memberSnapshot?: WorktreeRemovalSnapshot
  reviewSnapshot?: ReviewWorktreeRemovalSnapshot
}

function conflict(message: string): never {
  throw new TeamError('WORKTREE_CONFLICT', message)
}
function canonical(path: string) {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}
function physical(path: string) {
  return canonical(resolvePhysicalPath(path))
}
/** Accept filesystem aliases, including 8.3 names. Reject links in every component. */
function unlinkedDirectoryPath(path: string, message: string): string {
  let current = resolve(path)
  const missing: string[] = []
  let existing: string | undefined
  for (;;) {
    const entry = lstatSync(current, { throwIfNoEntry: false })
    if (entry) {
      // Windows junctions are reported as symbolic links by lstat.
      if (!entry.isDirectory() || entry.isSymbolicLink()) conflict(message)
      existing ??= current
    } else if (!existing) {
      missing.unshift(basename(current))
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  if (!existing) conflict(message)
  return join(realpathSync.native(existing), ...missing)
}
function checkoutIdentity(path: string): string | undefined {
  const dir = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!dir) return undefined
  const link = lstatSync(join(path, '.git'), { bigint: true })
  if (!dir.isDirectory() || !link.isFile()) conflict('工作树目录或 Git 登记文件异常：' + path)
  return [dir.dev, dir.ino, dir.birthtimeNs, link.dev, link.ino, link.birthtimeNs].join(':')
}
function encloses(parent: string, child: string) {
  const rest = relative(parent, child)
  return rest === '' || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + sep))
}

export function createTeamDeletion(
  store: TeamStore,
  home: string | undefined,
  currentWorkspace: () => string
) {
  // Keep the expensive Git/file fingerprints in this host. The UI only receives paths and counts.
  const previews = new Map<string, { token: string; revision: number; targets: Target[] }>()

  async function collect(team: TeamRecord): Promise<Target[]> {
    if (team.status !== 'closed') throw new TeamError('TEAM_FORBIDDEN', '只允许删除已关闭的团队')
    if (
      team.members.some(
        (m) => m.workspacePending || (m.role !== 'lead' && ['running', 'starting'].includes(m.status))
      )
    )
      throw new TeamError('TEAM_BUSY', '团队仍有成员运行或正在准备工作树')
    if (store.listTasks(team.id).some((task) => task.lease))
      throw new TeamError('TEAM_BUSY', '团队仍有有效租约，不能删除')
    if (!team.members.some((m) => m.worktree || m.review)) return []
    const origin = physical(team.host.workspaceRoot)
    const root = join(dataRoot(home), 'worktrees', repoSlug(team.host.workspaceRoot))
    const managed = canonical(unlinkedDirectoryPath(root, '工作树根目录的真实路径发生变化'))
    const entries = await listWorktrees(team.host.workspaceRoot)
    const others = store.listTeams().filter((other) => other.id !== team.id)
    const workspaces = others.map((other) => physical(other.host.workspaceRoot))
    const claimed = others
      .flatMap((other) => other.members.flatMap((m) => [m.worktree?.path, m.review?.path]))
      .filter((path): path is string => !!path)
      .map(physical)
    const targets: Target[] = []
    for (const member of team.members) {
      for (const kind of ['member', 'review'] as const) {
        const checkout = kind === 'member' ? member.worktree : member.review
        if (!checkout) continue
        if (!isAbsolute(checkout.path)) conflict('工作树归属或目录边界不符：' + checkout.path)
        const path = unlinkedDirectoryPath(checkout.path, '工作树归属或目录边界不符：' + checkout.path)
        const key = canonical(path)
        const name = basename(path)
        const suffix = kind === 'member' ? member.name : member.review!.taskId
        const typePrefix = kind === 'member' ? 't-' : 'r-'
        if (
          member.role === 'lead' ||
          !isAbsolute(path) ||
          !isValidWorktreeName(name) ||
          !name.startsWith(typePrefix) ||
          !name.endsWith('-' + suffix) ||
          canonical(dirname(path)) !== managed ||
          encloses(key, physical(currentWorkspace())) ||
          encloses(key, origin) ||
          key === physical(entries[0].path)
        )
          conflict('工作树归属或目录边界不符：' + path)
        if (
          workspaces.some((other) => encloses(key, other)) ||
          claimed.some((other) => encloses(key, other) || encloses(other, key))
        )
          conflict('工作树归属与其他团队冲突：' + path)
        if (
          kind === 'member' &&
          (member.worktree!.baseBranch !== team.host.originBranch ||
            member.worktree!.branch !== member.worktree!.baseBranch + '-budingx/' + name)
        )
          conflict('成员工作树的专用分支与登记不符：' + path)
        const already = targets.find((target) => canonical(target.path) === key)
        if (already) {
          if (
            kind !== 'review' ||
            already.kind !== 'review' ||
            already.reviewCommit !== member.review!.commit
          )
            conflict('同一工作树有冲突的成员登记：' + path)
          already.memberIds.push(member.id)
          already.name += '、' + member.name
          continue
        }
        const base = {
          memberId: member.id,
          memberIds: [member.id],
          checkoutIdentity: checkoutIdentity(path),
          ...(kind === 'review' ? { reviewCommit: member.review!.commit } : {}),
          name: member.name,
          kind,
          path,
          pendingFiles: 0,
          unmergedCommits: 0
        }
        // After interruption Git may already have removed this exact directory. Never unlink unknown remnants.
        if (!lstatSync(path, { throwIfNoEntry: false })) {
          if (entries.some((entry) => physical(entry.path) === key))
            conflict('工作树目录缺失但 Git 仍登记，请先核对：' + path)
          targets.push(base)
        } else if (kind === 'member') {
          const result = await prepareTeamMemberRemoval(store, team.id, member.id)
          targets.push({
            ...base,
            branch: result.branch,
            memberSnapshot: result.snapshot,
            pendingFiles: result.pendingFiles,
            unmergedCommits: result.unmergedCommits
          })
        } else {
          const result = await prepareTeamReviewRemoval(store, team.id, member.id)
          if (result.commit !== member.review!.commit) conflict('审查工作树 HEAD 与登记提交不同：' + path)
          targets.push({ ...base, reviewSnapshot: result.snapshot, pendingFiles: result.pendingFiles })
        }
      }
    }
    return targets
  }

  async function prepareDelete(teamId: string): Promise<TeamDeletePreview> {
    const team = store.readTeam(teamId)
    const targets = await collect(team)
    const token = randomUUID()
    previews.set(teamId, { token, revision: team.revision, targets })
    const worktrees = targets.map(({ memberId, name, kind, path, pendingFiles, unmergedCommits }) => ({
      memberId,
      name,
      kind,
      path,
      pendingFiles,
      unmergedCommits
    }))
    return { teamId, teamName: team.name, token, worktrees }
  }

  async function deleteTeam(teamId: string, expected?: TeamDeletePreview) {
    const approved = previews.get(teamId)
    if (expected && (expected.teamId !== teamId || !approved || approved.token !== expected.token))
      conflict('删除预览已过期，请重新确认')
    previews.delete(teamId)
    await store.removeTeamWithCheckouts(teamId, async (team, checkpoint) => {
      if (!expected && team.members.some((m) => m.worktree || m.review))
        throw new TeamError('TEAM_INVALID_ARGUMENT', '删除团队工作树需要先预览并确认')
      const targets = await collect(team)
      if (
        expected &&
        (team.revision !== approved!.revision || !isDeepStrictEqual(targets, approved!.targets))
      )
        conflict('团队工作树或未提交内容发生变化，请重新确认')
      for (const target of targets) {
        const changed = '工作树目录在审批后发生变化，请重新确认'
        if (
          canonical(unlinkedDirectoryPath(target.path, changed)) !== canonical(target.path) ||
          checkoutIdentity(target.path) !== target.checkoutIdentity
        ) conflict(changed)
        if (target.memberSnapshot) {
          await exitWorktree({
            path: target.path,
            originalCwd: team.host.workspaceRoot,
            baseBranch: team.host.originBranch!,
            branch: target.branch!,
            action: 'remove',
            keepBranch: true,
            discard_changes: true,
            authorization: {
              id: approved!.token,
              worktree: target.path,
              branch: target.branch!,
              discardChanges: true,
              snapshot: target.memberSnapshot
            }
          })
        } else if (target.reviewSnapshot) {
          await removeReviewWorktree({
            cwd: team.host.workspaceRoot,
            path: target.path,
            expectedCommit: target.reviewSnapshot.commit,
            expectedSnapshot: target.reviewSnapshot,
            discardChanges: true
          })
        }
        for (const memberId of target.memberIds) checkpoint(memberId, target.kind)
      }
    })
  }
  return { prepareDelete, delete: deleteTeam }
}
