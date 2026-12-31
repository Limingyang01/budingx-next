import assert from 'node:assert/strict'
import test from 'node:test'
import { assertPackedFiles, computerHelperFiles } from './tarball.mjs'
import { macComputerHelperFiles } from '../computer-engine-files.mjs'

test('memory distribution includes both upstream licenses and the adaptation record', () => {
  const files = ['dist/tui/cli.js', 'dist/core/compaction.js', 'dist/tui/scratchpad.js'].map(path => ({ path }))
  assert.throws(() => assertPackedFiles({ files }), /[Mm]emory/)
  files.push({ path: 'dist/memory/THIRD-PARTY-NOTICES.md' })
  assert.doesNotThrow(() => assertPackedFiles({ files }))
})

test('release packaging requires the Mac executable and its license and provenance files', () => {
  const paths = ['dist/tui/cli.js', ...macComputerHelperFiles]
  const files = paths.map(path => ({ path }))
  assert.doesNotThrow(() => assertPackedFiles({ files }, { requireMac: true }))
  for (const required of macComputerHelperFiles) {
    const incomplete = files.filter(file => file.path !== required)
    assert.throws(() => assertPackedFiles({ files: incomplete }, { requireMac: true }), /Missing macOS/)
  }
})

test('Windows-MCP scoped bridge and upstream license ship together without opening the resource whitelist', () => {
  const paths = new Set(['dist/tui/cli.js', 'dist/computer/overlay.js', ...computerHelperFiles,
    'dist/computer/helper/windows-mcp-shim.py', 'dist/computer/helper/WINDOWS-MCP-LICENSE.md'])
  const packed = { files: [...paths].map(path => ({ path })) }
  assert.doesNotThrow(() => assertPackedFiles(packed))
  for (const name of ['mcp/server.mjs', 'wcu-ocr-netfx.dll', 'engine/LICENSE', 'engine/MPL-2.0.txt',
    'dsh/api.js', 'dsh/coordinates.js', 'dsh/LICENSE', 'dsh/PROVENANCE.md']) {
    assert.throws(() => assertPackedFiles({ files: packed.files.filter(file => !file.path.endsWith(name)) }),
      /Missing Computer Use resource/)
  }
  assert.throws(() => assertPackedFiles({ files: packed.files.filter(file => !file.path.endsWith('WINDOWS-MCP-LICENSE.md')) }),
    /Missing Computer Use resource/)
  assert.throws(() => assertPackedFiles({ files: [...packed.files, { path: 'dist/computer/helper/unapproved.py' }] }),
    /Unexpected files/)
})
