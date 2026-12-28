import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildMacHelper, macBuildPolicy, verifyMacArtifact } from '../build-macos-helper.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bx-mac-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const engine = join(root, 'src/computer/macos/engine')
  mkdirSync(engine, { recursive: true })
  const source = join(engine, 'Package.swift')
  writeFileSync(source, '1')
  const state = { xcode: false, tests: 0, builds: 0, result: 'pass' }
  function run(command, args) {
    const ok = stdout => ({ status: 0, stdout, stderr: '' })
    if (command === 'xcrun' && args.includes('xctest')) return { status: state.xcode ? 0 : 1 }
    if (command === 'swiftc' && state.sdkError) return { status: 1, stderr: 'SDK not found' }
    if (command === 'swiftc') return { status: 1, stderr: "error: no such module 'XCTest'" }
    if (args[0] === 'test') {
      state.tests++
      if (state.result === 'fail') return { status: 1, stderr: 'failed' }
      return ok(state.result === 'pass' ? 'Test Case testElementTokensRequireTheCurrentWindowAndSnapshot passed' : '0 tests')
    }
    if (args[0] === 'build') {
      if (state.buildError) return { status: 1 }
      const output = join(args[args.indexOf('--scratch-path') + 1], 'release')
      if (args.includes('--show-bin-path')) return ok(output)
      state.builds++
      mkdirSync(output, { recursive: true })
      const arch = args.includes('--arch') ? args[args.indexOf('--arch') + 1] : process.arch === 'arm64' ? 'arm64' : 'x86_64'
      writeFileSync(join(output, 'budingx-computer-helper'), arch)
    }
    if (command === 'xcrun' && args[0] === 'lipo') {
      if (args[1] === '-archs') return ok(state.archs ?? readFileSync(args[2], 'utf8'))
      const inputs = args.slice(2, args.indexOf('-output'))
      writeFileSync(args.at(-1), inputs.map(file => readFileSync(file, 'utf8')).join(' '))
    }
    return ok('fixture')
  }
  return { state, source, root, build: (env = {}) => buildMacHelper(root, { platform: 'darwin', env, run }) }
}

test('development CLT builds a labelled helper and invalidates cache on source or binary changes', t => {
  const { state, source, root, build } = fixture(t)
  const first = build()
  assert.equal(JSON.parse(readFileSync(first.manifest)).tests.status, 'skipped-no-xctest')
  assert.throws(() => verifyMacArtifact(root, true), /XCTest/)
  build()
  assert.equal(state.builds, 1)
  writeFileSync(first.destination, 'corrupted')
  build()
  writeFileSync(source, '2')
  build()
  assert.equal(state.builds, 3)
  assert.equal(state.tests, 0)
  state.xcode = true
  build()
  assert.equal(state.tests, 1)
  verifyMacArtifact(root, true)
})

test('release helper combines both CPU architectures before hashing and rejects an incomplete binary', t => {
  const { state, build, root } = fixture(t)
  state.xcode = true
  const env = { BUDINGX_REQUIRE_MAC_HELPER: '1' }
  const { destination } = build(env)
  assert.deepEqual(readFileSync(destination, 'utf8').split(' ').sort(), ['arm64', 'x86_64'])
  assert.deepEqual(verifyMacArtifact(root, true).architectures, ['arm64', 'x86_64'])
  state.archs = 'arm64'
  assert.throws(() => build(env), /universal/)
})

test('CI, explicit tests and release reject missing XCTest or skipped helper, zero tests and failures', t => {
  const { state, build } = fixture(t)
  for (const env of [{ CI: 'true' }, { BUDINGX_MACOS_HELPER_TESTS: 'require' }, { BUDINGX_REQUIRE_MAC_HELPER: '1' }]) {
    assert.throws(() => build(env), /XCTest/)
    assert.throws(() => macBuildPolicy({ ...env, BUDINGX_SKIP_MACOS_HELPER: '1' }))
  }
  assert.equal(macBuildPolicy({ BUDINGX_SKIP_MACOS_HELPER: '1' }).skip, true)
  state.xcode = true
  build()
  for (state.result of ['zero', 'fail']) assert.throws(() => build({ CI: 'true' }), /test/)
})

test('auto never ignores an SDK or compiler failure', t => {
  const { state, build } = fixture(t)
  state.sdkError = true
  assert.throws(() => build(), /SDK not found/)
  state.sdkError = false
  state.buildError = true
  assert.throws(() => build(), /Swift build failed/)
  assert.throws(() => build({ BUDINGX_MACOS_HELPER_TESTS: 'off' }), /Invalid/)
})

test('Swift failures annotate only repository sources, without runner paths or duplicate messages', async () => {
  const { swiftAnnotations } = await import('../build-macos-helper.mjs')
  const error = '/private/user/run/src/computer/macos/engine/Helper/Sources/TaskOverlay.swift:78:3: error: missing type 1%'
  assert.deepEqual(swiftAnnotations([error,error,'/other/private.swift:12:3: error: hidden'].join('\n')), [
    '::error file=src/computer/macos/engine/Helper/Sources/TaskOverlay.swift,line=78,col=3::missing type 1%25'
  ])
})
