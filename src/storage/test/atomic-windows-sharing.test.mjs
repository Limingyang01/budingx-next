import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { writeJsonAtomic, writeTextAtomic } from '../../tui/dist/storage/atomic.js'

async function heldTarget(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'budingx-atomic-sharing-'))
  assert.equal(dirname(resolve(root)).toLowerCase(), resolve(tmpdir()).toLowerCase())
  const file = join(root, 'config.json')
  const ready = join(root, 'ready')
  const release = join(root, 'release')
  fs.writeFileSync(file, 'original contents\n')
  // A real Windows handle permits readers/writers but denies DELETE sharing,
  // exactly the condition that prevents atomic replacement by rename.
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $ErrorActionPreference = 'Stop'
    $handle = [IO.File]::Open($env:BUDINGX_ATOMIC_TARGET, [IO.FileMode]::Open,
      [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
      [IO.File]::WriteAllText($env:BUDINGX_ATOMIC_READY, 'ready')
      $deadline = [DateTime]::UtcNow.AddSeconds(15)
      while (-not [IO.File]::Exists($env:BUDINGX_ATOMIC_RELEASE)) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'test sharing lock timed out' }
        Start-Sleep -Milliseconds 10
      }
    } finally { $handle.Dispose() }
  `], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env,
    BUDINGX_ATOMIC_TARGET: file, BUDINGX_ATOMIC_READY: ready, BUDINGX_ATOMIC_RELEASE: release } })
  let launchError
  let stderr = ''
  holder.once('error', error => { launchError = error })
  holder.stderr.on('data', chunk => { stderr += String(chunk) })
  const closed = new Promise(resolve => holder.once('close', code => resolve({ code, stderr })))
  t.after(async () => {
    fs.writeFileSync(release, 'release')
    const result = await closed
    fs.rmSync(root, { recursive: true, force: true })
    assert.equal(result.code, 0, result.stderr)
  })
  const deadline = Date.now() + 10000
  while (!fs.existsSync(ready)) {
    if (launchError) throw launchError
    assert.equal(holder.exitCode, null, stderr)
    assert.ok(Date.now() < deadline, 'Windows sharing holder did not become ready')
    await delay(10)
  }
  return { root, file, release, closed }
}

for (const format of ['json', 'text']) test(`atomic ${format} survives a real transient Windows DELETE-sharing conflict`, {
  skip: process.platform !== 'win32', timeout: 20000
}, async t => {
  const fixture = await heldTarget(t)
  const originalRename = fs.renameSync
  let sharingFailures = 0
  fs.renameSync = (source, destination) => {
    try { return originalRename(source, destination) } catch (error) {
      if (destination === fixture.file && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) {
        sharingFailures++
        assert.equal(fs.readFileSync(fixture.file, 'utf8'), 'original contents\n', 'old target must survive until replacement succeeds')
        // Do not fake an error: release only after the OS rejects a real rename.
        fs.writeFileSync(fixture.release, 'release')
      }
      throw error
    }
  }
  syncBuiltinESMExports()
  try {
    if (format === 'json') writeJsonAtomic(fixture.file, { saved: true })
    else writeTextAtomic(fixture.file, 'replacement\n')
  } finally {
    fs.renameSync = originalRename
    syncBuiltinESMExports()
  }
  assert.ok(sharingFailures > 0, 'must exercise a real filesystem sharing failure')
  assert.equal(fs.readFileSync(fixture.file, 'utf8'), format === 'json' ? '{\n  "saved": true\n}\n' : 'replacement\n')
  assert.ok(fs.readdirSync(fixture.root).every(name => !name.endsWith('.tmp')))
})

test('persistent Windows sharing conflicts fail within a bound and preserve the old target', {
  skip: process.platform !== 'win32', timeout: 20000
}, async t => {
  const fixture = await heldTarget(t)
  const started = performance.now()
  assert.throws(() => writeJsonAtomic(fixture.file, { neverPublished: true }), error =>
    ['EPERM', 'EACCES', 'EBUSY'].includes(error.code))
  assert.ok(performance.now() - started < 8000, 'persistent sharing denial must not hang atomic writes')
  assert.equal(fs.readFileSync(fixture.file, 'utf8'), 'original contents\n')
  assert.ok(fs.readdirSync(fixture.root).every(name => !name.endsWith('.tmp')))
})
