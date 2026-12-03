import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createAgentRuntime } from '../../tui/dist/tui/runtime.js'
import { ConfigStore } from '../../tui/dist/storage/config-store.js'
import { createTeamStore } from '../../tui/dist/team/store.js'
import { createMemberWorktree, createReviewCheckout } from '../../tui/dist/team/member.js'

async function fixture(t, sourceHome) {
  const home = sourceHome ?? mkdtempSync(join(tmpdir(), 'budingx-delete-team-'))
  const cwd = join(home, 'repo')
  mkdirSync(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
  git('init', '-q', '-b', 'master')
  git(
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture'
  )
  const runtime = createAgentRuntime({
    home,
    cwd,
    mode: 'full_access',
    sessionId: 'fixture',
    configStore: new ConfigStore(join(home, 'config.json')),
    getConfig: () => ({ model: 'fixture', baseUrl: 'http://127.0.0.1', timeoutMs: 1000 }),
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) }
  })
  const store = createTeamStore({ home })
  t.after(() => {
    runtime.session.dispose()
    if (!sourceHome) rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const teams = runtime.teams
  const team = await teams.createTeam({ name: 'fixture-team' })
  const makeTree = async (name) => createMemberWorktree({ team, memberName: name, home })
  const worker = await makeTree('worker')
  const review = await createReviewCheckout({ team, taskId: 't-1', commit: git('rev-parse', 'HEAD'), home })
  const member = (name, fields) => ({
    id: 'm-' + name,
    name,
    role: 'worker',
    status: 'stopped',
    mode: 'full_access',
    incarnation: 1,
    joinedAt: 1,
    lastSeenAt: 1,
    usage: { tokens: 0, toolUses: 0 },
    ...fields
  })
  await store.updateTeam(team.id, (r) => {
    r.status = 'closed'
    r.members.push(member('worker', { worktree: worker }), member('reviewer', { role: 'reviewer', review }))
  })
  return { store, teams, team, worker, review, home, cwd, git, member, makeTree }
}

test('preview includes dirty files; confirmed team deletion removes only its checkouts and retains branches', async (t) => {
  const { teams, team, worker, review, cwd, git } = await fixture(t)
  writeFileSync(join(worker.path, 'local.txt'), 'private draft\n')
  writeFileSync(join(review.path, 'review.txt'), 'review draft\n')
  await assert.rejects(teams.delete(team.id), /工作树/)
  const preview = await teams.prepareDelete(team.id)
  assert.deepEqual(
    preview.worktrees.map((row) => [row.kind, row.path, row.pendingFiles]),
    [
      ['member', worker.path, 1],
      ['review', review.path, 1]
    ]
  )
  assert.ok(existsSync(worker.path) && existsSync(review.path))
  await teams.delete(team.id, preview)
  assert.ok(!existsSync(worker.path) && !existsSync(review.path))
  assert.ok(existsSync(cwd))
  assert.equal(git('branch', '--list', worker.branch).trim(), worker.branch)
  assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length, 2)
  assert.deepEqual(teams.list(), [])
})

test('changed content or new registrations invalidate confirmation before the first removal', async (t) => {
  const { teams, team, worker, review, store, member, makeTree } = await fixture(t)
  writeFileSync(join(review.path, 'draft.txt'), 'old')
  const before = await teams.prepareDelete(team.id)
  writeFileSync(join(review.path, 'draft.txt'), 'new')
  await assert.rejects(teams.delete(team.id, before), /变|确认|过期/)
  assert.ok(existsSync(worker.path))
  const next = await teams.prepareDelete(team.id)
  const added = await makeTree('later')
  await store.updateTeam(team.id, (r) => r.members.push(member('later', { worktree: added })))
  await assert.rejects(teams.delete(team.id, next), /变|确认|过期/)
  assert.ok(existsSync(worker.path) && existsSync(review.path) && existsSync(added.path))
})

test('primary workspace, other-team ownership and outside-directory registrations are rejected', async (t) => {
  const { teams, team, worker, store, member, home, cwd } = await fixture(t)
  const other = await store.createTeam({
    name: 'other',
    workspaceRoot: cwd,
    originBranch: 'master',
    leadSessionId: 'other'
  })
  await store.updateTeam(other.id, (r) => r.members.push(member('worker', { worktree: worker })))
  await assert.rejects(teams.prepareDelete(team.id), /其他团队|归属|共享/)
  await store.updateTeam(other.id, (r) => r.members.pop())
  for (const path of [cwd, home]) {
    await store.updateTeam(team.id, (r) => {
      r.members[1].worktree.path = path
    })
    await assert.rejects(teams.prepareDelete(team.id), /工作树|工作区/)
  }
  assert.ok(existsSync(worker.path) && existsSync(cwd))
})

test('partial Git failure keeps team recoverable and a fresh preview finishes the remaining checkout', async (t) => {
  const { teams, team, worker, review, git } = await fixture(t)
  const preview = await teams.prepareDelete(team.id)
  git('worktree', 'lock', review.path)
  await assert.rejects(teams.delete(team.id, preview))
  assert.ok(teams.read(team.id))
  git('worktree', 'unlock', review.path)
  const next = await teams.prepareDelete(team.id)
  await teams.delete(team.id, next)
  assert.ok(!existsSync(worker.path) && !existsSync(review.path))
})

test('another working directory under the same home deletes only the chosen closed team', async (t) => {
  const { home, cwd, store, team, worker, review } = await fixture(t)
  const unrelatedCwd = join(home, 'unrelated')
  mkdirSync(unrelatedCwd)
  const other = await store.createTeam({
    name: 'keep-team',
    workspaceRoot: cwd,
    originBranch: 'master',
    leadSessionId: 'other'
  })
  const otherTree = await createMemberWorktree({ team: other, memberName: 'other-worker', home })
  await store.updateTeam(other.id, (record) => {
    record.members.push({
      ...record.members[0],
      id: 'm-other-worker',
      name: 'other-worker',
      role: 'worker',
      status: 'idle',
      worktree: otherTree
    })
  })
  const runtime = createAgentRuntime({
    home,
    cwd: unrelatedCwd,
    mode: 'full_access',
    sessionId: 'other-session',
    configStore: new ConfigStore(join(home, 'other-config.json')),
    getConfig: () => ({ model: 'fixture', baseUrl: 'http://127.0.0.1', timeoutMs: 1000 }),
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) }
  })
  t.after(() => runtime.session.dispose())
  const preview = await runtime.teams.prepareDelete(team.id)
  await runtime.teams.delete(team.id, preview)
  assert.ok(!existsSync(worker.path) && !existsSync(review.path))
  assert.ok(existsSync(cwd) && existsSync(unrelatedCwd))
  assert.ok(existsSync(otherTree.path))
  assert.equal(store.readTeam(other.id).id, other.id)
})

test('reviewers sharing the same registered detached checkout produce one deletion target', async (t) => {
  const { teams, team, store, member, review } = await fixture(t)
  await store.updateTeam(team.id, (record) => {
    record.members.push(member('second-reviewer', { role: 'reviewer', review: { ...review } }))
  })
  const preview = await teams.prepareDelete(team.id)
  assert.equal(preview.worktrees.filter((x) => x.path === review.path).length, 1)
  await teams.delete(team.id, preview)
  assert.ok(!existsSync(review.path))
})

test('confirm from within a team checkout cannot delete the requester’s active workspace', async (t) => {
  const { home, worker, review, team } = await fixture(t)
  const runtime = createAgentRuntime({
    home,
    cwd: worker.path,
    mode: 'full_access',
    configStore: new ConfigStore(join(home, 'current-config.json')),
    getConfig: () => ({ model: 'fixture', baseUrl: 'http://127.0.0.1', timeoutMs: 1000 }),
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) }
  })
  t.after(() => runtime.session.dispose())
  await assert.rejects(runtime.teams.prepareDelete(team.id), /工作区|工作树/)
  assert.ok(existsSync(worker.path) && existsSync(review.path))
})

test('replacement checkout at the same approved path and commit invalidates confirmation', async (t) => {
  const { teams, team, review, worker, git } = await fixture(t)
  const preview = await teams.prepareDelete(team.id)
  git('worktree', 'remove', review.path)
  git('worktree', 'add', '--detach', review.path, review.commit)
  await assert.rejects(teams.delete(team.id, preview), /变|确认|过期/)
  assert.ok(existsSync(worker.path) && existsSync(review.path))
})


test('Windows 8.3 home alias accepts only the confirmed registered worktrees', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-delete-team-short-path-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const realHome = realpathSync.native(home)
  const shortHome = execFileSync('cmd.exe', [
    '/d', '/c', 'for %I in ("%BUDINGX_TEST_LONG_PATH%") do @echo %~sI'
  ], {
    env: { ...process.env, BUDINGX_TEST_LONG_PATH: realHome },
    encoding: 'utf8',
    windowsVerbatimArguments: true,
    windowsHide: true
  }).trim()
  if (shortHome.toLowerCase() === realHome.toLowerCase()) {
    t.skip('this Windows volume did not generate an 8.3 alias')
    return
  }
  assert.equal(realpathSync.native(shortHome), realHome)
  const { teams, team, worker, review, git } = await fixture(t, shortHome)
  writeFileSync(join(worker.path, 'unsaved.txt'), 'unsaved text\n')
  await assert.rejects(teams.delete(team.id), /确认/)
  const preview = await teams.prepareDelete(team.id)
  assert.equal(preview.worktrees.find(tree => tree.kind === 'member').pendingFiles, 1)
  await assert.rejects(teams.delete(team.id, { ...preview, token: 'wrong-token' }), /确认/)
  assert.ok(existsSync(worker.path) && existsSync(review.path))
  await teams.delete(team.id, preview)
  assert.ok(!existsSync(worker.path) && !existsSync(review.path))
  assert.equal(git('branch', '--list', worker.branch), worker.branch)
})

test('a worktree-shaped link to an external directory cannot enter a deletion preview', async (t) => {
  const { teams, team, store, worker, home, review } = await fixture(t)
  const external = join(home, 'external')
  mkdirSync(external)
  const sentinel = join(external, 'keep.txt')
  writeFileSync(sentinel, 'not a team checkout\n')
  const alias = join(dirname(worker.path), 't-aliased-worker')
  symlinkSync(external, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await store.updateTeam(team.id, (record) => {
    record.members[1].worktree.path = alias
  })
  await assert.rejects(teams.prepareDelete(team.id), /目录|工作树/)
  assert.ok(existsSync(sentinel) && existsSync(worker.path) && existsSync(review.path))
})


test('a managed worktree root changed to a junction or symlink invalidates confirmation', async (t) => {
  const { teams, team, worker, home } = await fixture(t)
  const preview = await teams.prepareDelete(team.id)
  const root = dirname(worker.path)
  const moved = join(home, 'moved-checkouts')
  renameSync(root, moved)
  symlinkSync(moved, root, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(teams.delete(team.id, preview), /根目录|确认/)
  assert.ok(existsSync(worker.path))
  assert.equal(teams.read(team.id).status, 'closed')
})
