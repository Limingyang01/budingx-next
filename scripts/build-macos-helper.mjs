#!/usr/bin/env node
// Build the private macOS Computer Use helper from the vendored Swift source snapshot.
// Runs only on macOS with a Swift 6.2+ toolchain; produces artifacts/computer-engine-macos.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const engine = join(root, 'src/computer/macos/engine')
const scratch = join(root, 'artifacts/macos-swift-build')
const staging = join(root, 'artifacts/computer-engine-macos')
const binaryName = 'budingx-computer-helper'

export function buildMacHelper(targetRoot = root) {
  if (process.platform !== 'darwin') {
    throw new Error('macOS helper can only be built on macOS')
  }
  const engineDir = join(targetRoot, 'src/computer/macos/engine')
  const scratchDir = join(targetRoot, 'artifacts/macos-swift-build')
  const stagingDir = join(targetRoot, 'artifacts/computer-engine-macos')
  const tests = spawnSync('swift', [
    'test', '-c', 'release', '--package-path', engineDir, '--scratch-path', scratchDir
  ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  if (tests.error) throw tests.error
  process.stdout.write(tests.stdout)
  process.stderr.write(tests.stderr)
  const output = tests.stdout + '\n' + tests.stderr
  if (tests.status !== 0 || !/Test Case .*testElementTokensRequireTheCurrentWindowAndSnapshot.* passed/.test(output)) {
    throw new Error('Swift snapshot isolation test did not pass or was not executed')
  }
  execFileSync('swift', [
    'build', '-c', 'release', '--package-path', engineDir, '--scratch-path', scratchDir,
    '--product', binaryName
  ], { stdio: 'inherit' })
  const built = join(scratchDir, 'release', binaryName)
  if (!existsSync(built)) throw new Error('Swift build did not produce ' + built)
  mkdirSync(stagingDir, { recursive: true })
  const destination = join(stagingDir, binaryName)
  copyFileSync(built, destination)
  chmodSync(destination, 0o755)
  const bytes = execFileSync('node', ['-e',
    'const fs=require("node:fs");const c=require("node:crypto");const p=process.argv[1];' +
    'process.stdout.write(c.createHash("sha256").update(fs.readFileSync(p)).digest("hex"))', destination],
    { encoding: 'utf8' }).trim()
  writeFileSync(join(stagingDir, 'manifest.json'), JSON.stringify({
    helper: binaryName,
    sha256: bytes,
    size: statSync(destination).size,
  }, null, 2) + '\n')
  return { destination, manifest: join(stagingDir, 'manifest.json') }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = buildMacHelper(root)
  console.log('macOS helper built:', result.destination)
}
