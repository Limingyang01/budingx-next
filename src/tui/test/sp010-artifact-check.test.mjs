import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkTranscript } from '../../../scripts/eval/tools/artifact-check.mjs'

const project = join(tmpdir(), 'sp010-artifact-test')
const read = { type: 'tool_call', tool_use_id: 'call-read-1', name: 'Read', input: { file_path: 'src/calc.js' } }
const readResult = { type: 'tool_result', tool_use_id: 'call-read-1', content: '1→export function addTwo(a, b) {', is_error: false }
const answer = { type: 'assistant', message: { role: 'assistant', content: 'addTwo is defined in src/calc.js' }, delta: false }
const result = {
  type: 'result', subtype: 'success', is_error: false, stop_reason: 'completed',
  duration_ms: 77, duration_api_ms: 0, num_turns: 1, session_id: 'session-1',
  total_cost_usd: 0, usage: null, permission_denials: []
}

function check(...rows) {
  return checkTranscript(rows.map((row) => JSON.stringify(row)).join('\n') + '\n', project)
}

test('accepts a successful target Read paired with an arbitrary Provider ID', () => {
  const tool_use_id = 'a-different-provider-id'
  assert.deepEqual(check({ ...read, tool_use_id }, { ...readResult, tool_use_id }, answer, result), [])
})

test('accepts an absolute target path through the Read path alias', () => {
  const input = { path: join(project, 'src', 'calc.js') }
  assert.deepEqual(check({ ...read, input }, readResult, answer, result), [])
})

test('rejects a successful Read of an unrelated path even when the final answer is correct', () => {
  const input = { file_path: 'other/src/calc.js' }
  assert.notEqual(check({ ...read, input }, readResult, answer, result).length, 0)
})

test('rejects a failed target Read even when the final answer is correct', () => {
  const failed = { ...readResult, content: 'Read failed', is_error: true }
  assert.notEqual(check(read, failed, answer, result).length, 0)
})

test('rejects a successful Read result with an unrelated call ID', () => {
  const unrelated = { ...readResult, tool_use_id: 'another-id' }
  assert.notEqual(check(read, unrelated, answer, result).length, 0)
})

test('rejects a target Read without a result', () => {
  assert.notEqual(check(read, answer, result).length, 0)
})

test('rejects a target result emitted before its call', () => {
  assert.notEqual(check(readResult, read, answer, result).length, 0)
})

test('rejects a final answer emitted before the target Read completes', () => {
  assert.notEqual(check(read, answer, readResult, result).length, 0)
})

test('rejects a correct delta followed by an incorrect final assistant answer', () => {
  const wrong = { ...answer, message: { role: 'assistant', content: 'The symbol is in README.md' } }
  assert.notEqual(check(read, readResult, { ...answer, delta: true }, wrong, result).length, 0)
})

test('rejects an incomplete terminal result despite a correct answer and successful Read', () => {
  assert.notEqual(check(read, readResult, answer, { ...result, stop_reason: 'cancelled' }).length, 0)
})

test('rejects malformed stream-json between otherwise valid rows', () => {
  const stdout = [JSON.stringify(read), '{', ...[readResult, answer, result].map((row) => JSON.stringify(row))].join('\n')
  assert.notEqual(checkTranscript(stdout, project).length, 0)
})
