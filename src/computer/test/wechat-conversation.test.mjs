import assert from 'node:assert/strict'
import test from 'node:test'
import { locateConversation, namesContact, namesDesktopTransfer } from '../../tui/dist/computer/wechat-conversation.js'

test('22:11: a recipient can directly follow the channel without matching part of another name', () => {
  const request = '将test001文件发给微信菜菜'
  assert.ok(namesContact(request, '菜菜'))
  assert.ok(namesDesktopTransfer(request, 'test001', '菜菜'))
  assert.ok(namesDesktopTransfer(request, 'test001.txt', '菜菜'))
  assert.equal(namesContact(request, '菜'), false)
  assert.equal(namesContact('将test001文件发给微信小菜菜', '菜菜'), false)
  assert.equal(namesContact('我在微信菜菜的聊天记录里看到了文件', '菜菜'), false)
  for (const text of ['将test001.pdf发给微信菜菜', '不要将test001文件发给微信菜菜',
    '将test001文件发给微信菜菜酱', '将test001文件发给微信菜菜和小李', '将test001文件发给微信小菜菜'])
    assert.equal(namesDesktopTransfer(text, 'test001.txt', '菜菜'), false, text)
})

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

test('OCR header diagnostics and spaced search glyphs',()=>{
  const bounds={left:0,top:0,width:900,height:600}
  const line=(text,x)=>({text,confidence:.95,bounds:{x,y:20,width:48,height:18}})
  const match=(...lines)=>locateConversation({source:'ocr',complete:true,lines},'张三',bounds)
  const anchor=line('🔍 搜 索',90), title=line('张三',360)
  assert.equal(match().reason,'ocr_empty')
  assert.equal(locateConversation({},'张三',bounds).reason,'ocr_invalid')
  assert.equal(match(anchor,title,line('搜 索 网络结果',105)).reason,'search_results')
  assert.equal(match(anchor,title).state,'selected')
  assert.equal(match(title).state,'header')
  assert.equal(match({...title,confidence:.55}).reason,'search_missing')
  assert.equal(match(title,line('其他',480)).reason,'search_missing')
  assert.equal(match(title,line('搜索网络结果',105)).reason,'search_results')
  assert.equal(match(line('其他',360)).reason,'target_row_missing')
  assert.equal(match(anchor).reason,'heading_missing')
  assert.equal(match(anchor,anchor,title).reason,'search_multiple')
  assert.equal(match(anchor,title,line('搜索网络结果',105)).reason,'search_results')
})

test('a low-confidence OCR search label still anchors the visible conversation row', () => {
  const bounds = { left: 0, top: 0, width: 900, height: 600 }
  const line = (text, x, y, confidence = 0.95) =>
    ({ text, confidence, bounds: { x, y, width: 60, height: 18 } })
  // The search glyph can score around 0.30 on real frames; the title may be
  // below the stricter header-only floor but still available when anchored.
  const frame = {
    source: 'ocr',
    complete: true,
    lines: [
      line('Q 搜索', 90, 20, 0.30),
      line('李四', 360, 20, 0.70),
      line('张三', 80, 60, 0.95),
      line('明天见', 80, 78, 0.95),
    ],
  }
  assert.deepEqual(locateConversation(frame, '张三', bounds), { state: 'row', x: 110, y: 69 })
})

test('recipient declarations preserve repeated characters and reject shortened names',()=>{
  for(const request of ['联系人是安安','微信联系人叫安安，打开会话','打开微信的安安的聊天记录','给安安发条消息'])
    assert.equal(namesContact(request,'安安'),true,request)
  for(const request of ['联系人是安安安','联系人是小安安','联系人是安安同学','消息里提到了安安'])
    assert.equal(namesContact(request,'安安'),false,request)
})

test('low confidence search cannot promote a noisy or conflicting title',()=>{
  const bounds={left:0,top:0,width:900,height:600}
  const label=(text,x,confidence)=>({text,confidence,bounds:{x,y:20,width:60,height:18}})
  const match=(...lines)=>locateConversation({source:'ocr',complete:true,lines},'张三',bounds)
  assert.equal(match(label('搜索',90,.3),label('张三',220,.91),label('李四',360,.95)).state,'ambiguous')
  assert.equal(match(label('搜索',90,.95),label('噪声',230,.35),label('张三',360,.95)).state,'selected')
  assert.equal(match(label('搜索',90,.3),label('张三',360,.95)).state,'header')
})
