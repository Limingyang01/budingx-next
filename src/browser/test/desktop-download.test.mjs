import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile, link } from 'node:fs/promises'
import { observeDownload, createAttachmentGuard } from '../../tui/dist/browser/desktop-download.js'
import { availability, deliver } from '../../tui/dist/browser/delivery.js'
import { workbook } from './workbook.mjs'

test('Windows short home aliases allow downloads and attachments but never a junction in a parent', {
  skip: process.platform !== 'win32'
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'budingx-transfer-long-home-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = await realpath(root)
  const alias = execFileSync('cmd.exe', ['/d', '/c', 'for %I in ("%BX_LONG_HOME%") do @echo %~sI'], {
    env: { ...process.env, BX_LONG_HOME: home }, encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true
  }).trim()
  if (alias.toLowerCase() === home.toLowerCase()) return t.skip('Windows volume has no short alias')
  assert.equal(await realpath(alias), home)
  const directory = join(alias, 'Downloads')
  await mkdir(directory)
  const options = { directory, signal: new AbortController().signal, allowed: () => true,
    limit: 10000, timeout: 3000, confirm: async () => true }
  const fileName = 'weekly report.csv'
  const path = join(directory, fileName)
  const receipt = await observeDownload(options, () => writeFile(path, 'a,b\n1,2\n'))
  assert.equal(receipt.download.artifact.path, path)
  const target = { app: 'Editor', pid: 7, hwnd: '7', processStartedAt: '1', windowRole: 'window', foreground: true }
  const prepare = base => createAttachmentGuard(false, base).prepareLocal(fileName, undefined, target, undefined, 'downloads')
  const file = await prepare(alias)
  assert.equal(file.path, path)
  const saved = await deliver(file, directory, () => {})
  assert.equal(await availability(saved), 'available')
  const linked = join(alias, 'linked')
  await symlink(home, linked, 'junction')
  const redirected = join(linked, 'Downloads')
  await assert.rejects(prepare(linked), /无法确认来源目录/)
  await assert.rejects(deliver(file, redirected, () => {}), { code: 'BROWSER_DELIVERY_FAILED' })
  assert.equal(await availability({ ...file, path: join(redirected, fileName) }), 'changed')
  let dispatched = false
  await assert.rejects(observeDownload({ ...options, directory: redirected }, () => { dispatched = true }),
    { code: 'BROWSER_DOWNLOAD_DENIED' })
  assert.equal(dispatched, false)
})

test('ordinary Chrome file is only released after explicit confirmation and checked before attach and send', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bx-candidates-'))
  t.after(() => rm(dir, {recursive:true,force:true}))
  const old = join(dir, 'old.xlsx')
  const path = join(dir, 'a123.xlsx')
  await writeFile(old, workbook())
  let gestures = 0
  const fire = async () => { gestures++; await writeFile(path,workbook()); return 'sent' }
  const guard = createAttachmentGuard(true)
  const options = { directory:dir, signal:new AbortController().signal, limit:1000000, timeout:1600,
    confirm:async (name,bytes) => name === 'a123.xlsx' && bytes > 0, allowed:()=>true }
  const receipt = await observeDownload(options, fire)
  assert.equal(receipt.result,'sent')
  assert.equal(gestures,1)
  assert.equal(receipt.download.artifact.path, path)
  const main = {app:'Weixin.exe',pid:1,processStartedAt:'s',hwnd:'A',title:'微信'}
  const dialog = {...main,hwnd:'B',ownerHwnd:'A',title:'选择文件'}
  const enter = {keys:['enter']}
  await assert.rejects(guard.verify('keypress',enter,main))
  guard.record(receipt.download)
  await assert.rejects(guard.verify('keypress',enter,main))
  await assert.rejects(guard.verify('keypress',{keys:['ctrl','v']},main))
  await guard.verify('set_value',{value:path},dialog)
  await guard.verify('keypress',enter,dialog)
  await assert.rejects(guard.verify('click',{},main))
  const confirmation = {fileName:'a123.xlsx',recipient:'文件传输助手',bytes:receipt.download.artifact.bytes}
  guard.observe(main,true)
  await assert.rejects(guard.verify('click',{},main,{...confirmation,fileName:'wrong.xlsx'}))
  await assert.rejects(guard.verify('click',{},main,{...confirmation,recipient:'other'}))
  await assert.rejects(guard.verify('click',{}, {...main,hwnd:'C'},confirmation))
  await guard.verify('click',{},main,confirmation)
  await assert.rejects(guard.verify('keypress',enter,main,confirmation))
  const local = createAttachmentGuard(true)
  local.record(receipt.download)
  await assert.rejects(local.verify('set_value',{ value:old }))
  await local.verify('set_value',{value:path})
  await writeFile(path, 'changed')
  await assert.rejects(local.verify('click',{}))
  await rm(path)
  const denied = await observeDownload({...options,confirm:async()=>false},fire)
  assert.equal(denied.download.artifact,undefined)
  assert.equal(gestures,2)
  await rm(path)
  const mixed = await observeDownload(options,async()=>{
    await fire()
    await writeFile(join(dir,'other.xlsx'),workbook())
  })
  assert.equal(mixed.download.artifact, undefined)
  assert.equal(mixed.download.code,'BROWSER_DOWNLOAD_AMBIGUOUS')
  await rm(path)
  const linked = await observeDownload(options,async()=>{await link(old,path)})
  assert.equal(linked.download.artifact,undefined)
})

const chat = { app:'WeChat',pid:42,processStartedAt:'stable',hwnd:'11',title:'微信',
  windowRole:'window',focusSource:'axWindow',focusedSearch:false }
const panel = { ...chat,windowRole:'sheet',filePicker:true }
const enter = { keys:['return'] }
async function setupTransfer(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bx-wechat-'))
  t.after(() => rm(dir, {recursive:true,force:true}))
  const path = join(dir,'季度报表.xlsx')
  const file = await observeDownload({directory:dir,signal:new AbortController().signal,limit:1000000,
    timeout:1800,confirm:async()=>true,allowed:()=>true},()=>writeFile(path,workbook()))
  const guard = createAttachmentGuard(true)
  guard.record(file.download)
  const proof = {fileName:'季度报表.xlsx',bytes:file.download.artifact.bytes,recipient:'文件传输助手'}
  return {guard,path,proof}
}

test('confirmed macOS search Return is navigation only, never a generic chat Enter', async t => {
  const { guard } = await setupTransfer(t)
  const search = {...chat,focusedSearch:true}
  guard.observe(search,true)
  await guard.verify('keypress',enter,search)
  await assert.rejects(guard.verify('keypress',enter,chat),/搜索/)
  await assert.rejects(guard.verify('keypress',{keys:['cmd','v']},chat))
  await assert.rejects(guard.verify('keypress',{...enter,thenKeys:[['enter']]},search))
  await createAttachmentGuard(false).verify('keypress',enter,chat)
})

test('same-window AXSheet does not bypass confirmation on return and only definite non-dispatch can recover', async t => {
  const {guard,path,proof} = await setupTransfer(t)
  await assert.rejects(guard.verify('type_text',{text:path},{...panel,filePicker:false}))
  await guard.verify('keypress',{keys:['cmd','shift','g']},panel)
  await guard.verify('type_text',{text:path},panel)
  await guard.verify('keypress',enter,panel)
  await assert.rejects(guard.verify('keypress',enter,chat))
  guard.observe(chat,true)
  await assert.rejects(guard.verify('click',{},chat,{...proof,bytes:0}))
  await guard.verify('click',{},chat,proof)
  guard.notDispatched()
  await assert.rejects(guard.verify('click',{},chat,proof))
  guard.observe(chat,true)
  await guard.verify('click',{},chat,proof)
  guard.observe(chat,true)
  await assert.rejects(guard.verify('click',{},chat,proof))
})

test('macOS child panel permits nested path confirmation and rejects unrelated windows', async t => {
  const {guard,path,proof} = await setupTransfer(t)
  const picker = {...panel,hwnd:'22',ownerHwnd:'11'}
  const nested = {...panel,hwnd:'33',ownerHwnd:'22'}
  guard.observe(chat,true)
  guard.observe(picker,true)
  await guard.verify('keypress',{keys:['cmd','shift','g']},picker)
  guard.observe(nested,true)
  await guard.verify('type_text',{text:path},nested)
  await guard.verify('keypress',enter,nested)
  await guard.verify('keypress',enter,picker)
  const wrong = {...chat,hwnd:'44'}
  guard.observe(wrong,true)
  await assert.rejects(guard.verify('click',{},wrong,proof))
  guard.observe(chat,true)
  await guard.verify('keypress',enter,chat,proof)
})

test('verified picker without an owner cannot send to a different chat in the same process', async t => {
  const {guard,path,proof} = await setupTransfer(t)
  const dialog = {...panel,hwnd:'55',windowRole:'dialog'}
  const other = {...chat,hwnd:'66'}
  guard.observe(chat,true)
  guard.observe(dialog,true)
  await guard.verify('type_text',{text:path},dialog)
  guard.observe(other,true)
  await assert.rejects(guard.verify('click',{},other,proof))
  guard.observe(chat,true)
  await guard.verify('click',{},chat,proof)
})
