#!/usr/bin/env node
// SP011 T10 · 三成员确定性端到端（opt-in，不进 npm test）。
// 真实 Git 工作树 + 真实团队存储/监督器；成员动作由脚本固定，验证协调闭环：
// 依赖任务、独立工作树、第三方审查在 detached 工作树运行真实 node:test、合并与主工作区保护。
// 用法：node scripts/team/e2e-three-members.mjs [--run-id <id>] [--keep]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createMemberWorktree,
  createReviewCheckout,
  createTeamStore,
  createTeamSupervisor,
  executeTeamMerge,
  executeTeamReviewRemoval,
  prepareTeamMerge
} from '../../src/tui/dist/team/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..', '..')
const args = process.argv.slice(2)
const runId = args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : `sp011-e2e-${Date.now()}`
const keep = args.includes('--keep')

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function git(cwd, gitArgs) {
  return execFileSync('git', ['--no-optional-locks', ...gitArgs], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      HOME: cwd,
      GIT_AUTHOR_NAME: 'Team E2E',
      GIT_AUTHOR_EMAIL: 'team@example.test',
      GIT_COMMITTER_NAME: 'Team E2E',
      GIT_COMMITTER_EMAIL: 'team@example.test'
    }
  }).trimEnd()
}

function makeRepo(base) {
  const repo = join(base, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'README.md'), '# team e2e\n')
  writeFileSync(join(repo, '.gitignore'), 'dirty-notes.txt\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'init'])
  return repo
}

function commitMemberWork(worktree, files, message) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(worktree, path)), { recursive: true })
    writeFileSync(join(worktree, path), content)
  }
  git(worktree, ['add', '.'])
  git(worktree, ['commit', '-qm', message])
  return git(worktree, ['rev-parse', 'HEAD'])
}

function runNodeTest(cwd) {
  try {
    return execFileSync(process.execPath, ['--test'], { cwd, encoding: 'utf8', stdio: 'pipe' })
  } catch (error) {
    throw new Error(`node --test failed in ${cwd}:\n${error.stdout ?? ''}\n${error.stderr ?? ''}`)
  }
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('waitFor timeout')
}

function fakeHost(behaviors) {
  let settle
  const scheduled = new Set()
  const run = (agentId) => {
    if (scheduled.has(agentId)) return
    const behavior = behaviors[agentId]
    if (!behavior) return
    scheduled.add(agentId)
    queueMicrotask(async () => {
      try {
        const result = await behavior()
        settle?.({ agentId, status: 'completed', tokens: result?.tokens ?? 0, toolUses: result?.toolUses ?? 0 })
      } catch (error) {
        process.stderr.write(`member behavior failed: ${error.stack ?? error}\n`)
        settle?.({ agentId, status: 'failed', tokens: 0, toolUses: 0, text: String(error) })
      }
    })
  }
  return {
    settle: (agentId, result) => settle?.({ agentId, ...result }),
    host: {
      launch: async ({ member }) => {
        const agentId = `agent-${member.id}`
        if (member.name === 'worker-a') run(agentId)
        return { agentId }
      },
      submit: (agentId) => { run(agentId); return true },
      stop: () => true,
      onSettled: (listener) => { settle = listener; return () => { settle = undefined } },
      notify: () => {}
    }
  }
}

async function main() {
  const base = mkdtempSync(join(tmpdir(), 'budingx-sp011-e2e-'))
  const home = join(base, 'home')
  mkdirSync(home)
  const repo = makeRepo(base)
  writeFileSync(join(repo, 'dirty-notes.txt'), 'user work in progress\n')
  const clock = { value: 1_700_000_000_000 }
  const store = createTeamStore({ home, now: () => clock.value })
  const team = await store.createTeam({
    name: 'e2e', leadSessionId: 'lead-session', workspaceRoot: repo, originBranch: 'main',
    limits: { maxMembers: 4, maxRunning: 3, leaseTtlMs: 60_000 }
  })
  const workerAWorktree = await createMemberWorktree({ team, memberName: 'worker-a', home })
  const workerBWorktree = await createMemberWorktree({ team, memberName: 'worker-b', home })
  const addMember = async (id, name, worktree) => store.updateTeam(team.id, (record) => {
    record.members.push({
      id, name, role: 'worker', status: 'idle', mode: 'full_access', incarnation: 1,
      worktree, joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
    })
  })
  await addMember('m-reviewer', 'reviewer', undefined)
  await store.updateTeam(team.id, (record) => {
    record.members.find((member) => member.id === 'm-reviewer').role = 'reviewer'
  })

  let t1
  let t2

  const reviewQueue = []
  const behaviors = {}
  behaviors['agent-m-worker-a'] = async () => {
    await waitFor(() => Boolean(t1 && t2))
    const claimed = await store.claimTask(team.id, t1.id, 'm-worker-a', {
      workspace: { memberId: 'm-worker-a', path: workerAWorktree.path, branch: workerAWorktree.branch }
    })
    const commit = commitMemberWork(workerAWorktree.path, {
      'src/a.txt': 'A\n',
      'test/a.test.mjs': [
        "import { readFileSync } from 'node:fs'",
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('feature A', () => assert.equal(readFileSync('src/a.txt', 'utf8').trim(), 'A'))"
      ].join('\n') + '\n'
    }, 'feature A')
    await store.submitTask(team.id, t1.id, 'm-worker-a', claimed.lease.id, {
      id: 'sub-a', summary: 'feature A implemented',
      commit, branch: workerAWorktree.branch,
      tests: [{ command: 'node --test', exitCode: 0 }]
    })
    reviewQueue.push({ taskId: t1.id, commit })
    await waitFor(() => store.readTask(team.id, t1.id).status === 'done')
    return { tokens: 11, toolUses: 3 }
  }
  behaviors['agent-m-worker-b'] = async () => {
    await waitFor(() => Boolean(t1 && t2))
    const claimed = await store.claimTask(team.id, t2.id, 'm-worker-b', {
      workspace: { memberId: 'm-worker-b', path: workerBWorktree.path, branch: workerBWorktree.branch }
    })
    const commit = commitMemberWork(workerBWorktree.path, {
      'src/b.txt': 'B\n',
      'test/b.test.mjs': [
        "import { readFileSync } from 'node:fs'",
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('feature B', () => assert.equal(readFileSync('src/b.txt', 'utf8').trim(), 'B'))"
      ].join('\n') + '\n'
    }, 'feature B')
    await store.submitTask(team.id, t2.id, 'm-worker-b', claimed.lease.id, {
      id: 'sub-b', summary: 'feature B implemented',
      commit, branch: workerBWorktree.branch,
      tests: [{ command: 'node --test', exitCode: 0 }]
    })
    reviewQueue.push({ taskId: t2.id, commit })
    await waitFor(() => store.readTask(team.id, t2.id).status === 'done')
    return { tokens: 12, toolUses: 3 }
  }

  const fake = fakeHost(behaviors)
  const { host } = fake
  const supervisor = createTeamSupervisor({
    store, host, now: () => clock.value, pollMs: 60_000, heartbeatMs: 5_000, minWakeIntervalMs: 0
  })
  supervisor.start(team.id)
  await supervisor.spawnMember(team.id, { name: 'worker-a', role: 'worker', prompt: 'implement A', worktree: workerAWorktree })
  await supervisor.spawnMember(team.id, { name: 'worker-b', role: 'worker', prompt: 'implement B', worktree: workerBWorktree })
  // worker-b 初始处于空闲，等 t-1 完成后由监督器唤醒。
  fake.settle('agent-m-worker-b', { status: 'completed', tokens: 0, toolUses: 0 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  t1 = await store.createTask(team.id, { subject: 'feature A', createdBy: 'm-lead', assignee: 'm-worker-a' })
  t2 = await store.createTask(team.id, {
    subject: 'feature B', createdBy: 'm-lead', assignee: 'm-worker-b', dependsOn: [t1.id]
  })

  // 第三方审查：为每个提交创建 detached 审查工作树，真实跑 node:test 后再核验。
  let verified = 0
  const reviewAndVerify = async (taskId, submissionId, commit) => {
    const checkout = await createReviewCheckout({
      team: store.readTeam(team.id), taskId, commit, home
    })
    runNodeTest(checkout.path)
    await store.verifyTask(team.id, taskId, 'm-reviewer', {
      submissionId,
      verdict: 'accepted',
      evidence: 'reviewer ran node --test in detached review worktree (exit 0)',
      command: 'node --test',
      exitCode: 0
    })
    await store.updateTeam(team.id, (record) => {
      record.members.find((member) => member.id === 'm-reviewer').review = { taskId, path: checkout.path, commit }
    })
    await executeTeamReviewRemoval(store, team.id, 'm-reviewer', {
      authorizationId: `e2e-review-${taskId}`, discardChanges: true, expectedCommit: commit
    })
    verified += 1
  }

  await waitFor(() => reviewQueue.length === 1, 10_000)
  await reviewAndVerify(t1.id, 'sub-a', reviewQueue[0].commit)
  await store.sendMessage(team.id, { from: 'm-lead', to: 'm-worker-b', text: `${t1.id} 已完成，请执行 ${t2.id}` })
  await supervisor.tick()
  await waitFor(() => reviewQueue.length === 2 && store.readTask(team.id, t2.id).status === 'review', 10_000)
  await reviewAndVerify(t2.id, 'sub-b', reviewQueue[1].commit)

  const mergeA = await prepareTeamMerge(store, team.id, t1.id)
  assert(mergeA.source.head === reviewQueue[0].commit, 'merge A source mismatch')
  await executeTeamMerge(store, team.id, t1.id)
  await executeTeamMerge(store, team.id, t2.id)

  assert(existsSync(join(repo, 'src', 'a.txt')), 'merged A missing')
  assert(existsSync(join(repo, 'src', 'b.txt')), 'merged B missing')
  assert(readFileSync(join(repo, 'dirty-notes.txt'), 'utf8') === 'user work in progress\n', 'dirty origin file changed')
  const mainTest = execFileSync(process.execPath, ['--test'], { cwd: repo, encoding: 'utf8' })
  assert(/# pass 2/.test(mainTest), 'merged tests did not pass')

  const events = store.readEvents(team.id, 200).map((event) => event.type)
  assert(events.includes('task_merged'), 'missing task_merged event')
  assert(events.filter((type) => type === 'task_merged').length === 2, 'expected two merges')

  const summary = {
    runId,
    teamId: team.id,
    members: store.readTeam(team.id).members.map((member) => ({
      id: member.id, role: member.role, status: member.status, worktree: member.worktree?.path
    })),
    tasks: store.listTasks(team.id).map((task) => ({
      id: task.id, status: task.status, verified: task.verification?.verdict, commit: task.submission?.commit
    })),
    reviewsRun: verified,
    merges: events.filter((type) => type === 'task_merged').length,
    originDirtyPreserved: true
  }
  const outDir = join(ROOT, 'artifacts', 'quality-runs', 'SP011', 'e2e', runId)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
  supervisor.dispose()
  if (!keep) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

main().catch((error) => {
  process.stderr.write(`SP011 e2e failed: ${error.stack ?? error}\n`)
  process.exitCode = 1
})
