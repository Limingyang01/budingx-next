import type { ToolResult } from '../core/tools.js'
import { desktopResultLabel, type DesktopResult } from '../core/desktop-result.js'
import { formatCacheHitPercent } from '../core/prompt-cache.js'
import { createEfficiencyCounters, type ComputerMode } from './efficiency.js'

export function taskCounters(sessionId: string, turnId: string, mode: ComputerMode | 'quick') {
  return {
    ...createEfficiencyCounters(), sessionId, turnId, mode, steps: 0, diffHits: 0, runCalls: 0,
    resolutionMs: { windowList: 0, windowResolve: 0, appLookup: 0, appInventory: 0,
      appApproval: 0, appLaunch: 0, appWindowWait: 0, inputVerify: 0 },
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
  turnOutcome?: string; cachedTokens?: number
  modelMs?: number; toolErrors?: number; interruptions?: number; commandMs?: number; commandCalls?: number; commandPending?: number
  modelPhases?: { samples: number; firstMs: number; tailMs: number }
  unchangedClicks?: number; reusedImages?: number; blockedClicks?: number
  desktopOffers?: { run: number; batch: number; clickType: number; observed: number }
  unconfirmed?: number; unknown?: number
  desktopResult?: DesktopResult; reviewCount?: number
}) {
  if (!host) return '暂无最近电脑任务'
  const quick = host.mode === 'quick'
  const matched = usage?.turnId === host.turnId && usage.sessionId === host.sessionId ? usage : undefined
  const count = (value?: number) => quick ? 0 : value ?? '不可测'
  const time = (ms: number) => ms > 0 ? ms.toFixed(1) + ' ms' : '不可测'
  const phases = host.phaseMs
  const resolution = host.resolutionMs
  const offers = matched?.desktopOffers
  const rate = matched?.cachedTokens !== undefined && matched.inputTokens !== undefined
    ? formatCacheHitPercent(matched.cachedTokens, matched.inputTokens) : null
  const status = !quick && matched?.turnOutcome === 'completed'
    ? desktopResultLabel(matched.desktopResult ?? (matched.toolErrors || matched.interruptions ||
      host.outcome === 'failed' || host.outcome === 'stopped' ? 'issues' : 'ended'))
    : matched?.turnOutcome ?? host.outcome
  return [
    'Computer · ' + host.mode + ' · ' + status + ' · ' + time(host.elapsedMs),
    '模型请求 ' + count(matched?.modelRequests) + ' · Token 输入/输出 ' + count(matched?.inputTokens) + '/' + count(matched?.outputTokens),
    ...(matched && !quick ? [
      ...(matched.desktopResult && !['ended','issues'].includes(matched.desktopResult)
        ? ['任务状态 ' + desktopResultLabel(matched.desktopResult) + ' · 完成校正 ' + (matched.reviewCount ?? 0)] : []),
      ...(rate === null ? [] : ['本轮缓存命中 ' + rate + '%（缓存读 ' + matched.cachedTokens + ' / 输入 ' + matched.inputTokens + '）']),
      '主模型耗时 ' + time(matched.modelMs ?? 0) + ' · 桌面报错 ' + count(matched.toolErrors) +
        ' · 批次中止或回读失败 ' + (matched.interruptions ?? 0),
      ...(matched.unconfirmed || matched.unknown ? ['结果未确认 ' + (matched.unconfirmed ?? 0) +
        ' · 派发未知 ' + (matched.unknown ?? 0) + '（按动作回执计）'] : []),
      ...(offers ? ['请求提供 run ' + offers.run + ' · batch ' + offers.batch + ' · 点击后输入 ' + offers.clickType +
        ' · run 前有有效观察 ' + offers.observed] : []),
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
    ...(offers || host.batchCalls ? ['进入执行 run ' + host.runCalls + ' · batch ' + (host.batchCalls - host.runCalls)] : []),
    '合并回读 ' + host.readbacks + '/' + host.observeAfterCalls + ' · 增量命中/回退 ' + host.diffHits + '/' + host.diffFallbacks +
      ' · 列窗 ' + host.windowListCalls + ' · 窗口复用 ' + host.windowReuseHits,
    '截图 ' + host.screenshots + ' (' + host.imageBytes + ' B) · 树 ' + host.treeBytes + ' B',
    ...(resolution && Object.values(resolution).some(ms => ms > 0) ? [
      '列窗耗时 ' + time(resolution.windowList) + ' · 窗口解析 ' + time(resolution.windowResolve) +
        ' · 应用匹配 ' + time(resolution.appLookup) + ' · 清单 ' + time(resolution.appInventory) +
        ' · 授权等待 ' + time(resolution.appApproval) + ' · 启动 ' + time(resolution.appLaunch) +
        ' · 等窗口 ' + time(resolution.appWindowWait) + (resolution.inputVerify ? ' · 输入核验 ' + time(resolution.inputVerify) : '')
    ] : []),
    '观察 ' + time(phases.observation) + ' · 派发 ' + time(phases.dispatch) + ' · 回读 ' + time(phases.readback) + ' · 等待 ' + time(phases.wait)
  ].join('\n')
}
