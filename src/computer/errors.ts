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
  NOT_DISPATCHED: 'BUDINGX_COMPUTER_015'
} as const

export type ComputerErrorCode = (typeof COMPUTER_ERROR)[keyof typeof COMPUTER_ERROR]

const MESSAGES: Record<ComputerErrorCode, string> = {
  BUDINGX_COMPUTER_001: '当前平台或系统缺少 Computer Use 所需能力（仅支持 Windows 10/11）',
  BUDINGX_COMPUTER_002: 'Computer Use 需要“完全权限”档位；请先切换权限模式',
  BUDINGX_COMPUTER_003: '该应用尚未授权；请先允许该应用',
  BUDINGX_COMPUTER_004: '该目标被禁止操作（终端、本产品自身、UAC 或凭据界面）',
  BUDINGX_COMPUTER_005: '界面元素已失效；请重新截图/快照后再操作',
  BUDINGX_COMPUTER_006: '前台窗口或焦点已变化；动作已中止',
  BUDINGX_COMPUTER_007: '动作超时；未重试破坏性动作',
  BUDINGX_COMPUTER_008: '截图失败；请检查显示器/会话状态',
  BUDINGX_COMPUTER_009: '桌面控制辅助进程已崩溃，重启失败',
  BUDINGX_COMPUTER_010: '任务已停止或用户已接管',
  BUDINGX_COMPUTER_011: '该动作影响较大，需要二次确认',
  BUDINGX_COMPUTER_012: '超过本轮动作或输出限额',
  BUDINGX_COMPUTER_013: '桌面正被另一个会话占用',
  BUDINGX_COMPUTER_014: '无法确认桌面操作结果；请先观察目标界面，不要盲目重复操作',
  BUDINGX_COMPUTER_015: '桌面动作未派发，请核对工具参数和目标窗口'
}

export class ComputerError extends Error {
  readonly code: ComputerErrorCode

  constructor(code: ComputerErrorCode, detail?: string) {
    super(detail ? `${MESSAGES[code]}（${detail}）` : MESSAGES[code])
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
