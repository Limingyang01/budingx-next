export type DesktopGoal = 'send' | 'submit' | 'upload' | 'save' | 'publish'
export type DesktopProgress = 'unverified' | 'selected' | 'prepared' | 'attempted' | 'unknown' | 'verified'
export type DesktopResult = DesktopProgress | 'ended' | 'issues'

const intents: [DesktopGoal, RegExp][] = [
  ['send', /发送|发给|发到|发出去|发一(?:条|封)|转发|\b(?:send|forward)\b/i],
  ['submit', /提交|递交|\bsubmit\b/i],
  ['publish', /发布|发表|\bpublish\b/i],
  ['upload', /上传|\bupload\b/i],
  ['save', /保存|另存为|\bsave\b/i]
]

export function desktopGoalFor(request: string): DesktopGoal | undefined {
  const text = request.trim()
  if (/^(?:请|帮我|请帮我)?(?:为什么|为何|修复|实现|排查|分析|解释|查看|查询|检查|测试|重构)|^(?:please )?(?:fix|implement|debug|explain|review|check|inspect|why|refactor)\b/i.test(text)) return
  if (/不要|不必|不用|禁止|不得|先别|别(?:发|提交|上传|保存|发布)|仅查看|只查看|只读|是否|如何|怎么|查看已|查询已|检查已|[?？]$|\b(?:never|do not|don't|without|how to|read.only|dry.run)\b/i.test(text)) return
  return intents.find(([, pattern]) => pattern.test(text))?.[0]
}

export const desktopSubmissionGuide = '用户要求实际提交时，先核对目标和内容。选择、打开文件或编辑区出现附件不代表已发送。' +
  '只有本轮明确授权且能确定尚未提交，才在最终单步点击、调用控件或按键时标记 submit:true；这不是授权或成功证明，不得打在选文件、搜索或导航上。' +
  '回执 sent 仅表示输入事件已派发。提交后核对同窗新结果或状态栏；无法核实时说明未确认，禁止重发。'

export const desktopReviewGuide = '尚无最终提交证据。先看当前观察，区分待提交的编辑区、历史内容和新结果，不要重放。' +
  '仅当能确认目标、内容仍在编辑区、从未提交且用户明确要求时，才按原授权完成首次提交。否则只读核验或说明未确认。'

export function lacksDesktopEvidence(result: DesktopResult | undefined, text: string): boolean {
  if (!result || result === 'ended' || result === 'issues' || result === 'verified') return false
  const answer = text.trim()
  if (!answer) return true
  const claims = /已(?:经)?(?:成功)?(?:发送|发给|发出|提交|上传|保存|发布)|(?:发送|提交|上传|保存|发布)(?:成功|完成|好了)|\b(?:sent|submitted|uploaded|saved|published|delivered)\b/i
  const negative = /未能|未完成|未发送|未提交|未上传|未保存|未发布|未确认|未核实|没有|尚未|无法|不能|失败|请确认|[?？]$|\b(?:not|unable|cannot|unconfirmed|pending|failed)\b/i
  if (answer.split(/[。！？；，,;\n]/).some(part => claims.test(part) && !negative.test(part))) return true
  return !negative.test(answer) && /完成|搞定|成功|已发|发了|发好|\b(?:done|completed|successfully|success)\b/i.test(answer)
}

export function unverifiedDesktopAnswer(result: DesktopResult, chinese: boolean): string {
  if (result === 'attempted' || result === 'unknown')
    return chinese ? '已尝试操作，但未核实提交结果。请先检查目标中的最新状态，不要重复提交。'
      : 'A submission was attempted but its result is unconfirmed. Check the target before doing anything else. Do not submit again.'
  if (result === 'selected' || result === 'prepared')
    return chinese ? '目前只观察到准备步骤，未确认最终提交。请核对编辑区与实际提交记录。'
      : 'Only the preparation step was observed. Final submission is unconfirmed. Check the draft and the submitted items.'
  return chinese ? '尚未核实任务是否完成，请核对目标界面的实际结果。' : 'Task completion is unverified. Check the result in the target window.'
}

const labels: Record<DesktopResult, [string, string]> = {
  ended: ['回合已结束', 'Turn ended'],
  issues: ['回合已结束，工具执行有异常', 'Turn ended with tool issues'],
  unverified: ['回合已结束，结果未核实', 'Turn ended, result unverified'],
  selected: ['已选择，提交未核实', 'Selected, submission unverified'],
  prepared: ['准备步骤结束，提交未核实', 'Prepared, submission unverified'],
  attempted: ['已尝试提交，结果未核实', 'Submission attempted, result unverified'],
  unknown: ['提交结果未知，请勿重试', 'Submission unknown, do not retry'],
  verified: ['已核验界面结果', 'UI result verified']
}

export function desktopResultLabel(result: DesktopResult, english = false) {
  return labels[result][english ? 1 : 0]
}

export function desktopFailureAdvice(code: string, status: string | undefined, hasImage: boolean) {
  const dispatch = status ?? 'not_attempted'
  const recovery = hasImage ? 'check_frame' : code === 'BUDINGX_COMPUTER_018' ? 'correct_input' : 'observe_target'
  const hint = hasImage ? '只读核对随附的新图和前台窗口。'
    : recovery === 'correct_input' ? '按参数提示修正，不能原样重试。'
    : '先只读核对授权目标、窗口归属和焦点；列窗不是观察，未恢复前不能按键或点击。目标受保护时停止。'
  return { recovery, text: JSON.stringify({ dispatch, recovery, replay: false }) + ' ' + hint + '禁止重放结果不明的动作。' }
}
