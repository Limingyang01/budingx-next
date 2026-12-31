import assert from 'node:assert/strict'
import test from 'node:test'
import { parseComputerCommand } from '../../tui/dist/computer/task-args.js'

test('computer 参数：空输入和原控制词保持本地语义与原参数', () => {
  for (const args of ['', 'status', 'STOP', 'revoke app', 'allow Example  App', 'resolve', 'stop now'])
    assert.deepEqual(parseComputerCommand('  ' + args + '  '), { kind: 'control', args })
})

test('computer 参数：模式只移除前缀，保留任务内部的空格和换行，-- 可转义控制词和选项', () => {
  for (const [raw, text, mode] of [
    ['statusbar', 'statusbar', 'normal'],
    ['  在记事本中输入  A  B  ', '在记事本中输入  A  B', 'normal'],
    ['--auto  在记事本填写\n第二行', '在记事本填写\n第二行', 'auto'],
    ['--dry-run\t检查窗口', '检查窗口', 'dry-run'],
    ['-- --auto 原文', '--auto 原文', 'normal'],
    ['-- stop', 'stop', 'normal'],
    ['-- --quick scroll up', '--quick scroll up', 'normal']
  ]) assert.deepEqual(parseComputerCommand(raw), { kind: 'task', text, mode })
})

test('computer 参数：仅三种精确匹配的快捷请求', () => {
  assert.deepEqual(parseComputerCommand('--quick screenshot'), { kind: 'quick', request: { kind: 'screenshot' } })
  for (const direction of ['up', 'down'])
    assert.deepEqual(parseComputerCommand('--quick scroll ' + direction), { kind: 'quick', request: { kind: 'scroll', direction } })
})

test('computer 参数：缺参、未知参数、互斥参数及多余快捷参数只返回用法', () => {
  for (const raw of ['--', '--auto', '--dry-run  ', '--unknown x', '--auto=x', '--quick', '--quick click',
    '--quick screenshot extra', '--quick scroll', '--quick scroll left', '--quick scroll up down',
    '--quick screenshot\nsecond', '--auto --auto x', '--auto --dry-run x', '--dry-run --auto x',
    '--auto --quick screenshot', '--dry-run --unknown x', '--auto task --dry-run', 'task --unknown']) {
    const parsed = parseComputerCommand(raw)
    assert.equal(parsed.kind, 'invalid', raw)
    assert.match(parsed.usage, /用法.*\/computer/)
    assert.match(parsed.usage, /--quick/)
  }
})
