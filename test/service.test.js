import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { CodingPlanQuotaService } from '../index.js'
import { TYPERT } from '../typert.js'

function setup() {
  const ctx = new Context()
  new TypertRegistry(ctx)
  const secrets = new Map([['GLM_TEST_KEY', 'test-key']])
  const edits = []
  ctx.provide('credentials', {
    describe: async ref => ({ configured: secrets.has(ref), writable: true }),
    resolve: async ref => secrets.has(ref) ? { value: secrets.get(ref), source: 'test' } : undefined,
    set: async (ref, value) => { secrets.set(ref, value) },
    unset: async ref => { secrets.delete(ref) },
  })
  const ownRow = { options: { id: 'subscription-quota', name: 'dsh-subscription-quota' }, fiber: {} }
  ctx.provide('configEditor', {
    entries: () => [ownRow],
    configuration: () => [{ entry: { name: '@deepseek-ai/dsh-llm-pi-ai', options: { id: 'llm' } }, inherited: { providers: { glm: { apiKeyEnv: 'GLM_TEST_KEY', baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4' } } } }],
    edit: async (_entry, change) => { edits.push(change({}, {})) },
  })
  const service = new CodingPlanQuotaService(ctx, { accounts: [], refreshMinutes: 5 })
  return { ctx, service, edits, secrets }
}

test('Remote descriptors validate in a real registry and accept exact request shapes', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new TypertRegistry(ctx)
  ctx.effect(() => ctx.typert.register(TYPERT))
  assert.equal(ctx.typert.local.list().length, 8)
  const save = ctx.typert.local.get('codingPlanQuota/saveAccount')
  assert.doesNotThrow(() => save.input({ strict: true }).create().parse({ request: { account: { provider: 'glm', title: 'GLM', options: { region: 'cn' } } } }))
  assert.throws(() => save.input({ strict: true }).create().parse({ request: { account: { provider: 'other', title: 'Other' } } }))
  // Volcengine carries a plan family and an auth mode; the strict options object used to reject
  // both, which made every Volcengine account impossible to save.
  assert.doesNotThrow(() => save.input({ strict: true }).create().parse({
    request: { account: { provider: 'volcano', title: '方舟', options: { product: 'agent-plan', auth: 'aksk' } } },
  }), 'Volcengine options must pass the strict codec')
  assert.throws(() => save.input({ strict: true }).create().parse({
    request: { account: { provider: 'volcano', title: '方舟', options: { product: 'nope' } } },
  }), 'an unknown plan family is still rejected')
})

test('Discovers a DSH GLM route and imports only its credential reference', async t => {
  const { ctx, service, edits, secrets } = setup()
  t.after(() => ctx.fiber.dispose())
  const found = await service.discover()
  assert.equal(found.length, 1)
  assert.equal(found[0].provider, 'glm')
  assert.equal(found[0].configured, true)
  const saved = await service.importAccount({ route: 'glm' })
  assert.equal(saved.ok, true)
  const account = edits[0].accounts[0]
  assert.equal(account.credentialRef, 'GLM_TEST_KEY')
  assert.equal(Object.hasOwn(account, 'secret'), false)
  assert.equal(secrets.get('GLM_TEST_KEY'), 'test-key')
})

test('Missing credentials produce a visible query result without a secret in snapshots', async t => {
  const { ctx, service } = setup()
  t.after(() => ctx.fiber.dispose())
  service.config.accounts = [{ id: 'one', provider: 'glm', title: 'Test', enabled: true, options: {} }]
  const result = await service.refresh({})
  assert.equal(result.snapshots[0].error.code, 'missing-credential')
  assert.doesNotMatch(JSON.stringify(await service.list()), /test-key/)
  assert.equal((await service.removeAccount({ id: 'missing' })).ok, false)
})

/** Build a context whose config editor records which entry each write targeted. */
function ownershipRig() {
  const ctx = new Context()
  new TypertRegistry(ctx)
  const secrets = new Map([['CODING_PLAN_QUOTA_ABC123', 'test-key']])
  const writes = []
  const ownRow = { options: { id: 'subscription-quota', name: 'dsh-subscription-quota' }, fiber: {} }
  const foreignRow = { options: { id: 'typert-gateway', name: '@deepseek-ai/dsh-api-gateway' }, fiber: {} }
  const persisted = { accounts: [
    { id: 'abc123', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'CODING_PLAN_QUOTA_ABC123' },
  ] }
  ctx.provide('credentials', {
    describe: async ref => ({ configured: secrets.has(ref), writable: true }),
    resolve: async ref => secrets.has(ref) ? { value: secrets.get(ref), source: 'file' } : undefined,
    set: async (ref, value) => { secrets.set(ref, value) },
    unset: async ref => { secrets.delete(ref) },
  })
  ctx.provide('configEditor', {
    // The ambient fiber entry is the WRONG row; only entries() names the real owner.
    entries: () => [ownRow, foreignRow],
    configuration: () => [],
    edit: async (entry, change) => { writes.push(entry.options.id); Object.assign(persisted, change(persisted, persisted)) },
  })
  const service = new CodingPlanQuotaService(ctx, persisted)
  return { ctx, service, secrets, writes, persisted }
}

test('removeAccount targets this plugin row and keeps the credential until the write succeeds', async t => {
  const { ctx, service, secrets, writes, persisted } = ownershipRig()
  t.after(() => ctx.fiber.dispose())
  service.config.accounts = [...persisted.accounts]
  const result = await service.removeAccount({ id: 'abc123' })
  assert.equal(result.ok, true)
  assert.equal(JSON.stringify(writes), JSON.stringify(['subscription-quota']), 'must write the plugin row, not the ambient fiber entry')
  assert.equal(persisted.accounts.length, 0)
  assert.equal(secrets.has('CODING_PLAN_QUOTA_ABC123'), false, 'credential is cleaned up after the row is gone')
})

test('a refused config write leaves the credential intact', async t => {
  const { ctx, service, secrets, persisted } = ownershipRig()
  t.after(() => ctx.fiber.dispose())
  service.config.accounts = [...persisted.accounts]
  ctx.get('configEditor').edit = async () => { throw new Error('overridden by a home patch') }
  const result = await service.removeAccount({ id: 'abc123' })
  assert.equal(result.ok, false)
  assert.match(result.message, /删除失败/)
  assert.equal(secrets.get('CODING_PLAN_QUOTA_ABC123'), 'test-key', 'key survives so the account stays usable')
})

test('Creating an account does not crash and defaults its refresh interval', async t => {
  const { ctx, service, writes, persisted } = ownershipRig()
  t.after(() => ctx.fiber.dispose())
  // This threw "Cannot access 'account' before initialization" before the id was computed first.
  const result = await service.saveAccount({ account: { provider: 'kimi', title: 'Kimi', options: { region: 'cn' } } })
  assert.equal(result.ok, true, result.message)
  assert.equal(JSON.stringify(writes), JSON.stringify(['subscription-quota']))
  assert.equal(persisted.accounts.length, 2)
  const created = persisted.accounts.find(account => account.title === 'Kimi')
  assert.ok(created.id, 'a new account receives an id')
  assert.equal(created.refreshMinutes, undefined, 'an absent interval inherits the plugin default')
})

test('A requested refresh interval is clamped into 1..1440 minutes', async t => {
  const { ctx, service, persisted } = ownershipRig()
  t.after(() => ctx.fiber.dispose())
  await service.saveAccount({ account: { provider: 'glm', title: 'A', options: { region: 'cn' }, refreshMinutes: 0 } })
  await service.saveAccount({ account: { provider: 'glm', title: 'B', options: { region: 'cn' }, refreshMinutes: 7.6 } })
  await service.saveAccount({ account: { provider: 'glm', title: 'C', options: { region: 'cn' }, refreshMinutes: 99999 } })
  const byTitle = Object.fromEntries(persisted.accounts.map(account => [account.title, account.refreshMinutes]))
  assert.equal(byTitle.A, 1, 'below the minimum is raised to 1 minute')
  assert.equal(byTitle.B, 8, 'fractional minutes round to a whole number')
  assert.equal(byTitle.C, 1440, 'above the maximum is capped')
})

test('Saving a second account keeps the first even when the entry reads back empty', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new TypertRegistry(ctx)
  const secrets = new Map()
  // The entry's config reads back empty right after a reload, which previously erased stored accounts.
  let current = {}
  const ownRow = { options: { id: 'subscription-quota', name: 'dsh-subscription-quota' }, fiber: {} }
  ctx.provide('credentials', {
    describe: async () => ({ configured: true, writable: true }),
    resolve: async ref => secrets.has(ref) ? { value: secrets.get(ref), source: 'file' } : undefined,
    set: async (ref, value) => { secrets.set(ref, value) },
    unset: async ref => { secrets.delete(ref) },
  })
  ctx.provide('configEditor', {
    entries: () => [ownRow],
    configuration: () => [],
    edit: async (_entry, change) => { current = change(current, current) },
  })
  const existing = { id: 'glm1', provider: 'glm', title: 'GLM', enabled: true, options: { region: 'cn' }, credentialRef: 'GLM_KEY' }
  const service = new CodingPlanQuotaService(ctx, { accounts: [existing], refreshMinutes: 5 })

  const result = await service.saveAccount({ account: { provider: 'kimi', title: 'Kimi', options: { region: 'cn' } } })
  assert.equal(result.ok, true, result.message)
  const providers = current.accounts.map(account => account.provider).sort()
  assert.equal(JSON.stringify(providers), JSON.stringify(['glm', 'kimi']), 'the existing GLM row must survive')
})

test('测试获取 queries the provider without writing config or credentials', async t => {
  const { ctx, service, edits, secrets } = setup()
  t.after(() => ctx.fiber.dispose())
  const original = globalThis.fetch
  const seen = []
  globalThis.fetch = async (url, init) => {
    seen.push({ url, headers: init?.headers })
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: { level: 'Pro', limits: [
        { type: 'TOKENS_LIMIT', unit: 3, number: 5, remaining: 70, usage: 100, percentage: 30 },
      ] } }),
    }
  }
  t.after(() => { globalThis.fetch = original })

  const result = await service.testAccount({ account: { provider: 'glm', title: 'GLM', options: { region: 'cn' } }, secret: 'test-key' })
  assert.equal(result.ok, true)
  assert.equal(result.pools.length, 1)
  assert.equal(result.pools[0].windows[0].remainingPercent, 70)
  assert.equal(seen.length, 1, 'the provider was actually called')
  assert.equal(edits.length, 0, 'a test run must not write the config row')
  assert.equal(secrets.size, 1, 'a test run must not write a credential')
})

test('测试获取 falls back to the stored credential when the form leaves it blank', async t => {
  const { ctx, service } = setup()
  t.after(() => ctx.fiber.dispose())
  service.config.accounts = [{ id: 'one', provider: 'glm', title: 'Test', enabled: true, credentialRef: 'GLM_TEST_KEY', options: { region: 'cn' } }]
  const original = globalThis.fetch
  let authorization
  globalThis.fetch = async (_url, init) => {
    authorization = init?.headers?.authorization
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, remaining: 1, usage: 2 }] } }) }
  }
  t.after(() => { globalThis.fetch = original })

  const result = await service.testAccount({ account: { id: 'one', provider: 'glm', title: 'Test', options: { region: 'cn' } } })
  assert.equal(result.ok, true)
  assert.equal(authorization, 'test-key', 'the saved credential is used, not an empty one')
})

test('测试获取 reports a failure instead of throwing', async t => {
  const { ctx, service } = setup()
  t.after(() => ctx.fiber.dispose())
  const original = globalThis.fetch
  globalThis.fetch = async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ code: 1002, success: false }) })
  t.after(() => { globalThis.fetch = original })

  const result = await service.testAccount({ account: { provider: 'glm', title: 'GLM', options: { region: 'cn' } }, secret: 'bad' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'unauthorized')
  assert.ok(result.error.message.length > 0)
})

test('Every declared Remote method is implemented on the service and listed by the client', () => {
  // Three places must agree on the method table: the wire descriptors (remote.js), the service class
  // (index.js) and the client proxy's `methods` list (client.js). A method in one but not another
  // produced "api.testAccount is not a function" and, later, an HTTP 404.
  const declared = TYPERT.invocations.map(descriptor => descriptor.method)
  assert.deepEqual(declared.sort(), ['importAccount', 'list', 'probe', 'refresh', 'removeAccount', 'saveAccount', 'saveSettings', 'testAccount'])
  for (const method of declared) {
    assert.equal(typeof CodingPlanQuotaService.prototype[method], 'function', `${method} is implemented by the service`)
  }
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const listed = source.match(/const methods = \[([^\]]*)\]/)[1].split(',').map(item => item.trim().replace(/['"]/g, ''))
  assert.deepEqual(listed.sort(), declared.sort(), 'the client proxy lists exactly the declared methods')
})

test('The requests the form actually sends pass the host wire schema', () => {
  // The gateway validates `request` against these strict codecs before the service is reached. The
  // form had sent `account.refreshMinutes` for a day while the host still cached an older manifest;
  // the first restart activated the strict codec and every edit answered "failed boundary validation".
  const strictCodec = method => TYPERT.invocations
    .find(descriptor => descriptor.method === method).parameters.find(parameter => parameter.name === 'request').strictCodec.create()
  const save = strictCodec('saveAccount')
  const edited = { account: { id: 'b7b145f295ce43f7', provider: 'glm', title: '智谱', enabled: true, options: { region: 'cn' }, refreshMinutes: 5 }, secret: '' }
  assert.deepEqual(save.parse(edited), edited, 'an edited GLM account with its refresh interval passes')
  const volcano = { account: { id: 'c313b051aa9f45c6', provider: 'volcano', title: '火山', enabled: true, options: { product: 'coding-plan', auth: 'aksk' }, refreshMinutes: 10 }, secret: 'AK\nSK' }
  assert.deepEqual(save.parse(volcano), volcano, 'a Volcengine account with product and auth mode passes')
  const fresh = { account: { provider: 'kimi', title: 'Kimi', enabled: true, options: { region: 'cn' } } }
  assert.deepEqual(save.parse(fresh), fresh, 'a new account without an interval or secret passes')
  // OpenCode carries no region and no product: the form sends an empty options object for it.
  const opencode = { account: { provider: 'opencode', title: 'OpenCode Go', enabled: true, options: {}, refreshMinutes: 5 }, secret: 'oc-key' }
  assert.deepEqual(save.parse(opencode), opencode, 'an OpenCode account with empty options passes')
  const test_ = strictCodec('testAccount')
  const probe = { account: { id: 'b7b145f295ce43f7', provider: 'glm', title: '智谱', options: { region: 'cn' } }, secret: 'sk-x' }
  assert.deepEqual(test_.parse(probe), probe, 'the test-fetch request passes')
})

test('A disabled account is skipped by the scheduled sweep but still refreshable by id', async t => {
  // Reported: turning off 自动查询 also greyed out the card's 刷新 button, so a paused account could
  // not be checked at all. `enabled: false` means "do not poll on a timer", not "not queryable" —
  // the scheduled sweep passes no id and skips it; an explicit id must be honoured either way.
  const { ctx, service } = setup()
  t.after(() => ctx.fiber.dispose())
  service.config.accounts = [
    { id: 'paused', provider: 'glm', title: 'Paused', enabled: false, options: {} },
    { id: 'active', provider: 'glm', title: 'Active', enabled: true, options: {} },
  ]

  const sweep = await service.refresh({})
  assert.deepEqual(sweep.snapshots.map(row => row.accountId), ['active'],
    'the untargeted sweep leaves the paused account alone')

  const one = await service.refresh({ accountId: 'paused' })
  assert.equal(one.snapshots.length, 1, 'an explicit id is honoured')
  assert.equal(one.snapshots[0].accountId, 'paused', 'and it is the paused account that was queried')
  // It reached the provider layer (and failed only on the missing credential), not a silent skip.
  assert.equal(one.snapshots[0].error.code, 'missing-credential', 'the query actually ran')
})

test('The global display switch is persisted and defaults to the remaining share', async t => {
  // Global, not per account: reading a column of cards in one direction is the reader's habit, so it
  // lives with the plugin config and applies to every subscription at once.
  const { ctx, service, edits } = setup()
  t.after(() => ctx.fiber.dispose())

  assert.equal((await service.list()).showUsed, false, 'the default is the remaining share')

  const on = await service.saveSettings({ showUsed: true })
  assert.equal(on.ok, true, 'the write is accepted')
  assert.equal(on.showUsed, true, 'and the accepted value is returned')
  assert.equal(edits.at(-1).showUsed, true, 'the config row was written, not just local state')

  const off = await service.saveSettings({ showUsed: false })
  assert.equal(off.showUsed, false, 'it flips back')
  assert.equal(edits.at(-1).showUsed, false, 'and that write landed too')

  // A config write reloads the plugin, so `list()` reads the value back off the config object on the
  // next mount. Simulate that reload here: without this assertion the switch could be persisted and
  // never read back, which looks exactly like a switch that does nothing.
  service.config.showUsed = true
  assert.equal((await service.list()).showUsed, true, 'list() reports the stored preference')
  service.config.showUsed = false
  assert.equal((await service.list()).showUsed, false, 'and follows it back')

  // An omitted field must not reset the preference: a caller that knows only about another setting
  // would otherwise silently turn this one off.
  const untouched = await service.saveSettings({})
  assert.equal(untouched.showUsed, false, 'an absent field keeps the stored value')
})

test('The client wire codec accepts the display switch and rejects a non-boolean', () => {
  const codec = TYPERT.invocations
    .find(descriptor => descriptor.method === 'saveSettings')
    .parameters.find(parameter => parameter.name === 'request').strictCodec.create()
  assert.doesNotThrow(() => codec.parse({ showUsed: true }), 'a boolean is accepted')
  assert.doesNotThrow(() => codec.parse({}), 'so is an absent field')
  assert.throws(() => codec.parse({ showUsed: 'yes' }), 'a string is refused')
  assert.throws(() => codec.parse({ showUsed: true, extra: 1 }), 'and the object stays strict')
})
