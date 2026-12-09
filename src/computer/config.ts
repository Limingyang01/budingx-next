// SP013 §9：~/.budingx/computer.json 的读写与安全默认。
// 配置损坏时返回安全默认（无授权）并给出警告，不阻断产品启动；未知字段保留。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writePrivateFile } from '../storage/private-file.js'
import { dataRoot } from '../storage/paths.js'

export type ComputerAppGrant = {
  id: string
  kind: 'exe' | 'aumid'
  persisted: boolean
}

export type ComputerConfig = {
  schemaVersion: 1
  enabled: boolean
  allowedApps: ComputerAppGrant[]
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
    allowedApps: [],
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
  const merged = {
    ...raw,
    schemaVersion: 1,
    enabled: config.enabled,
    allowedApps: config.allowedApps,
    deniedApps: config.deniedApps,
    highImpactPatterns: config.highImpactPatterns,
    screenshot: config.screenshot,
    helper: config.helper,
    safety: config.safety
  }
  writePrivateFile(computerConfigPath(home), `${JSON.stringify(merged, null, 2)}\n`)
}
