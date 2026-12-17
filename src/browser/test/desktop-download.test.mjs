import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile, link } from 'node:fs/promises'
import { observeDownload, createAttachmentGuard } from '../../tui/dist/browser/desktop-download.js'
import { workbook } from './workbook.mjs'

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
