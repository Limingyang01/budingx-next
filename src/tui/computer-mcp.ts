import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureWindowsMcpRuntime, type WindowsMcpRuntime } from '../computer/mcp-runtime.js'
import { normalizeToolImages, oversizedImage, toWincuCall, wincuToolDescriptors } from '../computer/wincu.js'
import type { WindowsMcpConnection } from '../computer/windows-mcp.js'
import { dataRoot } from '../storage/paths.js'
import { writePrivateFile } from '../storage/private-file.js'
import { McpClient } from './mcp/client.js'

/** A 路线（0.13.4）：以 dsh-computer-use-win（wincu）作为桌面执行后端。 */
export function createWincuConnector(home: string = homedir()) {
  return async (signal?: AbortSignal): Promise<WindowsMcpConnection> => {
    signal?.throwIfAborted()
    let server: string
    try {
      server = createRequire(import.meta.url).resolve('dsh-computer-use-win/mcp/server.mjs')
    } catch {
      throw new Error('Computer Use 执行后端未安装：缺少 dsh-computer-use-win')
    }
    const root = join(dataRoot(home), 'computer', 'wincu')
    const env = {
      ...process.env,
      DSH_HOME: root,
      WCU_COMPUTER_USE_ENABLED: '1',
      WCU_BROWSER_ENABLED: '0',
      WCU_TOOL_MODE: 'full',
      WCU_SETTINGS_JSON: JSON.stringify({
        computerUseEnabled: true,
        browserEnabled: false,
        visualControlsEnabled: false,
        progressOverlayEnabled: false,
        indicatorEnabled: false,
        cursorIndicatorEnabled: false,
        updateCheck: false,
        autoUpdate: false
      })
    }
    const refs = Object.fromEntries(Object.keys(env).map(key => [key, '${' + key + '}']))
    const client = await McpClient.connect({ name: 'budingx-wincu', command: process.execPath, args: [server], env: refs },
      { env, signal, connectTimeoutMs: 90_000, callTimeoutMs: 90_000 })
    const tools = wincuToolDescriptors()
    return {
      tools,
      async callTool(name: string, args: unknown, callSignal?: AbortSignal) {
        const input = { ...(args as Record<string, unknown>) }
        const target = input._budingx_target as { hwnd: string; pid: number } | undefined
        delete input._budingx_target
        if (name === 'ControlStatus') return { content: [] }
        if (!target) throw new Error(name + ' 缺少授权目标')
        const call = toWincuCall(name, input, target)
        if (!call) throw new Error('不支持的 Computer 工具：' + name)
        // Type.clear：先全选覆盖焦点控件已有内容（搜索框重复输入会累积）。
        if (name === 'Type' && input.clear === true)
          await client.callTool('windows_computer_use_keypress', { nativeWindowHandle: Number(target.hwnd), processId: target.pid, keys: ['ctrl', 'a'] }, callSignal)
        let result = normalizeToolImages(await client.callTool(call.tool, call.args, callSignal))
        // 派生后仍超通道时，按 wincu 自身视觉 helper 的 1280 宽度重取一次（仅截图类）。
        if (oversizedImage(result) && (call.tool.endsWith('screenshot') || call.tool.endsWith('snapshot')))
          result = normalizeToolImages(await client.callTool(call.tool, { ...call.args, maxWidth: 1280 }, callSignal))
        // Type 成功回执补一行明确说明，避免模型误认为没输入而重复追加。
        if (name === 'Type' && typeof input.text === 'string') {
          const normalized = result as { content?: unknown[] }
          if (Array.isArray(normalized.content)) normalized.content = [...normalized.content,
            { type: 'text', text: `[已向授权窗口输入 ${input.text.length} 个字符；重复输入会追加，覆盖需传 clear: true]` }]
        }
        // wincu 的 type_text 没有 press_enter；提交用独立的回车按键完成。
        if (name === 'Type' && input.press_enter === true)
          await client.callTool('windows_computer_use_keypress', { nativeWindowHandle: Number(target.hwnd), processId: target.pid, keys: ['enter'] }, callSignal)
        return result
      },
      async close() { await client.close() }
    }
  }
}

/** 上游 Windows-MCP 回退后端（保留 SP013 路径，BUDINGX_COMPUTER_BACKEND=upstream 时启用）。 */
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
