import { Box, Text, useWindowSize, type Key } from 'ink'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import stringWidth from 'string-width'
import { truncateByWidth } from './render/cards.js'
import type { ModelProfile } from '../storage/config-store.js'
import { profileCredentialBinding, profileCredentialRef, startupProfile } from '../storage/profiles.js'
import type { CommandContext } from './commands.js'
import {
  activeProfile, loadModelIds, providerTemplates, removeModel, saveModel, selectProfile, uniqueModelMatch,
  type ModelDraft
} from './model-management.js'

type View = 'list' | 'templates' | 'form' | 'models' | 'delete'
const fields = ['baseUrl', 'model', 'label', 'apiKey', 'contextWindow', 'tools',
  'discover', 'save', 'use'] as const
type Field = (typeof fields)[number]
type TextField = 'label' | 'baseUrl' | 'model' | 'apiKey' | 'contextWindow'

function textField(field: Field): field is TextField {
  return field === 'label' || field === 'baseUrl' || field === 'model' || field === 'apiKey' || field === 'contextWindow'
}

export type ModelManagerInput = {
  key: (text: string, key: Key) => void
  paste: (text: string) => void
}

export function ModelManager({
  context,
  close,
  input,
  readClipboard
}: {
  context: CommandContext
  close: (notice?: string) => void
  input: RefObject<ModelManagerInput | undefined>
  readClipboard: () => string | undefined
}) {
  const [view, setView] = useState<View>('list')
  const [fieldIndex, setField] = useState(0)
  const [caret, setCaret] = useState(0)
  const [draft, setDraft] = useState<ModelDraft | undefined>()
  const [modelIds, setModelIds] = useState<string[]>([])
  const [marked, setMarked] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [suggested, setSuggested] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const { columns } = useWindowSize()
  const action = useRef<AbortController | undefined>(undefined)
  const automaticDiscovery = useRef(false)
  const returnIndex = useRef(0)
  const pick = (zh: string, en: string) => context.lang === 'zh' ? zh : en
  const [file, setFile] = useState(() => context.configStore.load())
  const refresh = () => {
    const next = context.configStore.load()
    setFile(next)
    setIndex((value) => Math.min(value, Math.max(0, next.models.length - 1)))
  }
  const config = context.getConfig()
  const active = activeProfile(file, config)
  const currentModel = active ?? uniqueModelMatch(file, config)
  const source = active ? '' : config.source === 'cli' ? pick('命令行', 'CLI')
    : config.source === 'env' ? pick('环境变量', 'Environment') : ''
  const grouped = new Map<string, ModelProfile[]>()
  for (const item of file.models) {
    const ref = profileCredentialRef(item)
    const group = grouped.get(ref)
    if (group) group.push(item)
    else grouped.set(ref, [item])
  }
  const profiles = Array.from(grouped.values()).flat()
  const [index, setIndex] = useState(() => Math.max(0, profiles.findIndex(item => item.id === currentModel?.id)))
  const profile = profiles[Math.min(index, profiles.length - 1)]
  const editedProfile = file.models.find(item => item.id === draft?.id)
  const sharedCount = editedProfile ? grouped.get(profileCredentialRef(editedProfile))?.length ?? 0 : 0
  const alternatives = file.models.filter((item) => item.id !== draft?.id)
  const filtered = modelIds.filter((id) => id.toLowerCase().includes(filter.toLowerCase()))
  const field = fields[fieldIndex]

  useEffect(() => () => action.current?.abort(), [])

  function run(work: (signal: AbortSignal) => Promise<void>) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setNotice(pick('正在请求…', 'Requesting…'))
    void work(controller.signal).catch((error) => {
      if (controller.signal.aborted) return
      const status = /^HTTP \d+$/.test(error?.message ?? '') ? String(error.message) : ''
      setNotice(status === 'HTTP 401' || status === 'HTTP 403'
        ? pick('鉴权失败，请检查 API Key、端点和套餐', 'Authentication failed; check API key, endpoint and plan')
        : pick('请求失败，可重试或手动输入模型 ID', 'Request failed; retry or enter the model ID manually')
          + (status ? ' (' + status + ')' : ''))
    }).finally(() => {
      if (action.current === controller) {
        action.current = undefined
        setBusy(false)
      }
    })
  }

  function cancelRequest() {
    action.current?.abort()
    action.current = undefined
    setBusy(false)
    setNotice(pick('请求已取消', 'Request cancelled'))
  }

  function list() {
    setView('list')
    setDraft(undefined)
    setIndex(Math.min(returnIndex.current, Math.max(0, file.models.length - 1)))
    setNotice('')
  }

  function profileDraft(item?: ModelProfile, baseUrl = ''): ModelDraft {
    return {
      id: item?.id, updatedAt: item?.updatedAt, label: item?.label ?? '', baseUrl: item?.baseUrl ?? baseUrl,
      model: item?.model ?? '', apiKey: '', tools: item?.capabilities.tools ?? true,
      contextWindow: item?.contextWindow !== undefined ? String(item.contextWindow) : ''
    }
  }

  function form(value: ModelDraft, focus: number, auto = false) {
    automaticDiscovery.current = auto
    setDraft(value)
    setField(focus)
    setCaret(0)
    setView('form')
    setNotice('')
  }

  function setFocus(next: number) {
    const position = (next + fields.length) % fields.length
    const nextField = fields[position]
    setField(position)
    setCaret(draft && textField(nextField) ? Array.from(draft[nextField] ?? '').length : 0)
  }

  function insert(text: string) {
    if (action.current) return
    if (view === 'form' && field === 'apiKey') text = text.trim()
    if (/[\x00-\x1f\x7f]/.test(text)) {
      setNotice(pick('请粘贴单行文本', 'Paste a single line of text'))
      return
    }
    if (view === 'models') {
      setFilter((value) => (value + text).slice(0, 256))
      setIndex(0)
      return
    }
    if (view !== 'form' || !draft || !textField(field)) return
    const chars = Array.from(draft[field] ?? '')
    const added = Array.from(text).slice(0, Math.max(0, 4096 - chars.length))
    chars.splice(caret, 0, ...added)
    setDraft({ ...draft, [field]: chars.join('') })
    setCaret(caret + added.length)
  }

  function loadModels(value: ModelDraft) {
    run(async (signal) => {
      const result = await loadModelIds(context, value, signal)
      const models = result.models
      if (signal.aborted) return
      if (models.length === 0) {
        setNotice(pick('没有可选模型，请手动填写模型 ID', 'No models available; enter an ID manually'))
        setFocus(1)
        return
      }
      setModelIds(models)
      setMarked((value.modelIds ?? []).filter((model) => models.includes(model)))
      setSuggested(result.suggested)
      // SP009 0.9.1 LC-01：把服务端报告的上下文窗口随草稿保存，落盘时写入档案。
      setDraft((current) => current ? { ...current, discoveredContextWindows: result.contextWindows } : current)
      setFilter('')
      setIndex(0)
      setNotice('')
      setView('models')
    })
  }

  function save(value: ModelDraft, use: boolean) {
    try {
      saveModel(context, value, use)
      if (use) close(pick('已保存并切换模型', 'Model saved and selected'))
      else {
        refresh()
        list()
        setNotice(pick('模型档案已保存', 'Model profile saved'))
      }
    } catch (error) {
      setNotice(pick('无法保存：', 'Could not save: ') + (error instanceof Error ? error.message : 'Unknown error'))
    }
  }

  function handleKey(text: string, key: Key) {
    if (key.escape || key.ctrl && text === 'c') {
      if (action.current) { cancelRequest(); return }
      if (view === 'models') {
        setView('form')
        setFocus(1)
      } else if (view === 'list') close()
      else list()
      return
    }
    if (action.current) return
    if (key.ctrl && text === 'v') {
      try { insert(readClipboard() ?? '') }
      catch { setNotice(pick('无法读取剪贴板', 'Clipboard read failed')) }
      return
    }
    const delta = key.upArrow ? -1 : key.downArrow ? 1 : 0

    if (view === 'templates' || view === 'models' || view === 'delete') {
      const count = view === 'templates' ? providerTemplates.length : view === 'models'
        ? filtered.length : alternatives.length + 1
      if (delta || key.home || key.end) {
        setIndex(Math.max(0, Math.min(count - 1, key.home ? 0 : key.end ? count - 1 : index + delta)))
      } else if (key.return && view === 'templates') {
        const template = providerTemplates[index]
        form(profileDraft(undefined, template.baseUrl), template.baseUrl ? 3 : 0, Boolean(template.baseUrl))
      } else if (view === 'models' && !draft?.id && text === ' ' && filtered[index] && !key.ctrl && !key.meta) {
        const id = filtered[index]
        setMarked((previous) => previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id])
      } else if (key.return && view === 'models' && draft && (marked.length || filtered[index])) {
        const picks = marked.length ? marked : [filtered[index]]
        const [model, ...modelIds] = picks
        setDraft({ ...draft, model, modelIds })
        setView('form')
        setField(fields.indexOf('use'))
      } else if (key.return && view === 'delete' && draft?.id) {
        try {
          removeModel(context, draft.id, alternatives[index - 1]?.id)
          refresh()
          list()
          setNotice(pick('模型档案已删除', 'Model profile deleted'))
        } catch {
          setNotice(pick('删除失败，请重新打开面板', 'Delete failed; reopen the panel'))
        }
      } else if (view === 'models' && key.backspace) {
        setFilter((value) => Array.from(value).slice(0, -1).join(''))
        setIndex(0)
      } else if (view === 'models' && !key.ctrl && !key.meta) insert(text)
      return
    }

    if (view === 'list') {
      if (delta) {
        setNotice('')
        setIndex(Math.max(0, Math.min(file.models.length - 1, index + delta)))
        return
      }
      if (key.ctrl || key.meta) return
      const command = text.toLowerCase()
      if (command === 'n') {
        returnIndex.current = index
        setIndex(0)
        setView('templates')
      } else if (profile) {
        returnIndex.current = index
        if (key.return) {
          try {
            selectProfile(context, profile)
            close(pick('已切换模型，下次启动继续使用', 'Model selected and remembered'))
          } catch { setNotice(pick('未能切换并记住模型，请重新打开模型管理', 'Could not select and remember the model; reopen the manager')) }
        } else if (command === 'e') form(profileDraft(profile), 1)
        else if (command === 'd') {
          setDraft(profileDraft(profile))
          setIndex(0)
          setView('delete')
        }
      }
      return
    }

    if (!draft) return
    if (key.tab || delta) {
      setFocus(fieldIndex + (key.shift ? -1 : delta || 1))
      return
    }
    if (key.return) {
      if (field === 'discover' || field === 'apiKey' && automaticDiscovery.current && !draft.model && draft.apiKey.trim()) {
        loadModels(draft)
      } else if (field === 'save' || field === 'use') save(draft, field === 'use')
      else if (field === 'tools') setDraft({ ...draft, tools: !draft.tools })
      else setFocus(fieldIndex + 1)
      return
    }
    if (field === 'tools') {
      if (text === ' ') setDraft({ ...draft, [field]: !draft[field] })
      return
    }
    if (!textField(field)) return
    const chars = Array.from(draft[field] ?? '')
    if (key.leftArrow || key.rightArrow || key.home || key.end) {
      setCaret(key.home ? 0 : key.end ? chars.length : Math.max(0,
        Math.min(chars.length, caret + (key.leftArrow ? -1 : 1))))
    } else if (key.backspace || key.delete || key.ctrl && text === 'u') {
      if (key.ctrl) {
        setDraft({ ...draft, [field]: '' })
        setCaret(0)
      } else if (key.delete && caret < chars.length || key.backspace && caret > 0) {
        const start = key.backspace ? caret - 1 : caret
        chars.splice(start, 1)
        setDraft({ ...draft, [field]: chars.join('') })
        setCaret(start)
      }
    } else if (!key.ctrl && !key.meta) insert(text)
  }

  // The app retains its terminal subscriptions. Register this modal's
  // handlers during layout, before a rendered panel can receive input.
  useLayoutEffect(() => {
    input.current = { key: handleKey, paste: insert }
    return () => { input.current = undefined }
  })

  const label: Record<Field, string> = {
    baseUrl: pick('API 端点', 'API endpoint'), model: 'Model ID',
    label: pick('名称（可选）', 'Label (optional)'), apiKey: 'API Key',
    contextWindow: pick('上下文窗口（留空=自动）', 'Context window (blank=auto)'),
    tools: pick('工具调用', 'Tool calls'),
    discover: pick('拉取模型列表', 'Fetch model list'),
    save: pick('保存', 'Save'), use: pick('保存并使用', 'Save and use')
  }

  const formValue = (fieldName: Field) => {
    if (!draft) return ''
    if (fieldName === 'apiKey') {
      if (draft.apiKey) return pick('已输入（隐藏）', 'Entered (hidden)')
      try {
        const configured = editedProfile && context.credentialStore.get(
          profileCredentialRef(editedProfile), profileCredentialBinding(editedProfile, draft.baseUrl)
        )
        return configured
          ? pick('已设置', 'Configured')
          : pick('粘贴密钥', 'Paste key')
      } catch { return pick('粘贴密钥', 'Paste key') }
    }
    if (fieldName === 'tools') {
      return draft[fieldName] ? pick('开启', 'On') : pick('关闭', 'Off')
    }
    return textField(fieldName) ? (draft[fieldName] ?? '') : ''
  }

  function choices(items: string[]) {
    const from = Math.max(0, Math.min(index - 3, items.length - 8))
    return items.slice(from, from + 8).map((value, offset) => (
      <Text key={from + offset} wrap="truncate-end" inverse={index === from + offset}>
        {index === from + offset ? '> ' : '  '}{value}
      </Text>
    ))
  }

  function shortcuts(items: (string | undefined)[]) {
    return <Box flexWrap="wrap" columnGap={2}>
      {items.map(item => item && <Text key={item} dimColor>{item}</Text>)}
    </Box>
  }

  return (
    <Box borderStyle="round" flexDirection="column" paddingX={1}>
      <Text bold wrap="truncate-end">
        {pick('模型管理', 'Model management')}
        {view === 'list' && config.model.trim() && (
          <Text color="green">{pick(' · 当前模型：', ' · Current model: ')}{config.model}
            {source && ' · ' + source}
            {!currentModel && pick(' · 未绑定档案', ' · No matching profile')}
          </Text>
        )}
      </Text>
      {view === 'list' && <>
        {file.models.length === 0 && <Text dimColor>{pick('暂无模型档案', 'No profiles yet')}</Text>}
        {choices(profiles.map((model) => {
          const members = grouped.get(profileCredentialRef(model)) ?? []
          const shared = members.length > 1
            ? pick(' [共享密钥 · ', ' [shared key · ') + members[0].label + ']'
            : ''
          const name = model.label === model.model ? model.model : model.label + ' · ' + model.model
          const badges = currentModel?.id === model.id ? pick(' [当前]', ' [current]') : ''
          const available = columns - 6
          const row = truncateByWidth(name, available - stringWidth(badges)) + badges
          return stringWidth(row + shared) <= available ? row + shared : row
        }))}
        {shortcuts([
          profile && pick('↑↓ 选择', '↑↓ Select'),
          profile && pick('Enter 使用并记住', 'Enter Use and remember'),
          pick('N 新建', 'N New'),
          profile && pick('E 编辑', 'E Edit'),
          profile && pick('D 删除', 'D Delete'),
          pick('Esc 返回', 'Esc Back')
        ])}
      </>}
      {view === 'templates' && <>
        <Text>{pick('选择供应商（End 到 Custom）', 'Choose provider (End for Custom)')}</Text>
        {choices(providerTemplates.map((item) => item.name))}
        <Text dimColor>{pick('↑↓ 选择  Enter 确认  Esc 返回', '↑↓ Select  Enter Confirm  Esc Back')}</Text>
      </>}
      {view === 'form' && draft && <>
        <Text>{draft.id ? pick('编辑模型', 'Edit model') : pick('新增模型', 'Add model')}</Text>
        {draft.id && sharedCount > 1 && (
          <Text dimColor>{pick('端点和密钥供同组模型共享', 'Endpoint and key are shared by this group')}: {sharedCount}
          </Text>
        )}
        {Boolean(draft.modelIds?.length) && (
          <Text wrap="truncate-end">{pick('同时添加', 'Also add')}: {draft.modelIds?.join(', ')}</Text>
        )}
        {fields.map((fieldName, i) => (
          <Text key={fieldName} wrap="truncate-end" inverse={fieldIndex === i}>
            {fieldIndex === i ? '> ' : '  '}{label[fieldName]}{formValue(fieldName) && '  ' + formValue(fieldName)}
          </Text>
        ))}
        {editedProfile && draft.baseUrl && (() => {
          try { return profileCredentialBinding(editedProfile, new URL(draft.baseUrl).toString().replace(/\/+$/, '')) !== profileCredentialBinding(editedProfile) } catch { return false }
        })() && <Text>{pick('端点主机已变化，请录入新密钥', 'Endpoint host changed; enter the new key')}</Text>}
        <Text wrap="wrap" dimColor>{pick('Tab / ↑↓ 移动  Enter 确认  Esc 返回', 'Tab / ↑↓ Move  Enter Confirm  Esc Back')}</Text>
      </>}
      {view === 'models' && <>
        {suggested && <Text dimColor>{pick('该端点未提供模型列表，以下为建议 ID', 'This endpoint does not list models; these are suggested IDs')}</Text>}
        <Text wrap="truncate-end">{pick('筛选', 'Filter')} ({filtered.length}/{modelIds.length}): {filter}</Text>
        {choices(draft?.id ? filtered : filtered.map(id => (marked.includes(id) ? '[x] ' : '[ ] ') + id))}
        <Text dimColor>{draft?.id ? pick('输入筛选  Enter 确认  Esc 手填', 'Type to filter  Enter Confirm  Esc Manual') :
          pick('输入筛选  空格多选  Enter 确认  Esc 手填', 'Type to filter  Space marks  Enter Confirm  Esc Manual') + ' (' + marked.length + ')'}</Text>
      </>}
      {view === 'delete' && draft && <>
        <Text wrap="truncate-end">{sharedCount > 1
          ? pick('删除模型，共享密钥继续供其他模型使用', 'Delete model; the shared key remains')
          : pick('删除档案和密钥', 'Delete profile and key')}: {draft.label}</Text>
        {(active?.id === draft.id || startupProfile(file)?.id === draft.id)
          ? choices([pick('不使用替代', 'No replacement'), ...alternatives.map((item) => item.label)])
          : choices([pick('确认删除', 'Confirm deletion')])}
        <Text dimColor>{pick('Enter 确认删除  Esc 取消', 'Enter Confirm deletion  Esc Cancel')}</Text>
      </>}
      {notice && <Text wrap="wrap">{notice}</Text>}
      {busy && <Text dimColor>{pick('Esc 取消请求', 'Esc Cancel request')}</Text>}
    </Box>
  )
}
