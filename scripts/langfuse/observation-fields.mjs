const diagnosticKeys = ['modelRequest', 'provider', 'action', 'argumentFormat', 'argumentFragments', 'argumentBytes',
    'placeholderDropped', 'assembledBytes', 'argumentState', 'parsedFields', 'unknownFieldCount',
    'hookRewritten', 'effectiveFields', 'effectiveState', 'effectiveUnknownCount', 'stage', 'reason',
    'parsedTypes', 'effectiveTypes', 'toolFields', 'toolTypes', 'toolUnknownCount', 'requiredTarget', 'dispatchState', 'consecutiveSameArgs', 'consecutiveSameError', 'activationPhase', 'spaceState', 'engineState', 'engineEvidence', 'engineMechanism', 'engineMode', 'engineRetrySafety', 'engineUnits', 'axTruncation',
    'commandExitCode', 'commandOutcome', 'commandPending', 'downloadState', 'downloadSource', 'downloadBytes', 'downloadCode',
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
    'desktopToolErrors', 'desktopToolCalls', 'desktopReceiptUnknown', 'desktopReceiptUnconfirmed',
    'desktopReceiptObserved', 'desktopReceiptSent', 'desktopReceiptNotDispatched', 'originalErrorCode', 'engineCalled', 'desktopReceipt', 'desktopRecovery', 'outcome']

export function codeOf(value) {
  return typeof value === 'string' && /^(?:BUDINGX_[A-Z_]+_[0-9]{3}|BROWSER_[A-Z_]+|COMMAND_EXIT_FAILED)$/.test(value)
    ? value : undefined
}

// The compatible receiver stores OTLP attributes, including numbers and booleans,
// as strings. Accept older captures without ever copying the whole attributes bag.
export function metadataOf(row) {
  const output = {}
  for (const key of diagnosticKeys) {
    const value = row.metadata?.[key] ?? row.attributes?.['langfuse.observation.metadata.' + key]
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

export function usageOf(row) {
  let details = row.usageDetails ?? row.attributes?.['langfuse.observation.usage_details']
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
