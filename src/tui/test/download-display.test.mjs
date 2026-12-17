import assert from 'node:assert/strict'
import test from 'node:test'
import { toolResultDisplay } from '../dist/tui/render/tool-summary.js'

test('download result shows only verified publication, progress or failure before JSON', () => {
  const display = (download, expanded = false) => toolResultDisplay({
    text:'Browser(click)',result:JSON.stringify({ download }),status:'success'
  },false,expanded)
  const row = {state:'completed',persistent:true,artifact:{path:'reports/a123.xlsx',bytes:100}}
  assert.equal(display(row),'下载完成 · a123.xlsx · 100 字节\nreports/a123.xlsx')
  assert.doesNotMatch(display({...row,availability:'missing'}), /下载完成/)
  assert.match(display({state:'pending',phase:'waiting'}),/等待/)
  assert.match(display({state:'timeout'}),/超时/)
  assert.match(display(row,true),/persistent/)
})

test('persistent download cards lead with file name, size and expose the full path even when collapsed', () => {
  const download = {id:'a',state:'completed',persistent:true,artifact:{path:'C:/Downloads/BudingX/a123.xlsx',bytes:97979}}
  const display = (row, name = 'Browser') => toolResultDisplay({text:name+'(click)',result:JSON.stringify({download:row}),status:'success'},false,false)
  assert.match(display(download), /^下载完成 · a123\.xlsx · 95\.7 KiB\nC:\/Downloads\/BudingX\/a123\.xlsx$/)
  assert.equal(display(download,'computer_click · Windows'),display(download))
  assert.match(display({...download,state:'failed',recoverable:true}),/retryDelivery/)
  assert.doesNotMatch(display({...download,state:'failed'}),/下载完成/)
  assert.doesNotMatch(display({...download,artifact:{path:'a\nfile.xlsx',bytes:99}}),/a\nfile/)
})

test('a narrow transcript wraps persistent paths and does not show raw JSON', async () => {
  const { TranscriptMessage } = await import('../dist/tui/render/transcript.js')
  const { renderToString } = await import('ink')
  const { createElement } = await import('react')
  const { stripVTControlCharacters } = await import('node:util')
  const path = 'C:/Users/example/Downloads/BudingX/verylongdirectory/a123.xlsx'
  const download = { id:'x',state:'completed',persistent:true,artifact:{ path,bytes:97979 } }
  const entry = { kind:'tool',text:'Browser(click)',result:JSON.stringify({download}),status:'success' }
  const output = stripVTControlCharacters(renderToString(
    createElement(TranscriptMessage,{ entry, width:34, ascii:false }), { columns:34 }))
  assert.ok(output.replace(/\s/g,'').includes(path),output)
  assert.doesNotMatch(output,/persistent|artifact/)
})
