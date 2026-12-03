// SP011 团队面板（design §9.1）：成员/任务/租约/依赖与受控停止、取消。
import { stripVTControlCharacters } from 'node:util'
import { Box, Text, useWindowSize, type Key } from 'ink'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { buildTaskGraph, taskReadiness, type TeamRecord, type TeamTask } from '../team/index.js'
import type { PanelInput } from './panels.js'
import { renderTextLines } from './render/reducer.js'
import { formatTeamBudget } from './team-budget.js'
import { runTeamCommand } from './team-command.js'
import type { TeamSettings, TuiTeamSurface } from './team-host.js'
import { TeamSettingsForm } from './team-settings-form.js'

type Row =
  | { kind: 'member'; key: string; member: TeamRecord['members'][number] }
  | { kind: 'task'; key: string; task: TeamTask }

type TeamConfirmation = { summary: string; preview: string[]; resolve: (approved: boolean) => void }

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
  const { columns, rows: terminalRows } = useWindowSize()
  const [snapshot, setSnapshot] = useState(() => ({ teams: team.list(), active: team.activeTeamId(), tasks: [] as TeamTask[] }))
  const [teamId, setTeamId] = useState<string>()
  const [overview, setOverview] = useState(false)
  const [form, setForm] = useState<'new' | TeamRecord>()
  const [selectedKey, setSelectedKey] = useState<string>()
  const [detailKey, setDetailKey] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [busy, setBusy] = useState(false)
  const operation = useRef(false)
  const [confirmation, setConfirmation] = useState<TeamConfirmation>()
  const [previewStart, setPreviewStart] = useState(0)
  const confirmationRef = useRef<TeamConfirmation | undefined>(undefined)
  const current = snapshot.teams.find((entry) => entry.id === teamId)
    ?? snapshot.teams.find((entry) => entry.id === snapshot.active)
    ?? snapshot.teams[0]
  const currentId = current?.id
  const teamIndex = snapshot.teams.findIndex((entry) => entry.id === currentId)
  const pageSize = Math.min(14, Math.max(1, terminalRows - 9))
  const firstTeamIndex = Math.max(0, teamIndex - pageSize + 1)
  const previewLines = confirmation ? renderTextLines(
    stripVTControlCharacters([confirmation.summary, ...confirmation.preview].join('\n'))
      .replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ''),
    columns - 2
  ) : []
  const lastPreviewStart = Math.max(0, previewLines.length - pageSize)
  const previewOffset = Math.min(previewStart, lastPreviewStart)

  function refresh() {
    const teams = team.list()
    const active = team.activeTeamId()
    const tasks = overview && currentId && teams.some((entry) => entry.id === currentId) ? team.tasks(currentId) : []
    setSnapshot({ teams, active, tasks })
  }

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 1000)
    return () => clearInterval(timer)
  }, [team, currentId, overview])
  useEffect(() => () => {
    confirmationRef.current?.resolve(false)
    confirmationRef.current = undefined
  }, [])

  const tasks = snapshot.tasks
  const rows: Row[] = current
    ? [
        ...current.members.map((member) => ({ kind: 'member' as const, key: `member:${member.id}`, member })),
        ...tasks.map((task) => ({ kind: 'task' as const, key: `task:${task.id}`, task }))
      ]
    : []
  const selectedIndex = Math.max(0, rows.findIndex((row) => row.key === selectedKey))
  const firstRowIndex = Math.max(0, selectedIndex - pageSize + 1)
  const detailRow = rows.find((row) => row.key === detailKey)
  const activeRow = detailRow ?? rows[selectedIndex]

  function ask(request: { summary: string; preview: string[] }): Promise<boolean> {
    return new Promise((resolve) => {
      const next = { ...request, resolve }
      confirmationRef.current = next
      setConfirmation(next)
      setPreviewStart(0)
    })
  }

  function run(action: () => Promise<string>) {
    if (operation.current) return
    operation.current = true
    setBusy(true)
    setNotice(undefined)
    void action().then((message) => {
      refresh()
      setNotice(message)
    }).catch((error) => setNotice(error instanceof Error ? error.message : String(error))).finally(() => {
      operation.current = false
      setBusy(false)
    })
  }

  function saveForm(settings: TeamSettings) {
    if (!form) return
    const isNew = form === 'new'
    run(async () => {
      const trace = team.traceOperation?.(isNew ? 'create' : 'edit')
      try {
        const saved = isNew ? await team.createTeam(settings) : await team.updateTeamSettings(form.id, settings)
        setTeamId(saved.id)
        setForm(undefined)
        trace?.('success')
        return isNew ? pick('已创建团队。', 'Team created.') : pick('已保存团队。', 'Team saved.')
      } catch (error) {
        trace?.('error', error)
        throw error
      }
    })
  }

  function runCommand(command: string, argument = '', discardFor?: string) {
    if (!current) return
    run(async () => {
      const confirm = (request: { summary: string; preview: string[] }) => {
        if (!discardFor) return ask(request)
        const target = command === 'remove-review' ? pick('审查工作树', 'review checkout') : pick('工作树', 'worktree')
        return ask({ ...request, summary: pick(
          `放弃残留并回收 ${discardFor} 的${target}？`,
          `Discard and reclaim ${discardFor}'s ${target}?`
        ) })
      }
      const args = `${command} ${argument}${discardFor ? ' --discard' : ''}`
      const result = await runTeamCommand(args, { team, teamId: current.id, confirm }, lang)
      return result.text
    })
  }

  function handleKey(text: string, key: Key) {
    const shortcut = !key.ctrl && !key.meta && !key.super ? text.toLowerCase() : ''
    const delta = key.upArrow ? -1 : key.downArrow ? 1 : 0
    const request = confirmationRef.current
    if (request) {
      if (shortcut === 'y' || shortcut === 'n' || key.escape) {
        confirmationRef.current = undefined
        setConfirmation(undefined)
        request.resolve(shortcut === 'y')
      } else if (delta || key.pageDown || key.pageUp) {
        const step = key.pageDown ? pageSize : key.pageUp ? -pageSize : delta
        setPreviewStart(Math.max(0, Math.min(lastPreviewStart, previewOffset + step)))
      }
      return
    }
    if (operation.current) return
    if (key.escape) {
      if (detailKey) setDetailKey(undefined)
      else if (overview) { setOverview(false); setNotice(undefined) }
      else close()
      return
    }
    if (!overview) {
      if (delta || key.home || key.end) {
        const index = key.home ? 0 : key.end ? snapshot.teams.length - 1 : teamIndex + delta
        const target = snapshot.teams[index]
        if (target) { setTeamId(target.id); setNotice(undefined) }
      } else if (shortcut === 'n' || shortcut === 'e' && current && current.status !== 'closed') {
        setNotice(undefined)
        setForm(shortcut === 'n' ? 'new' : current)
      } else if (current) {
        if (key.return) {
          setOverview(true)
          setSelectedKey(undefined)
          setNotice(undefined)
        } else if (shortcut === 'u' && current.status !== 'closed') {
          run(async () => {
            team.bindTeam(current.id)
            return pick('已切换当前团队。', 'Team selected.')
          })
        } else if (shortcut === 'r' && current.status !== 'closed') runCommand('resume', current.id)
        else if (shortcut === 'c' && current.status !== 'closed') runCommand('close', current.id)
        else if (shortcut === 'd' && current.status === 'closed') runCommand('delete', current.id)
      }
      return
    }
    if (key.return && activeRow) {
      setSelectedKey(activeRow.key)
      setDetailKey(activeRow.key)
      return
    }
    if (!detailRow && delta) {
      const target = rows[selectedIndex + delta]
      if (target) setSelectedKey(target.key)
      return
    }
    if (!current || !activeRow) return
    if (activeRow.kind === 'member') {
      const { member } = activeRow
      const discard = key.shift || text === 'W' || text === 'V'
      if (shortcut === 'w' && member.worktree) runCommand('remove', member.id, discard ? member.name : undefined)
      if (shortcut === 'v' && member.review) runCommand('remove-review', member.id, discard ? member.name : undefined)
      if (shortcut !== 's') return
      if (member.role === 'lead') {
        setNotice(pick('不能停止 lead', 'Cannot stop the lead'))
        return
      }
      run(async () => {
        const endTrace = team.traceOperation?.('stop-member')
        if (!await ask({ summary: pick(`停止成员 ${member.name}？`, `Stop member ${member.name}?`), preview: [] })) {
          endTrace?.('cancelled')
          return ''
        }
        try {
          await team.stopMember(current.id, member.id)
          endTrace?.('success')
          return pick(`已停止 ${member.name}。`, `Stopped ${member.name}.`)
        } catch (error) { endTrace?.('error', error); throw error }
      })
    } else {
      const { task } = activeRow
      if (shortcut === 'm') runCommand('merge', task.id)
      if (shortcut !== 'x') return
      run(async () => {
        const endTrace = team.traceOperation?.('cancel-task')
        if (!await ask({ summary: pick(`取消任务 ${task.id}？`, `Cancel task ${task.id}?`), preview: [] })) {
          endTrace?.('cancelled')
          return ''
        }
        try {
          await team.cancelTask(current.id, task.id, 'user cancel')
          endTrace?.('success')
          return pick(`已取消 ${task.id}。`, `Cancelled ${task.id}.`)
        } catch (error) { endTrace?.('error', error); throw error }
      })
    }
  }

  useLayoutEffect(() => {
    if (form) return
    input.current = { key: handleKey, paste: () => {} }
    return () => { input.current = undefined }
  })

  if (form) return <TeamSettingsForm team={form === 'new' ? undefined : form} lang={lang} input={input}
    notice={notice} busy={busy} save={saveForm} close={() => { setForm(undefined); setNotice(undefined) }} />

  if (confirmation) return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray">
      {previewLines.slice(previewOffset, previewOffset + pageSize).map((line, index) => (
        <Text key={previewOffset + index} color={previewOffset + index === 0 ? 'yellow' : undefined} wrap="truncate-end">{line || ' '}</Text>
      ))}
      {lastPreviewStart > 0 && <Text dimColor>{pick('↑↓ / PgUp/PgDn 滚动', 'Up/Down / PgUp/PgDn scroll')}</Text>}
      <Text dimColor>{pick('Y 确认 · N/Esc 返回', 'Y Confirm · N/Esc Back')}</Text>
    </Box>
  )

  if (!overview || !current) return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray">
      <Text bold>{pick('团队管理', 'Team management')}</Text>
      {snapshot.teams.length === 0 && <Text dimColor>{pick('暂无团队。', 'No teams.')}</Text>}
      {snapshot.teams.slice(firstTeamIndex, firstTeamIndex + pageSize).map((entry) => (
        <Text key={entry.id} inverse={entry.id === currentId} wrap="truncate-end">
          {entry.id === currentId ? '> ' : '  '}{entry.name} · {entry.status}
          {entry.id === snapshot.active && pick(' [当前]', ' [current]')}
        </Text>
      ))}
      <Text dimColor>{current ? pick('↑↓ 选择 · Enter 详情 · N 新建', 'Up/Down Select · Enter Details · N New') : pick('N 新建', 'N New')}</Text>
      {current && (current.status === 'closed' ?
        <Text dimColor>{pick('D 删除团队… · Esc 关闭', 'D Delete team… · Esc Close')}</Text> :
        <Text dimColor>{pick('E 编辑 · U 使用 · R 接管 · C 关闭团队 · Esc 返回', 'E Edit · U Use · R Resume · C Close team · Esc Back')}</Text>)}
      {!current && <Text dimColor>{pick('Esc 关闭', 'Esc Close')}</Text>}
      {notice && <Text color="yellow" wrap="wrap">{notice}</Text>}
      {busy && <Text dimColor>{pick('正在处理…', 'Working…')}</Text>}
    </Box>
  )

  const detail = detailRow
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray">
      <Text bold>{pick('团队', 'Teams')}{current ? ` · ${current.name} · ${current.status}` : ''}</Text>
      {!current && <Text dimColor>{pick('暂无团队。', 'No teams.')}</Text>}
      {current && !detail && (
        <>
          <Text dimColor>
            {pick('成员', 'Members')} {current.members.length}/{current.limits.maxMembers} ·
            {' '}{pick('预算', 'tokens')} {current.usage.tokens} / {formatTeamBudget(current.limits, lang)}
          </Text>
          {rows.slice(firstRowIndex, firstRowIndex + pageSize).map((row, index) => {
            const selected = firstRowIndex + index === selectedIndex
            const label = row.kind === 'member'
              ? `[${pick('成员', 'Member')}] ${row.member.name} · ${memberLabel(row, tasks.find((task) => task.lease?.memberId === row.member.id))}`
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
      {notice && <Text color="yellow" wrap="wrap">{notice}</Text>}
      {busy && <Text dimColor>{pick('正在处理…', 'Working…')}</Text>}
      {activeRow?.kind === 'member' && activeRow.member.role !== 'lead' && (
        <>
          <Text dimColor>{pick('S 停止成员', 'S Stop member')}
            {activeRow.member.worktree && pick(' · W 回收工作树', ' · W Reclaim worktree')}
            {activeRow.member.review && pick(' · V 回收审查工作树', ' · V Reclaim review checkout')}
          </Text>
          {(activeRow.member.worktree || activeRow.member.review) && <Text dimColor>
            {[activeRow.member.worktree ? 'Shift+W' : '', activeRow.member.review ? 'Shift+V' : ''].filter(Boolean).join(' / ')}
            {pick(' 放弃残留并回收', ' Discard and reclaim')}
          </Text>}
        </>
      )}
      {activeRow?.kind === 'task' && <Text dimColor>{pick('X 取消任务 · M 合并', 'X Cancel task · M Merge')}</Text>}
      <Text dimColor>
        {detail
          ? pick('Esc 返回', 'Esc Back')
          : pick('↑↓ 选择 · Enter 详情 · Esc 返回', 'Up/Down Select · Enter Details · Esc Back')}
      </Text>
    </Box>
  )
}
