const diagnosticKeys = ['modelRequest', 'provider', 'action', 'argumentFormat', 'argumentFragments', 'argumentBytes',
    'placeholderDropped', 'assembledBytes', 'argumentState', 'parsedFields', 'unknownFieldCount',
    'hookRewritten', 'effectiveFields', 'effectiveState', 'effectiveUnknownCount', 'stage', 'reason',
    'parsedTypes', 'effectiveTypes', 'toolFields', 'toolTypes', 'toolUnknownCount', 'requiredTarget', 'dispatchState', 'consecutiveSameArgs', 'consecutiveSameError', 'activationPhase', 'spaceState', 'engineState', 'engineEvidence', 'engineMechanism', 'engineMode', 'engineRetrySafety', 'engineUnits', 'axTruncation',
    'commandExitCode', 'commandOutcome', 'commandPending', 'commandAutoBackgrounded', 'downloadState', 'downloadSource', 'downloadBytes', 'downloadCode',
    'clickLocateMs', 'clickActivateMs', 'clickGuardMs', 'clickDispatchMs', 'clickVerifyMs', 'clickCleanupMs', 'mouseMoveMs', 'mouseDownMs', 'mouseUpMs', 'clickRecheckMs', 'downloadWatch',
    'viewportWidth', 'viewportHeight', 'viewportScale', 'downloadBegin', 'frameMatched', 'originMatched', 'beginMs',
    'firstByteMs', 'downloadMs', 'validationMs', 'publishMs', 'downloadPhase', 'downloadPublished', 'downloadKey',
    'conversationState', 'conversationReason', 'conversationDispatched', 'conversationVerified',
    'verification', 'businessFailure', 'desktopPlatform', 'windowRole', 'focusSource', 'focusedSearch', 'filePicker',
    'windowTransition', 'foreground', 'mainWindow', 'preferredWindow', 'onScreen', 'activationGuardMs', 'activationEngineMs', 'activationCheckMs',
    'recipientCheckMs', 'attachmentDispatchMs', 'attachmentStage', 'filePickerState', 'fileResolveState', 'fileSelectionState', 'transferStage', 'attachmentFileReady', 'pickerAction', 'attachmentBlockedReason',
    'breakerCode', 'errorSummary', 'computerOffered', 'openConversationOffered', 'retryCount', 'retryDelayMs', 'retryClass', 'retryLimit', 'providerDurationMs',
    'toolFragments', 'assembledCalls', 'invalidArgumentCount', 'incompleteCallCount', 'agentScope', 'parentSessionId', 'source',
    'desktopExecutionOutcome', 'desktopModelOutcome', 'desktopStopSource', 'inputCheck', 'visionMode',
    'desktopToolErrors', 'desktopToolCalls', 'desktopInterruptions', 'desktopReceiptUnknown', 'desktopReceiptUnconfirmed',
    'desktopReceiptObserved', 'desktopReceiptSent', 'desktopReceiptNotDispatched', 'originalErrorCode', 'engineCalled', 'desktopReceipt', 'desktopRecovery', 'outcome']

export function codeOf(value) {
  return typeof value === 'string' && /^(?:BUDINGX_[A-Z_]+_[0-9]{3}|BROWSER_[A-Z_]+|COMMAND_EXIT_FAILED)$/.test(value)
    ? value : undefined
}

// The compatible receiver stores OTLP attributes, including numbers and booleans,
// as strings. Accept older captures without ever copying the whole attributes bag.
const metrics = [
  'modelPrepareMs', 'firstDeltaMs', 'afterFirstDeltaMs', 'firstToolMs', 'thinkingBytes',
  'systemBytes', 'projectBytes', 'historyBytes', 'toolResultBytes', 'imageCount', 'imageUrlBytes',
  'toolCount', 'toolSpecBytes', 'desktopToolBytes', 'wireBytes', 'httpAttempts', 'responseHeadersMs',
  'windowListMs', 'windowResolveMs', 'appLookupMs', 'appInventoryMs', 'appApprovalMs', 'appLaunchMs', 'appWindowWaitMs', 'inputVerifyMs',
  'desktopRepeatClicks', 'desktopUnchangedClicks', 'desktopReusedImages', 'desktopBlockedClicks', 'desktopReviewCount'
]
const categories = {
  desktopResult: ['ended','issues','unverified','selected','prepared','attempted','unknown','sent','verified'],
  desktopReadbackFailure: ['target_changed','observation_required','incomplete_observation','readback_failed','target_denied','capture_failed'],
  desktopRecoveryAdvice: ['check_frame','correct_input','observe_target'],
  desktopVisibleMatch: ['unique','ambiguous'],
  prefixChange: ['none','system','tools','model','effort','compacted'],
  firstDeltaKind: ['thinking','text','tool'],
  wireEffort: ['omitted','low','medium','high'],
  desktopFrameChange: ['unchanged','changed','blocked']
}
const flags = ['desktopFrameReused', 'desktopRunOffered', 'desktopBatchOffered', 'desktopClickTypeOffered', 'desktopObservationReady']
export const metricKeys = [...metrics, ...Object.keys(categories), ...flags]

export function metadataOf(row) {
  const output = {}
  const read = key => row.metadata?.[key] ?? row.attributes?.['langfuse.observation.metadata.' + key]
  for (const key of metrics) {
    const raw = read(key)
    const value = typeof raw === 'string' && /^\d{1,16}$/.test(raw) ? Number(raw) : raw
    if (Number.isSafeInteger(value) && value >= 0) output[key] = value
  }
  for (const [key, allowed] of Object.entries(categories)) {
    const value = read(key)
    if (allowed.includes(value)) output[key] = value
  }
  for (const key of flags) {
    const value = read(key)
    if ([true,false,'true','false'].includes(value)) output[key] = value === true || value === 'true'
  }
  for (const key of diagnosticKeys) {
    const value = read(key)
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) output[key] = value
    else if (typeof value === 'string' && value.length <= 1024) {
      if (value === 'true' || value === 'false') output[key] = value === 'true'
      else if (/^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) &&
          !['downloadKey','parentSessionId'].includes(key)) output[key] = Number(value)
      else output[key] = value
    }
  }
  return output
}

export function projectEfficiency(row, data) {
  const read = key => row.metadata?.[key] ?? row.attributes?.['langfuse.observation.metadata.' + key]
  const fields = read('desktopEfficiencyFields') ?? read('parsedFields')
  if (typeof fields === 'string' && fields.length <= 1024) {
    const names = fields.split(',')
    const safe = ['observeAfter', 'showDiff', 'steps'].filter(name => names.includes(name))
    if (safe.length) data.desktopEfficiencyFields = safe.join(',')
  }
  const mode = read('desktopEfficiencyMode')
  const outcome = read('desktopEfficiencyOutcome')
  const kinds = read('desktopStepKinds')
  if (typeof kinds === 'string' && kinds.length <= 400 && kinds.split(',').length <= 20 &&
      kinds.split(',').every(kind => /^(click|double_click|invoke|set_value|type_text|keypress|scroll|snapshot|screenshot|accessibility_tree|find|ocr|focus|other)$/.test(kind)))
    data.desktopStepKinds = kinds
  const stopped = read('desktopStoppedReason')
  if (typeof stopped === 'string' && /^(requires_foreground|requires_single_action|stale_target|stale_element|focus_unconfirmed|target_changed|unknown|unconfirmed|readback_failed|incomplete_observation|observation_required|step_failed|BUDINGX_COMPUTER_\d{3})$/.test(stopped))
    data.desktopStoppedReason = stopped
  const index = read('desktopStoppedIndex')
  if ((typeof index === 'string' || typeof index === 'number') && /^(?:[0-9]|1[0-9])$/.test(String(index)))
    data.desktopStoppedIndex = Number(index)
  const readback = read('desktopReadbackMode')
  if (['compact','full','screenshot'].includes(readback)) data.desktopReadbackMode = readback
  if (['run', 'auto_readback', 'explicit_readback', 'batch', 'find'].includes(mode)) data.desktopEfficiencyMode = mode
  if (['completed', 'stopped', 'failed'].includes(outcome)) data.desktopEfficiencyOutcome = outcome
  for (const key of ['desktopEfficiencySteps', 'desktopEfficiencyReadbacks']) {
    const raw = read(key)
    const count = typeof raw === 'string' && /^\d{1,16}$/.test(raw) ? Number(raw) : raw
    if (Number.isSafeInteger(count) && count >= 0) data[key] = count
  }
}

export function usageOf(row) {
  let details = row.usageDetails ?? row.attributes?.['langfuse.observation.usage_details'] ??
    row.metadata?.['attributes.langfuse.observation.usage_details']
  if (typeof details === 'string') {
    try { details = JSON.parse(details) } catch { return undefined }
  }
  const entries = ['input','output','total','uncached_input','cache_read','cache_write']
    .filter(key => Number.isSafeInteger(details?.[key]) && details[key] >= 0)
    .map(key => [key,details[key]])
  return entries.length ? Object.fromEntries(entries) : undefined
}

export function millis(value) {
  if (typeof value === 'string' && /^\d{16,20}$/.test(value)) return Number(BigInt(value) / 1000000n)
  return typeof value === 'number' ? value : Date.parse(value)
}
