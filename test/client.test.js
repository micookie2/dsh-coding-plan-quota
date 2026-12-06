import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { z } from 'zod'
import { TYPERT } from '../typert.js'

/**
 * Load the browser bundle, wire it to a fake Cordis scope, and return what its UI registrations produced.
 * @returns the mounted descriptors plus the components registered into slots.
 */
function boot(seeded, options = {}) {
  let plugin
  // The panel's load path awaits timers; a bare vm context does not provide them.
  const context = { window: { __ModuleLoader__: { load: value => { plugin = value } } }, setTimeout, clearTimeout }
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), context)

  const registrations = []
  const components = []
  const elements = []
  let descriptors = []
  const scope = {
    effect: fn => fn(),
    slots: {
      inject: (name, factory) => { registrations.push([name, factory()]) },
      register: (definition, component) => { components.push({ name: definition?.name, definition, component }); return definition },
    },
    sidebarRight: { openTab: () => {} },
    sidebarRightTabs: { register: definition => { registrations.push(['tab', definition]); return () => {} } },
    layout: { selectPanel: () => {} },
    remote: {
      codingPlanQuota: Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
        .map(name => [name, async () => ({ ok: true, value: {} })])),
      get: () => ({
        list: async () => ({ ok: true, value: { accounts: [], discovered: [], snapshots: [], refreshMinutes: 5 } }),
      }),
    },
  }
  const ctx = {
    effect: fn => fn(),
    remote: { $mount: async contribution => { descriptors = contribution.descriptors } },
    inject: (_deps, callback) => callback(scope),
  }
  let hookCalls = 0
  // Minimal renderer: function components are expanded so their buttons and bars are observable.
  // `useState` always returns its initial value, which keeps rendering deterministic.
  const react = {
    createElement: (type, props, ...children) => {
      if (typeof type === 'function') {
        const merged = { ...(props ?? {}) }
        if (children.length === 1) merged.children = children[0]
        else if (children.length > 1) merged.children = children
        return type(merged)
      }
      const element = { type, props: props ?? {}, children }
      elements.push(element)
      return element
    },
    // Effects stay inert by default: the panel's own load effect needs timers a bare vm lacks.
    // A test that is about an effect opts in with `{ effects: true }`.
    useEffect: fn => { if (options.effects) fn() },
    // The harness never mounts real DOM nodes, so the form's ref stays empty and its post-mount
    // scrub short-circuits - exactly the "nothing was injected" case.
    useRef: () => ({ current: null }),
    // The first hook call belongs to App's `data` slot, which the seeded dataset populates.
    useState: value => {
      const seededValue = hookCalls === 0 && seeded !== undefined ? seeded : value
      hookCalls += 1
      // App's `busy` slot is the only state initialised to an empty object, so it can be forced
      // without relying on hook ordering.
      const isBusySlot = options.busy !== undefined && value !== null && typeof value === 'object'
        && !Array.isArray(value) && Object.keys(value).length === 0
      if (isBusySlot) return [options.busy, () => {}]
      // App's `view` slot starts at 'accounts'; forcing it opens the form view.
      if (options.view !== undefined && value === 'accounts') return [options.view, () => {}]
      // The form's provider slot starts at 'glm'; forcing it selects another provider.
      if (options.provider !== undefined && value === 'glm') return [options.provider, () => {}]
      return [seededValue, () => {}]
    },
  }
  const api = plugin.factory(specifier => {
    if (specifier === 'react') return react
    if (specifier === 'zod') return z
    throw new Error(`Unexpected browser import ${specifier}`)
  })
  return { api, ctx, scope, descriptors: () => descriptors, registrations, components, elements }
}

/**
 * Render every registered component once and collect real failures.
 * A component may legitimately need framework props we do not model, but a ReferenceError from the
 * plugin's own code must never be swallowed -- that is how a missing `Pill` definition once shipped:
 * the only symptom was a silently truncated panel.
 */
function renderAll(app, api) {
  const failures = []
  for (const { name, component } of app.components) {
    // `main` is the menu handoff, not the panel: it only mounts when its row is selected.
    if (typeof component !== 'function' || name === 'main') continue
    try {
      component({ api, wide: true, open: () => {} })
    } catch (error) {
      failures.push(String(error && error.message ? error.message : error))
    }
  }
  return failures
}

test('Client mounts the namespace in an inject scope and registers the quota UI there', async () => {
  const app = boot()
  await app.api.apply(app.ctx)
  const descriptors = app.descriptors()
  assert.equal(descriptors.length, 8)
  // Every method the panel calls must be mounted, or the proxy hands the UI `undefined` and the
  // user meets a bare "api.x is not a function".
  const mounted = descriptors.map(descriptor => descriptor.method ?? descriptor.name).join(',')
  for (const name of ['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe', 'testAccount', 'saveSettings']) {
    assert.ok(mounted.includes(name), `the ${name} method is mounted`)
  }
  for (const descriptor of descriptors) {
    for (const parameter of descriptor.parameters) assert.doesNotThrow(() => parameter.strictCodec.create().parse({}))
  }
  // A docked right-sidebar tab (with a live chip title) plus a left-menu row that launches it.
  assert.equal(JSON.stringify(app.registrations.map(([name]) => name)),
    JSON.stringify(['tab', 'sidebar.right.pane.tab.title', 'sidebar.right.pane.tab', 'sidebar.panellist', 'main']))
  const [tab, chip, , entry, handoff] = app.registrations.map(([, definition]) => definition)
  // The strip shows the title captured when the tab was placed; the title seat is keyed by the tab
  // type's own id, so the chip renders the current name even for a tab opened under an older build.
  assert.equal(chip.key, tab.id, 'the chip title seat is keyed by the tab type id')
  assert.deepEqual(renderAll(app, {}), [], 'every registered component renders')
  const chipSpan = app.elements.find(element => element.type === 'span' && JSON.stringify(element.children) === JSON.stringify(['订阅用量']))
  assert.ok(chipSpan, 'the chip reads the current display name')
  assert.equal(entry.id, 'subscription-quota', 'the menu row has its own panel id')
  assert.equal(entry.label(), '订阅用量', 'the menu row carries the display name')
  assert.equal(handoff.key, 'subscription-quota', 'the row resolves to a registered main panel')
  // The chip already names the panel, so the body no longer spends a row on an h1.
  assert.ok(!app.elements.some(element => element.type === 'h1'), 'the panel body has no h1')
})

test('Every button carries a visible caption and never paints a near-black fill', async () => {
  const seeded = {
    accounts: [
      { id: 'a1', provider: 'glm', title: 'GLM 主账号', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
      { id: 'a2', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialSource: 'local' },
    ],
    discovered: [],
    refreshMinutes: 5,
    snapshots: [
      { accountId: 'a1', status: 'ok', plan: 'pro', fetchedAt: '2026-12-04T02:00:00.000Z',
        pools: [{ id: 'p1', label: 'Coding Plan', windows: [
          { id: 'session', label: '5 小时', remainingPercent: 68, resetAt: '2026-12-04T07:00:00.000Z', used: 3200, total:10000, unit: '积分' },
        ] }] },
      { accountId: 'a2', status: 'error', error: { code: 'unauthorized', message: 'Key 无效' }, pools: [] },
    ],
  }
  const app = boot(seeded)
  await app.api.apply(app.ctx)

  const fakeApi = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  for (const { component } of app.components) {
    if (typeof component !== 'function') continue
    const failures = renderAll(app, fakeApi)
    assert.deepEqual(failures, [], 'no component may throw while rendering populated cards')
  }

  const buttons = app.elements.filter(element => element.type === 'button')
  assert.ok(buttons.length >= 5, `expected several rendered buttons, got ${buttons.length}`)

  const textOf = node => {
    if (node === null || node === undefined) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (typeof node === 'object') return textOf(node.children ?? [])
    return ''
  }
  for (const button of buttons) {
    // A button must be identifiable. Text buttons carry a caption; icon-only buttons (the pencil)
    // carry their name on aria-label, which is what assistive tech reads.
    const caption = textOf(button).trim()
    const accessibleName = String(button.props['aria-label'] ?? '').trim()
    assert.ok(caption.length > 0 || accessibleName.length > 0,
      `button ${JSON.stringify(accessibleName)} has neither a caption nor an aria-label`)
    const fill = String(button.props.style?.background ?? '')
    assert.ok(!/neutral-bluish-1000|#0f1115|rgb\(15, 17, 21\)/.test(fill), `button ${JSON.stringify(button.props['aria-label'])} uses a near-black fill`)
  }

  // The reference hierarchy: provider chips above the cards, and a per-window progress bar.
  const labels = buttons.map(button => button.props['aria-label'])
  assert.ok(labels.includes('全部 2'), 'expected an all-providers chip')
  assert.ok(labels.some(label => label.startsWith('智谱 GLM')), 'expected a per-provider chip')
  const bars = app.elements.filter(element => element.props?.role === 'progressbar')
  assert.equal(bars.length, 1, 'expected one quota progress bar from the seeded window')
  assert.equal(bars[0].props['aria-valuenow'], 68)
})

test('The scroll container is the plugin root, not the clipped tab body', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /overflowY: 'auto'/, 'root must scroll')
  assert.match(source, /minHeight: 0/, 'root must be allowed to shrink inside the flex column')
  // The tab body is a fixed-height flex column with overflow:hidden, so a 100% min-height child is clipped.
  assert.doesNotMatch(source, /minHeight: '100%'/, 'a percentage min-height is clipped by the tab body')
})

test('The secret field can be revealed as plaintext on demand', async () => {
  const app = boot()
  await app.api.apply(app.ctx)
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

  // The add/edit form renders only after a click, so assert the wiring at its source of truth:
  // both secret inputs go through SecretInput, and the input type follows the reveal state.
  // API key, Kimi token, and the two Volcengine Access Key halves all use the same control.
  assert.equal((source.match(/h\(SecretInput/g) ?? []).length, 4, 'every secret field uses SecretInput')
  assert.doesNotMatch(source, /type: 'password'/, 'no field may be hardcoded to password')
  assert.match(source, /type: reveal \? 'text' : 'password'/, 'the input type is driven by the reveal state')
  assert.match(source, /显示 Key 明文/, 'a reveal control must be offered')
  assert.match(source, /隐藏 Key 明文/, 'the control must also offer hiding')
  // The stored credential must still never be rendered back.
  assert.doesNotMatch(source, /已保存的 Key[^。]*：/, 'the panel must not display a stored secret')
})

test('The first load shows a spinner and keeps adding available', async () => {
  const app = boot()
  await app.api.apply(app.ctx)
  const never = () => new Promise(() => {})
  // Keep the list pending to hold the first-load state, then render the registered view.
  const failures = renderAll(app, { list: never })
  assert.deepEqual(failures, [], 'no component may throw while rendering the first-load view')
  const spinners = app.elements.filter(element => element.type === 'svg' && element.props.role === 'status')
  assert.equal(spinners.length, 1, 'exactly one spinner covers the first load')
  assert.equal(spinners[0].props['aria-label'], '正在读取订阅配置')
  // A first visit must not be blocked on the config read.
  const labels = app.elements.filter(element => element.type === 'button').map(element => element.props['aria-label'])
  assert.ok(labels.some(label => String(label).includes('先添加一个订阅')), 'adding must stay reachable while loading')
})

test('The design system follows the reference tokens', async () => {
  const app = boot()
  await app.api.apply(app.ctx)
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

  // Palette channels from the requested spec.
  assert.match(source, /canvas: mix\(4\)/, 'canvas is a light cold grey over the base surface')
  assert.match(source, /card: 'var\(--dsw-alias-bg-layer-1/, 'cards sit on the host layer-1 surface')
  // Borders and the hover fill now come from the host's alias tokens rather than hand-mixed alphas.
  assert.match(source, /border: 'var\(--dsw-alias-border-l3/, 'the card outline is border-l3')
  assert.match(source, /subtle: 'var\(--dsw-alias-interactive-bg-hover/, 'the track uses the interactive fill')
  assert.match(source, /ink: INK/, 'solid controls use the ink token')
  assert.match(source, /onInk: ON_INK/, 'ink controls invert their text color')

  // Headroom gradients: cobalt, violet, amber.
  assert.match(source, /#2563eb, #3b82f6/, 'ample headroom uses the cobalt gradient')
  assert.match(source, /#7c3aed, #8b5cf6/, 'mid headroom uses the violet gradient')
  assert.match(source, /#d97706, #f59e0b/, 'tight headroom uses the amber gradient')

  // Unused track is a diagonal hatch; the card header's status dot is leaf green; figures are tabular.
  assert.match(source, /repeating-linear-gradient\(-45deg/, 'the unused track is hatched')
  assert.match(source, /#22c55e/, 'the live status dot is leaf green')
  assert.match(source, /fontVariantNumeric: 'tabular-nums'/, 'figures align on tabular numerals')

  // Segmented control: the selected segment is the one raised surface — a light pill riding the
  // soft elevation shadow — while the unselected ones stay flat on the track (the shape DSH itself
  // uses for its 对话/工作 switch). An ink fill read as one blob with the track.
  assert.match(source, /pillOn: \{ background: C\.card, color: C\.text, fontWeight: 600/, 'the selected segment is the raised light pill')
  // The raised segment carries the host's elevation token, not a hand-written shadow.
  assert.match(source, /pillOn: \{[^}]*boxShadow: C\.shadowSoft/, 'and it carries the elevation token')
  assert.match(source, /shadowSoft: 'var\(--dsw-elevation-soft/, 'the elevation token is the host alias')
  assert.match(source, /pill: \{[^}]*border: 'none'[^}]*background: 'transparent'/, 'unselected segments are flat and borderless')
  // The filter segments carry no status dot: each card's header already reports the same tone, the
  // dot read green whenever any account of the provider had been fetched, and on the selected
  // segment it was painted with the inverted text colour — invisible on the light pill.
  assert.doesNotMatch(source, /sqDot:/, 'filter segments carry no redundant status dot')
  assert.doesNotMatch(source, /providerTone|overallTone/, 'and no unused tone helpers remain')
})

test('The card header uses an edit icon and keeps debug out of the card', async () => {
  const app = boot()
  await app.api.apply(app.ctx)
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

  // The edit affordance is an icon button labelled for assistive tech, not a text button.
  assert.match(source, /label: `编辑\$\{account\.title\}`[\s\S]{0,80}name: 'edit'/, 'the edit control renders the pencil icon')
  assert.doesNotMatch(source, /'管理'/, 'the old text label is gone')
  assert.match(source, /edit: 'M4 20h4L19 9a2\.5/, 'a pencil path exists in the icon set')

  // Debug now lives inside the edit form, so a card must never render it.
  // The debug panel must not be reachable from a card: its single render site is the edit form.
  const debugSites = source.match(/h\(DebugPanel, \{[^}]*\}/g) ?? []
  assert.equal(debugSites.length, 1, 'the debug panel has exactly one render site')
  assert.match(debugSites[0], /account: initial/, 'that site belongs to the edit form')
  assert.match(source, /initial && h\('div', \{ style: S\.advanced \}/, 'the form exposes an advanced section')
  assert.match(source, /debugging && h\(DebugPanel, \{ account: initial/, 'the form renders the debug panel for the edited account')
})

test('Rendered cards expose no debug button', async () => {
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'a1', status: 'ok', plan: 'pro', fetchedAt: '2026-12-04T05:00:00.000Z',
      debug: { url: 'https://x/y', status: 200, body: {} },
      pools: [{ id: 'p', label: 'Coding', windows: [{ id: 's', label: '5h', remainingPercent: 70 }] }] }],
  }
  const app = boot(seeded)
  await app.api.apply(app.ctx)
  const fakeApi = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  const failures = renderAll(app, fakeApi)
  assert.deepEqual(failures, [], 'rendering populated cards must not throw')

  const labels = app.elements.filter(element => element.type === 'button').map(element => element.props['aria-label'])
  assert.ok(labels.some(label => label === '编辑GLM'), 'the edit control is present on the card')
  assert.ok(!labels.some(label => String(label).includes('调试')), 'no debug control may appear on a card')
})

test('A refresh in flight shows a spinner instead of plain text', async () => {
  // A loaded account being refreshed: the snapshot is already successful, so the card is not
  // `running`, yet the refresh is in flight and the control must show it.
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'a1', status: 'ok', plan: 'pro', fetchedAt: '2026-12-04T05:00:00.000Z',
      pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: '5h', remainingPercent: 70 }] }] }],
  }
  // busy.all drives both the header action and every card, which is exactly the in-flight state.
  const app = boot(seeded, { busy: { all: true } })
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  const failures = renderAll(app, api)
  assert.deepEqual(failures, [], 'rendering the busy state must not throw')

  const buttons = app.elements.filter(element => element.type === 'button')
  const ringsIn = node => (node === null || node === undefined ? 0
    : Array.isArray(node) ? node.reduce((total, child) => total + ringsIn(child), 0)
      : typeof node === 'object' ? (node.type === 'svg' && node.props.role === 'status' ? 1 : 0) + ringsIn(node.children)
        : 0)

  const refreshAll = buttons.find(button => button.props['aria-label'] === '刷新全部')
  assert.ok(refreshAll, 'the bulk refresh control is present')
  assert.equal(ringsIn(refreshAll), 1, 'the bulk refresh control spins while working')

  const refreshCard = buttons.find(button => button.props['aria-label'] === '刷新GLM')
  assert.ok(refreshCard, 'the per-account refresh control is present')
  assert.equal(ringsIn(refreshCard), 1, 'the per-account refresh control spins while working')

  // Idle state must not spin: no ring leaks into a resting button.
  const idle = boot(seeded, { busy: {} })
  await idle.api.apply(idle.ctx)
  const idleFailures = renderAll(idle, api)
  assert.deepEqual(idleFailures, [], 'rendering the idle state must not throw')
  const idleRings = idle.elements.filter(element => element.type === 'svg' && element.props.role === 'status')
  assert.equal(idleRings.length, 0, 'nothing spins when no refresh is running')
})

test('The detail control appears whenever a pool has raw figures to show', async () => {
  const seeded = {
    accounts: [{ id: 'v1', provider: 'volcano', title: '方舟', enabled: true, options: { product: 'agent-plan' }, credentialSource: 'local' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{
      accountId: 'v1', status: 'ok', plan: '火山 Agent Plan', fetchedAt: '2026-12-04T06:00:00.000Z',
      pools: [{
        id: 'agent-plan', label: 'Agent Plan · medium',
        windows: [{ id: '5h', label: '5 小时', used: 250, total: 1000, remainingPercent: 75, unit: 'AFP', resetAt: '2026-12-04T10:00:00.000Z' }],
        details: [{ label: '档位', value: 'medium' }],
      }],
    }],
  }
  const app = boot(seeded)
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  assert.deepEqual(renderAll(app, api), [], 'rendering must not throw')

  const labels = app.elements.filter(element => element.type === 'button').map(element => element.props['aria-label'])
  assert.ok(labels.includes('查看明细'), 'the detail control is offered when figures exist')

  // The table must be built from the raw numbers, not from a decorative string.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /function detailRows\(pool\)/, 'a detail row builder exists')
  assert.match(source, /item\.used !== undefined\) rows\.push/, 'absolute used figures reach the table')
  assert.match(source, /item\.total !== undefined\) rows\.push/, 'absolute totals reach the table')
  assert.match(source, /const hasDetails = pools\.some/, 'availability is derived from the pool data')
})

test('Volcengine accounts can choose a plan family', async () => {
  const app = boot()
  await app.api.apply(app.ctx)
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  for (const product of ['auto', 'agent-plan', 'coding-plan', 'agent-plan-team', 'coding-plan-team']) {
    assert.ok(source.includes(`'${product}'`), `the ${product} family is selectable`)
  }
  assert.match(source, /provider === 'volcano' && h\('label', \{ style: S\.field \}, '套餐类型'/, 'the selector only shows for Volcengine')
  assert.match(source, /options: provider === 'volcano' \? \{ product, auth: volcanoAuth \}/, 'the chosen family and auth mode are persisted')
})

test('A new subscription form starts with empty user fields', async () => {
  const app = boot(undefined, { view: 'form' })
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => ({ ok: true, value: { accounts: [], discovered: [], snapshots: [], refreshMinutes: 5 } })]))
  assert.deepEqual(renderAll(app, api), [], 'the form must render')

  const heading = app.elements.find(element => element.type === 'h2')
  assert.ok(heading, 'the form has a heading')
  assert.match(String(heading.children), /添加订阅/, 'this is the create form, not the edit form')

  const inputs = app.elements.filter(element => element.type === 'input')
  const text = inputs.filter(element => element.props.type !== 'checkbox' && element.props.type !== 'number')
  assert.ok(text.length >= 2, 'name and secret are present')
  for (const field of text) {
    assert.equal(field.props.value, '', `field ${field.props.placeholder} must start empty`)
  }
  const name = text[0]
  assert.match(name.props.placeholder, /^例如：/, 'the placeholder reads as an example, not as a filled-in name')

  // Pre-chosen controls are defaults and are labelled as such, so nothing looks pre-loaded.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /'（默认开启）'/, 'the enabled checkbox is marked as a default')
  assert.match(source, /默认 5 分钟/, 'the refresh interval is marked as a default')
  assert.match(source, /新建时这里是空的/, 'the name field says it starts empty')
})

test('Every open of the form is a fresh mount, so Add cannot inherit the last account', async () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  // The key must change per opening, not just per account: useState initialisers only run on mount.
  assert.match(source, /key: `\$\{formSeq\}-\$\{editing\?\.id \?\? 'new'\}`/, 'the form is keyed per opening')
  assert.match(source, /setFormSeq\(seq => seq \+ 1\); setView\('form'\)/, 'opening the form bumps the sequence')
  assert.match(source, /onCancel: \(\) => \{ setView\('accounts'\); setEditing\(undefined\); setError\(''\) \}/,
    'cancel drops the edited account')
})

test('The form opts out of browser credential autofill', async () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /ref: formRef,\n\s+autoComplete: 'off',/, 'the form disables autofill')
  // Chrome ignores autocomplete="off" on password inputs; only "new-password" suppresses the fill.
  assert.match(source, /autoComplete: 'new-password'/, 'the secret field uses the honoured opt-out')
  assert.match(source, /'data-starts-empty': 'true'/, 'must-start-empty fields are marked')
  // And anything the browser injected after mount is cleared once.
  assert.match(source, /field\.value = ''/, 'injected values are scrubbed after mount')
  assert.match(source, /querySelectorAll\('input\[data-starts-empty="true"\]'\)/, 'only the must-be-empty fields are scrubbed')
})

test('Refresh controls are icon-only and rotate while working', async () => {
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'a1', status: 'ok', plan: 'pro', fetchedAt: '2026-12-04T05:00:00.000Z',
      pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: '5h', remainingPercent: 70 }] }] }],
  }
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  const textOf = node => (node === null || node === undefined ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('')
        : typeof node === 'object' ? textOf(node.children) : '')
  const walk = (nodes, predicate, out = []) => {
    for (const node of nodes) {
      if (Array.isArray(node)) { walk(node, predicate, out); continue }
      if (node && typeof node === 'object') {
        if (predicate(node)) out.push(node)
        if (node.children) walk(node.children, predicate, out)
      }
    }
    return out
  }

  for (const [state, busy, spinning] of [['idle', {}, false], ['busy', { all: true }, true]]) {
    const app = boot(seeded, { busy })
    await app.api.apply(app.ctx)
    assert.deepEqual(renderAll(app, api), [], `${state} must render`)
    const buttons = app.elements.filter(element => element.type === 'button')
    for (const label of ['刷新全部', '刷新GLM']) {
      const button = buttons.find(candidate => candidate.props['aria-label'] === label)
      assert.ok(button, `${label} exists in the ${state} state`)
      assert.equal(textOf(button).trim(), '', `${label} shows no caption in the ${state} state`)
      assert.equal(walk([button], node => node.type === 'svg').length, 1, `${label} shows exactly one glyph`)
      assert.equal(walk([button], node => node.type === 'animateTransform').length, spinning ? 1 : 0,
        `${label} rotates only while working (${state})`)
    }
  }
})

test('The Volcengine form links to the console page that issues Access Keys', async () => {
  const app = boot(undefined, { view: 'form', provider: 'volcano' })
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => ({ ok: true, value: { accounts: [], discovered: [], snapshots: [], refreshMinutes: 5 } })]))
  assert.deepEqual(renderAll(app, api), [], 'the Volcengine form must render')

  const links = app.elements.filter(element => element.type === 'a')
  const link = links.find(element => element.props.href === 'https://console.volcengine.com/iam/keymanage')
  assert.ok(link, 'the form points at the IAM access-key page')
  assert.equal(link.props.target, '_blank', 'it opens in a new tab so the panel is not replaced')
  assert.match(String(link.props.rel), /noreferrer|noopener/, 'the new tab cannot reach back through window.opener')
})

test('A card spends no space on windows that carry no figure', async () => {
  const seeded = {
    accounts: [{ id: 'v1', provider: 'volcano', title: '方舟', enabled: true, options: { product: 'auto', auth: 'aksk' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{
      accountId: 'v1', status: 'ok', plan: '火山方舟 · 2 个套餐', fetchedAt: '2026-12-04T06:00:00.000Z',
      pools: [
        // Nothing to show: no percent, no counts. This used to render a mostly blank section.
        { id: 'coding-plan', label: 'Coding Plan', windows: [{ id: 'session', label: '会话' }] },
        // One real window keeps its pool.
        { id: 'agent-plan', label: 'Agent Plan', windows: [{ id: '5h', label: '5 小时', remainingPercent: 75 }] },
      ],
    }],
  }
  const app = boot(seeded)
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  assert.deepEqual(renderAll(app, api), [], 'the card must render')

  const textOf = node => (node === null || node === undefined ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('')
        : typeof node === 'object' ? textOf(node.children) : '')
  const all = textOf(app.elements)
  assert.match(all, /5 小时/, 'the window with a figure is shown')
  assert.doesNotMatch(all, /会话/, 'the window with no figure is dropped')
  assert.doesNotMatch(all, /Coding Plan/, 'the pool left with nothing is dropped too')

  // With nothing anywhere, the card says so in one line instead of a blank block.
  const empty = {
    ...seeded,
    snapshots: [{ ...seeded.snapshots[0], pools: [{ id: 'coding-plan', label: 'Coding Plan', windows: [{ id: 'session', label: '会话' }] }] }],
  }
  const blank = boot(empty)
  await blank.api.apply(blank.ctx)
  assert.deepEqual(renderAll(blank, Object.fromEntries(Object.entries(api)
    .map(([name, fn]) => [name, async () => (name === 'list' ? { ok: true, value: empty } : fn())]))), [], 'the empty card must render')
  assert.match(textOf(blank.elements), /没有返回可显示的余量数据/, 'the empty card states it in one line')
})

test('The form offers a dry-run test that queries without saving', async () => {
  const app = boot(undefined, { view: 'form' })
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe', 'testAccount']
    .map(name => [name, async () => (name === 'list'
      ? { ok: true, value: { accounts: [], discovered: [], snapshots: [], refreshMinutes: 5 } }
      : { ok: true, value: {} })]))
  assert.deepEqual(renderAll(app, api), [], 'the form must render')

  const labels = app.elements.filter(element => element.type === 'button').map(element => element.props['aria-label'])
  assert.ok(labels.includes('测试获取额度'), 'the dry-run control exists')

  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /onTest: request => api\.testAccount\(request\)/, 'it calls the host dry-run method')
  assert.match(source, /测试成功/, 'a successful run reports success')
  assert.match(source, /测试失败/, 'a failed run reports failure')
  // A stored credential can be tested without retyping it.
  // The key-only providers (GLM, MiniMax, OpenCode) require a secret on a new account; editing one
  // keeps the test available without retyping it.
  assert.match(source, /const missingSecret = \(provider === 'glm' \|\| provider === 'minimax' \|\| provider === 'opencode'\) && !secret\.trim\(\) && !initial/,
    'editing an account keeps the test available without a new secret')
})

test('Spinners rotate an inner group, so the glyph spins in place', async () => {
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'a1', status: 'ok', plan: 'pro', fetchedAt: '2026-12-04T05:00:00.000Z',
      pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: '5h', remainingPercent: 70 }] }] }],
  }
  const app = boot(seeded, { busy: { all: true } })
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe', 'testAccount']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  assert.deepEqual(renderAll(app, api), [], 'the busy state must render')

  const spinners = app.elements.filter(element => element.type === 'svg' && element.props.role === 'status')
  assert.ok(spinners.length > 0, 'a spinner is present')
  for (const spinner of spinners) {
    const direct = (spinner.children ?? []).filter(child => child && child.type === 'animateTransform')
    assert.equal(direct.length, 0,
      'a transform on the root <svg> is resolved in CSS pixels, which makes a 13px glyph orbit its corner')
    const groups = (spinner.children ?? []).filter(child => child && child.type === 'g')
    assert.equal(groups.length, 1, 'the spinning content sits in one group')
    const animated = (groups[0].children ?? []).filter(child => child && child.type === 'animateTransform')
    assert.equal(animated.length, 1, 'the group carries the rotation')
    // The pivot must be the centre of the viewBox, not the origin.
    const [, cx, cy] = String(animated[0].props.from).split(' ')
    const box = String(spinner.props.viewBox).split(' ').map(Number)
    assert.equal(Number(cx), box[2] / 2, 'the pivot x is the centre')
    assert.equal(Number(cy), box[3] / 2, 'the pivot y is the centre')
  }
})

test('The toolbar add control is a symbol rather than a caption', async () => {
  const seeded = { accounts: [], discovered: [], snapshots: [], refreshMinutes: 5 }
  const app = boot(seeded)
  await app.api.apply(app.ctx)
  const api = Object.fromEntries(['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe', 'testAccount']
    .map(name => [name, async () => (name === 'list' ? { ok: true, value: seeded } : { ok: true, value: {} })]))
  assert.deepEqual(renderAll(app, api), [], 'the panel must render')

  const textOf = node => (node === null || node === undefined ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('')
        : typeof node === 'object' ? textOf(node.children) : '')
  const add = app.elements.filter(element => element.type === 'button')
    .find(element => element.props['aria-label'] === '添加订阅')
  assert.ok(add, 'the add control keeps its accessible name')
  assert.equal(textOf(add).trim(), '', 'it shows no caption')
  const glyphs = (add.children ?? []).filter(child => child && child.type === 'svg')
  assert.equal(glyphs.length, 1, 'it shows exactly one symbol')
  const paths = (glyphs[0].children ?? []).filter(child => child && child.type === 'path')
  assert.equal(paths.length, 1, 'a plus sign is one path')
  assert.match(String(paths[0].props.d), /M12 5v14M5 12h14/, 'the glyph is a plus')
})

/** A harness with real state: setters persist and a re-render reads them back. */
function statefulBoot(seeded, { view = 'accounts', editing, confirm } = {}) {
  let plugin
  // The bundle's save path awaits timers, which a bare vm context does not provide.
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'),
    { window: { __ModuleLoader__: { load: value => { plugin = value } }, confirm }, setTimeout, clearTimeout })
  const els = []
  const components = []
  const registrations = []
  // Each component owns its hook slots, the way React gives each component its own hook list.
  // A single global counter hid a real crash: a helper invoked as a plain function (`RawBlock(...)`)
  // appended its hook to the caller's list, and the panel went white the moment the list changed.
  const scopes = new Map()
  // The App panel's first nine hooks are seeded so a test can start from a rendered state.
  let pendingSeed = [seeded, view, editing, 0, {}, '', false, 'all', 5]
  let currentScope = null
  let hookIndex = 0
  const scope = {
    effect: fn => fn(),
    slots: {
      inject: (name, factory) => { registrations.push([name, factory()]) },
      register: (definition, component) => { components.push({ name: definition?.name, definition, component }); return definition },
    },
    sidebarRight: { openTab: () => {} },
    sidebarRightTabs: { register: definition => { registrations.push(['tab', definition]); return () => {} } },
    layout: { selectPanel: () => {} },
    remote: { codingPlanQuota: {}, get: () => ({ list: async () => ({ ok: true, value: seeded }) }) },
  }
  const react = {
    createElement: (type, props, ...children) => {
      if (typeof type === 'function') {
        const merged = { ...(props ?? {}) }
        merged.children = children.length === 1 ? children[0] : children
        // A changed `key` remounts a component in React, giving it fresh state; mirror that here.
        const scopeKey = props && props.key !== undefined ? `${type.name}#${props.key}` : type
        if (!scopes.has(scopeKey)) scopes.set(scopeKey, { values: pendingSeed ?? [], lastUsed: 0 })
        pendingSeed = null
        const scope = scopes.get(scopeKey)
        const outerScope = currentScope
        const outerIndex = hookIndex
        currentScope = scope
        hookIndex = 0
        let rendered
        try {
          rendered = type(merged)
        } finally {
          const used = hookIndex
          currentScope = outerScope
          hookIndex = outerIndex
          // React's own rule, and the one that produced the white screen: the hook list must be
          // identical on every render. Both a longer and a shorter list unmount the whole tree.
          if (scope.lastUsed > 0 && used !== scope.lastUsed) {
            throw new Error(`Rendered ${used > scope.lastUsed ? 'more' : 'fewer'} hooks than during the previous render: ${used} vs ${scope.lastUsed} in ${type.name || 'component'}`)
          }
          scope.lastUsed = used
        }
        return rendered
      }
      const element = { type, props: props ?? {}, children }
      els.push(element)
      return element
    },
    useEffect() { hookIndex += 1 },
    useRef(initial) {
      const scope = currentScope
      const at = hookIndex++
      if (at >= scope.values.length) scope.values.push({ current: initial })
      return scope.values[at]
    },
    useState(initial) {
      const scope = currentScope
      const at = hookIndex++
      if (at >= scope.values.length) scope.values.push(initial)
      const set = value => { scope.values[at] = typeof value === 'function' ? value(scope.values[at]) : value }
      return [scope.values[at], set]
    },
  }
  const api = plugin.factory(name => (name === 'react' ? react : name === 'zod' ? z : null))
  return {
    els, scopes, api,
    async mount(ctx) {
      await api.apply(ctx ?? { effect: fn => fn(), remote: { $mount: async () => {} }, inject: (_names, fn) => fn(scope) })
    },
    render(hostApi) {
      els.length = 0
      // Only the panel body: the menu glyph and the handoff are not part of the page under test.
      // Rendered through createElement so the panel gets a hook scope like any other component.
      for (const { name, component } of components) {
        if (name !== 'sidebar.right.pane.tab') continue
        react.createElement(component, { api: hostApi, wide: true, open() {} })
      }
      return els
    },
  }
}

test('Saving an account re-queries every account, so the rest of the panel is not left blank', async () => {
  const accounts = [
    { id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
    { id: 'a2', provider: 'minimax', title: 'MiniMax', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
  ]
  const snapshotOf = (id, percent) => ({ accountId: id, status: 'ok', plan: 'plan', fetchedAt: '2026-12-04T05:00:00.000Z',
    pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: `${id}-窗口`, remainingPercent: percent }] }] })
  const seeded = { accounts, discovered: [], refreshMinutes: 5, snapshots: [snapshotOf('a1', 70), snapshotOf('a2', 40)] }

  // A write reloads the plugin, whose snapshot cache is in memory: the next list reports `idle`.
  let reloaded = false
  const refreshCalls = []
  const host = {
    // `api.*` already unwraps the host envelope, so these resolve to the payload itself.
    list: async () => ({
      accounts: reloaded ? [...accounts, { id: 'a3', provider: 'kimi', title: 'Kimi', enabled: true, options: {}, credentialSource: 'plugin' }] : accounts,
      discovered: [], refreshMinutes: 5,
      snapshots: reloaded
        ? [...accounts, { id: 'a3' }].map(row => ({ accountId: row.id, status: 'idle', pools: [] }))
        : seeded.snapshots,
    }),
    saveAccount: async () => { reloaded = true; return { ok: true, id: 'a3' } },
    refresh: async request => {
      refreshCalls.push(request)
      // Only the accounts actually asked for come back refreshed.
      const ids = request?.accountId ? [request.accountId] : ['a1', 'a2', 'a3']
      return { snapshots: ids.map((id, index) => snapshotOf(id, 70 - index * 5)) }
    },
    removeAccount: async () => ({ ok: true, value: {} }),
    importAccount: async () => ({ ok: true, value: {} }),
    probe: async () => ({ ok: true, value: {} }),
    testAccount: async () => ({ ok: true, value: {} }),
  }

  const app = statefulBoot(seeded, { view: 'form' })
  await app.mount()
  app.render(host)
  const form = app.els.find(element => element.type === 'form')
  assert.ok(form, 'the form is mounted')
  await form.props.onSubmit({ preventDefault() {} })
  app.render(host)

  assert.equal(refreshCalls.length, 1, 'exactly one refresh follows a save')
  assert.equal(refreshCalls[0]?.accountId, undefined,
    'the refresh must cover every account, not only the saved one — the reload emptied the cache')

  const textOf = node => (node === null || node === undefined ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('')
        : typeof node === 'object' ? textOf(node.children) : '')
  const panel = textOf(app.els)
  for (const probe of ['a1-窗口', 'a2-窗口']) {
    assert.match(panel, new RegExp(probe), `${probe} still shows after the save`)
  }
})

test('Volcengine asks for the plan family by hand instead of probing for it', async () => {
  const app = statefulBoot(undefined, { view: 'form' })
  await app.mount()
  const host = {
    list: async () => ({ accounts: [], discovered: [], refreshMinutes: 5, snapshots: [] }),
    refresh: async () => ({ snapshots: [] }),
    probe: async () => ({ kimi: {}, volcano: {} }),
    saveAccount: async () => ({ ok: true }), removeAccount: async () => ({ ok: true }),
    importAccount: async () => ({ ok: true }), testAccount: async () => ({ ok: true }),
  }
  app.render(host)
  pickOption(app, host, '供应商', '火山方舟')

  const plans = optionLabelsOf(app, host, '套餐类型')
  assert.ok(!plans.some(text => /^auto$/i.test(text)), 'the auto-probe choice is gone')
  assert.ok(plans.some(text => /Coding Plan 个人版/.test(text)), 'the Coding Plan is offered')
  assert.ok(plans.some(text => /Agent Plan 个人版/.test(text)), 'the Agent Plan is offered')

  // Nothing chosen yet: the trigger itself says what to do, and saving stays blocked.
  const trigger = dropdownTriggers(app.els).find(element => element.props['aria-label'] === '套餐类型')
  assert.match(flatText(trigger), /请选择套餐类型/, 'the unselected trigger names what to do')
  const save = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '保存订阅')
  assert.equal(save.props.disabled, true, 'saving is blocked until a plan is picked')
  assert.match(flatText(app.els[app.els.length - 1]), /请手动选择你的火山方舟套餐类型/, 'the form explains why')

  // Picking a plan unblocks saving and the trigger shows the choice.
  pickOption(app, host, '套餐类型', plans.find(text => /Coding Plan 个人版/.test(text)))
  const chosen = dropdownTriggers(app.els).find(element => element.props['aria-label'] === '套餐类型')
  assert.match(flatText(chosen), /Coding Plan 个人版/, 'the trigger shows the chosen plan')
  const saveAfter = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '保存订阅')
  assert.equal(saveAfter.props.disabled, false, 'choosing a plan unblocks saving')
})

/** The card order, read from the edit controls, which are one per card in render order. */
function cardOrder(els) {
  return els
    .filter(element => element.type === 'button' && String(element.props['aria-label']).startsWith('编辑'))
    .map(element => element.props['aria-label'].slice(2))
}

test('Sorting reorders cards by the tightest remaining window', async () => {
  const accounts = [
    { id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
    { id: 'a2', provider: 'minimax', title: 'MiniMax', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
  ]
  const seeded = {
    accounts, discovered: [], refreshMinutes: 5,
    snapshots: [
      { accountId: 'a1', status: 'ok', plan: 'p', fetchedAt: '2026-12-04T05:00:00.000Z',
        pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: '5h', remainingPercent: 72 }] }] },
      { accountId: 'a2', status: 'ok', plan: 'p', fetchedAt: '2026-12-04T05:00:00.000Z',
        pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: '5h', remainingPercent: 24 }] }] },
    ],
  }
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async () => ({ ok: true }), removeAccount: async () => ({ ok: true }),
    importAccount: async () => ({ ok: true }), probe: async () => ({ ok: true }), testAccount: async () => ({ ok: true }),
  }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)
  assert.deepEqual(cardOrder(app.els), ['GLM', 'MiniMax'], 'the configured order is the default')

  assert.ok(app.els.some(element => element.type === 'button' && element.props['aria-label'] === '显示与排序设置'),
    'the toolbar offers the merged settings control')

  pickInSettings(app, host, '剩余最少优先')
  assert.deepEqual(cardOrder(app.els), ['MiniMax', 'GLM'], 'least remaining first')

  pickInSettings(app, host, '剩余最多优先')
  assert.deepEqual(cardOrder(app.els), ['GLM', 'MiniMax'], 'most remaining first')

  pickInSettings(app, host, '按名称')
  assert.deepEqual(cardOrder(app.els), ['GLM', 'MiniMax'], 'alphabetical')

  // Choosing is a button plus a list now, so no native control is left in the panel.
  assert.equal(app.els.filter(element => element.type === 'select').length, 0, 'the panel no longer uses native selects')
})

test('A card folds to one line and the toolbar folds every card at once', async () => {
  const accounts = [
    { id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
    { id: 'a2', provider: 'minimax', title: 'MiniMax', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' },
  ]
  const seeded = {
    accounts, discovered: [], refreshMinutes: 5,
    snapshots: [
      { accountId: 'a1', status: 'ok', plan: 'p', fetchedAt: '2026-12-04T05:00:00.000Z',
        pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: '5h-窗口', remainingPercent: 72 }] }] },
      { accountId: 'a2', status: 'ok', plan: 'p', fetchedAt: '2026-12-04T05:00:00.000Z',
        pools: [{ id: 'p', label: 'C', windows: [{ id: 's', label: 'm-窗口', remainingPercent: 24 }] }] },
    ],
  }
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async () => ({ ok: true }), removeAccount: async () => ({ ok: true }),
    importAccount: async () => ({ ok: true }), probe: async () => ({ ok: true }), testAccount: async () => ({ ok: true }),
  }
  const textOf = node => (node === null || node === undefined ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('')
        : typeof node === 'object' ? textOf(node.children) : '')
  const button = (els, label) => els.find(element => element.type === 'button' && element.props['aria-label'] === label)

  // An expanded card shows its fetch timestamp; a folded one does not. Counting timestamps tells the
  // two states apart reliably, because the folded summary repeats a window label instead.
  // `els` records every element including children, so walk from the outermost one only.
  const panelText = els => textOf(els[els.length - 1])
  const expandedCount = els => (panelText(els).match(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/g) || []).length

  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)
  assert.equal(expandedCount(app.els), 2, 'both cards start expanded')

  button(app.els, '折叠GLM').props.onClick()
  app.render(host)
  const folded = panelText(app.els)
  assert.equal(expandedCount(app.els), 1, 'only the other card is still expanded')
  assert.match(folded, /GLM/, 'the folded card keeps its title')
  assert.match(folded, /剩余/, 'the folded card keeps one line of signal')
  assert.match(folded, /72%/, 'the folded line carries the tightest percentage')
  assert.ok(button(app.els, '展开GLM'), 'the control now offers to expand')

  button(app.els, '全部折叠').props.onClick()
  app.render(host)
  assert.equal(expandedCount(app.els), 0, 'every card is folded')
  assert.ok(button(app.els, '全部展开'), 'the toolbar now offers to expand everything')

  button(app.els, '全部展开').props.onClick()
  app.render(host)
  assert.equal(expandedCount(app.els), 2, 'expanding everything restores the rows')
})

test('The left-menu row hands off to the docked sidebar and puts the conversation back', async () => {
  const app = boot(undefined, { effects: true })
  await app.api.apply(app.ctx)
  const calls = []
  app.scope.sidebarRight.openTab = kind => { calls.push(['openTab', kind]) }
  app.scope.layout.selectPanel = id => { calls.push(['selectPanel', id]) }

  const handoff = app.components.find(entry => entry.name === 'main')
  assert.ok(handoff, 'the menu row resolves to a main entry')
  const api = { list: async () => ({ ok: true, value: { accounts: [], discovered: [], snapshots: [], refreshMinutes: 5 } }) }
  handoff.component({ ...handoff.definition.inject(), api })

  // Two things must hold. The dock publishes its on-screen Session only when `activePanelId` is
  // null, so the column must be handed back with `null` rather than the conversation panel's id;
  // and that must happen before the tab is requested.
  assert.deepEqual(calls, [['selectPanel', null], ['openTab', 'subscription-quota']],
    'the centre column returns to the conversation first, then the dock opens the tab')
})

test('Every remote method the panel calls is actually mounted', async () => {
  // The "测试获取" button once called `api.testAccount` while the client's method list still held
  // six entries, so the proxy handed the UI `undefined` and the user met a bare TypeError. Reading
  // the call sites back keeps that mismatch impossible to ship again.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const called = new Set([
    ...[...source.matchAll(/\bapi\.([a-zA-Z][\w]*)\s*\(/g)].map(match => match[1]),
    ...[...source.matchAll(/\bmutate\(\s*'([a-zA-Z][\w]*)'/g)].map(match => match[1]),
  ])
  assert.ok(called.size >= 6, `found the call sites, got ${called.size}`)

  const app = boot()
  await app.api.apply(app.ctx)
  const mounted = new Set(app.descriptors().map(descriptor => descriptor.method ?? descriptor.name))
  for (const name of called) assert.ok(mounted.has(name), `api.${name} is mounted by the namespace`)
})

const flatText = node => (node === null || node === undefined ? ''
  : typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(flatText).join('')
      : typeof node === 'object' ? flatText(node.children) : '')


/** A dropdown's trigger, and the option rows that exist only while it is open. */
const dropdownTriggers = els => els.filter(element => element.type === 'button' && element.props['aria-haspopup'] === 'listbox')
const dropdownOptions = els => els.filter(element => element.type === 'button' && element.props.role === 'option')

/**
 * Open the merged settings menu and choose one of its rows.
 *
 * Sort order and the remaining/used reading now share one button with a two-section menu, so a test
 * that wants either of them goes through `显示与排序设置` and then the row's own label.
 */
function pickInSettings(app, host, optionLabel) {
  app.render(host)
  const trigger = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '显示与排序设置')
  if (!trigger) throw new Error('no settings button in the toolbar')
  if (trigger.props.disabled) return 'disabled'
  trigger.props.onClick()
  app.render(host)
  const option = app.els.find(element => element.type === 'button'
    && element.props.role === 'menuitemradio' && element.props['aria-label'] === optionLabel)
  if (!option) {
    const offered = app.els.filter(element => element.props.role === 'menuitemradio').map(element => element.props['aria-label'])
    throw new Error(`no row ${optionLabel} in the settings menu; offered: ${offered.join(' / ')}`)
  }
  option.props.onClick()
  app.render(host)
  return 'chosen'
}

/** Open a dropdown, click one option by its visible text, and re-render around both steps. */
function pickOption(app, host, label, optionLabel) {
  app.render(host)
  const trigger = dropdownTriggers(app.els).find(element => element.props['aria-label'] === label)
  if (!trigger) throw new Error(`no dropdown labelled ${label}`)
  if (trigger.props.disabled) return 'disabled'
  trigger.props.onClick()
  app.render(host)
  const offered = dropdownOptions(app.els)
  const option = offered.find(element => flatText(element).trim() === optionLabel)
  if (!option) throw new Error(`no option ${optionLabel} in ${label}; offered: ${offered.map(element => flatText(element).trim()).join(' / ')}`)
  option.props.onClick()
  app.render(host)
  return 'chosen'
}

/** Open a dropdown, report the option texts it offers, then close it again. */
function optionLabelsOf(app, host, label) {
  app.render(host)
  const trigger = dropdownTriggers(app.els).find(element => element.props['aria-label'] === label)
  if (!trigger || trigger.props.disabled) return []
  trigger.props.onClick()
  app.render(host)
  const labels = dropdownOptions(app.els).map(element => flatText(element).trim())
  dropdownTriggers(app.els).find(element => element.props['aria-label'] === label).props.onClick()
  app.render(host)
  return labels
}

test('A successful test fetch shows a preview and the raw remote payload', async () => {
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'a1', status: 'ok', plan: 'Pro', fetchedAt: '2026-12-04T05:00:00.000Z', pools: [] }],
  }
  const app = statefulBoot(seeded, { view: 'form' })
  await app.mount()

  const payload = {
    ok: true, plan: 'Coding Plan 专业版',
    pools: [{ id: 'p', label: 'Coding Plan', windows: [{ id: 'w', label: '5 小时', remainingPercent: 62, resetAt: '2026-12-04T10:00:00.000Z' }] }],
  }
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async () => ({}), removeAccount: async () => ({}),
    importAccount: async () => ({}), probe: async () => ({}),
    testAccount: async () => payload,
  }
  app.render(host)

  const button = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '测试获取额度')
  assert.ok(button, 'the form offers a test fetch')
  await button.props.onClick()
  app.render(host)

  const text = flatText(app.els[app.els.length - 1])
  assert.match(text, /测试成功/, 'the verdict is shown')
  assert.match(text, /预览/, 'the result is previewed as a card')
  assert.match(text, /剩余 62%/, 'the preview carries the parsed figure')
  assert.match(text, /Remote 原文/, 'the raw payload is offered alongside it')

  // The raw block is collapsed until asked for, so the panel stays readable.
  assert.doesNotMatch(text, /"remainingPercent"/, 'the payload starts collapsed')
  app.els.find(element => element.type === 'button' && element.props['aria-label'] === '展开原文').props.onClick()
  app.render(app.host)
  assert.match(flatText(app.els[app.els.length - 1]), /"remainingPercent"/, 'expanding reveals the exact payload')
})

test('Every component the panel renders is defined', () => {
  // `h(DebugPanel, …)` with no `DebugPanel` anywhere is a ReferenceError, and a ReferenceError
  // during render unmounts the whole tree — a white screen with no clue where it came from. The
  // button that reached it sat unclicked for several releases.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const used = new Set([...source.matchAll(/\bh\(([A-Z]\w*)\s*[,)]/g)].map(match => match[1]))
  const defined = new Set([
    ...[...source.matchAll(/function ([A-Z]\w*)\s*\(/g)].map(match => match[1]),
    ...[...source.matchAll(/(?:const|let|var) ([A-Z]\w*)\s*=/g)].map(match => match[1]),
  ])
  assert.ok(used.size >= 8, `found the rendered components, got ${used.size}`)
  for (const name of used) assert.ok(defined.has(name), `${name} is defined in client.js`)
})

test('The advanced section opens a debug panel instead of crashing', async () => {
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin', credentialRef: 'CODING_PLAN_QUOTA_A1' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'a1', status: 'ok', plan: 'Pro', fetchedAt: '2026-12-04T05:00:00.000Z', pools: [] }],
  }
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async () => ({}), removeAccount: async () => ({}),
    importAccount: async () => ({}), probe: async () => ({}), testAccount: async () => ({}),
  }
  const app = statefulBoot(seeded, { view: 'form', editing: seeded.accounts[0] })
  await app.mount()
  app.render(host)
  assert.doesNotMatch(flatText(app.els[app.els.length - 1]), /调试信息/, 'the panel starts closed')

  const toggle = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '查看调试信息')
  assert.ok(toggle, 'the advanced section offers a debug toggle')
  toggle.props.onClick()
  app.render(host)

  const text = flatText(app.els[app.els.length - 1])
  assert.match(text, /调试信息/, 'the debug panel opens')
  assert.match(text, /CODING_PLAN_QUOTA_A1/, 'it shows the credential reference')
  assert.doesNotMatch(text, /sk-|AKID|SECRET/, 'it never shows a secret')

  app.els.find(element => element.type === 'button' && element.props['aria-label'] === '关闭调试信息').props.onClick()
  app.render(host)
  assert.doesNotMatch(flatText(app.els[app.els.length - 1]), /调试信息/, 'and closes again')
})

test('A transport 404 names the host restart instead of suggesting a retry', async () => {
  // The gateway answers only endpoints the typert registry holds, and the typert loader caches a
  // package's imported manifest until the host restarts. After the plugin gained `testAccount`,
  // the still-running host kept the six-method manifest, so the call answered HTTP 404 — and the
  // panel told the user to refresh, which can never help. The hint must name the real remedy.
  const seeded = {
    accounts: [{ id: 'a1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async () => ({}), removeAccount: async () => ({}), importAccount: async () => ({}), probe: async () => ({}),
    testAccount: async () => { throw new Error('client api: codingPlanQuota/testAccount failed: transport failure for /api/codingPlanQuota/testAccount: HTTP 404') },
  }
  const app = statefulBoot(seeded, { view: 'form', editing: seeded.accounts[0] })
  await app.mount()
  app.render(host)
  await app.els.find(element => element.type === 'button' && element.props['aria-label'] === '测试获取额度').props.onClick()
  app.render(host)

  const text = flatText(app.els[app.els.length - 1])
  assert.match(text, /测试失败/, 'the verdict is shown')
  assert.match(text, /HTTP 404/, 'the original error text is kept for the record')
  assert.match(text, /重启 DSH/, 'the hint names the actual remedy')
  assert.doesNotMatch(text, /点刷新重试/, 'the misleading retry advice is gone for this case')
  assert.doesNotMatch(text, /systemctl/, 'the advice stays platform-neutral: say restart, not how')
})

/**
 * Walk a function body and report hook-rule violations that only bite on a later render: a hook
 * reached conditionally (a `return` ahead of it at the body's own level) or from a nested scope.
 * Strings and comments are skipped — an "early return" in a comment is not a return.
 */
function hookProblems(name, body) {
  const problems = []
  const tokens = []
  let depth = 0
  for (let i = 0; i < body.length;) {
    const rest = body.slice(i)
    const two = body.slice(i, i + 2)
    if (two === '//') { i = body.indexOf('\n', i); if (i < 0) break; continue }
    if (two === '/*') { i = body.indexOf('*/', i + 2); if (i < 0) break; i += 2; continue }
    const quote = body[i]
    if (quote === "'" || quote === '"' || quote === '`') {
      i += 1
      while (i < body.length && body[i] !== quote) { if (body[i] === '\\') i += 1; i += 1 }
      i += 1; continue
    }
    if (body[i] === '{') depth += 1
    else if (body[i] === '}') depth -= 1
    else if (/^return\b/.test(rest)) tokens.push({ kind: 'return', at: i, depth })
    else { const hook = rest.match(/^(useState|useEffect|useRef)\b/); if (hook) tokens.push({ kind: 'hook', name: hook[1], at: i, depth }) }
    i += 1
  }
  const hooks = tokens.filter(token => token.kind === 'hook')
  if (hooks.length === 0) return problems
  const lastHook = hooks[hooks.length - 1]
  for (const token of tokens) {
    if (token.kind === 'hook' && token.depth !== 0) problems.push(`${name}: ${token.name} is called from a nested scope`)
    if (token.kind === 'return' && token.depth === 0 && token.at < lastHook.at) problems.push(`${name}: a return precedes ${lastHook.name}`)
  }
  return problems
}

test('No component calls a hook conditionally or from a nested scope', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const problems = []
  const hooked = []
  for (const match of source.matchAll(/^ {4}function ([A-Za-z]\w*)\s*\([^)]*\)\s*\{/gm)) {
    let index = match.index + match[0].length
    const start = index
    let depth = 1
    while (depth && index < source.length) {
      const char = source[index]
      if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      index += 1
    }
    const body = source.slice(start, index - 1)
    if (!/\b(useState|useEffect|useRef)\s*\(/.test(body)) continue
    hooked.push(match[1])
    problems.push(...hookProblems(match[1], body))
    // Rendering a component means `h(Name, …)`; calling `Name(…)` inlines its hooks into the caller.
    for (const call of source.matchAll(new RegExp(`(?<![\\w.])${match[1]}\\s*\\(\\s*\\{`, 'g'))) {
      if (!/function\s+$/.test(source.slice(Math.max(0, call.index - 9), call.index))) {
        problems.push(`${match[1]}: called directly instead of rendered through h()`)
      }
    }
  }
  assert.ok(hooked.length >= 5, `found the hook-using components, got ${hooked.length}`)
  assert.deepEqual(problems, [])
})

test('Walking every reachable panel state never throws', async () => {
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: '智谱', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_K', credentialSource: 'plugin' },
      { id: 'm', provider: 'minimax', title: 'MiniMax', enabled: false, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_M', credentialSource: 'plugin' },
      { id: 'v', provider: 'volcano', title: '火山', enabled: true, options: { product: 'coding-plan', auth: 'aksk' }, credentialRef: 'CODING_PLAN_QUOTA_V', credentialSource: 'plugin' },
    ],
    discovered: [{ id: 'dsh-glm', route: 'glm-route', provider: 'glm', region: 'cn', title: 'DSH GLM', credentialRef: 'GLM_API_KEY', configured: true, masked: 'sk-…', imported: false }],
    refreshMinutes: 5,
    snapshots: [
      { accountId: 'g', status: 'ok', plan: 'Pro', fetchedAt: '2026-12-04T05:00:00.000Z', pools: [{ id: 'p', label: 'Coding Plan', windows: [
        { id: 'w1', label: '5 小时', remainingPercent: 62, used: 38, total: 100, resetAt: '2026-12-04T10:00:00.000Z' },
        { id: 'w2', label: '每周', resetAt: '2026-12-06T00:00:00.000Z' }] }] },
      { accountId: 'k', status: 'error', fetchedAt: '2026-12-04T05:00:00.000Z', pools: [], error: { code: 'unauthorized', message: 'Key 无效' } },
      { accountId: 'm', status: 'idle', pools: [] },
      { accountId: 'v', status: 'ok', plan: 'Coding Plan', fetchedAt: '2026-12-04T05:00:00.000Z', pools: [{ id: 'p', label: 'Coding Plan', windows: [
        { id: 'w', label: '每周', remainingPercent: 24, resetAt: '2026-12-06T00:00:00.000Z' }] }] },
    ],
  }
  let testAnswer = async () => ({ ok: true, plan: 'Pro', pools: [], raw: { ok: true } })
  const host = {
    list: async () => seeded,
    refresh: async () => ({ snapshots: [] }),
    probe: async () => ({ kimi: { configured: true }, volcano: { configured: false, hint: '未安装 arkcli' } }),
    testAccount: (...args) => testAnswer(...args),
    saveAccount: async request => (request.account.title.trim() ? { ok: true, id: request.account.id || 'new' } : { ok: false, message: '账号名称不能为空。' }),
    removeAccount: async () => ({ ok: true }), importAccount: async () => ({ ok: true }),
  }
  const app = statefulBoot(seeded, { confirm: () => true })
  await app.mount()
  const root = () => app.els[app.els.length - 1]
  const render = () => { app.render(host); return root() }
  const byLabel = label => app.els.find(e => e.type === 'button' && e.props['aria-label'] === label)
  const selects = () => app.els.filter(e => e.type === 'select')
  // Options may be passed to h() as one array (valid React children); flatten one level to read them.
  const optionsOf = select => (select.children || []).flat().filter(o => o?.type === 'option')
  const optionTexts = select => optionsOf(select).map(o => flatText(o))
  const failures = [], steps = []
  const step = async (name, run) => {
    try { await run(); render(); steps.push(name) } catch (error) { failures.push(`${name}: ${error?.stack || error}`) }
  }
  const click = async label => { const b = byLabel(label); if (!b) throw new Error(`no button ${label}`); if (b.props.disabled) return 'disabled'; await b.props.onClick(); }

  render()
  // A. Accounts view
  for (const pill of ['智谱 GLM 1', 'Kimi Code 1', 'MiniMax 1', '火山方舟 1', '全部 4']) await step(`pill ${pill}`, () => click(pill))
  for (const mode of ['剩余最少优先', '剩余最多优先', '按名称', '默认顺序']) {
    await step(`sort ${mode}`, () => { pickInSettings(app, host, mode) })
  }
  for (const label of ['全部折叠', '全部展开', '折叠Kimi', '展开Kimi']) await step(label, () => click(label))
  await step('refresh 智谱', () => click('刷新智谱'))
  await step('refresh all', () => click('刷新全部'))
  await step('import DSH GLM', () => click('导入DSH GLM'))

  // B. Edit each existing account: debug panel, every test outcome, raw expand/collapse, cancel
  for (const title of ['智谱', 'Kimi', 'MiniMax', '火山']) {
    await step(`edit ${title}`, () => click(`编辑${title}`))
    for (const label of ['查看调试信息', '复制调试信息', '关闭调试信息']) await step(`${title} ${label}`, () => click(label))
    const outcomes = [
      ['ok+pools', async () => ({ ok: true, plan: 'Pro', pools: [{ id: 'p', label: 'Coding Plan', windows: [{ id: 'w', label: '5 小时', remainingPercent: 62, resetAt: '2026-12-04T10:00:00.000Z' }] }] })],
      ['ok empty', async () => ({ ok: true, pools: [] })],
      ['host error', async () => ({ ok: false, error: { code: 'unauthorized', message: 'Key 无效' } })],
      ['404', async () => { throw new Error('client api: codingPlanQuota/testAccount failed: transport failure for /api/codingPlanQuota/testAccount: HTTP 404') }],
      ['plain throw', async () => { throw new Error('boom') }],
      ['undefined', async () => undefined],
    ]
    for (const [name, answer] of outcomes) {
      testAnswer = answer
      await step(`${title} test ${name}`, () => click('测试获取额度'))
      if (/测试成功|测试失败/.test(flatText(root()))) {
        // The raw block only exists when the host answered something; a bare `undefined` has none.
        if (byLabel('展开原文')) {
          await step(`${title} raw expand`, () => click('展开原文'))
          await step(`${title} raw collapse`, () => click('收起原文'))
        }
        await step(`${title} close test`, () => click('关闭测试结果'))
      }
    }
    await step(`cancel ${title}`, () => click('取消'))
  }

  // C. Add-new form: every provider, volcano product/auth, region, probe, save failure then success
  await step('add', () => click('添加订阅'))
  // The header's sort select is still mounted in form view, so find the provider select by its options.
  const providerLabel = { kimi: 'Kimi Code', minimax: 'MiniMax', volcano: '火山方舟', glm: '智谱 GLM' }
  for (const provider of ['kimi', 'minimax', 'volcano', 'glm']) {
    await step(`provider ${provider}`, () => { pickOption(app, host, '供应商', providerLabel[provider]) })
    for (const field of ['区域', '认证方式', '套餐类型']) {
      const offered = optionLabelsOf(app, host, field)
      for (const optionLabel of offered) {
        await step(`${provider} ${field} → ${optionLabel}`, () => { pickOption(app, host, field, optionLabel) })
      }
    }
    if (provider === 'kimi' || provider === 'volcano') await step(`probe ${provider}`, () => click('检测本机登录态'))
  }
  const submit = () => app.els.find(e => e.type === 'form').props.onSubmit({ preventDefault() {} })
  await step('save without title', submit)
  await step('save with title', async () => {
    const title = app.els.find(e => e.type === 'input' && e.props.type !== 'password' && e.props.value === '')
    await title.props.onChange({ target: { value: '新账号' } })
    await submit()
  })
  if (byLabel('取消')) await step('cancel new', () => click('取消'))

  // D. Delete
  await step('edit 火山 for delete', () => click('编辑火山'))
  await step('delete 火山', () => click('删除订阅'))

  assert.deepEqual(failures, [], 'no step may throw')
  assert.ok(steps.length >= 90, `the walk is thorough, got ${steps.length} steps`)
})

test('The fetch time and refresh share the card-head row with fold and edit', async () => {
  // The card used to spend a whole row on `用量  <time>  <refresh>`. The heading said nothing the
  // figures below do not, and the row cost every card a line of a narrow dock, so both controls moved
  // up beside fold/edit and the heading went away.
  const seeded = {
    accounts: [{ id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'g', status: 'ok', plan: 'Pro', fetchedAt: '2026-12-04T10:08:51.000Z', pools: [] }],
  }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }) }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)

  // Map every element to its parent; text nodes are plain strings inside `children`.
  const parentOf = new Map()
  const visit = (node, parent) => {
    if (Array.isArray(node)) { for (const item of node) visit(item, parent); return }
    if (!node || typeof node !== 'object') return
    parentOf.set(node, parent)
    visit(node.children, node)
  }
  for (const element of app.els) visit(element, null)

  const isTime = element => (element.children || []).some(child => typeof child === 'string' && /^\d{4}\/\d{2}\/\d{2}/.test(child))
  const time = app.els.find(isTime)
  const refresh = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '刷新GLM')
  const fold = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '折叠GLM')
  const edit = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '编辑GLM')
  assert.ok(time, 'the expanded card shows its fetch time')
   assert.ok(refresh, 'the expanded card shows its refresh button')
  assert.ok(fold && edit, 'and the fold/edit controls are still there')

  // One row holds all four, in visual order: time, refresh, fold, edit.
  const row = parentOf.get(refresh)
  assert.equal(parentOf.get(time), row, 'the time sits in the same row as the refresh button')
  assert.equal(parentOf.get(fold), row, 'fold too')
  assert.equal(parentOf.get(edit), row, 'and edit')
  // `S.inline` wraps; this row must not, or the trailing buttons fall to a second line.
  assert.equal(row.props.style.flexWrap, 'nowrap', 'the row never wraps')
  const order = (row.children || []).filter(child => child && typeof child === 'object')
    .map(child => child.props['aria-label'] || 'time')
  // Fold sits last so its chevron lands in the same place on every card in the column.
  assert.deepEqual(order, ['time', '刷新GLM', '编辑GLM', '折叠GLM'], 'in that visual order')

  // The timestamp is the part that yields when the row is tight, so the buttons never leave the card.
  // It absorbs the row's free space and gives it back under pressure, which is what keeps the
  // four controls on one line.
  assert.equal(time.props.style.flex, '1 1 auto', 'the time absorbs slack and shrinks under pressure')
  assert.equal(time.props.style.textOverflow, 'ellipsis', 'and ellipsises')
})

test('A refused save names the host restart when the gateway rejects the request shape', async () => {
  // The gateway validates `request` against the wire schema it cached at start; a field the form
  // added later is refused with "failed boundary validation". The form must say what to do about it.
  const seeded = {
    accounts: [{ id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin', refreshMinutes: 5 }],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async () => { throw new Error('typert gateway: codingPlanQuota/saveAccount: wire field "request" failed boundary validation') },
    removeAccount: async () => ({}), importAccount: async () => ({}), probe: async () => ({}), testAccount: async () => ({}),
  }
  const app = statefulBoot(seeded, { view: 'form', editing: seeded.accounts[0] })
  await app.mount()
  app.render(host)
  await app.els.find(element => element.type === 'form').props.onSubmit({ preventDefault() {} })
  app.render(host)
  const text = flatText(app.els[app.els.length - 1])
  assert.match(text, /操作未完成：.*failed boundary validation/, 'the original error is kept')
  assert.match(text, /重启 DSH/, 'and the remedy names the restart')
  assert.doesNotMatch(text, /systemctl/, 'the advice stays platform-neutral: say restart, not how')
})

test('The refresh interval reaches the wire as an integer in range even when the field never blurs', async () => {
  // The input keeps the typed text until blur; a submit from the Enter key never blurs it, so the
  // gateway used to receive "10" or "" and refuse the whole save as "failed boundary validation".
  const seeded = {
    accounts: [{ id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin', refreshMinutes: 5 }],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const sent = []
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    // Refused so the form stays open between submits; the request is what matters here.
    saveAccount: async request => { sent.push(request); return { ok: false, message: 'kept open for the test' } },
    removeAccount: async () => ({}), importAccount: async () => ({}), probe: async () => ({}), testAccount: async () => ({}),
  }
  const app = statefulBoot(seeded, { view: 'form', editing: seeded.accounts[0] })
  await app.mount()
  app.render(host)
  const submit = () => app.els.find(element => element.type === 'form').props.onSubmit({ preventDefault() {} })
  // A change re-renders in React; the harness needs the render spelled out so onSubmit sees the state.
  const type = value => { app.els.find(element => element.type === 'input' && element.props.type === 'number').props.onChange({ target: { value } }); app.render(host) }

  await submit(); app.render(host)
  type('10'); await submit(); app.render(host)
  type(''); await submit(); app.render(host)
  type('0'); await submit(); app.render(host)
  type('2000'); await submit(); app.render(host)
  type('2.6'); await submit()
  assert.deepEqual(sent.map(request => request.account.refreshMinutes), [5, 10, 5, 5, 1440, 3],
    'every submit carries an integer in 1..1440, whatever the field held')
})

test('The form never sends an undefined property, which the gateway rejects outright', async () => {
  // `assertJsonValue` in dsh-api-gateway refuses `undefined` ("undefined is not JSON-safe") while a
  // JSON round trip would have silently dropped the key. The form emitted `credentialRef: undefined`
  // for plugin-owned accounts, so every such save was refused as "failed boundary validation" with
  // no field name in the message. Reproduce the gateway's check here, not a JSON round trip.
  const jsonProblems = (value, path, problems, ancestors = new Set()) => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return problems
    if (typeof value === 'number') { if (!Number.isFinite(value)) problems.push(`${path}: non-finite`); return problems }
    if (typeof value !== 'object') { problems.push(`${path}: ${typeof value} is not JSON-safe`); return problems }
    if (ancestors.has(value)) { problems.push(`${path}: cyclic`); return problems }
    ancestors.add(value)
    if (Object.getOwnPropertySymbols(value).length) problems.push(`${path}: symbol property`)
    if (!Array.isArray(value)) {
      // Realm-agnostic plain-object check: an object created in another realm has that realm's
      // Object.prototype, so comparing against this realm's would flag every vm-sandbox object.
      const proto = Object.getPrototypeOf(value)
      if (proto !== null && Object.getPrototypeOf(proto) !== null) problems.push(`${path}: non-plain object`)
    }
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) { problems.push(`${path}.${String(key)}: non-data property`); continue }
      jsonProblems(descriptor.value, `${path}.${String(key)}`, problems, ancestors)
    }
    ancestors.delete(value)
    return problems
    }
  const strictCodec = method => TYPERT.invocations
    .find(descriptor => descriptor.method === method).parameters.find(parameter => parameter.name === 'request').strictCodec.create()

  const seeded = {
    accounts: [
      // A plugin-owned credential: the form's `credentialRef` expression yields undefined for it.
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin', refreshMinutes: 5 },
      // A DSH-owned credential reference: this one must survive.
      { id: 'd', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'KIMI_API_KEY', credentialSource: 'dsh', refreshMinutes: 5 },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const sent = []
  const host = {
    list: async () => seeded, refresh: async () => ({ snapshots: [] }),
    saveAccount: async request => { sent.push(request); return { ok: false, message: 'kept open' } },
    removeAccount: async () => ({}), importAccount: async () => ({}), probe: async () => ({}),
    testAccount: async request => { sent.push(request); return { ok: false, message: 'kept open' } },
  }
  for (const editing of [seeded.accounts[0], seeded.accounts[1], undefined]) {
    const app = statefulBoot(seeded, { view: 'form', editing })
    await app.mount()
    app.render(host)
    // A new account has an empty title, which the schema rejects on purpose; give it a name so the
    // payload under test is one the host would otherwise accept.
    if (!editing) {
      // The title field is a plain input (no `type` attribute) that starts empty.
      const titleInput = app.els.find(element => element.type === 'input' && element.props.type === undefined && element.props.value === '')
      titleInput.props.onChange({ target: { value: '新账号' } })
      app.render(host)
    }
    const submit = () => app.els.find(element => element.type === 'form').props.onSubmit({ preventDefault() {} })
    await submit()
    app.render(host)
    // The test fetch posts the same shape from the form.
    const testButton = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '测试获取额度')
    if (testButton) { await testButton.props.onClick(); app.render(host) }
  }

  assert.ok(sent.length >= 3, `the form sent its requests, got ${sent.length}`)
  for (const request of sent) {
    assert.deepEqual(jsonProblems(request, 'request', []), [], 'the request is JSON-safe, undefined included')
    for (const method of ['saveAccount', 'testAccount']) {
      assert.doesNotThrow(() => strictCodec(method).parse(request), `the ${method} wire schema accepts the request`)
    }
  }
  // A DSH reference must not be scrubbed away with the undefined ones.
  const dshSave = sent.find(request => request.account?.id === 'd')
  assert.equal(dshSave.account.credentialRef, 'KIMI_API_KEY', 'a DSH credential reference still reaches the host')
})

test('The header hides the build number and hover reads as a shadow rather than an outline', async () => {
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_K', credentialSource: 'plugin' },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }) }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)
  const root = app.els[app.els.length - 1]
  const text = flatText(root)

  // 1) The header no longer spends space on the build tag.
  assert.doesNotMatch(text, /v0\.1/, 'the header omits the build number')

  // 2) A button's hover must not repaint its border: it deepens the bottom shadow instead.
  const refresh = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '刷新GLM')
  const before = refresh.props.style.borderColor
  refresh.props.onMouseEnter({ currentTarget: { style: { ...refresh.props.style } } })
  const entered = { ...refresh.props.style }
  entered.boxShadow = undefined
  // Re-read the component's own handler through a fresh element, because the handler mutates in place.
  const target = { style: { borderColor: before, background: refresh.props.style.background } }
  refresh.props.onMouseEnter({ currentTarget: target })
  assert.equal(target.style.borderColor, before, 'hover leaves the border colour alone')
  // The host's own button reacts with its interactive fill, not with a shadow or an outline.
  assert.notEqual(target.style.background, refresh.props.style.background, 'hover applies the interactive fill')
  refresh.props.onMouseLeave({ currentTarget: target })
  assert.equal(target.style.background, refresh.props.style.background, 'leaving restores the resting fill')

  // 3) An inactive provider tab reacts to the pointer too; the active one keeps its solid ink.
  const allPill = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '全部 2')
  const providerPill = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '智谱 GLM 1')
  assert.ok(providerPill, 'the provider tab is rendered')
  assert.equal(providerPill.props.style.background, 'transparent', 'an inactive tab starts on the track')
  const hovered = { style: { background: 'transparent', color: 'x', boxShadow: 'none' } }
  providerPill.props.onMouseEnter({ currentTarget: hovered })
  assert.notEqual(hovered.style.background, 'transparent', 'an inactive tab takes a fill on hover')
  assert.equal(hovered.style.boxShadow, 'none', 'but it stays flat: only the selection is raised')
  providerPill.props.onMouseLeave({ currentTarget: hovered })
  assert.equal(hovered.style.background, 'transparent', 'leaving clears the hover fill')

  // The active tab is solid ink and must not react, or it would look like it lost its selection.
  const inkStyle = allPill.props.style.background
  const activeHover = { style: { background: inkStyle, color: 'x', boxShadow: 'none' } }
  allPill.props.onMouseEnter({ currentTarget: activeHover })
  assert.equal(activeHover.style.background, inkStyle, 'the active tab stays solid ink on hover')
  void entered
})

test('The form uses the plugin\'s own dropdowns, so no native control can repaint the frame', async () => {
  // A native select repainted itself while focused and, with `appearance: none`, dropped its stroke —
  // the reported "the border disappears when I click it". DSH ships no Select primitive either; its own
  // dropdowns are Menu popups. So the fields are now a button plus our own list.
  const account = { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' }
  const seeded = { accounts: [account], discovered: [], refreshMinutes: 5, snapshots: [] }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }), probe: async () => ({}) }
  const app = statefulBoot(seeded, { view: 'form', editing: account })
  await app.mount()
  app.render(host)

  assert.equal(app.els.filter(element => element.type === 'select').length, 0, 'no native select is left in the form')
  const triggers = dropdownTriggers(app.els)
  assert.ok(triggers.length >= 2, 'each field has a dropdown trigger')

  const provider = triggers.find(element => element.props['aria-label'] === '供应商')
  const region = triggers.find(element => element.props['aria-label'] === '区域')
  assert.equal(provider.props.disabled, true, 'the provider is locked while editing')
  assert.equal(provider.props.style.border, region.props.style.border, 'locked and open triggers share one outline')
  assert.notEqual(provider.props.style.background, region.props.style.background, 'the lock shows in the fill alone')
  assert.equal(provider.props.style.opacity, undefined, 'and the locked field is not washed out')

  // Opening renders our own list, with the host's compactList metrics.
  region.props.onClick()
  app.render(host)
  const list = app.els.find(element => element.props.role === 'listbox')
  assert.ok(list, 'opening renders a listbox')
  assert.equal(list.props.style.borderRadius, 12, 'the list takes the compact card radius')
  assert.equal(list.props.style.padding, 4, 'and the compact 4px pad')
  assert.match(String(list.props.style.boxShadow), /elevation-prominent/, 'raised by the prominent elevation token')
  const rows = dropdownOptions(app.els)
  assert.ok(rows.length >= 2, 'the list holds the options')
  assert.equal(rows[0].props.style.minHeight, 24, 'rows are 24px tall')
  assert.equal(rows[0].props.style.borderRadius, 8, 'on the small radius')
  assert.equal(rows[0].props.style.fontSize, 11, 'in the compact 11px text')

  // Choosing closes the list and the trigger shows the choice.
  rows[0].props.onClick()
  app.render(host)
  assert.equal(app.els.filter(element => element.props.role === 'listbox').length, 0, 'choosing closes the list')
  const regionAfter = dropdownTriggers(app.els).find(element => element.props['aria-label'] === '区域')
  assert.match(flatText(regionAfter), /国内/, 'and the trigger shows the chosen option')
})

test('Filter segments carry no status dot; the card header keeps the only one', async () => {
  // The tab used to repeat the card header's tone as a 6px square. It read green whenever any
  // account of that provider had been fetched, so it almost never changed, and on the selected
  // segment it took the inverted text colour — invisible on the light pill.
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_K', credentialSource: 'plugin' },
    ],
    discovered: [], refreshMinutes: 5,
    snapshots: [{ accountId: 'g', status: 'ok', plan: 'Pro', fetchedAt: '2026-12-05T03:00:00.000Z', pools: [] }],
  }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }) }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)

  const pillLabels = ['全部 2', '智谱 GLM 1', 'Kimi Code 1']
  for (const label of pillLabels) {
    const pill = app.els.find(element => element.type === 'button' && element.props['aria-label'] === label)
    assert.ok(pill, `${label} is rendered`)
    // The label lives in one span; the removed dot would have been a second, sized 6×6 with a fill.
    const objectChildren = (pill.children || []).flat().filter(child => child && typeof child === 'object')
    assert.equal(objectChildren.length, 1, `${label} holds only its label`)
    assert.equal(objectChildren[0].props.style, undefined, `${label} draws no decorated glyph`)
    assert.deepEqual(objectChildren[0].children, [label], `${label} renders its text alone`)
  }

  // The card header still reports the state, so nothing was lost by removing the copies. Its dot
  // style had been referenced as `S.dot` without ever being defined, so it rendered as a bare
  // background with no size — the only visible dot was the redundant one on the tabs.
  const headerDots = app.els.filter(element => element.type === 'span'
    && typeof element.props.style?.background === 'string'
    && element.props.style.width === 7 && element.props.style.height === 7 && element.props.style.borderRadius === 999)
  assert.ok(headerDots.length >= 2, 'each card header keeps a sized status dot')
  for (const dot of headerDots) assert.equal(typeof dot.props.style.background, 'string', 'and it carries a tone colour')
})

test('The header toolbar stays on one line and its controls shrink instead of wrapping', async () => {
  // With the caption removed the toolbar became the header's only content, and `flexWrap: wrap`
  // pushed it onto a second row the moment the dock narrowed. The toolbar must stay on one line:
  // nowrap, right-aligned, and every control able to shrink.
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_K', credentialSource: 'plugin' },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }) }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)

  const header = app.els.find(element => element.type === 'header')
  assert.ok(header, 'the header is rendered')
  // The header now holds two groups: the filter strip and the toolbar. Find the toolbar by its sort
  // control rather than by position.
  const groups = header.children.flat().filter(child => child && typeof child === 'object')
  // The settings control is a popup: its trigger sits below the toolbar group, so search the rendered
  // elements by accessible name rather than by immediate children.
  const settingsTriggers = app.els.filter(element => element.type === 'button' && element.props['aria-label'] === '显示与排序设置')
  assert.equal(settingsTriggers.length, 1, 'exactly one settings control is rendered')
  const toolbar = groups.find(group => group.children?.flat().some(child => child && typeof child === 'object'
    && (child === settingsTriggers[0] || (child.children || []).flat().includes(settingsTriggers[0]))))
  assert.ok(toolbar, 'the toolbar is in the header')
  assert.equal(groups.length, 2, 'the header holds the filter strip and the toolbar, nothing else')
  assert.equal(toolbar.props.style.flexWrap, 'nowrap', 'the toolbar never wraps to a second row')
  assert.equal(toolbar.props.style.justifyContent, 'flex-end', 'and it stays right-aligned')
  const settingsTrigger = settingsTriggers[0]
  assert.ok(settingsTrigger, 'the settings control is in the toolbar')
  // Icon-only: the same 26px square as the icon buttons beside it, and no visible caption.
  assert.equal(settingsTrigger.props.style.width, 26, 'the settings trigger is a 26px square')
  assert.equal(settingsTrigger.props.style.minHeight, 26, 'and matches the icon buttons beside it')
  assert.equal(settingsTrigger.props.style.justifyContent, 'center', 'with the glyph centred')
  const settingsCaption = (settingsTrigger.children || []).flat().find(child => child && typeof child === 'object' && child.props?.style?.textOverflow === 'ellipsis')
  assert.equal(settingsCaption, undefined, 'and no text caption, so the row stays compact')
  // With an icon-only trigger the tooltip is the only place that states the current values.
  assert.match(String(settingsTrigger.props.title), /显示剩余量/, 'the tooltip names the active reading')
  assert.match(String(settingsTrigger.props.title), /默认顺序/, 'and the active order')

  // Every icon button in the toolbar is the compact size, so the row fits without wrapping. The sort
  // trigger is a dropdown, not an action button, so it is excluded here.
  for (const button of toolbar.children.flat().filter(child => child && child.type === 'button' && child.props['aria-haspopup'] !== 'listbox')) {
    assert.equal(button.props.style.height, 26, `${button.props['aria-label']} is compact`)
  }
})

test('The panel uses the dock font scale, not the global page scale', () => {
  // The global Input/Button primitives are sized for the main column (14px text, radius-md, 36px
  // tall). This panel lives in the right dock, where DSH defines `--dsh-content-font-size-secondary`
  // (13px) and where the terminal panel runs 13px and dsh-context runs 11px. Copying the global
  // scale made the whole panel read one size too large.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const lineOf = name => {
    const line = source.split('\n').find(row => row.trimStart().startsWith(`${name}: {`))
    assert.ok(line, `${name} is declared`)
    const size = line.match(/fontSize: ([0-9.]+)/)
    assert.ok(size, `${name} declares a font size on its own line`)
    return Number(size[1])
  }
  // Body text and form controls sit at 12px; in-card type tops out at 13.
  assert.equal(lineOf('input'), 12, 'form controls take the dock scale')
  assert.equal(lineOf('dropdownTrigger'), 12, 'so do the dropdown triggers')
  assert.equal(lineOf('dropdownItem'), 11, 'and the option rows take the compact 11px')
  assert.equal(lineOf('name'), 13, 'a card title tops out at 13px')
  assert.equal(lineOf('title'), 13, 'and the header title matches it')

  // Nothing may reach the global 14px except the empty-state heading.
  const everySize = [...source.matchAll(/fontSize: ([0-9.]+)/g)].map(match => Number(match[1]))
  const oversized = everySize.filter(size => size > 13)
  assert.ok(oversized.length <= 1, `at most the empty-state heading may exceed 13px, got ${oversized.length}`)
})

test('The filter strip shares the header row and scrolls sideways when it overflows', async () => {
  // The segments used to sit on a row of their own below the toolbar. They now live in the header
  // beside the sort control, and overflow is handled by scrolling between two arrow buttons rather
  // than by wrapping onto a second row.
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_K', credentialSource: 'plugin' },
      { id: 'm', provider: 'minimax', title: 'MiniMax', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_M', credentialSource: 'plugin' },
      { id: 'v', provider: 'volcano', title: '火山', enabled: true, options: { product: 'coding-plan', auth: 'aksk' }, credentialRef: 'CODING_PLAN_QUOTA_V', credentialSource: 'plugin' },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }) }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)

  const header = app.els.find(element => element.type === 'header')
  assert.equal(header.props.style.flexWrap, 'nowrap', 'the header is one row')

  // The segments are inside the header, on the same row as the sort control.
  const headerLabels = app.els
    .filter(element => element.type === 'button' && element.props['aria-label']?.endsWith(' 1') || element.props?.['aria-label'] === '全部 4')
    .map(element => element.props['aria-label'])
  assert.ok(headerLabels.includes('全部 4'), 'the all-accounts segment is rendered')
  const scroller = app.els.find(element => element.props?.ref !== undefined && element.props?.style?.overflowX === 'hidden')
  assert.ok(scroller, 'the segment strip has a horizontal scroller')
  assert.equal(scroller.props.style.overflowY, 'hidden', 'and it never scrolls vertically')
  assert.equal(typeof scroller.props.onScroll, 'function', 'scrolling re-measures which arrows are needed')
  assert.doesNotThrow(() => scroller.props.onScroll(), 'measuring without a real DOM is a no-op, not a crash')

  // Segments keep their width and never wrap: they overflow and scroll instead.
  const strip = scroller.children.flat().find(child => child && typeof child === 'object')
  assert.equal(strip.props.style.flexWrap, 'nowrap', 'the strip does not wrap')
  assert.equal(strip.props.style.flex, '0 0 auto', 'the strip keeps its natural width')
  for (const segment of strip.children.flat().filter(child => child && child.type === 'button')) {
    assert.equal(segment.props.style.flex, '0 0 auto', `${segment.props['aria-label']} is not squeezed`)
  }

  // With nothing to scroll the arrows stay out of the way.
  assert.equal(app.els.filter(element => element.type === 'button' && /滚动订阅筛选/.test(element.props['aria-label'] ?? '')).length, 0,
    'no scroll arrows when the strip fits')

  // The arrows exist for the overflowing case, each side labelled for assistive tech.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /label: '向左滚动订阅筛选'/, 'a left arrow is wired')
  assert.match(source, /label: '向右滚动订阅筛选'/, 'a right arrow is wired')
  assert.match(source, /scrollBy\(\{ left: step/, 'the arrows scroll the strip')
  // The step adapts to the visible width instead of jumping a fixed distance: a fixed 160px step
  // skipped several segments once the dock was collapsed narrow.
  assert.match(source, /Math\.max\(72, Math\.min\(260, Math\.round\(element\.clientWidth \* 0\.7\)\)\)/, 'the step follows the strip width')
  // The arrows take their own space in the row. Overlaying them (an earlier attempt) left the right
  // arrow sitting under the toolbar once the strip was squeezed at a collapsed width.
  assert.doesNotMatch(source, /position: 'absolute', right: 0/, 'the right arrow is not overlaid')
  assert.doesNotMatch(source, /position: 'absolute', left: 0/, 'the left arrow is not overlaid')
  assert.match(source, /scrollArrow: \{ display: 'flex', alignItems: 'center', flex: '0 0 auto' \}/, 'the arrows are in-flow and never shrink')
})

test('The form offers OpenCode Go without a region field and asks for its key', async () => {
  const app = statefulBoot(undefined, { view: 'form' })
  await app.mount()
  const host = {
    list: async () => ({ accounts: [], discovered: [], refreshMinutes: 5, snapshots: [] }),
    refresh: async () => ({ snapshots: [] }),
    probe: async () => ({ kimi: {}, volcano: {} }),
    saveAccount: async () => ({ ok: true }), removeAccount: async () => ({ ok: true }),
    importAccount: async () => ({ ok: true }), testAccount: async () => ({ ok: true }),
  }
  app.render(host)
  // A new account starts on GLM, which does show a region.
  assert.ok(dropdownTriggers(app.els).some(element => element.props['aria-label'] === '区域'), 'GLM offers a region')

  const offered = optionLabelsOf(app, host, '供应商')
  assert.ok(offered.includes('OpenCode Go'), 'the provider list offers OpenCode Go')

  pickOption(app, host, '供应商', 'OpenCode Go')
  assert.equal(dropdownTriggers(app.els).some(element => element.props['aria-label'] === '区域'), false,
    'OpenCode has one global endpoint, so no region field is shown')

  // It is key-only: the test button stays disabled until a key is typed.
  const testButton = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '测试获取额度')
  assert.equal(testButton.props.disabled, true, 'testing needs a key')
  const keyInput = app.els.find(element => element.type === 'input' && element.props.type === 'password')
  assert.ok(keyInput, 'a key field is offered')
  assert.equal(keyInput.props.required, true, 'and it is required for a new account')
  keyInput.props.onChange({ target: { value: 'oc-key' } })
  app.render(host)
  const enabled = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '测试获取额度')
  assert.equal(enabled.props.disabled, false, 'typing a key enables the test')

  // The saved payload carries no region for OpenCode.
  const submitted = []
  host.saveAccount = async request => { submitted.push(request); return { ok: false, message: 'kept open' } }
  await app.els.find(element => element.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(submitted.length, 1, 'the form submitted once')
  assert.equal(submitted[0].account.provider, 'opencode')
  // Compared by keys: the payload is built inside the vm sandbox, so its objects carry that realm's
  // prototype and a strict deep-equal against this realm's `{}` would fail on the prototype alone.
  assert.deepEqual(Object.keys(submitted[0].account.options), [], 'and OpenCode carries no region')
})

test('The filter strip can never be squeezed out of existence', async () => {
  // Reported in sequence: arrows flickering (overlaid), then the right arrow hidden behind the fold
  // button (no clipping), then the entire bar disappearing (the row was allowed to collapse to zero
  // because it had flex-basis 0 with no floor of its own). The layout now states a priority instead of
  // balancing two shrinkable boxes: the strip keeps its content width, and the toolbar gives way.
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_K', credentialSource: 'plugin' },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }) }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render(host)

  // The strip keeps claiming its content width: basis `auto`, never 0.
  const filterRow = app.els.find(element => element.props.style?.gap === 2 && element.props.style?.display === 'flex')
  assert.ok(filterRow, 'the filter row is rendered')
  assert.equal(filterRow.props.style.flex, '1 1 auto', 'the row keeps its content width instead of a zero basis')
  assert.equal(filterRow.props.style.overflow, 'hidden', 'and clips, so nothing paints over the toolbar')

  // The scroller has a floor: a sliver of the strip always survives.
  const scroller = app.els.find(element => element.props.style?.overflowX === 'hidden' && element.props.style?.minWidth === 40)
  assert.ok(scroller, 'the scroller keeps a 40px floor')
  assert.equal(scroller.props.style.overflowY, 'hidden', 'and never scrolls vertically')

  // The toolbar is the part that gives way, down to nothing.
  const headerTools = app.els.find(element => element.props.style?.marginLeft === 'auto' && element.props.style?.flexWrap === 'nowrap')
  assert.ok(headerTools, 'the toolbar is rendered')
  assert.equal(headerTools.props.style.flex, '0 1 auto', 'the toolbar shrinks')
  assert.equal(headerTools.props.style.minWidth, 0, 'down zero')
  assert.equal(headerTools.props.style.overflow, 'hidden', 'clipping whatever is left over')

  // The header must NOT clip: a non-visible overflow removes its automatic minimum height, letting the
  // card list crush the row to 0px. It refuses to shrink instead (see the dedicated test below).
  const header = app.els.find(element => element.type === 'header')
  assert.equal(header.props.style.flexShrink, 0, 'the header refuses to shrink')
  assert.equal(header.props.style.overflow, undefined, 'and never clips, which would drop its min height')

  // The strip's segments are always in flow with a real width, so the bar can never render blank.
  const pills = app.els.find(element => element.props.style?.borderRadius === 999 && element.props.style?.display === 'inline-flex')
  assert.ok(pills, 'the segment strip is rendered')
  assert.equal(pills.props.style.flex, '0 0 auto', 'and keeps its natural width')

  // In-flow, non-shrinking arrows: they hold space rather than being stacked over the strip.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /scrollArrow: \{ display: 'flex', alignItems: 'center', flex: '0 0 auto' \}/, 'the arrows hold their own space')
  assert.doesNotMatch(source, /zIndex: 3/, 'nothing is stacked over the strip')
  // A second measurement after layout settles keeps a genuinely overflowing strip scrollable.
  assert.match(source, /requestAnimationFrame\(\(\) => syncTabs\(\)\)/, 'the strip is re-measured after layout')
})

test('The header row cannot be crushed by the card list', async () => {
  // Measured in Chrome: with `overflow: hidden` and the default shrink factor the header laid out at
  // 0px — the whole filter row vanished — because CSS Flexbox §4.5 only grants a flex item a
  // content-based minimum size while its overflow is visible. The panel root is a fixed-height column
  // flex, so the tall card list squeezes every shrinkable child; the header has to refuse to shrink.
  const seeded = {
    accounts: [{ id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'R_G', credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render({ list: async () => seeded, refresh: async () => ({ snapshots: [] }) })

  const header = app.els.find(element => element.type === 'header')
  assert.ok(header, 'the header is rendered')
  assert.equal(header.props.style.flexShrink, 0, 'the header refuses to shrink in the column layout')
  assert.equal(header.props.style.overflow, undefined,
    'and it must not clip: any non-visible overflow drops its automatic minimum height to 0')
})

test('Disabling automatic polling does not grey out the manual refresh button', async () => {
  // Reported bug: with 自动查询 off, the card's 刷新 button was disabled, so the account could not be
  // queried at all. The flag governs the timer only — the timer effect already filters on it.
  const seeded = {
    accounts: [
      { id: 'paused', provider: 'glm', title: 'Paused', enabled: false, options: { region: 'cn' }, credentialRef: 'R_P', credentialSource: 'plugin', refreshMinutes: 5 },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render({ list: async () => seeded, refresh: async () => ({ snapshots: [] }) })

  const refreshButton = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '刷新Paused')
  assert.ok(refreshButton, 'the card still offers a refresh control')
  assert.equal(refreshButton.props.disabled, false, 'and it stays clickable while polling is off')
  // No "paused" caption either: the flag only governs the timer, and labelling the card made a
  // routine preference look like a fault. The state stays visible in the form that owns it.
  assert.doesNotMatch(flatText(app.els), /已停用自动查询/, 'the card does not caption the paused state')
})

test('The display switch flips every figure between remaining and used', async () => {
  const makeSnapshot = () => ({
    accountId: 'g', status: 'ok', plan: 'GLM Coding Plan',
    pools: [{ id: 'coding', label: 'Coding Plan', windows: [
      { id: 'session', label: '5 小时', remainingPercent: 25, used: 750, total: 1000, unit: '次', resetAt: '2026-12-05T18:00:00Z' },
    ] }],
    fetchedAt: '2026-12-05T12:00:00Z',
  })
  const account = { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'R_G', credentialSource: 'plugin' }

  // Remaining (the default): the row leads with what is left and the bar draws that share.
  const remaining = statefulBoot({ accounts: [account], discovered: [], refreshMinutes: 5, snapshots: [makeSnapshot()] })
  await remaining.mount()
  const host = seeded => ({ list: async () => seeded, refresh: async () => ({ snapshots: [] }), saveSettings: async () => ({ ok: true }) })
  remaining.render(host({ accounts: [account], discovered: [], refreshMinutes: 5, snapshots: [makeSnapshot()] }))
  const remainingText = flatText(remaining.els)
  assert.match(remainingText, /剩余 25%/, 'the default card shows the remaining share')
  const remainingBar = remaining.els.find(element => element.type === 'div' && element.props.role === 'progressbar')
  assert.match(remainingBar.props['aria-label'], /剩余/, 'the bar is labelled as remaining')
  assert.equal(remainingBar.props['aria-valuenow'], 25, 'and carries the remaining figure')

  // Used: the same window read the other way — 75% consumed, from the same source number.
  const used = statefulBoot({ accounts: [account], discovered: [], refreshMinutes: 5, showUsed: true, snapshots: [makeSnapshot()] })
  await used.mount()
  used.render(host({ accounts: [account], discovered: [], refreshMinutes: 5, showUsed: true, snapshots: [makeSnapshot()] }))
  const usedText = flatText(used.els)
  assert.match(usedText, /已用 75%/, 'the flipped card shows the consumed share')
  assert.doesNotMatch(usedText, /剩余 25%/, 'and no longer leads with the remaining one')
  const usedBar = used.els.find(element => element.type === 'div' && element.props.role === 'progressbar')
  assert.match(usedBar.props['aria-label'], /已用/, 'the bar is relabelled')
  assert.equal(usedBar.props['aria-valuenow'], 75, 'and carries the consumed figure')
})

test('The sort popup escapes the toolbar clipping that hid it', async () => {
  // Reported: clicking the sort button did nothing. The list was in the DOM and 104px tall — the
  // toolbar's `overflow: hidden` (added earlier so a squeezed header cannot paint over its
  // neighbours) simply clipped it away. A fixed-positioned popup is measured against the viewport, so
  // that clip no longer applies, and no portal host is needed.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /dropList: \{ position: 'fixed'/, 'the measured popup is viewport-positioned')
  assert.match(source, /getBoundingClientRect/, 'it is placed from the trigger measurement')
  assert.match(source, /place\(\)/, 'and re-measured when it opens')
  // Flipping above the trigger keeps the last option reachable near the bottom of the panel.
  assert.match(source, /bottom: viewportHeight - rect\.top \+ 4/, 'it flips above when the space below is short')
  // A fixed popup does not follow its anchor, so scrolling must dismiss it rather than strand it.
  assert.match(source, /addEventListener\('scroll', onMove, true\)/, 'scrolling closes it')
  assert.match(source, /addEventListener\('resize', onMove\)/, 'so does resizing')
  // A click inside the portalled list must not read as an outside click.
  assert.match(source, /listRef/, 'the list is tracked separately from the wrapper')
})

test('Sort order and the reading switch live in one settings menu', async () => {
  // Reported as two separate controls — an icon button for sort and a segmented strip under the header
  // for the remaining/used reading — which spent a whole row on the switch and left two places to
  // look for "settings". They are one button with two labelled sections now.
  const seeded = {
    accounts: [
      { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'R_G', credentialSource: 'plugin' },
      { id: 'k', provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' }, credentialRef: 'R_K', credentialSource: 'plugin' },
    ],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const app = statefulBoot(seeded)
  await app.mount()
  const host = { list: async () => seeded, refresh: async () => ({ snapshots: [] }), saveSettings: async () => ({ ok: true, showUsed: true }) }
  app.render(host)

  // One trigger, and it is the only settings affordance in the panel.
  const triggers = app.els.filter(element => element.type === 'button' && element.props['aria-label'] === '显示与排序设置')
  assert.equal(triggers.length, 1, 'exactly one settings control')
  assert.equal(triggers[0].props['aria-haspopup'], 'menu', 'and it opens a menu, not a listbox')

  // The old standalone segmented strip is gone: no pill sits outside the filter strip.
  const strayPills = app.els.filter(element => element.type === 'button'
    && ['显示剩余量', '显示用量'].includes(String(element.props['aria-label']))
    && element.props['aria-pressed'] !== undefined)
  assert.equal(strayPills.length, 0, 'the display switch is no longer a separate segmented control')

  // Opening it offers both halves, each row a radio-style choice.
  triggers[0].props.onClick()
  app.render(host)
  const rows = app.els.filter(element => element.type === 'button' && element.props.role === 'menuitemradio')
  const labels = rows.map(element => element.props['aria-label'])
  for (const label of ['默认顺序', '剩余最少优先', '剩余最多优先', '按名称', '显示剩余量', '显示用量']) {
    assert.ok(labels.includes(label), `the menu offers ${label}`)
  }
  // Section headings say which half a row belongs to.
  assert.match(flatText(app.els), /排序方式/, 'the sort section is labelled')
  assert.match(flatText(app.els), /卡片显示/, 'and so is the display section')
  // The active choice is marked, since the trigger shows only a glyph.
  const activeRows = rows.filter(element => element.props['aria-checked'] === true).map(element => element.props['aria-label'])
  assert.deepEqual(activeRows.sort(), ['显示剩余量', '默认顺序'].sort(), 'the current reading and order are ticked')
})

test('The reading switch still saves through the settings menu', async () => {
  const seeded = {
    accounts: [{ id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'R_G', credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const app = statefulBoot(seeded)
  await app.mount()
  const saved = []
  const host = {
    list: async () => seeded,
    refresh: async () => ({ snapshots: [] }),
    saveSettings: async request => { saved.push(request); return { ok: true, showUsed: request.showUsed } },
  }
  app.render(host)
  // A single account hides the sort half but keeps the display half — sorting one card does nothing.
  const trigger = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '显示与排序设置')
  trigger.props.onClick()
  app.render(host)
  const rows = app.els.filter(element => element.type === 'button' && element.props.role === 'menuitemradio').map(element => element.props['aria-label'])
  assert.ok(!rows.includes('默认顺序'), 'with one card the sort section is omitted')
  assert.ok(rows.includes('显示用量'), 'but the display switch stays')

  const usedRow = app.els.find(element => element.type === 'button' && element.props.role === 'menuitemradio' && element.props['aria-label'] === '显示用量')
  await usedRow.props.onClick()
  // Compared by fields: the payload is built inside the vm sandbox, so a strict deep-equal against
  // this realm's object literal fails on the prototype alone.
  assert.equal(saved.length, 1, 'choosing a row persists the preference')
  assert.equal(saved[0].showUsed, true, 'and sends the chosen reading')
})

test('The settings button uses the product own settings glyph', async () => {
  // Hand-drawing a cog was the wrong call: a 24px ring with radial ticks reads as a sun at 14px, and
  // the host already ships the real thing as `dsw-icon-settings-outline-regular`. This pins the
  // adopted geometry so a later refactor cannot quietly substitute a hand-drawn path again.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const entry = source.match(/settings: \{([\s\S]*?)\n      \},/)
  assert.ok(entry, 'the settings glyph is declared')
  assert.match(entry[1], /viewBox: '\.5 \.5 15 15'/, 'it keeps the product 16px artboard')
  assert.match(entry[1], /strokeWidth: 1\b/, 'and its 1px stroke')
  assert.equal((entry[1].match(/^ {10}'M/gm) || []).length, 2, 'it is the two-path cog (outline + bore)')
  // The cog outline is the long one; the bore is short. Both must be present.
  const paths = [...entry[1].matchAll(/'((?:M[^']+))'/g)].map(m => m[1])
  assert.equal(paths.length, 2, 'two path strings')
  assert.ok(paths.some(d => d.length > 1000), 'the tooth outline is carried over intact')
  assert.ok(paths.some(d => d.length < 400), 'and the centre bore')
  // The menu trigger points at it, and no hand-drawn gear is left behind.
  assert.match(source, /name: 'settings', size: 16/, 'the menu trigger renders it')
  assert.doesNotMatch(source, /name: 'gear'/, 'the hand-drawn stand-in is gone')
})

test('Every toolbar control answers the pointer, the settings button included', async () => {
  // Reported: the other buttons had a hover response but the settings button did not. It is a bare
  // <button> (Button owns a caption layout it does not need), so it never received the interactive
  // fill. A clickable control that stays inert under the pointer reads as disabled.
  const seeded = {
    accounts: [{ id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'R_G', credentialSource: 'plugin' }],
    discovered: [], refreshMinutes: 5, snapshots: [],
  }
  const app = statefulBoot(seeded)
  await app.mount()
  app.render({ list: async () => seeded, refresh: async () => ({ snapshots: [] }) })

  const trigger = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '显示与排序设置')
  assert.ok(trigger, 'the settings trigger is rendered')
  assert.equal(typeof trigger.props.onMouseEnter, 'function', 'it has a hover handler')
  assert.equal(typeof trigger.props.onMouseLeave, 'function', 'and a leave handler')

  // Compare against the resting fill the component itself declared, rather than re-parsing the style
  // table: that object contains a template literal whose `${...}` braces defeat a simple regex.
  const resting = trigger.props.style.background
  const style = { background: resting, borderColor: 'initial' }
  trigger.props.onMouseEnter({ currentTarget: { style } })
  assert.notEqual(style.background, resting, 'hovering changes the background')
  assert.match(String(style.background), /interactive-bg-hover/, 'to the host interactive fill')
  trigger.props.onMouseLeave({ currentTarget: { style } })
  assert.equal(style.background, resting, 'and leaving restores the resting fill')

  // Every other toolbar icon button answers the pointer too, so the row behaves as one group.
  const toolbarButtons = app.els.filter(element => element.type === 'button' && typeof element.props.onMouseEnter === 'function')
  assert.ok(toolbarButtons.length >= 4, 'the toolbar controls all carry hover handlers')

  // The add button is outlined like its neighbours: one filled square among outlined icons read as a
  // different class of control.
  const addButton = app.els.find(element => element.type === 'button' && element.props['aria-label'] === '添加订阅')
  assert.ok(addButton, 'the add control is in the toolbar')
  assert.ok(!/button-primary-fill/.test(String(addButton.props.style.background)),
    'it uses the same outlined fill as the other toolbar buttons')
  assert.ok(String(addButton.props.style.border).includes('solid'), 'with a visible border')
})


test('A card head states each fact once and carries no filler line', async () => {
  // Reported in two rounds: first "智谱 GLM · 国内 · 本插件凭据 · 已更新" ("这是什么废话"), then the rest of
  // it as well — the provider and region simply repeat what the head already shows.
  const account = { id: 'g', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'R_G', credentialSource: 'plugin' }
  const okSnapshot = { accountId: 'g', status: 'ok', plan: 'GLM Coding Plan', pools: [{ id: 'c', label: 'Coding Plan', windows: [{ id: 's', label: '5 小时', remainingPercent: 40 }] }], fetchedAt: '2026-12-05T12:00:00Z' }

  const render = snapshot => {
    const seeded = { accounts: [account], discovered: [], refreshMinutes: 5, snapshots: snapshot ? [snapshot] : [] }
    const app = statefulBoot(seeded)
    return { app, host: { list: async () => seeded, refresh: async () => ({ snapshots: [] }) } }
  }

  const ok = render(okSnapshot)
  await ok.app.mount()
  ok.app.render(ok.host)
  // Scope to the card: the filter strip also carries the provider name, so the whole panel's text
  // cannot answer "does the card repeat it".
  const card = ok.app.els.find(element => element.type === 'article')
  assert.ok(card, 'the card is rendered')
  const okText = flatText(card)
  // The head keeps exactly one statement of each fact: the title, and the plan badge.
  assert.match(okText, /GLM Coding Plan/, 'the plan badge is shown')
  // Nothing prints the provider a second time, the region, or the credential source.
  for (const filler of ['智谱 GLM', '国内', '国际', '本插件凭据', '已更新', '尚未查询']) {
    assert.doesNotMatch(okText, new RegExp(filler), 'the card no longer prints ' + filler)
  }

  // A failure still speaks: its message belongs in the body, where it can explain itself.
  const failed = render({ accountId: 'g', status: 'error', pools: [], error: { code: 'unauthorized', message: '凭据无效' } })
  await failed.app.mount()
  failed.app.render(failed.host)
  assert.match(flatText(failed.app.els), /凭据无效/, 'an error message is still shown')

  // The two styles that only served the removed line went with it.
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /^ {6}plan: \{/m, 'the plan style is removed')
  assert.doesNotMatch(source, /^ {6}subtitle: \{/m, 'and the unused subtitle style')
})
