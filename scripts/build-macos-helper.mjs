#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binaryName = 'budingx-computer-helper'
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')

export function macBuildPolicy(env = process.env) {
  const mode = env.BUDINGX_MACOS_HELPER_TESTS ?? 'auto'
  if (!['auto', 'require'].includes(mode)) throw Error('Invalid BUDINGX_MACOS_HELPER_TESTS')
  const strict = mode === 'require' || env.BUDINGX_REQUIRE_MAC_HELPER === '1' ||
    env.GITHUB_ACTIONS === 'true' || Boolean(env.CI && !['false', '0'].includes(env.CI))
  const skip = env.BUDINGX_SKIP_MACOS_HELPER === '1'
  if (skip && strict) throw Error('Cannot skip macOS helper in a required build')
  return { strict, skip }
}

function sourceHash(root) {
  const engine = join(root, 'src/computer/macos/engine')
  const digest = createHash('sha256')
  function walk(dir) {
    for (const entry of readdirSync(join(engine, dir), { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : 1)) {
      if (['.build', '.swiftpm', '.DS_Store'].includes(entry.name)) continue
      const path = dir + entry.name
      if (entry.isDirectory()) walk(path + '/')
      else if (entry.isFile()) digest.update(JSON.stringify([path, hash(join(engine, path))]))
      else throw Error('Unexpected Swift build input: ' + path)
    }
  }
  walk('')
  return digest.digest('hex')
}

export function verifyMacArtifact(targetRoot, strict, expectedSource = sourceHash(targetRoot)) {
  const dir = join(targetRoot, 'artifacts/computer-engine-macos')
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  const file = join(dir, binaryName)
  if (strict && manifest.tests?.status !== 'passed') throw Error('macOS helper lacks passed XCTest evidence')
  if (manifest.helper !== binaryName || manifest.sourceHash !== expectedSource ||
      !manifest.size || manifest.size !== statSync(file).size || manifest.sha256 !== hash(file))
    throw Error('Invalid macOS helper artifact or stale source fingerprint')
  return manifest
}

export function swiftAnnotations(output) {
  const messages = new Set()
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/(?:^|\/)(src\/computer\/macos\/engine\/[a-zA-Z0-9_./+-]+\.swift):(\d+):(\d+): error: (.+)$/)
    if (!match || match[1].includes('..')) continue
    const [, file, row, column, detail] = match
    const safe = detail.replace(/\/Users\/[^ ]+/g, '[path]').slice(0, 500).replaceAll('%', '%25')
    messages.add('::error file=' + file + ',line=' + row + ',col=' + column + '::' + safe)
    if (messages.size >= 8) break
  }
  return [...messages]
}

export function buildMacHelper(targetRoot = root, { platform = process.platform, env = process.env, run = spawnSync } = {}) {
  if (platform !== 'darwin') throw Error('macOS helper can only be built on macOS')
  const { strict, skip } = macBuildPolicy(env)
  if (skip) throw Error('Explicit helper builds cannot skip the helper')
  const engine = join(targetRoot, 'src/computer/macos/engine')
  const scratch = join(targetRoot, 'artifacts/macos-swift-build')
  const staging = join(targetRoot, 'artifacts/computer-engine-macos')
  const destination = join(staging, binaryName)
  const manifest = join(staging, 'manifest.json')
  const opts = { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
  function probe(command, args, input) {
    const result = run(command, args, { ...opts, input })
    if (result.error) throw result.error
    return result
  }
  function checked(command, args) {
    const result = probe(command, args)
    if (result.status !== 0) throw Error(command + ' ' + args.join(' ') + ' failed: ' + result.stderr)
    return result.stdout.trim()
  }
  const toolchain = { swift: checked('swift', ['--version']), sdk: checked('xcrun', ['--show-sdk-path']), arch: process.arch }
  let status = 'passed'
  if (probe('xcrun', ['--find', 'xctest']).status !== 0) {
    if (strict) throw Error('XCTest is required. Select a full Xcode installation.')
    const check = probe('swiftc', ['-typecheck', '-'], 'import XCTest\n')
    if (check.status !== 0) {
      if (!/(?:no such module|unable to resolve module dependency:)\s*['"]XCTest['"]/i.test(check.stderr ?? ''))
        throw Error('Swift XCTest probe failed: ' + check.stderr)
      status = 'skipped-no-xctest'
      console.warn('Development only: XCTest unavailable, Swift tests skipped. Install full Xcode for verified builds.')
    }
  }
  const fingerprint = sourceHash(targetRoot)
  if (!strict && existsSync(destination) && existsSync(manifest)) {
    let old
    try { old = verifyMacArtifact(targetRoot, false, fingerprint) } catch { /* rebuild a damaged cache */ }
    if (old?.tests?.status === status && JSON.stringify(old.toolchain) === JSON.stringify(toolchain)) {
      console.log('Reusing macOS helper: ' + status)
      return { destination, manifest }
    }
  }
  const releaseFlags = ['-c', 'release', '--package-path', engine]
  const flags = [...releaseFlags, '--scratch-path', scratch]
  if (status === 'passed') {
    const tests = probe('swift', ['test', ...flags])
    const output = (tests.stdout ?? '') + '\n' + (tests.stderr ?? '')
    console.log(output)
    if (env.GITHUB_ACTIONS === 'true' && tests.status !== 0)
      for (const annotation of swiftAnnotations(output)) console.log(annotation)
    if (tests.status !== 0 || !/Test Case .*testElementTokensRequireTheCurrentWindowAndSnapshot.* passed/.test(output))
      throw Error('Swift snapshot isolation test did not pass or was not executed')
  }
  function buildProduct(buildFlags) {
    const build = run('swift', ['build', ...buildFlags, '--product', binaryName], { stdio: 'inherit' })
    if (build.error || build.status !== 0) throw build.error ?? Error('Swift build failed')
    const built = join(checked('swift', ['build', ...buildFlags, '--show-bin-path']), binaryName)
    if (!existsSync(built) || !statSync(built).size) throw Error('Swift build did not produce ' + built)
    return built
  }
  const built = buildProduct(flags)
  mkdirSync(staging, { recursive: true })
  let architectures
  if (env.BUDINGX_REQUIRE_MAC_HELPER === '1') {
    const otherArch = process.arch === 'arm64' ? 'x86_64' : 'arm64'
    const other = buildProduct([...releaseFlags, '--scratch-path', scratch + '-' + otherArch, '--arch', otherArch])
    checked('xcrun', ['lipo', '-create', built, other, '-output', destination])
    architectures = checked('xcrun', ['lipo', '-archs', destination]).split(/\s+/).sort()
    if (architectures.join(' ') !== 'arm64 x86_64') throw Error('Expected a universal macOS helper')
  } else {
    copyFileSync(built, destination)
  }
  chmodSync(destination, 0o755)
  writeFileSync(manifest, JSON.stringify({ helper: binaryName, sha256: hash(destination), size: statSync(destination).size,
    sourceHash: fingerprint, toolchain, architectures, tests: { status } }, null, 2) + '\n')
  return { destination, manifest }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('macOS helper built:', buildMacHelper(root).destination)
}
