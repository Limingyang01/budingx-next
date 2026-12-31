import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureWindowsMcpRuntime, type WindowsMcpRuntime } from '../computer/mcp-runtime.js'
import { normalizeToolImages, oversizedImage } from '../imaging/tool-png.js'
import { isNativeTool, toWincuCall, WINCU_PREFIX } from '../computer/wincu.js'
import type { WindowsMcpConnection } from '../computer/windows-mcp.js'
import { dataRoot } from '../storage/paths.js'
import { writePrivateFile } from '../storage/private-file.js'
import { McpClient } from './mcp/client.js'
import { McpError } from './mcp/types.js'
import { ComputerError, COMPUTER_ERROR } from '../computer/errors.js'
import { nativeReads } from '../computer/native-policy.js'

/** macOS 后端连接包装：沿用产品图片通道，归一化 helper 返回的截图体积。 */
export function createMacConnector(engine: ReturnType<typeof import('../computer/macos-engine.js')['createMacComputerEngine']>) {
  return async (signal?: AbortSignal): Promise<WindowsMcpConnection> => {
    const connection = await engine.connect(signal)
    return {
      ...connection,
      async callTool(name, args, callSignal) {
        return normalizeToolImages(await connection.callTool(name, args, callSignal)) as unknown as Awaited<ReturnType<typeof connection.callTool>>
      },
      async close() { await connection.close() },
    }
  }
}

export function computerEnginePath() {
  const server = fileURLToPath(new URL('../computer/engine/mcp/server.mjs', import.meta.url))
  if (!existsSync(server)) throw new Error('Computer Use 内置执行引擎缺失，请重新构建或安装 Budingx')
  return server
}

export function createWincuConnector(home: string = homedir(), options?: { isolatedDesktop?: boolean }) {
  return async (signal?: AbortSignal): Promise<WindowsMcpConnection> => {
    signal?.throwIfAborted()
    const server = computerEnginePath()
    const root = join(dataRoot(home), 'computer', 'wincu')
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|TMP|TEMP|TMPDIR|LANG|LC_.*|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMDATA)$/i.test(name))),
      WCU_LEARNING_MODE: 'off',
      ...(options?.isolatedDesktop ? { WCU_BACKGROUND_DESKTOP: '1' } : {}),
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
      { env, signal, releaseOnClose: true, connectTimeoutMs: 90_000, callTimeoutMs: 90_000 })
    // 对齐原仓：Computer 回合直接使用 wincu 原生工具面（名称/schema/描述原样）。
    const tools = client.tools.filter(tool => isNativeTool(tool.name))
    async function dispatch(name: string, input: unknown, signal?: AbortSignal) {
      try { return await client.callTool(name, input, signal) }
      catch (error) {
        if (error instanceof McpError && error.notDispatched) {
          // Keep the validation category, never echo the raw MCP message or field values.
          const field = /INVALID_ARGUMENTS: arguments\.(x|y|button|keys|thenKeys|elementId|dispatch|deltaX|deltaY|text|value|path)\b/.exec(error.message)?.[1]
          const backgroundReason = /BUDINGX_BACKGROUND_(VALUE_DENIED|NOT_OBSERVED|NOT_EDITABLE|CHANGED|FOCUS_(?:THREAD_UNAVAILABLE|TARGET_BUSY|DESKTOP_UNAVAILABLE|DESKTOP_SCOPE|FOREGROUND_UNAVAILABLE|POINTER_UNAVAILABLE))\b/.exec(error.message)?.[1]
          const reason = field ? '参数格式有误 arguments.' + field
            : error.message.includes('INVALID_ARGUMENTS') ? '引擎参数检查未通过'
            : error.message.includes('BUDINGX_SCOPE_DENIED') ? '目标范围检查未通过'
            : backgroundReason ? '后台输入校验未通过（' + backgroundReason + '）'
            : '引擎在派发前拒绝了操作'
          const category = error.message.includes('INVALID_ARGUMENTS') ? 'invalid_parameters'
            : error.message.includes('BUDINGX_SCOPE_DENIED') ? 'scope_denied'
            : backgroundReason === 'NOT_EDITABLE' ? 'background_not_editable'
            : backgroundReason === 'CHANGED' || backgroundReason === 'NOT_OBSERVED' ? 'background_changed'
            : backgroundReason ? 'background_refused' : 'engine_refused'
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, reason + '。先用 Computer observe 重新观察，不要重用旧截图坐标', category)
        }
        throw error
      }
    }
    return {
      platformLabel: 'Windows',
      capabilitySummary: 'Windows · UIA · 屏幕物理像素，截图坐标用 image。组件已连接，支持浮层和终端内 Esc 停止',
      tools,
      async callTool(name: string, args: unknown, callSignal?: AbortSignal) {
        const input = { ...(args as Record<string, unknown>) }
        const target = input._budingx_target as { hwnd: string; pid: number; backgroundValue?: boolean } | undefined
        delete input._budingx_target
        if ('_budingxBackgroundValue' in input || 'backgroundValue' in input)
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
        if (target?.backgroundValue !== undefined) {
          if (target.backgroundValue !== true || name !== WINCU_PREFIX + 'set_value' ||
              Object.keys(input).some(key => !['elementId', 'value', 'fallbackType'].includes(key)) ||
              input.fallbackType !== false || typeof input.elementId !== 'string' || !/^uia:rt:-?\d+(?:--?\d+)+$/.test(input.elementId) ||
              typeof input.value !== 'string' || /[\p{Cc}\u2028\u2029]/u.test(input.value))
            throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
          input._budingxBackgroundValue = true
        }
        if (name === WINCU_PREFIX + 'launch_app') throw new Error('启动应用需要独立的应用授权，当前未开放')
        if (isNativeTool(name)) {
          if (!target) throw new Error(name + ' 缺少授权目标')
          // 授权窗口由产品注入，模型自带的窗口字段一律丢弃。
          delete input.nativeWindowHandle; delete input.processId; delete input.windowTitle
          if (name === WINCU_PREFIX + 'wait') return client.callTool(name, input, callSignal)
          input.nativeWindowHandle = Number(target.hwnd)
          input.processId = target.pid
          if (!nativeReads.has(name.slice(WINCU_PREFIX.length))) return dispatch(name, input, callSignal)
          let result = normalizeToolImages(await client.callTool(name, input, callSignal))
          if (oversizedImage(result) && (name.endsWith('screenshot') || name.endsWith('snapshot')))
            result = normalizeToolImages(await client.callTool(name, { ...input, maxWidth: 1280 }, callSignal))
          return result
        }
        if (name === 'ControlStatus') return { content: [] }
        if (!target) throw new Error(name + ' 缺少授权目标')
        const call = toWincuCall(name, input, target)
        if (!call) throw new Error('不支持的 Computer 工具：' + name)
        return dispatch(call.tool, call.args, callSignal)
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
    const client = await McpClient.connect({ name: 'budingx-windows-mcp', command: runtime.command,
      args: ['-I', fileURLToPath(new URL('../computer/helper/windows-mcp-shim.py', import.meta.url))], env: refs },
    { env, signal, connectTimeoutMs: 30_000, callTimeoutMs: 30_000 })
    return Object.assign(client, {
      platformLabel: 'Windows' as const,
      capabilitySummary: 'Windows · 上游组件已连接，支持浮层和终端内 Esc 停止'
    })
  }
}
