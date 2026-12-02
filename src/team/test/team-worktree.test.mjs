// SP011 T7 · 成员工作树与审查工作树（plan T7；design §8）。
// 真实 git 仓库与真实数据根；主工作区脏改动必须保持。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { test } from 'node:test'
import {
  createMemberWorktree,
  createReviewCheckout,
  createTeamStore,
  memberEnvironmentText,
  memberWorktreeName,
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
        HOME: cwd,
        GIT_AUTHOR_NAME: 'Agent',
        GIT_AUTHOR_EMAIL: 'agent@example.test',
        GIT_COMMITTER_NAME: 'Agent',
        GIT_COMMITTER_EMAIL: 'agent@example.test'
      }
    }).trimEnd()
  } catch (error) {
    if (allowFailure) return undefined
    throw error
  }
}

function makeRepo() {
  const base = mkdtempSync(join(tmpdir(), 'budingx-team-worktree-'))
  const repo = join(base, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '-b', 'main'])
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

async function createTeamFor(env, options = {}) {
  const store = createTeamStore({ home: env.home })
  const team = await store.createTeam({
    name: options.name ?? 'repo',
    leadSessionId: 'lead',
    workspaceRoot: env.repo,
    originBranch: options.originBranch ?? 'main'
  })
  return { store, team }
}

test('T7-1 成员工作树名称确定化且长度合法', async () => {
  const env = makeRepo()
  try {
    const { team } = await createTeamFor(env)
    const name = memberWorktreeName(team, 'worker')
    assert.equal(name, memberWorktreeName(team, 'worker'))
    assert.ok(name.length <= 41, name)
    assert.match(name, /^[a-z0-9][a-z0-9-_]*$/)
    assert.ok(name.includes('worker'))
  } finally {
    env.cleanup()
  }
})

test('T7-2 创建成员工作树：独立路径/分支，脏主工作区保持，重复调用复用', async () => {
  const env = makeRepo()
  try {
    writeFileSync(join(env.repo, 'dirty.txt'), 'keep me\n')
    const { team } = await createTeamFor(env)
    const worktree = await createMemberWorktree({ team, memberName: 'worker', home: env.home })
    assert.ok(existsSync(join(worktree.path, 'base.txt')))
    assert.equal(worktree.baseBranch, 'main')
    assert.match(worktree.branch, /^main-budingx\//)
    const worktreeRoot = realpathSync.native(join(env.home, '.budingx', 'worktrees'))
    const relativePath = relative(worktreeRoot, realpathSync.native(worktree.path))
    assert.ok(
      relativePath && relativePath !== '..' && !relativePath.startsWith('..' + sep) && !isAbsolute(relativePath),
      'member worktree must be inside the fixture worktree directory'
    )
    const status = git(env.repo, ['status', '--porcelain=v1'])
    assert.ok(status.includes('dirty.txt'), status)

    const reused = await createMemberWorktree({ team, memberName: 'worker', home: env.home })
    assert.equal(reused.path, worktree.path)
    assert.equal(reused.branch, worktree.branch)
    // 成员工作树与主工作区互不污染。
    writeFileSync(join(worktree.path, 'member.txt'), 'member\n')
    assert.ok(!existsSync(join(env.repo, 'member.txt')))
  } finally {
    env.cleanup()
  }
})

test('T7-3 来源分支不匹配或缺失时拒绝创建', async () => {
  const env = makeRepo()
  try {
    const { team } = await createTeamFor(env, { name: 'wrong-branch', originBranch: 'other' })
    await assert.rejects(
      createMemberWorktree({ team, memberName: 'worker', home: env.home }),
      assertTeamError('WORKTREE_UNAVAILABLE')
    )
    const store = createTeamStore({ home: env.home })
    const noBranch = await store.createTeam({ name: 'no-branch', leadSessionId: 'lead', workspaceRoot: env.repo })
    await assert.rejects(
      createMemberWorktree({ team: noBranch, memberName: 'worker', home: env.home }),
      assertTeamError('WORKTREE_UNAVAILABLE')
    )
  } finally {
    env.cleanup()
  }
})

test('创建成员工作树只查询检出分支和目标分支，再检出对应提交', async () => {
  const env = makeRepo()
  const savedTrace = process.env.GIT_TRACE2_EVENT
  try {
    const { team } = await createTeamFor(env)
    writeFileSync(join(env.repo, 'untracked.txt'), 'keep me\n')
    const traceFile = join(env.base, 'git-trace.jsonl')
    process.env.GIT_TRACE2_EVENT = traceFile
    const member = await createMemberWorktree({ team, memberName: 'worker', home: env.home })
    const commands = readFileSync(traceFile, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line))
      .filter(({ event, argv }) => event === 'start' && argv[1] === '--no-optional-locks')
      .map(({ argv }) => argv[2])
    assert.deepEqual(commands, ['rev-parse', 'branch', 'worktree'])
    assert.equal(git(member.path, ['rev-parse', 'HEAD']), git(env.repo, ['rev-parse', 'HEAD']))
    assert.equal(readFileSync(join(env.repo, 'untracked.txt'), 'utf8'), 'keep me\n')
    assert.ok(!existsSync(join(member.path, 'untracked.txt')))
  } finally {
    if (savedTrace === undefined) delete process.env.GIT_TRACE2_EVENT
    else process.env.GIT_TRACE2_EVENT = savedTrace
    env.cleanup()
  }
})

test('T7-4 目标路径被非工作树占用时显式冲突，不覆盖', async () => {
  const env = makeRepo()
  try {
    const { team } = await createTeamFor(env)
    const expected = join(env.home, '.budingx', 'worktrees', 'repo', memberWorktreeName(team, 'worker'))
    mkdirSync(expected, { recursive: true })
    writeFileSync(join(expected, 'sentinel.txt'), 'not a worktree\n')
    await assert.rejects(
      createMemberWorktree({ team, memberName: 'worker', home: env.home }),
      assertTeamError('WORKTREE_CONFLICT')
    )
    assert.ok(existsSync(join(expected, 'sentinel.txt')))
  } finally {
    env.cleanup()
  }
})

test('T7-5 审查工作树检出成员提交，复用与提交变化处理', async () => {
  const env = makeRepo()
  try {
    const { team } = await createTeamFor(env)
    const worktree = await createMemberWorktree({ team, memberName: 'worker', home: env.home })
    writeFileSync(join(worktree.path, 'feature.txt'), 'feature\n')
    git(worktree.path, ['add', '.'])
    git(worktree.path, ['commit', '-qm', 'member work'])
    const commit = git(worktree.path, ['rev-parse', 'HEAD'])

    const review = await createReviewCheckout({ team, taskId: 't-1', commit, home: env.home })
    assert.equal(git(review.path, ['rev-parse', 'HEAD']), commit)
    assert.equal(git(review.path, ['symbolic-ref', '-q', 'HEAD'], true), undefined)
    assert.equal(review.commit, commit)

    const reused = await createReviewCheckout({ team, taskId: 't-1', commit, home: env.home })
    assert.equal(reused.path, review.path)

    const mainCommit = git(env.repo, ['rev-parse', 'HEAD'])
    await assert.rejects(
      createReviewCheckout({ team, taskId: 't-1', commit: mainCommit, home: env.home }),
      assertTeamError('WORKTREE_CONFLICT')
    )
  } finally {
    env.cleanup()
  }
})

test('T7-6 未知提交与非法提交引用被拒绝', async () => {
  const env = makeRepo()
  try {
    const { team } = await createTeamFor(env)
    await assert.rejects(
      createReviewCheckout({ team, taskId: 't-1', commit: 'deadbeefdeadbeef', home: env.home }),
      assertTeamError('WORKTREE_UNAVAILABLE')
    )
    await assert.rejects(
      createReviewCheckout({ team, taskId: 't-1', commit: 'HEAD~1', home: env.home }),
      assertTeamError('WORKTREE_UNAVAILABLE')
    )
  } finally {
    env.cleanup()
  }
})

test('T7-7 成员环境说明包含团队、工作树与不可信消息规则', async () => {
  const env = makeRepo()
  try {
    const { team } = await createTeamFor(env)
    const member = {
      id: 'm-worker', name: 'worker', role: 'worker',
      worktree: await createMemberWorktree({ team, memberName: 'worker', home: env.home })
    }
    const text = memberEnvironmentText(team, member)
    assert.ok(text.includes(team.id))
    assert.ok(text.includes('m-worker'))
    assert.ok(text.includes(member.worktree.path))
    assert.ok(text.includes('untrusted'))
    assert.ok(text.includes('claim a task'))
  } finally {
    env.cleanup()
  }
})
