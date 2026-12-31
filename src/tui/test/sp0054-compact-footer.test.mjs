// 0.5.4：底部元信息合并为一行，减少占据行数。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Session } from '../dist/core/session.js'
import { summaryFor } from '../../core/test/compaction-fixture.mjs'
import { mountTty } from './helpers/mount-tty.mjs'
import { createWorkspace } from '../dist/workspace/paths.js'
import { createPermissionPolicy } from '../dist/workspace/policy.js'

test('0.5.4 底部元信息合并：模式/上下文/推理强度同区，不再单独占行', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'budingx-footer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = createWorkspace(root)
  const policy = createPermissionPolicy({ mode: 'full_access', workspace })
  const provider = { async *stream() { yield { type: 'message_completed', finishReason: 'stop' } } }
  const ui = await mountTty(t, {
    fullScreen: true, columns: 100, rows: 40, provider,
    permissionPolicy: policy,
    config: { model: 'fixture' },
    commandOverrides: {
      permission: {
        policy, setMode: (mode) => policy.setMode(mode), store: { save: () => {}, load: () => ({ schemaVersion: 1, rules: [] }) },
        workspace, checkpointChanges: () => [], undo: () => ({ ok: true }), denials: () => [],
        modes: { order: ['read_only', 'workspace_edit', 'full_access'], zh: { read_only: '仅可查看', workspace_edit: '允许编辑', full_access: '全自动' }, en: { read_only: 'Read-only', workspace_edit: 'Allow edits', full_access: 'Full auto' } }
      },
      contextUsage: { usage: () => ({ usedTokens: 2900, maxTokens: 200000, percentUsed: 1.5, source: 'provider' }) },
      effort: { current: () => 'medium', set: () => {}, choices: ['low', 'medium', 'high'] }
    }
  })
  await ui.send('hi\r')
  await ui.waitFor((frame) => !ui.session.isBusy && frame.includes('1.5%') && frame.includes('全自动'), 5000)
  const frame = ui.last()
  assert.match(frame, /全自动/)
  assert.match(frame, /⊙ 中 · \/effort/)
  assert.match(frame, /○ 1\.5%/)
  // 不再有单独的「可获准的写入免审批」行。
  assert.doesNotMatch(frame, /可获准的写入免审批/)
})

test('100% 后按 Enter 手动压缩，等待有反馈，成功后清除旧百分比并刷新真实用量', async (t) => {
  const summaryReady = Promise.withResolvers()
  t.after(() => summaryReady.resolve())
  const requests = []
  const compactions = []
  let session
  const ui = await mountTty(t, {
    fullScreen: true, columns: 100, rows: 40, config: { model: 'fixture' },
    sessionFactory: ({ gateway }) => {
      session = new Session({
        approval: gateway,
        contextBudget: { maxTokens: 100_000 },
        resolveSnapshot: () => ({ modelId: 'fixture', model: 'fixture', baseUrlHost: 'fixture.invalid', capabilities: {} }),
        provider: { async *stream(request) {
          requests.push(request)
          if (requests.length === 2) {
            await summaryReady.promise
            yield { type: 'text_delta', text: summaryFor('保留已确认的项目目标') }
            yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 23, outputTokens: 9 } }
          } else if (requests.length === 4) {
            yield { type: 'text_delta', text: '不完整摘要' }
            yield { type: 'failed', error: { class: 'network', code: 'fixture', message: 'fixture', retryable: false } }
          } else {
            const first = requests.length === 1
            const text = first ? '第一轮已确认\n\n' + '补充项目决策和验证记录。'.repeat(65) : '带着摘要继续'
            yield { type: 'text_delta', text }
            yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: first ? 120_000 : 5_000, outputTokens: 10 } }
          }
        } }
      })
      session.on((event) => { if (event.type === 'context_compacted') compactions.push(event) })
      return session
    },
    commandOverrides: {
      contextUsage: { usage: () => {
        const usedTokens = session.usage?.inputTokens
        return usedTokens === undefined
          ? { source: 'none' }
          : { source: 'provider', usedTokens, maxTokens: 100_000, percentUsed: Math.min(100, usedTokens / 1000) }
      } }
    }
  })

  await ui.send('项目目标是什么？\r')
  await ui.waitFor((frame) => frame.includes('第一轮已确认') && frame.includes('100.0%'))
  await ui.send('/compact')
  await ui.waitFor((frame) => frame.includes('手动压缩历史') && frame.includes('100.0%'))
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('正在压缩上下文') && frame.includes('100.0%'), 1500)
  assert.equal(requests.length, 2)
  assert.equal(session.usageTotals.inputTokens, 120_000)
  assert.equal(session.usageTotals.requests, 1)
  summaryReady.resolve()

  const compacted = await ui.waitFor((frame) => frame.includes('已压缩'))
  assert.doesNotMatch(compacted, /100\.0%|正在压缩/)
  assert.equal(compactions.length, 1)
  assert.ok(compactions[0].estimatedAfter < compactions[0].estimatedBefore)
  assert.match(JSON.stringify(session.history), /保留已确认的项目目标/)
  assert.equal(session.usage, undefined)
  assert.equal(session.usageTotals.inputTokens, 120_023)
  assert.equal(session.usageTotals.outputTokens, 19)
  assert.equal(session.usageTotals.requests, 2)

  await ui.send('按目标继续\r')
  await ui.waitFor((frame) => frame.includes('带着摘要继续') && frame.includes('5.0%'))
  assert.equal(session.usage.inputTokens, 5_000)
  assert.equal(session.usageTotals.inputTokens, 125_023)
  assert.equal(session.usageTotals.outputTokens, 29)
  assert.equal(session.usageTotals.requests, 3)
  assert.match(JSON.stringify(requests[2].messages), /保留已确认的项目目标/)

  await ui.send('/compact\r')
  const failed = await ui.waitFor((frame) => frame.includes('压缩失败'))
  assert.match(failed, /未能生成完整的历史摘要/)
  assert.match(failed, /5\.0%/)
  assert.equal(session.usage.inputTokens, 5_000)
  assert.equal(session.usageTotals.inputTokens, 125_023)
  assert.equal(session.usageTotals.outputTokens, 29)
  assert.equal(session.usageTotals.requests, 3)
  assert.match(JSON.stringify(session.history), /保留已确认的项目目标.*带着摘要继续/)
  assert.equal(requests.length, 4)
  assert.equal(compactions.length, 1)
})
