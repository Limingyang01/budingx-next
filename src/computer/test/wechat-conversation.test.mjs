import assert from 'node:assert/strict'
import test from 'node:test'
import { locateConversation, namesContact } from '../../tui/dist/computer/wechat-conversation.js'

test('Chinese recipient boundaries and quoted names preserve the exact contact', () => {
  assert.equal(namesContact('通过微信发给测试联系人','测试联系人'),true)
  assert.equal(namesContact('帮我给张三发个文件','张三'),true)
  assert.equal(namesContact('打开「张三」的会话','张三'),true)
  assert.equal(namesContact('打开微信左侧列表里的张三，进入会话后核对标题，不发送消息','张三'),true)
  assert.equal(namesContact('打开微信左侧列表里的小张三，进入会话后核对标题','张三'),false)
  assert.equal(namesContact('发给张三丰','张三'),false)
  assert.equal(namesContact('发给小张三','张三'),false)
})

test('OCR layout based on the recorded macOS chat: ignore message previews, prefer a full row and verify the header', () => {
  const rect = {left:229,top:119,width:502,height:370}
  const label=(text,x,y,width=21,height=9)=>({text,confidence:.98,bounds:{x,y,width,height}})
  const other = [label('搜索',284,131),label('公众号',409,130,26)]
  const frame=(...extra)=>({source:'ocr',complete:true,lines:[...other,...extra]})
  const preview=label('测试',296,172)
  const name=label('测试',296,158)
  assert.equal(locateConversation(frame(name,preview),'测试',rect).state,'row')
  assert.equal(locateConversation(frame(label('其他',296,158),preview),'测试',rect).state,'not_found')
  assert.equal(locateConversation(frame(label('测试 13:47',296,158,95),label('你好',296,172)),'测试',rect).state,'row')
  assert.equal(locateConversation(frame(name,preview,label('搜索网络结果',298,151)),'测试',rect).state,'unavailable')
  assert.equal(locateConversation(frame(name,preview,label('测试',296,197),label('昨天',365,197)),'测试',rect).state,'ambiguous')
  other[1]=label('测试',409,130)
  assert.equal(locateConversation(frame(name,preview),'测试',rect).state,'selected')
})
