import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { computerConfigPath, loadComputerConfig, saveComputerConfig } from '../../tui/dist/computer/config.js'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'

async function writeConfig(home, value) {
  await mkdir(join(home, '.budingx'), { recursive: true })
  await writeFile(computerConfigPath(home), typeof value === 'string' ? value : JSON.stringify(value))
}

test('computer config: 缺失文件时使用安全默认', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-config-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const loaded = loadComputerConfig(home)
  assert.equal(loaded.config.schemaVersion, 1)
  assert.deepEqual(loaded.config.allowedApps, [])
  assert.equal(loaded.config.safety.requireFullAccess, true)
  assert.equal(loaded.warnings.length, 0)
})

test('computer config: 损坏文件回退安全默认并给出警告', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-config-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeConfig(home, '{ not json')
  const loaded = loadComputerConfig(home)
  assert.deepEqual(loaded.config.allowedApps, [])
  assert.equal(loaded.warnings.length, 1)
  assert.match(loaded.warnings[0], /无法解析/)
})

test('computer config: 未知字段在保存后保留，非法值被夹紧', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-config-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeConfig(home, {
    schemaVersion: 1,
    futureOption: { keep: true },
    screenshot: { maxWidth: 999999 },
    allowedApps: [{ id: 'notepad.exe', kind: 'exe', persisted: false }, { bad: true }]
  })
  const loaded = loadComputerConfig(home)
  assert.equal(loaded.config.screenshot.maxWidth, 3840)
  assert.deepEqual(loaded.config.allowedApps, [{ id: 'notepad.exe', kind: 'exe', persisted: false }])
  assert.equal(loaded.warnings.length, 1)
  saveComputerConfig(loaded.config, loaded.raw, home)
  const saved = JSON.parse(await readFile(computerConfigPath(home), 'utf8'))
  assert.deepEqual(saved.futureOption, { keep: true })
  assert.equal(saved.schemaVersion, 1)
})

test('computer errors: 稳定码与用户文案', () => {
  const error = new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
  assert.equal(error.code, 'BUDINGX_COMPUTER_003')
  assert.match(error.message, /尚未授权/)
  const detail = new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '窗口 A -> B')
  assert.match(detail.message, /窗口 A -> B/)
})
