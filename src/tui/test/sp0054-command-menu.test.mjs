import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountTty } from './helpers/mount-tty.mjs'
import { commandCandidates, commandDescription } from '../dist/tui/render/completion.js'
import { COMMAND_NAMES } from '../dist/tui/app.js'
import { commandHelp } from '../dist/tui/commands.js'
import { getDefaultRegistry } from '../dist/tui/commands/index.js'
import { createPermissionPolicy } from '../dist/workspace/policy.js'
import { createWorkspace } from '../dist/workspace/paths.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('AC21 every registered command is documented and discoverable once in both languages', () => {
  const names = getDefaultRegistry().list().map(command => command.name).sort()
  for (const name of ['memory', 'model', 'config']) assert.ok(!names.includes(name), name)
  assert.deepEqual([...COMMAND_NAMES].sort(), names)
  for (const lang of ['en', 'zh']) {
    const documented = new Set(Array.from(commandHelp(lang).matchAll(/^\s*\/([a-z][a-z-]*)/gm), match => match[1]))
    assert.deepEqual([...documented].sort(), names)
    for (const name of names) assert.ok(commandDescription(name, lang), name)
  }
})

test('AC-22 模型管理只展示 /models，双语帮助与补全一致', () => {
  assert.deepEqual(commandCandidates('model', COMMAND_NAMES).map(item => item.value), ['models'])
  assert.deepEqual(commandCandidates('config', COMMAND_NAMES), [])
  for (const lang of ['zh', 'en']) {
    assert.equal(commandDescription('model', lang), '')
    assert.equal(commandDescription('config', lang), '')
    for (const interactive of [true, false]) {
      const help = commandHelp(lang, interactive)
      assert.match(help, /\/models\b/)
      assert.doesNotMatch(help, /\/(?:model|config)\b/)
    }
  }
})

test('会话派生只显示 /fork；帮助不把检查点面板和直接撤销混为别名', () => {
  assert.deepEqual(commandCandidates('fork', COMMAND_NAMES).map(item => item.value), ['fork'])
  assert.deepEqual(commandCandidates('branch', COMMAND_NAMES), [])
  for (const lang of ['zh', 'en']) {
    assert.equal(commandDescription('branch', lang), '')
    assert.ok(commandDescription('fork', lang))
    assert.doesNotMatch(commandDescription('fork', lang), /\/branch/)
    for (const interactive of [true, false]) {
      const help = commandHelp(lang, interactive)
      assert.match(help, /\/fork \[(会话ID|sessionId)\]/)
      assert.doesNotMatch(help, /\/branch\b|(?:别名|alias) \/undo/)
    }
  }
})

test('AC-18 中英文帮助和补全仅列主命令，没有已删除的别名说明', () => {
  const removed = ['quit','reset','usage','permissions','bashes']
  for (const lang of ['zh','en']) {
    for (const name of removed) {
      assert.equal(commandDescription(name, lang), '')
      assert.ok(!COMMAND_NAMES.includes(name))
    }
    for (const interactive of [true, false]) {
      const help = commandHelp(lang, interactive)
      assert.doesNotMatch(help, /别名|\balias(?:es)?\b|\/(?:quit|reset|usage|permissions|bashes)\b/i)
      for (const name of ['exit','clear','cost','allowed-tools','tasks','rules','computer-permissions'])
        assert.ok(help.includes('/' + name), name)
    }
  }
  assert.deepEqual(commandCandidates('allowed', COMMAND_NAMES).map(item => item.value), ['allowed-tools'])
})

test('0.5.4 commandCandidates 不再截断为 5', () => {
  const names = ['help','models','allowed-tools','rules','diff','undo','rewind','clear','new','resume','context','compact','cost','plan','exit']
  const all = commandCandidates('', names)
  assert.equal(all.length, names.length)
})

test('0.5.4 / 菜单显示全部命令+短描述，无[命令]文案，单一 allowed-tools', async (t) => {
  const ui = await mountTty(t, { fullScreen: true, columns: 90, rows: 40, config: { model: 'fixture' }, provider: { async *stream() { yield { type: 'message_completed', finishReason: 'stop' } } } })
  await ui.send('/')
  await ui.waitFor((f) => f.includes('/allowed-tools') && f.includes('权限白名单'), 3000)
  const frame = ui.last()
  assert.doesNotMatch(frame, /\[命令\]|\[cmd\]/)
  assert.match(frame, /\/models\b/)
  assert.doesNotMatch(frame, /\/(?:reset|memory|model|config|usage|permissions|quit|bashes)\b/)
  // 向下导航可到达更多命令（超过旧的 5 条上限）
  for (let i = 0; i < COMMAND_NAMES.indexOf('cost'); i++) await ui.send('\x1b[B')
  await ui.waitFor(frame => frame.includes('/cost'), 3000)
  await ui.send('\x1b')
})

test('验收期修复（m02582）：曾缺描述的命令在菜单中显示中文短描述', async (t) => {
  const ui = await mountTty(t, { fullScreen: true, columns: 90, rows: 40, config: { model: 'fixture' }, provider: { async *stream() { yield { type: 'message_completed', finishReason: 'stop' } } } })
  const cases = [
    ['new', '开启新会话'],
    ['fork', '派生独立会话'],
    ['init', '生成项目指令骨架'],
    ['btw', '旁路提问'],
    ['worktree', '管理隔离工作树'],
    ['tasks', '后台任务与子代理'],
    ['mcp', 'MCP 服务器与工具'],
    ['skills', '查看已发现技能'],
    ['export', '导出会话记录'],
    ['agents', '管理子代理'],
    ['agent', '派发子代理任务'],
    ['status', '会话状态与配置来源'],
    ['stats', '用量统计'],
    ['doctor', '安装与配置诊断'],
    ['image', '挂载图片附件']
  ]
  for (const [name, desc] of cases) {
    await ui.send('/' + name)
    await ui.waitFor((f) => f.includes('/' + name) && f.includes(desc), 3000)
    for (let i = 0; i < name.length + 1; i++) await ui.send('\x7f')
  }
  await ui.send('\x1b')
})

test('0.5.4 Shift+Tab 三档完整轮播回到仅可查看', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'budingx-cycle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const workspace = createWorkspace(dir)
  const policy = createPermissionPolicy({ mode: 'read_only', workspace })
  const permission = { policy, workspace, setMode: (m) => policy.setMode(m), store: { save() {}, load: () => ({ schemaVersion: 1, rules: [] }) }, checkpointChanges: () => [], undo: () => ({ undone: false, paths: [] }), denials: () => [], modes: { order: ['read_only', 'workspace_edit', 'full_access'], zh: { read_only: '仅可查看', workspace_edit: '允许编辑', full_access: '全自动' }, en: { read_only: 'Read-only', workspace_edit: 'Allow edits', full_access: 'Full auto' } } }
  const ui = await mountTty(t, { fullScreen: true, columns: 90, rows: 24, config: { model: 'fixture' }, permissionPolicy: policy, commandOverrides: { permission }, provider: { async *stream() { yield { type: 'message_completed', finishReason: 'stop' } } } })
  await ui.waitFor((f) => f.includes('仅可查看'), 3000)
  await ui.send('\x1b[Z')
  await ui.waitFor((f) => f.includes('允许编辑'), 2000)
  await ui.send('\x1b[Z')
  await ui.waitFor((f) => f.includes('全自动'), 2000)
  await ui.send('\x1b[Z')
  await ui.waitFor((f) => f.includes('仅可查看'), 2000)
})

test('非全屏退化终端 /help 以正文块列出命令而非压成一行状态提示', async (t) => {
  const ui = await mountTty(t, { fullScreen: false, columns: 100, rows: 40, config: { model: 'fixture' }, provider: { async *stream() { yield { type: 'message_completed', finishReason: 'stop' } } } })
  await ui.send('/help\r')
  await ui.waitFor((f) => f.includes('/resume') && f.includes('/tasks'), 5000)
  const frame = ui.last()
  assert.match(frame, /命令：/)
  assert.match(frame, /\/resume/)
  assert.doesNotMatch(frame, /— 命令：/)
})
