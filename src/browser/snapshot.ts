type NativeGuard = { arm(target: Element, event: string): void; received: boolean; clear(): void }
type GuardWindow = Window & { __budingxInputGuard?: NativeGuard }

// The isolated world guards native input between hit testing and Chromium dispatch.
// A newly committed document starts with no armed element for the in-flight action.
export function guardNativeInput() {
  const win = window as GuardWindow
  win.__budingxInputGuard?.clear()
  let target: Element | undefined
  let expectedEvent = ''
  let submitter: HTMLInputElement | HTMLButtonElement | undefined
  let form: HTMLFormElement | null = null
  let enterDown = false
  const events = [
    'pointerdown',
    'pointerup',
    'pointermove',
    'pointerover',
    'pointerenter',
    'mousedown',
    'mouseup',
    'mousemove',
    'mouseover',
    'mouseenter',
    'click',
    'auxclick',
    'contextmenu',
    'keydown',
    'keypress',
    'keyup'
  ]
  const intercept = (event: Event) => {
    if (!event.isTrusted) return
    if (target?.isConnected && event.composedPath().includes(target)) {
      if (event.type === expectedEvent) guard.received = true
      if (expectedEvent === 'keydown' && event instanceof KeyboardEvent)
        enterDown = event.type !== 'keyup' && event.key === 'Enter' && guard.received
      return
    }
    // Chromium activates the form's default button with a trusted, zero-detail
    // click when Enter is pressed in a text field. Never follow a replacement.
    if (enterDown && event.type === 'click' && event instanceof MouseEvent && event.detail === 0) {
      enterDown = false
      if (target instanceof HTMLInputElement && target.matches(':focus') && target.form === form &&
          submitter && event.target === submitter && submitter.form === form &&
          submitter.type === 'submit' && submitter.matches(':default:enabled')) return
      guard.received = false
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const clear = () => {
    for (const type of events) win.removeEventListener(type, intercept, true)
    delete win.__budingxInputGuard
  }
  const guard: NativeGuard = {
    arm: (element, event) => {
      target = element
      expectedEvent = event
      if (event === 'keydown' && element instanceof HTMLInputElement && element.form &&
          ['text', 'search', 'email', 'url', 'tel', 'number'].includes(element.type)) {
        form = element.form
        submitter = Array.from(form.elements).find((control): control is HTMLInputElement | HTMLButtonElement =>
          (control instanceof HTMLInputElement || control instanceof HTMLButtonElement) &&
          control.type === 'submit' && control.matches(':default:enabled'))
      }
    },
    received: false,
    clear
  }
  win.__budingxInputGuard = guard
  for (const type of events) win.addEventListener(type, intercept, true)
}

// Installed only in the browser driver's isolated world. Keep this function self-contained.
export function installPageProbe(prefix: string) {
  let nextRef = 0
  const refs = new Map<string, { element: WeakRef<HTMLElement>; document: WeakRef<Document> }>()
  const names = new WeakMap<HTMLElement, string>()
  const interactive =
    'a[href],button,input,select,textarea,[role],[contenteditable="true"],[onclick],[tabindex]'

  function elements(selector: string) {
    const matches: HTMLElement[] = []
    function visit(root: Document | ShadowRoot, frames: boolean) {
      try {
        for (const match of root.querySelectorAll<HTMLElement>(selector)) matches.push(match)
      } catch {
        throw Error('BROWSER_INVALID_SELECTOR')
      }
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) visit(element.shadowRoot, frames)
        if (frames && element.localName === 'iframe') {
          const child = (element as HTMLIFrameElement).contentDocument
          if (child) visit(child, false)
        }
      }
    }
    visit(document, true)
    return matches
  }

  function reference(element: HTMLElement) {
    let ref = names.get(element)
    if (ref && refs.has(ref)) return ref
    ref = prefix + '-' + ++nextRef
    if (refs.size >= 4096) refs.delete(refs.keys().next().value!)
    refs.set(ref, { element: new WeakRef(element), document: new WeakRef(element.ownerDocument) })
    names.set(element, ref)
    return ref
  }

  function resolve(input: Record<string, unknown>): HTMLElement {
    if (typeof input.ref === 'string') {
      const entry = refs.get(input.ref)
      const found = entry?.element.deref()
      if (
        !found?.isConnected ||
        found.ownerDocument !== entry?.document.deref() ||
        (found.ownerDocument !== document &&
          (found.ownerDocument.defaultView?.frameElement as HTMLIFrameElement | null)?.contentDocument !==
            found.ownerDocument)
      )
        throw Error('BROWSER_STALE_REF')
      return found
    }
    if (typeof input.selector !== 'string' || !input.selector.length) throw Error('BROWSER_ELEMENT_NOT_FOUND')
    const found = elements(input.selector)
    if (found.length !== 1)
      throw Error(found.length ? 'BROWSER_ELEMENT_AMBIGUOUS' : 'BROWSER_ELEMENT_NOT_FOUND')
    return found[0]
  }

  function visible(el: HTMLElement) {
    const style = el.ownerDocument.defaultView!.getComputedStyle(el)
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && style.visibility === 'visible' &&
      el.checkVisibility({ opacityProperty: true })
  }

  function pointerCard(el: HTMLElement) {
    const win = el.ownerDocument.defaultView!
    return win.getComputedStyle(el).cursor === 'pointer' &&
      (!el.parentElement || win.getComputedStyle(el.parentElement).cursor !== 'pointer')
  }

  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ')

  function clickByText(text: string) {
    const target = normalize(text)
    if (!target) throw Error('BROWSER_INVALID_ARGUMENT')
    const matches = new Set<HTMLElement>()
    // Keep the innermost matching label, not every wrapper with identical innerText.
    for (const el of elements('*')) {
      if (el.localName === 'body' || el.localName === 'html' || !visible(el)) continue
      const label = el.innerText
      if (typeof label !== 'string' || normalize(label) !== target) continue
      for (let parent = el.parentElement; parent; parent = parent.parentElement) matches.delete(parent)
      matches.add(el)
    }
    if (matches.size !== 1)
      throw Error(matches.size ? 'BROWSER_ELEMENT_AMBIGUOUS' : 'BROWSER_ELEMENT_NOT_FOUND')
    const [match] = matches
    if (match.closest(':disabled,[aria-disabled="true"],[inert]')) throw Error('BROWSER_ELEMENT_NOT_EDITABLE')
    return match
  }

  function downloadLink(el: HTMLElement) {
    const anchor = el.closest('a[href]')
    const raw = anchor?.getAttribute('href')?.trim()
    if (!anchor || !raw || raw.startsWith('#') || !URL.canParse(raw, anchor.baseURI)) return
    const url = new URL(raw, anchor.baseURI)
    if (['http:', 'https:', 'blob:'].includes(url.protocol) && url.origin === location.origin &&
      !url.username && !url.password) return url.href
  }

  function describe(el: HTMLElement) {
    const input = el as HTMLInputElement
    const tag = el.localName
    const role =
      el.getAttribute('role') ||
      (
        {
          a: 'link',
          button: 'button',
          select: 'combobox',
          textarea: 'textbox',
          input:
            (
              { checkbox: 'checkbox', radio: 'radio', search: 'searchbox', submit: 'button', button: 'button',
                reset: 'button', image: 'button' } as Record<
                string,
                string
              >
            )[input.type] ?? 'textbox'
        } as Record<string, string>
      )[tag] ||
      tag
    const labelled = el
      .getAttribute('aria-labelledby')
      ?.split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent || '')
      .join(' ')
    const label =
      el.getAttribute('aria-label') ||
      labelled ||
      input.labels?.[0]?.textContent ||
      (tag === 'input' && ['submit', 'button', 'reset'].includes(input.type) && input.value) ||
      (tag === 'input' && input.type === 'image' && input.alt) ||
      el.innerText ||
      (role === 'button' && el.querySelector('svg > title')?.textContent) ||
      input.placeholder ||
      el.title ||
      ''
    return {
      ref: reference(el),
      ...(downloadLink(el) ? { downloadLink: true } : {}),
      role,
      ...(el.hasAttribute('aria-expanded') ? { expanded: el.getAttribute('aria-expanded') === 'true' } : {}),
      name: label.trim().replace(/\s+/g, ' ').slice(0, 120),
      disabled: el.matches(':disabled,[aria-disabled="true"]'),
      ...(input.type === 'radio' || input.type === 'checkbox' ? { checked: input.checked } : {})
    }
  }

  function hit(el: HTMLElement, x: number, y: number) {
    const root = el.getRootNode() as Document | ShadowRoot
    const first = root.elementFromPoint(x, y)
    return first === el || (!!first && el.contains(first))
  }

  function geometry(el: HTMLElement) {
    if (!visible(el)) return null
    const bounds = el.getBoundingClientRect()
    const win = el.ownerDocument.defaultView!
    const left = Math.max(0, bounds.left)
    const right = Math.min(win.innerWidth, bounds.right)
    const top = Math.max(0, bounds.top)
    const bottom = Math.min(win.innerHeight, bounds.bottom)
    if (left >= right || top >= bottom) return null
    let x = (left + right) / 2
    let y = (top + bottom) / 2
    if (!hit(el, x, y)) return null
    const frame = win.frameElement as HTMLElement | null
    if (frame) {
      const rect = frame.getBoundingClientRect()
      x += rect.left + frame.clientLeft
      y += rect.top + frame.clientTop
      if (!hit(frame, x, y)) return null
    }
    return { x, y, width: bounds.width, height: bounds.height }
  }

  function assertFocused(el: HTMLElement) {
    const root = el.getRootNode() as Document | ShadowRoot
    if (
      !el.isConnected ||
      root.activeElement !== el ||
      (el.ownerDocument.defaultView?.frameElement &&
        document.activeElement !== el.ownerDocument.defaultView.frameElement)
    )
      throw Error('BROWSER_STALE_REF')
  }

  function focus(el: HTMLElement) {
    el.focus()
    assertFocused(el)
  }

  function editable(el: HTMLElement) {
    if (el.matches('input[type=password]')) throw Error('BROWSER_PASSWORD_FIELD')
    if (
      el.matches('input[readonly],textarea[readonly]') ||
      (!el.matches(
        'textarea,input:not([type]),input:is([type=text],[type=search],[type=url],[type=tel],[type=email],[type=number])'
      ) &&
        !el.isContentEditable)
    )
      throw Error('BROWSER_ELEMENT_NOT_EDITABLE')
  }

  function typingTarget(input: Record<string, unknown>, action: string): HTMLElement {
    if ((action !== 'type' && action !== 'pressKey') || input.ref !== undefined || input.selector !== undefined)
      return resolve(input)
    let target = document.activeElement
    if (target?.localName === 'iframe') {
      target = (target as HTMLIFrameElement).contentDocument?.activeElement ?? null
    }
    while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement
    if (!target || typeof (target as HTMLElement).focus !== 'function') throw Error('BROWSER_ELEMENT_NOT_EDITABLE')
    const element = target as HTMLElement
    editable(element)
    return element
  }

  function check(el: HTMLElement, action: string) {
    if (!el.isConnected) throw Error('BROWSER_STALE_REF')
    if (el.matches(':disabled,[aria-disabled="true"]') && action !== 'hover') return null
    if (action === 'type') {
      editable(el)
      if (!visible(el)) return null
      // Typing checks actual focus in perform. It does not use a pointer hit point.
      return { x: 0, y: 0, width: 0, height: 0 }
    }
    if (action === 'pressKey' && el.matches('input[type=password]')) throw Error('BROWSER_PASSWORD_FIELD')
    return geometry(el)
  }

  // Keep the comparison inside the isolated world. No page text leaves this probe.
  const menuSelector = '[role="menu"],[role="listbox"]'
  let visibleMenus = new Set<Element>()
  let menuScope: { document: Document; id: string } | undefined
  let previousRegion: { ref: string; content: string } | undefined
  function verify(input: Record<string, unknown>, before: boolean) {
    const { type, value } = input
    if (type === 'visibleText') {
      const text = normalize(String(value))
      // Pin the relationship before dispatch; the trigger may be replaced on click.
      if (before) {
        const trigger = resolve({ ref: input.trigger })
        const id = trigger.getAttribute('aria-controls')
        const doc = trigger.ownerDocument
        menuScope = id && (trigger.getAttribute('aria-haspopup') === 'menu' ||
          doc.getElementById(id)?.matches(menuSelector)) ? { document: doc, id } : undefined
      }
      const nodes = menuScope
        ? Array.from(menuScope.document.getElementById(menuScope.id)?.querySelectorAll<HTMLElement>('*') ?? [])
        : elements('*')
      return nodes.some(el => !['SCRIPT','STYLE','NOSCRIPT'].includes(el.tagName) &&
        normalize(el.textContent ?? '') === text && visible(el) && normalize(el.innerText ?? '') === text)
    }
    const element = resolve(input)
    if (!visible(element)) return false
    if (type === 'expanded') return element.getAttribute('aria-expanded') === String(value ?? true)
    const content = normalize(element.innerText)
    if (before) {
      previousRegion = { ref: String(input.ref), content }
      return false
    }
    return previousRegion?.ref === input.ref && previousRegion?.content !== content &&
      element.getAttribute('aria-busy') !== 'true' && !!content
  }
  return {
    menu(input: Record<string, unknown>) {
      const trigger = resolve(input)
      const id = trigger.getAttribute('aria-controls')
      const controlled = id && trigger.ownerDocument.getElementById(id)
      const candidates = id
        ? (controlled && controlled.matches(menuSelector) && visible(controlled) ? [controlled] : [])
        : input.existing ? [] : Array.from(trigger.ownerDocument.querySelectorAll<HTMLElement>(menuSelector))
            .filter(menu => !visibleMenus.has(menu) && visible(menu))
      if (candidates.length !== 1) return null
      const menu = candidates[0]
      const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"],[role="option"],button,a[href]'))
        .filter(el => visible(el) && !el.parentElement?.closest('[role="menuitem"],[role="option"]'))
        .slice(0, 12).map(describe)
      return items.length ? { items, untrusted: true } : null
    },
    verify(input: Record<string, unknown>, phase: string) {
      if (phase === 'before') previousRegion = undefined
      return verify(input, phase === 'before')
    },
    snapshot(input: Record<string, unknown>, action = '') {
      const filter = action === 'find' ? normalize(String(input.text)).toLowerCase() : ''
      const all = elements('*').filter(el => (el.matches(interactive) || pointerCard(el)) && visible(el))
      const text = input.include_text === false ? '' : (document.body?.innerText || '').slice(0, 8001)
      const info = {
        url: location.href.slice(0, 1024),
        title: document.title.slice(0, 256),
        refs: [] as ReturnType<typeof describe>[],
        text: text.slice(0, 8000),
        truncated: text.length > 8000,
        untrusted: true
      }
      let room = 28000 - JSON.stringify(info).length
      for (const el of all) {
        if (info.refs.length >= 200) { info.truncated = true; break }
        const row = describe(el)
        if (filter && !normalize(row.name).toLowerCase().includes(filter)) continue
        room -= JSON.stringify(row).length + 1
        if (room < 0) { info.truncated = true; break }
        info.refs.push(row)
      }
      return info
    },
    resolve,
    reference,
    pin(input: Record<string, unknown>) {
      return reference(resolve(input))
    },
    wait(input: Record<string, unknown>) {
      if (input.for === 'selector') return elements(String(input.value)).some(visible)
      if (input.for === 'text') return document.body?.innerText.includes(String(input.value))
      return false
    },
    prepare(input: Record<string, unknown>, action: string) {
      const text = action === 'click' && typeof input.text === 'string' ? input.text : undefined
      const el = text !== undefined && input.ref === undefined ? clickByText(text) : typingTarget(input, action)
      if (text !== undefined && (normalize(el.innerText) !== normalize(text) ||
        el.closest(':disabled,[aria-disabled="true"],[inert]'))) throw Error('BROWSER_STALE_REF')
      const rect = el.getBoundingClientRect()
      const win = el.ownerDocument.defaultView!
      if (action === 'scroll' || rect.left < 0 || rect.top < 0 || rect.bottom > win.innerHeight ||
          rect.right > win.innerWidth || win.frameElement)
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      return { ref: reference(el), point: check(el, action),
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, viewportScale: window.devicePixelRatio }
    },
    perform(input: Record<string, unknown>, action: string) {
      const el = resolve(input)
      const point = check(el, action)
      if (!point) throw Error('BROWSER_ELEMENT_NOT_VISIBLE')
      if (action === 'click' && !input.expectDownload)
        visibleMenus = new Set(Array.from(el.ownerDocument.querySelectorAll<HTMLElement>(menuSelector)).filter(visible))
      const selectAll = action === 'pressKey' && input.selectAll === true
      if (action === 'type' || selectAll) {
        if (selectAll) editable(el)
        const text = selectAll ? '' : input.text
        if (typeof text !== 'string') throw Error('BROWSER_INVALID_ARGUMENT')
        if (input.selector === undefined && input.focusedTarget === true) assertFocused(el)
        else focus(el)
        if (selectAll || input.clear) {
          if (el.isContentEditable) {
            const range = el.ownerDocument.createRange()
            range.selectNodeContents(el)
            const selection = el.ownerDocument.getSelection()
            selection?.removeAllRanges()
            selection?.addRange(range)
          } else (el as HTMLInputElement).select()
        }
        if (selectAll) return point
        if (text.length || input.clear) {
          const operation = text.length ? 'insertText' : 'delete'
          if (!el.ownerDocument.execCommand(operation, false, text))
            throw Error('BROWSER_ELEMENT_NOT_EDITABLE')
        }
      } else if (action === 'select') {
        if (el.localName !== 'select') throw Error('BROWSER_UNSUPPORTED')
        const select = el as HTMLSelectElement
        const choices = Array.from(select.options).filter((o) =>
          input.value !== undefined ? o.value === input.value : o.label === input.label
        )
        if (choices.length !== 1)
          throw Error(choices.length ? 'BROWSER_ELEMENT_AMBIGUOUS' : 'BROWSER_ELEMENT_NOT_FOUND')
        if (choices[0].matches(':disabled')) throw Error('BROWSER_ELEMENT_NOT_EDITABLE')
        select.selectedIndex = choices[0].index
        select.dispatchEvent(new Event('input', { bubbles: true }))
        select.dispatchEvent(new Event('change', { bubbles: true }))
      } else if (action === 'pressKey') {
        if (input.focusedTarget === true) {
          editable(el)
          assertFocused(el)
        } else focus(el)
      }
      else if (action === 'scroll')
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      if (['click', 'hover', 'pressKey'].includes(action) || (action === 'type' && input.submit)) {
        const guard = (el.ownerDocument.defaultView as GuardWindow).__budingxInputGuard
        if (!guard) throw Error('BROWSER_STALE_REF')
        const clickEvent =
          input.button === 'middle' ? 'auxclick' : input.button === 'right' ? 'contextmenu' : 'click'
        guard.arm(el, action === 'click' ? clickEvent : action === 'hover' ? 'mousemove' : 'keydown')
      }
      return point
    },
    received(input: Record<string, unknown>) {
      const el = resolve(input)
      return (el.ownerDocument.defaultView as GuardWindow).__budingxInputGuard?.received === true
    },
    scrollWindow(input: Record<string, unknown>) {
      const amount = Number(input.amount ?? 1)
      if (!Number.isFinite(amount) || amount <= 0) throw Error('BROWSER_INVALID_ARGUMENT')
      const distance = Math.min(amount, 10)
      const directions: Record<string, [number, number]> = {
        down: [0, 1],
        up: [0, -1],
        left: [-1, 0],
        right: [1, 0]
      }
      const direction = String(input.direction ?? 'down')
      if (!Object.hasOwn(directions, direction)) throw Error('BROWSER_INVALID_ARGUMENT')
      const vector = directions[direction]
      window.scrollBy({
        left: vector[0] * distance * innerWidth,
        top: vector[1] * distance * innerHeight,
        behavior: 'instant'
      })
    },
    focused() { return document.visibilityState === 'visible' && document.hasFocus() },
    download(input: Record<string, unknown>) {
      const url = new URL(String(input.url))
      if (url.origin !== location.origin || !['http:', 'https:', 'blob:'].includes(url.protocol))
        throw Error('BROWSER_DOWNLOAD_DENIED')
      const link = document.createElement('a')
      link.href = url.href
      link.download = typeof input.filename === 'string' ? input.filename : ''
      link.click()
    },
    file(input: Record<string, unknown>) {
      const el = resolve(input)
      if (!el.matches('input[type="file"]') || el.matches(':disabled')) throw Error('BROWSER_UPLOAD_DENIED')
      return el
    },
    link(input: Record<string, unknown>) {
      const element = resolve(input)
      const url = downloadLink(element)
      if (!url) throw Error('BROWSER_DOWNLOAD_LINK_REQUIRED')
      return { url, filename: element.closest('a[href]')?.getAttribute('download') ?? '' }
    }
  }
}
