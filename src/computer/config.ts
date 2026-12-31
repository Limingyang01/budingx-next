// SP013 §9：~/.budingx/computer.json 的读写与安全默认。
// 配置损坏时返回安全默认（无授权）并给出警告，不阻断产品启动；未知字段保留。
import { existsSync, readFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { writeJsonAtomic, writeTextAtomic } from '../storage/atomic.js'
import { ensurePrivateDirectory } from '../storage/private-file.js'
import { dataRoot } from '../storage/paths.js'
import { withConfigFileLock } from '../storage/config-store.js'
import { DEFAULT_BATCH_LIMIT, isBatchLimit } from './efficiency.js'

export const DESKTOP_TURN_STEPS = 120
export const DESKTOP_TURN_MS = 15 * 60_000

export type ComputerAppGrant = {
  id: string
  kind: 'exe' | 'aumid'
  persisted: boolean
}

export type ComputerConfig = {
  schemaVersion: 1
  enabled: boolean
  batchLimit: number
  allowedApps: ComputerAppGrant[]
  applicationPermissions: { path: string; enabled: boolean; name?: string; localIdentity?: string }[]
  deniedApps: string[]
  highImpactPatterns: string[]
  screenshot: { maxWidth: number; format: 'png'; retentionDays: number }
  helper: { startTimeoutMs: number; actionTimeoutMs: number }
  safety: { requireFullAccess: boolean; allowPersistedGrants: boolean }
}

export type LoadedComputerConfig = {
  config: ComputerConfig
  warnings: string[]
  raw: Record<string, unknown>
}

const DEFAULT_HIGH_IMPACT = [
  '提交', '确认', '支付', '购买', '删除', '安装', '卸载', '发送', '覆盖',
  'Submit', 'Pay', 'Delete', 'Install', 'Uninstall', 'Send'
]

export function defaultComputerConfig(): ComputerConfig {
  return {
    schemaVersion: 1,
    enabled: false,
    batchLimit: DEFAULT_BATCH_LIMIT,
    allowedApps: [],
    applicationPermissions: [],
    deniedApps: [],
    highImpactPatterns: [...DEFAULT_HIGH_IMPACT],
    screenshot: { maxWidth: 1280, format: 'png', retentionDays: 7 },
    helper: { startTimeoutMs: 15000, actionTimeoutMs: 10000 },
    safety: { requireFullAccess: true, allowPersistedGrants: false }
  }
}

export function computerConfigPath(home?: string): string {
  return join(dataRoot(home), 'computer.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Stable application identity; never accept a basename, PID or window handle as an app grant. */
export function computerAppPath(value: unknown, platform: NodeJS.Platform = process.platform): string | undefined {
  if (typeof value !== 'string' || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return undefined
  if (platform === 'darwin') {
    const trimmed = value.trim()
    // 真实 macOS 只接受 POSIX 绝对路径；非 macOS 上的单元测试允许构造临时 .app 夹具路径。
    const posixPath = trimmed.startsWith('/')
    const fixturePath = process.platform !== 'darwin' && /^[A-Za-z]:[\\/]/.test(trimmed)
    if ((!posixPath && !fixturePath) || !/\.app$/i.test(trimmed)) return undefined
    if (fixturePath) return trimmed
    const normalized = posix.normalize(trimmed)
    if (!normalized.startsWith('/') || !/\.app$/i.test(normalized)) return undefined
    return normalized === '/' ? undefined : normalized
  }
  const path = win32.normalize(value)
  if (!/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\)/i.test(path) || !/\.exe$/i.test(path)) return undefined
  return path.toLowerCase()
}

function stringArray(value: unknown, fallback: string[]): string[] | undefined {
  if (value === undefined) return fallback
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) return undefined
  return value.map((item) => item.trim())
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function parseConfig(raw: Record<string, unknown>, warnings: string[]): ComputerConfig {
  const defaults = defaultComputerConfig()
  const config = defaultComputerConfig()
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    warnings.push('computer.json 的 schemaVersion 不是 1，已按安全默认忽略未知版本')
    return config
  }
  if (typeof raw.enabled === 'boolean') config.enabled = raw.enabled
  else if (raw.enabled !== undefined) warnings.push('computer.json enabled 不是布尔值，已用默认值')
  if (isBatchLimit(raw.batchLimit)) config.batchLimit = raw.batchLimit
  else if (raw.batchLimit !== undefined) warnings.push('computer.json batchLimit 必须是 2–20 的整数，已用默认值')

  if (raw.allowedApps !== undefined) {
    if (!Array.isArray(raw.allowedApps)) {
      warnings.push('computer.json allowedApps 不是数组，已清空授权')
    } else {
      const apps: ComputerAppGrant[] = []
      for (const item of raw.allowedApps) {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim()) {
          warnings.push('computer.json allowedApps 含无效项，已忽略')
          continue
        }
        const kind = item.kind === 'aumid' ? 'aumid' : 'exe'
        apps.push({ id: item.id.trim(), kind, persisted: item.persisted === true })
      }
      config.allowedApps = apps
    }
  }

  if (raw.applicationPermissions !== undefined) {
    if (!Array.isArray(raw.applicationPermissions)) warnings.push('computer.json applicationPermissions 不是数组，已清空应用授权')
    else for (const item of raw.applicationPermissions) {
      const path = isRecord(item) ? computerAppPath(item.path) : undefined
      if (!path || !isRecord(item) || typeof item.enabled !== 'boolean') {
        warnings.push('computer.json applicationPermissions 含无效项，已忽略')
        continue
      }
      const existing = config.applicationPermissions.find(app => app.path === path)
      if (existing) existing.enabled = existing.enabled && item.enabled
      else config.applicationPermissions.push({ path, enabled: item.enabled,
        ...(typeof item.localIdentity === 'string' ? { localIdentity: item.localIdentity } : {}),
        ...(typeof item.name === 'string' && item.name.length <= 512 ? { name: item.name } : {}) })
    }
  }

  const denied = stringArray(raw.deniedApps, defaults.deniedApps)
  if (denied) config.deniedApps = denied
  else warnings.push('computer.json deniedApps 含无效项，已用默认值')

  const patterns = stringArray(raw.highImpactPatterns, defaults.highImpactPatterns)
  if (patterns) config.highImpactPatterns = patterns
  else warnings.push('computer.json highImpactPatterns 含无效项，已用默认值')

  if (isRecord(raw.screenshot)) {
    config.screenshot.maxWidth = clampInt(raw.screenshot.maxWidth, 320, 3840, defaults.screenshot.maxWidth)
    config.screenshot.retentionDays = clampInt(raw.screenshot.retentionDays, 0, 365, defaults.screenshot.retentionDays)
    if (raw.screenshot.format !== undefined && raw.screenshot.format !== 'png') {
      warnings.push('computer.json screenshot.format 仅支持 png，已用默认值')
    }
  }
  if (isRecord(raw.helper)) {
    config.helper.startTimeoutMs = clampInt(raw.helper.startTimeoutMs, 1000, 60000, defaults.helper.startTimeoutMs)
    config.helper.actionTimeoutMs = clampInt(raw.helper.actionTimeoutMs, 1000, 60000, defaults.helper.actionTimeoutMs)
  }
  if (isRecord(raw.safety)) {
    if (typeof raw.safety.requireFullAccess === 'boolean') config.safety.requireFullAccess = raw.safety.requireFullAccess
    if (typeof raw.safety.allowPersistedGrants === 'boolean') config.safety.allowPersistedGrants = raw.safety.allowPersistedGrants
  }
  return config
}

export function loadComputerConfig(home?: string): LoadedComputerConfig {
  const file = computerConfigPath(home)
  const warnings: string[] = []
  if (!existsSync(file)) return { config: defaultComputerConfig(), warnings, raw: {} }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    warnings.push('computer.json 无法解析，已使用安全默认（无应用授权）')
    return { config: defaultComputerConfig(), warnings, raw: {} }
  }
  if (!isRecord(raw)) {
    warnings.push('computer.json 顶层不是对象，已使用安全默认（无应用授权）')
    return { config: defaultComputerConfig(), warnings, raw: {} }
  }
  return { config: parseConfig(raw, warnings), warnings, raw }
}

/** 保存已知字段并保留原始未知字段（便于未来版本/手工配置共存）。 */
export function saveComputerConfig(
  config: ComputerConfig,
  raw: Record<string, unknown> = {},
  home?: string
): void {
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1)
    throw new Error('无法覆盖未知版本的 computer.json')
  const oldApps = Array.isArray(raw.allowedApps) ? raw.allowedApps.filter(isRecord) : []
  const oldPermissions = Array.isArray(raw.applicationPermissions)
    ? raw.applicationPermissions.filter(isRecord).filter(item => typeof item.enabled === 'boolean') : []
  const merged = {
    ...raw,
    schemaVersion: 1,
    enabled: config.enabled,
    batchLimit: isBatchLimit(config.batchLimit) ? config.batchLimit : DEFAULT_BATCH_LIMIT,
    allowedApps: config.allowedApps.map(app => ({
      ...oldApps.find(old => old.id === app.id && (old.kind === 'aumid' ? 'aumid' : 'exe') === app.kind), ...app
    })),
    applicationPermissions: config.applicationPermissions.map(app => ({
      ...oldPermissions.find(old => computerAppPath(old.path) === app.path), ...app
    })),
    deniedApps: config.deniedApps,
    highImpactPatterns: config.highImpactPatterns,
    screenshot: { ...(isRecord(raw.screenshot) ? raw.screenshot : {}), ...config.screenshot },
    helper: { ...(isRecord(raw.helper) ? raw.helper : {}), ...config.helper },
    safety: { ...(isRecord(raw.safety) ? raw.safety : {}), ...config.safety }
  }
  const file = computerConfigPath(home)
  ensurePrivateDirectory(dataRoot(home))
  if (existsSync(file) && raw.applicationPermissions === undefined && !existsSync(file + '.bak'))
    writeTextAtomic(file + '.bak', readFileSync(file, 'utf8'))
  writeJsonAtomic(file, merged)
}

/** Re-read only after obtaining the cross-CLI lock so concurrent switches cannot restore stale grants. */
export async function updateComputerConfig(
  mutate: (config: ComputerConfig, raw: Record<string, unknown>) => void,
  home?: string
): Promise<LoadedComputerConfig> {
  return withConfigFileLock(computerConfigPath(home), () => {
    const current = loadComputerConfig(home)
    mutate(current.config, current.raw)
    saveComputerConfig(current.config, current.raw, home)
    return current
  })
}
