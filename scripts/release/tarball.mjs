// Shared tarball checks (SP009 design D-1/D-3).
//
// The publishing gate and the lifecycle gate must agree on what a release
// tarball may contain, so both use these helpers.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { engineFiles, macComputerHelperFiles } from '../computer-engine-files.mjs'

export const computerHelperFiles = Object.freeze([
  'dist/computer/dsh/api.js',
  'dist/computer/dsh/coordinates.js',
  'dist/computer/dsh/LICENSE',
  'dist/computer/dsh/PROVENANCE.md',
  ...engineFiles.map(file => 'dist/computer/engine/' + file),
  'dist/computer/helper/windows-helper.ps1',
  'dist/computer/helper/WindowsDesktop.cs',
  'dist/computer/helper/overlay-helper.ps1',
  'dist/computer/helper/Overlay.cs',
  'dist/computer/helper/windows-mcp-shim.py',
  'dist/computer/helper/WINDOWS-MCP-LICENSE.md'
])
const memoryNotice = 'dist/memory/THIRD-PARTY-NOTICES.md'
const allowedFiles = new Set(['package.json', 'README.md', 'LICENSE', memoryNotice, ...computerHelperFiles, ...macComputerHelperFiles])
const credentialPattern =
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|npm_[A-Za-z0-9]{30,}|sk-proj-[A-Za-z0-9_-]{25,}/

/** Files that may ship in the public package. */
export function assertPackedFiles(packed, { requireMac = false } = {}) {
  if (!packed || !Array.isArray(packed.files))
    throw new Error('Unexpected npm pack output')
  const unexpected = packed.files.filter((file) => {
    if (allowedFiles.has(file.path)) return false
    return !(file.path.startsWith('dist/') && file.path.endsWith('.js'))
  })
  if (unexpected.length > 0)
    throw new Error(
      'Unexpected files in product tarball: ' +
        unexpected.map((file) => file.path).join(', ')
    )
  if (!packed.files.some((file) => file.path === 'dist/tui/cli.js'))
    throw new Error('Product tarball is missing dist/tui/cli.js')
  if (packed.files.some(file => file.path === 'dist/core/compaction.js' || file.path === 'dist/tui/scratchpad.js') &&
      !packed.files.some(file => file.path === memoryNotice))
    throw new Error('Missing memory engine license and provenance notices')
  if (requireMac || packed.files.some(file => file.path === 'dist/computer/macos/budingx-computer-helper')) {
    for (const file of macComputerHelperFiles) {
      if (!packed.files.some(entry => entry.path === file)) throw new Error('Missing macOS resource: ' + file)
    }
  }
  if (packed.files.some(file => file.path === 'dist/computer/overlay.js')) {
    for (const file of computerHelperFiles) {
      if (!packed.files.some(entry => entry.path === file)) throw new Error('Missing Computer Use resource: ' + file)
    }
  }
  return packed.files.map((file) => file.path)
}

/** Refuse to ship credentials that ended up inside the package sources. */
export function scanForCredentials(productDirectory, files) {
  for (const file of files) {
    const contents = readFileSync(`${productDirectory}/${file}`, 'utf8')
    if (credentialPattern.test(contents))
      throw new Error('Possible credential in product package')
  }
}

export function tarballIntegrity(file) {
  return (
    'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')
  )
}
