import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { openPublished } from '../../tui/dist/browser/download-view.js'

test('user-only file and folder launch checks the receipt and never falls back to an older file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bx-view-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const path = join(dir,'a & b.csv')
  await writeFile(path,'data')
  const row = {id:'a1234567-a',state:'completed',persistent:true,
    artifact:{path,bytes:4,sha256:createHash('sha256').update('data').digest('hex')}}
  const paths = []
  const run = (rows,id='',folder=false,allowed=true) =>
    openPublished(rows,id,folder,()=>allowed,async target=>paths.push(target))
  await run([row])
  await run([row],'a1234567',true)
  await run([row],'../../x')
  await run([row,row],'a1234567')
  await run([row],'',false,false)
  await run([{...row,persistent:false},row])
  await run([{...row,state:'pending'},row])
  await writeFile(path,'edit')
  await run([row])
  await rm(path)
  await run([row])
  assert.deepEqual(paths,[path,dir])
})
