/**
 * Client-half validation WITHOUT a browser.
 *
 * The host cannot execute JSX or hooks here, so this harness deliberately does
 * the minimum that still catches real regressions:
 *   - installs the `window.__ModuleLoader__` contract client.js expects;
 *   - provides a tiny React surface whose hooks return inert values;
 *   - runs `apply(ctx)` against a fake slot service and records every
 *     registration;
 *   - invokes each registered component once with representative props, so a
 *     typo or a render-time crash is caught before a browser refresh.
 *
 * It is not a visual test and does not claim to be one.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

function makeReact() {
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children })
  return {
    createElement: h,
    Fragment: 'Fragment',
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(value) { return { current: value } },
  }
}

async function loadClient({ withReactDom = false } = {}) {
  const registrations = []
  let exported = null
  let moduleId = null
  const style = {
    attrs: {},
    textContent: '',
    parentNode: { removeChild() {} },
    setAttribute(name, value) { this.attrs[name] = value },
  }
  const body = {}
  const portalCalls = []
  const reactDomStub = {
    createPortal: (element, container) => {
      portalCalls.push({ element, container })
      return { type: 'portal', element, container }
    },
  }
  globalThis.window = {
    __ModuleLoader__: {
      load(definition) {
        if (moduleId !== null) throw new Error(`duplicate factory registration for "${definition.id}"`)
        moduleId = definition.id
        exported = definition.factory((name) => {
          if (name === 'react') return makeReact()
          // The Client probes for react-dom instead of requiring it, so a host
          // without ReactDOM still boots. `withReactDom` models the real shell.
          if (name === 'react-dom') {
            if (withReactDom !== true) throw new Error('react-dom is not available')
            return reactDomStub
          }
          throw new Error(`unexpected require(${name})`)
        })
      },
    },
  }
  globalThis.document = {
    createElement: () => style,
    head: { appendChild() {} },
    body,
  }
  globalThis.window.location = {
    reload() { globalThis.__clientReloads = (globalThis.__clientReloads ?? 0) + 1 },
  }
  globalThis.window.setTimeout = (fn) => { fn(); return 0 }
  const module = await import(`../client.js?cache=${Date.now()}`)
  void module
  return { exported, registrations, style, moduleId, body, portalCalls }
}

/**
 * Load the Client with an explicit active locale.
 *
 * `client.js` resolves the locale from the host's `locale` service and only
 * then falls back to `navigator.language`, so a suite that just calls
 * `loadClient()` silently follows whatever language the MACHINE is set to.
 * That is how a Chinese literal in an assertion passed on a zh-CN laptop and
 * failed on every English-locale CI runner. Anything that asserts user-visible
 * text must pin the locale here instead.
 */
async function loadClientWithLocale(localeId) {
  const { exported } = await loadClient()
  exported.apply({
    slots: {
      inject(key, callback) { return callback() ?? (() => {}) },
      register() { return () => {} },
    },
    effect(fn) { fn() },
    get(name) {
      if (name === 'locale') return { getSnapshot: () => ({ active: localeId }) }
      return undefined
    },
  })
  return exported
}

test('client: module id equals the package name the boot graph keys rows by', async () => {
  const { moduleId } = await loadClient()
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  // The Host addresses a bundle by `package.json#name`; a mismatch makes the
  // loader re-execute the bundle and throw a duplicate-registration boot error.
  assert.equal(moduleId, pkg.name)
})

test('client: registers every slot through the module-loader contract', async () => {
  const { exported, registrations, style } = await loadClient()
  assert.equal(exported.name, 'conversation-recycle-bin')
  assert.deepEqual(exported.inject, ['slots'])
  assert.equal(typeof exported.apply, 'function')

  const disposers = []
  const slots = {
    inject(key, callback) {
      const disposal = callback()
      return () => {
        if (typeof disposal === 'function') disposal()
      }
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }
  const ctx = {
    slots,
    effect(fn) {
      const disposal = fn()
      if (typeof disposal === 'function') disposers.push(disposal)
    },
    get(name) {
      if (name === 'slots') return slots
      return undefined
    },
  }
  exported.apply(ctx)

  const names = registrations.map((entry) => entry.options.name).sort()
  assert.deepEqual(names, [
    'conversation.session.header.actions',
    'settings.section',
    'shell.overlay',
    'sidebar.workspaces.session.menu.item',
  ])
  for (const entry of registrations) {
    assert.equal(typeof entry.options.id, 'string')
    assert.equal(typeof entry.component, 'function')
  }
  const settings = registrations.find((entry) => entry.options.name === 'settings.section')
  assert.equal(settings.options.order, 1300)
  assert.equal(style.attrs['data-dsh-plugin'], 'conversation-recycle-bin')
  // Disposal must not throw.
  for (const dispose of disposers.reverse()) dispose()
})

test('client: every registered component survives one inert render pass', async () => {
  const { exported, registrations } = await loadClient()
  const slots = {
    inject(key, callback) {
      const disposal = callback()
      return () => {
        if (typeof disposal === 'function') disposal()
      }
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }
  exported.apply({
    slots,
    effect(fn) {
      fn()
    },
    get() { return undefined },
  })

  const menu = registrations.find((entry) => entry.options.name === 'sidebar.workspaces.session.menu.item')
  assert.doesNotThrow(() => menu.component({
    sessionId: 'session-aaaaaaaa-1111',
    displayTitle: 'Alpha',
    useMenuOpenState: () => [false, () => {}],
  }))

  const header = registrations.find((entry) => entry.options.name === 'conversation.session.header.actions')
  assert.doesNotThrow(() => header.component({ sessionId: 'session-aaaaaaaa-1111' }))

  const overlay = registrations.find((entry) => entry.options.name === 'shell.overlay')
  assert.doesNotThrow(() => overlay.component({}))

  // With a dialog payload the overlay renders the confirmation component too.
  exported.__store.dialogStore.open({
    sessionIds: ['session-aaaaaaaa-1111'],
    displayTitle: 'Alpha',
    key: 'test',
  })
  assert.doesNotThrow(() => overlay.component({}))
  exported.__store.dialogStore.close()

  const settings = registrations.find((entry) => entry.options.name === 'settings.section')
  assert.doesNotThrow(() => settings.component({}))
})

test('client: updates the shell in place after a mutation', async () => {
  const { exported, registrations } = await loadClient()
  const slots = {
    inject(key, callback) {
      const disposal = callback()
      return () => {
        if (typeof disposal === 'function') disposal()
      }
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }
  const counts = { refresh: 0, archived: 0, cleared: 0 }
  const sessions = { async refresh() { counts.refresh += 1 } }
  const workspace = {
    selection: { getSnapshot() { return { sessionId: 'session-aaaaaaaa-1111' } } },
    clearArchivedCurrent() { counts.archived += 1; return true },
    clearMain() { counts.cleared += 1 },
  }
  const ctx = {
    slots,
    effect(fn) { fn() },
    get(name) {
      if (name === 'slots') return slots
      if (name === 'sessions') return sessions
      if (name === 'uiWorkspace') return workspace
      return undefined
    },
  }
  exported.apply(ctx)
  const helper = exported.__refreshAfterMutation
  assert.equal(typeof helper, 'function')
  const reloadsBefore = globalThis.__clientReloads ?? 0

  // The open conversation is the deleted one: refresh the list, then close it.
  await helper({ sessionIds: ['session-aaaaaaaa-1111'] })
  assert.equal(counts.refresh, 1)
  assert.equal(counts.archived, 1)
  assert.equal(counts.cleared, 0)
  assert.equal(globalThis.__clientReloads ?? 0, reloadsBefore)

  // Restoring an entry must not disturb the conversation that is on screen.
  await helper({ sessionIds: ['session-aaaaaaaa-1111'], closeCurrent: false })
  assert.equal(counts.refresh, 2)
  assert.equal(counts.archived, 1)
  assert.equal(counts.cleared, 0)

  // A hard delete leaves no archive entry, so the close falls back to clearMain.
  workspace.clearArchivedCurrent = () => { counts.archived += 1; return false }
  await helper({ sessionIds: ['session-aaaaaaaa-1111'] })
  assert.equal(counts.cleared, 1)

  // No client sessions service (older host): reload is the documented fallback.
  exported.apply({ slots, effect(fn) { fn() }, get(name) { return name === 'slots' ? slots : undefined } })
  await helper({ sessionIds: ['session-aaaaaaaa-1111'] })
  assert.ok((globalThis.__clientReloads ?? 0) > reloadsBefore)
})

test('client: a host without the private close methods reloads instead of keeping a dead conversation', async () => {
  const { exported } = await loadClient()
  const slots = {
    inject(key, callback) { return callback() ?? (() => {}) },
    register() { return () => {} },
  }
  const counts = { refresh: 0 }
  const sessions = { async refresh() { counts.refresh += 1 } }
  // `clearArchivedCurrent` / `clearMain` are private on the host; model a
  // future host that removed them.
  const workspace = { selection: { getSnapshot() { return { sessionId: 'session-aaaaaaaa-1111' } } } }
  exported.apply({
    slots,
    effect(fn) { fn() },
    get(name) {
      if (name === 'slots') return slots
      if (name === 'sessions') return sessions
      if (name === 'uiWorkspace') return workspace
      return undefined
    },
  })
  const reloadsBefore = globalThis.__clientReloads ?? 0
  await exported.__refreshAfterMutation({ sessionIds: ['session-aaaaaaaa-1111'] })
  assert.equal(counts.refresh, 1)
  assert.ok((globalThis.__clientReloads ?? 0) > reloadsBefore)
  assert.equal(exported.__store.mutationStore.version, 1)
})

test('client: ui.showRowAction and ui.showHeaderAction actually hide their entries', async () => {
  const { exported } = await loadClient()
  const contexts = []
  const slots = {
    inject(key, callback) { return callback() ?? (() => {}) },
    register(options, component) { contexts.push({ options, component }); return () => {} },
  }
  exported.apply({ slots, effect(fn) { fn() }, get() { return undefined } })
  const menuProps = { sessionId: 'session-aaaaaaaa-1111', displayTitle: 'Alpha', useMenuOpenState: () => [false, () => {}] }
  const headerProps = { sessionId: 'session-aaaaaaaa-1111' }
  const menu = exported.__components.DeleteMenuRow
  const header = exported.__components.HeaderDeleteAction

  assert.notEqual(menu(menuProps), null)
  assert.notEqual(header(headerProps), null)

  exported.__store.uiFlagsStore.set({ showRowAction: false, showHeaderAction: true })
  assert.equal(menu(menuProps), null)
  assert.notEqual(header(headerProps), null)

  exported.__store.uiFlagsStore.set({ showRowAction: true, showHeaderAction: false })
  assert.notEqual(menu(menuProps), null)
  assert.equal(header(headerProps), null)

  // `enabled: false` hides both entries (the schema promises this).
  exported.__store.uiFlagsStore.set({ showRowAction: true, showHeaderAction: true, enabled: false })
  assert.equal(menu(menuProps), null)
  assert.equal(header(headerProps), null)
})

test('client: a partial batch payload is returned instead of thrown as a refusal', async () => {
  const { exported } = await loadClient()
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: true,
      async json() {
        return {
          ok: false,
          partial: true,
          results: [{ sessionId: 'session-aaaaaaaa-1111' }],
          failures: [{ sessionId: 'session-bbbbbbbb-2222', error: { code: 'E_TRANSACTION_FAILED', message: 'x' } }],
        }
      },
    })
    const payload = await exported.__api('/delete', { method: 'POST', body: {} })
    assert.equal(payload.results.length, 1)
    assert.equal(payload.failures.length, 1)

    globalThis.fetch = async () => ({
      ok: false,
      async json() { return { ok: false, error: { code: 'E_POLICY_LIVE', message: 'still running' } } },
    })
    await assert.rejects(
      () => exported.__api('/delete', { method: 'POST', body: {} }),
      (error) => error.code === 'E_POLICY_LIVE',
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('client: mutation timeouts grow with the batch instead of a flat 15s', async () => {
  const { exported } = await loadClient()
  assert.equal(exported.__mutationTimeoutMs(1), 35_000)
  assert.equal(exported.__mutationTimeoutMs(20), 130_000)
  assert.equal(exported.__mutationTimeoutMs(100), 180_000)
})

test('client: labels and error text agree on a mixed-case locale id', async () => {
  const { exported } = await loadClient()
  exported.apply({
    slots: {
      inject(key, callback) { return callback() ?? (() => {}) },
      register() { return () => {} },
    },
    effect(fn) { fn() },
    get(name) {
      if (name === 'locale') return { getSnapshot: () => ({ locale: 'ZH-CN' }) }
      return undefined
    },
  })
  assert.equal(exported.__t('section.title'), '对话删除')
  // `errorText` used to compare the raw id, so "ZH-CN" fell through to the
  // English table while every label around it stayed Chinese.
  assert.equal(
    exported.__errorText({ code: 'E_POLICY_ORPHAN', message: 'fallback' }),
    '该对话不属于任何已登记工作区。',
  )
  // Non-localized errors keep the Host message.
  assert.equal(exported.__errorText({ code: 'E_UNKNOWN', message: 'raw host text' }), 'raw host text')
})

test('client: incomplete recycle-bin entries render with a discard action', async () => {
  const { exported } = await loadClient()
  const tree = exported.__components.IncompleteEntries({
    entries: [
      { trashId: 'abc-1', sessionId: 'session-bbbbbbbb-2222', status: 'failed', updatedAt: Date.now(), memory: 0 },
    ],
    discardTarget: 'abc-1',
    discardPhrase: 'DELETE',
    onPhrase() {},
    onStart() {},
    onCancel() {},
    onDiscard() {},
  })
  assert.equal(tree.type, 'div')
  assert.ok(tree.children.length >= 3)
  // The row carries the discard button and its confirmation input.
  const row = tree.children.find((child) => child?.props?.className === 'dc-row')
  assert.ok(row !== undefined)
  const actions = row.children.find((child) => child?.props?.className === 'dc-row-actions')
  assert.ok(actions !== undefined)
})

test('client: the dialog is portaled into document.body to escape the overlay stacking context', async () => {
  const { exported, registrations, body, portalCalls } = await loadClient({ withReactDom: true })
  const slots = {
    inject(key, callback) { return callback() ?? (() => {}) },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  }
  exported.apply({ slots, effect(fn) { fn() }, get() { return undefined } })
  const overlay = registrations.find((entry) => entry.options.name === 'shell.overlay')
  // The registered component builds the element; rendering it runs DialogHost.
  const render = () => {
    const element = overlay.component({})
    return element.type(element.props)
  }

  // Nothing open: an empty portal, no dialog element inside.
  exported.__store.dialogStore.close()
  const empty = render()
  assert.equal(empty.type, 'portal')
  assert.deepEqual(empty.element.children, [null, null])

  exported.__store.dialogStore.open({
    sessionIds: ['session-aaaaaaaa-1111'],
    displayTitle: 'Alpha',
    key: 'portal-test',
  })
  const tree = render()
  // The backdrop lives on `document.body`, so the settings modal (also
  // z-index 1000, on body) can no longer swallow the dialog's first click.
  assert.equal(tree.type, 'portal')
  assert.equal(tree.container, body)
  assert.equal(tree.element.children[0].type, exported.__components.DeleteDialog)
  assert.equal(portalCalls.length, 2)
  exported.__store.dialogStore.close()
})

test('client: a host without react-dom still renders the overlay inline', async () => {
  const { exported, registrations, portalCalls } = await loadClient({ withReactDom: false })
  const slots = {
    inject(key, callback) { return callback() ?? (() => {}) },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  }
  exported.apply({ slots, effect(fn) { fn() }, get() { return undefined } })
  const overlay = registrations.find((entry) => entry.options.name === 'shell.overlay')
  exported.__store.dialogStore.open({ sessionIds: ['session-aaaaaaaa-1111'], displayTitle: 'Alpha', key: 'inline' })
  const element = overlay.component({})
  const tree = element.type(element.props)
  assert.notEqual(tree.type, 'portal')
  assert.equal(portalCalls.length, 0)
  exported.__store.dialogStore.close()
})

test('client: an incomplete entry that still holds its log offers a restore action', async () => {
  const { exported } = await loadClient()
  const restored = []
  const tree = exported.__components.IncompleteEntries({
    entries: [
      { trashId: 'abc-1', sessionId: 'session-bbbbbbbb-2222', status: 'failed', updatedAt: Date.now(), memory: 0, hasSessionLog: true },
      { trashId: 'abc-2', sessionId: 'session-cccccccc-3333', status: 'pending', updatedAt: Date.now(), memory: 0, hasSessionLog: false },
    ],
    discardTarget: null,
    discardPhrase: '',
    onPhrase() {},
    onStart() {},
    onCancel() {},
    onDiscard() {},
    onRestore: (trashId) => restored.push(trashId),
    restoreBusyId: null,
  })
  const rows = tree.children.filter((child) => child?.props?.className === 'dc-row')
  assert.equal(rows.length, 2)

  // The restore button is identified by its tooltip, so a discard button in
  // the same row cannot satisfy the search.
  const restoreTitle = exported.__t('trash.restoreIncompleteHint')
  const findButton = (node, title) => {
    if (node === null || typeof node !== 'object') return null
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findButton(item, title)
        if (found !== null) return found
      }
      return null
    }
    if (node.props?.title === title) return node
    for (const child of node.children ?? []) {
      const found = findButton(child, title)
      if (found !== null) return found
    }
    return null
  }

  // Row 1 holds the log: a restore button, and it calls back with the id.
  const restoreButton = findButton(rows[0], restoreTitle)
  assert.ok(restoreButton !== null, 'the entry with a session log has no restore button')
  restoreButton.props.onClick()
  assert.deepEqual(restored, ['abc-1'])

  // Row 2 holds nothing: discard only, no restore button.
  assert.equal(findButton(rows[1], restoreTitle), null)
})

test('client: incomplete actions follow the Host capabilities', async () => {
  const { exported } = await loadClient()
  const restored = []
  const tree = exported.__components.IncompleteEntries({
    entries: [
      // Memory-only payload: the Host can restore it, and discard is refused
      // while memory files remain.
      {
        trashId: 'abc-1', sessionId: 'session-bbbbbbbb-2222', status: 'pending', updatedAt: Date.now(), memory: 2, hasSessionLog: false,
        capabilities: { status: 'pending', canRestore: true, canPurge: false, canDiscard: false },
      },
      // Nothing recoverable: only discard.
      {
        trashId: 'abc-2', sessionId: 'session-cccccccc-3333', status: 'failed', updatedAt: Date.now(), memory: 0, hasSessionLog: true,
        capabilities: { status: 'failed', canRestore: false, canPurge: false, canDiscard: true },
      },
    ],
    discardTarget: null,
    discardPhrase: '',
    onPhrase() {},
    onStart() {},
    onCancel() {},
    onDiscard() {},
    onRestore: (trashId) => restored.push(trashId),
    restoreBusyId: null,
  })
  const rows = tree.children.filter((child) => child?.props?.className === 'dc-row')
  assert.equal(rows.length, 2)

  const findButton = (node, title) => {
    if (node === null || typeof node !== 'object') return null
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findButton(item, title)
        if (found !== null) return found
      }
      return null
    }
    if (node.props?.title === title) return node
    for (const child of node.children ?? []) {
      const found = findButton(child, title)
      if (found !== null) return found
    }
    return null
  }
  const restoreTitle = exported.__t('trash.restoreIncompleteHint')
  const discardTitle = exported.__t('trash.confirmDiscard')

  const restoreButton = findButton(rows[0], restoreTitle)
  assert.ok(restoreButton !== null, 'a memory-only entry must offer restore')
  restoreButton.props.onClick()
  assert.deepEqual(restored, ['abc-1'])
  assert.equal(findButton(rows[0], discardTitle), null, 'discard is refused while memory files exist')

  assert.equal(findButton(rows[1], restoreTitle), null, 'an entry with no payload has nothing to restore')
  assert.ok(findButton(rows[1], discardTitle) !== null)
})

test('client: the batch picker disables rows the Host refuses and says why', async () => {
  const { exported } = await loadClient()
  const blocked = exported.__components.BatchSessionRow({
    session: {
      id: 'session-cccccccc-3333',
      title: 'Orphan chat',
      cwd: 'D://Unregistered',
      updatedAt: Date.now(),
      deletable: false,
      policy: { ok: false, code: 'E_POLICY_ORPHAN', message: '该对话不属于任何已登记工作区。' },
    },
    checked: false,
    onToggle() {},
  })
  assert.match(blocked.props.className, /dc-disabled/)
  const checkbox = blocked.children[0]
  assert.equal(checkbox.props.disabled, true)
  const hint = blocked.children[1].children[1]
  // Locale-aware: the prefix is `batch.notDeletable` in the ACTIVE dictionary.
  // Hard-coding 无法删除 made this suite fail under LANG=C.UTF-8 (where
  // navigator.language resolves to en-US) even though the product behaviour was
  // correct — the test, not the feature, was wrong.
  assert.ok(
    String(hint.children[0]).includes(exported.__t('batch.notDeletable')),
    `row hint should contain the localized prefix: ${String(hint.children[0])}`,
  )
  // The row renders `error.E_POLICY_ORPHAN` in the ACTIVE locale, not the
  // `policy.message` the Host sent (that is the fallback), so the assertion
  // must resolve through the dictionary instead of pinning one language.
  assert.ok(
    String(hint.children[0]).includes(exported.__t('error.E_POLICY_ORPHAN')),
    `row hint should explain the refusal: ${String(hint.children[0])}`,
  )

  const allowed = exported.__components.BatchSessionRow({
    session: { id: 'session-aaaaaaaa-1111', title: 'Alpha chat', cwd: 'D://Work', updatedAt: Date.now(), deletable: true, policy: { ok: true } },
    checked: true,
    onToggle() {},
  })
  assert.doesNotMatch(allowed.props.className, /dc-disabled/)
  assert.equal(allowed.children[0].props.disabled, false)

  // "Select all" marks exactly the rows the Host has not vetoed.
  assert.deepEqual(
    exported.__selectableSessionIds([
      { id: 'a', deletable: true },
      { id: 'b', deletable: false },
      { id: 'c' },
    ]),
    ['a', 'c'],
  )
})

test('client: ui flags carry the Host defaultMode instead of a hard-coded soft start', async () => {
  const { exported } = await loadClient()
  const originalFetch = globalThis.fetch
  try {
    // Without a real page there is nothing to ask; the harness models one.
    globalThis.document.baseURI = 'http://127.0.0.1:14968/'
    globalThis.fetch = async () => ({
      ok: true,
      async json() {
        return {
          ok: true,
          state: { enabled: true, defaultMode: 'hard', ui: { showRowAction: true, showHeaderAction: false } },
        }
      },
    })
    await exported.__loadUiFlags()
    const flags = exported.__store.uiFlagsStore.flags
    assert.equal(flags.defaultMode, 'hard')
    assert.equal(flags.showHeaderAction, false)

    // A state without the field (older Host) stays on the safe default.
    globalThis.fetch = async () => ({ ok: true, async json() { return { ok: true, state: { enabled: true, ui: {} } } } })
    exported.__store.uiFlagsStore.loaded = false
    await exported.__loadUiFlags()
    assert.equal(exported.__store.uiFlagsStore.flags.defaultMode, 'soft')
  } finally {
    globalThis.fetch = originalFetch
    delete globalThis.document.baseURI
  }
})

test('client: adapter labels and reasons are localized, not raw Host ids', async () => {
  const applyWithLocale = async (localeId) => {
    const { exported } = await loadClient()
    exported.apply({
      slots: {
        inject(key, callback) { return callback() ?? (() => {}) },
        register() { return () => {} },
      },
      effect(fn) { fn() },
      get(name) {
        if (name === 'locale') return { getSnapshot: () => ({ active: localeId }) }
        return undefined
      },
    })
    return exported
  }
  // The locale service is probed once per module instance, so each language
  // gets a fresh client — exactly like a fresh page load in the real host.
  const en = await applyWithLocale('en')
  assert.equal(en.__adapterLabel({ id: 'lingshu', label: '灵枢认知图 (md_cg)' }), 'Lingshu cognitive graph (md_cg)')
  assert.equal(en.__adapterReason('no-memory-store'), 'No conversation-linked memory store was detected.')
  // Unknown ids fall back to the Host's own text rather than a blank cell.
  assert.equal(en.__adapterLabel({ id: 'mystery', label: 'Mystery store' }), 'Mystery store')
  assert.equal(en.__adapterReason('some-future-reason'), 'some-future-reason')

  const zh = await applyWithLocale('zh-CN')
  assert.equal(zh.__adapterLabel({ id: 'lingshu', label: 'lingshu (md_cg)' }), '灵枢认知图 (md_cg)')
  assert.equal(zh.__adapterLabel({ id: 'none', label: 'none' }), '无记忆存储')
  assert.equal(zh.__adapterReason('no-memory-store'), '未检测到与对话关联的记忆存储。')
})

test('client: the active locale is read from the snapshot field the host actually uses', async () => {
  // `dsh-client-locale`'s snapshot is `{ active, locales, revision }`: neither
  // `locale` nor `id` exists, so reading those fell back to the browser
  // language and ignored the in-app language switch.
  const { exported } = await loadClient()
  exported.apply({
    slots: {
      inject(key, callback) { return callback() ?? (() => {}) },
      register() { return () => {} },
    },
    effect(fn) { fn() },
    get(name) {
      if (name === 'locale') return { getSnapshot: () => ({ active: 'zh', locales: ['en', 'zh'], revision: 3 }) }
      return undefined
    },
  })
  assert.equal(exported.__t('section.title'), '对话删除')
  assert.equal(exported.__t('action.delete'), '删除')
})

test('client: feedback form validation mirrors the Host limits', async () => {
  const { exported } = await loadClient()
  const limits = exported.__feedbackLimits
  assert.equal(limits.titleMin, 4)
  assert.equal(limits.bodyMin, 10)
  assert.equal(exported.__validateFeedbackInput({ title: 'abc', body: 'a body long enough' }).key, 'feedback.tooShortTitle')
  assert.equal(exported.__validateFeedbackInput({ title: 'x'.repeat(limits.titleMax + 1), body: 'a body long enough' }).key, 'feedback.tooLongTitle')
  assert.equal(exported.__validateFeedbackInput({ title: 'ok title', body: 'short' }).key, 'feedback.tooShortBody')
  assert.equal(exported.__validateFeedbackInput({ title: 'ok title', body: 'x'.repeat(limits.bodyMax + 1) }).key, 'feedback.tooLongBody')
  assert.equal(exported.__validateFeedbackInput({ title: 'ok title', body: 'a body long enough', email: 'not-an-address' }).key, 'feedback.invalidEmail')
  assert.equal(exported.__validateFeedbackInput({ title: 'ok title', body: 'a body long enough', email: 'a'.repeat(limits.emailMax) + '@example.test' }).key, 'feedback.tooLongEmail')
  assert.equal(exported.__validateFeedbackInput({ title: 'ok title', body: 'a body long enough', email: 'visitor@example.test' }).ok, true)
  assert.equal(exported.__validateFeedbackInput({ title: 'ok title', body: 'a body long enough' }).ok, true)
})

test('client: the feedback dialog renders, and both locales carry its strings', async () => {
  const { exported } = await loadClient()
  const element = exported.__components.FeedbackDialog({
    payload: { kind: 'feedback', version: '0.2.2', feedback: { enabled: true } },
  })
  // The backdrop + dialog shape the delete dialog uses, so the overlay layer and
  // the Escape/backdrop close behave identically.
  assert.equal(element.type, 'div')
  assert.equal(element.props.className, 'dc-backdrop')

  const applyWithLocale = async (localeId) => {
    const loaded = await loadClient()
    loaded.exported.apply({
      slots: {
        inject(key, callback) { return callback() ?? (() => {}) },
        register() { return () => {} },
      },
      effect(fn) { fn() },
      get(name) {
        if (name === 'locale') return { getSnapshot: () => ({ active: localeId }) }
        return undefined
      },
    })
    return loaded.exported
  }
  const en = await applyWithLocale('en')
  assert.equal(en.__t('feedback.button'), 'Feedback')
  assert.equal(en.__t('feedback.bannerTitle').length > 0, true)
  assert.equal(en.__t('feedback.sent'), 'Feedback sent. Thank you!')
  assert.equal(en.__t('error.E_FEEDBACK_TRANSPORT'), 'The message could not be delivered. Check the Host mail configuration and retry.')

  const zh = await applyWithLocale('zh-CN')
  assert.equal(zh.__t('feedback.button'), '反馈')
  assert.equal(zh.__t('feedback.bannerTitle'), '遇到问题，或有改进建议？')
  assert.equal(zh.__t('feedback.title'), '发送反馈')
  assert.equal(zh.__t('feedback.sent'), '反馈已发送，谢谢！')
  assert.equal(zh.__t('error.E_FEEDBACK_DISABLED'), '当前宿主未配置反馈通道。')
})

test('client: API calls stay document-relative so a path-prefixed deploy keeps its prefix', async () => {
  // `dsh web --public-url https://host/ui/` mounts the whole app under a path
  // prefix; DSH's own client stays document-relative for this reason. An
  // absolute `/conversation-recycle-bin/api` dropped the prefix and 404'd every
  // call. Keeping the same rule also covers the desktop shell's dsh-app://app.
  const { exported } = await loadClient()
  const originalFetch = globalThis.fetch
  const urls = []
  try {
    globalThis.fetch = async (url) => {
      urls.push(String(url))
      return { ok: true, async json() { return { ok: true } } }
    }

    globalThis.document.baseURI = 'https://host.example/ui/'
    await exported.__api('/state')
    // A base without a trailing slash must not swallow the last segment.
    globalThis.document.baseURI = 'https://host.example/ui/index.html'
    await exported.__api('/trash')
    globalThis.document.baseURI = 'dsh-app://app/'
    await exported.__api('/audit?limit=5')

    assert.deepEqual(urls, [
      'https://host.example/ui/conversation-recycle-bin/api/state',
      'https://host.example/ui/conversation-recycle-bin/api/trash',
      'dsh-app://app/conversation-recycle-bin/api/audit?limit=5',
    ])
  } finally {
    globalThis.fetch = originalFetch
    globalThis.document.baseURI = 'http://127.0.0.1/'
  }
})

test('client: the bundle only uses `require` through the factory argument', async () => {
  // The 2026-11-10 desktop boot log (`dsh-desktop 0.2.2-rc.1`) recorded
  // `Uncaught ReferenceError: require is not defined` against a combo bundle
  // that included this client. Nothing in this file was implicated, but the
  // failure mode is cheap to make impossible: the client half must reach every
  // dependency through the `factory(require)` argument, never through a global.
  // A global `require` in the renderer is exactly what the shell does not
  // provide, and the error surfaces as a blank panel rather than a bad build.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const factoryAt = source.indexOf('factory:')
  assert.ok(factoryAt > 0, 'client.js no longer registers through factory(require)')

  const strayCalls = []
  for (let index = source.indexOf('require('); index !== -1; index = source.indexOf('require(', index + 1)) {
    if (index < factoryAt) strayCalls.push(source.slice(Math.max(0, index - 60), index + 20))
  }
  assert.deepEqual(strayCalls, [], 'a `require(` call sits outside the factory body')

  // Host/Node-only globals have no meaning in either renderer (browser shell or
  // `dsh-app://app`). Reaching for one would fail only at runtime, in one of
  // the two carriers, which is the class of bug this guard exists to prevent.
  for (const forbidden of ['process.env', 'process.platform', 'require("node:', "require('node:"]) {
    assert.equal(source.includes(forbidden), false, `client.js references ${forbidden}`)
  }
})

test('client: the registered module id equals the package name the boot graph keys on', async () => {
  // The Host keys every client row by `package.json#name`; a bundle that
  // registers under any other id is reported as "loaded without registering"
  // and then re-executed from its one-resource URL, which aborts web boot.
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const loaded = await loadClient()
  assert.equal(loaded.moduleId, pkg.name)
})

test('client: recycle-bin write budget stays above the Host lock budget', async () => {
  // Whichever side gives up first decides whether the user sees "failed" for
  // work that did actually complete: the Host must be able to answer
  // E_LOCK_BUSY, or a real result, before the browser aborts.
  const { exported } = await loadClient()
  const budgets = exported.__requestBudgets
  // Host budget = 180s lock + 60s queue grace = 240s (published as
  // `limits.queueTimeoutMs`); the constant is only the cold-start fallback.
  assert.ok(budgets.trashMutation > 240_000, `trashMutation=${budgets.trashMutation} must exceed the Host 240s queue budget`)
  assert.ok(budgets.trashMutation > budgets.request)
  assert.ok(budgets.mutation >= budgets.request)
})

test('client: the foreign-writer wait is explained in both locales', async () => {
  // A hard delete of a conversation used moments ago waits out
  // `foreignWriterGraceMs` (~1.5s) re-checking for a second writer. The dialog
  // must say so before the click and while the request runs, in both languages:
  // a missing zh string would surface as the raw key.
  const applyWithLocale = async (localeId) => {
    const loaded = await loadClient()
    loaded.exported.apply({
      slots: {
        inject(key, callback) { return callback() ?? (() => {}) },
        register() { return () => {} },
      },
      effect(fn) { fn() },
      get(name) {
        if (name === 'locale') return { getSnapshot: () => ({ active: localeId }) }
        return undefined
      },
    })
    return loaded.exported
  }
  const en = await applyWithLocale('en')
  assert.match(en.__t('dialog.hardGraceHint'), /1\.5s/)
  assert.match(en.__t('dialog.stillWorking'), /confirming no other DSH instance/i)

  const zh = await applyWithLocale('zh-CN')
  assert.match(zh.__t('dialog.hardGraceHint'), /1\.5 秒/)
  assert.match(zh.__t('dialog.stillWorking'), /其他 DSH 实例/)
})

test('client: the primary button label follows the theme, not a hard-coded white', () => {
  // `--dsw-alias-brand-primary` is a FILL whose value flips with the theme:
  // near-black in light, near-white (#f9fafb) in dark. Hard-coding `#fff` as
  // the label colour therefore erased the label in dark theme (contrast
  // ~1.04:1) — the reported "确认按钮消失". The design system's counterpart for
  // text on a primary fill is `--dsw-alias-label-primary-inverted`, so pin the
  // pairing instead of the literal.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const rule = source.match(/\.dc-btn-primary\{[^}]*\}/)
  assert.ok(rule, '.dc-btn-primary rule must exist')

  const declarations = rule[0]
  assert.match(
    declarations,
    /color:var\(--dsw-alias-label-primary-inverted,/,
    '.dc-btn-primary must take its label colour from --dsw-alias-label-primary-inverted',
  )
  assert.doesNotMatch(
    declarations,
    /color:\s*#fff/i,
    'a hard-coded white label disappears when brand-primary is near-white (dark theme)',
  )
  assert.match(
    declarations,
    /background:var\(--dsw-alias-button-primary-fill,/,
    '.dc-btn-primary must fill from the theme button token so light and dark both resolve',
  )
})

test('client: the dialog stays opaque over translucent overlay themes (issue #1)', () => {
  // Some wallpaper / "liquid glass" themes make `--dsw-alias-bg-overlay`
  // semi-transparent. The plugin used that token as the dialog's ONLY paint
  // and never blurred the scrim, so the transcript showed through the dialog
  // text. Pin: blur on the backdrop, opaque base layer under the tint, and no
  // blur on the inline copy (which sits in the page flow).
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

  const backdrop = source.match(/^\.dc-backdrop\{[^}]*\}/m)
  assert.ok(backdrop, '.dc-backdrop rule must exist')
  assert.match(backdrop[0], /(?:^|[;{])backdrop-filter:blur\(/, 'the scrim must blur what shows through a translucent theme')

  const inline = source.match(/^\.dc-inline-dialog \.dc-backdrop\{[^}]*\}/m)
  assert.ok(inline, '.dc-inline-dialog .dc-backdrop rule must exist')
  assert.match(inline[0], /(?:-webkit-)?backdrop-filter:none/, 'the inline dialog must not blur the page behind it')

  const dialog = source.match(/^\.dc-dialog\{[^}]*\}/m)
  assert.ok(dialog, 'the standalone .dc-dialog rule must exist')
  assert.match(dialog[0], /background-color:var\(--dsw-alias-bg-layer-1,/, 'the dialog needs an opaque base layer')
  assert.match(dialog[0], /background-image:linear-gradient\(var\(--dsw-alias-bg-overlay,/, 'the overlay token may only tint the opaque base')
  assert.doesNotMatch(dialog[0], /(?:^|[;{])background:var\(--dsw-alias-bg-overlay/, 'the translucent overlay token cannot be the only paint')
})


test('client module: the retention notice reads the field the Host actually sends', async () => {
  const { exported } = await loadClient()
  const state = { limits: { trashRetentionDays: 30 } }
  const now = 1_700_000_000_000
  // The Host payload puts the window under `limits`; reading it from the top
  // level (as 0.3.10 did) yields undefined and silences the whole notice.
  assert.deepEqual(exported.__retentionInfo(state), { days: 30, daysLeft: null })
  assert.deepEqual(exported.__retentionInfo({ trashRetentionDays: 30 }), { days: 0, daysLeft: null })
  // The Host's own per-entry number wins over a locally recomputed one.
  assert.deepEqual(
    exported.__retentionInfo(state, { deletedAt: now - 29 * 86_400_000, daysLeft: 1 }, now),
    { days: 30, daysLeft: 1 },
  )
  // An older Host without `daysLeft` still gets a countdown, and a row that can
  // never be swept gets none.
  assert.deepEqual(
    exported.__retentionInfo(state, { status: 'trashed', deletedAt: now - 29 * 86_400_000 }, now),
    { days: 30, daysLeft: 1 },
  )
  assert.deepEqual(
    exported.__retentionInfo(state, { status: 'restored', deletedAt: now - 29 * 86_400_000 }, now),
    { days: 30, daysLeft: null },
  )
  assert.deepEqual(
    exported.__retentionInfo({ limits: { trashRetentionDays: 0 } }, { status: 'trashed', deletedAt: now }, now),
    { days: 0, daysLeft: null },
  )
})

// A phone keyboard capitalises the first letter of what you type, so the phrase
// prompt has to be a deliberate friction, not a spelling test.
test('client module: the confirmation phrase ignores case and surrounding space', async () => {
  const { exported } = await loadClient()
  const matches = exported.__phraseMatches
  assert.equal(matches('DELETE', 'DELETE'), true)
  assert.equal(matches('delete', 'DELETE'), true)
  assert.equal(matches('  Delete  ', 'DELETE'), true)
  assert.equal(matches('2', '2'), true)
  assert.equal(matches('Delete me', 'DELETE'), false)
  assert.equal(matches('', 'DELETE'), false)
  // No phrase required (hard delete of a single conversation): always satisfied.
  assert.equal(matches('', ''), true)
  assert.equal(matches('anything', ''), true)
})

// dsh-go's route guard answers `text/plain` before the plugin route runs. The
// panel used to show "unreadable response" where the real answer was "the page
// is not authenticated".
test('client module: a non-JSON refusal is explained by its status code', async () => {
  const { exported } = await loadClient()
  const fallback = exported.__httpFallbackError
  const guarded = { status: 401, headers: { get: (name) => (name === 'x-dsh-go-guard' ? 'reject' : null) } }
  const unauth = fallback(guarded)
  assert.equal(unauth.code, 'E_UNAUTHORIZED')
  assert.match(unauth.message, /dsh-go route guard/)

  const plainUnauth = fallback({ status: 401, headers: { get: () => null } })
  assert.equal(plainUnauth.code, 'E_UNAUTHORIZED')
  assert.doesNotMatch(plainUnauth.message, /dsh-go/)

  const notReady = fallback({ status: 503, headers: { get: () => 'reject' } })
  assert.equal(notReady.code, 'E_DISABLED')
  assert.match(notReady.message, /connection service/)

  const weird = fallback({ status: 418, headers: { get: () => null } })
  assert.equal(weird.code, 'E_BAD_RESPONSE')
  assert.match(weird.message, /418/)
})

// dsh-go's native UI never mounts the overlay host, so the confirmation has to
// come from somewhere else. The settings panel renders the same dialog inline
// instead of leaving a delete button that appears to do nothing.
test('client module: without an overlay seat the settings panel carries the dialog', async () => {
  const { exported } = await loadClient()
  const { dialogStore } = exported.__store
  const SettingsSection = exported.__components.SettingsSection
  const flatten = (node, out = []) => {
    if (node === null || node === undefined || node === false) return out
    if (Array.isArray(node)) {
      for (const child of node) flatten(child, out)
      return out
    }
    if (typeof node === 'object') {
      out.push(node)
      flatten(node.children, out)
      flatten(node.props?.children, out)
    }
    return out
  }

  // No payload: the panel must not render an empty dialog shell.
  const idle = flatten(SettingsSection({}))
  assert.equal(idle.some((node) => node?.props?.className === 'dc-inline-dialog'), false)

  dialogStore.open({ sessionIds: ['session-inline01'], displayTitle: '', key: 'inline-test' })
  try {
    const rendered = flatten(SettingsSection({}))
    const wrapper = rendered.find((node) => node?.props?.className === 'dc-inline-dialog')
    assert.ok(wrapper !== undefined, 'the inline dialog wrapper should render')
    // The real dialog component travels with it, not a placeholder. (Its body
    // only appears after its own preview request resolves, which the inert
    // render pass never does — so the assertion is that the component itself is
    // mounted here rather than on the overlay seat.)
    assert.ok(
      rendered.some((node) => typeof node?.type === 'function' && node.type.name === 'DeleteDialog'),
      'the dialog component should be mounted inline',
    )
    assert.equal(exported.__overlaySeatState().mounted, false, 'no overlay seat was mounted in this render')
    const strings = []
    const collect = (node) => {
      if (typeof node === 'string') { strings.push(node); return }
      if (node === null || node === undefined || node === false || typeof node !== 'object') return
      if (Array.isArray(node)) { for (const child of node) collect(child); return }
      collect(node.children)
      collect(node.props?.children)
    }
    collect(wrapper)
    assert.ok(
      strings.some((text) => /overlay slot|槽位/.test(text)),
      `the hint should explain why the dialog is inline, got: ${JSON.stringify(strings).slice(0, 300)}`,
    )
  } finally {
    dialogStore.close()
  }
})

// The feedback form is opened from the settings panel itself, so it is the
// second dialog that must not depend on the overlay seat.
test('client module: without an overlay seat the feedback dialog is inline too', async () => {
  const { exported } = await loadClient()
  const { dialogStore } = exported.__store
  const SettingsSection = exported.__components.SettingsSection
  const find = (node, predicate, out = []) => {
    if (node === null || node === undefined || node === false) return out
    if (Array.isArray(node)) {
      for (const child of node) find(child, predicate, out)
      return out
    }
    if (typeof node !== 'object') return out
    if (predicate(node)) out.push(node)
    find(node.children, predicate, out)
    find(node.props?.children, predicate, out)
    return out
  }
  const isNamed = (name) => (node) => typeof node?.type === 'function' && node.type.name === name

  dialogStore.open({ kind: 'feedback', key: 'feedback', version: '0.3.16', feedback: null })
  try {
    const rendered = SettingsSection({})
    const wrapper = find(rendered, (node) => node?.props?.className === 'dc-inline-dialog')[0]
    assert.ok(wrapper !== undefined, 'the inline wrapper should render for feedback too')
    assert.ok(find(rendered, isNamed('FeedbackDialog')).length > 0, 'FeedbackDialog should be mounted inline')
    assert.equal(find(rendered, isNamed('DeleteDialog')).length, 0, 'the delete dialog must not stand in for feedback')
  } finally {
    dialogStore.close()
  }
})


test('client: every error code the Host can emit has a message in both locales', async () => {
  const { ERROR_STATUS } = await import('../lib/core/errors.js')
  const applyWithLocale = async (localeId) => {
    const loaded = await loadClient()
    loaded.exported.apply({
      slots: {
        inject(key, callback) { return callback() ?? (() => {}) },
        register() { return () => {} },
      },
      effect(fn) { fn() },
      get(name) {
        if (name === 'locale') return { getSnapshot: () => ({ active: localeId }) }
        return undefined
      },
    })
    return loaded.exported
  }
  const codes = Object.keys(ERROR_STATUS)
  assert.ok(codes.length >= 30, `expected the full error table, got ${codes.length}`)
  for (const localeId of ['en', 'zh-CN']) {
    const mod = await applyWithLocale(localeId)
    for (const code of codes) {
      const text = mod.__t(`error.${code}`)
      assert.notEqual(text, `error.${code}`, `${localeId} is missing a message for ${code}`)
      assert.ok(typeof text === 'string' && text.length > 0, `${localeId}/${code} must be non-empty`)
    }
  }
})

// A restored entry that still holds memory files used to render no action at
// all: the Host allows purge, the panel only knew about restore and discard.
test('client module: an incomplete entry offers purge when the Host allows it', async () => {
  const { exported } = await loadClient()
  const IncompleteEntries = exported.__components.IncompleteEntries
  const flatten = (node, out = []) => {
    if (node === null || node === undefined || node === false || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const child of node) flatten(child, out)
      return out
    }
    out.push(node)
    flatten(node.children, out)
    return out
  }
  const entry = {
    trashId: 't9-restored',
    sessionId: 'session-abc12345',
    title: 'restored but holding memory',
    status: 'restored',
    updatedAt: 1,
    memory: 0,
    capabilities: { canRestore: false, canPurge: true, canDiscard: false, canForceDiscard: false },
  }
  const tree = IncompleteEntries({
    entries: [entry],
    discardTarget: null,
    discardPhrase: '',
    onPhrase: () => {},
    onStart: () => {},
    onCancel: () => {},
    onDiscard: () => {},
    onRestore: () => {},
    restoreBusyId: null,
    discardBusyId: null,
    purgeTarget: null,
    purgePhrase: '',
    onPurgePhrase: () => {},
    onPurgeStart: () => {},
    onPurgeCancel: () => {},
    onPurge: () => {},
    purgeBusyId: null,
  })
  // The row has no restore (capability says no) and no plain discard (memory
  // occupies it), so the ONLY action left is the purge this test is about.
  const buttons = flatten(tree).filter((node) => typeof node?.type === 'function')
  assert.equal(buttons.length, 1, 'exactly the purge action should be rendered')

  // Without the capability the destructive action must stay hidden.
  const withoutPurge = IncompleteEntries({
    entries: [{ ...entry, capabilities: { canRestore: false, canPurge: false, canDiscard: false, canForceDiscard: false } }],
    discardTarget: null, discardPhrase: '', onPhrase: () => {}, onStart: () => {}, onCancel: () => {},
    onDiscard: () => {}, onRestore: () => {}, restoreBusyId: null, discardBusyId: null,
    purgeTarget: null, purgePhrase: '', onPurgePhrase: () => {}, onPurgeStart: () => {},
    onPurgeCancel: () => {}, onPurge: () => {}, purgeBusyId: null,
  })
  const noButtons = flatten(withoutPurge).filter((node) => typeof node?.type === 'function')
  assert.equal(noButtons.length, 0, 'without canPurge the panel must not offer a destructive action')
})

test('client module: the background-sweep notice carries how long ago it ran', async () => {
  const now = Date.now()
  // Both languages, each with an explicitly installed locale service: a single
  // Chinese literal here (`'刚刚'`) made this assertion depend on the machine's
  // `navigator.language`, so it failed on every English-locale runner while
  // passing on the author's zh-CN laptop. Pinning both tables also proves the
  // relative-time wording exists on both sides.
  const cases = [
    ['en', { justNow: 'just now', minutes: /^30 min ago$/, hours: /^3 h ago$/, days: /^2 d ago$/ }],
    ['zh-CN', { justNow: '刚刚', minutes: /^30 分钟前$/, hours: /^3 小时前$/, days: /^2 天前$/ }],
  ]
  for (const [localeId, expected] of cases) {
    const client = await loadClientWithLocale(localeId)
    assert.equal(client.__formatAgo(undefined, now), '', `${localeId}: no timestamp renders nothing`)
    assert.equal(client.__formatAgo(now - 5_000, now), expected.justNow, `${localeId}: seconds`)
    assert.match(client.__formatAgo(now - 30 * 60_000, now), expected.minutes, `${localeId}: minutes`)
    assert.match(client.__formatAgo(now - 3 * 3_600_000, now), expected.hours, `${localeId}: hours`)
    assert.match(client.__formatAgo(now - 2 * 86_400_000, now), expected.days, `${localeId}: days`)
  }
})

// The archive → recycle bin card is the one place a destructive behaviour is
// opted into, so every string it can render must exist in BOTH locales, and the
// decision must travel to the Host route that stores it (the card keeps no
// local copy: a cleared browser cache must not change the answer).
test('client: the archive-to-recycle-bin card is fully localised and posts its decision', async () => {
  const applyWithLocale = async (localeId) => {
    const loaded = await loadClient()
    loaded.exported.apply({
      slots: {
        inject(key, callback) { return callback() ?? (() => {}) },
        register() { return () => {} },
      },
      effect(fn) { fn() },
      get(name) {
        if (name === 'locale') return { getSnapshot: () => ({ active: localeId }) }
        return undefined
      },
    })
    return loaded.exported
  }
  const keys = [
    'auto.title', 'auto.on', 'auto.off', 'auto.explain', 'auto.explainPurge', 'auto.enabledOn', 'auto.enabledOff',
    'auto.unasked', 'auto.disabledByOperator', 'auto.noHook', 'auto.turnOn', 'auto.turnOff',
    'auto.promptTitle', 'auto.promptBody', 'auto.promptBodyPurge', 'auto.promptAccept', 'auto.promptDecline',
    'auto.savedOn', 'auto.savedOff', 'auto.originAuto', 'auto.revived', 'auto.baseSince',
  ]
  for (const localeId of ['en', 'zh-CN']) {
    const mod = await applyWithLocale(localeId)
    for (const key of keys) {
      const text = mod.__t(key)
      assert.notEqual(text, key, `${localeId} is missing ${key}`)
      assert.ok(String(text).trim().length > 0, `${localeId} has an empty ${key}`)
      // A `{days}` placeholder nobody fills renders as a literal brace. Only the
      // `purge` copy promises a deadline; the default `hold` copy must NOT, or it
      // would advertise a deletion the sweep will never perform.
      if (key === 'auto.explainPurge' || key === 'auto.promptBodyPurge') {
        assert.match(String(text), /\{days\}/, `${localeId}/${key} must interpolate the retention window`)
      }
      if (key === 'auto.explain' || key === 'auto.promptBody') {
        assert.doesNotMatch(String(text), /\{days\}/, `${localeId}/${key} must not promise a deadline`)
      }
    }
  }

  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /api\('\/archive-auto\/ack',\s*\{[^}]*method:\s*'POST'/, 'the decision must be POSTed to the Host')
  assert.match(source, /body:\s*\{\s*decision\s*\}/, 'the body must carry the decision')
  assert.match(source, /state\?\.autoArchive/, 'the card must render the Host-reported state')
  assert.match(source, /autoArchiveCard\(\)/, 'the card must be mounted in the settings section')
})
