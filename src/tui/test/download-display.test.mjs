import assert from 'node:assert/strict'
import test from 'node:test'
import { toolResultDisplay } from '../dist/tui/render/tool-summary.js'

test('download result shows only verified publication, progress or failure before JSON', () => {
  const display = (download, expanded = false) => toolResultDisplay({
    text:'Browser(click)',result:JSON.stringify({ download }),status:'success'
  },false,expanded)
  const row = {state:'completed',persistent:true,artifact:{path:'reports/a123.xlsx',bytes:100}}
  assert.equal(display(row),'已保存至 reports/a123.xlsx（100 字节）')
  assert.doesNotMatch(display({...row,availability:'missing'}), /已保存至/)
  assert.match(display({state:'pending',phase:'waiting'}),/等待/)
  assert.match(display({state:'timeout'}),/超时/)
  assert.match(display(row,true),/persistent/)
})
