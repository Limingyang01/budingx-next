import { parseArgs } from 'node:util'
import { z } from 'zod'
import { writeJsonAtomic } from '../storage/atomic.js'
import { ProjectMemory, type MemoryMutationResult, type MemoryRead } from '../storage/project-memory.js'
import { active } from '../storage/memory-format.js'
import { loadSnapshot } from '../storage/memory-files.js'
import { validSessionId } from '../storage/session-store.js'
import { configureMemory, memorySettings, scopeSchema, withMemoryLock } from './memory-settings.js'

const help = [
  'budingx memory [status | list | read --id ID | export] [scope options]',
  'budingx memory write --title TITLE --body BODY [--tag TAG] [--reference REF] [--expires-at ISO] [scope options]',
  'budingx memory update --id ID --title TITLE --body BODY [--tag TAG] [--reference REF] [--expires-at ISO] --confirm [scope options]',
  'budingx memory delete|restore|purge --id ID --confirm [scope options]',
  'budingx memory config [--global --confirm] [--enabled on|off] [--auto-write on|off] [--recall on|off]',
  '                      [--mode stable|refresh|per-turn] [--max-tokens 64..65536]',
  '                      [--enable-scope SCOPE | --disable-scope SCOPE]',
  'budingx memory config [--agent-scopes LIST|none] [--team-scopes LIST|none]',
  'Each read-only grant applies to this project only and defaults to none.',
  'LIST is a comma-separated subset of project,session,repository,worktree,daily.',
  'Scope options: --scope project|session|repository|worktree|daily|global (default project).',
  'Use --session ID for session. Project uses the current directory.',
  'For daily only, --date YYYY-MM-DD selects a local calendar day through today (default today).',
  'Use a future ISO date or timestamp with timezone for --expires-at.',
  'Global access and enabling global require --confirm. Purge is permanent.',
  'Export replaces the private JSON snapshot for this scope. Editing or deleting invalidates it.'
].join('\n')

export const dailyDate = z.iso.date().describe('Local YYYY-MM-DD for daily scope only. Defaults to today.')
export const isoTime = z.union([z.iso.date(), z.iso.datetime({ offset: true })])

export function validateDailyDate(scope: unknown, date: unknown): void {
  if (date === undefined) return
  if (scope !== 'daily') throw new Error('date requires daily scope')
  if (!dailyDate.safeParse(date).success) throw new Error('Expected date YYYY-MM-DD')
}

export function validateExpiration(expiresAt?: string): void {
  if (expiresAt === undefined) return
  if (!isoTime.safeParse(expiresAt).success) throw new Error('Invalid expiresAt. Use an ISO date or timestamp with timezone')
  if (Date.parse(expiresAt) <= Date.now()) throw new Error('memoryExpired: expiresAt must be in the future')
}

function requireConfirmation(confirmed?: boolean) {
  if (!confirmed) throw new Error('Explicit --confirm required')
}

function onOff(value: string) {
  if (value === 'on' || value === 'off') return value === 'on'
  throw new Error('Expected on or off')
}

function grant(value: string) {
  return value.trim() === 'none' ? [] : [...new Set(value.split(',').map(scope => scope.trim()))]
}

function config(args: string[], root: string) {
  const { values } = parseArgs({
    args, options: {
      enabled: { type: 'string' }, 'auto-write': { type: 'string' }, recall: { type: 'string' },
      mode: { type: 'string' }, 'max-tokens': { type: 'string' },
      'enable-scope': { type: 'string' }, 'disable-scope': { type: 'string' },
      'agent-scopes': { type: 'string' }, 'team-scopes': { type: 'string' },
      global: { type: 'boolean' }, confirm: { type: 'boolean' }
    }
  })
  const enable = values['enable-scope']
  const disable = values['disable-scope']
  if (enable !== undefined && disable !== undefined) throw new Error('Choose one scope operation')
  const scope = enable ?? disable
  const patch = {
    ...(values.enabled !== undefined && { enabled: onOff(values.enabled) }),
    ...(values.recall !== undefined && { recall: onOff(values.recall) }),
    ...(values['auto-write'] !== undefined && { autoWrite: onOff(values['auto-write']) }),
    ...(values.mode !== undefined && { mode: values.mode }),
    ...(values['max-tokens'] !== undefined && { maxTokens: Number(values['max-tokens']) }),
    ...(values['agent-scopes'] !== undefined && { agentScopes: grant(values['agent-scopes']) }),
    ...(values['team-scopes'] !== undefined && { teamScopes: grant(values['team-scopes']) }),
    ...(scope !== undefined && { scopes: { [scope]: enable !== undefined } })
  }
  if (Object.keys(patch).length) {
    if (values.global || enable === 'global') requireConfirmation(values.confirm)
    configureMemory(undefined, values.global ? undefined : root, patch)
  }
  const { agentScopes, teamScopes, ...settings } = memorySettings(undefined, root)
  // Preserve the original config response for projects without delegation.
  if (agentScopes.length || teamScopes.length || 'agentScopes' in patch || 'teamScopes' in patch)
    return { ...settings, agentScopes, teamScopes }
  return settings
}

function entries(read: MemoryRead) {
  if (read.corrupt) throw new Error('memoryCorrupt')
  return read.entries
}

// The injection index is budgeted. Count the entire active catalog without
// opening topics, and distinguish a corrupt catalog from an empty one.
export function memoryStatus(store: ProjectMemory) {
  try {
    return { path: store.path, entries: store.count(), corrupt: false }
  } catch (error) {
    if (error instanceof Error && error.message.includes('memoryCorrupt')) {
      return { path: store.path, entries: 0, corrupt: true }
    }
    throw new Error('memoryReadFailed: could not count active entries')
  }
}

export function readMemoryEntry(store: ProjectMemory, id: string) {
  let entry
  try {
    entry = store.get(id)
  } catch (error) {
    if (error instanceof Error && error.message.includes('memoryCorrupt')) throw new Error('memoryCorrupt')
    throw new Error('memoryReadFailed: could not read the requested topic')
  }
  if (!entry) throw new Error('memoryNotFound: memory entry not found')
  return entry
}

function exportMemory(store: ProjectMemory) {
  const path = store.path + '.export.json'
  // Use the same lock and path as ProjectMemory's retirement of managed exports.
  return withMemoryLock(store.path, () => {
    const data = entries(store.read())
    writeJsonAtomic(path, { scope: store.scopeName, entries: data })
    return { path, count: data.length }
  })
}

function changed(result: MemoryMutationResult) {
  if (!result.ok) throw new Error(result.code + ': ' + result.message)
  return result.entry
}

function manage([command = 'status', ...args]: string[]) {
  const root = process.cwd()
  if (command === 'config') return config(args, root)
  const { values } = parseArgs({
    args, options: {
      scope: { type: 'string', default: 'project' }, session: { type: 'string' },
      date: { type: 'string' }, 'expires-at': { type: 'string' },
      confirm: { type: 'boolean' }, id: { type: 'string' },
      title: { type: 'string' }, body: { type: 'string' },
      tag: { type: 'string', multiple: true }, reference: { type: 'string', multiple: true }
    }
  })
  const scope = scopeSchema.parse(values.scope)
  validateDailyDate(scope, values.date)
  const expiresAt = values['expires-at']
  if (expiresAt !== undefined && command !== 'write' && command !== 'update') {
    throw new Error('Use --expires-at with write or update')
  }
  if (scope === 'session' ? !validSessionId(values.session ?? '') : values.session !== undefined) {
    throw new Error('Use --session ID only with --scope session')
  }
  const settings = memorySettings(undefined, root)
  if (scope === 'global') {
    requireConfirmation(values.confirm)
    if (settings.disabledScopes.includes(scope)) throw new Error('Global memory disabled')
  }
  const now = new Date().toISOString()
  const store = new ProjectMemory({
    projectRoot: root, sessionId: values.session, date: values.date, now: () => now
  }, scope)
  const { id, title, body } = values
  if (command === 'status') return { scope, ...memoryStatus(store), settings }
  if (command === 'list') {
    const summaries = loadSnapshot(store.path, scope, notes => notes
      .map(note => note.entry)
      .filter(entry => active(entry, now))
      .map(({ id, title, source, author, updatedAt, tags }) => ({ id, title, source, author, updatedAt, tags })))
    return { scope, entries: summaries }
  }
  if (command === 'export') return exportMemory(store)
  if (command === 'read') {
    if (!id) throw new Error('Expected --id')
    return { entry: readMemoryEntry(store, id) }
  }
  if (command !== 'write') requireConfirmation(values.confirm)
  if (command === 'write' || command === 'update') {
    if (!title?.trim() || !body?.trim()) throw new Error('Expected --title and --body')
    if (command === 'update' && !id) throw new Error('Expected --id')
    if (command === 'write' && id !== undefined) throw new Error('Use update with --id')
    validateExpiration(expiresAt)
    const meta = { author: 'user' as const, source: 'memory-cli', tags: values.tag, references: values.reference, expiresAt }
    const entry = changed(id ? store.update(id, title, body, meta) : store.write(title, body, meta))
    return { entry }
  }
  if (!id) throw new Error('Expected --id')
  if (command === 'delete') return { id: changed(store.remove(id)).id }
  if (command === 'restore') return { id: changed(store.restore(id)).id }
  if (command === 'purge') return { id: changed(store.purge(id)).id }
  throw new Error('Unknown memory command. See budingx memory --help')
}

export function runMemoryManager(args: string[]): number {
  try {
    if (args[0] === '--help' || args[0] === 'help') console.log(help)
    else console.log(JSON.stringify(manage(args), null, 2))
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Memory operation failed'
    console.error(message)
    return 1
  }
}
