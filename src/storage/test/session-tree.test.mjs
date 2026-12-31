import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { normalizeForApi } from '../../tui/dist/core/normalize.js'
import { SessionStore, startSession } from '../../tui/dist/storage/session-store.js'
import { messagesFromRecords, TRANSCRIPT_FILE } from '../../tui/dist/storage/session-transcript.js'

const ts = '2026-12-31T00:00:00.000Z'
const message = (id, role, text = id, extra = {}) => ({
  type: 'message', ts, id, role, blocks: [{ type: 'text', text }], ...extra
})
const ids = messages => messages.map(item => item.id)
const clear = { type: 'compaction', ts, reason: 'clear', turnId: 'clear', droppedIds: [], order: [], synthetic: [] }

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-tree-'))
  const store = new SessionStore({ home, workspaceRoot: home })
  const start = (sessionId, workspaceRoot = home) => startSession({ sessionId, home, workspaceRoot }).transcript
  const file = id => join(store.directory(id), TRANSCRIPT_FILE)
  const locks = []
  const lock = id => {
    const claim = store.acquire(id)
    assert.equal(claim.acquired, true)
    locks.push(claim.lock)
    return claim.lock
  }
  t.after(() => {
    for (const writer of locks) writer.release()
    rmSync(home, { recursive: true, force: true })
  })
  return { home, store, start, file, lock }
}

test('AC-25 legacy implicit edges, explicit siblings and a rewind select just the active path', () => {
  const records = [
    message('q', 'user'), message('a', 'assistant'),
    message('left', 'user'), message('answer-left', 'assistant'),
    message('right', 'user', 'right', { parentId: 'a' }), message('answer-right', 'assistant')
  ]
  assert.deepEqual(ids(messagesFromRecords(records)), ['q', 'a', 'right', 'answer-right'])
  records.push({ ...clear, reason: 'rewind', order: ['q', 'a'], droppedIds: ['right', 'answer-right'] },
    message('last', 'user'))
  assert.deepEqual(ids(messagesFromRecords(records)), ['q', 'a', 'last'])
})

test('AC-06/25 old JSONL survives new parent links and a fork at a departed leaf across processes', t => {
  const { home, store, start, file } = fixture(t)
  const source = start('source')
  const legacy = [message('q', 'user'), message('a', 'assistant', 'first', { model: 'small', effort: 'low' })]
  appendFileSync(file('source'), legacy.map(item => JSON.stringify(item)).join('\n') + '\n')
  const before = readFileSync(file('source'), 'utf8')
  source.append(message('old', 'user'))
  source.append(message('oldAnswer', 'assistant', 'old answer', { model: 'large', effort: 'high' }))
  source.append({ ...clear, reason: 'rewind', order: ['q', 'a'], droppedIds: ['old', 'oldAnswer'] })
  source.append(message('new', 'user'))
  source.append(message('newAnswer', 'assistant'))
  start('foreign', join(home, 'other')).append(message('hidden', 'user'))
  assert.ok(readFileSync(file('source'), 'utf8').startsWith(before))
  assert.equal(source.read().records.find(item => item.id === 'new').parentId, 'a')
  const branch = store.fork('source', { atMessageId: 'oldAnswer', messages: store.restore('source').messages })
  assert.equal(branch.ok, true)
  const moduleUrl = new URL('../../tui/dist/storage/session-store.js', import.meta.url).href
  const code = [
    'import { SessionStore } from ' + JSON.stringify(moduleUrl),
    'const [home, id] = process.argv.slice(1)',
    'const store = new SessionStore({ home, workspaceRoot: home })',
    'console.log(JSON.stringify({ tree: store.tree(id), messages: store.restore(id).messages }))'
  ].join('\n')
  const { tree, messages } = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code, home, branch.sessionId]))
  assert.deepEqual(ids(messages), ['q', 'a', 'old', 'oldAnswer'])
  assert.deepEqual(ids(store.restore('source').messages), ['q', 'a', 'new', 'newAnswer'])
  assert.equal(tree.length, 2)
  const root = tree.find(entry => entry.sessionId === 'source')
  assert.equal(root.leafId, 'newAnswer')
  const current = tree.find(entry => entry.current)
  assert.equal(current.sessionId, branch.sessionId)
  assert.deepEqual(current.forkedFrom, { sessionId: 'source', messageId: 'oldAnswer' })
  assert.deepEqual(current.nodes.map(node => [node.id, node.parentId ?? null, node.model, node.effort]), [
    ['q', null, undefined, undefined], ['a', 'q', 'small', 'low'],
    ['old', 'a', undefined, undefined], ['oldAnswer', 'old', 'large', 'high']
  ])
  assert.deepEqual(store.restore(branch.sessionId).transcript.read().records[0].forkedFrom, current.forkedFrom)
})

test('AC-25 fork at a completed turn excludes later steps, changes, permissions and incomplete tool boundaries', t => {
  const { store, start, file } = fixture(t)
  const source = start('source')
  source.append({ type: 'permission_mode', ts, mode: 'read_only' })
  source.append(message('q', 'user', 'start', { checkpointTurnId: 'one' }))
  source.append(message('call', 'assistant', '', { blocks: [{ type: 'tool_use', name: 'Write', id: 'tool1', input: {} }] }))
  source.append(message('result', 'tool', '', { blocks: [{ type: 'tool_result', callId: 'tool1', content: 'ok', isError: false }] }))
  source.append({ type: 'change_set', ts, changes: [{ id: 'private-change', turnId: 'one' }] })
  source.append(message('done', 'assistant'))
  source.append({ type: 'turn', ts, turnId: 'one', outcome: 'completed' })
  source.append({ type: 'permission_mode', ts, mode: 'full_access' })
  source.append(message('later', 'user', 'later', { checkpointTurnId: 'two' }))
  source.append({ type: 'tool_step', ts, turnId: 'two', callId: 'later-call', name: 'Write', status: 'needs_review' })
  source.append({ type: 'turn', ts, turnId: 'two', outcome: 'error' })
  for (const atMessageId of ['missing', 'q', 'call', 'result', 'later']) {
    assert.equal(store.fork('source', { atMessageId }).ok, false, atMessageId)
  }
  const branch = store.fork('source', { atMessageId: 'done', permissionMode: 'workspace_edit' })
  assert.equal(branch.ok, true)
  const restored = store.restore(branch.sessionId)
  assert.deepEqual(ids(restored.messages), ['q', 'call', 'result', 'done'])
  assert.equal(restored.summary.turns, 1)
  assert.equal(restored.summary.permissionMode, 'read_only')
  assert.deepEqual(restored.needsReview, [])
  assert.deepEqual(restored.changes, [])
  assert.doesNotMatch(readFileSync(file(branch.sessionId), 'utf8'), /private-change|later|full_access/)
  assert.equal(store.restore('source').needsReview[0].callId, 'later-call')
  assert.equal(store.list().length, 2)
})

test('AC-25 turn checkpoints supply model and effort, unsafe unfinished branches cannot be selected', t => {
  const { store, start } = fixture(t)
  const source = start('source')
  source.append(message('q', 'user', 'q', { checkpointTurnId: 'one' }))
  source.append(message('a', 'assistant'))
  source.append({ type: 'turn', ts, turnId: 'one', outcome: 'completed', requestCheckpoints: [
    { model: 'fixture', effort: 'medium', toolsHash: 'saved' }
  ] })
  source.append(message('later', 'user', 'later', { checkpointTurnId: 'two' }))
  source.append(message('pending', 'assistant', '', { blocks: [{ type: 'tool_use', id: 'p', name: 'Read', input: {} }] }))
  source.append(message('partial', 'assistant'))
  assert.equal(store.fork('source', { atMessageId: 'partial' }).ok, false)
  const branch = store.fork('source', { atMessageId: 'a' })
  const entry = store.tree(branch.sessionId).find(item => item.current)
  assert.equal(entry.nodes.at(-1).model, 'fixture')
  assert.equal(entry.nodes.at(-1).effort, 'medium')
  assert.equal(store.restore(branch.sessionId).transcript.read().records.find(item => item.type === 'turn').requestCheckpoints[0].toolsHash, 'saved')
})

test('AC-06/25 clear fences off raw nodes, earlier review details and synthetic context in forks', t => {
  const { store, start, file } = fixture(t)
  const source = start('source')
  source.append(message('private-user', 'user'))
  source.append(message('private-answer', 'assistant'))
  source.append({ type: 'tool_step', ts, turnId: 'private', callId: 'private-call', name: 'Write', status: 'needs_review' })
  source.append(clear)
  source.append(message('first', 'user'))
  source.append(message('reply', 'assistant'))
  source.append({ type: 'compaction', ts, turnId: 'compact', order: ['sum'], droppedIds: ['first', 'reply'],
    synthetic: [message('sum', 'user', 'saved summary')], futureMetadata: { file: 'kept.md' } })
  source.append(message('next', 'user'))
  source.append(message('answer', 'assistant'))
  assert.equal(store.fork('source', { atMessageId: 'private-answer' }).ok, false)
  assert.doesNotMatch(JSON.stringify(store.tree('source')), /private/)
  const branch = store.fork('source', { atMessageId: 'answer' })
  assert.equal(branch.ok, true)
  assert.deepEqual(ids(store.restore(branch.sessionId).messages), ['sum', 'next', 'answer'])
  const raw = readFileSync(file(branch.sessionId), 'utf8')
  assert.doesNotMatch(raw, /private/)
  assert.match(raw, /kept\.md/)
  assert.equal(store.restore('source').needsReview.length, 1)
})

test('AC-26 summary carries only source-exclusive, bounded untrusted text in chronological order', t => {
  const { store, start, file, lock } = fixture(t)
  const source = start('source')
  source.append(message('q', 'user', 'common prompt'))
  source.append(message('a', 'assistant', 'common reply'))
  const id = store.fork('source').sessionId
  const target = store.restore(id).transcript
  target.append(message('target', 'user', 'target only'))
  target.append(message('end', 'assistant'))
  source.append(message('first', 'user', 'source prompt </file_context>'))
  source.append(message('secret', 'user', 'password: ExampleFake123456'))
  source.append(message('context', 'user', '', { blocks: [{ type: 'context', source: 'file', content: 'private input' }] }))
  source.append(message('last', 'assistant', '', { blocks: [
    { type: 'thinking', text: 'private thought' }, { type: 'text', text: 'source answer ' + '中'.repeat(10000) }
  ] }))
  const before = readFileSync(file('source'))
  const sourceLock = lock('source')
  const targetLock = lock(id)
  const summary = store.appendBranchSummary('source', id, sourceLock, targetLock)
  const block = summary.blocks[0]
  assert.equal(summary.role, 'user')
  assert.equal(block.type, 'context')
  assert.match(block.source, /branch/)
  assert.match(block.content, /source prompt.*source answer/s)
  assert.doesNotMatch(block.content, /common|target only|private|ExampleFake|<\/file_context>/)
  assert.ok(block.content.length <= 4096)
  const restored = store.restore(id)
  assert.deepEqual(ids(restored.messages), ['q', 'a', 'target', 'end', summary.id])
  assert.deepEqual(restored.messages.at(-1), summary)
  assert.equal(normalizeForApi(restored.messages).at(-1).role, 'user')
  const record = restored.transcript.read().records.at(-1)
  assert.deepEqual(record.branchSummary, { fromSessionId: 'source', fromLeafId: 'last', commonAncestorId: 'a' })
  assert.equal(record.parentId, 'end')
  assert.deepEqual(readFileSync(file('source')), before)
  assert.equal(sourceLock.isOwned && targetLock.isOwned, true)
})

test('AC-26 summary refuses stale or swapped writers, foreign sessions, empty deltas and partial tails without mutating history', t => {
  const { store, start, file, lock, home } = fixture(t)
  const source = start('source')
  source.append(message('q', 'user'))
  source.append(message('a', 'assistant'))
  const id = store.fork('source').sessionId
  const from = lock('source')
  const to = lock(id)
  const before = readFileSync(file(id))
  assert.throws(() => store.appendBranchSummary('source', id, from, to), /nothing|no .*summar/i)
  source.append(message('delta', 'user'))
  assert.throws(() => store.appendBranchSummary('source', id, to, from), /writer|lock/i)
  start('foreign', join(home, 'other')).append(message('hidden', 'user'))
  assert.throws(() => store.appendBranchSummary('foreign', id, lock('foreign'), to), /workspace/i)
  appendFileSync(file('source'), '{"type":')
  assert.throws(() => store.appendBranchSummary('source', id, from, to), /incomplete|damaged/i)
  to.release()
  assert.throws(() => store.appendBranchSummary('source', id, from, to), /writer|lock/i)
  assert.deepEqual(readFileSync(file(id)), before)
  assert.equal(from.isOwned, true)
})

test('AC-06/25/26 compaction retains ancestry across forks and excludes common text even if both sides compact differently', t => {
  const { store, start, lock } = fixture(t)
  const source = start('source')
  source.append(message('q', 'user', 'shared question'))
  source.append(message('a', 'assistant', 'shared answer'))
  const child = store.fork('source').sessionId
  const target = store.restore(child).transcript
  source.append(message('left', 'user', 'only on left'))
  source.append(message('leftAnswer', 'assistant', 'resolved left'))
  const compact = (id, droppedIds, retained) => ({
    type: 'compaction', ts, turnId: 'compact-' + id, order: [id, ...retained], droppedIds,
    synthetic: [message(id, 'user', 'shared question copied by compactor')], firstKeptEntryId: retained[0] ?? null
  })
  source.append(compact('sum1', ['q', 'a', 'left', 'leftAnswer'], []))
  source.append(message('more', 'user', 'latest input'))
  source.append(message('end', 'assistant', 'latest reply'))
  source.append(compact('sum2', ['sum1'], ['more', 'end']))
  target.append(compact('other', ['q', 'a'], []))
  const fork = store.fork('source', { atMessageId: 'end' })
  assert.equal(fork.ok, true)
  const restored = store.restore(fork.sessionId)
  assert.deepEqual(ids(restored.messages), ['sum2', 'more', 'end'])
  assert.equal(restored.transcript.read().records.filter(item => item.type === 'compaction').length, 2)
  assert.equal(store.fork(fork.sessionId, { atMessageId: 'leftAnswer' }).ok, true)
  const summary = store.appendBranchSummary(fork.sessionId, child, lock(fork.sessionId), lock(child))
  assert.match(summary.blocks[0].content, /only on left.*resolved left.*latest input/s)
  assert.doesNotMatch(summary.blocks[0].content, /shared|compactor/)
  assert.equal(target.read().records.at(-1).branchSummary.commonAncestorId, 'a')
  target.append(message('continued', 'user'))
  assert.equal(target.read().records.at(-1).parentId, summary.id)
  assert.deepEqual(ids(store.restore(child).messages), ['other', summary.id, 'continued'])
})

test('AC-25 stale live history cannot reintroduce a cleared conversation in a normal fork', t => {
  const { store, start } = fixture(t)
  const transcript = start('source')
  transcript.append(message('private', 'user'))
  const messages = store.restore('source').messages
  transcript.append(clear)
  const stale = store.fork('source', { messages })
  assert.equal(stale.ok, false)
  assert.equal(store.summary('source').messageCount, 0)
})

test('AC-25 valid live side exchange preserves its real source id; unfinished and orphaned call paths stay unavailable', t => {
  const { store, start } = fixture(t)
  const transcript = start('source')
  transcript.append(message('prompt', 'user'))
  transcript.append(message('answer', 'assistant'))
  const extra = [message('side', 'user'), message('side-answer', 'assistant')]
  const fork = store.fork('source', { messages: [...store.restore('source').messages, ...extra] })
  assert.equal(store.readMeta(fork.sessionId).forkedFrom.messageId, 'answer')
  assert.deepEqual(ids(store.restore(fork.sessionId).messages), ['prompt', 'answer', 'side', 'side-answer'])
  transcript.append(message('missing-call', 'tool', '', { blocks: [
    { type: 'tool_result', callId: 'missing', content: 'must not replay', isError: false }
  ] }))
  transcript.append(message('unsafe', 'assistant'))
  assert.equal(store.fork('source', { atMessageId: 'unsafe' }).ok, false)
  assert.equal(store.tree('source').find(entry => entry.current).nodes.at(-1).forkable, false)
})

test('AC-26 summary never reimports a target’s cleared prefix, synthetic context or previously handed-off material', t => {
  const { store, start, lock } = fixture(t)
  const target = start('target')
  target.append(message('shared', 'user', 'cleared prefix'))
  target.append(message('answer', 'assistant', 'cleared answer'))
  const fork = store.fork('target').sessionId
  const source = store.restore(fork).transcript
  target.append({ ...clear, droppedIds: ['shared', 'answer'] })
  source.append(message('left', 'user', 'left only'))
  source.append(message('response', 'assistant', 'left reply'))
  source.append({ type: 'compaction', ts, turnId: 'compact', order: ['sum', 'preserve'],
    droppedIds: ['shared', 'answer', 'left', 'response'], synthetic: [
      message('sum', 'user', 'synthetic summary'), message('preserve', 'user', 'synthetic context')
    ] })
  const from = lock(fork)
  const to = lock('target')
  const summary = store.appendBranchSummary(fork, 'target', from, to)
  assert.doesNotMatch(summary.blocks[0].content, /cleared|synthetic/)
  assert.match(summary.blocks[0].content, /left only.*left reply/s)
  assert.throws(() => store.appendBranchSummary(fork, 'target', from, to), /nothing|no .*summar/i)
  source.append(message('later', 'user', 'fresh delta'))
  const delta = store.appendBranchSummary(fork, 'target', from, to)
  assert.match(delta.blocks[0].content, /fresh delta/)
  assert.doesNotMatch(delta.blocks[0].content, /cleared|synthetic|left only|left reply/)
})

test('AC-25 repeated tool IDs from later turns never attach review state or error details to a selected fork', t => {
  const { store, start, file } = fixture(t)
  const transcript = start('source')
  for (const turnId of ['one', 'two']) {
    transcript.append(message('q-' + turnId, 'user', turnId, { checkpointTurnId: turnId }))
    transcript.append(message('call-' + turnId, 'assistant', '', {
      blocks: [{ type: 'tool_use', id: 'repeat', name: 'Write', input: {} }]
    }))
    if (turnId === 'one') transcript.append(message('done', 'tool', '', {
      blocks: [{ type: 'tool_result', callId: 'repeat', content: 'ok', isError: false }]
    }))
    transcript.append({ type: 'tool_step', ts, turnId, callId: 'repeat', name: 'Write',
      status: turnId === 'one' ? 'completed' : 'needs_review', detail: turnId })
    if (turnId === 'one') transcript.append(message('answer', 'assistant'))
    transcript.append({ type: 'turn', ts, turnId, outcome: turnId === 'one' ? 'completed' : 'error' })
  }
  const fork = store.fork('source', { atMessageId: 'answer' })
  assert.equal(fork.ok, true)
  assert.deepEqual(store.restore(fork.sessionId).needsReview, [])
  assert.doesNotMatch(readFileSync(file(fork.sessionId), 'utf8'), /two/)
})

test('AC-25 malformed compaction metadata cannot break projection of the remaining readable records', () => {
  const malformed = { type: 'compaction', ts, order: ['last'], droppedIds: { broken: true }, synthetic: [] }
  assert.deepEqual(ids(messagesFromRecords([message('last', 'user'), malformed])), ['last'])
})

test('AC-06 legacy duplicate message ids update in place and a new turn after a partial tail remains recoverable', t => {
  const { store, start, file } = fixture(t)
  const source = start('source')
  const records = [message('same', 'user', 'first version'), message('same', 'user', 'second version')]
  const replay = messagesFromRecords(records)
  assert.deepEqual(ids(replay), ['same'])
  assert.equal(replay[0].blocks[0].text, 'second version')
  const legacy = start('legacy')
  for (const record of records) legacy.append(record)
  legacy.append(message('end', 'assistant'))
  const fork = store.fork('legacy', { atMessageId: 'end' })
  assert.equal(fork.ok, true)
  assert.equal(store.restore(fork.sessionId).messages[0].blocks[0].text, 'second version')
  source.append(message('before', 'user'))
  appendFileSync(file('source'), '{"type":')
  source.append(message('after', 'assistant'))
  assert.deepEqual(ids(store.restore('source').messages), ['before', 'after'])
  assert.equal(source.read().corruptLines, 1)
})

test('AC-25 tree orders parents before children and only exposes origin ids from the same workspace', t => {
  const { home, store, start } = fixture(t)
  const root = start('zz-root')
  root.append(message('q', 'user'))
  root.append(message('a', 'assistant'))
  const child = store.fork('zz-root').sessionId
  const grandchild = store.fork(child).sessionId
  const tree = store.tree(grandchild)
  assert.deepEqual(tree.map(entry => entry.sessionId), ['zz-root', child, grandchild])
  assert.equal(tree.at(-1).forkedFrom.sessionId, child)
  assert.equal(tree.at(-1).forkedFrom.messageId, 'a')
  start('foreign', join(home, 'another')).append(message('other', 'user'))
  const unscoped = new SessionStore({ home })
  assert.deepEqual(unscoped.tree(grandchild).map(entry => entry.sessionId), ['zz-root', child, grandchild])
  assert.deepEqual(unscoped.tree('missing'), [])
})

test('AC-26 a cleared target also excludes material carried by an earlier summary', t => {
  const { store, start, lock } = fixture(t)
  const source = start('source')
  const target = start('target')
  source.append(message('original', 'user', 'prior branch material'))
  const from = lock('source')
  const to = lock('target')
  const first = store.appendBranchSummary('source', 'target', from, to)
  target.append({ ...clear, droppedIds: [first.id] })
  source.append(message('new', 'user', 'new branch material'))
  const second = store.appendBranchSummary('source', 'target', from, to)
  assert.doesNotMatch(second.blocks[0].content, /prior branch material/)
  assert.match(second.blocks[0].content, /new branch material/)
})

test('AC-25 inheritedRecords covers exactly the copied prefix, including compaction usage, across multiple forks', t => {
  const { store, start, file } = fixture(t)
  const source = start('source')
  const usage = { inputTokens: 20, outputTokens: 6 }
  source.append(message('q', 'user', 'question', { checkpointTurnId: 'one' }))
  source.append(message('a', 'assistant', 'reply', { model: 'fixture', usage }))
  source.append({ type: 'turn', ts, turnId: 'one', outcome: 'completed', usage })
  source.append({ type: 'compaction', ts, turnId: 'compact', order: ['brief'], droppedIds: ['q', 'a'],
    synthetic: [message('brief', 'user')], summaryModel: 'summary', usage: { inputTokens: 8, outputTokens: 2 } })
  const before = readFileSync(file('source'))
  const history = store.restore('source').messages
  const first = store.fork('source', {
    permissionMode: 'read_only', messages: [...history, message('side', 'user'), message('side-reply', 'assistant')]
  })
  assert.equal(first.ok, true)
  const child = store.restore(first.sessionId).transcript
  const [header, ...rows] = child.read().records
  assert.equal(header.inheritedRecords, 4)
  assert.deepEqual(rows.slice(0, header.inheritedRecords), source.read().records.slice(1))
  assert.deepEqual(rows.slice(header.inheritedRecords).map(row => row.type), ['message', 'message', 'permission_mode'])
  child.append(message('new', 'user', 'fresh', { checkpointTurnId: 'two' }))
  child.append(message('new-reply', 'assistant', 'result', { model: 'fixture', usage }))
  child.append({ type: 'turn', ts, turnId: 'two', outcome: 'completed' })
  const second = store.fork(first.sessionId, { atMessageId: 'new-reply' })
  assert.equal(second.ok, true)
  const [nextHeader, ...copied] = store.restore(second.sessionId).transcript.read().records
  assert.equal(nextHeader.inheritedRecords, child.read().records.length - 1)
  assert.deepEqual(copied.slice(0, nextHeader.inheritedRecords), child.read().records.slice(1))
  assert.deepEqual(readFileSync(file('source')), before)
  start('empty')
  const empty = store.fork('empty', { permissionMode: 'read_only' })
  assert.equal(store.restore(empty.sessionId).transcript.read().records[0].inheritedRecords, 0)
})

test('AC-06/25 discardTurn rolls back only its checkpoint range and resets the next persisted parent', t => {
  const { store, start, file } = fixture(t)
  const transcript = start('source')
  transcript.append(message('failed-first', 'user', 'discarded title', { checkpointTurnId: 'failed' }))
  transcript.append({ type: 'turn', ts, turnId: 'failed', outcome: 'error', discardTurn: true })
  transcript.append(message('q1', 'user', 'kept title', { checkpointTurnId: 'one' }))
  transcript.append(message('a1', 'assistant'))
  transcript.append({ type: 'turn', ts, turnId: 'one', outcome: 'completed' })
  transcript.append(message('cancelled', 'user', 'discarded prompt', { checkpointTurnId: 'cancel' }))
  transcript.append(message('context', 'user', '', { blocks: [{ type: 'context', source: 'runtime:context', content: 'discarded context' }] }))
  transcript.append({ type: 'turn', ts, turnId: 'cancel', outcome: 'cancelled', discardTurn: true })
  assert.deepEqual(ids(store.restore('source').messages), ['q1', 'a1'])
  transcript.append(message('notice', 'user', 'discarded notification', { notificationDisplay: 'queued' }))
  transcript.append({ type: 'turn', ts, turnId: 'notification', outcome: 'error', discardTurn: true })
  transcript.append(message('q2', 'user', 'second', { checkpointTurnId: 'two' }))
  transcript.append(message('a2', 'assistant'))
  transcript.append({ type: 'turn', ts, turnId: 'two', outcome: 'completed' })
  const before = readFileSync(file('source'))
  const read = transcript.read().records
  assert.equal(read.find(row => row.id === 'q1').parentId, undefined)
  assert.equal(read.find(row => row.id === 'q2').parentId, 'a1')
  assert.equal(store.summary('source').title, 'kept title')
  assert.deepEqual(ids(store.tree('source')[0].nodes), ['q1', 'a1', 'q2', 'a2'])
  assert.doesNotMatch(JSON.stringify(store.searchIndex()), /discarded/)
  const kept = read.filter(row => row.type === 'message' && ['q1', 'a1', 'q2', 'a2'].includes(row.id))
  const fork = store.fork('source', { messages: kept })
  assert.equal(fork.ok, true, fork.message)
  assert.deepEqual(ids(store.restore(fork.sessionId).messages), ['q1', 'a1', 'q2', 'a2'])
  assert.doesNotMatch(readFileSync(file(fork.sessionId), 'utf8'), /discarded|discardTurn/)
  assert.deepEqual(readFileSync(file('source')), before)
})

test('AC-06 discardTurn keeps a committed compaction and the original review record, unmarked cancellations remain visible', t => {
  const { store, start, file } = fixture(t)
  const source = start('source')
  source.append(message('old', 'user', 'original question', { checkpointTurnId: 'first' }))
  source.append(message('reply', 'assistant'))
  source.append({ type: 'turn', ts, turnId: 'first', outcome: 'completed' })
  source.append(message('discard', 'user', 'failed question', { checkpointTurnId: 'failed' }))
  source.append({ type: 'compaction', ts, turnId: 'failed', order: ['brief', 'discard'], droppedIds: ['old', 'reply'],
    synthetic: [message('brief', 'user', 'original brief')] })
  source.append(message('write', 'assistant', '', { blocks: [{ type: 'tool_use', id: 'call', name: 'Write', input: {} }] }))
  source.append({ type: 'tool_step', ts, turnId: 'failed', callId: 'call', name: 'Write', status: 'needs_review' })
  source.append({ type: 'turn', ts, turnId: 'failed', outcome: 'error', discardTurn: true })
  source.append(message('kept', 'user', 'kept on cancel', { checkpointTurnId: 'partial' }))
  source.append(message('partial', 'assistant'))
  source.append({ type: 'turn', ts, turnId: 'partial', outcome: 'cancelled' })
  const before = readFileSync(file('source'))
  const restored = store.restore('source')
  assert.deepEqual(ids(restored.messages), ['brief', 'kept', 'partial'])
  assert.equal(restored.needsReview[0].callId, 'call')
  assert.equal(store.fork('source', { atMessageId: 'partial' }).ok, false)
  const fork = store.fork('source', { messages: restored.messages })
  assert.equal(fork.ok, true)
  assert.deepEqual(ids(store.restore(fork.sessionId).messages), ['brief', 'kept', 'partial'])
  assert.deepEqual(readFileSync(file('source')), before)
})

for (const checkpoints of [true, false]) {
  test('AC-25 legacy fork with trailing turn records restores each answer and its own outcome, checkpoints=' + checkpoints, t => {
    const { store, start, file } = fixture(t)
    start('legacy')
    const rows = []
    const turns = []
    for (const id of ['one', 'two', 'three']) {
      rows.push(message('q-' + id, 'user', id, checkpoints ? { checkpointTurnId: id } : {}))
      rows.push(message('answer-' + id, 'assistant'))
      turns.push({ type: 'turn', ts, turnId: id, outcome: id === 'three' ? 'length_capped' : 'completed',
        requestCheckpoints: [{ model: 'fixture-' + id, effort: 'low' }] })
    }
    appendFileSync(file('legacy'), [...rows, ...turns].map(row => JSON.stringify(row)).join('\n') + '\n')
    const original = readFileSync(file('legacy'))
    const answers = store.tree('legacy')[0].nodes.filter(node => node.role === 'assistant')
    assert.deepEqual(answers.map(node => node.forkable), [true, true, false])
    assert.deepEqual(answers.map(node => node.model), ['fixture-one', 'fixture-two', 'fixture-three'])
    const child = store.fork('legacy', { atMessageId: 'answer-two' })
    assert.equal(child.ok, true)
    assert.deepEqual(ids(store.restore(child.sessionId).messages), ['q-one', 'answer-one', 'q-two', 'answer-two'])
    const copied = store.restore(child.sessionId).transcript.read().records
    assert.deepEqual(copied.filter(row => row.type === 'turn'), turns.slice(0, 2))
    assert.equal(store.fork(child.sessionId, { atMessageId: 'answer-one' }).ok, true)
    assert.equal(store.fork('legacy', { atMessageId: 'answer-three' }).ok, false)
    assert.deepEqual(readFileSync(file('legacy')), original)
  })
}

test('AC-25 reused call id after interrupted Write keeps the later Read answer unavailable for a historical fork', t => {
  const { store, start, file } = fixture(t)
  const source = start('source')
  const call = name => message('use-' + name, 'assistant', '', { blocks: [
    { type: 'tool_use', id: 'same-call', name, input: {} }
  ] })
  source.append(message('q1', 'user', 'write', { checkpointTurnId: 'one' }))
  source.append(call('Write'))
  source.append({ type: 'tool_step', ts, turnId: 'one', callId: 'same-call', name: 'Write', status: 'needs_review' })
  source.append({ type: 'turn', ts, turnId: 'one', outcome: 'cancelled' })
  source.append(message('q2', 'user', 'read', { checkpointTurnId: 'two' }))
  source.append(call('Read'))
  source.append(message('result', 'tool', '', { blocks: [
    { type: 'tool_result', callId: 'same-call', content: 'ok', isError: false }
  ] }))
  source.append({ type: 'tool_step', ts, turnId: 'two', callId: 'same-call', name: 'Read', status: 'completed' })
  source.append(message('answer', 'assistant'))
  source.append({ type: 'turn', ts, turnId: 'two', outcome: 'completed' })
  const before = readFileSync(file('source'))
  assert.equal(store.tree('source')[0].nodes.at(-1).forkable, false)
  assert.equal(store.fork('source', { atMessageId: 'answer' }).ok, false)
  assert.deepEqual(store.restore('source').needsReview.map(step => step.name), ['Write'])
  assert.deepEqual(readFileSync(file('source')), before)
})

test('AC-25 legacy fork keeps a trailing side exchange separate from a keyed assistant answer', t => {
  const { store, start, file } = fixture(t)
  start('legacy')
  const rows = [
    message('q', 'user', 'question', { checkpointTurnId: 'main' }),
    message('answer', 'assistant'),
    message('side', 'user'),
    message('side-answer', 'assistant'),
    { type: 'turn', ts, turnId: 'main', outcome: 'completed', requestCheckpoints: [{ model: 'main-model' }] }
  ]
  appendFileSync(file('legacy'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const nodes = store.tree('legacy')[0].nodes
  assert.equal(nodes[1].forkable, true)
  assert.equal(nodes[1].model, 'main-model')
  assert.equal(nodes[3].model, undefined)
  const branch = store.fork('legacy', { atMessageId: 'answer' })
  assert.equal(branch.ok, true)
  assert.deepEqual(ids(store.restore(branch.sessionId).messages), ['q', 'answer'])
})

test('AC-06 a reversed marker order cannot discard another checkpoint or reattach its evidence when forking', t => {
  const { store, start, file } = fixture(t)
  start('source')
  const rows = [
    message('q1', 'user', 'first', { checkpointTurnId: 'one' }),
    message('a1', 'assistant'),
    message('q2', 'user', 'discard', { checkpointTurnId: 'two', parentId: 'a1' }),
    message('a2', 'assistant', 'discarded', { parentId: 'q2' }),
    message('q3', 'user', 'last', { checkpointTurnId: 'three', parentId: 'a2' }),
    message('a3', 'assistant', 'last answer', { parentId: 'q3' }),
    { type: 'turn', ts, turnId: 'two', outcome: 'error', discardTurn: true },
    { type: 'turn', ts, turnId: 'three', outcome: 'completed' },
    { type: 'turn', ts, turnId: 'one', outcome: 'completed' }
  ]
  appendFileSync(file('source'), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const before = readFileSync(file('source'))
  const child = store.fork('source', { atMessageId: 'a3' })
  assert.equal(child.ok, true)
  const restored = store.restore(child.sessionId)
  assert.deepEqual(ids(restored.messages), ['q1', 'a1', 'q3', 'a3'])
  assert.equal(restored.transcript.read().records.find(row => row.id === 'q3').parentId, 'a1')
  assert.equal(store.fork(child.sessionId, { atMessageId: 'a3' }).ok, true)
  assert.deepEqual(readFileSync(file('source')), before)
})
