import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { captureDownload } from '../../tui/dist/browser/native-download.js'
import { validateWorkbook } from '../../tui/dist/browser/xlsx.js'
import { workbook } from './workbook.mjs'

test('workbook validation checks relationships, XML, CRCs, unsafe parts and size', async () => {
  const signal = new AbortController().signal
  await validateWorkbook(workbook(), signal)
  const corrupt = workbook()
  corrupt[corrupt.indexOf(Buffer.from('504b0102', 'hex')) + 16] ^= 1
  const bomb = workbook()
  bomb.writeUInt32LE(0x20000000, bomb.indexOf(Buffer.from('504b0102', 'hex')) + 24)
  for (const file of [Buffer.from('PK fake'), corrupt, bomb, workbook({ '../evil.xml': '<root/>' }),
    workbook({ 'xl/vbaProject.bin': 'code' }), workbook({ 'xl/workbook.xml': '<broken>' }),
    workbook({ 'xl/_rels/workbook.xml.rels': '<Relationships/>' }), workbook({ 'xl/workbook.xml': '<!DOCTYPE test><test/>' })])
    await assert.rejects(validateWorkbook(file, signal), { code: 'BROWSER_DOWNLOAD_DENIED' })
})

test('capture rejects foreign origins, wrong frame, oversized, cancelled, revoked and disabled downloads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bx-capture-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'profile'))
  const emitter = new EventEmitter()
  const sent = []
  const cdp = {
    on: (name, fn) => { emitter.on(name, fn); return () => emitter.off(name, fn) },
    async send(method, params) { sent.push({ method, params }) }
  }
  const emit = (name, data) => emitter.emit('Browser.download' + name, data)
  const base = { directory, cdp, origin: 'https://fixture.test', frameId: 'main', pageId: 'p', callId: 'c',
    checkUrl: url => new URL(url), record: () => assert.fail('no success record'), timeout: 70, limit: 20, expect: true }
  for (const [scenario, expected] of [
    ['foreign', 'failed'], ['foreignBlob', 'failed'], ['subframe', 'timeout'], ['limit', 'failed'],
    ['cancel', 'cancelled'], ['revoked', 'cancelled'], ['disabled', 'failed'], ['abort', 'cancelled'], ['missing', 'timeout']
  ]) {
    const controller = new AbortController()
    let revoked = false
    const guid = randomUUID()
    const { download } = await captureDownload({ ...base, signal: controller.signal, enabled: scenario !== 'disabled',
      verify: () => { if (revoked) throw Error('revoked') } }, async () => {
      if (scenario === 'missing') return
      const url = scenario === 'foreign' ? 'https://other.test/report.txt'
        : scenario === 'foreignBlob' ? 'blob:https://other.test/abc' : 'blob:https://fixture.test/abc'
      emit('WillBegin', { guid, url, frameId: scenario === 'subframe' ? 'other' : 'main', suggestedFilename: 'file.txt' })
      if (scenario === 'revoked') revoked = true
      if (scenario === 'abort') controller.abort()
      emit('Progress', { guid, state: scenario === 'cancel' ? 'canceled' : 'completed', receivedBytes: 5,
        totalBytes: scenario === 'limit' ? 99 : 5 })
    })
    assert.equal(download.state, expected, scenario)
    assert.equal(download.artifact, undefined)
    assert.equal(sent.at(-1).params.behavior, 'deny')
    assert.equal(emitter.eventNames().length, 0)
    assert.deepEqual(await readdir(join(directory, 'profile')), [])
  }
  await assert.rejects(captureDownload({ ...base, signal: new AbortController().signal, enabled: true,
    verify: () => {} }, async () => { throw Error('click interrupted') }), /click interrupted/)
  assert.equal(sent.at(-1).params.behavior, 'deny')
  assert.deepEqual(await readdir(join(directory, 'profile')), [])
})
