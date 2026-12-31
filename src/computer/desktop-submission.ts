import type { DesktopGoal } from '../core/desktop-result.js'
import type { DesktopWindow } from './driver.js'
import type { ObservationState } from './observation-state.js'

const commandNames: Record<DesktopGoal, RegExp> = {
  send: /^(?:发送(?:文件|消息)?|发出|send(?: file| message)?)(?:\s*[(（]&?s[)）])?$/i,
  upload: /^(?:上传|upload)$/i,
  save: /^(?:保存|save)$/i,
  publish: /^(?:发布|发表|publish)$/i,
  submit: /^(?:提交|递交|submit)$/i
}

const successNames: Record<DesktopGoal, RegExp> = {
  send: /^(?:发送成功|已发送|(?:message |file )?sent(?: successfully)?)$/i,
  upload: /^(?:上传成功|上传完成|已上传|upload complete|uploaded(?: successfully)?)$/i,
  save: /^(?:保存成功|已保存|saved(?: successfully)?)$/i,
  publish: /^(?:发布成功|已发布|published(?: successfully)?)$/i,
  submit: /^(?:提交成功|已提交|submitted(?: successfully)?)$/i
}

export function isSubmitControl(goal: DesktopGoal, observation: ObservationState, elementId: unknown) {
  if (typeof elementId !== 'string' || observation.incomplete) return false
  const element = observation.element(elementId)
  return element?.controlType === 'Button' && !element.isOffscreen && !element.isPassword &&
    element.isEnabled === true && commandNames[goal].test(element.name?.trim() ?? '')
}

export function submitShortcut(goal: DesktopGoal, keys: unknown) {
  if (!Array.isArray(keys)) return false
  const chord = keys.join('+').toLowerCase()
  return goal === 'save' ? chord === 'ctrl+s' : chord === 'ctrl+enter'
}

export type Submission = {
  goal: DesktopGoal
  window: string
  statusId?: string
  state: 'unknown' | 'attempted' | 'verified' | 'issues'
}

function visibleStatus(observation: ObservationState) {
  if (observation.incomplete) return
  const candidates = [...observation.snapshot().values()].filter(element =>
    element.controlType === 'StatusBar' && element.isOffscreen === false && element.isEnabled === true &&
    !element.isPassword && typeof element.id === 'string' && /^uia:rt:-?\d+(?:--?\d+)+$/.test(element.id))
  return candidates.length === 1 ? candidates[0] : undefined
}

export function reserveSubmission(goal: DesktopGoal, window: string, observation: ObservationState, current: boolean): Submission {
  const status = current ? visibleStatus(observation) : undefined
  const statusId = status && typeof status.name === 'string' && !successNames[goal].test(status.name.trim())
    ? status.id : undefined
  return { goal, window, statusId, state: 'unknown' }
}

export function checkSubmission(submission: Submission, window: string, observation: ObservationState) {
  if (submission.window !== window || (submission.state !== 'attempted' && submission.state !== 'verified')) return
  const status = visibleStatus(observation)
  if (!status?.name) return
  const text = status.name.trim()
  // A failure banner can appear for the first time after clicking Send.
  // A positive status must still be a transition of the original control.
  if (submission.goal === 'send' && /^(?:发送失败|未能发送|发送错误|send failed|failed to send|message failed)/i.test(text))
    submission.state = 'issues'
  else if (status.id === submission.statusId && successNames[submission.goal].test(text))
    submission.state = 'verified'
}

export function submissionWindow(window: DesktopWindow) {
  return JSON.stringify([window.pid, window.processStartedAt, window.path, window.hwnd, window.ownerHwnd,
    window.title, window.desktopLayout, window.bounds.left, window.bounds.top, window.bounds.width, window.bounds.height])
}
