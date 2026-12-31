import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { scopedInput, visibleSchema } from '../../tui/dist/computer/native-policy.js'
import { validateObservation } from '../../tui/dist/computer/observation-policy.js'
import { budgetTree } from '../engine/mcp/observation-budget.mjs'
import { McpClient } from '../../tui/dist/tui/mcp/client.js'

const bounds = { left: -100, top: 20, width: 100, height: 50 }
test('do not mix element and pixel targets or coerce malformed image space into screen coordinates', () => {
  for (const input of [
    { elementId: 'uia:rt:1-2', x: -10, y: 24 },
    { coordinateSpace: ['image'], x: -10, y: 24 },
    { coordinateSpace: null, x: -10, y: 24 }
  ]) assert.throws(() => scopedInput('click', input, bounds), { code: 'BUDINGX_COMPUTER_018' })
})

test('the standalone CUA mapping invalidates a resized or closed surface without affecting its peer', async () => {
  const { CuaCoordinates } = await import('../../tui/dist/computer/dsh/coordinates.js')
  const frames = new CuaCoordinates()
  for (const windowId of ['1', '2']) frames.screenshot('fixture', windowId, bounds, { width: 80, height: 40 })
  const point = windowId => frames.parameters({ params: { appHandle: 'fixture', windowId, x: 4, y: 8 } })
  assert.deepEqual(point('1'), { appHandle: 'fixture', windowId: '1', x: 5, y: 10 })
  frames.observe('fixture', [{ windowId: '1', bounds: { ...bounds, width: 50 } }], '1')
  assert.throws(() => point('1'), { code: 'BUDINGX_COMPUTER_005' })
  assert.equal(point('2').x, 5)
  frames.observe('fixture', [])
  assert.throws(() => point('2'), { code: 'BUDINGX_COMPUTER_005' })
})

test('desktop wait and find require queries before engine dispatch and click hides browser-only modifiers', () => {
  assert.throws(() => scopedInput('find', { query: ' ' }, bounds), { code: 'BUDINGX_COMPUTER_018' })
  assert.throws(() => scopedInput('wait_for', { condition: 'text' }, bounds), { code: 'BUDINGX_COMPUTER_018' })
  assert.deepEqual(scopedInput('wait_for', { condition: 'window' }, bounds), { condition: 'window' })
  assert.equal(visibleSchema({ properties: { modifiers: {} } }, 'click').properties.modifiers, undefined)
})
test('Windows retains field help for ambiguous targets, filters, budgets and downloads', () => {
  const properties = Object.fromEntries(['viewMode','detailLevel','maxBytes','includeOffscreen'].map(key =>
    [key, { type: 'string', description: 'field help: ' + key }]))
  const schema = visibleSchema({ properties: { ...properties, x: {}, y: {}, elementId: {} } }, 'click', 'Windows')
  for (const key of Object.keys(properties)) assert.deepEqual(schema.properties[key], properties[key])
  assert.match(schema.properties.elementId.description, /not a Browser ref/)
  assert.match(schema.properties.coordinateSpace.description, /左上角 0,0.*屏幕物理像素.*OCR/)
  assert.match(schema.properties.expectDownload.description, /download\.artifact\.path/)
})

test('point tool schemas explain the target alternatives and reject incomplete targets before dispatch', () => {
  for (const name of ['click', 'double_click', 'move', 'element_info', 'scroll']) {
    const schema = visibleSchema({ type: 'object', properties: {
      x: { type: 'integer' }, y: { type: 'integer' }, elementId: { type: 'string' }
    } }, name)
    assert.equal(schema.minProperties, 1)
    assert.deepEqual(schema.anyOf, [{ required: ['elementId'] }, { required: ['x', 'y'] }])
    assert.match(schema.properties.elementId.description, /snapshot/)
    for (const args of [{}, { x: -12 }, { y: 30 }, { coordinateSpace: 'image' }])
      assert.throws(() => scopedInput(name, args, bounds), { code: 'BUDINGX_COMPUTER_018' })
  }
})
test('only trusted parameters and complete physical points may cross the desktop boundary', () => {
  const fields = ['processId', 'nativeWindowHandle', 'windowTitle', 'desktop', 'browserTab', 'activate', 'steps',
    '_wcuApproval', 'experience', 'testCase', 'observationToken', 'treeDeltaBase']
  for (const key of fields) {
    assert.throws(() => scopedInput('click', { [key]: 'foreign-marker' }, bounds))
    assert.deepEqual(visibleSchema({ properties: { [key]: {}, x: {} } }).properties, { x: {} })
  }
  for (const point of [{ x: 0, y: 50 }, { x: -100, y: 70 }, { y: 21 }, { x: -99.1, y: 21 }])
    assert.throws(() => scopedInput('click', point, bounds))
  assert.deepEqual(scopedInput('click', { x: -100, y: 20 }, bounds), { x: -100, y: 20 })
  assert.equal(scopedInput('ocr', { includeScreenshot: true }, bounds, false).includeScreenshot, false)
  assert.throws(() => scopedInput('screenshot', {}, bounds, false))
})

test('private observations cannot deliver a foreign frame, file or unverified image', async () => {
  for (const shot of [{ path: 'c:/foreign' }, { method: 'screen' }, { method: 'printwindow', minimized: true },
    { method: 'printwindow', occludedPossible: true }, { windowCaptureFailed: true }])
    assert.throws(() => validateObservation(JSON.stringify({ ok: true, screenshot: shot })))
  assert.throws(() => validateObservation({ text: '{}', images: [{}] }))
  assert.throws(() => validateObservation({ text: '{"screenshot":{"method":"printwindow"}}', images: [{}] }, false))
  assert.throws(() => validateObservation('{"ok":true,"windowObservation":{"hwnd":43,"processId":10}}', true, { hwnd: '42', pid: 10 }))
  assert.doesNotThrow(() => validateObservation('{"ok":true,"screenshot":{"method":"window","bounds":{"x":1,"y":2,"width":3,"height":4}}}'))
  const cut = await budgetTree({ ok: true, tree: { name: 'A'.repeat(9000), children: [] } }, 512)
  assert.equal(cut.budget?.fullResultPath, undefined)
  const ps = readFileSync(new URL('../engine/scripts/windows-uia.ps1', import.meta.url), 'utf8')
  assert.match(ps, /if \(\$scopeName -eq 'root'\) \{ throw 'BUDINGX_SCOPE_DENIED'/)
  assert.doesNotMatch(ps, /CopyFromScreen|windows-computer-use-.*\.png/)
  assert.match(ps, /Invoke-Ocr -PngBytes \$shot.pngBytes/)
})

test('private MCP stop cancels a stalled request and releases the child before the deadline', async t => {
  const server = [
    "const lines = require('node:readline').createInterface({input:process.stdin})",
    "lines.on('line', line => {",
    "const {id,method,params} = JSON.parse(line)",
    "if(method === 'notifications/cancelled'){process.exit(0)}",
    "if(method === 'tools/call'){setInterval(()=>{},10000);return}",
    "if(!id)return",
    "const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}}:{tools:[{name:'stall',inputSchema:{type:'object'}}]}",
    "console.log(JSON.stringify({jsonrpc:'2.0',id,result}))",
    "})"
  ].join('\n')
  const client = await McpClient.connect({ name: 'fixture', command: process.execPath, args: ['-e', server] },
    { releaseOnClose: true })
  t.after(() => client.close())
  const controller = new AbortController()
  const pending = client.callTool('stall', {}, controller.signal).catch(error => error)
  await new Promise(resolve => setTimeout(resolve, 70))
  const start = performance.now()
  controller.abort()
  await client.close()
  assert.ok(await pending instanceof Error)
  const elapsed = performance.now() - start
  t.diagnostic('stop to child exit ' + Math.round(elapsed) + ' ms')
  assert.ok(elapsed < 1000)
})

test('advertised methods exclude forbidden focus and background dispatch options', () => {
  const input = { properties: {
    text: { type: 'string' }, method: { enum: ['auto', 'foreground', 'background'] },
    focusMode: { enum: ['main', 'preserve'] }, dispatch: { enum: ['foreground', 'background'] }
  } }
  const { properties } = visibleSchema(input, 'type_text')
  assert.equal(properties.focusMode, undefined)
  assert.equal(properties.method.enum.includes('background'), false)
  assert.equal(properties.dispatch.enum.includes('background'), false)
  assert.equal(input.properties.method.enum.includes('background'), true)
})
