import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

function runChild(home, root, title) {
  const modulePath = pathToFileURL(join(process.cwd(), 'src', 'tui', 'dist', 'storage', 'project-memory.js')).href
  const script = `
    import { writeFileSync } from 'node:fs'
    import { createProjectMemory } from ${JSON.stringify(modulePath)}
    const memory = createProjectMemory({
      home: process.argv[1],
      projectRoot: process.argv[2],
      writeFile: (file, content) => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)
        writeFileSync(file, content)
      }
    })
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const result = memory.write(process.argv[3], 'body-' + process.argv[3])
      if (result.ok) process.exit(0)
      if (result.code !== 'memoryBusy') process.exit(2)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
    process.exit(3)
  `
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, home, root, title], {
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code, stderr }))
  })
}

test('MEM-02 two processes serialize memory writes without losing either entry', async () => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-memory-lock-'))
  const root = join(home, 'workspace', 'shared')
  const results = await Promise.all([
    runChild(home, root, 'first'),
    runChild(home, root, 'second')
  ])
  assert.deepEqual(results.map((result) => result.code), [0, 0], JSON.stringify(results))

  const { createProjectMemory } = await import('../../tui/dist/storage/project-memory.js')
  const entries = createProjectMemory({ home, projectRoot: root }).read().entries
  assert.deepEqual(entries.map((entry) => entry.title).sort(), ['first', 'second'])
})
