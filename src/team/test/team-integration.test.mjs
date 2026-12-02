// SP011 T8 · 团队合并、成员工作树回收与审查工作树回收（plan T8；design §8.4–8.6）。
// 真实 git 仓库；删除必须经过预览、身份复核与显式授权。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createMemberWorktree,
  createReviewCheckout,
  createTeamStore,
  executeTeamMemberRemoval,
  executeTeamMerge,
  executeTeamReviewRemoval,
  prepareTeamMemberRemoval,
  prepareTeamMerge,
  prepareTeamReviewRemoval,
  TeamError
} from '../../tui/dist/team/index.js'

function git(cwd, args, allowFailure = false) {
  try {
    return execFileSync('git', ['--no-optional-locks', ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        HOME: cwd
      }
    }).trimEnd()
  } catch (error) {
    if (allowFailure) return undefined
    throw error
  }
}

function makeRepo() {
  const base = mkdtempSync(join(tmpdir(), 'budingx-team-merge-'))
  const repo = join(base, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '-b', 'main'])
  // The production merge subprocess does not inherit the fixture helper's environment.
  git(repo, ['config', '--local', 'user.name', 'SP011 Fixture'])
  git(repo, ['config', '--local', 'user.email', 'fixture@example.test'])
  writeFileSync(join(repo, 'base.txt'), 'v1\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'init'])
  const home = join(base, 'home')
  mkdirSync(home)
  return {
    base,
    repo,
    home,
    cleanup: () => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

function assertTeamError(code) {
  return (error) => {
    assert.ok(error instanceof TeamError, `expected TeamError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

async function makeFixture(env) {
  const store = createTeamStore({ home: env.home })
  const created = await store.createTeam({
    name: 'merge', leadSessionId: 'lead', workspaceRoot: env.repo, originBranch: 'main'
  })
  const worktree = await createMemberWorktree({ team: created, memberName: 'worker', home: env.home })
  await store.updateTeam(created.id, (team) => {
    team.members.push({
      id: 'm-worker', name: 'worker', role: 'worker', status: 'idle', mode: 'workspace_edit',
      incarnation: 1, worktree, joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
    })
  })
  const team = store.readTeam(created.id)
  return { store, teamId: created.id, team, worktree }
}

async function submitAndVerify(fixture, options = {}) {
  const { store, teamId, worktree } = fixture
  const created = await store.createTask(teamId, { subject: options.subject ?? 'feature', createdBy: 'm-lead' })
  const claimed = await store.claimTask(teamId, created.id, 'm-worker')
  const file = options.file ?? `feature-${created.id}.txt`
  writeFileSync(join(worktree.path, file), options.content ?? 'feature\n')
  if (options.modifyBase) writeFileSync(join(worktree.path, 'base.txt'), options.modifyBase)
  git(worktree.path, ['add', '.'])
  git(worktree.path, ['commit', '-qm', 'member work'])
  const commit = git(worktree.path, ['rev-parse', 'HEAD'])
  await store.submitTask(teamId, created.id, 'm-worker', claimed.lease.id, {
    id: `sub-${created.id}`,
    summary: 'implemented',
    commit,
    branch: worktree.branch,
    tests: [{ command: 'node --test x', exitCode: 0 }]
  })
  if (options.verify !== false) {
    await store.verifyTask(teamId, created.id, 'm-lead', {
      submissionId: `sub-${created.id}`,
      verdict: 'accepted',
      evidence: 'reviewed and tests pass',
      command: 'node --test x',
      exitCode: 0
    })
  }
  return { taskId: created.id, commit }
}

test('T8-1 合并预览与执行：成员提交进入主分支并记录事件', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { taskId, commit } = await submitAndVerify(fixture, { file: 'feature.txt' })
    const preview = await prepareTeamMerge(fixture.store, fixture.teamId, taskId)
    assert.equal(preview.source.head, commit)
    assert.equal(preview.source.branch, fixture.worktree.branch)
    assert.equal(preview.target.branch, 'main')
    assert.ok(preview.stat.includes('feature.txt'), preview.stat)
    assert.equal(preview.verification.by, 'm-lead')

    const merged = await executeTeamMerge(fixture.store, fixture.teamId, taskId, preview)
    assert.equal(merged.source.head, commit)
    assert.ok(existsSync(join(env.repo, 'feature.txt')))
    assert.ok(git(env.repo, ['log', '--oneline']).includes('member work'))
    assert.ok(fixture.store.readEvents(fixture.teamId).some((event) => event.type === 'task_merged'))
  } finally {
    env.cleanup()
  }
})

test('T8-2 合并前置：未核验、目标脏、源脏分别拒绝', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const unverified = await submitAndVerify(fixture, { verify: false, subject: 'unverified' })
    await assert.rejects(
      prepareTeamMerge(fixture.store, fixture.teamId, unverified.taskId),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )

    const dirtyTarget = await submitAndVerify(fixture, { subject: 'dirty target' })
    writeFileSync(join(env.repo, 'untracked.txt'), 'dirty\n')
    await assert.rejects(prepareTeamMerge(fixture.store, fixture.teamId, dirtyTarget.taskId))
    git(env.repo, ['clean', '-fd'])

    const dirtySource = await submitAndVerify(fixture, { subject: 'dirty source' })
    writeFileSync(join(fixture.worktree.path, 'pending.txt'), 'pending\n')
    await assert.rejects(prepareTeamMerge(fixture.store, fixture.teamId, dirtySource.taskId))
  } finally {
    env.cleanup()
  }
})

test('T8-3 合并冲突：安全停下、保留冲突状态、不自动收尾', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { taskId } = await submitAndVerify(fixture, { modifyBase: 'member version\n' })
    writeFileSync(join(env.repo, 'base.txt'), 'main version\n')
    git(env.repo, ['add', '.'])
    git(env.repo, ['commit', '-qm', 'main change'])
    await assert.rejects(executeTeamMerge(fixture.store, fixture.teamId, taskId), /合并冲突|合并尚未完成/)
    assert.ok(existsSync(join(env.repo, '.git', 'MERGE_HEAD')))
  } finally {
    env.cleanup()
  }
})

test('T8-7 核验后源提交变化：拒绝合并', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { taskId } = await submitAndVerify(fixture, { subject: 'moved head' })
    writeFileSync(join(fixture.worktree.path, 'after-verify.txt'), 'late\n')
    git(fixture.worktree.path, ['add', '.'])
    git(fixture.worktree.path, ['commit', '-qm', 'late commit'])
    await assert.rejects(
      prepareTeamMerge(fixture.store, fixture.teamId, taskId),
      /已变化/
    )
  } finally {
    env.cleanup()
  }
})

test('T8-4 成员工作树回收：残留计数、缺授权拒绝、授权后只删目标', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { taskId, commit } = await submitAndVerify(fixture, { subject: 'remove me', file: 'feature.txt' })
    await executeTeamMerge(fixture.store, fixture.teamId, taskId)
    writeFileSync(join(fixture.worktree.path, 'leftover.txt'), 'leftover\n')
    writeFileSync(join(fixture.worktree.path, 'base.txt'), 'v2\n')
    git(fixture.worktree.path, ['add', 'base.txt'])
    git(fixture.worktree.path, ['commit', '-qm', 'unmerged follow-up'])

    const preview = await prepareTeamMemberRemoval(fixture.store, fixture.teamId, 'worker')
    assert.equal(preview.path, fixture.worktree.path)
    assert.ok(preview.pendingFiles >= 1)
    assert.ok(preview.unmergedCommits >= 1)
    assert.equal(preview.head, git(fixture.worktree.path, ['rev-parse', 'HEAD']))

    await assert.rejects(
      executeTeamMemberRemoval(fixture.store, fixture.teamId, 'worker', {
        authorizationId: 'auth-1', discardChanges: false
      }),
      /--discard|未提交/
    )
    await assert.rejects(
      executeTeamMemberRemoval(fixture.store, fixture.teamId, 'worker', {
        authorizationId: 'auth-2', discardChanges: true, expected: { head: commit }
      }),
      assertTeamError('WORKTREE_CONFLICT')
    )

    const removed = await executeTeamMemberRemoval(fixture.store, fixture.teamId, 'worker', {
      authorizationId: 'auth-3', discardChanges: true, expected: preview
    })
    assert.equal(removed.path, preview.path)
    assert.ok(!existsSync(fixture.worktree.path))
    const branches = git(env.repo, ['branch', '--list', fixture.worktree.branch])
    assert.equal(branches, '')
    assert.equal(fixture.store.readTeam(fixture.teamId).members.find((m) => m.id === 'm-worker').worktree, undefined)
    assert.ok(fixture.store.readEvents(fixture.teamId).some((event) => event.type === 'worktree_removed'))
    assert.ok(existsSync(join(env.repo, 'feature.txt')))
  } finally {
    env.cleanup()
  }
})

test('T8-5 运行中成员或持租约成员拒绝回收', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    await fixture.store.updateTeam(fixture.teamId, (team) => {
      team.members.find((m) => m.id === 'm-worker').status = 'running'
    })
    await assert.rejects(
      prepareTeamMemberRemoval(fixture.store, fixture.teamId, 'worker'),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
    await fixture.store.updateTeam(fixture.teamId, (team) => {
      team.members.find((m) => m.id === 'm-worker').status = 'idle'
    })
    const created = await fixture.store.createTask(fixture.teamId, { subject: 'leased', createdBy: 'm-lead' })
    await fixture.store.claimTask(fixture.teamId, created.id, 'm-worker')
    await assert.rejects(
      prepareTeamMemberRemoval(fixture.store, fixture.teamId, 'worker'),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
  } finally {
    env.cleanup()
  }
})

test('T8-6 审查工作树回收：预览、提交复核、残留授权', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { commit } = await submitAndVerify(fixture, { subject: 'review removal' })
    const review = await createReviewCheckout({
      team: fixture.store.readTeam(fixture.teamId), taskId: 't-1', commit, home: env.home
    })
    await fixture.store.updateTeam(fixture.teamId, (team) => {
      team.members.find((m) => m.id === 'm-worker').review = review
    })
    writeFileSync(join(review.path, 'review-note.txt'), 'dirty\n')

    const preview = await prepareTeamReviewRemoval(fixture.store, fixture.teamId, 'worker')
    assert.equal(preview.path, review.path)
    assert.equal(preview.commit, commit)
    assert.equal(preview.pendingFiles, 1)

    await assert.rejects(
      executeTeamReviewRemoval(fixture.store, fixture.teamId, 'worker', {
        authorizationId: 'r-1', discardChanges: false
      }),
      /--discard|未提交/
    )
    await assert.rejects(
      executeTeamReviewRemoval(fixture.store, fixture.teamId, 'worker', {
        authorizationId: 'r-2', discardChanges: true, expectedCommit: '0'.repeat(40)
      }),
      assertTeamError('WORKTREE_CONFLICT')
    )
    const removed = await executeTeamReviewRemoval(fixture.store, fixture.teamId, 'worker', {
      authorizationId: 'r-3', discardChanges: true, expected: preview
    })
    assert.equal(removed.path, review.path)
    assert.ok(!existsSync(review.path))
    assert.equal(fixture.store.readTeam(fixture.teamId).members.find((m) => m.id === 'm-worker').review, undefined)
    assert.ok(fixture.store.readEvents(fixture.teamId).some((event) => event.type === 'review_removed'))
  } finally {
    env.cleanup()
  }
})

test('T8 合并确认后目标 HEAD 变化时保留原 Git 状态', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { taskId } = await submitAndVerify(fixture)
    const preview = await prepareTeamMerge(fixture.store, fixture.teamId, taskId)
    writeFileSync(join(env.repo, 'unrelated.txt'), 'new target state\n')
    git(env.repo, ['add', '.'])
    git(env.repo, ['commit', '-qm', 'advance target during confirmation'])
    const targetHead = git(env.repo, ['rev-parse', 'HEAD'])

    await assert.rejects(
      executeTeamMerge(fixture.store, fixture.teamId, taskId, preview),
      assertTeamError('WORKTREE_CONFLICT')
    )
    assert.equal(git(env.repo, ['rev-parse', 'HEAD']), targetHead)
    assert.ok(!existsSync(join(env.repo, 'feature-' + taskId + '.txt')))
  } finally {
    env.cleanup()
  }
})

test('T8 丢弃回收确认后同一未提交文件内容变化时保留成员工作树', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const draft = join(fixture.worktree.path, 'draft.txt')
    writeFileSync(draft, 'first\n')
    const preview = await prepareTeamMemberRemoval(fixture.store, fixture.teamId, 'worker')
    writeFileSync(draft, 'later\n')

    await assert.rejects(
      executeTeamMemberRemoval(fixture.store, fixture.teamId, 'worker', {
        authorizationId: 'member-confirm', discardChanges: true, expected: preview
      }),
      assertTeamError('WORKTREE_CONFLICT')
    )
    assert.ok(existsSync(draft))
    assert.equal(git(fixture.worktree.path, ['branch', '--show-current']), fixture.worktree.branch)
  } finally {
    env.cleanup()
  }
})

test('T8 丢弃回收确认后同一未提交文件内容变化时保留审查工作树', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    const { taskId, commit } = await submitAndVerify(fixture)
    const review = await createReviewCheckout({
      team: fixture.store.readTeam(fixture.teamId), taskId, commit, home: env.home
    })
    await fixture.store.updateTeam(fixture.teamId, (team) => {
      team.members.find((member) => member.id === 'm-worker').review = review
    })
    const draft = join(review.path, 'draft.txt')
    writeFileSync(draft, 'first\n')
    const preview = await prepareTeamReviewRemoval(fixture.store, fixture.teamId, 'worker')
    writeFileSync(draft, 'later\n')

    await assert.rejects(
      executeTeamReviewRemoval(fixture.store, fixture.teamId, 'worker', {
        authorizationId: 'review-confirm', discardChanges: true, expected: preview
      }),
      assertTeamError('WORKTREE_CONFLICT')
    )
    assert.ok(existsSync(draft))
  } finally {
    env.cleanup()
  }
})

test('T8 成员 ID 优先于之前成员的同名别称', async () => {
  const env = makeRepo()
  try {
    const fixture = await makeFixture(env)
    await fixture.store.updateTeam(fixture.teamId, (team) => {
      team.members.splice(1, 0, {
        id: 'm-m-worker', name: 'm-worker', role: 'worker', status: 'idle', mode: 'workspace_edit',
        incarnation: 1, joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
      })
    })
    const preview = await prepareTeamMemberRemoval(fixture.store, fixture.teamId, 'm-worker')
    assert.equal(preview.memberId, 'm-worker')
    assert.equal(preview.path, fixture.worktree.path)
  } finally {
    env.cleanup()
  }
})
