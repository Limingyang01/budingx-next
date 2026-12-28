import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { ToolImage } from '../core/tools.js'
import { deriveModelPng, imageDimensions } from '../imaging/png.js'
import { appendPrivateLine, ensurePrivateDirectory, writePrivateFile } from '../storage/private-file.js'
import type { Cdp } from './cdp.js'
import type { BrowserConfig } from './config.js'
import { BrowserError } from './errors.js'
import { downloadResource, stageUpload } from './transfers.js'

type Input = Record<string, unknown>
type Context = {
  page: {
    readonly url: string
    readonly documentVersion?: number
    resolveFileInput(input: Input, signal: AbortSignal): Promise<{ objectId: string }>
    downloadUrl(input: Input, signal: AbortSignal): Promise<string>
  }
  cdp: Pick<Cdp, 'send'>
  sessionId: string
  pageId: string
  signal: AbortSignal
  checkUrl(input: string): URL
  validateUpload(input: string): string | Promise<string>
  beforeDispatch?: () => void
  callId?: string
  deferDelivery?: boolean
}

function safeUrl(value: string) {
  if (!URL.canParse(value)) return ''
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) ? url.origin + url.pathname : ''
}

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function capture(config: BrowserConfig, directory: string, input: Input, ctx: Context) {
  const documentVersion = ctx.page.documentVersion
  const pageUrl = ctx.page.url
  const options: Record<string, unknown> = { format: 'png', fromSurface: true }
  if (input.full_page) {
    const metrics = await ctx.cdp.send('Page.getLayoutMetrics', {}, ctx.sessionId)
    const { width, height } = metrics.cssContentSize
    if (
      !Number.isFinite(width * height) ||
      width < 1 ||
      height < 1 ||
      height > 20_000 ||
      width * height > 32_000_000
    ) {
      throw new BrowserError('BROWSER_SCREENSHOT_TOO_LARGE', 'Full-page capture exceeds the raster budget')
    }
    options.clip = { x: 0, y: 0, width, height, scale: 1 }
    options.captureBeyondViewport = true
  }
  ctx.signal.throwIfAborted()
  ctx.beforeDispatch?.()
  const result = await ctx.cdp.send('Page.captureScreenshot', options, ctx.sessionId)
  ctx.signal.throwIfAborted()
  if (ctx.page.documentVersion !== documentVersion || ctx.page.url !== pageUrl) {
    throw new BrowserError('BROWSER_STALE_REF', 'Page changed before screenshot capture finished')
  }
  if (
    typeof result.data !== 'string' ||
    result.data.length > Math.ceil(config.artifacts.maxScreenshotBytes / 3) * 4
  ) {
    throw new BrowserError('BROWSER_SCREENSHOT_TOO_LARGE', 'Screenshot exceeds the evidence limit')
  }
  const original = Buffer.from(result.data, 'base64')
  const size = imageDimensions(original)
  if (!size || !size.width || !size.height)
    throw new BrowserError('BROWSER_CDP_FAILED', 'Chromium did not return a PNG')
  if (original.length > config.artifacts.maxScreenshotBytes) {
    throw new BrowserError('BROWSER_SCREENSHOT_TOO_LARGE', 'Screenshot exceeds the evidence limit')
  }
  const artifactId = randomUUID()
  const path = join(ensurePrivateDirectory(join(directory, 'artifacts')), artifactId + '.png')
  const temp = path + '.partial'
  try {
    await writeFile(temp, original, { mode: 0o600, flag: 'wx', signal: ctx.signal })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
  const artifact = { artifactId, path, ...size, bytes: original.length, sha256: digest(original) }
  try {
    const model = deriveModelPng(
      original,
      Math.min(1568, config.screenshot.modelMaxEdge),
      Math.min(1_572_864, config.screenshot.modelMaxBytes)
    )
    const dimensions = imageDimensions(model)!
    const image: ToolImage = {
      mediaType: 'image/png',
      data: model.toString('base64'),
      ...dimensions,
      caption: 'Browser screenshot ' + artifactId
    }
    return {
      artifact: {
        ...artifact,
        modelImage: { ...dimensions, sha256: digest(model), derived: model !== original }
      },
      images: [image]
    }
  } catch (error) {
    return { artifact, note: 'Model image omitted: ' + (error as Error).message }
  }
}

async function upload(config: BrowserConfig, directory: string, input: Input, ctx: Context) {
  const origin = ctx.checkUrl(ctx.page.url).origin
  if (typeof input.path !== 'string')
    throw new BrowserError('BROWSER_UPLOAD_DENIED', 'A workspace file is required')
  const staged = await stageUpload({
    inputPath: input.path,
    profile: join(directory, 'profile'),
    limit: config.uploads.maxBytes,
    signal: ctx.signal,
    validate: ctx.validateUpload
  })
  try {
    const { objectId } = await ctx.page.resolveFileInput(input, ctx.signal)
    try {
      ctx.signal.throwIfAborted()
      if (ctx.checkUrl(ctx.page.url).origin !== origin)
        throw new BrowserError('BROWSER_STALE_REF', 'Upload page origin changed')
      ctx.beforeDispatch?.()
      await ctx.cdp.send('DOM.setFileInputFiles', { files: [staged.snapshot], objectId }, ctx.sessionId)
    } finally {
      await ctx.cdp.send('Runtime.releaseObject', { objectId }, ctx.sessionId).catch(() => {})
    }
    // Chromium can read a selected file later, when the form submits. Profile cleanup owns the snapshot.
    return {
      artifact: { artifactId: randomUUID(), name: staged.name, bytes: staged.bytes, sha256: staged.sha256 }
    }
  } catch (error) {
    await rm(staged.folder, { recursive: true, force: true })
    throw error
  }
}

function clearPartialFiles(directory: string) {
  for (const subdir of ['downloads', 'artifacts']) {
    const folder = join(directory, subdir)
    if (!existsSync(folder) || !lstatSync(folder).isDirectory()) continue
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile() && (entry.name.startsWith('.partial-') || entry.name.endsWith('.png.partial'))) {
        rmSync(join(folder, entry.name), { force: true })
      }
    }
  }
}

export function createArtifactStore(directory: string, config: BrowserConfig, browserPid?: number) {
  ensurePrivateDirectory(directory)
  const manifest = join(directory, 'manifest.jsonl')
  const closed = join(directory, '.closed.json')
  const active = join(directory, '.active.json')
  writePrivateFile(active, JSON.stringify({ ownerPid: process.pid, browserPid }))
  rmSync(closed, { force: true })
  clearPartialFiles(directory)
  let sequence = 0
  if (existsSync(manifest)) {
    for (const line of readFileSync(manifest, 'utf8').split('\n')) {
      if (!line) continue
      try {
        sequence = Math.max(sequence, Number(JSON.parse(line).seq) || 0)
      } catch {
        /* interrupted last line */
      }
    }
  }
  function record(action: string, pageId: string, url: string, callId?: string, artifact?: object) {
    const event = {
      seq: ++sequence,
      action,
      pageId,
      url: safeUrl(url),
      callId,
      at: new Date().toISOString(),
      artifact
    }
    appendPrivateLine(manifest, JSON.stringify(event) + '\n')
    return event
  }
  async function run(
    action: string,
    input: Input,
    ctx: Context
  ): Promise<{ artifact: object; images?: ToolImage[]; note?: string }> {
    const url = ctx.page.url
    const origin = ctx.checkUrl(url).origin
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(config.actionTimeoutMs ?? 15_000)])
    const context = { ...ctx, signal }
    try {
      let result
      if (action === 'screenshot') result = await capture(config, directory, input, context)
      else if (action === 'upload') result = await upload(config, directory, input, context)
      else if (action === 'download') {
        if (!config.downloads.enabled)
          throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Downloads are disabled')
        const target = typeof input.url === 'string' ? input.url : await ctx.page.downloadUrl(input, signal)
        if (ctx.checkUrl(ctx.page.url).origin !== origin)
          throw new BrowserError('BROWSER_STALE_REF', 'Download page origin changed')
        const file = await downloadResource({
          url: target,
          directory: ctx.deferDelivery ? join(directory, 'downloads', randomUUID()) : join(directory, 'downloads'),
          signal,
          origin,
          limit: config.downloads.maxBytes,
          checkUrl: ctx.checkUrl,
          beforeDispatch: ctx.beforeDispatch
        })
        result = { artifact: { artifactId: randomUUID(), ...file } }
        // The session records the final path once publication succeeds.
        if (ctx.deferDelivery) return result
      } else throw new BrowserError('BROWSER_UNSUPPORTED', 'Unknown file action')
      try {
        const evidence = record(action, ctx.pageId, url, ctx.callId, result.artifact)
        return {
          ...result,
          artifact: { ...result.artifact, at: evidence.at, pageId: evidence.pageId, url: evidence.url }
        }
      } catch (error) {
        if ('path' in result.artifact && typeof result.artifact.path === 'string')
          await rm(result.artifact.path, { force: true })
        throw error
      }
    } catch (error) {
      if (ctx.signal.aborted)
        throw new BrowserError('BROWSER_CANCELLED', 'Browser artifact action was cancelled')
      if (signal.aborted) throw new BrowserError('BROWSER_TIMEOUT', 'Browser artifact action timed out')
      if (error instanceof BrowserError) throw error
      throw new BrowserError('BROWSER_ARTIFACT_WRITE_FAILED', (error as Error).message)
    }
  }
  return {
    record,
    run,
    markClosed(now = Date.now()) {
      writePrivateFile(closed, JSON.stringify({ closedAt: now }))
      rmSync(active, { force: true })
    }
  }
}

function processAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function recoverAbandonedRun(directory: string, now: number) {
  const active = join(directory, '.active.json')
  let marker
  try {
    marker = JSON.parse(await readFile(active, 'utf8'))
  } catch {
    return
  }
  if (!marker || processAlive(marker.ownerPid)) return
  clearPartialFiles(directory)
  if (processAlive(marker.browserPid)) return
  await rm(join(directory, 'profile'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  writePrivateFile(join(directory, '.closed.json'), JSON.stringify({ closedAt: now }))
  await rm(active, { force: true })
}

export async function pruneBrowserArtifacts(
  ownerDirectory: string,
  active: ReadonlySet<string>,
  days: number,
  now = Date.now()
) {
  let count = 0
  for (const entry of await readdir(ownerDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const session = resolve(ownerDirectory, entry.name)
    if (active.has(session)) continue
    await recoverAbandonedRun(session, now)
    let closedAt: unknown
    try {
      closedAt = JSON.parse(await readFile(join(session, '.closed.json'), 'utf8')).closedAt
    } catch {
      continue
    }
    if (typeof closedAt !== 'number' || !Number.isFinite(closedAt) || now - closedAt < days * 86_400_000)
      continue
    await rm(session, { recursive: true, force: true })
    count++
  }
  return count
}

/** Sweep only session directories under real owner directories in this browser data root. */
export async function pruneBrowserRoot(browserRoot: string, days: number, now = Date.now()) {
  let removed = 0
  const active = new Set<string>()
  for (const owner of await readdir(browserRoot, { withFileTypes: true })) {
    if (!owner.isDirectory() || !/^[a-z0-9-]{1,100}$/i.test(owner.name)) continue
    try {
      removed += await pruneBrowserArtifacts(join(browserRoot, owner.name), active, days, now)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return removed
}
