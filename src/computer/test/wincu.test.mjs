import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeToolImages, toWincuCall, wincuToolDescriptors, WINCU_PREFIX } from '../../tui/dist/computer/wincu.js'

const target = { hwnd: '25888060', pid: 321 }
const scope = { nativeWindowHandle: 25888060, processId: 321 }

test('wincu mapping scopes every desktop call to the authorized window', () => {
  const snapshot = toWincuCall('Snapshot', { use_vision: false }, target)
  assert.equal(snapshot.tool, WINCU_PREFIX + 'snapshot')
  assert.equal(snapshot.args.nativeWindowHandle, 25888060)
  assert.equal(snapshot.args.processId, 321)
  assert.equal(snapshot.args.includeScreenshot, false)
  assert.equal(toWincuCall('Snapshot', {}, target).args.includeScreenshot, false, 'snapshot must not carry an image by default')
  assert.equal(toWincuCall('Snapshot', { use_vision: true }, target).args.includeScreenshot, true)

  const click = toWincuCall('Click', { loc: [120, 240], button: 'left' }, target)
  assert.equal(click.tool, WINCU_PREFIX + 'click')
  assert.equal(click.args.x, 120)
  assert.equal(click.args.y, 240)
  assert.equal(click.args.button, 'left')

  const byId = toWincuCall('Click', { elementId: 't1a2b:57' }, target)
  assert.equal(byId.args.elementId, 't1a2b:57')

  const type = toWincuCall('Type', { text: '你好，我是budingx' }, target)
  assert.equal(type.tool, WINCU_PREFIX + 'type_text')
  assert.equal(type.args.text, '你好，我是budingx')

  const shortcut = toWincuCall('Shortcut', { shortcut: 'ctrl+a' }, target)
  assert.deepEqual(shortcut.args.keys, ['ctrl', 'a'])

  const scroll = toWincuCall('Scroll', { loc: [10, 20], direction: 'up', wheel_times: 2 }, target)
  assert.equal(scroll.args.deltaY, -960)

  const move = toWincuCall('Move', { from_loc: [1, 2], loc: [3, 4] }, target)
  assert.equal(move.tool, WINCU_PREFIX + 'drag')
  assert.deepEqual(move.args.path, [{ x: 1, y: 2 }, { x: 3, y: 4 }])

  const wait = toWincuCall('WaitFor', { text: '憨憨', timeout: 5000 }, target)
  assert.equal(wait.args.condition, 'text')
  assert.equal(wait.args.query, '憨憨')
  assert.equal(wait.args.timeoutMs, 5000)

  const activate = toWincuCall('BudingxActivate', {}, target)
  assert.equal(activate.tool, WINCU_PREFIX + 'activate_window')
  assert.deepEqual(activate.args, scope)
})

test('wincu descriptors expose elementId and the text-only Type contract', () => {
  const tools = wincuToolDescriptors()
  const names = tools.map(tool => tool.name)
  for (const name of ['Snapshot', 'Screenshot', 'Click', 'Type', 'Shortcut', 'Scroll', 'Move', 'WaitFor'])
    assert.ok(names.includes(name), name)
  const click = tools.find(tool => tool.name === 'Click')
  assert.ok('elementId' in click.inputSchema.properties)
  assert.ok('loc' in click.inputSchema.properties)
  const type = tools.find(tool => tool.name === 'Type')
  assert.deepEqual(type.inputSchema.required, ['text'])
  assert.equal('loc' in type.inputSchema.properties, false)
  assert.ok('clear' in type.inputSchema.properties, 'Type must support clearing before typing')
  assert.equal(toWincuCall('Unknown', {}, target), undefined)
})

test('oversized wincu captures are derived to the product image channel without changing engine args', async () => {
  const { encodePng } = await import('../../tui/dist/imaging/png.js')
  const oversized = encodePng(1600, 10, Buffer.alloc(1600 * 10 * 4, 255))
  const raw = { content: [{ type: 'text', text: 'x' }, { type: 'image', mimeType: 'image/png', data: oversized.toString('base64') }] }
  const out = normalizeToolImages(raw)
  const derived = Buffer.from(out.content[1].data, 'base64')
  assert.ok(derived.readUInt32BE(16) <= 1568 && derived.readUInt32BE(20) <= 1568, 'image must fit the tool image channel')
  const small = encodePng(320, 200, Buffer.alloc(320 * 200 * 4, 255))
  const kept = { content: [{ type: 'image', mimeType: 'image/png', data: small.toString('base64') }] }
  assert.equal(normalizeToolImages(kept), kept, 'images that already fit pass through untouched')
  assert.equal(toWincuCall('Screenshot', {}, target).args.maxWidth, undefined, 'engine arguments stay at wincu defaults')
})

test('oversizedImage flags captures beyond the product channel and clears after derivation', async () => {
  const { encodePng } = await import('../../tui/dist/imaging/png.js')
  const { oversizedImage } = await import('../../tui/dist/computer/wincu.js')
  const png = encodePng(1600, 10, Buffer.alloc(1600 * 10 * 4, 255))
  const raw = { content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }] }
  assert.equal(oversizedImage(raw), true)
  const derived = normalizeToolImages(raw)
  assert.equal(oversizedImage(derived), false)
  assert.equal(oversizedImage({ content: [{ type: 'text', text: 'x' }] }), false)
})

test('Click accepts wincu-native x/y coordinates as well as loc and elementId', () => {
  assert.deepEqual(toWincuCall('Click', { x: 300, y: 400 }, target).args, { ...scope, x: 300, y: 400 })
  assert.deepEqual(toWincuCall('Click', { loc: [10, 20] }, target).args, { ...scope, x: 10, y: 20 })
  assert.equal(toWincuCall('Click', { elementId: 'uia:rt:1' }, target).args.elementId, 'uia:rt:1')
})
