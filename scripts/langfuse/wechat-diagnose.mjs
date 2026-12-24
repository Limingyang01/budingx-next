// Run from npm in the repository. Do not persist credentials, input, output or raw spans.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toObservations } from './local-receiver.mjs'
import { codeOf, metadataOf, millis, usageOf } from './observation-fields.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fields = ('action stage outcome reason originalErrorCode breakerCode dispatchState engineState engineEvidence engineMechanism engineMode engineRetrySafety engineUnits axTruncation desktopReceipt desktopRecovery ' +
  'desktopPlatform windowRole focusSource focusedSearch filePicker windowTransition foreground mainWindow onScreen ' +
  'conversationState conversationReason conversationDispatched conversationVerified attachmentStage pickerAction attachmentFileReady attachmentBlockedReason inputCheck ' +
  'engineCalled modelRequest visionMode argumentState desktopExecutionOutcome computerOffered openConversationOffered ' +
  'retryCount retryDelayMs retryClass providerDurationMs downloadState downloadCode downloadPublished ' +
  'commandExitCode commandOutcome commandPending').split(' ')
const desktop = event => event.event === 'tool.Computer' || event.event.startsWith('tool.computer_')

function project(row) {
  if (!/^(agent\.run|model\.request|tool\.(Computer|computer_[a-z_]+|Browser|Bash|PowerShell))$/.test(row.name)) return
  const data = { event: row.name, level: ['WARNING','ERROR'].includes(row.level) ? row.level : 'DEFAULT' }
  const meta = metadataOf(row)
  const code = codeOf(row.statusMessage)
  if (code) data.code = code
  for (const key of fields) {
    const value = meta[key]
    if (typeof value === 'boolean' || Number.isSafeInteger(value) ||
        (typeof value === 'string' && /^[a-zA-Z_][a-zA-Z_0-9-]{0,55}$/.test(value))) data[key] = value
  }
  const start = millis(row.startTime)
  const end = millis(row.endTime)
  if (Number.isFinite(start)) data.at = new Date(start).toISOString()
  if (end >= start) data.elapsedMs = end - start
  if (row.name === 'model.request') data.usage = usageOf(row)
  return data
}

export function diagnosticReport(rows, source) {
  const groups = new Map()
  for (const row of rows) {
    const event = project(row)
    if (!event || !row.traceId) continue
    const group = groups.get(row.traceId) ?? []
    group.push(event)
    groups.set(row.traceId, group)
  }
  const runs = [...groups.values()].map(events => events.sort((a,b) => (a.at ?? '').localeCompare(b.at ?? '')))
    .filter(events => events.some(desktop) ||
      (source === 'live' && events.some(e => e.event === 'agent.run')))
    .sort((a,b) => (a[0].at ?? '').localeCompare(b[0].at ?? ''))
    .slice(source === 'existing' ? -1 : -3)
    .map(events => ({
      modelRequests: events.filter(e => e.event === 'model.request').length,
      desktopCalls: events.filter(desktop).length,
      conversationAttempted: events.some(e => e.event === 'tool.Computer' && e.action === 'open_conversation'),
      events
    }))
  return { source, platform: process.platform, arch: process.arch, runs }
}

export async function runDiagnostic(launch) {
  const publicKey = 'pk-lf-' + randomBytes(16).toString('hex')
  const secretKey = 'sk-lf-' + randomBytes(32).toString('hex')
  const auth = 'Basic ' + Buffer.from(publicKey + ':' + secretKey).toString('base64')
  const spans = new Map()
  const server = createServer(async (req,res) => {
    if (req.method !== 'POST' || req.url !== '/api/public/otel/v1/traces' || req.headers.authorization !== auth) {
      res.writeHead(403).end()
      return
    }
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 16_000_000) throw Error('size')
        chunks.push(chunk)
      }
      for (const row of toObservations(JSON.parse(Buffer.concat(chunks).toString('utf8')))) {
        const event = project(row)
        if (!event) continue
        // Keep only the safe projection, even if the client sent a full payload.
        spans.set(row.traceId + ':' + row.id, {
          traceId: row.traceId, name: event.event, startTime: row.startTime, endTime: row.endTime,
          level: event.level, statusMessage: event.code, metadata: event, usageDetails: event.usage
        })
        if (spans.size > 4000) spans.delete(spans.keys().next().value)
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"partialSuccess":{}}')
    } catch { res.writeHead(400).end() }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    await launch({
      BUDINGX_LANGFUSE_ENABLED: '1', BUDINGX_LANGFUSE_CAPTURE_CONTENT: '0', BUDINGX_LANGFUSE_ENV_FILE: '',
      LANGFUSE_BASE_URL: 'http://127.0.0.1:' + server.address().port,
      LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey
    })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
  return diagnosticReport(spans.values(), 'live')
}

async function selfTest(env) {
  const { initializeTracing, tracing, shutdownTracing } = await import('../../src/tui/dist/observability/index.js')
  assert.ok(initializeTracing(env))
  const runtime = tracing()
  const parent = runtime.begin('agent.run', { 'turn.id': 'fixture', 'session.id': 'fixture' })
  const tool = runtime.begin('tool.Computer', {
    'langfuse.observation.metadata.action': 'open_conversation',
    'langfuse.observation.metadata.conversationState': 'ambiguous',
    'langfuse.observation.metadata.conversationVerified': false,
    'langfuse.observation.metadata.title': 'PRIVATE'
  }, parent)
  runtime.end(tool,'error',{code:'BUDINGX_COMPUTER_006'})
  runtime.end(parent,'error')
  await shutdownTracing()
}

async function startTui(env) {
  const child = spawn(process.execPath, ['--env-file-if-exists=.env.e2e.local','src/tui/dist/tui/cli.js'], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...env }
  })
  const [code] = await once(child,'close')
  if (code !== 0) process.exitCode = code ?? 1
}

export async function configuredTracing(file, env = process.env) {
  const { loadTracingEnvironment, TRACING_ENV_KEYS } = await import('../../src/tui/dist/observability/config.js')
  const merged = loadTracingEnvironment(env, file)
  if (!merged.LANGFUSE_PUBLIC_KEY || !merged.LANGFUSE_SECRET_KEY || merged.BUDINGX_LANGFUSE_ENABLED !== '1')
    throw Error('请检查本机追踪开关和项目凭据。')
  return {
    BUDINGX_LANGFUSE_ENV_FILE: '',
    LANGFUSE_BASE_URL: 'http://localhost:3000',
    BUDINGX_LANGFUSE_CAPTURE_CONTENT: '0',
    ...Object.fromEntries(TRACING_ENV_KEYS.filter(k => merged[k] !== undefined).map(k => [k,merged[k]]))
  }
}

async function main() {
  const [mode, ...extra] = process.argv.slice(2)
  if (extra.length || ![undefined,'--self-test','--existing','--configured'].includes(mode))
    throw Error('支持 --self-test、--existing、--configured')
  if (mode === '--configured') {
    const config = join(root,'.runtime/langfuse/agent.env')
    if (!existsSync(config)) throw Error('缺少 agent.env，请先运行 npm run langfuse:init')
    return startTui(await configuredTracing(config))
  }
  if (mode === '--self-test') {
    const report = await runDiagnostic(selfTest)
    const row = report.runs[0]?.events.find(e => e.event === 'tool.Computer')
    assert.equal(row?.conversationState,'ambiguous')
    assert.equal(row.conversationVerified,false)
    assert.ok(!JSON.stringify(report).includes('PRIVATE'))
    console.log('采集链路自检通过。使用合成数据，没有执行真实微信任务。')
    return
  }
  const sha = execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()
  let report
  if (mode === '--existing') {
    const file = join(root,'.runtime/langfuse/local-receiver/observations.json')
    if (!existsSync(file)) throw Error('没有历史观测，请运行 npm run langfuse:wechat')
    let rows
    try { rows = JSON.parse(readFileSync(file,'utf8')) }
    catch { throw Error('历史记录未完整写入或无法读取，请等待接收端落盘后重试。') }
    if (!Array.isArray(rows)) throw Error('无法识别兼容接收端的历史记录格式。')
    report = diagnosticReport(rows,'existing')
    report.repositoryHeadAtExport = sha
  } else {
    console.log('当前提交 '+sha.slice(0,7)+'。请在 TUI 中复现问题，等待回合结束后输入 /exit。')
    report = await runDiagnostic(startTui)
    report.repositoryHeadAtStart = sha
  }
  if (!report.runs.length) throw Error('无可用回合。请确认已完成真实桌面任务，等待回合结束后用 /exit 退出。')
  if (!report.runs.some(run=>run.desktopCalls)) console.warn('已收到回合，但模型没有调用 Computer。请检查报告中的工具可见性。')
  const name = 'wechat-diagnostics-' + Date.now() + '.json'
  const content = JSON.stringify(report,null,2) + '\n'
  for (const directory of [join(homedir(),'Downloads'), homedir()]) {
    const path = join(directory,name)
    try {
      writeFileSync(path,content,{mode:0o600,flag:'wx'})
      console.log('已导出诊断元数据：' + path)
      return
    } catch (error) {
      if (!['ENOENT','EACCES','EPERM'].includes(error.code)) throw error
    }
  }
  throw Error('下载目录与用户主目录均不可写，诊断文件未导出。')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
