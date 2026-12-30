import { randomUUID } from 'node:crypto'
import { discoverModelMetadata, discoverModels } from '../provider/openai.js'
import {
  createProfile, mergeSources, normalizeBaseUrl, profileCredentialBinding, profileCredentialRef,
  startupProfile, updateProfile, type ResolvedConfig
} from '../storage/profiles.js'
import type { CredentialsFile } from '../storage/credentials.js'
import type { ConfigFile, ModelProfile } from '../storage/config-store.js'
import type { CommandContext } from './commands.js'

type Stores = Pick<CommandContext, 'configStore' | 'credentialStore' | 'getConfig' | 'setConfig'>
type SessionModelConfig = ResolvedConfig & { apiKeyFromEnv?: boolean }

const QWEN_PAY_AS_YOU_GO = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
const QWEN_TOKEN_PLAN = 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'

export const providerTemplates: { name: string; baseUrl: string; suggested?: string[] }[] = [
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  { name: 'Qwen / 百炼按量付费', baseUrl: QWEN_PAY_AS_YOU_GO, suggested: ['qwen-plus', 'qwen-flash'] },
  { name: 'Qwen / 百炼 Token Plan', baseUrl: QWEN_TOKEN_PLAN, suggested: ['auto'] },
  { name: 'Kimi / 月之暗面', baseUrl: 'https://api.moonshot.cn/v1' },
  { name: 'GLM / 智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', suggested: ['glm-5.3'] },
  { name: '火山方舟 / 豆包', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
  { name: '硅基流动 / SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1' },
  { name: 'MiniMax（中国站）', baseUrl: 'https://api.minimax.cn/v1', suggested: ['MiniMax-M3.1-Flash', 'MiniMax-M3'] },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { name: 'Custom', baseUrl: '' }
]

export type ModelDraft = {
  id?: string
  modelIds?: string[]
  updatedAt?: string
  label: string
  baseUrl: string
  model: string
  apiKey: string
  tools: boolean
  /**
   * SP009 0.9.1 LC-02：用户填写的自定义上下文窗口（token）。
   * 空字符串＝自动解析（环境变量 → 档案 → 服务端元数据 → 默认）。
   */
  contextWindow?: string
  /**
   * SP009 0.9.1 LC-01：拉取模型列表时服务端报告的上下文窗口，按模型 id 索引。
   */
  discoveredContextWindows?: Record<string, number>
}

function profileConfig(profile: ModelProfile, credentialStore?: Stores['credentialStore']) {
  return {
    baseUrl: profile.baseUrl,
    model: profile.model,
    apiKey: credentialStore?.get(profileCredentialRef(profile), profileCredentialBinding(profile)) ?? '',
    profileId: profile.id,
    protocol: profile.protocol,
    vision: profile.capabilities.vision
  }
}

function sameEndpoint(saved: string, current: string): boolean {
  if (saved === current) return true
  try {
    return normalizeBaseUrl(saved) === normalizeBaseUrl(current)
  } catch {
    return false
  }
}

function matchesProfile(profile: ModelProfile, config: ResolvedConfig): boolean {
  return profile.id === config.profileId && profile.model === config.model && sameEndpoint(profile.baseUrl, config.baseUrl)
}

export function activeProfile(file: ConfigFile, config: ResolvedConfig): ModelProfile | undefined {
  return file.models.find(profile => matchesProfile(profile, config))
}

export function uniqueModelMatch(file: ConfigFile, config: ResolvedConfig): ModelProfile | undefined {
  const matches = file.models.filter(profile => profile.model === config.model &&
    (profile.protocol ?? 'openai') === (config.protocol ?? 'openai') && sameEndpoint(profile.baseUrl, config.baseUrl))
  return matches.length === 1 ? matches[0] : undefined
}

export function resolveStartupConfig(
  stored: ConfigFile,
  credentialStore: Stores['credentialStore'],
  args: string[],
  env: NodeJS.ProcessEnv
): SessionModelConfig {
  const profile = startupProfile(stored)
  const file = profile && profileConfig(profile, env.BUDINGX_API_KEY ? undefined : credentialStore)
  const config: SessionModelConfig = mergeSources({ args, env, file })
  if (!profile) return config
  if (matchesProfile(profile, config)) {
    if (env.BUDINGX_API_KEY) config.apiKeyFromEnv = true
    return config
  }
  delete config.profileId
  delete config.vision
  if (!sameEndpoint(profile.baseUrl, config.baseUrl)) {
    config.apiKey = env.BUDINGX_API_KEY ?? ''
    delete config.protocol
  }
  return config
}

function selectionConfig(stores: Stores, profile: ModelProfile): SessionModelConfig {
  const current: SessionModelConfig = stores.getConfig()
  const keepEnvKey = current.apiKeyFromEnv && matchesProfile(profile, current)
  const selected = profileConfig(profile, keepEnvKey ? undefined : stores.credentialStore)
  return {
    ...current,
    ...selected,
    apiKey: keepEnvKey ? current.apiKey : selected.apiKey,
    apiKeyFromEnv: keepEnvKey,
    source: keepEnvKey ? current.source : 'file'
  }
}

export function selectProfile(stores: Stores, profile: ModelProfile) {
  const next = selectionConfig(stores, profile)
  stores.configStore.update(file => {
    const latest = activeProfile(file, next)
    if (!latest || latest.updatedAt !== profile.updatedAt || profileCredentialRef(latest) !== profileCredentialRef(profile))
      throw new Error('Profile changed; reopen it before selecting')
    file.defaultModelId = latest.id
  })
  stores.setConfig(next)
}

function checkedKey(key: string): string {
  const trimmed = key.trim()
  if (/[\x00-\x20\x7f]/.test(trimmed) || trimmed.length > 4096) {
    throw new Error('Invalid API key')
  }
  return trimmed
}

/**
 * SP009 0.9.1 LC-02：解析用户填写的上下文窗口。
 * undefined＝未触碰（沿用档案/自动）；空串＝清除（恢复自动）；否则必须为正整数。
 */
function parseContextWindowInput(value: string | undefined): number | null | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 10_000_000) {
    throw new Error('Context window must be a positive integer (tokens)')
  }
  return parsed
}

function draftConnection(stores: Stores, draft: ModelDraft) {
  const baseUrl = normalizeBaseUrl(draft.baseUrl.trim())
  const profile = draft.id ? stores.configStore.load().models.find((item) => item.id === draft.id) : undefined
  const apiKey = checkedKey(draft.apiKey)
    || (profile ? stores.credentialStore.get(profileCredentialRef(profile), profileCredentialBinding(profile, baseUrl)) : undefined)
    || ''
  return { baseUrl, apiKey }
}

export async function loadModelIds(ctx: CommandContext, draft: ModelDraft, signal: AbortSignal) {
  const { baseUrl, apiKey } = draftConnection(ctx, draft)
  const host = new URL(baseUrl).hostname
  const isQwenCompatible = baseUrl.endsWith('/compatible-mode/v1') &&
    (host.endsWith('.maas.aliyuncs.com') || /^(?:cn-hongkong\.)?dashscope(?:-[a-z]+)?\.aliyuncs\.com$/.test(host))
  const isTokenPlan = host === new URL(QWEN_TOKEN_PLAN).hostname
  const nativeQwenList = isQwenCompatible && !isTokenPlan &&
    (host.endsWith('.maas.aliyuncs.com') || host === 'dashscope-us.aliyuncs.com')
  const url = new URL(nativeQwenList
    ? baseUrl.replace(/\/compatible-mode\/v1$/, '/api/v1') + '/models?capabilities=TG&page_size=100'
    : baseUrl + '/models')
  if (host === 'api.siliconflow.cn') url.searchParams.set('sub_type', 'chat')
  const request = ctx.discoverModels ?? discoverModels
  try {
    const models = await request(url.toString(), apiKey, { signal })
    // SP009 0.9.1 LC-01：同时拉取服务端报告的上下文窗口（大窗口模型据此调高预算）。
    const contextWindows = await discoverContextWindows(ctx, url.toString(), apiKey, signal)
    return {
      models,
      suggested: false,
      ...(Object.keys(contextWindows).length > 0 ? { contextWindows } : {})
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (signal.aborted || !/^HTTP (404|405|501)$/.test(message)) throw error
    const suggestions = providerTemplates.find((template) => template.baseUrl ===
      (isQwenCompatible && !isTokenPlan ? QWEN_PAY_AS_YOU_GO : baseUrl)
    )?.suggested
    if (!suggestions) throw error
    return { models: suggestions, suggested: true }
  }
}

/**
 * 读取服务端报告的上下文窗口。失败不影响模型列表本身（窗口只是增强信息）。
 */
async function discoverContextWindows(
  ctx: CommandContext,
  url: string,
  apiKey: string,
  signal: AbortSignal
): Promise<Record<string, number>> {
  const request = ctx.discoverModelMetadata ?? discoverModelMetadata
  try {
    const metadata = await request(url, apiKey, { signal })
    const result: Record<string, number> = {}
    for (const item of metadata) {
      if (item.contextWindow !== undefined) result[item.id] = item.contextWindow
    }
    return result
  } catch {
    return {}
  }
}

function nextLabel(model: string, names: Set<string>): string {
  const label = model.slice(0, 64)
  if (!names.has(label)) return label
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`
    const candidate = label.slice(0, 64 - suffix.length) + suffix
    if (!names.has(candidate)) return candidate
  }
}

function persistProfiles(
  stores: Stores,
  file: ConfigFile,
  changeCredentials?: (credentials: CredentialsFile) => void
) {
  const previous = changeCredentials ? stores.credentialStore.load() : undefined
  if (previous && changeCredentials) {
    const next = structuredClone(previous)
    changeCredentials(next)
    stores.credentialStore.save(next)
  }
  try {
    stores.configStore.save(file)
  } catch (error) {
    if (previous) stores.credentialStore.save(previous)
    throw error
  }
}

export function saveModel(stores: Stores, draft: ModelDraft, use: boolean): ModelProfile {
  const file = stores.configStore.load()
  const firstSave = file.models.length === 0
  const activeId = activeProfile(file, stores.getConfig())?.id
  const old = draft.id ? file.models.find((model) => model.id === draft.id) : undefined
  if (draft.id && !old) throw new Error('Model profile no longer exists')
  if (old && draft.updatedAt && old.updatedAt !== draft.updatedAt) throw new Error('Profile changed; reopen it before saving')
  if (old && draft.modelIds?.length) throw new Error('Only new profiles support multiple model IDs')
  const baseUrl = normalizeBaseUrl(draft.baseUrl.trim())
  const oldRef = old ? profileCredentialRef(old) : undefined
  const members = old ? file.models.filter((item) => profileCredentialRef(item) === oldRef) : []
  if (old && members.some((member) => member.baseUrl !== old.baseUrl)) {
    throw new Error('Shared provider configuration has inconsistent endpoints')
  }
  const sameModel = new Map(members.map((item) => [item.model, item]))
  const models = new Set([draft.model.trim(), ...(draft.modelIds ?? []).map((item) => item.trim())])
  const primaryModel = draft.model.trim()
  if (!primaryModel) throw new Error('Model name is required')

  const names = new Set(file.models.filter((item) => item.id !== old?.id).map((item) => item.label))
  const label = draft.label.trim() || nextLabel(primaryModel, names)
  const alreadyExists = sameModel.get(primaryModel)
  if (old && alreadyExists && alreadyExists.id !== old.id) throw new Error('This model already belongs to the provider configuration')
  const input = { baseUrl, model: primaryModel, label, tools: draft.tools }
  if (names.has(label)) throw new Error('A profile with that label already exists')
  // SP009 0.9.1 LC-01/02：自定义窗口优先，其次服务端发现值，最后沿用档案现值。
  const customWindow = parseContextWindowInput(draft.contextWindow)
  const discovered = draft.discoveredContextWindows ?? {}
  const primaryWindow = customWindow !== undefined
    ? customWindow
    : (discovered[primaryModel] ?? old?.contextWindow)
  const primary = old
    ? updateProfile(old, { ...input, contextWindow: primaryWindow })
    : createProfile({ ...input, contextWindow: primaryWindow ?? undefined })
  names.add(primary.label)

  const additions: ModelProfile[] = []
  for (const model of models) {
    if (model === primaryModel || sameModel.has(model)) continue
    const name = nextLabel(model, names)
    const addWindow = typeof customWindow === 'number' ? customWindow : discovered[model]
    additions.push(createProfile({ baseUrl, model, label: name, tools: draft.tools, contextWindow: addWindow }))
    names.add(name)
  }

  const affected = new Map(members.map((item) => [item.id, item]))
  affected.set(primary.id, primary)
  for (const item of additions) affected.set(item.id, item)
  const ref = oldRef ?? (affected.size > 1 ? 'group:' + randomUUID() : primary.id)
  const key = checkedKey(draft.apiKey)
  const stamp = new Date().toISOString()
  const next = Array.from(affected.values(), (item) => ({
    ...item,
    apiKeyRef: ref,
    baseUrl,
    updatedAt: stamp
  }))
  const saved = next.find((item) => item.id === primary.id)!
  const updated = new Map(next.map((item) => [item.id, item]))
  const existing = new Set(file.models.map((item) => item.id))
  file.models = [
    ...file.models.map((item) => updated.get(item.id) ?? item),
    ...next.filter((item) => !existing.has(item.id))
  ]
  if (use) file.defaultModelId = saved.id
  else if (firstSave) file.defaultModelId = null

  const binding = profileCredentialBinding(saved)
  const bindingChanged = old && profileCredentialBinding(old) !== binding
  persistProfiles(stores, file, key || bindingChanged ? (credentials) => {
    if (bindingChanged) {
      delete credentials.keys[ref]
      if (credentials.hosts) delete credentials.hosts[ref]
    }
    if (key) {
      credentials.keys[ref] = key
      credentials.hosts = { ...credentials.hosts, [ref]: binding }
    }
  } : undefined)
  const active = use ? saved : activeId ? updated.get(activeId) : undefined
  if (active) stores.setConfig(selectionConfig(stores, active))
  return saved
}

export function removeModel(stores: Stores, id: string, replacementId?: string) {
  const file = stores.configStore.load()
  const profile = file.models.find((model) => model.id === id)
  if (!profile) throw new Error('Model profile no longer exists')
  const remaining = file.models.filter((model) => model.id !== id)
  const replacement = remaining.find((model) => model.id === replacementId)
  if (replacementId && !replacement) throw new Error('Replacement profile no longer exists')
  const wasActive = activeProfile(file, stores.getConfig())?.id === id
  if (startupProfile(file)?.id === id) file.defaultModelId = replacement?.id ?? null
  file.models = remaining
  const ref = profileCredentialRef(profile)
  const shared = remaining.some((model) => profileCredentialRef(model) === ref)
  persistProfiles(stores, file, shared ? undefined : (credentials) => {
    delete credentials.keys[ref]
    if (credentials.hosts) delete credentials.hosts[ref]
  })
  if (wasActive) {
    if (replacement) stores.setConfig(selectionConfig(stores, replacement))
    else stores.setConfig({
      ...stores.getConfig(), profileId: undefined, model: '', apiKey: '', protocol: undefined, vision: undefined
    })
  }
}
