// Test-only call observer. It never supplies an input action or changes the actual result/error.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { safeComputerCall } from './computer-cli-stream.mjs'

export function installMcpCallObserver(McpClient, { directory, executable, expectedText, secrets = [] }) {
  const marker = Symbol.for('budingx.synthetic.mcp-observer')
  if (McpClient.prototype[marker]) return
  McpClient.prototype[marker] = true
  const original = McpClient.prototype.callTool
  const expected = win32.normalize(executable).toLowerCase()
  const clean = value => {
    let text = typeof value === 'string' ? value : JSON.stringify(value)
    for (const secret of secrets.filter(Boolean)) text = text.replaceAll(secret, '[redacted]')
    return text
  }
  const write = event => {
    try { mkdirSync(directory, { recursive: true }); appendFileSync(join(directory, 'mcp-call-events.jsonl'), clean(event) + '\n', { mode: 0o600 }) } catch {}
  }
  let first = false, sequence = 0
  McpClient.prototype.callTool = async function (...args) {
    const [name, input] = args
    const target = input?._budingx_target
    if (!target || typeof target.path !== 'string' || win32.normalize(target.path).toLowerCase() !== expected)
      return original.apply(this, args)
    const id = ++sequence
    const started = performance.now()
    const safeArgs = safeComputerCall({ name: 'Computer' + name, arguments: JSON.stringify(input) }, expectedText)
    const scope = { hwnd: target.hwnd, pid: target.pid, processStartedAt: target.processStartedAt,
      bounds: target.bounds, foreground: target.foreground, minimized: target.minimized }
    write({ event: 'call', sequence: id, tool: name, safeArgs, scope, at: new Date().toISOString() })
    try {
      const result = await original.apply(this, args)
      write({ event: 'returned', sequence: id, tool: name, elapsedMs: Math.round(performance.now() - started) })
      return result
    } catch (error) {
      const observed = { event: 'error', sequence: id, tool: name, safeArgs, scope,
        elapsedMs: Math.round(performance.now() - started), error: { name: error?.name, code: error?.code,
          message: error instanceof Error ? error.message : String(error) } }
      write(observed)
      if (!first) {
        first = true
        let timer
        const probe = Promise.resolve().then(() => original.call(this, 'ControlStatus', {}, AbortSignal.timeout(200)))
          .then(result => ({ result })).catch(failure => ({ error: { name: failure?.name, code: failure?.code,
            message: failure instanceof Error ? failure.message : String(failure) } }))
        const status = await Promise.race([probe, new Promise(resolve => { timer = setTimeout(() => resolve({ timedOut: true }), 200) })])
        clearTimeout(timer)
        try {
          const { writeFileSync, renameSync } = await import('node:fs')
          const file = join(directory, 'first-mcp-tool-error.json')
          writeFileSync(file + '.tmp', clean({ ...observed, controlStatus: status }), { mode: 0o600 })
          renameSync(file + '.tmp', file)
        } catch {}
      }
      throw error
    }
  }
}

export function mcpObserverPreload({ clientUrl, observerUrl, directory, executable, expectedText }) {
  return `import { McpClient } from ${JSON.stringify(clientUrl)}\n` +
    `import { installMcpCallObserver } from ${JSON.stringify(observerUrl)}\n` +
    `installMcpCallObserver(McpClient, { ...${JSON.stringify({ directory, executable, expectedText })}, ` +
    `secrets: Object.entries(process.env).filter(([key]) => /API_KEY|TOKEN|SECRET|PASSWORD/i.test(key)).map(([, value]) => value).filter(value => value && value.length >= 4) })\n`
}
