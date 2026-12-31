import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mountTty } from './helpers/mount-tty.mjs'
import { reduceFrame } from '../dist/tui/render/reducer.js'
import { initialFrame } from '../dist/tui/render/types.js'
import { restoredTranscriptEntries } from '../dist/tui/render/restored-transcript.js'
import { COMPUTER_ERROR, ComputerError } from '../dist/computer/errors.js'
import { desktopSummary } from '../dist/computer/native-policy.js'
import { parseComputerInput, computerParameters } from '../dist/computer/task-input.js'

test('AC24 desktop footer uses completed or failed, preserving explicit cancellation', () => {
  const finish = (desktopResult, outcome = 'completed', english = false) => reduceFrame(
    { ...initialFrame(), startedAt: 1000 }, { type: 'turn_finalized', outcome, desktopResult, finishedAt: 2500 },
    { width: 120, english }).transcript.map(entry => entry.text).join('\n')
  for (const result of ['issues','selected','prepared','unverified','attempted','unknown']) {
    assert.match(finish(result), /^失败 ·/)
    assert.match(finish(result, 'completed', true), /^Failed ·/)
  }
  for (const result of ['ended', 'sent', 'verified']) {
    assert.match(finish(result), /^已完成 ·/)
    assert.match(finish(result, 'completed', true), /^Completed ·/)
  }
  assert.match(finish('verified', 'cancelled'), /已中断/)
  assert.match(finish('sent', 'error'), /^已完成 ·/)
  assert.match(finish('sent', 'cancelled'), /已中断/)
  assert.match(finish(undefined), /已完成/)
})

test('AC-PL platform summaries and normalized action', () => {
  assert.match(desktopSummary('click', false, 'macOS'), /macOS.*AX.*逻辑点/)
  assert.match(desktopSummary('click', true, 'Windows'), /Windows.*UIA.*物理像素/)
  assert.ok(computerParameters.properties.action.enum.includes('list_windows'))
  assert.deepEqual(parseComputerInput({ action: 'list_windows' }), { action: 'windows' })
})

test('AC-PL live platform only comes from the connection, restored card is neutral and hides key content', () => {
  const input = { platform: 'Windows', keys: 'secret-token' }
  const call = { name: 'computer_keypress', input }
  const frame = reduceFrame(initialFrame('full_access'), {
    type: 'tool_call_completed', callId: '1', turnId: '1', ...call
  }, { width: 100, platformLabel: 'macOS' })
  assert.equal(frame.transcript.at(-1).text, 'computer_keypress · macOS()')
  const entries = restoredTranscriptEntries([{ role: 'assistant', id: '1', blocks: [{ type: 'tool_use', id: '1', ...call }] }])
  assert.equal(entries[0].text, 'computer_keypress()')
  const blocked = new ComputerError(COMPUTER_ERROR.POINT_COVERED)
  assert.match(blocked.publicReason, /请先列出候选窗口/)
})

test('AC-PL permissions distinguish execution platform and application registration', async t => {
  const tty = await mountTty(t, {
    columns: 100, provider: { async *stream() {} },
    commandOverrides: { lang: 'zh', computerPermissions: {
      platformSupported: true, enabled: true,
      platformLabel: 'macOS', capabilitySummary: 'macOS · AX · helper · 停止按钮',
      async list() { return { windows: [], applications: [
        { id: 'a', name: 'Demo', path: '/Applications/Demo.app', enabled: false },
        { id: 'b', name: 'Other', path: 'C:\\Other.exe', enabled: false }
      ] } }
    } }
  })
  await tty.send('/computer-permissions\r')
  await tty.waitFor(f => f.includes('Other') && f.includes('停止按钮'))
  assert.match(tty.last(), /Demo[^\n]*macOS/)
  assert.match(tty.last(), /Other[^\n]*Windows/)
  await tty.send('\x1b[B')
  await tty.waitFor(f => f.includes('> Other'))
  await tty.send('\r')
  assert.doesNotMatch(tty.last(), /更新失败/)
})

test('P6 interactive recovery confirms the observed lock before requesting takeover', async t => {
  const calls = []
  const tty = await mountTty(t, {
    columns: 100, provider: { async *stream() {} },
    commandOverrides: { lang: 'zh', sessions: {
      list: () => [{ sessionId: 'old', title: 'old title', updatedAt: '2026-01-01', turns: 1 }],
      inspectLock: () => ({ state: 'stale', pid: 999999, identity: 'observed' }),
      resume: (...args) => { calls.push(args); return { ok: true, messages: [] } }
    } }
  })
  await tty.send('/resume\r')
  await tty.waitFor(f => f.includes('陈旧锁'))
  await tty.send('\r')
  await tty.waitFor(f => f.includes('999999') && f.includes('接管会话'))
  assert.deepEqual(calls, [])
  await tty.send('y')
  await tty.waitFor(() => calls.length > 0)
  assert.deepEqual(calls, [['old', 'observed']])
})
