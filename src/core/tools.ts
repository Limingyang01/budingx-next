// Tool and approval ports owned by Core (SP002 design §3.3, SP003 §4.1 v2).

import type { ChangeRecordSummary, SessionEvent } from './events.js'
import type { CommandResult } from './exec.js'
import type { PermissionMode, ToolCapability } from './permissions.js'
import type { DesktopGoal, DesktopProgress } from './desktop-result.js'

export function sliceToolOutput(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  return text.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '')
}

export type ToolImage = { mediaType: 'image/png' | 'image/jpeg'; data: string; width: number; height: number; caption?: string }
export type ToolResult = string | { text: string; images?: readonly ToolImage[] }
type ToolOwner = { sessionId: string; permissionMode?: PermissionMode; browserTask?: boolean }

export type AttachmentTarget = {
  app: string; pid: number; processStartedAt: string; hwnd: string; ownerHwnd?: string | null; title: string
  mainWindow?: boolean
  preferredWindow?: boolean
  onScreen?: boolean
  windowRole?: 'window' | 'sheet' | 'dialog'
  filePicker?: boolean
  focusedSearch?: boolean
  focusSource?: 'axWindow' | 'axElement'
  foreground?: boolean
}

export type FileDirectory = 'desktop' | 'documents' | 'downloads' | 'workspace'
export type TransferDiagnostics = {
  attachmentStage: string
  attachmentFileReady?: boolean
  attachmentBlockedReason?: string
  filePickerState?: 'none' | 'open' | 'sheet'
  fileResolveState?: 'resolved' | 'ambiguous' | 'missing' | 'changed'
  fileSelectionState?: 'selected' | 'mismatch' | 'unconfirmed'
  transferStage?: 'resolve' | 'open_entry' | 'picker' | 'selected' | 'verify' | 'send' | 'unknown'
}

export type ComputerMode = 'normal' | 'auto' | 'dry-run'

export type DesktopEfficiencyResult = {
  mode: 'run' | 'auto_readback' | 'explicit_readback' | 'batch' | 'find'
  steps: number
  readbacks: number
  outcome: 'completed' | 'stopped' | 'failed'
  stoppedReason?: string
  stoppedIndex?: number
  readbackMode?: 'compact' | 'full' | 'screenshot'
  automaticReadback?: boolean
  readbackFailure?: 'target_changed' | 'observation_required' | 'incomplete_observation' | 'readback_failed' | 'target_denied' | 'capture_failed'
}

export type ToolContext = {
  desktopGoal?: DesktopGoal
  desktopProgress?(state: DesktopProgress): void
  desktopVisibleMatch?(result: 'unique' | 'ambiguous'): void
  computerMode?: ComputerMode
  desktopEfficiency?: boolean
  desktopCommand?: boolean
  desktopEfficiencyResult?(result: DesktopEfficiencyResult): void
  desktopVisual?(result: { state: 'changed' | 'unchanged' | 'blocked'; repeats: number }): void
  downloadReceipt?(receipt: {
    source: 'blob' | 'http' | 'direct' | 'unknown' | 'desktop'
    state: 'completed' | 'failed' | 'cancelled' | 'timeout' | 'pending' | 'armed' | 'triggered' | 'waiting' | 'dispatched' | 'downloading' | 'validating' | 'publishing' | 'unconfirmed'
    metrics?: object
    persistent?: boolean
    phase?: string
    id?: string
    code?: string
    artifact?: { bytes: number; path?: string; sha256?: string }
  }): void
  conversationResult?(state: string, dispatched: boolean, verified: boolean, reason?: string): void
  desktopWindow?(target: AttachmentTarget): void
  attachmentNotDispatched?(): void
  attachmentSelected?(state?: 'selected' | 'mismatch'): void
  attachmentDiagnostics?(): TransferDiagnostics
  prepareAttachment?(fileName: string, recipient: string | undefined, target: AttachmentTarget, stem?: string,
    directory?: FileDirectory): Promise<{ path: string; bytes: number; sha256: string }>
  observeAttachment?(target: AttachmentTarget, visual: boolean): void | string
  verifyAttachment?(action: string, input: unknown, target: AttachmentTarget, confirmation?: unknown, verifyRecipient?: (contact: string) => Promise<boolean>): Promise<void | { attachmentNavigation: boolean; selectionPath?: string; bytes?: number; openEntry?: boolean }>
  commandReceipt?(result: CommandResult): void
  /** Trusted host scope for an explicit /browser task, never read from model arguments. */
  browserTask?: boolean
  /** An explicit false prevents opening a desktop capture for a text-only model. */
  vision?: boolean
  desktopToolsReady?(tools: readonly ToolHandler[]): void
  desktopStage?(stage: 'window_check' | 'validation' | 'protection' | 'engine' | 'postcheck' | 'activation'): void
  /** An authorized observation was validated, not just requested. */
  desktopObserved?(): void
  desktopObservationState?(state: 'ready' | 'incomplete' | 'invalid'): void
  /** One validated read-only frame after an uncertain action. Never replay the action. */
  desktopRecoveryFrame?(image: ToolImage): boolean
  desktopRecovery?(kind: 'fresh_frame' | 'frame_verified' | 'frame_changed' | 'ocr_default_language' | 'find_without_screenshot' |
    'main_window_selected' | 'foreground_protection_check'): void
  /** Project only allowlisted field names and types at the receiving handler. */
  traceToolInput?(name: string, input: unknown): void
  desktopCheck?(phase: 'submitted' | 'receipt' | 'local-match' | 'no-evidence' | 'no-vision' | 'recheck'): void
  /** Metadata-only desktop action receipt; never includes input text or screen content. */
  desktopEvidence?(result: unknown): void
  desktopReceipt?(receipt: { status: 'observed' | 'sent' | 'unconfirmed' | 'not_dispatched' | 'unknown'; windowChanged?: boolean }): void
  desktopTiming?(phase: 'activationGuard' | 'activationJournal' | 'activationEngine' | 'activationCheck' |
    'snapshotEngine' | 'recipientCheck' | 'attachmentDispatch' | 'windowList' | 'windowResolve' | 'appLookup' |
    'appInventory' | 'appApproval' | 'appLaunch' | 'appWindowWait' | 'inputVerify', ms: number): void
  /** Current user instruction, excluding model-generated content and tool results. */
  userRequest?: string
  /** Offered only to the main session's proposal tool. No write occurs here. */
  proposeMemory?(input: unknown): boolean
  sessionId?: string
  permissionMode?: PermissionMode
  /** Set only for an explicit approval of this call via the user gateway. */
  userApproved?: boolean
  signal: AbortSignal
  onUpdate?(text: string): void
  /**
   * Lets file tools report the changes they wrote so the Session can
   * emit change_set events (SP003 §4.2). Optional for older hosts.
   */
  changes?(records: ChangeRecordSummary[]): void
  /** Id of the running turn, for per-turn change grouping (SP003 T18). */
  turnId?: string
  /** Id of the model tool call this execution belongs to (SP004 T5). */
  callId?: string
  /** Lets adapters publish out-of-band events such as command_started (SP004 T5). */
  emit?(event: SessionEvent): void
  /**
   * Lets command adapters report a finished CommandResult so the host can
   * record evidence for coding-task completion claims (SP004 T13, CT-07).
   */
  onCommandResult?(command: string, result: CommandResult): void
  /**
   * 工具允许执行（权限档位或审批放行）；明确用户确认见 userApproved。
   * 用于「删除等不可逆操作必须由宿主授权、模型参数无授权效力」的场景。
   */
  approved?: boolean
  allowedToolNames?: readonly string[]
  activateSkill?(skill: { name: string; body: string; allowedTools?: readonly string[] }): void
}

export type PreparedTool = {
  preview: readonly string[]
  /** A host surface can finish pausing before the user sees the approval prompt. */
  beforeApproval?: Promise<void>
  execute(context: ToolContext): Promise<ToolResult>
}

export type ToolHandler = {
  name: string
  parameters?: Record<string, unknown>
  /** An optional host routing constraint evaluated against actual user requests. */
  availableForRequest?(userRequest: string): boolean
  /** Short static description used for the provider tool specification. */
  summary?: string
  /**
   * SP011：协调器工具（Team/TeamTask/TeamMessage）。只对主会话与宿主显式
   * 装配的成员工具表可见，通用 Agent 子代理不得通过继承获得。
   */
  coordinatorOnly?: boolean
  /** Desktop handler: redact tool payloads and track execution receipts. */
  desktopTool?: boolean
  /** Fixed action names that may be traced without recording tool input. */
  traceActions?: readonly string[]
  describe(input: unknown): string
  /** A public projection for history, hooks, previews and traces. */
  redactInput?(input: unknown): unknown
  /** Reject an unavailable operation before hooks, policy or approval. */
  preflight?(input: unknown, owner: ToolOwner): string | undefined
  requiresApproval?(input: unknown): boolean
  /**
   * 不可逆操作（如删除 worktree）的硬性审批钩子：即使当前档位是「完全权限」、
   * 或已有会话记忆允许，也必须经过宿主审批通道（SP004 T25，设计 §7.3）。
   */
  mandatoryApproval?(input: unknown, owner: ToolOwner): boolean
  /**
   * Classification used by the permission policy: read tools never write,
   * write tools mutate the workspace. Defaults to 'read' when absent so
   * SP002 tools keep working.
   */
  capability?(input: unknown): ToolCapability
  /** Target of the call, resolved enough for policy decisions. */
  target?(input: unknown): { path?: string; kind: 'file' | 'directory' | 'search' | 'none' | 'plan-draft' }
  /**
   * SP007 SA-05: consecutive calls of handlers marked concurrencySafe may
   * run in parallel inside one dispatch group (Agent tool). Everything
   * else keeps the sequential order.
   */
  concurrencySafe?: boolean
  prepareApproval?(input: unknown, owner?: ToolOwner): PreparedTool
  execute(input: unknown, context: ToolContext): Promise<ToolResult>
}

export type ApprovalRequest = {
  requestId: string
  turnId: string
  callId: string
  name: string
  summary: string
  preview?: readonly string[]
  /** 计划模式待批时携带计划标识与版本（SP004 设计 §6.3）。 */
  planId?: string
  planVersion?: number
}

export type ApprovalDecision = {
  /**
   * allow_session remembers the target for the rest of the session
   * (SP003 AC PC-06). Unknown outcomes are treated as deny.
   */
  outcome: 'allow' | 'allow_session' | 'deny' | 'cancelled'
  via: 'user' | 'policy'
  remember?: { tool: string; path?: string }
  /**
   * Optional user feedback captured on reject (SP003 T18c, aligned with
   * the reference's "tell the agent what to do differently" path). When
   * present it is appended to the tool result so the model can act on it.
   */
  feedback?: string
  /**
   * 计划批准时宿主可携带用户编辑后的正文；指纹按编辑后正文重算
   * （SP004 设计 §6.2/§6.3）。
   */
  editedText?: string
}

export interface ApprovalGateway {
  cancelAll?(): void
  request(request: ApprovalRequest): Promise<ApprovalDecision>
}
