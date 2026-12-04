import { createHash, createHmac } from 'node:crypto'

/**
 * Volcengine control-plane OpenAPI signing (HMAC-SHA256, "V4" style).
 *
 * Subscription quota lives on the control plane, which authenticates with an account Access Key
 * pair and a request signature -- an ARK inference API key (`ark-...`, Bearer) is rejected with
 * InvalidAuthorization. That is why this provider asks for AK/SK instead of a token.
 */

const ALGORITHM = 'HMAC-SHA256'
const DEFAULT_HOST = 'open.volcengineapi.com'
const DEFAULT_REGION = 'cn-beijing'
const DEFAULT_SERVICE = 'ark'
const DEFAULT_VERSION = '2024-01-01'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const hmac = (key, value) => createHmac('sha256', key).update(value).digest()

/** `2026-12-04T06:41:00.000Z` -> `20261204T064100Z` (the only format the gateway accepts). */
export function volcDate(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '')
}

/** Derive the signing key: date -> region -> service -> "request". */
function signingKey(secretKey, shortDate, region, service) {
  return hmac(hmac(hmac(hmac(secretKey, shortDate), region), service), 'request')
}

/**
 * Build a signed request for one Action.
 * @returns the URL, the headers to send, and the exact pieces used, so tests can pin the contract.
 */
export function signVolcRequest({ accessKey, secretKey, action, body = '{}', date = new Date(),
  host = DEFAULT_HOST, region = DEFAULT_REGION, service = DEFAULT_SERVICE, version = DEFAULT_VERSION }) {
  const xDate = volcDate(date)
  const shortDate = xDate.slice(0, 8)
  const payloadHash = sha256(body)
  // Keys must be sorted by name: Action < Region < Version.
  const canonicalQuery = `Action=${action}&Region=${region}&Version=${version}`
  const canonicalHeaders = `content-type:application/json\nhost:${host}\nx-content-sha256:${payloadHash}\nx-date:${xDate}\n`
  const signedHeaders = 'content-type;host;x-content-sha256;x-date'
  const canonicalRequest = ['POST', '/', canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${shortDate}/${region}/${service}/request`
  const stringToSign = [ALGORITHM, xDate, scope, sha256(canonicalRequest)].join('\n')
  const signature = createHmac('sha256', signingKey(secretKey, shortDate, region, service))
    .update(stringToSign).digest('hex')
  return {
    url: `https://${host}/?${canonicalQuery}`,
    body,
    headers: {
      'content-type': 'application/json',
      host,
      'x-content-sha256': payloadHash,
      'x-date': xDate,
      authorization: `${ALGORITHM} Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    canonicalRequest,
    stringToSign,
  }
}

/** Case-insensitive key lookup: the gateway is consistent, but a renamed field must not crash us. */
export function pick(object, ...names) {
  if (!object || typeof object !== 'object') return undefined
  for (const name of names) {
    if (object[name] !== undefined && object[name] !== null) return object[name]
    const hit = Object.keys(object).find(key => key.toLowerCase() === name.toLowerCase())
    if (hit !== undefined && object[hit] !== undefined && object[hit] !== null) return object[hit]
  }
  return undefined
}

/** The gateway wraps errors in `ResponseMetadata.Error`. */
export function volcError(body) {
  const error = pick(pick(body, 'ResponseMetadata', 'response_metadata'), 'Error', 'error')
  if (!error) return undefined
  return { code: String(pick(error, 'Code', 'code') ?? 'unknown'), message: String(pick(error, 'Message', 'message') ?? '') }
}

/** `Quota` / `Used` arrive as strings; `ResetTime` is epoch milliseconds. */
function afpWindow(id, label, node) {
  if (!node || typeof node !== 'object') return undefined
  const total = Number(pick(node, 'Quota', 'Total', 'TotalQuota'))
  const used = Number(pick(node, 'Used', 'UsedQuota', 'Usage'))
  if (!Number.isFinite(total) && !Number.isFinite(used)) return undefined
  return { id, label, total: Number.isFinite(total) ? total : undefined, used: Number.isFinite(used) ? used : undefined,
    resetAt: Number(pick(node, 'ResetTime', 'ResetTimestamp')) || undefined }
}

const AFP_LABELS = { AFPDaily: ['daily', '每日'], AFPFiveHour: ['5h', '5 小时'], AFPWeekly: ['weekly', '每周'], AFPMonthly: ['monthly', '每月'] }

/**
 * Normalise `GetAFPUsage` (Agent Plan): `Result.AFPFiveHour|AFPWeekly|AFPMonthly` with
 * `Quota` / `Used` / `ResetTime`.
 */
export function parseVolcAgentPlan(body) {
  const result = pick(body, 'Result', 'result')
  if (!result || typeof result !== 'object') return []
  const windows = []
  for (const [key, [id, label]] of Object.entries(AFP_LABELS)) {
    const window = afpWindow(id, label, pick(result, key))
    if (window) windows.push(window)
  }
  if (!windows.length) return []
  const tier = pick(result, 'Tier', 'Level', 'PlanTier')
  return [{ id: 'agent-plan', label: `Agent Plan${tier ? ` · ${tier}` : ''}`, windows }]
}

/** `Level` on Coding Plan is `session` / `weekly` / `monthly`. */
const CODING_LABELS = { session: '会话', '5h': '5 小时', daily: '每日', weekly: '每周', monthly: '每月' }

/**
 * Normalise `GetCodingPlanUsage` (Coding Plan): `Result.QuotaUsage[]` with
 * `Level` / `Percent` (USED percentage) / `ResetTimestamp` (epoch seconds).
 */
export function parseVolcCodingPlan(body) {
  const result = pick(body, 'Result', 'result')
  if (!result || typeof result !== 'object') return []
  const rows = pick(result, 'QuotaUsage', 'QuotaUsages', 'Quotas')
  if (!Array.isArray(rows) || !rows.length) return []
  const windows = []
  for (const row of rows) {
    const level = String(pick(row, 'Level', 'Period', 'Label') ?? '').toLowerCase()
    const percent = Number(pick(row, 'Percent', 'Percentage', 'UsedPercent'))
    if (!Number.isFinite(percent)) continue
    const reset = Number(pick(row, 'ResetTimestamp', 'ResetTime'))
    windows.push({
      id: level || `window-${windows.length}`,
      label: CODING_LABELS[level] || level || '额度窗口',
      usedPercent: percent,
      // Coding Plan reports seconds; Agent Plan reports milliseconds.
      resetAt: Number.isFinite(reset) && reset > 0 ? (reset < 1e12 ? reset * 1000 : reset) : undefined,
    })
  }
  if (!windows.length) return []
  const tier = pick(result, 'Level', 'Tier')
  return [{ id: 'coding-plan', label: `Coding Plan${tier ? ` · ${tier}` : ''}`, windows }]
}
