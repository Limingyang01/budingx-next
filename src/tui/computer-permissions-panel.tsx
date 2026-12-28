import { stripVTControlCharacters } from 'node:util'
import { Box, Text, useWindowSize } from 'ink'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { applicationPath } from '../computer/application-inventory.js'
import type { ComputerPermissionsPanelController } from '../computer/permissions.js'
import { usePanelInput, type PanelInput } from './panels.js'

type Inventory = Awaited<ReturnType<ComputerPermissionsPanelController['list']>>


function registration(path?: string) {
  if (/\.app$/i.test(path ?? '')) return 'macOS'
  if (/\.exe$/i.test(path ?? '')) return 'Windows'
}

function displayName(text: string): string {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
}

export function ComputerPermissionsPanel({ controller, input, lang, close }: {
  controller?: ComputerPermissionsPanelController
  input: RefObject<PanelInput | undefined>
  lang: 'zh' | 'en'
  close: () => void
}) {
  const pick = (zh: string, en: string) => lang === 'zh' ? zh : en
  const supported = controller?.platformSupported === true
  const [enabled, setEnabled] = useState(supported && controller?.enabled === true)
  const [provision, setProvision] = useState<{
    state: string
    phase?: { index: number; total: number; label: string; status: string }
    error?: string
  }>(() => ({
    state: controller?.provisioningState ?? 'ready',
    phase: controller?.provisioningPhase,
    error: controller?.provisioningError
  }))
  const ready = provision.state === 'ready'
  const [inventory, setInventory] = useState<Inventory>()
  const [pathInput, setPathInput] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const pending = useRef<symbol | undefined>(undefined)
  const { rows } = useWindowSize()

  const update = useCallback(async (change?: () => Promise<void>) => {
    if (!controller?.platformSupported || pending.current) return
    const operation = Symbol()
    pending.current = operation
    setLoading(true)
    setFailed(false)
    try {
      await change?.()
      if (pending.current !== operation) return
      setEnabled(controller.enabled)
      const current = controller.enabled ? await controller.list() : undefined
      if (pending.current === operation) {
        setEnabled(controller.enabled)
        setInventory(controller.enabled ? current : undefined)
      }
    } catch {
      if (pending.current === operation) {
        setEnabled(controller.enabled)
        setInventory(undefined)
        setFailed(true)
      }
    } finally {
      if (pending.current === operation) {
        pending.current = undefined
        setLoading(false)
      }
    }
  }, [controller])

  useEffect(() => {
    if (controller?.enabled) void update()
    return () => { pending.current = undefined }
  }, [controller, update])

  // 0.13.3：订阅供给进度；ready 后拉取清单，failed 保留原因供重试。
  useEffect(() => {
    if (!controller?.subscribeProvisioning) return
    return controller.subscribeProvisioning(event => {
      setProvision(previous => ({
        state: event.state,
        phase: event.phase ?? previous.phase,
        error: event.state === 'failed' ? event.error ?? previous.error : undefined
      }))
      if (event.state === 'ready') void update()
    })
  }, [controller, update])

  const enteringPath = pathInput !== undefined
  const manualPath = enteringPath && controller?.addLocalApp ? applicationPath(pathInput.trim().replace(/^"(.+)"$/, '$1')) : undefined
  const items = enabled && ready && !enteringPath ? inventory?.applications ?? [] : []
  const index = Math.max(0, items.findIndex(item => item.id === selected))
  const selectedItem = items[index]
  const execution = controller?.platformLabel
  const foreign = (item: Inventory['applications'][number]) =>
    !!execution && !!registration(item.path) && execution !== registration(item.path)
  const visible = Math.max(1, rows - (controller?.capabilitySummary ? 12 : 10))
  const first = Math.max(0, index - visible + 1)

  usePanelInput(input, (text, key) => {
    if (key.escape) {
      if (!enteringPath) return close()
      setPathInput(undefined)
      setSelected(undefined)
      return
    }
    if (!controller?.platformSupported || key.ctrl || key.meta) return
    if (enteringPath) {
      if (key.return) {
        if (!manualPath || pending.current) return
        setPathInput(undefined)
        setSelected(manualPath)
        return void update(() => controller.addLocalApp!(manualPath))
      }
      if (key.backspace || key.delete) setPathInput(value => Array.from(value ?? '').slice(0, -1).join(''))
      else if (text) setPathInput(value => ((value ?? '') + displayName(text)).slice(0, 512))
      setSelected(undefined)
      return
    }
    if (pending.current) return
    if (text.toLowerCase() === 'g' || (text === ' ' && (!enabled || !ready))) {
      if (provision.state === 'provisioning') return
      if (provision.state === 'failed') { controller.startProvisioning?.(); return }
      return void update(() => controller.setEnabled(!controller.enabled))
    }
    if (!enabled || !controller.enabled) return
    if (text.toLowerCase() === 'p' && ready && controller.addLocalApp) {
      setPathInput('')
      setSelected(undefined)
      return
    }
    if (text.toLowerCase() === 'r') {
      if (provision.state === 'failed') return void controller.startProvisioning?.()
      return void update()
    }
    if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) {
      const step = key.pageUp || key.pageDown ? visible : 1
      const next = items[Math.max(0, Math.min(items.length - 1, index + (key.upArrow || key.pageUp ? -step : step)))]
      if (next) setSelected(next.id)
      return
    }
    if (selectedItem?.path && !foreign(selectedItem) && (key.return || text === ' ')) {
      setSelected(selectedItem.id)
      void update(() => controller.setAppEnabled(selectedItem.path!, !selectedItem.enabled))
    }
  }, [controller, close, execution, enabled, index, items, update, selectedItem, provision.state, enteringPath, ready, manualPath, visible])

  const doneSteps = provision.phase
    ? (provision.phase.status === 'done' ? provision.phase.index : provision.phase.index - 1)
    : 0
  const bar = provision.phase
    ? '█'.repeat(Math.max(0, Math.min(doneSteps, provision.phase.total))) +
      '░'.repeat(Math.max(0, provision.phase.total - Math.max(0, Math.min(doneSteps, provision.phase.total))))
    : ''

  return <Box flexDirection="column" borderStyle="round" borderColor="gray">
    <Text bold>{pick('Computer Use 权限', 'Computer Use permissions')}</Text>
    {controller?.capabilitySummary && <Text>Computer · {controller.capabilitySummary}</Text>}
    <Text>{enabled ? (ready ? pick('开启 (ON)', 'Enabled (ON)')
      : provision.state === 'provisioning' ? pick('准备中 (PREPARING)', 'Preparing (PREPARING)')
      : pick('未就绪 (NOT READY)', 'Not ready (NOT READY)')) : pick('关闭 (OFF)', 'Disabled (OFF)')}</Text>
    {!supported && <Text dimColor>{pick('需要当前交互桌面会话', 'Requires an interactive desktop session')}</Text>}
    {supported && !enabled && !loading && <Text dimColor>{pick('开启后可管理已授权应用。', 'Enable Computer Use to manage allowed apps.')}</Text>}
    {supported && enabled && provision.state === 'provisioning' && <>
      <Text color="magenta">{provision.phase
        ? `${pick('准备中', 'Preparing')} [${bar}] ${provision.phase.index}/${provision.phase.total} ${provision.phase.label}`
        : pick('正在准备桌面执行环境…', 'Preparing desktop runtime…')}</Text>
      <Text dimColor>{pick('准备期间请勿操作桌面或重复开关，完成后自动开启。', 'Do not operate the desktop or toggle the switch while preparing; it enables automatically when ready.')}</Text>
    </>}
    {supported && enabled && provision.state === 'failed' && <>
      <Text color="yellow">{pick('准备失败：', 'Preparation failed: ')}{provision.error ?? pick('未知原因', 'unknown reason')}</Text>
      <Text dimColor>{pick('按 r 或 Space 重试准备；准备成功前能力保持关闭，成功后自动开启。', 'Press r or Space to retry; capability stays off until preparation succeeds, then enables automatically.')}</Text>
    </>}
    {loading && <Text dimColor>{pick('正在更新…', 'Updating…')}</Text>}
    {failed && <Text color="yellow">{pick('更新失败。请重试或按 r 刷新。', 'Update failed. Retry or press r to refresh.')}</Text>}
    {enabled && ready && <>
      <Text>{enteringPath ? pick('本地应用路径：', 'Local application path: ') + pathInput : pick('全部应用', 'All apps') + ' · ' + items.length + pick('  已授权 ', '  Allowed ') + items.filter(app => app.enabled && !foreign(app)).length}</Text>
      {manualPath && <Text>{pick('Enter 授权本地应用：', 'Enter to allow local app: ')}{manualPath}</Text>}
      {!enteringPath && !loading && !failed && !items.length && <Text dimColor>{pick('未发现应用', 'No apps found')}</Text>}
      {items.slice(first, first + visible).map((item, offset) => {
        const active = first + offset === index
        return <Box key={item.id} gap={1}>
          <Box flexGrow={1} flexBasis={0} minWidth={0}>
            <Text wrap="truncate-end" inverse={active}>{active ? '> ' : '  '}{displayName(item.name)}</Text>
          </Box>
          <Text>{registration(item.path) ?? '—'}</Text>
          <Text>{foreign(item) ? pick('异平台', 'Other platform') : item.unavailable ? pick('需重新授权', 'Verify again') : item.running || inventory?.windows.some(w => w.path.toLowerCase() === item.path?.toLowerCase())
            ? pick('运行中', 'Running') : pick('未运行', 'Closed')}</Text>
          <Text color={item.enabled && !foreign(item) ? 'green' : 'gray'}>{item.enabled && !foreign(item) ? '[ON]' : '[OFF]'}</Text>
        </Box>
      })}
      {items.length > visible && <Text dimColor>{index + 1} / {items.length}</Text>}
    </>}
    {selectedItem?.path && <Text dimColor wrap="truncate-middle">{displayName(selectedItem.path)}</Text>}
    <Text dimColor>{!supported ? pick('Esc 关闭', 'Esc close') : (enabled && ready
      ? enteringPath ? pick('Enter 授权  Esc 返回', 'Enter allow  Esc back')
        : pick('g 总开关  ↑↓ 选择  Space/Enter 授权或撤销  p 本地路径  r 刷新  Esc 关闭', 'g toggle  ↑↓ select  Space/Enter allow/revoke  p path  r refresh  Esc close')
      : pick('Space 开关  Esc 关闭', 'Space toggle  Esc close'))}</Text>
  </Box>
}
