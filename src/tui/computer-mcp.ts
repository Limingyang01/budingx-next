import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureWindowsMcpRuntime, type WindowsMcpRuntime } from '../computer/mcp-runtime.js'
import type { WindowsMcpConnection } from '../computer/windows-mcp.js'
import { dataRoot } from '../storage/paths.js'
import { writePrivateFile } from '../storage/private-file.js'
import { McpClient } from './mcp/client.js'

/** TUI composition root: connect the scoped upstream MCP; provisioning is owned by the provisioning controller. */
export function createWindowsMcpConnector(home: string = homedir(),
  resolveRuntime?: (signal?: AbortSignal) => Promise<WindowsMcpRuntime>) {
  return async (signal?: AbortSignal): Promise<WindowsMcpConnection> => {
    signal?.throwIfAborted()
    const runtime = resolveRuntime ? await resolveRuntime(signal) : await ensureWindowsMcpRuntime(home, { signal })
    signal?.throwIfAborted()
    const config = join(dataRoot(home), 'computer', 'windows-mcp.toml')
    writePrivateFile(config, '[control]\nenabled = true\npolicy = "strict"\nconsent_countdown_seconds = 0\n')
    const env = { ...runtime.env, BUDINGX_WINDOWS_MCP_CONFIG: config,
      BUDINGX_WINDOWS_MCP_PARENT_PID: String(process.pid), WINDOWS_MCP_DISABLE_FLASH: '1' }
    const refs = Object.fromEntries(Object.keys(env).map(key => [key, '${' + key + '}']))
    return McpClient.connect({ name: 'budingx-windows-mcp', command: runtime.command,
      args: ['-I', fileURLToPath(new URL('../computer/helper/windows-mcp-shim.py', import.meta.url))], env: refs },
    { env, signal, connectTimeoutMs: 30_000, callTimeoutMs: 30_000 })
  }
}
