import { stripVTControlCharacters } from 'node:util'
import { Box, Text, useWindowSize } from 'ink'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { ComputerPermissionsPanelController } from '../computer/permissions.js'
import { usePanelInput, type PanelInput } from './panels.js'

type Inventory = Awaited<ReturnType<ComputerPermissionsPanelController['list']>>
type View = keyof Inventory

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
  const [inventory, setInventory] = useState<Inventory>()
  const [view, setView] = useState<View>('applications')
  const [selected, setSelected] = useState<Partial<Record<View, string>>>({})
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

  const items = enabled ? inventory?.[view] ?? [] : []
  const index = Math.max(0, items.findIndex(item => item.id === selected[view]))
  const selectedItem = items[index]
  const visible = Math.max(1, Math.min(10, rows - 14))
  const first = Math.max(0, index - visible + 1)
  const toggleLabel = (allowed: boolean) => allowed ? pick('开', 'on') : pick('关', 'off')

  usePanelInput(input, (text, key) => {
    if (key.escape) return close()
    if (!controller?.platformSupported || pending.current || key.ctrl || key.meta) return
    if (text === ' ') return void update(() => controller.setEnabled(!controller.enabled))
    if (!enabled || !controller.enabled) return
    if (key.tab) return setView(view === 'windows' ? 'applications' : 'windows')
    if (text === 'r') return void update()
    if (key.upArrow || key.downArrow) {
      const next = items[index + (key.upArrow ? -1 : 1)]
      if (next) setSelected(value => ({ ...value, [view]: next.id }))
      return
    }
    if (selectedItem?.path && key.return) {
      void update(() => controller.setAppEnabled(selectedItem.path!, !selectedItem.enabled))
    }
  }, [controller, close, enabled, index, items, update, view, selectedItem])

  return <Box flexDirection="column" borderStyle="round" borderColor="gray">
    <Text bold>{pick('Computer Use 权限', 'Computer Use permissions')}</Text>
    <Text>{enabled ? pick('开启 (ON)', 'Enabled (ON)') : pick('关闭 (OFF)', 'Disabled (OFF)')}</Text>
    {!supported && <Text dimColor>{pick('需要 Windows 交互会话', 'Requires an interactive Windows session')}</Text>}
    {supported && !enabled && !loading && <Text dimColor>{pick('开启后才读取应用及窗口清单。', 'Enable Computer Use to list applications and windows.')}</Text>}
    {loading && <Text dimColor>{pick('正在更新…', 'Updating…')}</Text>}
    {failed && <Text color="yellow">{pick('更新失败。请重试或按 r 刷新。', 'Update failed. Retry or press r to refresh.')}</Text>}
    {enabled && <>
      <Text>{view === 'windows' ? pick('[窗口]  应用清单', '[Windows]  Applications') : pick('窗口  [应用清单]', 'Windows  [Applications]')}</Text>
      <Text dimColor>{pick('应用开启后允许观察、输入、点击和发送，重启后保留，直到手动关闭。', 'Enabled apps allow observation, input, clicks and sending until manually disabled, including after restart.')}</Text>
      {!loading && !failed && items.length === 0 && <Text dimColor>{view === 'windows'
        ? pick('当前没有可操作窗口。', 'No operable windows are open.')
        : pick('应用清单为空。', 'No applications found.')}</Text>}
      {items.slice(first, first + visible).map((item, offset) => {
        const active = first + offset === index
        return <Box key={item.id} gap={1}>
          <Box flexGrow={1} flexBasis={0} minWidth={0}>
            <Text wrap="truncate-end" inverse={active}>{active ? '> ' : '  '}{'title' in item
              ? displayName(`${item.app} / ${item.title}`) : displayName(item.name)}</Text>
          </Box>
          <Box flexShrink={0}><Text dimColor={!active}>{'title' in item &&
            (item.minimized ? pick('已最小化  ', 'Minimized  ') : item.foreground ? pick('前台  ', 'Active  ') : pick('后台  ', 'Background  '))}
            {item.path ? pick('应用 ', 'App ') + toggleLabel(Boolean(item.enabled)) : pick('先打开应用', 'Open app first')}</Text></Box>
        </Box>
      })}
      {items.length > visible && <Text dimColor>{index + 1} / {items.length}</Text>}
    </>}
    <Text dimColor>{supported && pick('Space 开关  ', 'Space toggle  ')}{enabled && pick('Tab 切换  ↑↓ 选择  r 刷新  ', 'Tab switch  Up/Down select  r refresh  ')}
      {pick('Esc 关闭', 'Esc close')}</Text>
    {enabled && selectedItem?.path && <>
      <Text dimColor wrap="truncate-end">{displayName(selectedItem.path)}</Text>
      <Text dimColor>{pick('Enter 切换应用权限', 'Enter toggle application permission')}</Text>
    </>}
  </Box>
}
