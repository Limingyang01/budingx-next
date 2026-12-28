import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchBrowser } from '../../../tui/dist/browser/launcher.js'
import { loadBrowserConfig } from '../../../tui/dist/browser/config.js'
import { createPage } from '../../../tui/dist/browser/page.js'

const fixture = `<!doctype html><title>Browser fixture</title>
<style>#menu {display:none} #target:hover #menu {display:block}</style>
<span id="clock"></span><button id=b>Increment</button><output id=count>0</output>
<input id=query aria-label="Query"><input id=password type=password>
<select id=choice><option value=a>Apple</option><option value=b>Banana</option></select>
<div id=target role=button>Products <span id=menu>Banana menu</span></div>
<button id=ask>Confirm</button><button id=prompt>Prompt</button><p id=out></p>
<a id=open target=_blank href="/child">Window</a><form action="/submit"><button id=submit>Submit</button></form>
<div style="height:150vh"></div><button id=bottom>Bottom</button>
<script>
setInterval(()=>clock.textContent=Date.now(),10)
b.onclick=e=>{ if(e.isTrusted) count.textContent=+count.textContent+1 }
ask.onclick=()=>{ out.textContent=confirm('continue?')?'accepted':'dismissed' }
document.getElementById('prompt').onclick=()=>{ out.textContent=prompt('answer?')||'dismissed' }
query.onkeydown=e=>{ if(e.key==='ArrowDown') out.textContent='highlighted'; if(e.key==='Escape') out.textContent='closed' }
</script>`

test('SP012 real Chromium page operations', { skip: process.env.BUDINGX_BROWSER_E2E !== '1' }, async (t) => {
  let submits = 0
  const server = createServer((req, res) => {
    if (req.url.startsWith('/submit')) {
      submits++
      res.end('<title>Saved</title>Saved')
      return
    }
    if (req.url.startsWith('/failed')) {
      res.writeHead(503)
      res.end('failed')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(fixture)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const home = await mkdtemp(join(tmpdir(), 'budingx-sp012-page-'))
  let browser
  t.after(async () => {
    await browser?.close()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const signal = new AbortController().signal
  browser = await launchBrowser(home, loadBrowserConfig(home), signal)
  t.diagnostic(browser.version)

  const cdp = browser.cdp
  const { targetInfos } = await cdp.send('Target.getTargets')
  async function attach(id) {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: id, flatten: true })
    const ctx = await createPage(cdp, sessionId, id)
    t.after(() => ctx.dispose())
    return ctx
  }
  const page = await attach(targetInfos.find((i) => i.type === 'page').targetId)
  const run = (action, input = {}) => page.run(action, input, signal)
  const observe = async (expression) =>
    (await cdp.send('Runtime.evaluate', { expression, returnByValue: true }, page.sessionId)).result.value
  await run('navigate', { url: origin, wait: 'domcontentloaded' })
  await t.test('verify a single click by semantic outcome, never replay uncertain effects', async () => {
    await observe(`{
      const b = document.createElement('button')
      b.id = 'expand'
      b.setAttribute('aria-expanded','false')
      b.textContent = 'More'
      window.times = 0
      b.onclick = () => { window.times++; setTimeout(() => {
        b.setAttribute('aria-expanded','true')
        b.textContent = 'Download'
      }, 80) }
      document.body.prepend(b)
    }`)
    const result = await run('click', { selector:'#expand', verify:{ type:'expanded' } })
    assert.equal(result.verification, 'verified')
    assert.equal(result.dispatch, 'sent')
    assert.ok(result.metrics.clickDispatchMs >= 0)
    assert.ok(result.metrics.viewportWidth > 0)
    assert.ok(result.metrics.clickCleanupMs >= 0)
    const expanded = await run('click', { selector:'#expand', verify:{ type:'expanded' } })
    assert.equal(expanded.dispatch, 'not_needed')
    const uncertain = await run('click', { selector:'#expand', verify:{type:'visibleText',value:'Down'}, timeout:450 })
    assert.equal(uncertain.verification, 'unconfirmed')
    assert.equal(await observe('window.times'), 2)
    await assert.rejects(run('click', {selector:'#expand',verify:{type:'changed'}}), {code:'BROWSER_INVALID_ARGUMENT'})
    assert.equal(await observe('window.times'), 2)
    await observe('document.querySelector("#expand").remove()')
    const region = (await run('snapshot')).refs.find(item => item.name === 'Increment')
    await observe("document.getElementById('b').onclick=e=>{b.textContent='Increased'}")
    try {
      const changed = await run('click', { ref:region.ref, verify:{type:'changed',ref:region.ref} })
      assert.equal(changed.verification, 'verified')
    } finally {
      await observe("b.textContent='Increment';b.onclick=e=>{ if(e.isTrusted) count.textContent=+count.textContent+1 }")
    }
  })
  await t.test('menu click returns scoped live refs without a second lookup or guessing among old menus', async () => {
    await observe(`{
      const section = document.createElement('section')
      section.id = 'quick'
      section.innerHTML = '<button aria-haspopup="menu" aria-controls="new-menu" id="more">More</button><div role="menu"><button role="menuitem">Download</button></div><div role="menu" id="new-menu" hidden><button role="menuitem">Download</button><button role="menuitem">Download History</button></div>'
      document.body.prepend(section)
      document.getElementById('more').onclick = () => setTimeout(() => { document.getElementById('new-menu').hidden = false }, 80)
    }`)
    try {
      const menu = await run('click', {selector:'#more',verify:{type:'visibleText',value:'Download'}})
      assert.equal(menu.dispatch,'sent')
      const repeated = await run('click', {selector:'#more',verify:{type:'visibleText',value:'Download'}})
      assert.equal(repeated.dispatch, 'not_needed')
      assert.equal(repeated.menu.items[0].ref, menu.menu.items[0].ref)
      assert.deepEqual(menu.menu.items.map(item=>item.name),['Download','Download History'])
      assert.equal(menu.menu.untrusted,true)
      for(const key of ['mouseMoveMs','mouseDownMs','mouseUpMs','clickRecheckMs']) assert.ok(menu.metrics[key] >= 0)
      const clicked = await run('click',{ref:menu.menu.items[0].ref})
      assert.equal(clicked.dispatch,'sent')
    } finally { await observe("document.getElementById('quick').remove()") }
  })
  await t.test('search input, submit button and results have distinct observable states', async () => {
    await observe(`{
      const form = document.createElement('form')
      form.id = 'lookup'
      form.innerHTML = '<input type="search" placeholder="Report"><input type="submit" value="Search reports"><output>Report233</output><button type="button"><svg><title>Reset filters</title></svg></button>'
      window.searchSubmits = 0
      window.submitClicks = []
      window.addEventListener('click', window.trackSubmit = e => {
        if (e.target.type === 'submit') window.submitClicks.push(e)
      }, true)
      form.onsubmit = e => { e.preventDefault(); window.searchSubmits++; form.querySelector('output').textContent = form.elements[0].value }
      document.body.prepend(form)
    }`)
    try {
      const { refs } = await run('snapshot')
      const field = refs.find(row => row.name === 'Report')
      const button = refs.find(row => row.name === 'Search reports')
      const typed = await run('type', { ref: field.ref, text: 'Report C05' })
      assert.equal(await observe("lookup.querySelector('output').textContent"), 'Report233')
      assert.equal(field.role, 'searchbox')
      assert.equal(typed.enterSent, false)
      assert.equal(button.role, 'button')
      assert.ok(refs.some(row => row.name === 'Reset filters'))
      await run('click', { ref: button.ref })
      assert.equal(await observe("lookup.querySelector('output').textContent"), 'Report C05')
      const submitted = await run('type', { ref: field.ref, text: 'Report C06', clear: true, submit: true })
      assert.equal(submitted.enterSent, true)
      assert.deepEqual(await observe('window.submitClicks.map(e => [e.isTrusted, e.detail, e.defaultPrevented])'),
        [[true, 1, false], [true, 0, false]])
      assert.equal(await observe("lookup.querySelector('output').textContent"), 'Report C06')
      assert.equal(await observe('window.searchSubmits'), 2)
      await run('pressKey', { ref: field.ref, key: 'Enter' })
      assert.equal(await observe('window.searchSubmits'), 3)
      await observe(`lookup.elements[0].onkeydown = () => {
        const substitute = document.createElement('button')
        substitute.type = 'submit'
        lookup.prepend(substitute)
      }`)
      const changed = await run('pressKey', { ref: field.ref, key: 'Enter' })
      assert.equal(await observe('window.searchSubmits'), 3)
      assert.equal(changed.state, 'outcome_unknown')
    } finally {
      await observe("window.removeEventListener('click', window.trackSubmit, true); lookup.remove()")
    }
  })
  await t.test('pressKey accepts desktop names and uses only the currently focused editable field', async () => {
    await observe('query.focus()')
    await run('pressKey', { key: 'down' })
    assert.equal(await observe('out.textContent'), 'highlighted')
    await run('pressKey', { key: 'esc' })
    assert.equal(await observe('out.textContent'), 'closed')
    await observe('password.focus()')
    await assert.rejects(run('pressKey', { key: 'SelectAll' }), { code: 'BROWSER_PASSWORD_FIELD' })
    await assert.rejects(run('pressKey', { key: 'Enter' }), { code: 'BROWSER_PASSWORD_FIELD' })
    await observe('password.blur()')
    await assert.rejects(run('pressKey', { key: 'Enter' }), { code: 'BROWSER_ELEMENT_NOT_EDITABLE' })
  })
  await t.test('click waits for a late menu without replaying the action', async () => {
    await observe(`window.clicks = 0; setTimeout(() => {
      const btn = document.createElement('button')
      btn.id = 'late'
      btn.textContent = 'Late menu'
      btn.onclick = () => window.clicks++
      document.body.prepend(btn)
    }, 140)`)
    try {
      await run('click', { text: 'Late menu', timeout: 2000 })
      assert.equal(await observe('window.clicks'), 1)
    } finally {
      await observe("document.getElementById('late')?.remove()")
    }
  })
  await t.test('a focused key never follows a switch of input between lookup and dispatch', async () => {
    await observe(`query.focus(); window.receivedKeys = 0
      document.addEventListener('keydown', () => window.receivedKeys++, {once:true})`)
    let change
    await assert.rejects(page.run('pressKey', { key: 'Enter' }, signal, () => {
      change ??= observe('password.focus()')
    }), { code: 'BROWSER_STALE_REF' })
    await change
    assert.equal(await observe('window.receivedKeys'), 0)
    await observe('password.blur()')
  })
  await t.test('invalid wait selector returns a CSS diagnostic', async () => {
    await assert.rejects(run('wait', { for: 'selector', value: 'button:has-text("OK")' }), {
      code: 'BROWSER_INVALID_SELECTOR', message: /CSS/
    })
  })
  await t.test('select cannot choose a disabled optgroup child', async () => {
    await observe(`choice.insertAdjacentHTML('beforeend', '<optgroup disabled><option value="c">Cherry</option></optgroup>')`)
    try {
      await assert.rejects(run('select', { selector: '#choice', value: 'c' }), {
        code: 'BROWSER_ELEMENT_NOT_EDITABLE'
      })
    } finally {
      await observe("choice.lastChild.remove()")
    }
  })
  await t.test('window scroll rejects negative distance instead of reporting success', async () => {
    await assert.rejects(run('scroll', { direction: 'down', amount: -1 }), { code: 'BROWSER_INVALID_ARGUMENT' })
  })
  await t.test('click rejects conflicting targets without dispatch', async () => {
    await assert.rejects(run('click', { selector: '#b', text: 'Other' }), { code: 'BROWSER_INVALID_ARGUMENT' })
    assert.equal(await observe('count.textContent'), '0')
  })
  await t.test('text target changing on mouse move cancels click', async () => {
    await observe(`{
      const card = document.createElement('div')
      card.id = 'changing'
      card.textContent = 'Preview'
      card.onmousemove = () => { card.textContent = 'Publish' }
      card.onclick = () => { card.dataset.clicked = 'yes' }
      document.body.prepend(card)
    }`)
    try {
      await assert.rejects(run('click', { text: 'Preview' }), { code: 'BROWSER_STALE_REF' })
      assert.equal(await observe('changing.dataset.clicked'), undefined)
    } finally {
      await observe('changing.remove()')
    }
  })
  await t.test('click recovers from invalid CSS using exact text or a pointer card ref', async () => {
    await observe(`{
      const cards = document.createElement('section')
      cards.id = 'cards'
      cards.innerHTML = '<div style="cursor:pointer"><span>Chart   A01</span></div><div hidden>Chart A01</div><div>Chart A010</div>'
      cards.addEventListener('click', e => { if (e.isTrusted) cards.dataset.clicked = e.target.innerText })
      document.body.prepend(cards)
    }`)
    try {
      await assert.rejects(run('click', { selector: 'text=Chart A01' }), {
        code: 'BROWSER_INVALID_SELECTOR', message: /CSS.*ref.*text/
      })
      await run('click', { text: 'Chart A01' })
      assert.equal(await observe('cards.dataset.clicked'), 'Chart A01')
      const rows = (await run('snapshot')).refs.filter(row => row.name === 'Chart A01')
      assert.equal(rows.length, 1)
      await observe("cards.dataset.clicked = ''; cards.lastChild.textContent = 'Chart A01'")
      await assert.rejects(run('click', { text: 'Chart A01' }), { code: 'BROWSER_ELEMENT_AMBIGUOUS' })
      assert.equal(await observe('cards.dataset.clicked'), '')
      await run('click', { ref: rows[0].ref })
      assert.equal(await observe('cards.dataset.clicked'), 'Chart A01')
    } finally {
      await observe('cards.remove()')
    }
  })
  await t.test('AC-PA-01/02/03 unrelated mutation preserves ref, replacement blocks input', async () => {
    const snap = await run('snapshot')
    const ref = snap.refs.find((el) => el.name === 'Increment').ref
    await run('click', { ref })
    assert.equal(await observe('count.textContent'), '1')
    await observe('b.replaceWith(b.cloneNode(true))')
    await assert.rejects(run('click', { ref }), { code: 'BROWSER_STALE_REF' })
    await assert.rejects(run('click', { selector: 'button' }), { code: 'BROWSER_ELEMENT_AMBIGUOUS' })
    await assert.rejects(run('click', { selector: '#missing' }), { code: 'BROWSER_ELEMENT_NOT_FOUND' })
    await run('type', { selector: '#query', text: 'hello' })
    await run('type', { selector: '#query', text: 'world', clear: true })
    assert.equal(await observe('query.value'), 'world')
    await run('type', { text: '电风扇', clear: true })
    assert.equal(await observe('query.value'), '电风扇')
    await observe('query.blur()')
    await assert.rejects(run('type', { text: '不要输入' }), { code: 'BROWSER_ELEMENT_NOT_EDITABLE' })
    assert.equal(await observe('query.value'), '电风扇')
    await run('select', { selector: '#choice', label: 'Banana' })
    assert.equal(await observe('choice.value'), 'b')
    await run('scroll', { selector: '#bottom' })
    assert.ok((await observe('window.scrollY')) > 100)
    await assert.rejects(run('type', { selector: '#password', text: 'sensitive' }), {
      code: 'BROWSER_PASSWORD_FIELD'
    })
    assert.equal(await observe('password.value'), '')
    await observe('query.onfocus=()=>password.focus(); query.blur()')
    await assert.rejects(run('type', { selector: '#query', text: 'private' }))
    assert.equal(await observe('password.value'), '')
    await observe('query.onfocus=null')
  })
  await t.test('AC-PA-05 one shot prompt/confirm, child stays separate', async () => {
    await run('click', { selector: '#ask', onDialog: { type: 'confirm', accept: true } })
    assert.equal(await observe('out.textContent'), 'accepted')
    await run('click', { selector: '#ask' })
    assert.equal(await observe('out.textContent'), 'dismissed')
    await run('click', {
      selector: '#prompt',
      onDialog: { type: 'prompt', accept: true, promptText: 'orange' }
    })
    assert.equal(await observe('out.textContent'), 'orange')
    const parentValue = await observe('query.value')
    await run('click', { selector: '#open' })
    const { targetInfos } = await cdp.send('Target.getTargets')
    const child = await attach(targetInfos.find((i) => i.openerId === page.pageId).targetId)
    await child.run('wait', { for: 'url', value: origin + '/child' }, signal)
    await child.run('wait', { for: 'selector', value: '#query' }, signal)
    await child.run('type', { selector: '#query', text: 'child' }, signal)
    assert.equal(await observe('query.value'), parentValue)
    assert.equal(
      (await cdp.send('Runtime.evaluate', { expression: 'query.value' }, child.sessionId)).result.value,
      'child'
    )
  })
  await t.test('AC-PA-10 hover CSS menu and send keyboard controls', async () => {
    await run('hover', { selector: '#target' })
    assert.equal(await observe('getComputedStyle(menu).display'), 'block')
    await run('pressKey', { selector: '#query', key: 'ArrowDown' })
    assert.equal(await observe('out.textContent'), 'highlighted')
    await run('pressKey', { selector: '#query', key: 'Escape' })
    assert.equal(await observe('out.textContent'), 'closed')
    await assert.rejects(run('pressKey', { selector: '#query', key: 'arbitrary' }), {
      code: 'BROWSER_UNSUPPORTED'
    })
  })
  await t.test('AC-PA-11 real page exception and failing HTTP response', async () => {
    await observe("setTimeout(()=>{throw Error('secret-value')},0); fetch('/failed?token=secret-value')")
    await run('wait', { for: 'network_idle', timeout: 5000 })
    const { entries } = await run('diagnostics')
    assert.ok(entries.some((e) => e.kind === 'js_error'))
    assert.ok(entries.some((e) => e.kind === 'http_error' && e.status === 503))
    assert.doesNotMatch(JSON.stringify(entries), /secret-value/)
  })
  await t.test('AC-PA-04 replaced on mousedown reports unknown, replacement receives no click', async () => {
    await observe(
      `window.newClicks=0;const old=document.createElement('button');old.id='replace-on-down'; old.textContent='Replace';document.body.prepend(old);old.onmousedown=()=>{const next=old.cloneNode(true);next.onclick=()=>newClicks++;old.replaceWith(next)}`
    )
    const result = await run('click', { selector: '#replace-on-down' })
    assert.equal(result.state, 'outcome_unknown')
    assert.equal(await observe('newClicks'), 0)
  })
  await t.test('AC-PA-01 bounded snapshot, open shadow root and same-origin frame', async () => {
    await observe(
      `const host=document.createElement('div');host.id='sh';document.body.prepend(host);const shadow=host.attachShadow({mode:'open'});shadow.innerHTML='<button id="inside-shadow">Shadow action</button>';shadow.firstChild.onclick=e=>{if(e.isTrusted)host.dataset.clicked='yes'};const frame=document.createElement('iframe');frame.id='inner';frame.srcdoc='<button id="inside-frame" onclick="document.body.dataset.clicked=event.isTrusted">Frame action</button>';document.body.prepend(frame)`
    )
    await run('wait', { for: 'selector', value: '#inside-frame' })
    await run('click', { selector: '#inside-shadow' })
    await run('click', { selector: '#inside-frame' })
    assert.equal(await observe("document.getElementById('sh').dataset.clicked"), 'yes')
    assert.equal(
      await observe("document.getElementById('inner').contentDocument.body.dataset.clicked"),
      'true'
    )
    await observe(
      "for(let i=0;i<350;i++){const b=document.createElement('button');b.title='z'.repeat(150);document.body.append(b)}"
    )
    const snap = await run('snapshot')
    assert.ok(snap.truncated)
    assert.ok(JSON.stringify(snap).length < 32768)
  })
  await t.test('AC-PA-04 normal navigation submits once', async () => {
    const result = await run('click', { selector: '#submit' })
    assert.equal(result.state, 'navigated')
    await run('wait', { for: 'url', value: origin + '/submit?' })
    assert.equal(submits, 1)
  })
})
