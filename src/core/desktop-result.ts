export type DesktopGoal = 'send' | 'submit' | 'upload' | 'save' | 'publish'
export type DesktopProgress = 'unverified' | 'selected' | 'prepared' | 'attempted' | 'unknown' | 'verified'
export type DesktopResult = DesktopProgress | 'ended' | 'issues'

const intents: [DesktopGoal, RegExp, RegExp][] = [
  ['send', /发送|发给|发到|发出去|发一(?:条|封)|转发|\b(?:send|forward)\b/i, /发(?:了|出|过去|成功|好)|送达|收到|\b(?:sent|delivered|received)\b/i],
  ['submit', /提交|递交|\bsubmit\b/i, /\bsubmitted\b/i],
  ['publish', /发布|发表|\bpublish\b/i, /\bpublished\b/i],
  ['upload', /上传|\bupload\b/i, /\buploaded\b/i],
  ['save', /保存|另存为|\bsave\b/i, /\bsaved\b/i]
]

const technicalRequest = /^(?:请|帮我|请帮我)?(?:为什么|为何|修复|实现|排查|分析|解释|测试|重构|怎么|如何)|^(?:please )?(?:fix|implement|debug|explain|why|how|refactor)\b/i
const projectWork = /\b(?:ci|npm|git|commit|push|pull request|pipeline|workflow|artifacts?|release|build|deploy(?:ment)?)\b|构建|制品|流水线|部署|代码|仓库|接口/i
const inspection = /^(?:请|帮我|请帮我)?(?:查看|查询|检查|确认|核实|看看|看下|看一下)|^(?:(?:can|could|would) you )?(?:please )?(?:review|check|inspect|verify|confirm)\b/i
const question = /[?？]$|(?:没(?:有)?|吗|么|呢)[。！]?$|是否|有没有|^(?:did|has|have|is|was|were)\b/i
const status = /成功|完成|是否|有没有|结果|状态|送达|收到|(?:了|出去|过去|好)没|[吗么]|[?？]$|\b(?:sent|delivered|received|submitted|uploaded|saved|published|successful|succeeded|done|status|(?:go|went) through)\b/i

export function explicitDesktopTarget(request: string): boolean {
  if (/桌面|电脑|窗口|屏幕|聊天|会话框|\b(?:desktop|computer use|window|chat)\b/i.test(request)) return true
  // A bare transport ("via ...") is also used for programmatic requests.
  return /文件|附件|消息|邮件|收件人|联系人|\b(?:file|attachment|message|email|recipient)\b/i.test(request) &&
    /发给|发到|发送.*给|(?:通过|使用|打开|在|用).*(?:发送|转发)|\b(?:send|forward)\b.+\b(?:to|via|using|in)\b/i.test(request)
}

export function desktopGoalFor(request: string): DesktopGoal | undefined {
  const text = request.trim()
  if (technicalRequest.test(text) || inspection.test(text) || question.test(text)) return
  if (projectWork.test(text) && !explicitDesktopTarget(text)) return
  if (/不要|不必|不用|禁止|不得|先别|别(?:发|提交|上传|保存|发布)|仅查看|只查看|只读|如何|怎么|查看已|查询已|检查已|\b(?:never|do not|don't|without|how to|read.only|dry.run)\b/i.test(text)) return
  return intents.find(([, pattern]) => pattern.test(text))?.[0]
}

export type DesktopInquiry = { goal?: DesktopGoal; previous?: DesktopResult }

/** Bind an earlier receipt only to a question about that same action. */
export function desktopResultInquiry(request: string, previous?: { goal?: DesktopGoal; result?: DesktopResult }, explicit = false): DesktopInquiry | undefined {
  const text = request.trim()
  if (technicalRequest.test(text) || !(question.test(text) || inspection.test(text))) return
  const target = explicit || explicitDesktopTarget(text)
  if (!target && projectWork.test(text)) return
  const requested = intents.find(([, action, past]) => action.test(text) || past.test(text))?.[0]
  // Unscoped publishing, saving and uploads are also routine development tasks.
  if (!previous && !target && requested !== 'send') return
  if (!status.test(text)) return
  if (!requested && !/^(?:成功|完成|结果|怎么样了)|\b(?:it|that)\b/i.test(text)) return
  const goal = requested ?? previous?.goal
  return { goal, previous: goal && goal === previous?.goal ? previous.result : undefined }
}

export const desktopInquiryGuide = '用户只要求核对上次操作结果。仅可只读观察，禁止输入、点击、重发或改用其他工具执行。' +
  '优先核对本轮最新有效画面或控件。需要视觉核对时用 observeAfter="screenshot"。OCR 失败后若已有新观察，以新观察为准。' +
  '按用户语言报告目标是否匹配、可见事实、动作回执和未确认项。不要抄录无关内容或隐私数据。'

export const desktopSubmissionGuide = '用户要求实际提交时，先核对目标和内容。选择、打开文件或编辑区出现附件不代表已发送。' +
  '只有本轮明确授权且能确定尚未提交，才在最终单步点击、调用控件或按键时标记 submit:true；这不是授权或成功证明，不得打在选文件、搜索或导航上。' +
  '回执 sent 仅表示输入事件已派发。提交后核对同窗新结果或状态栏；无法核实时说明未确认，禁止重发。' +
  '最终答复请分别简述最新界面可见事实、操作回执和无法确认的结果。'

export const desktopReviewGuide = '仅根据本轮最新有效观察和动作回执，用用户的语言直接回答。说明目标是否匹配、可见的对象、位置和状态标记。' +
  '区分待提交的编辑区、历史内容和新结果，不得重放或调用工具。输入已派发不证明业务成功，界面标记不证明对方收到。' +
  '缺少证据时指出具体无法确认的环节。不要抄录隐私内容、原始工具数据或推理过程。'

const delivery = /送达|已(?:经)?(?:收到|接收|签收)|对方收到了|已读|\b(?:delivered|received|read by)\b/i
const completion = /完成|搞定|成功|已(?:经)?(?:发|提交|上传|保存|发布)|发了|发好|发出去了|(?:发送|上传|保存|提交|发布)(?:好了|完毕)|\b(?:sent|submitted|uploaded|saved|published|done|completed|successfully|success|succeeded|went through)\b/i
const uncertainty = /未能|未完成|未发送|未提交|未上传|未保存|未发布|未确认|未核实|没有|尚未|无法|不能|失败|请确认|[?？]$|\b(?:not|unable|cannot|unconfirmed|unverified|pending|failed)\b/i
const generic = /^(?:(?:目前|暂时|仍然)?(?:尚未|未能|无法|未)(?:核实|确认)(?:任务是否完成|是否发送成功|发送结果|提交结果|结果)?|(?:task completion is )?(?:unverified|unconfirmed)|请核对目标界面的实际结果|check the result in the target window)[。.!！]?$/i

function unsupportedClaim(part: string, evidence: FeedbackEvidence) {
  // Mask only the directly negated predicate. "No error" says nothing about
  // the next predicate, even if the model omitted punctuation between them.
  let statement = part
    .replace(/完成(?:文件)?(?:选择|准备|输入)/g, '')
    .replace(/(?:尚未|未|没(?:有)?|无法)(?:成功|完成|送达|收到)/g, '')
    .replace(/\b(?:not|never)\s+(?:been\s+)?(?:sent|submitted|saved|uploaded|published|delivered|received|completed|successful)\b/gi, '')
  if (evidence.observed) {
    // A quoted status or folder name may describe the UI. Keep checking any
    // conclusion outside that label, including claims of recipient delivery.
    statement = statement
      .replace(/(?:显示|标记|状态|标签)(?:为|是)?\s*[:：]?\s*[“‘「"'【](?:已(?:发送|提交|上传|保存|发布)|(?:发送|提交|上传|保存|发布)成功)[”’」"'】]/g, '')
      .replace(/\bsent (?:items|mail|folder)\b/gi, '')
      .replace(/\b(?:shows?|reads?|label(?:led)?|status)\s*[:=]?\s*["'“‘](?:sent|submitted|saved|uploaded|published)["'”’]/gi, '')
  }
  return delivery.test(statement) || evidence.result !== 'verified' && completion.test(statement)
}

type FeedbackEvidence = {
  result: DesktopResult
  observed?: boolean
  noAction?: boolean
  inquiry?: DesktopInquiry
  receipts?: { sent: number; not_dispatched: number; unknown: number; unconfirmed: number }
}

function receiptSummary({ result, observed, inquiry, receipts, noAction }: FeedbackEvidence, zh: boolean, send: boolean) {
  if (noAction)
    return zh ? '本轮未执行桌面操作，无法确认任务结果。' : 'No desktop action was taken. The result is unconfirmed.'
  if (result === 'verified')
    return zh ? '已在同一窗口核实新的成功状态。' : 'Verified a new success status in the same window.'
  if (result === 'unknown' || receipts?.unknown || receipts?.unconfirmed)
    return zh ? '已尝试操作，派发或执行结果未确认。请勿重复提交。'
      : 'An action was attempted. Its outcome is unconfirmed. Do not submit again.'
  if (result === 'attempted' && send)
    return zh ? '发送操作已派发，发送结果未核实，无法确认对方是否收到。请勿重发。'
      : 'The send action was dispatched. Sending and delivery remain unconfirmed. Do not resend.'
  if (result === 'attempted')
    return zh ? '提交操作已派发，最终结果未核实。请勿重复提交。'
      : 'The submission action was dispatched. Its result is unconfirmed. Do not submit again.'
  if (result === 'selected' || result === 'prepared')
    return zh ? '目前只观察到准备步骤，未确认最终提交。请核对编辑区与提交记录。'
      : 'Preparation was observed. Final submission is unconfirmed. Check the draft and submitted items.'
  if (receipts?.sent)
    return zh ? '输入事件已派发，任务结果未核实。请勿重复操作。'
      : 'An input event was dispatched. The result is unconfirmed. Do not repeat the action.'
  if (receipts?.not_dispatched)
    return zh ? '操作未派发，任务结果未核实。' : 'The action was not dispatched. The result is unconfirmed.'
  if (inquiry?.previous === 'attempted' && send)
    return zh ? '上轮发送操作已派发。发送结果未核实，无法确认对方是否收到。'
      : 'The previous send action was dispatched. Sending and delivery remain unconfirmed.'
  if (inquiry?.previous === 'attempted')
    return zh ? '上轮提交操作已派发，本次只读核对仍未确认最终结果。'
      : 'The previous submission action was dispatched. This read-only check could not confirm the outcome.'
  if (inquiry?.previous === 'verified')
    return zh ? '上轮已核实同窗新状态。本次只读核对，无法据此确认后续处理情况。'
      : 'A new status was verified in the same window last turn. Further processing is unconfirmed.'
  if (inquiry && send)
    return zh ? '本次仅作只读核对，发送结果未核实，无法确认对方是否收到。'
      : 'Read-only check. Sending and delivery remain unconfirmed.'
  if (inquiry)
    return zh ? '本次仅作只读核对，未确认上次操作的最终结果。' : 'Read-only check. The previous outcome is unconfirmed.'
  if (observed)
    return zh ? '已获取窗口观察，未核实任务结果。' : 'The window was observed. Task completion is unverified.'
  return zh ? '缺少有效的窗口观察或操作回执，任务结果未核实。' : 'No current observation or action receipt. The result is unverified.'
}

/** Only public answer text and bounded host state enter the user-facing result. */
export function desktopFeedback(publicText: string, evidence: FeedbackEvidence, request: string) {
  const text = publicText.replace(/<(think|thinking|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
  const { result, observed, inquiry } = evidence
  const verified = result === 'verified'
  const parts = text.split(/(?<=[。！？；，,;!\n])|(?<=\.)(?=\s)|(?=\b(?:so|therefore|but)\b|所以|因此|说明|但|且已)/i)
  const kept = parts.filter(part => {
    const clause = part.trim().replace(/[，,；;]$/, '')
    if (unsupportedClaim(clause, evidence) || generic.test(clause)) return false
    if (observed || verified) return true
    // No current observation: preserve problems and questions, never an
    // alleged description of the screen, even if an older turn had a frame.
    if (inquiry || evidence.noAction)
      return /^(?:无法|不能|未能|未找到|找不到|请|缺少|没有权限|I (?:can't|cannot|could not)|unable|please)/i.test(clause)
    return !/可见|看到|显示|画面|截图|\b(?:visible|see|shows?|screen)\b/i.test(clause)
  })
  const filtered = kept.length !== parts.length
  const facts = kept.join('').trim().replace(/[，,；;]$/, '')
  const review = !facts && observed === true && !verified
  if (facts && !filtered && !inquiry && (verified || uncertainty.test(text) || result === 'unverified' && !observed))
    return { answer: text, review }
  const chinese = /[\u3400-\u9fff]/.test(request)
  const send = inquiry ? inquiry.goal === 'send' : desktopGoalFor(request) === 'send'
  const summary = receiptSummary(evidence, chinese, send)
  let observation = ''
  if (!facts && inquiry) {
    observation = observed
      ? chinese ? '已获取最新窗口观察。' : 'A current window observation is available.'
      : chinese ? '本轮未取得有效的窗口观察。' : 'No current window observation is available.'
  }
  const description = facts && filtered && !/[。.!！?？]$/.test(facts) ? facts + (chinese ? '。' : '.') : facts
  return { answer: [description, observation, summary].filter(Boolean).join('\n'), review }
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
