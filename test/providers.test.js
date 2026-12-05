import test from 'node:test'
import assert from 'node:assert/strict'
import { parseGlm, parseMinimax, parseKimi, parseOpencode, parseVolcano, queryProvider } from '../providers/index.js'

test('GLM credit windows preserve credit units and remaining semantics', () => {
  const result = parseGlm({ success: true, code: 200, data: { level: 'pro', limits: [
    { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 12000, currentValue: 3000, remaining: 9000, percentage: 25, nextResetTime: 1764800000000 },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 60000, currentValue: 24000, remaining: 36000, percentage: 40 },
  ] } })
  assert.equal(result.pools[0].windows[0].id, 'session')
  assert.equal(result.pools[0].windows[0].remainingPercent, 75)
  assert.equal(result.pools[0].windows[0].unit, '积分')
  assert.equal(result.pools[0].windows[1].remaining, 36000)
})

test('MiniMax ambiguous usage counts stay raw rather than inferring a percent', () => {
  const model = name => ({ model_name: name, current_interval_total_count: 100, current_interval_usage_count: 25, end_time: 1764800000000, current_weekly_total_count: 500, current_weekly_usage_count: 400, weekly_end_time: 1765200000000 })
  const result = parseMinimax({ base_resp: { status_code: 0 }, model_remains: [model('M3'), model('M3-Flash')] })
  assert.equal(result.pools.length, 1)
  assert.equal(result.pools[0].windows[0].remaining, 25)
  assert.equal(result.pools[0].windows[0].used, undefined)
  assert.equal(result.pools[0].windows[0].remainingPercent, undefined)
  assert.equal(result.pools[0].windows[1].remaining, 400)
  assert.match(result.pools[0].label, /共享额度/)
})
test('MiniMax percent windows stay percentages, not fake absolute requests', () => {
  const result = parseMinimax({ base_resp: { status_code: 0 }, model_remains: [{ model_name: 'M4', current_interval_remaining_percent: 30, current_interval_status: 1, current_weekly_remaining_percent: 0, current_weekly_status: 2 }] })
  assert.equal(result.pools[0].windows[0].remainingPercent, 30)
  assert.equal(result.pools[0].windows[0].remaining, undefined)
  assert.equal(result.pools[0].windows[1].remainingPercent, 0)
})

test('Kimi current usages supports optional weekly and monthly windows', () => {
  const result = parseKimi({ usages: { limit_5h: { used_ratio: 0.4, reset_time: '2026-12-04T10:00:00+08:00' }, limit_month_total: { used_ratio: 25 } } })
  assert.equal(result.pools[0].windows.length, 2)
  assert.equal(result.pools[0].windows[0].remainingPercent, 60)
  assert.equal(result.pools[0].windows[1].remainingPercent, 75)
})

test('Volcano Coding Plan exposes only percent and reset facts', () => {
  const result = parseVolcano({ items: [{ product: 'coding-plan', subscribed: true, periods: [{ label: 'session', percent: 30, reset_at: '2026-12-04T10:00:00+08:00' }, { label: 'weekly', percent: 60 }] }] })
  assert.equal(result.pools[0].windows[0].remainingPercent, 70)
  assert.equal(result.pools[0].windows[0].used, undefined)
  assert.equal(result.pools[0].windows[1].remainingPercent, 40)
})

test('A missing provider credential produces a visible isolated error', async () => {
  const result = await queryProvider({ provider: 'glm', options: { region: 'cn' } })
  assert.equal(result.status, 'error')
  assert.equal(result.error.code, 'missing-credential')
  assert.deepEqual(result.pools, [])
})

test('Redacted raw payloads hide secret-looking fields before reaching the browser', async () => {
  const { redactRaw } = await import('../providers/model.js')
  const redacted = redactRaw({
    access_token: 'sk-live-abcdef123456',
    nested: { api_key: 'plain-secret', keep: 'visible', list: [{ cookie: 'session=abc' }] },
    count: 3,
  })
  const text = JSON.stringify(redacted)
  assert.ok(!text.includes('sk-live-abcdef123456'), 'tokens must not survive redaction')
  assert.ok(!text.includes('plain-secret'), 'api keys must not survive redaction')
  assert.ok(!text.includes('session=abc'), 'cookies must not survive redaction')
  assert.ok(text.includes('visible'), 'non-secret fields stay readable')
  assert.equal(redacted.count, 3)
  assert.match(redacted.access_token, /redacted/)
})

test('Provider parsers forward the captured exchange for the debug view', () => {
  const body = { success: true, code: 200, data: { level: 'pro', limits: [] } }
  Object.defineProperty(body, '__debug', { value: { url: 'https://example.invalid/q', status: 200, body: { ok: true } }, enumerable: false })
  const parsed = parseGlm(body)
  assert.equal(parsed.debug.url, 'https://example.invalid/q')
  assert.deepEqual(parsed.debug.body, { ok: true })
})

test('Volcano Agent Plan reports absolute AFP figures alongside the percentage', () => {
  const result = parseVolcano({
    viewer: { auth_method: 'sso' },
    items: [{
      product: 'agent-plan', edition: 'personal', tier: 'medium', subscribed: true,
      periods: [
        { label: '5h', used: 250, total: 1000, percent: 25, reset_at: '2024-05-30T05:26:40+08:00' },
        { label: 'weekly', used: 12500, total: 50000, percent: 25 },
        { label: 'monthly', used: 50000, total: 200000, percent: 25 },
      ],
    }],
  })
  assert.equal(result.pools.length, 1)
  const pool = result.pools[0]
  assert.equal(pool.id, 'agent-plan')
  assert.match(pool.label, /Agent Plan/)
  assert.match(pool.label, /medium/)
  const session = pool.windows[0]
  assert.equal(session.used, 250)
  assert.equal(session.total, 1000)
  assert.equal(session.unit, 'AFP')
  assert.equal(session.remainingPercent, 75, 'percent is the USED share, so remaining is its complement')
  assert.equal(session.label, '5 小时')
  assert.equal(pool.windows[1].label, '每周')
  assert.equal(pool.windows[2].label, '每月')
  // Extras feed the detail view.
  const extras = Object.fromEntries(pool.details.map(row => [row.label, row.value]))
  assert.equal(extras['档位'], 'medium')
  assert.equal(extras['版本'], '个人版')
  assert.equal(extras['计量单位'], 'AFP')
})

test('Volcano auto mode returns every subscribed plan as its own pool', () => {
  const result = parseVolcano({
    items: [
      { product: 'agent-plan', subscribed: true, tier: 'small', periods: [{ label: '5h', used: 10, total: 100, percent: 10 }] },
      { product: 'coding-plan', subscribed: true, periods: [{ label: 'session', percent: 40 }] },
      { product: 'coding-plan-team', subscribed: false, periods: [] },
    ],
  })
  assert.equal(result.pools.length, 2, 'only subscribed plans appear')
  assert.equal(result.pools[0].id, 'agent-plan')
  assert.equal(result.pools[1].id, 'coding-plan')
  assert.match(result.plan, /2 个套餐/)
})

test('Volcano honours an explicit product and reports missing subscriptions honestly', () => {
  const body = {
    items: [
      { product: 'agent-plan', subscribed: true, periods: [{ label: '5h', used: 10, total: 100, percent: 10 }] },
      { product: 'coding-plan', subscribed: true, periods: [{ label: 'session', percent: 40 }] },
    ],
  }
  const coding = parseVolcano(body, { product: 'coding-plan' })
  assert.equal(coding.pools.length, 1)
  assert.equal(coding.pools[0].id, 'coding-plan')

  assert.throws(() => parseVolcano(body, { product: 'agent-plan-team' }), /没有生效的 Agent Plan 团队版 订阅/)

  // A per-bucket error must surface as an error, not as "not subscribed".
  const failed = { items: [{ product: 'agent-plan', subscribed: true, periods: [], error: 'no seat bound to caller' }] }
  assert.throws(() => parseVolcano(failed, { product: 'agent-plan' }), /no seat bound to caller/)
})

test('Volcano falls back to percent only when the backend omits absolute figures', () => {
  const result = parseVolcano({ items: [{ product: 'coding-plan', subscribed: true, periods: [{ label: 'monthly', percent: 12.5 }] }] })
  const window = result.pools[0].windows[0]
  assert.equal(window.used, undefined, 'Coding Plan never invents absolute numbers')
  assert.equal(window.total, undefined)
  assert.equal(window.remainingPercent, 87.5)
  const extras = Object.fromEntries(result.pools[0].details.map(row => [row.label, row.value]))
  assert.match(extras['计量单位'], /仅百分比/)
})

test('OpenCode turns its three rolling windows into remaining percentages', () => {
  // `/usage` reports `percent` as the share already consumed, so remaining is `100 - percent`.
  // The upstream wraps the three windows in `usage`; that is the shape the installed Go client reads.
  const result = parseOpencode({
    usage: {
      rolling: { status: 'ok', percent: 11, resetsAt: '2026-12-05T18:00:00Z' },
      weekly: { status: 'ok', percent: 62, resetsAt: '2026-12-08T00:00:00Z' },
      monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-12-31T00:00:00Z' },
    },
  })
  assert.equal(result.plan, 'OpenCode Go')
  const [pool] = result.pools
  assert.equal(pool.windows.length, 3, 'all three windows are reported')
  const byId = Object.fromEntries(pool.windows.map(window => [window.id, window]))
  assert.deepEqual(Object.keys(byId), ['rolling', 'weekly', 'monthly'])
  assert.equal(byId.rolling.remainingPercent, 89)
  assert.equal(byId.weekly.remainingPercent, 38)
  assert.equal(byId.monthly.remainingPercent, 0, 'an exhausted window reads as nothing left')
  assert.equal(byId.rolling.resetAt, '2026-12-05T18:00:00.000Z')
  assert.match(byId.monthly.note, /限流/, 'a rate-limited window says so')
})

test('OpenCode rejects a payload without usable windows and tolerates a partial one', () => {
  assert.throws(() => parseOpencode({}), /缺少 rolling/, 'an empty payload is an invalid response')
  assert.throws(() => parseOpencode({ rolling: { status: 'ok', percent: 'half' } }), /缺少 rolling/, 'a non-numeric percent is not usable')
  // The message names the top-level fields it actually saw, so a shape change is diagnosable.
  assert.throws(() => parseOpencode({ data: { rolling: { status: 'ok', percent: 10 } } }), /顶层字段：data/, 'the error reports what arrived')
  // A flat payload is still accepted, in case the wrapper ever goes away.
  const flat = parseOpencode({ rolling: { status: 'ok', percent: 25, resetsAt: '2026-12-05T18:00:00Z' } })
  assert.equal(flat.pools[0].windows[0].remainingPercent, 75, 'a flat payload still parses')
  // A nested `usage` wins over a same-named top-level key.
  const nested = parseOpencode({ usage: { rolling: { status: 'ok', percent: 10 } }, rolling: { status: 'ok', percent: 90 } })
  assert.equal(nested.pools[0].windows[0].remainingPercent, 90, 'usage takes precedence')
  // One usable window is still worth showing.
  const partial = parseOpencode({ rolling: { status: 'ok', percent: 40, resetsAt: '2026-12-05T18:00:00Z' }, weekly: null })
  assert.equal(partial.pools[0].windows.length, 1)
  assert.equal(partial.pools[0].windows[0].remainingPercent, 60)
  // An unparseable reset time must not break the window.
  const badTime = parseOpencode({ rolling: { status: 'ok', percent: 40, resetsAt: 'not-a-date' } })
  assert.equal(badTime.pools[0].windows[0].resetAt, undefined)
  // Out-of-range percentages are clamped rather than producing a negative remainder.
  assert.equal(parseOpencode({ rolling: { status: 'ok', percent: 140 } }).pools[0].windows[0].remainingPercent, 0)
})
