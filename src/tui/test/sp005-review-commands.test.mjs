// 记忆优化回归：旧 /memory 入口已移除。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runCommand } from '../dist/tui/commands.js'

test('/memory 不再解析为命令', async () => {
  const outcome = await runCommand('/memory project add 没有冒号的标题', {})
  assert.match(outcome.error, /Unknown command|未知命令/)
})
