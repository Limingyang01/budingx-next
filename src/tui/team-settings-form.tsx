import { Box, Text, type Key } from 'ink'
import { useLayoutEffect, useReducer, useState, type RefObject } from 'react'
import type { TeamRecord } from '../team/index.js'
import { formatTeamBudget } from './team-budget.js'
import { EditorBuffer } from './editor/buffer.js'
import { applyKey } from './editor/keys.js'
import type { PanelInput } from './panels.js'
import type { TeamSettings } from './team-host.js'

const fields = ['name', 'maxMembers', 'maxRunning', 'tokenBudget', 'save'] as const
type TextField = Exclude<(typeof fields)[number], 'save'>

function makeEditor(value: string | number | undefined): EditorBuffer {
  const buffer = new EditorBuffer()
  if (value !== undefined) buffer.setText(String(value))
  return buffer
}

export function TeamSettingsForm({ team, lang, input, notice, busy, save, close }: {
  team?: TeamRecord
  lang: 'zh' | 'en'
  input: RefObject<PanelInput | undefined>
  notice: string | undefined
  busy: boolean
  save: (settings: TeamSettings) => void
  close: () => void
}) {
  const pick = (zh: string, en: string) => lang === 'zh' ? zh : en
  const [index, setIndex] = useState(0)
  const [validation, setValidation] = useState<string>()
  const [, renderEdit] = useReducer((revision: number) => revision + 1, 0)
  const [editors] = useState<Record<TextField, EditorBuffer>>(() => ({
    name: makeEditor(team?.name),
    maxMembers: makeEditor(team?.limits.maxMembers),
    maxRunning: makeEditor(team?.limits.maxRunning),
    tokenBudget: makeEditor(team?.limits.tokenBudget)
  }))
  const [nonNumericBudget, setNonNumericBudget] = useState<'default' | 'unlimited'>(
    team?.limits.tokenBudgetMode ?? 'default'
  )
  const field = fields[index]
  const labels = {
    name: pick('团队名称', 'Team name'),
    maxMembers: pick('成员上限', 'Member limit'),
    maxRunning: pick('并行上限', 'Concurrent limit'),
    tokenBudget: pick('Token 预算', 'Token budget'),
    save: pick('保存', 'Save')
  }

  function submit() {
    const settings: TeamSettings = { name: editors.name.text.trim() }
    if (settings.name.length < 1 || settings.name.length > 80) {
      setValidation(pick('团队名称须为 1 至 80 个字符。', 'Enter a team name of 1 to 80 characters.'))
      setIndex(0)
      return
    }
    for (const limit of ['maxMembers', 'maxRunning', 'tokenBudget'] as const) {
      const value = editors[limit].text.trim()
      if (!value) continue
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
        setValidation(pick(`${labels[limit]}必须是正整数。`, `${labels[limit]} must be a positive integer.`))
        setIndex(fields.indexOf(limit))
        return
      }
      settings[limit] = Number(value)
    }
    if (settings.tokenBudget === undefined) settings.tokenBudgetMode = nonNumericBudget
    setValidation(undefined)
    save(settings)
  }

  function insert(text: string) {
    if (busy || field === 'save' || !text) return
    if (/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text)) {
      setValidation(pick('请输入单行文本。', 'Enter a single line of text.'))
      return
    }
    editors[field].insert(text)
    setValidation(undefined)
    renderEdit()
  }

  function handleKey(text: string, key: Key) {
    if (busy) return
    if (key.escape) return close()
    if (field === 'tokenBudget' && text === ' ' && !key.ctrl && !key.meta) {
      const next = (editors.tokenBudget.text || nonNumericBudget === 'default') ? 'unlimited' : 'default'
      editors.tokenBudget.clear()
      setNonNumericBudget(next)
      setValidation(undefined)
      renderEdit()
      return
    }
    if (key.return && field === 'save') return submit()
    if (key.tab || key.upArrow || key.downArrow || key.return) {
      const delta = key.upArrow || key.shift && key.tab ? -1 : 1
      setIndex((previous) => (previous + delta + fields.length) % fields.length)
      return
    }
    if (field === 'save' || key.ctrl && text === 'j') return
    if (text && !key.ctrl && !key.meta && !key.super && !key.backspace && !key.delete &&
      !key.leftArrow && !key.rightArrow && !key.home && !key.end && !key.pageUp && !key.pageDown) return insert(text)
    if (key.ctrl && text === 'u') {
      editors[field].clear()
      if (field === 'tokenBudget') setNonNumericBudget('unlimited')
    }
    else if (!applyKey(editors[field], key.ctrl ? text : '', key, { busy: false }).handled) return
    setValidation(undefined)
    renderEdit()
  }

  useLayoutEffect(() => {
    input.current = { key: handleKey, paste: insert }
    return () => { input.current = undefined }
  })

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray">
      <Text bold>{team ? pick('编辑团队', 'Edit team') : pick('新建团队', 'Create team')}</Text>
      {fields.map((name, i) => (
        <Text key={name} inverse={index === i} wrap="truncate-end">
          {index === i ? '> ' : '  '}{labels[name]}
          {name !== 'save' && '  ' + (editors[name].text || (name === 'name' ? '' : name === 'tokenBudget'
            ? formatTeamBudget({ tokenBudgetMode: nonNumericBudget }, lang)
            : pick('默认', 'Default')))}
        </Text>
      ))}
      {field === 'tokenBudget' && <Text dimColor>{pick('空格切换默认或无上限，输入数字设置上限。', 'Space toggles default/unlimited. Type a number for a cap.')}</Text>}
      {(validation || notice) && <Text color="yellow" wrap="wrap">{validation || notice}</Text>}
      <Text dimColor>{busy ? pick('正在保存…', 'Saving…') :
        pick('Tab / ↑↓ 移动 · Enter 确认 · Esc 返回', 'Tab / Up/Down move · Enter confirm · Esc back')}</Text>
    </Box>
  )
}
