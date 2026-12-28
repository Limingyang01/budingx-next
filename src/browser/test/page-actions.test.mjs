import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserHost } from '../../tui/dist/browser/tools.js'

test('Browser exposes runtime options and distinguishes navigation and DOM waits', () => {
  const { tool } = createBrowserHost({ getMode: () => 'full_access' })
  const fields = tool.parameters.properties
  for (const key of ['button', 'timeout', 'include_text', 'limit']) assert.ok(fields[key], key)
  assert.ok(fields.wait.enum.includes('networkidle'))
  assert.ok(fields.for.enum.includes('network_idle'))
})

test('Browser describes click targeting and retains only safe selector metadata', () => {
  const { tool } = createBrowserHost({ getMode: () => 'full_access' })
  assert.match(tool.parameters.properties.selector.description, /CSS/)
  assert.match(tool.parameters.properties.text.description, /click/)
  assert.deepEqual(tool.redactInput({ action: 'click', selector: '#private' }), {
    action: 'click', selector: '[redacted]'
  })
  assert.deepEqual(tool.redactInput({ action: 'click', text: 'private' }), {
    action: 'click', text: '[length 7]'
  })
})

function fakeConnection() {
  const listeners = new Map()
  const calls = []
  return {
    calls,
    async send(method, params, session) {
      calls.push({ method, params, session })
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { id: 'frame', url: 'http://localhost/', loaderId: 'doc' } } }
      return {}
    },
    on(method, listener) {
      const group = listeners.get(method) ?? new Set()
      group.add(listener)
      listeners.set(method, group)
      return () => group.delete(listener)
    },
    event(method, params, session = 'ours') {
      for (const listener of listeners.get(method) ?? []) listener(params, session)
    }
  }
}

async function harness(t) {
  const implementation = await import('../../tui/dist/browser/page.js').catch((error) => {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url?.endsWith('/browser/page.js')) return {}
    throw error
  })
  assert.equal(typeof implementation.createPage, 'function', 'Browser 页面上下文应支持目标标签页')
  const cdp = fakeConnection()
  const page = await implementation.createPage(cdp, 'ours', 'page1')
  t.after(() => page.dispose())
  return { cdp, page }
}

test('AC-PA-11 diagnostics isolates pages, redacts URLs and distinguishes HTTP errors from network failures', async (t) => {
  const { cdp, page } = await harness(t)
  const url = 'http://localhost/api/task?password=SENSITIVE#SENSITIVE'
  cdp.event('Network.requestWillBeSent', { requestId: 'a', request: { url } })
  cdp.event('Network.loadingFailed', { requestId: 'a', errorText: 'net::ERR_CONNECTION_REFUSED' })
  cdp.event('Network.responseReceived', { requestId: 'b', response: { status: 503, url } })
  cdp.event('Runtime.exceptionThrown', {
    exceptionDetails: {
      text: 'SENSITIVE',
      exception: { className: 'TypeError', description: 'SENSITIVE' },
      url
    }
  })
  cdp.event('Runtime.exceptionThrown', { exceptionDetails: { text: 'OTHER_PAGE' } }, 'other')
  const { entries } = await page.run('diagnostics', {}, new AbortController().signal)
  assert.deepEqual(
    entries.map((entry) => entry.kind),
    ['request_failed', 'http_error', 'js_error']
  )
  assert.equal(entries[1].status, 503)
  assert.doesNotMatch(JSON.stringify(entries), /SENSITIVE|OTHER_PAGE/)
})

test('AC-PA-05 default dialog handling dismisses only events on the target page', async (t) => {
  const { cdp } = await harness(t)
  cdp.event(
    'Page.javascriptDialogOpening',
    { type: 'confirm', message: 'ignore', url: 'http://localhost' },
    'other'
  )
  cdp.event('Page.javascriptDialogOpening', { type: 'prompt', message: 'ignore', url: 'http://localhost' })
  const handled = cdp.calls.filter((call) => call.method === 'Page.handleJavaScriptDialog')
  assert.equal(handled.length, 1)
  assert.equal(handled[0].params.accept, false)
  assert.equal(handled[0].session, 'ours')
})

test('network idle drops orphaned requests from a previous document but preserves the committing request', async t => {
  const { cdp, page } = await harness(t)
  const url = 'http://localhost/'
  const signal = new AbortController().signal
  const wait = timeout => page.run('wait',{for:'network_idle',timeout},signal)
  cdp.event('Network.requestWillBeSent',{frameId:'frame', loaderId:'doc', requestId:'old', request:{url}})
  cdp.event('Network.requestWillBeSent',{frameId:'frame', loaderId:'new', requestId:'current', request:{url}})
  cdp.event('Page.frameNavigated',{frame:{id:'frame',url,loaderId:'new'}})
  await assert.rejects(wait(650),{code:'BROWSER_TIMEOUT'})
  cdp.event('Network.loadingFinished',{requestId:'current'})
  await wait(1800)
})
