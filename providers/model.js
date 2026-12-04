export class QuotaError extends Error {
  /**
   * @param code - stable machine-readable reason.
   * @param message - operator-facing explanation.
   * @param debug - sanitized upstream exchange, retained for the debug view.
   */
  constructor(code, message, debug) { super(message); this.code = code; if (debug) this.debug = debug }
}

export function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function windowOf(id, label, { used, total, remaining, usedPercent, resetAt, unit, note } = {}) {
  const percent = number(usedPercent)
  const remainingPercent = percent === undefined
    ? (number(remaining) !== undefined && number(total) > 0 && unit !== '次（接口 usage_count）' ? Math.max(0, remaining / total * 100) : undefined)
    : Math.max(0, Math.min(100, 100 - percent))
  return {
    id, label,
    ...(number(used) !== undefined ? { used } : number(remaining) !== undefined && number(total) !== undefined && unit !== '次（接口 usage_count）' ? { used: Math.max(0, total - remaining) } : {}),
    ...(number(total) === undefined ? {} : { total }),
    ...(number(remaining) === undefined ? {} : { remaining }),
    ...(remainingPercent === undefined ? {} : { remainingPercent }),
    ...(resetAt === undefined || resetAt === null ? {} : { resetAt }),
    ...(unit ? { unit } : {}),
    ...(note ? { note } : {}),
  }
}

export function poolOf(id, label, windows, details) {
  return { id, label, windows, ...(details ? { details } : {}) }
}

export function timestamp(value) {
  if (typeof value === 'number') return new Date(value < 1e12 ? value * 1000 : value).toISOString()
  if (typeof value === 'string' && value) {
    const numeric = Number(value)
    const date = /^\d+$/.test(value) ? new Date(numeric < 1e12 ? numeric * 1000 : numeric) : new Date(value)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
}

/**
 * Redact values whose keys look like secrets before a raw payload leaves the Host.
 * @param value - parsed upstream payload.
 * @returns a structurally similar value with secret-bearing fields masked.
 */
export function redactRaw(value) {
  if (Array.isArray(value)) return value.map(redactRaw)
  if (value === null || typeof value !== 'object') return value
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    out[key] = /(token|secret|password|api[-_]?key|authorization|cookie)/i.test(key) && typeof item === 'string'
      ? `«redacted ${item.length} chars»`
      : redactRaw(item)
  }
  return out
}

/** Raw payloads are forwarded for debugging, so bound their size and depth. */
const RAW_LIMIT = 120000

/**
 * Keep the last fetched payload for the debug view without letting it grow unbounded.
 * @param raw - capture record to store on the snapshot.
 * @returns the raw value, shrunk when it serializes beyond {@link RAW_LIMIT}.
 */
function boundRaw(raw) {
  if (raw === undefined) return undefined
  try {
    const text = JSON.stringify(raw)
    if (text !== undefined && text.length > RAW_LIMIT) return { truncated: true, preview: text.slice(0, RAW_LIMIT) }
  } catch { return { truncated: true, preview: String(raw) } }
  return raw
}

export async function fetchJson(url, headers, timeoutMs = 20000) {
  return sendJson(url, { headers }, timeoutMs)
}

/** POST a JSON body. Volcengine's control-plane quota API only accepts POST. */
export async function fetchJsonPost(url, headers, payload, timeoutMs = 20000) {
  return sendJson(url, { method: 'POST', headers, body: payload }, timeoutMs)
}

async function sendJson(url, init, timeoutMs) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  const text = await response.text()
  if (text.length > 1048576) throw new QuotaError('response-too-large', '额度接口响应超过 1 MiB。')
  let body
  try { body = JSON.parse(text) } catch {
    throw new QuotaError(response.ok ? 'invalid-response' : 'http-error', `额度接口返回非 JSON（HTTP ${response.status}）。`)
  }
  // Attach the exchange for the debug view before any status-based rejection so failures are inspectable too.
  Object.defineProperty(body, '__debug', {
    value: { url, status: response.status, fetchedAt: new Date().toISOString(), body: boundRaw(redactRaw(body)) },
    enumerable: false,
  })
  if (response.status === 401 || response.status === 403) throw new QuotaError('unauthorized', '凭据无效、已过期或没有套餐查询权限。', body.__debug)
  if (response.status === 429) throw new QuotaError('rate-limited', '供应商限流，请稍后重试。', body.__debug)
  if (!response.ok) throw new QuotaError('http-error', `额度接口请求失败（HTTP ${response.status}）。`, body.__debug)
  return body
}

export function safeError(error) {
  if (error instanceof QuotaError) return { code: error.code, message: error.message }
  if (error?.name === 'TimeoutError') return { code: 'timeout', message: '额度查询超时。' }
  return { code: 'unavailable', message: '无法连接额度服务，请检查网络和供应商接入配置。' }
}
