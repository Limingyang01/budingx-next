import { dirname, join } from 'node:path'
import { z } from 'zod'
import { writeJsonAtomic } from '../storage/atomic.js'
import { checkDirectory, readBounded } from '../storage/memory-io.js'
import { MemoryFileLock } from '../storage/memory-lock.js'
import { dataRoot } from '../storage/paths.js'
import { projectKeyOf, type MemoryScope } from '../storage/project-memory.js'

export const memoryScopes = ['project', 'session', 'global', 'repository', 'worktree', 'daily'] as const
export const scopeSchema = z.enum(memoryScopes)
const delegatedScopes = z.array(scopeSchema.exclude(['global'])).max(5)
const layerSchema = z.object({
  enabled: z.boolean(),
  autoWrite: z.boolean(),
  recall: z.boolean(),
  mode: z.enum(['stable', 'refresh', 'per-turn']),
  maxTokens: z.int().min(64).max(65536),
  agentScopes: delegatedScopes,
  teamScopes: delegatedScopes,
  scopes: z.partialRecord(scopeSchema, z.boolean())
}).partial().strict()
type SettingsLayer = z.infer<typeof layerSchema>
type MemorySettings = Required<Omit<SettingsLayer, 'scopes'>> & { disabledScopes: MemoryScope[] }

function settingsFile(home: string | undefined, root?: string): string {
  const base = join(dataRoot(home), 'memory')
  return root === undefined ? join(base, 'settings.json') : join(base, 'settings', projectKeyOf(root) + '.json')
}

export function withMemoryLock<T>(file: string, change: () => T): T {
  const lock = new MemoryFileLock(file)
  const result = lock.acquire()
  if (!result.acquired) throw new Error(result.code)
  try {
    return change()
  } finally {
    lock.release()
  }
}

function readLayer(file: string): SettingsLayer {
  checkDirectory(dirname(file))
  const content = readBounded(file, 16384)
  if (content === undefined) return {}
  try {
    return layerSchema.parse(JSON.parse(content.replace(/^\uFEFF/, '')))
  } catch {
    throw new Error('Invalid memory settings in ' + file)
  }
}

export function memorySettings(home: string | undefined, projectRoot: string): MemorySettings {
  const defaults = { enabled: true, autoWrite: true, recall: true, mode: 'stable' as const, maxTokens: 2048 }
  try {
    const user = readLayer(settingsFile(home))
    const project = readLayer(settingsFile(home, projectRoot))
    const { enabled, autoWrite, recall, mode, maxTokens } = { ...defaults, ...user, ...project }
    const disabledScopes = memoryScopes.filter(scope =>
      !(project.scopes?.[scope] ?? user.scopes?.[scope] ?? (scope !== 'global')))
    // Delegation is local to this exact project. A user-wide layer cannot grant access.
    return {
      enabled, autoWrite, recall, mode, maxTokens, disabledScopes,
      agentScopes: project.agentScopes ?? [], teamScopes: project.teamScopes ?? []
    }
  } catch {
    return {
      ...defaults, enabled: false, autoWrite: false, recall: false, disabledScopes: [...memoryScopes],
      agentScopes: [], teamScopes: []
    }
  }
}

export function configureMemory(home: string | undefined, projectRoot: string | undefined, patch: unknown): void {
  const parsed = layerSchema.safeParse(patch)
  if (!parsed.success) throw new Error('Invalid memory settings (mode, scope or maxTokens)')
  if (projectRoot === undefined && (parsed.data.agentScopes || parsed.data.teamScopes)) {
    throw new Error('Agent and team memory grants require a project. Omit --global.')
  }
  const file = settingsFile(home, projectRoot)
  withMemoryLock(file, () => {
    const current = readLayer(file)
    const next = { ...current, ...parsed.data, scopes: { ...current.scopes, ...parsed.data.scopes } }
    writeJsonAtomic(file, next)
  })
}
