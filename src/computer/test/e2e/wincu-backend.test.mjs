import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { createComputerToolHost } from '../../../tui/dist/computer/tools.js'
import { createWindowsMcpToolHost } from '../../../tui/dist/computer/windows-mcp.js'
import { createProvisioningController } from '../../../tui/dist/computer/provisioning.js'
import { WindowsComputerDriver } from '../../../tui/dist/computer/windows-driver.js'
import { createWincuConnector } from '../../../tui/dist/tui/computer-mcp.js'

// A 路线真实验证：产品宿主 + wincu 后端 + 合成临时窗口（不碰用户应用）。
// 需要交互桌面，默认不跑：BUDINGX_COMPUTER_E2E=1 显式启用。
const live = process.platform === 'win32' && process.env.BUDINGX_COMPUTER_E2E === '1'

test('wincu backend drives a real window end to end through the product host', {
  skip: !live, timeout: 240_000
}, async t => {
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  const home = await mkdtemp(join(tmpdir(), 'budingx-wincu-e2e-'))
  const root = join(home, 'note')
  await mkdir(root, { recursive: true })
  const executable = join(home, 'budingx-cu-note-fixture.exe')
  await promisify(execFile)(csc, ['/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + executable,
    fileURLToPath(new URL('../fixtures/temporary-note-window.cs', import.meta.url))], { windowsHide: true })
  const child = spawn(executable, [root, 'A', 'foreground'], { stdio: 'ignore' })
  const closed = new Promise(resolve => child.once('close', resolve))
  t.after(async () => {
    child.kill()
    await closed.catch(() => {})
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  })
  let hwnd
  for (let attempt = 0; attempt < 200 && !hwnd; attempt++) {
    await delay(50)
    const ready = join(root, 'ready.txt')
    if (!existsSync(ready)) continue
    const value = (await readFile(ready, 'utf8')).trim()
    if (/^\d+$/.test(value)) hwnd = value
  }
  assert.ok(hwnd, 'fixture window did not appear')
  await mkdir(join(home, '.budingx'), { recursive: true })
  await writeFile(join(home, '.budingx', 'computer.json'), JSON.stringify({ schemaVersion: 1, enabled: true }))

  const overlay = () => ({ prepare: async () => {}, show: async () => {}, close: async () => {} })
  const permissionsHost = createComputerToolHost({
    home, driver: () => new WindowsComputerDriver(), getMode: () => 'full_access', checkPolicy: () => true, overlay
  })
  t.after(() => permissionsHost.close())
  await permissionsHost.permissions.setEnabled(true)
  await permissionsHost.permissions.setAppEnabled(executable, true)
  const provisioning = createProvisioningController({ home, ensureRuntime: async () => ({ command: 'wincu', args: [], env: {} }) })
  provisioning.start()
  await provisioning.ensureReady()
  const host = createWindowsMcpToolHost({
    home, permissions: permissionsHost.permissions, getMode: () => 'full_access', checkPolicy: () => true,
    connect: createWincuConnector(home), provisioning,
    nativeDriver: () => new WindowsComputerDriver(), overlay
  })
  t.after(() => host.close())
  const ctx = { sessionId: 'wincu-e2e', turnId: 'turn-1', computerTask: true, permissionMode: 'full_access',
    signal: new AbortController().signal, vision: true }
  await host.prepare(ctx.signal, { sessionId: ctx.sessionId, turnId: ctx.turnId, taskId: ctx.turnId, continuation: false })
  const tool = name => host.tools.find(entry => entry.name === name)
  const windows = JSON.parse(String(await tool('Computer').execute({ action: 'windows' }, ctx)))
  assert.ok(windows.some(window => window.hwnd === hwnd), 'fixture window must be authorized')
  await tool('Computer').execute({ action: 'select', window: hwnd }, ctx)
  await tool('Computer').execute({ action: 'activate' }, ctx)
  const snapshot = await tool('windows_computer_use_snapshot').execute({ includeScreenshot: true }, ctx)
  assert.ok(snapshot.images?.length, 'snapshot must deliver a screenshot image')
  assert.ok(snapshot.images[0].width <= 1568 && snapshot.images[0].height <= 1568,
    'capture must fit the product image limit: ' + snapshot.images[0].width + 'x' + snapshot.images[0].height)
  const ocr = await tool('windows_computer_use_ocr').execute({}, ctx)
  assert.match(typeof ocr === 'string' ? ocr : ocr.text, /note/i, 'OCR should read the synthetic window')
  const tree = JSON.parse(String(snapshot.text))
  const find = node => {
    if (String(node.name).includes('Note text')) return node
    for (const child of node.children ?? []) { const found = find(child); if (found) return found }
    return undefined
  }
  const editor = find(tree.tree ?? tree)
  assert.ok(editor?.id, 'snapshot must expose the editor element id')
  await writeFile(join(root, 'armed.txt'), '')
  await tool('windows_computer_use_click').execute({ elementId: editor.id }, ctx)
  const text = 'SP013 wincu 你好，我是budingx'
  await tool('windows_computer_use_type_text').execute({ text }, ctx)
  const typed = join(root, 'typed.txt')
  for (let attempt = 0; attempt < 200; attempt++) {
    if (existsSync(typed) && (await readFile(typed, 'utf8')) === text) return
    await delay(50)
  }
  assert.fail('fixture did not receive the exact text: ' + (existsSync(typed) ? await readFile(typed, 'utf8') : '<none>'))
})
