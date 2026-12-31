import type { TraceAttributes } from './observability.js'
import type { ChatRequest, ToolCall } from './provider.js'
import type { DesktopEfficiencyResult } from './tools.js'

// OTLP attributes are exported even when content capture is off. No arbitrary
// keys, argument values, error messages or window identifiers may cross here.
const known = new Set([
  'action', 'window', 'app', 'query', 'elementId', 'value', 'text', 'keys', 'thenKeys', 'button',
  'observeAfter', 'showDiff', 'steps',
  'language', 'region', 'maxWidth', 'maxResults', 'maxBytes', 'controlType', 'ocrFallback', 'resolveControl',
  'x', 'y', 'coordinateSpace', 'deltaX', 'deltaY', 'path', 'condition', 'timeoutMs', 'appear',
  'includeScreenshot', 'dispatch', 'method', 'modifiers', 'windowTitle', 'nativeWindowHandle',
  'processId', 'scope', 'browserTab', 'redactedFields', 'id', 'element_id', 'loc', 'arguments',
  'contact', 'attachmentConfirmation', 'expectDownload', 'downloadId', 'mode', 'verify', 'useSession',
  'ref', 'selector', 'url', 'sessionId', 'pageId', 'key', 'submit', 'clear', 'for', 'wait', 'headless'
])

const reasons = [
  'program_key', 'program_sequence', 'program_target', 'program_input', 'program_tool', 'program_shape',
  'unchanged_target', 'host_input_denied', 'target_access_unconfirmed', 'point_covered', 'submission_locked',
  'background_not_editable', 'background_changed', 'background_refused', 'target_denied',
  'history_metadata_only', 'invalid_read_option', 'ocr_language', 'ocr_unavailable', 'ocr_capture', 'ocr_failed',
  'missing_target', 'missing_query', 'missing_element', 'missing_text', 'missing_value', 'invalid_keys',
  'unsupported_modifiers', 'invalid_action', 'invalid_parameters', 'reserved_field', 'invalid_coordinates',
  'protected_title', 'password_control', 'scope_denied', 'not_foreground', 'window_changed', 'no_text_receiver',
  'missing_contact', 'invalid_contact', 'contact_too_long', 'contact_not_named', 'conversation_fields',
  'transfer_not_named', 'attachment_unavailable', 'attachment_unverified', 'native_refused', 'overlay_not_ready',
  'sheet_unconfirmed', 'window_check_unavailable', 'mac_launch_unconfirmed', 'desktop_steps', 'desktop_time',
  'hit_window', 'hit_owner', 'hit_bounds', 'hit_outside', 'hit_missing', 'hit_stop', 'hit_sheet',
  'missing_window', 'invalid_window', 'engine_refused', 'app_unavailable', 'app_ambiguous'
] as const
export type DiagnosticReason = typeof reasons[number]

const programTools = new Set(['click', 'double_click', 'invoke', 'set_value', 'type_text', 'keypress', 'scroll',
  'snapshot', 'screenshot', 'accessibility_tree', 'find', 'ocr', 'focus'])
const stopReasons = new Set(['requires_foreground', 'requires_single_action', 'stale_target', 'stale_element',
  'focus_unconfirmed', 'target_changed', 'unknown', 'unconfirmed', 'readback_failed', 'incomplete_observation',
  'observation_required', 'step_failed'])

function stepKinds(call: ToolCall, input: unknown): TraceAttributes {
  if (call.name !== 'Computer' || !input || typeof input !== 'object') return {}
  const action = Object.getOwnPropertyDescriptor(input, 'action')?.value
  const steps = Object.getOwnPropertyDescriptor(input, 'steps')?.value
  if ((action !== 'run' && action !== 'batch') || !Array.isArray(steps) || !steps.length || steps.length > 20) return {}
  const names = steps.map(step => {
    const tool = step && Object.getOwnPropertyDescriptor(step, 'tool')?.value
    const kind = typeof tool === 'string' && tool.startsWith('computer_') ? tool.slice(9) : ''
    return programTools.has(kind) ? kind : 'other'
  })
  return { desktopStepKinds: names.join(',') }
}

function stoppedIndex(index: unknown): TraceAttributes {
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < 20
    ? { desktopStoppedIndex: index } : {}
}

export function failureMetadata(error: unknown, code: string): TraceAttributes {
  const reason = error instanceof Error && 'diagnosticReason' in error
    ? reasons.find(item => item === error.diagnosticReason) : undefined
  const required: Partial<Record<DiagnosticReason, string>> = {
    missing_contact: 'contact', conversation_fields: 'action,contact',
    missing_target: 'elementId|x+y', missing_query: 'query', missing_element: 'elementId',
    missing_text: 'text', missing_value: 'value', invalid_keys: 'keys', invalid_window: 'window'
  }
  return { originalErrorCode: code, reason: reason ?? code,
    ...(reason && error instanceof Error && 'stepIndex' in error ? stoppedIndex(error.stepIndex) : {}),
    ...(reason && required[reason] ? { requiredTarget: required[reason] } : {}) }
}

const macFields = new Set(['fileName', 'directory', 'maxDepth', 'maxNodes', 'intervalMs', 'milliseconds'])

export function fieldShape(input: unknown, mac = false) {
  const object = input !== null && typeof input === 'object' && !Array.isArray(input)
  const keys = object ? Object.keys(input) : []
  const fields = keys.filter(key => known.has(key) || (mac && macFields.has(key))).sort()
  const types = fields.map(key => {
    const value = Object.getOwnPropertyDescriptor(input, key)?.value
    const type = value === null ? 'null' : Array.isArray(value) ? (value.length ? 'array' : 'empty_array')
      : typeof value === 'string' && !value.trim() ? 'blank' : typeof value
    return key + ':' + type
  })
  return {
    fields: fields.join(',') || 'none',
    types: types.join(',') || 'none',
    unknown: keys.length - fields.length,
    state: !object ? 'non_object' : keys.length ? 'object' : 'empty_object'
  }
}

export function argumentMetadata(call: ToolCall, input: unknown, invalid = false, mac = false): TraceAttributes {
  const stats = call.diagnostics
  const parsed = fieldShape(input, mac)
  const state = invalid ? 'invalid_json' : call.arguments ? parsed.state :
    stats?.argumentFormat === 'empty_object' ? 'empty_object' :
    stats?.argumentFormat === 'null' ? 'null' : stats?.argumentFragments ? 'empty_string' : 'omitted'
  return {
    ...stats,
    ...stepKinds(call, input),
    assembledBytes: Buffer.byteLength(call.arguments),
    argumentState: state,
    parsedFields: parsed.fields,
    parsedTypes: parsed.types,
    unknownFieldCount: parsed.unknown,
    effectiveFields: parsed.fields,
    effectiveTypes: parsed.types,
    hookRewritten: false
  }
}

export function metadata(values: TraceAttributes): TraceAttributes {
  return Object.fromEntries(Object.entries(values).map(([key, value]) =>
    ['langfuse.observation.metadata.' + key, value]))
}

export function requestMetrics(request: ChatRequest, projectContext?: string): TraceAttributes {
  let systemBytes = 0
  let projectBytes = 0
  let historyBytes = 0
  let toolResultBytes = 0
  let imageCount = 0
  let imageUrlBytes = 0
  for (const message of request.messages) {
    if (message.role === 'system') {
      systemBytes += Buffer.byteLength(message.content)
      if (message.content === projectContext) projectBytes = Buffer.byteLength(message.content)
    } else if (message.role === 'tool') toolResultBytes += Buffer.byteLength(message.content)
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === 'text') historyBytes += Buffer.byteLength(part.text)
        else {
          imageCount++
          imageUrlBytes += Buffer.byteLength(part.image_url.url)
        }
      }
    } else {
      historyBytes += Buffer.byteLength(message.content ?? '')
      if (message.role === 'assistant') {
        historyBytes += Buffer.byteLength(message.reasoning_content ?? '')
        for (const call of message.tool_calls ?? []) historyBytes += Buffer.byteLength(call.function.arguments)
      }
    }
  }
  let toolSpecBytes = 0
  let desktopToolBytes = 0
  for (const tool of request.tools ?? []) {
    const size = Buffer.byteLength(JSON.stringify(tool))
    toolSpecBytes += size
    if (tool.name === 'Computer' || tool.name.startsWith('computer_')) desktopToolBytes += size
  }
  return { systemBytes, projectBytes, historyBytes, toolResultBytes, imageCount, imageUrlBytes,
    toolCount: request.tools?.length ?? 0, toolSpecBytes, desktopToolBytes }
}

export function transportMetrics(source: ChatRequest['diagnostics']): TraceAttributes {
  const output: TraceAttributes = {}
  if (!source) return output
  for (const key of ['httpAttempts', 'responseHeadersMs', 'wireBytes'] as const) {
    const value = source[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) output[key] = value
  }
  if (source.wireEffort && ['low','medium','high','omitted'].includes(source.wireEffort)) output.wireEffort = source.wireEffort
  return output
}

export function desktopEfficiencyMetadata(result: DesktopEfficiencyResult): TraceAttributes {
  if (!result || !['run', 'auto_readback', 'explicit_readback', 'batch', 'find'].includes(result.mode) ||
      !['completed', 'stopped', 'failed'].includes(result.outcome) ||
      !Number.isSafeInteger(result.steps) || result.steps < 0 ||
      !Number.isSafeInteger(result.readbacks) || result.readbacks < 0) return {}
  return {
    ...(result.readbackMode && ['compact', 'full', 'screenshot'].includes(result.readbackMode)
      ? { desktopReadbackMode: result.readbackMode } : {}),
    ...(result.outcome === 'stopped' ? stoppedIndex(result.stoppedIndex) : {}),
    ...(result.readbackFailure && ['target_changed','observation_required','incomplete_observation','readback_failed',
      'target_denied','capture_failed'].includes(result.readbackFailure) ? { desktopReadbackFailure: result.readbackFailure } : {}),
    ...(result.outcome === 'stopped' && typeof result.stoppedReason === 'string' &&
      (stopReasons.has(result.stoppedReason) || /^BUDINGX_COMPUTER_\d{3}$/.test(result.stoppedReason))
      ? { desktopStoppedReason: result.stoppedReason } : {}),
    desktopEfficiencyMode: result.mode,
    desktopEfficiencySteps: result.steps,
    desktopEfficiencyReadbacks: result.readbacks,
    desktopEfficiencyOutcome: result.outcome
  }
}

export function browserMetrics(input: unknown): TraceAttributes {
  const result: TraceAttributes = {}
  if (!input || typeof input !== 'object') return result
  for (const key of ['clickLocateMs', 'clickActivateMs', 'clickGuardMs', 'clickDispatchMs', 'clickVerifyMs',
    'clickCleanupMs', 'mouseMoveMs', 'mouseDownMs', 'mouseUpMs', 'clickRecheckMs', 'downloadWatch', 'beginMs', 'firstByteMs', 'downloadMs', 'validationMs', 'publishMs', 'viewportWidth',
    'viewportHeight', 'viewportScale', 'downloadBegin', 'originMatched', 'frameMatched']) {
    const value = Object.getOwnPropertyDescriptor(input, key)?.value
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value) && value >= 0))
      result[key] = value
  }
  return result
}

// Project only engine enums. Never export native error descriptions or labels.
export function engineMetadata(value: unknown): TraceAttributes {
  const data = value as {pickerAction?: unknown;receipt?: Record<string, unknown>; truncation?: Record<string, unknown>}
  const output: TraceAttributes = {}
  if (typeof data?.pickerAction === 'string' && ['file_url','go_to_folder','sequence','other_key','native_selection'].includes(data.pickerAction))
    output.pickerAction = data.pickerAction
  const receipt = data?.receipt
  const pick = (field: string, key: string, allowed: string[]) => {
    const v = receipt?.[field]
    if (typeof v === 'string' && allowed.includes(v)) output[key] = v
  }
  pick('pickerPhase','pickerAction',['row_select','sheet_discovery','sheet_read','sheet_ambiguous','field_discovery',
    'sheet_focus','path_input','path_check','path_return',
    'sheet_close','panel_check','selection_check','panel_open'])
  pick('activationPhase','activationPhase',['app','space','window','readback'])
  pick('spaceState','spaceState',['not_requested','already_active','unavailable','switch_requested','verified','unconfirmed'])
  pick('state','engineState',['confirmed_change','confirmed_no_change','partial','dispatched_unverified','suspected_noop','refused','indeterminate'])
  pick('evidence','engineEvidence',['verified_change','verified_no_change','primary_change_verified_cleanup_failed',
    'delivery_accepted','operation_still_running','observed_no_change','request_refused','response_lost','completion_unknown'])
  pick('mechanism','engineMechanism',['composite','accessibility_action','accessibility_value','process_targeted_events',
    'window_targeted_events','global_events','clipboard_transaction','native_framework','browser_protocol','capture_pipeline'])
  pick('mode','engineMode',['background','foreground'])
  pick('retrySafety','engineRetrySafety',['safe','unsafe','not_applicable'])
  if (typeof receipt?.units === 'number' && Number.isSafeInteger(receipt.units) && receipt.units > 0)
    output.engineUnits = receipt.units
  const reasons = ['depth','elements','children','deadline','incompleteAX'].filter(k=>data?.truncation?.[k]===true)
  if (reasons.length) output.axTruncation = reasons.join('_')
  return output
}
