export type DesktopGoal = 'send' | 'submit' | 'upload' | 'save' | 'publish'
export type DesktopProgress = 'unverified' | 'selected' | 'prepared' | 'attempted' | 'unknown' | 'verified' | 'sent' | 'issues'
export type DesktopResult = DesktopProgress | 'ended'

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
  // The receipt stores an action, not a file name or recipient. Reuse it
  // only for an unqualified follow-up about that same action.
  const namedTarget = /发给|发到|发送给|另一|另外|其他|[^\s.]+\.[a-z0-9]{1,10}\b|\b(?:another|different|to \w+)\b/i.test(text)
  return { goal, previous: !namedTarget && goal && goal === previous?.goal ? previous.result : undefined }
}

export const desktopInquiryGuide = '用户只要求核对上次操作结果。仅可只读观察，禁止输入、点击、重发或改用其他工具执行。' +
  '优先核对本轮最新有效画面或控件。需要视觉核对时用 observeAfter="screenshot"。OCR 失败后若已有新观察，以新观察为准。' +
  '按用户语言报告可见事实和操作完成或失败的具体原因。仅当用户询问送达时核对接收状态。不要抄录无关内容或隐私数据。'

export const desktopSubmissionGuide = '用户要求实际提交时，先核对目标和内容。选择、打开文件或编辑区出现附件不代表已发送。' +
  '只有本轮明确授权且能确定尚未提交，才在最终单步点击、调用控件或按键时标记 submit:true；这不是授权或成功证明，不得打在选文件、搜索或导航上。' +
  '最终发送动作成功派发即完成发送操作。优先核对最新文件气泡、当前会话预览或失败标记，禁止重发。' +
  '最终答复简述可见事实，报告已完成或失败。只在用户追问送达时讨论接收情况。'

export const desktopReviewGuide = '仅根据本轮最新有效观察和动作回执，用用户的语言直接回答。说明目标是否匹配、可见的对象、位置和状态标记。' +
  '区分待提交的编辑区、历史内容和新结果，不得重放或调用工具。输入已派发不证明业务成功，界面标记不证明对方收到。' +
  '任务以完成或失败收尾，失败时指出具体原因。不要抄录隐私内容、原始工具数据或推理过程。'

const delivery = /送达|已(?:经)?(?:收到|接收|签收)|对方收到了|已读|\b(?:delivered|received|read by)\b/i
const completion = /完成|搞定|成功|已(?:经)?(?:发|提交|上传|保存|发布)|发了|发好|发出去了|(?:发送|上传|保存|提交|发布)(?:好了|完毕)|\b(?:sent|submitted|uploaded|saved|published|done|completed|successfully|success|succeeded|went through)\b/i
const generic = /未核实|未核验|尚未确认结果|结果未确认|无法确认(?:任务是否完成|是否发送成功|发送结果|结果|对方)|请核对目标界面的实际结果|\b(?:unverified|unconfirmed|check the result in the target window)\b/i
const deliveryQuestion = /对方.{0,6}(?:收到|签收|已读)|是否送达|送达了|已读了吗|\b(?:delivered|received|read by)\b/i
const sendProblem = /(?:发送|投递|上传)(?:已)?失败|未发送|没(?:有)?发出|待发送|(?:还没|尚未|未)(?:点|点击|按下)发送|(?:只保存|仍|还|停留)在(?:输入框|编辑区|草稿)|红色感叹号|收件人(?:不符|错误|不一致)|(?:failed to send|send failed|not sent|still in (?:the )?draft|wrong recipient)/i

function reportsSendProblem(text: string) {
  const visible = text
    .replace(/(?:没有|未见|未看到|没看到|未出现|无)(?:显示|出现)?[“「"]?(?:发送失败|红色感叹号|待发送|未发送)[”」"]?(?:提示|标记)?(?:或|以及|和|、)?(?:红色感叹号|发送失败)?/g, '')
    .replace(/\bno (?:sign of |visible )?(?:send failed|failed to send|red exclamation mark)\b/gi, '')
  return sendProblem.test(visible)
}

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
    return zh ? '执行失败，本轮未执行桌面操作。' : 'Failed. No desktop action was taken.'
  if (result === 'sent' || send && result === 'verified')
    return zh ? '发送已完成。' : 'Send completed.'
  if (result === 'verified')
    return zh ? '已完成，目标窗口显示成功状态。' : 'Completed. Verified in the target window.'
  if (result === 'unknown' || receipts?.unknown || receipts?.unconfirmed)
    return zh ? '核对失败，操作没有返回有效回执。请勿重复提交。'
      : 'Verification failed. The operation returned no reliable receipt. Do not submit again.'
  if (result === 'selected' || result === 'prepared')
    return zh ? '提交失败，操作停在准备步骤，尚未提交。'
      : 'Submission failed. Only the preparation step finished.'
  if (result === 'issues')
    return zh ? (send ? '发送失败，请检查当前会话中的错误提示或待发送文件。' : '执行失败，请检查出错的桌面步骤。')
      : (send ? 'Sending failed. Check the draft or error in the current conversation.' : 'Execution failed. Check the failed desktop step.')
  if (result === 'ended') return zh ? '已完成。' : 'Completed.'
  if (inquiry) {
    if (inquiry.previous === 'attempted')
      return zh ? '核对失败，上轮操作已派发，但缺少对应的成功记录。'
        : 'Verification failed. The previous action was dispatched without a matching success record.'
    return observed
      ? zh ? '核对失败，当前窗口没有可匹配的完成记录。' : 'Verification failed. No matching completion record was found in this window.'
      : zh ? '核对失败，本轮未取得有效的窗口画面。' : 'Verification failed. No current window observation is available.'
  }
  if (receipts?.not_dispatched) return zh ? '执行失败，操作未派发。' : 'Failed. The action was not dispatched.'
  if (result === 'attempted') return zh ? '核对失败，缺少本次提交的成功回执，请勿重复提交。'
    : 'Verification failed. No success receipt was available. Do not submit again.'
  return zh ? '执行失败，缺少最终操作回执。' : 'Failed. No final action receipt was available.'
}

/** Use a final send receipt, never a generic click count or a claim of recipient delivery. */
export function desktopFeedback(publicText: string, evidence: FeedbackEvidence, request: string) {
  const text = publicText.replace(/<(think|thinking|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
  const { observed, inquiry } = evidence
  const zh = /[\u3400-\u9fff]/.test(request)
  const send = inquiry ? inquiry.goal === 'send' : desktopGoalFor(request) === 'send'
  let result = evidence.result
  if (inquiry?.previous === 'sent' || inquiry?.previous === 'verified') result = inquiry.previous
  if (send && observed && reportsSendProblem(text)) result = 'issues'
  const verified = result === 'verified'
  const parts = text.split(/(?<=[。！？；，,;!\n])|(?<=\.)(?=\s)|(?=\b(?:so|therefore|but)\b|所以|因此|说明|但|且已)/i)
  const kept = parts.filter(part => {
    const clause = part.trim().replace(/[，,；;]$/, '')
    if (result === 'ended' && /^(?:已完成|完成|done|completed)[。.!！]?$/i.test(clause)) return true
    if (generic.test(clause) || unsupportedClaim(clause, { ...evidence, result })) return false
    if (result === 'sent' && /请勿重发|不要重发|do not resend/i.test(clause)) return false
    if (observed || verified) return true
    if (inquiry || evidence.noAction)
      return /^(?:无法|不能|未能|未找到|找不到|请|缺少|没有权限|I (?:can't|cannot|could not)|unable|please)/i.test(clause)
    return !/可见|看到|显示|画面|截图|\b(?:visible|see|shows?|screen)\b/i.test(clause)
  })
  const filtered = kept.length !== parts.length
  const facts = kept.join('').trim().replace(/[，,；;]$/, '')
  const review = !facts && observed === true && !verified && result !== 'issues'
  if (inquiry && send && deliveryQuestion.test(request)) {
    const answer = zh ? '送达核对失败，当前没有收件方的接收回执。' : 'Delivery check failed. No recipient receipt is available.'
    return { answer, review: false, result: 'issues' as const }
  }
  if (facts && !filtered && !inquiry && (verified || result === 'ended' || result === 'unverified' && !observed && !evidence.noAction && !evidence.receipts))
    return { answer: text, review, result }
  const description = facts && filtered && !/[。.!！?？]$/.test(facts) ? facts + (zh ? '。' : '.') : facts
  const summary = receiptSummary({ ...evidence, result }, zh, send)
  return { answer: [description, summary].filter(Boolean).join('\n'), review, result }
}

export function desktopResultLabel(result: DesktopResult, english = false) {
  if (result === 'sent' || result === 'verified' || result === 'ended') return english ? 'Completed' : '已完成'
  return english ? 'Failed' : '失败'
}

export function desktopFailureAdvice(code: string, status: string | undefined, hasImage: boolean) {
  const dispatch = status ?? 'not_attempted'
  const recovery = hasImage ? 'check_frame' : code === 'BUDINGX_COMPUTER_018' ? 'correct_input' : 'observe_target'
  const hint = hasImage ? '只读核对随附的新图和前台窗口。'
    : recovery === 'correct_input' ? '按参数提示修正，不能原样重试。'
    : '先只读核对授权目标、窗口归属和焦点；列窗不是观察，未恢复前不能按键或点击。目标受保护时停止。'
  return { recovery, text: JSON.stringify({ dispatch, recovery, replay: false }) + ' ' + hint + '禁止重放结果不明的动作。' }
}
