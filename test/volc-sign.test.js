import test from 'node:test'
import assert from 'node:assert/strict'
import { signVolcRequest, volcDate, volcError, parseVolcAgentPlan, parseVolcCodingPlan } from '../providers/volc-sign.js'
import { fetchVolcanoOpenApi, volcKeys } from '../providers/index.js'

const KEYS = { accessKey: 'AKLTtest0000000000000000000000', secretKey: 'c2VjcmV0LXRlc3Qta2V5' }
const FIXED = new Date('2026-12-04T06:41:00Z')

test('The Volcengine signature matches the reference implementation byte for byte', () => {
  // Reference value produced independently by the official-style Python signer
  // (docs.volcengine.com signature-method) for the same inputs and X-Date.
  const expected = 'HMAC-SHA256 Credential=AKLTtest0000000000000000000000/20261204/cn-beijing/ark/request, '
    + 'SignedHeaders=content-type;host;x-content-sha256;x-date, '
    + 'Signature=d03307c9ef3af9550cedc80a6a5df2aa9d671646652740b142cd7e128e55a94d'
  const request = signVolcRequest({ ...KEYS, action: 'GetCodingPlanUsage', date: FIXED })
  assert.equal(request.headers.authorization, expected)
  assert.equal(request.headers['x-date'], '20261204T064100Z')
  assert.equal(request.url, 'https://open.volcengineapi.com/?Action=GetCodingPlanUsage&Region=cn-beijing&Version=2024-01-01')
  // sha256("{}") - the payload hash is part of the signed material.
  assert.equal(request.headers['x-content-sha256'], '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a')
})

test('The signature covers the action, so two actions never share one', () => {
  const coding = signVolcRequest({ ...KEYS, action: 'GetCodingPlanUsage', date: FIXED })
  const agent = signVolcRequest({ ...KEYS, action: 'GetAFPUsage', date: FIXED })
  assert.notEqual(coding.headers.authorization, agent.headers.authorization)
  assert.match(agent.headers.authorization, /Signature=[0-9a-f]{64}$/)
  assert.match(agent.url, /Action=GetAFPUsage/)
})

test('X-Date is formatted the way the gateway requires', () => {
  assert.equal(volcDate(new Date('2026-01-02T03:04:05.678Z')), '20260102T030405Z')
})

test('Agent Plan AFP figures become absolute windows', () => {
  const pools = parseVolcAgentPlan({
    Result: {
      AFPFiveHour: { Quota: '1000', Used: '250', ResetTime: 1764000000000 },
      AFPWeekly: { Quota: '50000', Used: '12500', ResetTime: 1764000000000 },
      AFPMonthly: { Quota: '200000', Used: '50000' },
    },
  })
  assert.equal(pools.length, 1)
  assert.equal(pools[0].id, 'agent-plan')
  assert.deepEqual(pools[0].windows.map(window => window.label), ['5 小时', '每周', '每月'])
  const first = pools[0].windows[0]
  assert.equal(first.used, 250, 'Quota/Used arrive as strings and must be numbers')
  assert.equal(first.total, 1000)
  assert.equal(first.resetAt, 1764000000000)
})

test('Coding Plan percentages become windows and seconds become milliseconds', () => {
  const pools = parseVolcCodingPlan({
    Result: { QuotaUsage: [
      { Level: 'session', Percent: 43, ResetTimestamp: 1764000000 },
      { Level: 'weekly', Percent: 56 },
    ] },
  })
  assert.equal(pools.length, 1)
  assert.equal(pools[0].id, 'coding-plan')
  assert.equal(pools[0].windows[0].usedPercent, 43)
  assert.equal(pools[0].windows[0].label, '会话')
  assert.equal(pools[0].windows[0].resetAt, 1764000000000, 'seconds are scaled to milliseconds')
  assert.equal(pools[0].windows[1].label, '每周')
})

test('An empty Result means no subscription rather than an empty card', () => {
  assert.deepEqual(parseVolcAgentPlan({ Result: {} }), [])
  assert.deepEqual(parseVolcCodingPlan({ Result: { QuotaUsage: [] } }), [])
  assert.deepEqual(parseVolcAgentPlan({}), [])
})

test('The gateway error envelope is recognised', () => {
  const error = volcError({ ResponseMetadata: { Error: { Code: 'InvalidAccessKey', Message: 'bad key' } } })
  assert.deepEqual(error, { code: 'InvalidAccessKey', message: 'bad key' })
  assert.equal(volcError({ Result: {} }), undefined)
})

test('A credential must hold both halves', () => {
  assert.deepEqual(volcKeys('AKLTabc\nsecret123'), { accessKey: 'AKLTabc', secretKey: 'secret123' })
  assert.throws(() => volcKeys('AKLTabc'), /需要 Access Key ID 和 Secret Access Key/)
  assert.throws(() => volcKeys(''), /需要 Access Key ID 和 Secret Access Key/)
  assert.throws(() => volcKeys(undefined), /需要 Access Key ID 和 Secret Access Key/)
})

/** Replace global fetch for one test and record what was sent. */
async function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    const { status = 200, body } = handler(url, init)
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) }
  }
  try { return { result: await run(), calls } } finally { globalThis.fetch = original }
}

test('The Access Key path posts a signed request and normalises the answer', async () => {
  const { result, calls } = await withFetch(
    () => ({ body: { ResponseMetadata: {}, Result: { QuotaUsage: [{ Level: 'session', Percent: 43, ResetTimestamp: 1764000000 }] } } }),
    () => fetchVolcanoOpenApi('coding-plan', KEYS),
  )
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.body, '{}')
  assert.match(calls[0].url, /Action=GetCodingPlanUsage/)
  assert.match(calls[0].init.headers.authorization, /^HMAC-SHA256 Credential=AKLT/)
  assert.equal(result.pools.length, 1)
  assert.equal(result.pools[0].windows[0].remainingPercent, 57, 'the API reports used percent')
  assert.equal(result.pools[0].windows[0].unit, undefined, 'Coding Plan has no absolute figures')
})

test('Auto mode reports whichever plans the key actually holds', async () => {
  const { result, calls } = await withFetch(
    url => (url.includes('GetCodingPlanUsage')
      ? { body: { Result: { QuotaUsage: [{ Level: 'monthly', Percent: 10 }] } } }
      : { body: { Result: { AFPFiveHour: { Quota: '1000', Used: '250' } } } }),
    () => fetchVolcanoOpenApi('auto', KEYS),
  )
  assert.equal(calls.length, 2, 'auto tries both plan families')
  assert.equal(result.pools.length, 2)
  assert.deepEqual(result.pools.map(pool => pool.id), ['coding-plan', 'agent-plan'])
  assert.equal(result.pools[1].windows[0].unit, 'AFP')
  assert.match(result.plan, /2 个套餐/)
})

test('A key without any subscription is reported honestly', async () => {
  await withFetch(
    () => ({ body: { ResponseMetadata: {}, Result: { QuotaUsage: [] } } }),
    async () => {
      await assert.rejects(() => fetchVolcanoOpenApi('coding-plan', KEYS), /没有生效的 Coding Plan 订阅/)
    },
  )
})

test('A denied key surfaces the gateway message instead of a blank card', async () => {
  await withFetch(
    () => ({ status: 403, body: { ResponseMetadata: { Error: { Code: 'InvalidAccessKey', Message: 'Access Key 不存在' } } } }),
    async () => {
      await assert.rejects(() => fetchVolcanoOpenApi('coding-plan', KEYS), /凭据无效|InvalidAccessKey/)
    },
  )
})
