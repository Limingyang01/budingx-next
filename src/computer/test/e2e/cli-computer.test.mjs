import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createProfile } from '../../../tui/dist/storage/profiles.js'
import { runCommand } from '../../../tui/dist/tui/commands.js'
import { createAgentRuntime } from '../../../tui/dist/tui/runtime.js'
import { mountTty } from '../../../tui/test/helpers/mount-tty.mjs'

const foreground = process.platform === 'win32' && process.env.BUDINGX_COMPUTER_FOREGROUND_E2E === '1'
const observeOnly = !foreground && process.platform === 'win32' && process.env.BUDINGX_COMPUTER_E2E === '1'
const note = 'SP013 temporary note 彩色'
const title = 'SP013 Temporary Note A'
const task = 'Fill in the temporary note, record it once, and check the result.'

test('/computer starts a scoped prompt only with full access and dispatches status locally', async () => {
  let mode = 'full_access'
  const localActions = []
  const context = {
    lang: 'zh',
    session: { planMode: { active: false } },
    permission: { policy: { getMode: () => mode } },
    computerSupported: true,
    computer: async action => {
      localActions.push(action)
      return 'local status receipt'
    }
  }

  const prompt = await runCommand('/computer ' + task, context)
  assert.equal(prompt.prompt?.text, task)
  assert.equal(prompt.prompt?.options?.computerTask, true)
  assert.deepEqual(localActions, [])
  assert.equal((await runCommand('/computer status', context)).message, 'local status receipt')
  assert.deepEqual(localActions, ['status'])

  for (mode of ['read_only', 'workspace_edit']) {
    const denied = await runCommand('/computer ' + task, context)
    assert.equal(denied.prompt, undefined)
    assert.match(denied.message ?? denied.error ?? '', /全自动|全权限|完全|full.access/i)
  }
  assert.deepEqual(localActions, ['status'])
})

async function until(read, description, timeout = 8000) {
  const deadline = performance.now() + timeout
  do {
    const value = await read()
    if (value) return value
    await delay(25)
  } while (performance.now() < deadline)
  assert.fail('Timed out waiting for ' + description)
}

async function compileNote(home) {
  const executable = join(home, 'budingx-cu-note-fixture.exe')
  const source = fileURLToPath(new URL('../fixtures/temporary-note-window.cs', import.meta.url))
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  await promisify(execFile)(csc, [
    '/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    '/out:' + executable, source
  ], { windowsHide: true })
  return executable
}

async function temporaryNote(executable, root, slot, registerCleanup) {
  await mkdir(root)
  // The fixture is a Windows-subsystem executable and has no console to hide.
  const child = spawn(executable, [root, slot, ...(observeOnly ? ['offscreen'] : [])], { stdio: 'ignore' })
  let launchError
  child.once('error', error => { launchError = error })
  const closed = new Promise(resolve => child.once('close', resolve))
  registerCleanup(async () => {
    child.kill()
    await closed
  })
  const ready = join(root, 'ready.txt')
  const hwnd = await until(async () => {
    if (launchError) throw launchError
    assert.equal(child.exitCode, null, 'temporary note process exited before showing its window')
    return existsSync(ready) && await readFile(ready, 'utf8')
  }, 'temporary note HWND')
  assert.match(hwnd, /^\d+$/)
  return hwnd
}

function toolResult(events, callId) {
  const event = events.find(event => event.type === 'tool_result' && event.callId === callId)
  assert.ok(event, 'Missing tool result for ' + callId)
  return event
}

function success(events, callId) {
  const event = toolResult(events, callId)
  assert.equal(event.isError, false, callId + ': ' + event.content)
  return event.content
}

function reference(snapshot, name) {
  const element = snapshot.elements.find(element => element.name === name)
  assert.ok(element?.label, 'Missing UIA label for ' + name + '. Window controls: ' +
    snapshot.elements.map(element => element.controlType + '=' + element.name).join(', '))
  return { label: element.label, generation: snapshot.generation }
}

function modelImages(request) {
  return request.messages.flatMap(message => Array.isArray(message.content)
    ? message.content.filter(part => part.type === 'image_url').map(part => part.image_url.url)
    : [])
}

test(observeOnly ? 'offscreen CLI observes a real Windows window only after consent'
  : 'the TUI requires observation and input grants before driving a real Windows note window', {
  skip: !foreground && !observeOnly, timeout: 330_000
}, async t => {
  // This file runs in its own Node test worker. Keep model traffic confined to the scripted provider.
  process.env.BUDINGX_LANGFUSE_ENABLED = '0'
  process.env.BUDINGX_PROMPT_SUGGESTIONS = '0'
  delete process.env.BUDINGX_TAVILY_API_KEY
  const home = await mkdtemp(join(tmpdir(), 'budingx computer TUI '))
  const events = []
  const steps = []
  const providerRequests = []
  const port = {}
  let runtime
  let mountedRoot
  const fixtureClosers = []
  let scriptError
  let verified = false
  t.after(async () => {
    try {
      if (!verified) {
        const checkpoint = events.flatMap(event => {
          if (event.type === 'tool_result') return [{ call: event.callId, error: event.errorCode, ok: !event.isError }]
          if (event.type === 'approval_resolved') return [{ decision: event.outcome }]
          if (event.type === 'turn_finalized') return [{ outcome: event.outcome, error: event.error?.code }]
          return []
        })
        t.diagnostic(JSON.stringify({ checkpoint, status: await runtime?.computer('status') }))
      }
      await runtime?.computer('stop')
    } finally {
      runtime?.session.dispose()
      await Promise.all(fixtureClosers.map(close => close()))
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      if (mountedRoot) await rm(mountedRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
  // Verify the route before launching a window so a missing integration fails without touching the desktop.
  const ui = await mountTty(t, {
    strategy: 'ascii', config: { model: 'fixture' }, commandOverrides: port,
    sessionFactory: ({ gateway, getConfig, configStore, root }) => {
      mountedRoot = root
      const profile = createProfile({
        label: 'Computer test fixture', model: 'fixture', baseUrl: 'https://fixture.invalid/v1', tools: true, vision: true
      })
      configStore.update(config => { config.models.push(profile) })
      runtime = createAgentRuntime({
        cwd: home, home, configStore, getConfig: () => ({ ...getConfig(), profileId: profile.id }),
        approval: gateway, mode: 'full_access',
        persistence: false, maxIterations: 42,
        provider: {
          async *stream(request) {
            providerRequests.push(request)
            const step = steps.shift()
            if (!step) {
              yield { type: 'text_delta', text: 'The fixture action sequence ended.' }
              yield { type: 'message_completed', finishReason: 'stop' }
              return
            }
            try {
              yield {
                type: 'tool_call_delta', index: 0, callId: step.id,
                nameDelta: 'Computer', argsDelta: JSON.stringify(await step.args())
              }
            } catch (error) {
              scriptError = error
              throw error
            }
            yield { type: 'message_completed', finishReason: 'tool_calls' }
          }
        }
      })
      port.computer = runtime.computer
      port.computerSupported = runtime.computerSupported
      port.permission = { policy: runtime.policy, workspace: runtime.workspace, checkpointChanges: () => [] }
      runtime.session.on(event => events.push(event))
      return runtime.session
    }
  })
  const parsed = await runCommand('/computer ' + task, { ...port, session: runtime.session, lang: 'zh' })
  assert.equal(parsed.prompt?.text, task)
  assert.equal(parsed.prompt.options?.computerTask, true)
  const executable = await compileNote(home)
  const primary = join(home, 'note-a')
  const secondary = join(home, 'note-b')
  const onClose = close => fixtureClosers.push(close)
  const other = await temporaryNote(executable, secondary, 'B', onClose)
  const hwnd = await temporaryNote(executable, primary, 'A', onClose)
  assert.notEqual(other, hwnd)
  if (!observeOnly) t.diagnostic('等待聚焦：SP013 Temporary Note A，窗口已打开')
  const focusReceipt = join(primary, 'focused.txt')
  if (!observeOnly) await until(async () => {
    try {
      return (await readFile(focusReceipt, 'utf8')) === hwnd
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return false
    }
  }, 'the user to focus the editor in "SP013 Temporary Note A"', 240_000)
  const typed = join(primary, 'typed.txt')
  const records = join(primary, 'records.txt')
  const withWindow = (action, fields = {}) => ({ action, window: hwnd, ...fields })
  const enqueue = (id, args) => steps.push({ id, args })

  const beginTurn = async text => {
    const offset = events.length
    await ui.send('/computer ' + text + '\r')
    return offset
  }
  const finishTurn = async offset => {
    const final = await until(
      () => events.slice(offset).find(event => event.type === 'turn_finalized'),
      'Computer turn to finish', 60_000
    )
    assert.equal(final.outcome, 'completed')
    assert.equal(steps.length, 0, 'The fixture provider did not execute every planned action')
    return events.slice(offset)
  }
  const decide = async (id, capability, key, { expectedTyped, recorded = false } = {}) => {
    const approval = await until(() => {
      if (scriptError) throw scriptError
      const request = events.find(event => event.type === 'approval_requested' && event.callId === id)
      if (request) return request
      const prematureResult = events.find(event => event.type === 'tool_result' && event.callId === id)
      assert.equal(prematureResult, undefined, id + ' returned a result before its approval card')
    }, id + ' approval')
    assert.equal(approval.name, 'Computer')
    assert.match([approval.summary, ...(approval.preview ?? [])].join(' '), capability)
    await ui.waitFor(frame => /需要审批|Approval needed/.test(frame) && frame.includes('Computer'))
    assert.equal(ui.gateway.pendingRequests.filter(request => request.requestId === approval.requestId).length, 1)
    if (expectedTyped === undefined) {
      assert.equal(existsSync(typed), false, 'input reached the window before user approval')
    } else {
      assert.equal(await readFile(typed, 'utf8'), expectedTyped)
    }
    assert.equal(existsSync(records), recorded, 'unexpected click receipt before approval ' + id)
    assert.equal(existsSync(join(secondary, 'typed.txt')), false)
    if (id === 'grant-input' || id === 'background-input-grant') await writeFile(join(primary, 'armed.txt'), '')
    await ui.send(key)
    const resolved = await until(() => events.find(
      event => event.type === 'approval_resolved' && event.requestId === approval.requestId
    ), id + ' decision')
    assert.equal(resolved.via, 'user')
    assert.equal(resolved.outcome, key === '1' ? 'allow' : 'deny')
  }

  enqueue('list-before-denial', () => ({ action: 'windows' }))
  enqueue('deny-observation', () => withWindow('screenshot'))
  const deniedStart = await beginTurn('Inspect the temporary note window.')
  await decide('deny-observation', /观察|observation/i, '\x1b')
  const denied = toolResult(await finishTurn(deniedStart), 'deny-observation')
  assert.equal(denied.isError, true)
  assert.doesNotMatch(denied.content, /data:image|iVBORw0KGgo/)
  assert.ok(providerRequests.length > 1, 'denied tool result did not return to the provider')
  assert.deepEqual(providerRequests.flatMap(modelImages), [])

  let initial
  const observed = () => initial ??= JSON.parse(success(events, 'snapshot'))
  const edit = () => reference(observed(), 'Note text')
  const fresh = id => JSON.parse(success(events, id))
  enqueue('list-windows', () => ({ action: 'windows' }))
  enqueue('grant-observation', () => {
    const ownWindow = fresh('list-windows').find(window => window.hwnd === hwnd)
    assert.ok(ownWindow, 'Own fixture missing from window list')
    assert.equal(ownWindow.foreground, !observeOnly, 'Unexpected foreground state for the temporary note')
    return withWindow('snapshot')
  })
  enqueue('snapshot', () => withWindow('snapshot'))
  enqueue('screenshot', () => withWindow('screenshot'))
  if (observeOnly) {
    enqueue('background-input-grant', () => withWindow('type', { ...edit(), text: note }))
    enqueue('background-input-rejected', () => withWindow('type', { ...edit(), text: note }))
    enqueue('other-window-denied', () => ({ action: 'snapshot', window: other }))
    const offset = await beginTurn('Inspect the temporary note window without changing it.')
    await decide('grant-observation', /观察|observation/i, '1')
    await decide('background-input-grant', /输入|input/i, '1')
    await decide('other-window-denied', /观察|observation/i, '\x1b')
    const active = await finishTurn(offset)
    assert.equal(observed().window.hwnd, hwnd)
    assert.equal(observed().window.title, title)
    assert.ok(reference(observed(), 'Note text').label)
    success(active, 'screenshot')
    const rejected = toolResult(active, 'background-input-rejected')
    assert.equal(rejected.isError, true)
    assert.match(rejected.content, /BUDINGX_COMPUTER_006/)
    assert.equal(toolResult(active, 'other-window-denied').isError, true)
    const image = providerRequests.flatMap(modelImages).find(url => url.startsWith('data:image/png;base64,'))
    assert.ok(image, 'authorized screenshot did not reach the provider as a PNG')
    assert.equal(Buffer.from(image.split(',')[1], 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.doesNotMatch(ui.raw(), /data:image\/png;base64,|iVBORw0KGgo/)
    assert.equal(existsSync(typed), false)
    assert.equal(existsSync(records), false)
    assert.equal(existsSync(join(secondary, 'typed.txt')), false)
    await ui.send('/computer stop\r')
    await ui.waitFor(frame => /已停止 Computer Use|Computer Use stopped/.test(frame))
    verified = true
    return
  }
  enqueue('grant-input', () => withWindow('type', { ...edit(), text: note }))
  enqueue('activate', () => withWindow('activate'))
  const runs = [
    { text: note, key: 'End' },
    { text: 'SP013 第二轮 café', key: 'Home' },
    { text: 'SP013 第三轮 中文 123', key: 'Right' }
  ]
  const recordsExpected = runs.map(run => run.text + '\r\n').join('')
  async function verifyRound(index) {
    const { text, key } = runs[index]
    const prefix = runs.slice(0, index + 1)
    const expectedRecords = prefix.map(run => run.text + '\r\n').join('')
    success(events, `record-${index}`)
    await until(async () => existsSync(records) && (await readFile(records, 'utf8')) === expectedRecords,
      `click receipt for round ${index + 1}`)
    assert.equal(await readFile(typed, 'utf8'), text)
    assert.deepEqual((await readFile(join(primary, 'key.txt'), 'utf8')).trim().split(/\r?\n/),
      prefix.map(run => run.key))
    t.diagnostic(`Round ${index + 1}: text, ${key} key and Record verified by the fixture receipts`)
  }
  runs.forEach(({ text, key }, index) => {
    enqueue(`type-${index}`, async () => {
      if (index > 0) await verifyRound(index - 1)
      const focus = index === 0 ? 'activate' : `record-${index - 1}`
      return withWindow('type', { ...reference(fresh(focus), 'Note text'), text })
    })
    enqueue(`assert-${index}`, () => withWindow('assert', {
      ...reference(fresh(`type-${index}`), 'Note text'), value_equals: text
    }))
    enqueue(`key-${index}`, () => {
      assert.equal(fresh(`assert-${index}`).ok, true)
      return withWindow('key', { keys: key })
    })
    enqueue(`record-${index}`, () => withWindow('click', reference(fresh(`key-${index}`), 'Record note')))
  })
  enqueue('reject-stale-type', async () => {
    await verifyRound(runs.length - 1)
    return withWindow('type', {
      ...reference(fresh('type-0'), 'Note text'), text: 'Stale input must stay out of the editor'
    })
  })
  enqueue('reject-second-window', () => ({ action: 'snapshot', window: other }))
  const start = await beginTurn(task)
  await decide('grant-observation', /观察|observation/i, '1')
  await decide('grant-input', /输入|input/i, '1')
  const lastText = runs.at(-1).text
  await decide('reject-second-window', /观察|observation/i, '\x1b', { expectedTyped: lastText, recorded: true })
  const active = await finishTurn(start)
  assert.ok(fresh('list-windows').some(window => window.hwnd === hwnd && /budingx-cu-note-fixture/i.test(window.app)))
  assert.equal(observed().window.hwnd, hwnd)
  assert.equal(observed().window.title, title)
  assert.match(success(active, 'grant-observation'), /已授权|granted/i)
  assert.match(success(active, 'grant-input'), /已授权|granted/i)
  success(active, 'screenshot')
  for (const index of runs.keys()) {
    for (const kind of ['type', 'key', 'record']) success(active, `${kind}-${index}`)
    assert.equal(fresh(`assert-${index}`).ok, true)
  }
  const stale = toolResult(active, 'reject-stale-type')
  assert.equal(stale.isError, true)
  assert.match(stale.content, /BUDINGX_COMPUTER_005/)
  assert.equal(toolResult(active, 'reject-second-window').isError, true)
  const png = providerRequests.flatMap(modelImages).find(url => url.startsWith('data:image/png;base64,'))
  assert.ok(png, 'authorized screenshot did not reach the provider as a PNG')
  const image = Buffer.from(png.split(',')[1], 'base64')
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(image.readUInt32BE(16) > 0 && image.readUInt32BE(20) > 0)
  assert.doesNotMatch(ui.raw(), /data:image\/png;base64,|iVBORw0KGgo/)
  assert.equal(await readFile(typed, 'utf8'), lastText)
  assert.deepEqual((await readFile(join(primary, 'key.txt'), 'utf8')).trim().split(/\r?\n/),
    runs.map(run => run.key))
  assert.equal(await readFile(records, 'utf8'), recordsExpected)
  assert.equal(existsSync(join(secondary, 'records.txt')), false)
  assert.deepEqual(active.filter(event => event.type === 'approval_requested').map(event => event.callId),
    ['grant-observation', 'grant-input', 'reject-second-window'])
  assert.ok(providerRequests.every(request => request.tools?.length === 1 && request.tools[0].name === 'Computer'))

  await ui.send('/computer stop\r')
  await ui.waitFor(frame => /已停止 Computer Use|Computer Use stopped/.test(frame))
  assert.equal(await readFile(records, 'utf8'), recordsExpected)
  const journalRoot = join(home, '.budingx', 'computer', 'sessions')
  const journals = (await readdir(journalRoot, { recursive: true })).filter(path => path.endsWith('journal.jsonl'))
  assert.ok(journals.length > 0)
  const rawJournal = (await Promise.all(journals.map(path => readFile(join(journalRoot, path), 'utf8')))).join('\n')
  for (const run of runs) assert.equal(rawJournal.includes(run.text), false, 'Computer audit persisted the note in plaintext')
  const receipts = rawJournal.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  assert.equal(receipts.filter(row => row.operation === 'type' && row.state === 'observed').length, runs.length)
  assert.equal(receipts.filter(row => row.operation === 'assert' && row.state === 'done').length, runs.length)
  t.diagnostic(`${runs.length} verified text entries, ${runs.length} key receipts and ${runs.length} verified Record clicks`)
  verified = true
})
