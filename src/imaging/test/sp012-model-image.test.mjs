import test from 'node:test'
import assert from 'node:assert/strict'
import * as existing from '../../tui/dist/tui/image-resize.js'

test('AC-BA-02 derives a bounded image from the exact evidence pixels', async () => {
  const codec = await import('../../tui/dist/imaging/png.js')
  assert.equal(typeof codec.deriveModelPng, 'function', 'evidence derivative must be supported')
  const image = existing.encodePng(8, 4, Buffer.alloc(8 * 4 * 4, 255))
  const derived = codec.deriveModelPng(image, 4, 2048)
  assert.deepEqual(codec.imageDimensions(derived), { width: 4, height: 2 })
  assert.deepEqual(codec.decodePng(derived).rgba, Buffer.alloc(4 * 2 * 4, 255))
  assert.equal(codec.deriveModelPng(image, 10, 2048), image)
  assert.throws(() => codec.deriveModelPng(image, 4, 6))
})
