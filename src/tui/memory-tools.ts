import {
  createProjectMemory,
  createSessionMemory,
  type MemoryEntry,
  type MemoryScope,
  type ProjectMemory
} from '../storage/project-memory.js'
import { sliceToolOutput, type ToolHandler } from '../core/tools.js'

type MemoryToolOptions = {
  home?: string
  projectRoot: string
  sessionId: () => string
  onChanged?: () => void
}

const scopes: MemoryScope[] = ['project', 'session']

function scopeOf(input: unknown): MemoryScope {
  const value = (input as { scope?: unknown })?.scope
  if (value === 'project' || value === 'session') return value
  throw new Error('scope must be "project" or "session"')
}

function stringField(input: unknown, name: string): string {
  const value = (input as Record<string, unknown>)?.[name]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a non-empty string`)
  return value.trim()
}

function storeFor(options: MemoryToolOptions, scope: MemoryScope): ProjectMemory {
  return scope === 'project'
    ? createProjectMemory({ projectRoot: options.projectRoot, ...(options.home ? { home: options.home } : {}) })
    : createSessionMemory({ sessionId: options.sessionId(), ...(options.home ? { home: options.home } : {}) })
}

function entryView(entry: MemoryEntry, includeBody = true): Record<string, unknown> {
  return {
    id: entry.id,
    title: entry.title,
    scope: entry.scope,
    createdAt: entry.createdAt,
    ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
    ...(entry.source ? { source: entry.source } : {}),
    ...(includeBody ? { body: sliceToolOutput(entry.body, 8000) } : {})
  }
}

function jsonResult(value: unknown): string {
  return sliceToolOutput(JSON.stringify(value, null, 2), 12000)
}

type MemoryToolBase = Omit<ToolHandler, 'execute'>

function base(name: string, summary: string, capability: 'read' | 'write'): MemoryToolBase {
  return {
    name,
    summary,
    coordinatorOnly: true,
    parameters: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: scopes },
        id: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 10 }
      },
      additionalProperties: false
    },
    capability: () => capability,
    target: () => ({ kind: 'none' }),
    describe: () => name
  }
}

export function createMemoryTools(options: MemoryToolOptions): ToolHandler[] {
  const read: ToolHandler = {
    ...base('memory_read', 'Read one project or session memory entry by ID.', 'read'),
    describe: (input) => `memory_read(${String((input as { id?: unknown })?.id ?? '?')})`,
    async execute(input) {
      const scope = scopeOf(input)
      const id = stringField(input, 'id')
      const entry = storeFor(options, scope).read().entries.find((item) => item.id === id)
      if (!entry) throw new Error(`memory entry ${id} was not found`)
      return jsonResult({ entry: entryView(entry) })
    }
  }

  const search: ToolHandler = {
    ...base('memory_search', 'Search bounded project or session memory by keywords.', 'read'),
    describe: (input) => `memory_search(${String((input as { query?: unknown })?.query ?? '?')})`,
    async execute(input) {
      const scope = scopeOf(input)
      const query = stringField(input, 'query')
      const rawLimit = (input as { limit?: unknown }).limit
      const limit = typeof rawLimit === 'number' && Number.isInteger(rawLimit) ? Math.min(10, Math.max(1, rawLimit)) : 5
      const entries = storeFor(options, scope).search(query, limit)
      return jsonResult({ scope, query, count: entries.length, entries: entries.map((entry) => entryView(entry, false)) })
    }
  }

  const write: ToolHandler = {
    ...base('memory_write', 'Store a project or session memory fact with bounded content.', 'write'),
    redactInput: (input) => ({
      scope: (input as { scope?: unknown })?.scope,
      title: (input as { title?: unknown })?.title,
      body: '[memory body omitted]'
    }),
    describe: (input) => `memory_write(${String((input as { scope?: unknown })?.scope ?? '?')})`,
    async execute(input) {
      const scope = scopeOf(input)
      const result = storeFor(options, scope).write(stringField(input, 'title'), stringField(input, 'body'))
      if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
      options.onChanged?.()
      return jsonResult({ changed: 'created', entry: entryView(result.entry, false) })
    }
  }

  const update: ToolHandler = {
    ...base('memory_update', 'Update one project or session memory entry by stable ID.', 'write'),
    redactInput: (input) => ({
      scope: (input as { scope?: unknown })?.scope,
      id: (input as { id?: unknown })?.id,
      title: (input as { title?: unknown })?.title,
      body: '[memory body omitted]'
    }),
    describe: (input) => `memory_update(${String((input as { id?: unknown })?.id ?? '?')})`,
    async execute(input) {
      const scope = scopeOf(input)
      const result = storeFor(options, scope).update(stringField(input, 'id'), stringField(input, 'title'), stringField(input, 'body'))
      if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
      options.onChanged?.()
      return jsonResult({ changed: 'updated', entry: entryView(result.entry, false) })
    }
  }

  const forget: ToolHandler = {
    ...base('memory_forget', 'Delete one memory entry into the recoverable archive.', 'write'),
    mandatoryApproval: () => true,
    describe: (input) => `memory_forget(${String((input as { id?: unknown })?.id ?? '?')})`,
    async execute(input) {
      const scope = scopeOf(input)
      const result = storeFor(options, scope).remove(stringField(input, 'id'))
      if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
      options.onChanged?.()
      return jsonResult({ changed: 'deleted', entry: entryView(result.entry, false), recoverable: true })
    }
  }

  const restore: ToolHandler = {
    ...base('memory_restore', 'Restore one deleted memory entry from the private recovery archive.', 'write'),
    mandatoryApproval: () => true,
    describe: (input) => `memory_restore(${String((input as { id?: unknown })?.id ?? '?')})`,
    async execute(input) {
      const scope = scopeOf(input)
      const result = storeFor(options, scope).restore(stringField(input, 'id'))
      if (!result.ok) throw new Error(`${result.code}: ${result.message}`)
      options.onChanged?.()
      return jsonResult({ changed: 'restored', entry: entryView(result.entry, false) })
    }
  }

  const status: ToolHandler = {
    ...base('memory_status', 'Report bounded memory health and entry counts for the current project and session.', 'read'),
    describe: () => 'memory_status',
    async execute() {
      const project = storeFor(options, 'project')
      const session = storeFor(options, 'session')
      const projectRead = project.read()
      const sessionRead = session.read()
      return jsonResult({
        project: { path: project.path, entries: projectRead.entries.length, corrupt: projectRead.corrupt },
        session: { path: session.path, entries: sessionRead.entries.length, corrupt: sessionRead.corrupt }
      })
    }
  }

  return [read, search, write, update, forget, restore, status]
}
