// SP011 /team 命令（design §9.1）：团队状态、恢复、合并与受控回收。
// 破坏性动作一律经宿主 confirm；模型工具不提供合并/删除。
import { buildTaskGraph, taskReadiness, type TeamTask } from '../team/index.js'
import { formatTeamBudget } from './team-budget.js'
import { stripVTControlCharacters } from 'node:util'
import type { TuiTeamSurface } from './team-host.js'

export type TeamCommandOptions = {
  team?: TuiTeamSurface
  teamId?: string
  confirm?: (request: { summary: string; preview: string[] }) => Promise<boolean>
}

function fail(text: string): { ok: false; text: string } {
  return { ok: false, text }
}

function findTeam(team: TuiTeamSurface, ref: string | undefined): ReturnType<TuiTeamSurface['read']> | undefined {
  const teams = team.list()
  if (ref) return teams.find((candidate) => candidate.id === ref)
    ?? teams.find((candidate) => candidate.name === ref || candidate.slug === ref)
  const active = team.activeTeamId()
  if (active) return teams.find((candidate) => candidate.id === active)
  return teams.length === 1 ? teams[0] : undefined
}

function taskLine(task: TeamTask, tasks: TeamTask[]): string {
  const graph = buildTaskGraph(tasks)
  const readiness = task.status === 'pending' ? taskReadiness(task, graph).state : undefined
  const owner = task.lease?.memberId ?? task.submission?.by ?? task.assignee ?? '-'
  const deps = task.dependsOn.length > 0 ? task.dependsOn.join(',') : '-'
  const lease = task.lease
    ? ` lease=${Math.max(0, Math.round((task.lease.expiresAt - Date.now()) / 1000))}s`
    : ''
  return `- ${task.id} [${task.status}] owner=${owner} deps=${deps}${readiness ? ` readiness=${readiness}` : ''}${lease}` +
    (task.verification ? ` verified=${task.verification.verdict}` : '')
}

function memberLineSafe(member: {
  id: string; name: string; role: string; status: string; mode: string
  worktree?: { branch: string }
}): string {
  return `${member.id} ${member.role}/${member.status} mode=${member.mode}` +
    (member.worktree ? ` worktree=${member.worktree.branch}` : '')
}

function teamDetail(team: TuiTeamSurface, teamId: string, language: 'zh' | 'en'): string {
  const record = team.read(teamId)
  const tasks = team.tasks(teamId)
  const lines: string[] = [
    `${record.name} · ${record.id} · ${record.status}`,
    `members=${record.members.length}/${record.limits.maxMembers} running<=${record.limits.maxRunning}` +
      ` tokens=${record.usage.tokens} limit=${formatTeamBudget(record.limits, language)}`
  ]
  for (const member of record.members) {
    const current = tasks.find((task) => task.lease?.memberId === member.id)
    lines.push(`${memberLineSafe(member)}${current ? ` task=${current.id}` : ''}`)
  }
  lines.push(language === 'en' ? 'tasks:' : '任务：')
  for (const task of tasks) lines.push(taskLine(task, tasks))
  return lines.join('\n')
}

export async function runTeamCommand(
  args: string,
  options: TeamCommandOptions,
  language: 'zh' | 'en' = 'zh'
): Promise<{ ok: boolean; text: string }> {
  const team = options.team
  if (!team) return fail(language === 'en' ? 'Team host is unavailable.' : '当前宿主未启用团队能力。')
  const [command = 'list', argument = ''] = args.trim().match(/^(\S+)(?:\s+([\s\S]+))?$/)?.slice(1) ?? []
  const commandNames = ['list', 'status', 'resume', 'close', 'delete', 'merge', 'remove', 'remove-review']
  const endTrace = team.traceOperation?.(commandNames.includes(command) ? command : 'invalid-command')
  const selectedTeam = (ref?: string) => options.teamId
    ? team.list().find((candidate) => candidate.id === options.teamId)
    : findTeam(team, ref)
  const operationTeam = () => selectedTeam() ?? (options.teamId ? undefined : team.list()[0])
  const requestConfirmation = options.confirm
  let declined = false
  const confirm: TeamCommandOptions['confirm'] = requestConfirmation && (async (request) => {
    const approved = await requestConfirmation(request)
    declined = !approved
    return approved
  })
  const execute = async (): Promise<{ ok: boolean; text: string }> => {
    if (command === 'list' || command === '') {
      const teams = team.list()
      if (teams.length === 0) return { ok: true, text: language === 'en' ? 'No teams.' : '暂无团队。' }
      const active = team.activeTeamId()
      const lines = teams.map((record) =>
        `- ${record.name} · ${record.id} · ${record.status}${record.id === active ? ' *' : ''}`)
      return { ok: true, text: (language === 'en' ? 'Teams:' : '团队：') + '\n' + lines.join('\n') }
    }
    if (command === 'status') {
      const target = selectedTeam(argument || undefined)
      if (!target) return fail(language === 'en' ? 'Team not found; specify a name.' : '找不到团队，请指定团队名。')
      return { ok: true, text: teamDetail(team, target.id, language) }
    }
    if (command === 'resume') {
      const target = selectedTeam(argument || undefined)
      if (!target) return fail('找不到团队')
      if (!confirm) return fail('恢复团队需要宿主确认')
      const approved = await confirm({
        summary: `接管团队 ${target.name}？`,
        preview: [`团队：${target.name}（${target.id}）`, '将把所有运行中/空闲成员标记为 lost 并按记录重建。']
      })
      if (!approved) return fail('已取消。')
      const resumed = await team.resume(target.id)
      return { ok: true, text: `已接管团队 ${target.name}，重建成员 ${resumed.length} 个。` }
    }
    if (command === 'close') {
      const target = selectedTeam(argument || undefined)
      if (!target) return fail('找不到团队')
      if (!confirm) return fail('关闭团队需要宿主确认')
      const approved = await confirm({
        summary: `关闭团队 ${target.name}？`,
        preview: ['将停止所有成员并取消带租约任务；工作树与记录保留。']
      })
      if (!approved) return fail('已取消。')
      await team.close(target.id)
      return { ok: true, text: `已关闭团队 ${target.name}。` }
    }
    if (command === 'delete') {
      const target = selectedTeam(argument || undefined)
      const en = language === 'en'
      if (!target) return fail(en ? 'Team not found.' : '找不到团队。')
      if (!confirm) return fail(en ? 'Deleting a team requires interactive confirmation.' : '删除团队需要交互确认。')
      const clean = (value: string) => stripVTControlCharacters(value).replace(/[\x00-\x1f\x7f]/g, ' ')
      const wasOpen = target.status !== 'closed'
      if (wasOpen) {
        const name = clean(target.name)
        const approved = await confirm({
          summary: en ? 'Close team ' + name + ' and review deletion?' : '关闭团队 ' + name + ' 并查看删除预览？',
          preview: [en
            ? 'Members and leased tasks will stop. Checkouts are kept until you explicitly confirm deletion.'
            : '成员会停止，带租约的任务会取消。工作树将保留到你明确确认删除。']
        })
        if (!approved) return fail(en ? 'Deletion cancelled.' : '已取消删除。')
        await team.close(target.id)
      }
      const preview = await team.prepareDelete(target.id)
      const name = clean(preview.teamName)
      const count = preview.worktrees.length
      const details = [
        en ? `Team directory: ${clean(preview.teamId)}` : `团队目录：${clean(preview.teamId)}`,
        en ? `Worktrees to remove: ${count}.` : `将回收 ${count} 个工作树。`
      ]
      if (preview.worktrees.some(tree => tree.pendingFiles > 0)) {
        details.push(en ? 'This permanently discards uncommitted files in the listed worktrees.' : '确认后将丢弃以下工作树中的未提交文件，无法恢复。')
      }
      for (const tree of preview.worktrees) {
        const kind = tree.kind === 'review' ? (en ? 'Review' : '审查') : (en ? 'Member' : '成员')
        details.push(en
          ? `${kind} · ${clean(tree.name)} · uncommitted files: ${tree.pendingFiles}`
          : `${kind} · ${clean(tree.name)} · 未提交文件 ${tree.pendingFiles} 个`)
        details.push(clean(tree.path))
        if (tree.unmergedCommits) details.push(en
          ? `  ${tree.unmergedCommits} unmerged commit(s) retained on the member branch.`
          : `  成员分支保留 ${tree.unmergedCommits} 个未合并提交。`)
      }
      const approved = await confirm({
        summary: en ? `Permanently delete team ${name}?` : `永久删除团队 ${name}？`,
        preview: details
      })
      if (!approved) return fail(wasOpen
        ? (en ? 'Deletion cancelled. The team is closed and its worktrees are kept.' : '已取消删除。团队保持关闭，工作树已保留。')
        : (en ? 'Deletion cancelled.' : '已取消删除。'))
      await team.delete(target.id, preview)
      return { ok: true, text: en ? `Deleted team ${name} and removed ${count} worktree(s).` : `已删除团队 ${name}，回收 ${count} 个工作树。` }
    }
    if (command === 'merge') {
      const taskId = argument.trim()
      if (!taskId) return fail('用法：/team merge <taskId>')
      const target = operationTeam()
      if (!target) return fail('找不到团队')
      if (!confirm) return fail('合并需要宿主确认')
      const preview = await team.prepareMerge(target.id, taskId)
      const approved = await confirm({
        summary: `合并 ${preview.source.branch} → ${preview.target.branch}`,
        preview: [
          `源：${preview.source.branch} @ ${preview.source.head}`,
          `目标：${preview.target.branch} @ ${preview.target.head}`,
          `核验：${preview.verification.by} · ${preview.verification.evidence.slice(0, 120)}`,
          ...preview.files.slice(0, 12).map((file) => `  ${file.status} ${file.path}`),
          preview.stat
        ]
      })
      if (!approved) return fail('已取消合并。')
      const merged = await team.merge(target.id, taskId, preview)
      return { ok: true, text: `已合并 ${merged.source.branch} → ${merged.target.branch}（${merged.source.head.slice(0, 8)}）。` }
    }
    if (command === 'remove' || command === 'remove-review') {
      const discard = /--discard\b/.test(argument)
      const discardWarning = discard ? [language === 'en'
        ? 'Confirming discards the remaining changes shown here.'
        : '确认后会丢弃此处预览的残留改动。'] : []
      const memberRef = argument.replace(/--discard\b/g, '').trim()
      if (!memberRef) return fail(`用法：/team ${command} <成员名> [--discard]`)
      const target = operationTeam()
      if (!target) return fail('找不到团队')
      if (!confirm) return fail('回收需要宿主确认')
      if (command === 'remove') {
        const preview = await team.prepareMemberRemoval(target.id, memberRef)
        const approved = await confirm({
          summary: `回收成员 ${preview.name} 的工作树？`,
          preview: [
            ...discardWarning,
            `路径：${preview.path}`,
            `分支：${preview.branch} @ ${preview.head}`,
            `残留：未提交文件 ${preview.pendingFiles} 个、未合并提交 ${preview.unmergedCommits} 个`
          ]
        })
        if (!approved) return fail('已取消。')
        const removed = await team.removeMember(target.id, preview.memberId, {
          authorizationId: `team-remove-${Date.now()}`,
          discardChanges: discard,
          expected: preview
        })
        return { ok: true, text: `已回收 ${removed.path}（丢弃文件 ${removed.discardedFiles} 个、提交 ${removed.discardedCommits} 个）。` }
      }
      const preview = await team.prepareReviewRemoval(target.id, memberRef)
      const approved = await confirm({
        summary: `回收成员 ${memberRef} 的审查工作树？`,
        preview: [
          ...discardWarning,
          `路径：${preview.path}`,
          `提交：${preview.commit}`,
          `残留：未提交文件 ${preview.pendingFiles} 个`
        ]
      })
      if (!approved) return fail('已取消。')
      const removed = await team.removeReview(target.id, preview.memberId, {
        authorizationId: `team-review-remove-${Date.now()}`,
        discardChanges: discard,
        expectedCommit: preview.commit,
        expected: preview
      })
      return { ok: true, text: `已回收审查工作树 ${removed.path}（丢弃文件 ${removed.discardedFiles} 个）。` }
    }
    return fail(
      '用法：/team [list|status <name>|resume <name>|close <name>|delete <name>|merge <taskId>|remove <member> [--discard]|remove-review <member> [--discard]]'
    )
  }
  try {
    const result = await execute()
    endTrace?.(result.ok ? 'success' : declined ? 'cancelled' : 'error')
    return result
  } catch (error) {
    endTrace?.('error', error)
    return fail(error instanceof Error ? error.message : String(error))
  }
}
