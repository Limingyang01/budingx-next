import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
import { RELEASE_OPTION_NAMES } from './options.mjs'
const workflow = parse(
  readFileSync(
    new URL('../../.github/workflows/publish-tui.yml', import.meta.url),
    'utf8'
  )
)

test('Linux release jobs consume the native helpers built on Windows', () => {
  assert.equal(workflow.jobs.native?.['runs-on'], 'windows-latest')
  assert.deepEqual(workflow.jobs.verify.needs, ['native', 'native-macos'])
  for (const job of [workflow.jobs.verify, workflow.jobs.publish])
    assert.ok(job.steps.some(step => step.uses?.startsWith('actions/download-artifact@') &&
      step.with.path === 'artifacts/computer-engine/scripts/native'))
})

test('release can build on Intel when hosted Apple silicon runners have no capacity', () => {
  const input = workflow.on.workflow_dispatch.inputs.macos_runner
  assert.equal(input?.type, 'choice')
  assert.equal(input.default, 'macos-15-intel')
  assert.deepEqual(input.options, ['macos-15-intel', 'macos-latest'])
  const job = workflow.jobs['native-macos']
  assert.equal(job['runs-on'], "${{ inputs.macos_runner == 'macos-latest' && 'macos-latest' || 'macos-15-intel' }}")
  const select = job.steps.findIndex(step => step.if === "runner.arch == 'X64'" &&
    step.run === 'node scripts/select-macos-xcode.mjs >> "$GITHUB_ENV"')
  assert.ok(select >= 0 && select < job.steps.findIndex(step => step.run === 'swift --version'))
  assert.ok(job['timeout-minutes'] >= 45)
})

test('release workflow builds the macOS helper from vendored source and carries its artifact', () => {
  const job = workflow.jobs['native-macos']
  assert.ok(job.steps.some(step => step.run === 'node scripts/build-macos-helper.mjs' &&
    step.env?.BUDINGX_REQUIRE_MAC_HELPER === '1' &&
    step.env?.BUDINGX_MACOS_HELPER_TESTS === 'require'))
  for (const target of [workflow.jobs.verify, workflow.jobs.publish]) {
    assert.ok(target.steps.some(step => step.uses?.startsWith('actions/download-artifact@') &&
      step.with.name === 'macos-engine' && step.with.path === 'artifacts/computer-engine-macos'))
    const pub = target.steps.find(step => step.run?.includes('npm run publish'))
    assert.equal(pub?.env?.BUDINGX_REQUIRE_MAC_HELPER, '1')
  }
})

test('release workflow is manual, dry by default, serial and read-only outside publish', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.equal(workflow.on.workflow_dispatch.inputs.dry_run.default, true)
  assert.equal(workflow.permissions.contents, 'read')
  assert.equal(workflow.permissions['id-token'], undefined)
  assert.equal(workflow.concurrency['cancel-in-progress'], false)
  assert.deepEqual(
    workflow.jobs.verify.strategy.matrix.include.map((item) => item.os).sort(),
    ['ubuntu-24.04', 'windows-latest']
  )
})
test('the publishing identity is scoped to the named environment and master; actions are pinned', () => {
  const job = workflow.jobs.publish
  assert.equal(job.needs, 'verify')
  assert.equal(job.environment, 'npm-publish')
  assert.equal(job.permissions.contents, 'read')
  assert.equal(job.permissions['id-token'], 'write')
  assert.match(job.if, /!inputs.dry_run/)
  assert.match(job.if, /refs\/heads\/master/)
  const step = job.steps.find((item) => item.run?.includes('--auth-mode oidc'))
  assert.equal(step.env.NODE_AUTH_TOKEN, '')
  assert.equal(step.env.NPM_TOKEN, '')
  assert.match(step.run, /--expected-version "\$EXPECTED_VERSION"/)
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\./)
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps)
      if (step.uses) assert.match(step.uses, /@[a-f0-9]{40}$/)
  }
})

test('the workflow and the local entry use the same publishing command and options', () => {
  const commands = Object.values(workflow.jobs).flatMap((job) =>
    job.steps.map((step) => step.run).filter(Boolean)
  )
  const publishCommands = commands.filter((command) =>
    command.includes('npm run publish')
  )
  assert.equal(publishCommands.length, 2, 'verify and publish both publish locally')
  for (const command of publishCommands)
    assert.match(command, /npm run publish --/)
  const used = new Set()
  for (const command of publishCommands)
    for (const match of command.matchAll(/--[a-z-]+/g)) used.add(match[0])
  for (const option of used)
    assert.ok(
      RELEASE_OPTION_NAMES.includes(option) || option === '--dry-run',
      `${option} must be a supported release option`
    )
  const tagInput =
    workflow.on.workflow_dispatch.inputs.tag
  assert.deepEqual(tagInput.options, ['latest', 'next'])
  assert.equal(tagInput.default, 'latest')
})

test('the publishing job only runs through the OIDC identity and the master branch', () => {
  const publishStep = workflow.jobs.publish.steps.find((step) =>
    step.run?.includes('npm run publish')
  )
  assert.match(publishStep.run, /--auth-mode oidc/)
  assert.doesNotMatch(publishStep.run, /--dry-run/)
  assert.match(workflow.jobs.publish.if, /!inputs\.dry_run/)
})

test('the feature branch checks macOS helper tests and ping independently on both architectures', () => {
  const check = parse(readFileSync(new URL('../../.github/workflows/macos-helper-check.yml',import.meta.url),'utf8'))
  const job = check.jobs.build
  assert.deepEqual(job.strategy.matrix.runner, ['macos-latest', 'macos-15-intel'])
  assert.equal(job.strategy['fail-fast'], false)
  assert.equal(job['runs-on'], '$' + '{{ matrix.runner }}')
  assert.ok(job.steps.some(step => step.env?.BUDINGX_REQUIRE_MAC_HELPER === '1'))
  const release = workflow.jobs['native-macos']
  const upload = release.steps.findIndex(step => step.uses?.startsWith('actions/upload-artifact@'))
  assert.ok(upload > 0)
  assert.deepEqual(job.steps, release.steps.slice(0, upload))
  assert.ok(job.steps.some(step => step.env?.BUDINGX_MACOS_HELPER_TESTS === 'require'))
  assert.ok(job.steps.some(step => step.run?.includes('"op":"ping"')))
})
