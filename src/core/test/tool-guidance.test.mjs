import test from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../../tui/dist/core/session.js'
import { createWorkspaceTools } from '../../tui/dist/workspace/tools.js'
import { createExecTools } from '../../tui/dist/exec/tools.js'
import { createBrowserHost } from '../../tui/dist/browser/tools.js'
import { createWebSearchTool } from '../../tui/dist/provider/web-search.js'
import { createWebFetchTool } from '../../tui/dist/provider/web-fetch.js'
import { createAgentTools } from '../../tui/dist/core/agent-tools.js'
import { createTeamTools } from '../../tui/dist/team/tools.js'

test('provider request exposes actual preconditions and action-specific fields', async t => {
  let request
  const session = new Session({
    provider: { async *stream(req) {
      request = req
      yield { type: 'text_delta', text: 'ok' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [
      ...createWorkspaceTools({}).tools, ...createExecTools({ platform: 'win32', defaultCwd: '.', runner: {} }),
      createBrowserHost({ getMode: () => 'full_access' }).tool, createWebSearchTool(), createWebFetchTool(),
      ...createAgentTools({}, [{ name: 'general-purpose' }, { name: 'custom-reviewer' }]),
      ...createTeamTools({ identity: { role: 'lead' }, store: {} })
    ]
  })
  t.after(() => session.dispose())
  await new Promise(resolve => {
    session.on(event => { if (event.type === 'turn_finalized') resolve() })
    session.submit('fixture')
  })
  const tools = Object.fromEntries(request.tools.map(tool => [tool.name, tool]))
  for (const name of ['Write', 'Edit']) assert.match(tools[name].description, /Read.*existing/i)
  assert.match(tools.Grep.description, /output_mode.*content/)
  assert.match(tools.PowerShell.parameters.properties.command.description, /cwd.*env/)
  assert.match(tools.WebSearch.description, /either allowed_domains or blocked_domains/i)
  assert.match(tools.WebFetch.description, /JavaScript/)
  assert.deepEqual(tools.Agent.parameters.properties.subagent_type.enum, ['general-purpose', 'custom-reviewer'])
  assert.match(tools.Team.parameters.properties.action.description, /spawn.*member_name.*prompt/)
  assert.match(tools.TeamTask.parameters.properties.action.description, /submit.*lease_id.*summary/)
  assert.match(tools.TeamMessage.parameters.properties.action.description, /ack.*up_to_seq/)
  assert.match(tools.Browser.description, /click.*ref.*selector.*text/)
})
