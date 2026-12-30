import type { ToolResult } from '../core/tools.js'
import { createEfficiencyCounters, type ComputerMode } from './efficiency.js'

export function taskCounters(sessionId: string, turnId: string, mode: ComputerMode | 'quick') {
  return {
    ...createEfficiencyCounters(), sessionId, turnId, mode, steps: 0, diffHits: 0,
    started: performance.now(), elapsedMs: 0, stoppedReason: '', outcome: 'running'
  }
}

export type TaskCounters = ReturnType<typeof taskCounters>

export function observationMetrics(counters: TaskCounters, result: ToolResult, short: string) {
  if (short === 'accessibility_tree' || short === 'snapshot')
    counters.treeBytes += Buffer.byteLength(typeof result === 'string' ? result : result.text)
  if (typeof result !== 'string') for (const image of result.images ?? []) {
    counters.screenshots++
    counters.imageBytes += Buffer.byteLength(image.data, 'base64')
  }
}

export function formatEfficiencyReport(host?: TaskCounters, usage?: {
  turnId: string; sessionId: string; modelRequests: number; inputTokens?: number; outputTokens?: number
  modelMs?: number; toolErrors?: number; interruptions?: number; commandMs?: number; commandCalls?: number; commandPending?: number
  modelPhases?: { samples: number; firstMs: number; tailMs: number }
  unchangedClicks?: number; reusedImages?: number; blockedClicks?: number
}) {
  if (!host) return '暂无最近电脑任务'
  const quick = host.mode === 'quick'
  const matched = usage?.turnId === host.turnId && usage.sessionId === host.sessionId ? usage : undefined
  const count = (value?: number) => quick ? 0 : value ?? '不可测'
  const time = (ms: number) => ms > 0 ? ms.toFixed(1) + ' ms' : '不可测'
  const phases = host.phaseMs
  return [
    'Computer · ' + host.mode + ' · ' + host.outcome + ' · ' + time(host.elapsedMs),
    '模型请求 ' + count(matched?.modelRequests) + ' · Token 输入/输出 ' + count(matched?.inputTokens) + '/' + count(matched?.outputTokens),
    ...(matched && !quick ? [
      '主模型耗时 ' + time(matched.modelMs ?? 0) + ' · 桌面报错 ' + count(matched.toolErrors) +
        ' · 批次中止或回读失败 ' + (matched.interruptions ?? 0),
      ...(matched.modelPhases?.samples ? [
        '有响应的请求 ' + matched.modelPhases.samples + ' · 首段前累计 ' + matched.modelPhases.firstMs +
          ' ms · 首段后累计 ' + matched.modelPhases.tailMs + ' ms'
      ] : []),
      ...(matched.unchangedClicks || matched.blockedClicks ? [
        '点击后画面不变 ' + (matched.unchangedClicks ?? 0) + ' · 复用图片 ' + (matched.reusedImages ?? 0) +
          ' · 拦截重复点击 ' + (matched.blockedClicks ?? 0)
      ] : []),
      ...(matched.commandCalls ? ['命令 ' + matched.commandCalls + ' · 前台等待 ' + time(matched.commandMs ?? 0) +
        ' · 返回时未结束 ' + count(matched.commandPending)] : [])
    ] : []),
    '工具调用 ' + host.toolCalls + ' · 动作预算 ' + host.steps + ' · 批次/步数 ' + host.batchCalls + '/' + host.batchSteps +
      (host.stoppedReason ? ' · 停止 ' + host.stoppedReason : ''),
    '合并回读 ' + host.readbacks + '/' + host.observeAfterCalls + ' · 增量命中/回退 ' + host.diffHits + '/' + host.diffFallbacks +
      ' · 列窗 ' + host.windowListCalls + ' · 窗口复用 ' + host.windowReuseHits,
    '截图 ' + host.screenshots + ' (' + host.imageBytes + ' B) · 树 ' + host.treeBytes + ' B',
    '观察 ' + time(phases.observation) + ' · 派发 ' + time(phases.dispatch) + ' · 回读 ' + time(phases.readback) + ' · 等待 ' + time(phases.wait)
  ].join('\n')
}
