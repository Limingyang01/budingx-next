import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { dataRoot } from '../storage/paths.js'
import { isPrivateHost } from '../provider/web-fetch.js'
import { BrowserError } from './errors.js'

const defaults = {
  schemaVersion: 1,
  headless: true,
  executablePath: null as string | null,
  maxSessions: 2,
  maxGlobalSessions: 4,
  idleTimeoutMs: 600_000,
  actionTimeoutMs: 15_000,
  navigationTimeoutMs: 30_000,
  viewport: { width: 1280, height: 800 },
  allowLocalhost: true,
  allowPrivateHosts: false,
  allowedOrigins: [] as string[],
  interactGrantTtlMs: 1_800_000,
  downloads: { deliveryRoot: null as string | null, enabled: true, maxBytes: 67_108_864 },
  uploads: { maxBytes: 26_214_400 },
  artifacts: { retentionDays: 7, maxScreenshotBytes: 8_388_608 },
  screenshot: { modelMaxEdge: 1568, modelMaxBytes: 1_572_864 }
}
export type BrowserConfig = typeof defaults

function invalid(path: string): never {
  throw new BrowserError('BROWSER_CONFIG_INVALID', 'Invalid browser.json field: ' + path)
}

function mergeConfig(base: Record<string, unknown>, input: unknown, path = ''): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid(path || 'root')
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(base, key)) continue
    const current = base[key]
    const field = path + key
    if (field === 'downloads.deliveryRoot') {
      if (value !== null && (typeof value !== 'string' || !isAbsolute(value))) invalid(field)
    } else if (key === 'executablePath') {
      if (value !== null && typeof value !== 'string') invalid(field)
    } else if (Array.isArray(current)) {
      if (
        !Array.isArray(value) ||
        value.some((s) => typeof s !== 'string' || URL.canParse(s) === false || new URL(s).origin !== s)
      )
        invalid(field)
    } else if (current && typeof current === 'object') {
      mergeConfig(current as Record<string, unknown>, value, field + '.')
      continue
    } else if (
      typeof current !== typeof value ||
      (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0 || value > 2147483647))
    )
      invalid(field)
    base[key] = value
  }
}

export function loadBrowserConfig(home?: string): BrowserConfig {
  const config = structuredClone(defaults)
  try {
    mergeConfig(config, JSON.parse(readFileSync(join(dataRoot(home), 'browser.json'), 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (error instanceof BrowserError) throw error
      invalid('root')
    }
  }
  if (config.schemaVersion !== 1) invalid('schemaVersion')
  if (process.env.BUDINGX_BROWSER_EXECUTABLE) config.executablePath = process.env.BUDINGX_BROWSER_EXECUTABLE
  return config
}

export function checkBrowserUrl(input: string, config: BrowserConfig): URL {
  const deny = () => {
    throw new BrowserError('BROWSER_URL_BLOCKED', 'URL blocked by browser policy')
  }
  if (!URL.canParse(input)) return deny()
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return deny()
  if (config.allowedOrigins.length && !config.allowedOrigins.includes(url.origin)) return deny()
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\./.test(host)
  if (local ? !config.allowLocalhost : !config.allowPrivateHosts && isPrivateHost(host)) return deny()
  return url
}
