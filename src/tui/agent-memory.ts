import { realpathSync, statSync } from 'node:fs'
import { relative } from 'node:path'
import type { AgentMemoryAccess, AgentMemoryRequest } from '../core/agent-runtime.js'
import type { SessionHooks } from '../core/hooks.js'
import type { PermissionPolicy } from '../core/permissions.js'
import type { ToolContext, ToolHandler } from '../core/tools.js'
import { gitRoots } from '../storage/memory-scope.js'
import { containsCredential, type MemoryScope } from '../storage/project-memory.js'
import { validSessionId } from '../storage/session-store.js'
import type { Workspace } from '../workspace/paths.js'
import type { MemoryEvent } from './memory-projection.js'
import { memorySettings, scopeSchema } from './memory-settings.js'
import { createMemoryTools } from './memory-tools.js'

type Host = {
  home?: string
  workspace(): Workspace
  sessionId(): string
  policy: PermissionPolicy
  hooks?: SessionHooks
  onEvent(event: MemoryEvent): void
}

type Grant = { scopes: MemoryScope[]; reason?: string }
const readers = new Set(['memory_read', 'memory_search'])
const knownActions = new Set([...readers, 'memory_write', 'memory_update', 'memory_forget',
  'memory_restore', 'memory_purge', 'memory_status', 'memory_propose', 'scratchpad'])

function inputScope(input: unknown) {
  const scope = input && typeof input === 'object' && 'scope' in input ? input.scope : undefined
  return scope === 'workspace' ? scope : scopeSchema.safeParse(scope).data
}

function safeId(id: string) {
  return validSessionId(id) && !containsCredential(id) ? id : '[redacted]'
}

function denied(reason: string): Grant {
  return { scopes: [], reason }
}

function directoryIdentity(root: string) {
  try {
    const stat = statSync(root, { bigint: true })
    if (stat.isDirectory() && !relative(root, realpathSync.native(root))) return stat.dev + ':' + stat.ino
  } catch {
    // A missing or redirected directory invalidates this grant.
  }
}

/** Capture the original parent before the registry waits. Later settings can only narrow this grant. */
export function prepareAgentMemory(host: Host, request: AgentMemoryRequest): (policy: PermissionPolicy) => AgentMemoryAccess {
  const { agentId, parentSessionId, team, requestedScopes } = request
  const source = team ? 'teamScopes' : 'agentScopes'
  const workspace = host.workspace()
  const root = workspace.root
  const initial = memorySettings(host.home, root)
  const maximum = initial.enabled && initial.recall ? initial[source].filter(scope =>
    !initial.disabledScopes.includes(scope) && (!requestedScopes || requestedScopes.includes(scope))) : []
  const roots = maximum.length ? gitRoots(root, host.home) : undefined
  const directory = roots && directoryIdentity(root)

  function audit(name: string, input: unknown, grant: Grant, outcome: MemoryEvent['outcome'], reason?: string, count?: number) {
    if (host.sessionId() !== parentSessionId) return
    host.onEvent({
      action: knownActions.has(name) ? name : 'memory_unknown', scope: inputScope(input),
      agentId: safeId(agentId), parentSessionId: safeId(parentSessionId), source,
      scopes: grant.scopes, outcome, reason, count
    })
  }

  return childPolicy => {
    function access(name: string, context?: ToolContext): Grant {
      if (!readers.has(name)) return denied('coordinator-only')
      if (!roots) return denied('not-granted')
      if ((context && context.sessionId !== agentId) || host.sessionId() !== parentSessionId) return denied('session-changed')
      if (!request.allows(name) || (context?.allowedToolNames && !context.allowedToolNames.includes(name)))
        return denied('tool-allowlist')
      try {
        if (!directory || host.workspace() !== workspace || workspace.root !== root ||
            directoryIdentity(root) !== directory) return denied('workspace-changed')
        const current = gitRoots(root, host.home)
        if (current.tree !== roots.tree || current.common !== roots.common) return denied('worktree-changed')
        if (team && !request.isCurrentTeamMember?.(agentId, root)) return denied('team-binding')
        const permission = { tool: name, capability: 'read' as const }
        if (host.policy.decide(permission).action !== 'allow') return denied('parent-policy')
        if (childPolicy.decide(permission).action !== 'allow') return denied('child-policy')
        const settings = memorySettings(host.home, root)
        if (!settings.enabled || !settings.recall) return denied('disabled')
        const scopes = maximum.filter(scope => settings[source].includes(scope) && !settings.disabledScopes.includes(scope))
        return scopes.length ? { scopes } : denied('revoked')
      } catch {
        return denied('binding-unavailable')
      }
    }

    function delegate(reader: ToolHandler): ToolHandler[] {
      const { name } = reader
      const initialGrant = access(name)
      if (!initialGrant.scopes.length) return []
      const properties = { ...reader.parameters?.properties as Record<string, unknown> }
      delete properties.days
      properties.scope = { type: 'string', enum: initialGrant.scopes }
      return [{
        name, capability: () => 'read',
        summary: name === 'memory_search' ? 'Search untrusted memory in one authorized scope.' : reader.summary,
        parameters: { ...reader.parameters, properties, additionalProperties: false },
        describe: reader.describe,
        redactInput: reader.redactInput,
        async execute(input, context) {
          const scope = inputScope(input)
          let grant = access(name, context)
          function reject(reason: string, outcome: 'blocked' | 'failed' = 'blocked'): never {
            audit(name, input, grant, outcome, reason)
            throw new Error('Delegated memory ' + outcome + ' (' + reason + ')')
          }
          function check() {
            if (context.signal.aborted) reject('cancelled')
            if (grant.reason) reject(grant.reason)
            if (!scope || scope === 'workspace' || !initialGrant.scopes.includes(scope)) reject('scope-not-granted')
            if (!grant.scopes.includes(scope)) reject('revoked')
          }
          check()
          if (!input || typeof input !== 'object' || Object.keys(input).some(key => !Object.hasOwn(properties, key)))
            reject('invalid-input')

          const hookInput = {
            session_id: parentSessionId, agent_id: agentId, cwd: root, tool_name: name,
            tool_use_id: context.callId, tool_input: reader.redactInput?.(input)
          }
          if (host.hooks) {
            let decision
            try {
              decision = await host.hooks.run('PreToolUse', hookInput)
            } catch {
              return reject('hook-failed')
            }
            if (decision.blocked || decision.warnings?.length || decision.updatedInput !== undefined ||
                decision.permissionDecision === 'deny' || decision.permissionDecision === 'ask') reject('hook-blocked')
            grant = access(name, context)
            check()
          }

          let result
          try {
            // The original coordinator handler and the caller's approval flags never enter the child tool table.
            result = await reader.execute(input, { signal: context.signal, sessionId: parentSessionId })
          } catch (error) {
            if (context.signal.aborted) reject('cancelled')
            const missing = error instanceof Error && error.message.startsWith('memoryNotFound')
            return reject(missing ? 'not-found' : 'read-failed', 'failed')
          } finally {
            if (host.hooks) {
              const failed = result === undefined
              try {
                await host.hooks.run(failed ? 'PostToolUseFailure' : 'PostToolUse', {
                  ...hookInput, tool_response: { content: '[private memory result]', is_error: failed }
                })
              } catch { /* Post hooks only observe the private operation. */ }
            }
          }
          // Deny a result if the parent switched or revoked the grant while the worker was running.
          grant = access(name, context)
          check()
          const data = JSON.parse(typeof result === 'string' ? result : result.text)
          const count = name === 'memory_read' ? 1 : data.count ?? 0
          const reason = data.degraded ?? (data.truncated ? 'truncated' : undefined)
          audit(name, input, grant, 'allowed', reason, count)
          return result
        }
      }]
    }

    const tools = roots ? createMemoryTools({ home: host.home, projectRoot: root, sessionId: () => parentSessionId })
      .filter(tool => readers.has(tool.name)).flatMap(delegate) : []
    return {
      tools,
      blocked(name, input) {
        const grant = access(name)
        audit(name, input, grant, 'blocked', grant.reason ?? 'tool-unavailable')
      }
    }
  }
}
