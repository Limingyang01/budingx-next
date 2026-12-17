import { COMPUTER_ERROR, ComputerError } from './errors.js'

const actions = new Set([
  'status', 'windows', 'displays', 'snapshot', 'screenshot', 'click', 'type', 'key', 'scroll',
  'drag', 'activate', 'launch', 'assert', 'stop'
])
const fields = new Set([
  'action', 'window', 'target', 'label', 'generation', 'frame', 'x', 'y', 'button', 'count', 'text',
  'keys', 'direction', 'amount', 'from', 'to', 'app', 'maxNodes', 'value_equals', 'text_contains', 'label_exists', 'window_title'
])
export type Input = Record<string, unknown> & { action: string }

export function parseComputerInput(raw: unknown): Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
  const source = raw as Input
  const input = source.action === 'list_windows' ? { ...source, action: 'windows' } : source
  if (!actions.has(input.action) || Object.keys(input).some(key => !fields.has(key)))
    throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
  return input
}

export function cleanDisplayText(text: string, max = 160): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, max)
}

export const computerParameters = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: [...actions, 'list_windows'] },
    window: { type: 'string', description: '候选窗口标识' },
    target: { type: 'string', description: 'Copy target from the latest returned element. It includes its snapshot generation. For click/type/scroll use target instead of label plus generation.' },
    label: { type: 'string', description: 'Label from the latest snapshot; optional for typing into its uniquely focused editor' },
    generation: { type: 'integer', description: 'Numeric generation of the latest snapshot; required for a label or focused typing' },
    frame: { type: 'string', description: 'Frame from screenshot, required for image coordinates' },
    x: { type: 'integer' },
    y: { type: 'integer' },
    button: { type: 'string', enum: ['left', 'right'] },
    count: { type: 'integer', enum: [1, 2] },
    text: { type: 'string', maxLength: 2000, description: 'Required for type. Exact characters to enter in the editor.' },
    keys: { type: 'string' },
    direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
    amount: { type: 'integer' },
    maxNodes: { type: 'integer', minimum: 1, maximum: 2000 },
    from: { type: 'object' },
    to: { type: 'object' },
    app: { type: 'string' },
    value_equals: { type: 'string' },
    text_contains: { type: 'string' },
    label_exists: { type: 'boolean' },
    window_title: { type: 'string' }
  },
  required: ['action']
}
