import assert from 'node:assert/strict'
import test from 'node:test'
import { assertPackedFiles, computerHelperFiles } from './tarball.mjs'

test('Windows-MCP scoped bridge and upstream license ship together without opening the resource whitelist', () => {
  const paths = new Set(['dist/tui/cli.js', 'dist/computer/overlay.js', ...computerHelperFiles,
    'dist/computer/helper/windows-mcp-shim.py', 'dist/computer/helper/WINDOWS-MCP-LICENSE.md'])
  const packed = { files: [...paths].map(path => ({ path })) }
  assert.doesNotThrow(() => assertPackedFiles(packed))
  assert.throws(() => assertPackedFiles({ files: packed.files.filter(file => !file.path.endsWith('WINDOWS-MCP-LICENSE.md')) }),
    /Missing Computer Use resource/)
  assert.throws(() => assertPackedFiles({ files: [...packed.files, { path: 'dist/computer/helper/unapproved.py' }] }),
    /Unexpected files/)
})
