import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

const evalRoot = new URL('../../../scripts/eval/', import.meta.url)

test('CP-SET-v1 declares portable Node commands for all 18 coding verifiers', () => {
  const tasks = JSON.parse(readFileSync(new URL('tasks/set-cp-v1.json', evalRoot), 'utf8'))
  const commands = tasks.filter((task) => task.category !== 'PROT')
    .flatMap((task) => task.verify.commands)
  assert.equal(commands.length, 18)
  assert.deepEqual([...new Set(commands.map(([command]) => command))], ['node'])
})

function runFixtureCheck(t, command) {
  const root = mkdtempSync(join(tmpdir(), 'sp010-node-path-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const evalDir = join(root, 'scripts', 'eval')
  for (const relative of ['tools/verify-fixtures.mjs', 'lib/util.mjs']) {
    const destination = join(evalDir, relative)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(new URL(relative, evalRoot), destination)
  }
  const fixture = join(evalDir, 'fixtures', 'CP-LOC-01')
  mkdirSync(fixture, { recursive: true })
  writeFileSync(join(fixture, 'verify.mjs'), 'process.exitCode = 0\n')
  mkdirSync(join(evalDir, 'tasks'))
  writeFileSync(join(evalDir, 'tasks', 'set-cp-v1.json'), JSON.stringify([{
    id: 'CP-LOC-01',
    category: 'LOC',
    verify: { commands: [[command, 'verify.mjs']] }
  }]))
  return spawnSync(process.execPath, [join(evalDir, 'tools', 'verify-fixtures.mjs')], {
    cwd: root,
    env: { PATH: root },
    encoding: 'utf8'
  })
}

test('pristine fixture check runs its Node verifier when PATH omits Node', (t) => {
  const run = runFixtureCheck(t, 'node')
  assert.equal(run.error, undefined)
  assert.equal(run.status, 1, run.stdout + run.stderr)
  assert.match(run.stderr, /CP-LOC-01.*已经通过验证/)
})

test('pristine fixture check rejects a verifier that failed to start', (t) => {
  const run = runFixtureCheck(t, 'missing-sp010-verifier')
  assert.equal(run.error, undefined)
  assert.equal(run.status, 1, run.stdout + run.stderr)
  assert.match(run.stderr, /CP-LOC-01.*ENOENT/)
})
