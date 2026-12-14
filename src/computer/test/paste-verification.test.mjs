import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const engine = fileURLToPath(new URL('../../tui/dist/computer/engine/scripts/windows-uia.ps1', import.meta.url))
const server = fileURLToPath(new URL('../../tui/dist/computer/engine/mcp/server.mjs', import.meta.url))

test('clipboard paste retains the reference unverified receipt instead of a second local OCR proof', () => {
  const script = readFileSync(engine, 'utf8')
  const branch = script.slice(script.indexOf('$result["method"] = "clipboard-paste"')).split('} finally')[0]
  assert.match(branch, /\$result\["verified"\] = \$false/)
  assert.doesNotMatch(script, /Confirm-PasteChange|Read-PasteEvidence|Read-PasteRow|Read-PaddedRow|Confirm-ElementValue/)
  assert.doesNotMatch(script, /pasteFrames/)
})

test('the engine exposes no private image side channel for model readback', () => {
  const source = readFileSync(server, 'utf8')
  assert.doesNotMatch(source, /budingxPaste|pasteFrames/)
  const script = readFileSync(engine, 'utf8')
  assert.doesNotMatch(script, /pasteFrames/)
})

test('native edit timeouts cannot fall through to a second input method', () => {
  const script = readFileSync(engine, 'utf8')
  const writes = script.split('\n').filter(line => line.includes('::EM_REPLACESEL,'))
  assert.equal(writes.length, 2)
  for (const write of writes) {
    assert.doesNotMatch(write, /return \$null/)
    assert.match(write, /throw 'INPUT_WRITE_UNCONFIRMED/)
  }
})

test('Windows PowerShell engine still parses after the source alignment', {
  skip: process.platform !== 'win32'
}, () => {
  const script = readFileSync(engine, 'utf8')
  const probe = "$ErrorActionPreference='Stop'; $t=$null; $e=$null; [void][Management.Automation.Language.Parser]::ParseFile($env:ENGINE,[ref]$t,[ref]$e); if ($e.Count) { throw ($e[0].Message) }; 'ok'"
  assert.equal(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe],
    { encoding: 'utf8', env: { ...process.env, ENGINE: engine }, timeout: 15000 }).trim(), 'ok')
})
