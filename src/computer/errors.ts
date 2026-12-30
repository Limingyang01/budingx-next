// SP013 §7：Computer Use 稳定错误码。中文文案面向用户，码面面向程序。
export const COMPUTER_ERROR = {
  UNSUPPORTED: 'BUDINGX_COMPUTER_001',
  PERMISSION_MODE: 'BUDINGX_COMPUTER_002',
  APP_NOT_AUTHORIZED: 'BUDINGX_COMPUTER_003',
  TARGET_DENIED: 'BUDINGX_COMPUTER_004',
  STALE_ELEMENT: 'BUDINGX_COMPUTER_005',
  FOCUS_CHANGED: 'BUDINGX_COMPUTER_006',
  ACTION_TIMEOUT: 'BUDINGX_COMPUTER_007',
  CAPTURE_FAILED: 'BUDINGX_COMPUTER_008',
  HELPER_CRASHED: 'BUDINGX_COMPUTER_009',
  STOPPED: 'BUDINGX_COMPUTER_010',
  CONFIRM_REQUIRED: 'BUDINGX_COMPUTER_011',
  LIMIT_EXCEEDED: 'BUDINGX_COMPUTER_012',
  BUSY: 'BUDINGX_COMPUTER_013',
  EFFECT_UNCONFIRMED: 'BUDINGX_COMPUTER_014',
  NOT_DISPATCHED: 'BUDINGX_COMPUTER_015',
  POINT_COVERED: 'BUDINGX_COMPUTER_016',
  ENGINE_ERROR: 'BUDINGX_COMPUTER_017',
  INVALID_INPUT: 'BUDINGX_COMPUTER_018',
  MAC_ACCESSIBILITY: 'BUDINGX_COMPUTER_019',
  MAC_SCREEN_RECORDING: 'BUDINGX_COMPUTER_020',
  MAC_POST_EVENT: 'BUDINGX_COMPUTER_021',
  NO_WINDOW: 'BUDINGX_COMPUTER_022',
  OPEN_MANUALLY: 'BUDINGX_COMPUTER_023',
  PROTECTION_DEPTH: 'BUDINGX_COMPUTER_024',
  PROTECTION_NODES: 'BUDINGX_COMPUTER_025'
} as const

export type ComputerErrorCode = (typeof COMPUTER_ERROR)[keyof typeof COMPUTER_ERROR]

const MESSAGES: Record<ComputerErrorCode, string> = {
  BUDINGX_COMPUTER_001: '当前平台或系统缺少 Computer Use 所需能力（需要可用的交互桌面会话）',
  BUDINGX_COMPUTER_002: 'Computer Use 需要“完全权限”档位；请先切换权限模式',
  BUDINGX_COMPUTER_003: '该应用尚未授权；请先允许该应用',
  BUDINGX_COMPUTER_004: '该目标被禁止操作（终端、本产品自身、系统授权或凭据界面）',
  BUDINGX_COMPUTER_005: '界面元素已失效；请重新截图/快照后再操作',
  BUDINGX_COMPUTER_006: '前台窗口或焦点已变化；动作已中止',
  BUDINGX_COMPUTER_007: '动作超时；未重试破坏性动作',
  BUDINGX_COMPUTER_008: '截图失败；请检查显示器/会话状态',
  BUDINGX_COMPUTER_009: '桌面控制辅助进程已崩溃，重启失败',
  BUDINGX_COMPUTER_010: '任务已停止或用户已接管',
  BUDINGX_COMPUTER_011: '该动作影响较大，需要二次确认',
  BUDINGX_COMPUTER_012: '桌面操作超出限制',
  BUDINGX_COMPUTER_013: '桌面正被另一个会话占用',
  BUDINGX_COMPUTER_014: '无法确认桌面操作结果；请先观察目标界面，不要盲目重复操作',
  BUDINGX_COMPUTER_015: '桌面动作未派发，旧观察已失效，请先获取新快照',
  BUDINGX_COMPUTER_016: '目标点被遮挡或不属于当前窗口。请先列出候选窗口，再用 observe 观察正确窗口。不要重复点击或直接按键',
  BUDINGX_COMPUTER_017: '桌面引擎未能完成操作，请先重新观察实际结果，勿重复提交',
  BUDINGX_COMPUTER_018: '桌面操作参数无效，请按工具说明修正后再操作',
  BUDINGX_COMPUTER_019: 'macOS 缺少辅助功能授权。请在系统设置 → 隐私与安全性 → 辅助功能中允许运行 budingx 的终端或宿主应用，按系统提示重启后再试。授权前请停止重试',
  BUDINGX_COMPUTER_020: 'macOS 缺少屏幕录制授权。请在系统设置 → 隐私与安全性中允许运行 budingx 的宿主应用录制屏幕，按系统提示重启后再试',
  BUDINGX_COMPUTER_021: 'macOS 未允许发送输入事件。请检查运行 budingx 的宿主应用的辅助功能授权，授权前请停止输入',
  BUDINGX_COMPUTER_022: '尚未选定可用的已授权窗口。请先列出候选窗口，再用 observe 指定 window',
  BUDINGX_COMPUTER_023: '当前无法在后台启动该应用。请手动打开目标应用及所需窗口，再用 Computer observe 观察，不要反复启动',
  BUDINGX_COMPUTER_024: 'Windows 窗口控件嵌套超过 128 层，敏感内容检查未完成。请列出窗口，选择更具体的已授权窗口，勿重复操作原窗口',
  BUDINGX_COMPUTER_025: 'Windows 窗口控件超过 50000 个，敏感内容检查未完成。请列出窗口，选择更小的已授权窗口，勿重复操作原窗口'
}

export const sheetRecovery = '弹窗操作结果未知。停止输入，不要按回车、点击或重放操作。用 observe 核对一次，若仍停在弹窗，直接报告未确认的步骤。'

const pickerChecks = new Map([
  ['row_select', '文件列表中的原生行选择'],
  ['sheet_discovery', '“前往”弹窗归属'],
  ['sheet_read', '文件面板的辅助功能层级'],
  ['sheet_ambiguous', '唯一的附属弹窗'],
  ['field_discovery', '“前往”弹窗中的路径输入框'],
  ['sheet_focus', '“前往”输入框焦点'],
  ['path_input', '文件路径输入结果'],
  ['path_check', '“前往”输入框中的完整路径'],
  ['path_return', '路径确认键的派发结果'],
  ['sheet_close', '“前往”弹窗是否关闭'],
  ['panel_check', '原文件面板的焦点'],
  ['selection_check', '文件列表中的选中项'],
  ['panel_open', '文件面板的打开操作']
])

export function pickerRecovery(receipt: unknown): string {
  const phase = (receipt as { pickerPhase?: unknown } | undefined)?.pickerPhase
  const check = typeof phase === 'string' && pickerChecks.get(phase)
  if (!check) return sheetRecovery
  return `无法核实${check}。停止输入，不要按回车、点击或重放选择。重新观察或切换窗口无法解除保护，请报告文件选择未确认。`
}

const conversationHints = {
  missing_contact: '缺少 contact。',
  invalid_contact: 'contact 必须是非空的纯文本名称。',
  contact_too_long: 'contact 超过 40 个字符，不能截短姓名。',
  contact_not_named: '无法从当前任务的用户原文核对完整名称，核对原请求中的姓名，不可猜测。',
  conversation_fields: '请移除 app、window 等额外字段。'
} as const

function safeHint(reason?: import('../core/tool-diagnostics.js').DiagnosticReason) {
  if (reason === 'attachment_unverified') return '文件操作未派发。用 Computer status 核对传输状态，避免重复提交。'
  if (reason === 'mac_launch_unconfirmed') return '未取得可操作窗口。用 Computer list_windows 刷新，已有窗口用 observe 指定 window，未出现时用 status 核对状态。'
  if (reason === 'window_check_unavailable') return '窗口存在，暂时无法核验控件。用 Computer list_windows 刷新，优先 observe 观察同应用可见主窗口。'
  if (reason === 'desktop_steps') return '本轮已达 120 步，请报告当前进度和待办，下一轮继续前先重新观察'
  if (reason === 'desktop_time') return '本轮桌面操作已达 15 分钟，请报告当前进度和待办，下一轮继续前先重新观察'
  if (reason === 'no_text_receiver') return '未找到可核验的输入框，文字未输入。请重新观察并定位可编辑控件。'
  if (reason === 'hit_sheet') return '无法确认点击位置属于当前弹窗，未派发。请重新观察并核对弹窗控件，不要重复点击。'
  if (reason === 'sheet_unconfirmed') return sheetRecovery
  if (reason && Object.hasOwn(conversationHints, reason))
    return conversationHints[reason as keyof typeof conversationHints] +
      '先 observe 微信主窗口，再仅传 {"action":"open_conversation","contact":"用户点名的完整名称"}。不要猜测坐标或发送。'
}

export class ComputerError extends Error {
  readonly code: ComputerErrorCode
  engineReceipt?: unknown

  // Only the fixed catalog entry is safe for the turn-level error summary.
  get publicReason(): string {
    return safeHint(this.diagnosticReason) ?? MESSAGES[this.code]
  }

  constructor(code: ComputerErrorCode, detail?: string,
    readonly diagnosticReason?: import('../core/tool-diagnostics.js').DiagnosticReason,
    readonly stepIndex?: number) {
    detail ??= safeHint(diagnosticReason)
    let summary = MESSAGES[code]
    if (code === COMPUTER_ERROR.OPEN_MANUALLY && safeHint(diagnosticReason)) {
      summary = safeHint(diagnosticReason)!
      if (detail === summary) detail = undefined
    }
    if (code === COMPUTER_ERROR.NOT_DISPATCHED) {
      if (diagnosticReason === 'sheet_unconfirmed') summary = '弹窗保护已拦截本次输入'
      if (diagnosticReason === 'invalid_parameters') summary = '参数校验失败，动作未派发'
      if (diagnosticReason === 'unchanged_target') summary = '重复点击已拦截，本次未派发'
      if (diagnosticReason === 'attachment_unverified') summary = '文件操作未派发'
    }
    super(detail ? `${summary}（${detail}）` : summary)
    this.name = 'ComputerError'
    this.code = code
  }
}

export function isComputerError(value: unknown): value is ComputerError {
  return value instanceof ComputerError
}

export function computerErrorCode(value: unknown): ComputerErrorCode | undefined {
  if (value instanceof ComputerError) return value.code
  const code = (value as { code?: unknown } | undefined)?.code
  return typeof code === 'string' && code in MESSAGES ? (code as ComputerErrorCode) : undefined
}
