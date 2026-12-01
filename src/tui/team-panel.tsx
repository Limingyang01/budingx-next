// SP011 团队面板（design §9.1）：成员/任务/租约/依赖与受控停止、取消。
import { Box, Text } from 'ink'
import { useEffect, useState, type RefObject } from 'react'
import { buildTaskGraph, taskReadiness, type TeamRecord, type TeamTask } from '../team/index.js'
import { usePanelInput, type PanelInput } from './panels.js'
import type { TuiTeamSurface } from './team-host.js'

type Row =
  | { kind: 'member'; key: string; member: TeamRecord['members'][number] }
  | { kind: 'task'; key: string; task: TeamTask }

function rowKey(row: Row): string {
  return row.key
}

function memberLabel(row: Extract<Row, { kind: 'member' }>, current: TeamTask | undefined): string {
  const { member } = row
  return `${member.role}/${member.status} mode=${member.mode}` +
    (member.worktree ? ` wt=${member.worktree.branch}` : '') +
    (current ? ` task=${current.id}` : '')
}

function taskLabel(row: Extract<Row, { kind: 'task' }>, tasks: TeamTask[]): string {
  const { task } = row
  const readiness = task.status === 'pending' ? taskReadiness(task, buildTaskGraph(tasks)).state : undefined
  const owner = task.lease?.memberId ?? task.submission?.by ?? task.assignee ?? '-'
  const deps = task.dependsOn.length > 0 ? ` deps=${task.dependsOn.join(',')}` : ''
  return `${task.status} owner=${owner}${deps}${readiness ? ` readiness=${readiness}` : ''}`
}

export function TeamPanel({ team, lang, input, close }: {
  team: TuiTeamSurface
  lang: 'zh' | 'en'
  input: RefObject<PanelInput | undefined>
  close: () => void
}) {
  const pick = (zh: string, en: string) => lang === 'zh' ? zh : en
  const [snapshot, setSnapshot] = useState<{ teams: TeamRecord[]; teamId?: string; tasks: TeamTask[] }>(() => {
    const teams = team.list()
    const teamId = team.activeTeamId() ?? teams[0]?.id
    return { teams, teamId, tasks: teamId ? team.tasks(teamId) : [] }
  })
  const [selectedKey, setSelectedKey] = useState<string>()
  const [detailKey, setDetailKey] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [pending, setPending] = useState<{ kind: 'member' | 'task'; id: string; name: string }>()

  useEffect(() => {
    const refresh = () => {
      const teams = team.list()
      const teamId = snapshot.teamId && teams.some((entry) => entry.id === snapshot.teamId)
        ? snapshot.teamId
        : team.activeTeamId() ?? teams[0]?.id
      setSnapshot({ teams, teamId, tasks: teamId ? team.tasks(teamId) : [] })
    }
    refresh()
    const timer = setInterval(refresh, 1000)
    return () => clearInterval(timer)
  }, [team, snapshot.teamId])

  const current = snapshot.teams.find((entry) => entry.id === snapshot.teamId) ?? snapshot.teams[0]
  const tasks = snapshot.tasks
  const rows: Row[] = current
    ? [
        ...current.members.map((member) => ({ kind: 'member' as const, key: `member:${member.id}`, member })),
        ...tasks.map((task) => ({ kind: 'task' as const, key: `task:${task.id}`, task }))
      ]
    : []
  const selectedIndex = Math.max(0, rows.findIndex((row) => rowKey(row) === selectedKey))
  const detailRow = rows.find((row) => rowKey(row) === detailKey)
  const activeRow = detailRow ?? rows[selectedIndex]

  async function applyPending(): Promise<void> {
    const action = pending
    if (!action || !current) return
    setPending(undefined)
    const endTrace = team.traceOperation?.(action.kind === 'member' ? 'stop-member' : 'cancel-task')
    try {
      if (action.kind === 'member') {
        await team.stopMember(current.id, action.id)
        setNotice(pick(`已停止 ${action.name}。`, `Stopped ${action.name}.`))
      } else {
        await team.cancelTask(current.id, action.id, 'user cancel')
        setNotice(pick(`已取消 ${action.name}。`, `Cancelled ${action.name}.`))
      }
      endTrace?.('success')
    } catch (error) {
      endTrace?.('error', error)
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  usePanelInput(input, (text, key) => {
    const shortcut = !key.ctrl && !key.meta && !key.super ? text.toLowerCase() : ''
    if (pending) {
      if (shortcut === 'y') void applyPending()
      if (shortcut === 'n' || key.escape) {
        team.traceOperation?.(pending.kind === 'member' ? 'stop-member' : 'cancel-task')('cancelled')
        setPending(undefined)
      }
      return
    }
    if (key.escape) {
      if (detailKey) setDetailKey(undefined)
      else close()
      return
    }
    if (key.return && activeRow) {
      setSelectedKey(rowKey(activeRow))
      setDetailKey(rowKey(activeRow))
      return
    }
    if (key.upArrow || key.downArrow) {
      const target = rows[selectedIndex + (key.upArrow ? -1 : 1)]
      if (target) setSelectedKey(rowKey(target))
      return
    }
    if (shortcut === 's' && activeRow?.kind === 'member') {
      const member = activeRow.member
      if (member.role === 'lead') {
        setNotice(pick('不能停止 lead', 'Cannot stop the lead'))
        return
      }
      setPending({ kind: 'member', id: member.id, name: member.name })
      return
    }
    if (shortcut === 'x' && activeRow?.kind === 'task') {
      setPending({ kind: 'task', id: activeRow.task.id, name: activeRow.task.id })
    }
  }, [rows, selectedIndex, detailKey, current, team, pending])

  const detail = detailRow
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray">
      <Text bold>{pick('团队', 'Teams')}{current ? ` · ${current.name} · ${current.status}` : ''}</Text>
      {!current && <Text dimColor>{pick('暂无团队。', 'No teams.')}</Text>}
      {current && !detail && (
        <>
          <Text dimColor>
            {pick('成员', 'Members')} {current.members.length}/{current.limits.maxMembers} ·
            {' '}{pick('预算', 'tokens')} {current.usage.tokens}{current.limits.tokenBudget ? `/${current.limits.tokenBudget}` : ''}
          </Text>
          {rows.slice(0, 14).map((row, index) => {
            const selected = index === selectedIndex
            const label = row.kind === 'member'
              ? `[成员] ${row.member.name} · ${memberLabel(row, tasks.find((task) => task.lease?.memberId === row.member.id))}`
              : `[${row.task.id}] ${row.task.subject} · ${taskLabel(row, tasks)}`
            return (
              <Text key={row.key} color={selected ? '#56b6c2' : undefined} wrap="truncate-end">
                {selected ? '> ' : '  '}{label}
              </Text>
            )
          })}
          {rows.length === 0 && <Text dimColor>{pick('没有成员或任务。', 'No members or tasks.')}</Text>}
        </>
      )}
      {current && detail && detail.kind === 'member' && (
        <>
          <Text bold>{detail.member.name} · {detail.member.id}</Text>
          <Text>{memberLabel(detail, tasks.find((task) => task.lease?.memberId === detail.member.id))}</Text>
          <Text dimColor>incarnation={detail.member.incarnation} tokens={detail.member.usage.tokens}</Text>
        </>
      )}
      {current && detail && detail.kind === 'task' && (
        <>
          <Text bold>{detail.task.id} · {detail.task.subject}</Text>
          <Text>{taskLabel(detail, tasks)}</Text>
          <Text wrap="truncate-end">{detail.task.description}</Text>
          {detail.task.submission && (
            <Text dimColor>
              submission={detail.task.submission.id} commit={detail.task.submission.commit?.slice(0, 12) ?? '-'}
            </Text>
          )}
          {detail.task.verification && (
            <Text dimColor>verify={detail.task.verification.verdict} by={detail.task.verification.by}</Text>
          )}
        </>
      )}
      {pending && (
        <>
          <Text color="yellow" wrap="truncate-end">
            {pending.kind === 'member'
              ? pick(`停止成员 ${pending.name}？`, `Stop member ${pending.name}?`)
              : pick(`取消任务 ${pending.name}？`, `Cancel task ${pending.name}?`)}
          </Text>
          <Text dimColor>{pick('y 确认 · n/Esc 返回', 'y confirm · n/Esc back')}</Text>
        </>
      )}
      {notice && !pending && <Text color="yellow">{notice}</Text>}
      <Text dimColor>
        {detail
          ? pick('Esc 返回', 'Esc back')
          : pick('↑↓ 选择 · Enter 详情 · s 停止成员 · x 取消任务 · Esc 关闭', 'Up/Down select · Enter details · s stop member · x cancel task · Esc close')}
      </Text>
    </Box>
  )
}
