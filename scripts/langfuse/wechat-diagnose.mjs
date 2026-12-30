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
import { ensureLocalStack } from './dev-stack.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fields = ('action stage outcome reason originalErrorCode breakerCode dispatchState consecutiveSameArgs consecutiveSameError activationPhase spaceState engineState engineEvidence engineMechanism engineMode engineRetrySafety engineUnits axTruncation desktopReceipt desktopRecovery ' +
  'desktopPlatform windowRole focusSource focusedSearch filePicker windowTransition foreground mainWindow preferredWindow onScreen ' +
  'activationGuardMs activationEngineMs activationCheckMs ' +
  'conversationState conversationReason conversationDispatched conversationVerified recipientCheckMs attachmentDispatchMs ' +
  'attachmentStage filePickerState fileResolveState fileSelectionState transferStage pickerAction attachmentFileReady attachmentBlockedReason inputCheck ' +
  'engineCalled modelRequest visionMode argumentState desktopExecutionOutcome computerOffered openConversationOffered ' +
  'retryCount retryDelayMs retryClass providerDurationMs downloadState downloadCode downloadPublished ' +
  'commandExitCode commandOutcome commandPending').split(' ')
const desktop = event => event.event === 'tool.Computer' || event.event.startsWith('tool.computer_')

function projectEfficiency(row, data) {
  const read = key => row.metadata?.[key] ?? row.attributes?.['langfuse.observation.metadata.' + key]
  const fields = read('desktopEfficiencyFields') ?? read('parsedFields')
  if (typeof fields === 'string' && fields.length <= 1024) {
    const names = fields.split(',')
    const safe = ['observeAfter', 'showDiff', 'steps'].filter(name => names.includes(name))
    if (safe.length) data.desktopEfficiencyFields = safe.join(',')
  }
  const mode = read('desktopEfficiencyMode')
  const outcome = read('desktopEfficiencyOutcome')
  if (['run', 'auto_readback', 'explicit_readback', 'batch', 'find'].includes(mode)) data.desktopEfficiencyMode = mode
  if (['completed', 'stopped', 'failed'].includes(outcome)) data.desktopEfficiencyOutcome = outcome
  for (const key of ['desktopEfficiencySteps', 'desktopEfficiencyReadbacks']) {
    const raw = read(key)
    const count = typeof raw === 'string' && /^\d{1,16}$/.test(raw) ? Number(raw) : raw
    if (Number.isSafeInteger(count) && count >= 0) data[key] = count
  }
}

function project(row) {
  if (!/^(agent\.run|model\.request|tool\.(Computer|computer_[a-z_]+|Browser|Bash|PowerShell))$/.test(row.name)) return
  const data = { event: row.name, level: ['WARNING','ERROR'].includes(row.level) ? row.level : 'DEFAULT' }
  const meta = metadataOf(row)
  if (desktop(data)) projectEfficiency(row, data)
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

export async function runDiagnostic(launch, destination) {
  const delivery = { accepted: 0, failed: 0 }
  const exporter = destination && await import('../../src/tui/dist/observability/exporter.js')
  const endpoint = destination && new URL(exporter.TRACES_PATH, destination.LANGFUSE_BASE_URL)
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
      const body = Buffer.concat(chunks).toString('utf8')
      for (const row of toObservations(JSON.parse(body))) {
        const event = project(row)
        if (!event) continue
        // Keep only the safe projection, even if the client sent a full payload.
        spans.set(row.traceId + ':' + row.id, {
          traceId: row.traceId, name: event.event, startTime: row.startTime, endTime: row.endTime,
          level: event.level, statusMessage: event.code, metadata: event, usageDetails: event.usage
        })
        if (spans.size > 4000) spans.delete(spans.keys().next().value)
      }
      if (endpoint) {
        const init = exporter.buildRequestInit(body, destination.LANGFUSE_PUBLIC_KEY, destination.LANGFUSE_SECRET_KEY)
        const accepted = await fetch(endpoint, init).then(response => {
          response.body?.cancel().catch(() => {})
          return response.ok
        }, () => false)
        if (!accepted) {
          delivery.failed++
          res.writeHead(502).end()
          return
        }
        delivery.accepted++
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"partialSuccess":{}}')
    } catch { res.writeHead(400).end() }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    await launch({
      BUDINGX_LANGFUSE_ENABLED: '1', BUDINGX_LANGFUSE_CAPTURE_CONTENT: destination?.BUDINGX_LANGFUSE_CAPTURE_CONTENT ?? '0',
      BUDINGX_LANGFUSE_ENV_FILE: '',
      LANGFUSE_BASE_URL: 'http://127.0.0.1:' + server.address().port,
      LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey
    })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
  const report = diagnosticReport(spans.values(), 'live')
  if (destination) report.langfuse = delivery
  return report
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

async function startTui(env, args = []) {
  const child = spawn(process.execPath, ['--import', './scripts/local-env.mjs', 'src/tui/dist/tui/cli.js', ...args], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...env }
  })
  const [code] = await once(child,'close')
  if (code !== 0) process.exitCode = code ?? 1
}

export async function configuredTracing(file, env = process.env) {
  const { loadTracingEnvironment, TRACING_ENV_KEYS } = await import('../../src/tui/dist/observability/config.js')
  const { isValidBaseUrl } = await import('../../src/tui/dist/observability/runtime.js')
  const merged = loadTracingEnvironment(env, file)
  if (merged.BUDINGX_LANGFUSE_ENABLED === '0') return { BUDINGX_LANGFUSE_ENABLED: '0' }
  if (!merged.LANGFUSE_PUBLIC_KEY || !merged.LANGFUSE_SECRET_KEY || merged.BUDINGX_LANGFUSE_ENABLED !== '1' ||
      !isValidBaseUrl(merged.LANGFUSE_BASE_URL)) return
  return {
    BUDINGX_LANGFUSE_ENV_FILE: '',
    BUDINGX_LANGFUSE_CAPTURE_CONTENT: '0',
    ...Object.fromEntries(TRACING_ENV_KEYS.filter(k => merged[k] !== undefined).map(k => [k,merged[k]])),
    LANGFUSE_BASE_URL: merged.LANGFUSE_BASE_URL || 'http://localhost:3000'
  }
}

async function dev(args) {
  const local = join(root, '.runtime/langfuse/agent.env')
  const file = process.env.BUDINGX_LANGFUSE_ENV_FILE ??
    (existsSync(local) ? local : join(root, '.env.e2e.local'))
  const destination = await configuredTracing(file)
  if (destination?.BUDINGX_LANGFUSE_ENABLED === '0') return startTui(destination, args)
  if (destination) {
    const ready = await ensureLocalStack(destination.LANGFUSE_BASE_URL, {
      managed: file === local && !process.env.LANGFUSE_BASE_URL && existsSync(join(root, '.runtime/langfuse/local.env'))
    })
    console.error(ready ? 'Langfuse 服务可用，退出时汇总上报结果。' :
      'Langfuse 健康检查未通过，仍会尝试上报并保留本地桌面诊断。')
  } else {
    console.error('Langfuse 配置缺失或无效，仅采集本次本地诊断。')
  }
  let sha
  try { sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim() }
  catch { /* Source archives may have no Git metadata. */ }
  let started = false
  try {
    const report = await runDiagnostic(env => {
      started = true
      return startTui(env, args)
    }, destination)
    if (report.langfuse) {
      const { accepted, failed } = report.langfuse
      console.error('Langfuse 上报批次：已接收 ' + accepted + '，失败 ' + failed)
    }
    if (report.runs.some(run => run.desktopCalls)) {
      report.repositoryHeadAtStart = sha
      writeReport(report)
    }
  } catch (error) {
    if (started) throw error
    console.error('本地诊断接收端启动失败，继续启动 TUI。')
    return startTui(destination ?? {}, args)
  }
}

async function main() {
  const [mode, ...extra] = process.argv.slice(2)
  if (mode === '--dev') return dev(extra)
  if (extra.length || !['--self-test','--existing'].includes(mode))
    throw Error('支持 --self-test、--existing、--dev')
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
  const file = join(root,'.runtime/langfuse/local-receiver/observations.json')
  if (!existsSync(file)) throw Error('没有历史观测，请运行 npm run dev')
  let rows
  try { rows = JSON.parse(readFileSync(file,'utf8')) }
  catch { throw Error('历史记录未完整写入或无法读取，请等待接收端落盘后重试。') }
  if (!Array.isArray(rows)) throw Error('无法识别兼容接收端的历史记录格式。')
  const report = diagnosticReport(rows,'existing')
  report.repositoryHeadAtExport = sha
  if (!report.runs.length) throw Error('无可用回合。请确认已完成真实桌面任务，等待回合结束后用 /exit 退出。')
  writeReport(report)
}

function writeReport(report) {
  const name = 'wechat-diagnostics-' + Date.now() + '.json'
  const content = JSON.stringify(report,null,2) + '\n'
  for (const directory of [join(homedir(),'Downloads'), homedir()]) {
    const path = join(directory,name)
    try {
      writeFileSync(path,content,{mode:0o600,flag:'wx'})
      console.error('已导出诊断元数据：' + path)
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
