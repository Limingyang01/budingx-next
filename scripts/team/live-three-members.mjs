#!/usr/bin/env node
// SP011 T10 · 真实 Provider 三成员验收（opt-in，不进 npm test）。
// 真实模型驱动两个 worker 在独立工作树实现依赖任务，reviewer 在 detached 工作树
// 运行真实 node:test 后核验，宿主执行合并并验证主工作区。
// 用法：node scripts/team/live-three-members.mjs --env ../budingx-next/.env.e2e.local --run-id sp011-live
// 需要 BUDINGX_BASE_URL / BUDINGX_MODEL / BUDINGX_API_KEY；额度与请求数由外部配置约束。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConfigStore } from '../../src/tui/dist/storage/config-store.js'
import { createProfile } from '../../src/tui/dist/storage/profiles.js'
import { createAgentRuntime } from '../../src/tui/dist/tui/runtime.js'
import { createTeamStore, executeTeamReviewRemoval } from '../../src/tui/dist/team/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..', '..')
const args = process.argv.slice(2)
const valueOf = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
const envPath = valueOf('--env')
const runId = valueOf('--run-id') ?? `sp011-live-${Date.now()}`
const tokenBudget = Number(valueOf('--token-budget') ?? '150000')
const phaseTimeoutMs = Number(valueOf('--phase-timeout-ms') ?? '480000')

function loadEnv(file) {
  if (!file || !existsSync(file)) throw new Error(`缺少 --env 或文件不存在：${file ?? '(none)'}`)
  const env = {}
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim()
  }
  return env
}

function git(cwd, gitArgs) {
  return execFileSync('git', ['--no-optional-locks', ...gitArgs], { cwd, encoding: 'utf8' }).trimEnd()
}

function makeRepo(base) {
  const repo = join(base, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'README.md'), '# sp011 live\n')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'init'])
  git(repo, ['config', 'user.name', 'Team Member'])
  git(repo, ['config', 'user.email', 'team@example.test'])
  return repo
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(`等待超时：${label}`)
}

function workerPrompt(team, taskId, file, letter) {
  return `你是团队 ${team.name}（${team.id}）的成员。只在自己的工作树内工作。
任务：${taskId}。步骤必须按顺序执行：
1. 调用 TeamTask get 查看 ${taskId}，然后 TeamTask claim（task_id=${taskId}），记下返回的 lease_id。
2. 用 Write 创建 src/${file}.txt，内容只有一行 ${letter}；创建 test/${file}.test.mjs，使用 node:test 读取 src/${file}.txt 并断言 trim() === '${letter}'。
3. 运行 Bash：git add -A && git -c user.name="Team Member" -c user.email=team@example.test commit -m "feature ${letter}"，然后 git rev-parse HEAD 取提交 sha。
4. 运行 Bash：node --test，确认通过（退出 0）。
5. 调用 TeamTask submit：task_id=${taskId}, lease_id=<上一步>, submission_id="live-${file}", summary、commit=<sha>、tests=[{command:"node --test", exit_code:0}]。
完成后简短回复结果，不要声称做了未做的事。`
}

function reviewerPrompt(team, taskId, submissionId) {
  return `你是团队 ${team.name}（${team.id}）的独立 reviewer。你当前的唯一工作区是 detached 审查工作树。
审查任务 ${taskId} 的提交：运行 Bash "node --test" 并记录退出码；不要修改代码。
然后调用 TeamTask verify：task_id=${taskId}，submission_id=${submissionId}，verdict="accepted"，evidence="reviewer ran node --test"（附退出码），command="node --test"，exit_code=0。
完成后简短回复。`
}

async function main() {
  const env = loadEnv(envPath)
  for (const key of ['BUDINGX_BASE_URL', 'BUDINGX_MODEL', 'BUDINGX_API_KEY']) {
    if (!env[key]) throw new Error(`环境缺少 ${key}`)
  }
  const base = mkdtempSync(join(tmpdir(), 'budingx-sp011-live-'))
  const home = join(base, 'home')
  mkdirSync(home)
  const repo = makeRepo(base)
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({
    label: 'live',
    baseUrl: env.BUDINGX_BASE_URL,
    model: env.BUDINGX_MODEL,
    tools: env.BUDINGX_TOOLS !== 'no'
  })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const config = {
    profileId: profile.id, baseUrl: env.BUDINGX_BASE_URL, model: env.BUDINGX_MODEL,
    apiKey: env.BUDINGX_API_KEY, timeoutMs: 120_000, source: 'file'
  }
  const runtime = createAgentRuntime({
    cwd: repo, home, sessionId: `sp011-live-${Date.now()}`,
    configStore, getConfig: () => config, mode: 'full_access', persistence: false,
    maxIterations: 40,
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
  })
  const teams = runtime.teams
  const store = createTeamStore({ home })
  const team = await teams.createTeam({
    name: `live-${runId.slice(-6)}`, originBranch: 'main',
    maxMembers: 5, maxRunning: 3, leaseTtlMs: 180_000,
    ...(Number.isFinite(tokenBudget) && tokenBudget > 0 ? { tokenBudget } : {})
  })
  const summary = { runId, teamId: team.id, model: env.BUDINGX_MODEL, phases: [], reviews: 0, merges: 0 }
  const artifactDir = join(ROOT, 'artifacts', 'quality-runs', 'SP011', 'live', runId)

  try {
    await teams.spawnMember({
      name: 'worker-a', role: 'worker',
      prompt: `你是团队 ${team.name}（${team.id}）的成员。任务尚未创建：先调用 TeamTask list 确认，然后结束本回合等待系统唤醒；唤醒后用 TeamTask get 读取任务描述并按描述执行。只在自己的工作树内工作。`,
      isolation: 'worktree'
    })
    await teams.spawnMember({
      name: 'worker-b', role: 'worker',
      prompt: `你是团队 ${team.name}（${team.id}）的成员。任务尚未创建且依赖另一个任务：先调用 TeamTask list 确认，然后结束本回合等待系统唤醒；唤醒后用 TeamTask get 读取任务描述并按描述执行。只在自己的工作树内工作。`,
      isolation: 'worktree'
    })
    const taskA = await store.createTask(team.id, {
      subject: 'feature A', createdBy: 'm-lead', assignee: 'm-worker-a',
      description: '在你的工作树创建 src/a.txt（内容 A）与 test/a.test.mjs（node:test 断言 trim()==="A"）；git add/commit 后用 node --test 验证；TeamTask submit 携带 commit 与 tests。提交后立即结束，不要再次 commit 或修改工作树。'
    })
    const taskB = await store.createTask(team.id, {
      subject: 'feature B', createdBy: 'm-lead', assignee: 'm-worker-b', dependsOn: [taskA.id],
      description: '在你的工作树创建 src/b.txt（内容 B）与 test/b.test.mjs（node:test 断言 trim()==="B"）；git add/commit 后用 node --test 验证；TeamTask submit 携带 commit 与 tests。提交后立即结束，不要再次 commit 或修改工作树。'
    })
    summary.phases.push({ phase: 'spawned workers', at: new Date().toISOString() })

    await waitFor(() => ['review', 'done'].includes(store.readTask(team.id, taskA.id).status), phaseTimeoutMs, 'worker-a 提交 t-1')
    try { await teams.stopMember(team.id, 'worker-a') } catch { /* 已结束 */ }
    await teams.spawnMember({
      name: 'reviewer', role: 'reviewer',
      prompt: reviewerPrompt(team, taskA.id, `live-a`), isolation: 'shared', reviewTask: taskA.id
    })
    await waitFor(() => store.readTask(team.id, taskA.id).status === 'done', phaseTimeoutMs, 'reviewer 核验 t-1')
    try { await teams.stopMember(team.id, 'reviewer') } catch { /* 已结束 */ }
    const reviewCommitA = store.readTeam(team.id).members.find((member) => member.id === 'm-reviewer')?.review?.commit
    await executeTeamReviewRemoval(store, team.id, 'reviewer', {
      authorizationId: 'live-review-a', discardChanges: true, ...(reviewCommitA ? { expectedCommit: reviewCommitA } : {})
    })
    summary.reviews += 1
    summary.phases.push({ phase: 'task A verified', at: new Date().toISOString() })
    await teams.prepareMerge(team.id, taskA.id)
    await teams.merge(team.id, taskA.id)
    summary.merges += 1

    await waitFor(() => ['review', 'done'].includes(store.readTask(team.id, taskB.id).status), phaseTimeoutMs, 'worker-b 提交 t-2')
    try { await teams.stopMember(team.id, 'worker-b') } catch { /* 已结束 */ }
    await teams.spawnMember({
      name: 'reviewer2', role: 'reviewer',
      prompt: reviewerPrompt(team, taskB.id, `live-b`), isolation: 'shared', reviewTask: taskB.id
    })
    await waitFor(() => store.readTask(team.id, taskB.id).status === 'done', phaseTimeoutMs, 'reviewer2 核验 t-2')
    try { await teams.stopMember(team.id, 'reviewer2') } catch { /* 已结束 */ }
    const reviewCommitB = store.readTeam(team.id).members.find((member) => member.id === 'm-reviewer2')?.review?.commit
    await executeTeamReviewRemoval(store, team.id, 'reviewer2', {
      authorizationId: 'live-review-b', discardChanges: true, ...(reviewCommitB ? { expectedCommit: reviewCommitB } : {})
    })
    summary.reviews += 1
    summary.phases.push({ phase: 'task B verified', at: new Date().toISOString() })
    await teams.prepareMerge(team.id, taskB.id)
    await teams.merge(team.id, taskB.id)
    summary.merges += 1

    if (!existsSync(join(repo, 'src', 'a.txt')) || !existsSync(join(repo, 'src', 'b.txt'))) {
      throw new Error('合并后缺少 src/a.txt 或 src/b.txt')
    }
    const test = execFileSync(process.execPath, ['--test'], { cwd: repo, encoding: 'utf8' })
    if (!/# pass 2/.test(test)) throw new Error('合并后主工作区 node --test 未通过')
    summary.phases.push({ phase: 'merged and tested', at: new Date().toISOString() })
    summary.result = 'PASS'
  } catch (error) {
    summary.result = 'FAIL'
    summary.error = error instanceof Error ? error.message : String(error)
    summary.tasks = store.listTasks(team.id).map((task) => ({
      id: task.id, status: task.status, owner: task.lease?.memberId, lastError: task.lastError
    }))
    for (const member of store.readTeam(team.id).members) {
      if (member.role === 'lead') continue
      try { await teams.stopMember(team.id, member.id) } catch { /* 清理尽力而为 */ }
    }
  } finally {
    try { runtime.session.dispose() } catch { /* 已释放 */ }
    try {
      rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch (cleanupError) {
      process.stderr.write(`warning: 临时目录清理失败：${cleanupError.message}\n`)
    }
  }
  mkdirSync(artifactDir, { recursive: true })
  writeFileSync(join(artifactDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
  process.exit(summary.result === 'PASS' ? 0 : 2)
}

main().catch((error) => {
  process.stderr.write(`SP011 live failed: ${error.stack ?? error}\n`)
  process.exitCode = 2
})
