// Fixture line-JSON helper for Node tests of the macOS Computer Use protocol.
// It never touches the desktop; it only mimics the private helper's wire contract.
import { appendFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'

const logFile = process.env.FIXTURE_LOG
const failMode = process.env.FIXTURE_FAIL ?? ''
const hangOp = process.env.FIXTURE_HANG ?? ''

function send(value) {
  process.stdout.write(JSON.stringify(value) + '\n')
}

function text(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

let lostFocus = false
const lineReader = createInterface({ input: process.stdin })
lineReader.on('line', line => {
  if (!line.trim()) return
  let request
  try { request = JSON.parse(line) } catch { return }
  const { id, op, params = {} } = request
  const offSpace = process.argv.includes('--off-space') && !existsSync(logFile + '.activated')
  if (offSpace && op === 'activate_window') appendFileSync(logFile + '.activated', 'yes')
  if (logFile) appendFileSync(logFile, JSON.stringify({ op, params }) + '\n')
  if (op === 'ping') { send({ id, ok: true, result: text({ ok: true, version: 2, overlay: !process.argv.includes('--legacy') }) }); return }
  if (op === 'overlayShow' && process.argv.includes('--stop')) {
    const { taskId, generation, seq } = params
    globalThis.stopEvent = { event: 'stop', source: process.argv.includes('--takeover') ? 'takeover' : 'button', taskId, generation, seq }
    send({ ...globalThis.stopEvent, generation: generation - 1 })
    if (process.argv.includes('--malformed')) globalThis.stopEvent.secret = 'forbidden'
  }
  if (op === 'snapshot' && globalThis.stopEvent) return send(globalThis.stopEvent)
  if (op === hangOp) return
  if (failMode==='partial_click' && op==='click')
    return send({id,ok:false,error:{code:'input_unknown',receipt:{state:'partial',retrySafety:'unsafe',mechanism:'window_targeted_events'}}})
  if (failMode && op !== 'ping') {
    send({ id, ok: false, error: { code: failMode, message: 'fixture ' + failMode } })
    return
  }
  if (op === 'select_attachment') {
    if (!params.filePicker || params.windowId!==77 || params.pid!==4242 || params.path!=='/fixture/sample.txt')
      return send({id,ok:false,error:{code:'not_dispatched'}})
    return send({id,ok:true,result:text({ok:true,fileSelected:true,action:'select_attachment',
      verification:'sent',receipt:{state:'dispatched_unverified',retrySafety:'unsafe'}})})
  }
  if (op === 'keypress') {
    if (process.argv.includes('--partial-chord'))
      return send({id,ok:true,result:text({ok:true,chordsSent:1,verification:'unconfirmed',
        receipt:{state:'partial',retrySafety:'unsafe'}})})
    lostFocus = process.argv.includes('--switch-focus')
    send({ id, ok: true, result: text({ ok: true, chordsSent: 1 }) })
    return
  }
  if (process.argv.includes('--sheet') && op === 'click') appendFileSync(logFile + '.sheet', 'opened')
  if (op === 'windows') {
    const sheet = existsSync(logFile + '.sheet')
    if (process.argv.includes('--empty') || (process.argv.includes('--cold') &&
      !existsSync(logFile + '.launched'))) return send({ id, ok: true, result: text({ windows: [] }) })
    send({ id, ok: true, result: text({ windows: [{
      ...(process.argv.includes('--sheet') ? {
        windowRole: sheet ? 'sheet' : 'window', focusedSearch: !sheet, filePicker: sheet, focusSource: 'axElement'
      } : {}),
      windowId: 77, mainWindow:true, onScreen:!offSpace && !process.argv.includes('--background'), pid: 4242, processStartedAt: '123456', app: 'Notes',
      path: '/Applications/Notes.app', bundleId: 'com.apple.Notes', title: 'Fixture',
      bounds: { x: 10, y: 20, width: 300, height: 200 }, foreground: !lostFocus && !offSpace && !process.argv.includes('--background'), minimized: false
    }] }) })
    return
  }
  if (op === 'displays') {
    send({ id, ok: true, result: text({ displays: [{
      id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 25, width: 1440, height: 875 }, primary: true, dpi: 144, scale: 2
    }] }) })
    return
  }
  if (op === 'applications') {
    send({ id, ok: true, result: text({ applications: [
      { name: 'Notes', bundleId: 'com.apple.Notes', path: '/Applications/Notes.app', pid: 4242, running: true }
    ] }) })
    return
  }
  if (op === 'hasProtectedContent') {
    if (offSpace) return send({ id, ok: false, error: { code: 'window_check', message: 'AX unavailable' } })
    send({ id, ok: true, result: text({ ok: true, protected: false, windowObservation: { hwnd: '77', processId: 4242 } }) })
    return
  }
  if (op === 'snapshot' || op === 'accessibility_tree') {
    const meta = {
      ok: true, snapshotId: 'ps1_' + 'a'.repeat(32),
      windowObservation: { hwnd: '77', processId: 4242, app: 'Notes', title: 'Fixture' },
      elements: [{ elementId: 'e1', role: 'AXButton', type: 'button', label: 'Save', title: 'Save',
        bounds: { x: 30, y: 40, width: 60, height: 24 }, enabled: true, focused: false, isActionable: true, secure: false }],
      truncated: false
    }
    if (op === 'snapshot' && params.includeScreenshot === true) {
      meta.screenshot = { bounds: { x: 10, y: 20, width: 300, height: 200 }, width: 300, height: 200, method: 'window' }
    }
    send({ id, ok: true, result: text(meta) })
    return
  }
  if (op === 'ocr' && params.query === 'partial') {
    send({ id, ok: true, result: text({ ok: true, lines: [], complete: false }) })
    return
  }
  if (op === 'ocr') {
    send({ id, ok: true, result: text({
      ok: true, windowObservation: { hwnd: '77', processId: 4242 },
      text: 'Hello', lines: [{ text: 'Hello', confidence: 0.9, bounds: { x: 20, y: 30, width: 40, height: 12 } }],
      lineCount: 1, complete: true, source: 'ocr'
    }) })
    return
  }
  if (op === 'find') {
    send({ id, ok: true, result: text({
      ok: true, snapshotId: 'ps1_' + 'a'.repeat(32), query: params.query,
      truncated: params.query === 'partial',
      matches: params.query === 'partial' ? [] : [{ elementId: 'e1', role: 'AXButton', label: 'Save' }], count: 1, source: 'ax'
    }) })
    return
  }
  if (op === 'permissions') {
    send({ id, ok: true, result: text({ screenRecording: !process.argv.includes('--no-screen'),
      accessibility: !process.argv.includes('--no-ax'), postEvent: !process.argv.includes('--no-post'), ok: true }) })
    return
  }
  if (op === 'launch' && process.argv.includes('--empty')) {
    send({ id, ok: false, error: { code: 'manual', message: 'Cold background app launch is refused before dispatch' } })
    return
  }
  if (op === 'launch' && process.argv.includes('--cold')) {
    if (params.activate !== true || params.path !== '/Applications/Notes.app')
      return send({ id, ok: false, error: { code: 'manual', message: 'Cold background app launch is refused before dispatch' } })
    appendFileSync(logFile + '.launched', 'started')
    return send({ id, ok: true, result: text({ ok: true, launched: true, pid: 4242 }) })
  }
  send({ id, ok: true, result: text({ ok: true, action: op }) })
})
