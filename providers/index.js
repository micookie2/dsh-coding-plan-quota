import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { QuotaError, fetchJson, fetchJsonPost, poolOf, safeError, timestamp, windowOf } from './model.js'
import { parseVolcAgentPlan, parseVolcCodingPlan, signVolcRequest, volcError } from './volc-sign.js'

const exec = promisify(execFile)
const labels = { session: '5 小时', weekly: '每周', monthly: '每月' }

/**
 * OpenCode Go reports three rolling windows and nothing else: `rolling`, `weekly` and `monthly`, each
 * `{ status: 'ok' | 'rate-limited', percent, resetsAt }`. `percent` is the share already consumed —
 * the window is exhausted at 100 — so the panel's remaining figure is `100 - percent`.
 *
 * Shape and semantics follow the OpenCode Go client this machine already runs (dsh-opencode-go
 * 0.5.3): it reads `${baseURL}/usage` with `Authorization: Bearer`, and treats `percent >= 100` or
 * `status: 'rate-limited'` as exhausted. No live call was made from here.
 */
export function parseOpencode(body) {
  // The upstream wraps the windows in `usage`: the installed Go client reads `body.usage` and spreads
  // it before validating. Reading them off the top level is what made the first live attempt fail
  // with "缺少 rolling / weekly / monthly". A flat payload is still accepted, so a future change that
  // drops the wrapper does not break the panel.
  const source = body && typeof body === 'object' && body.usage && typeof body.usage === 'object' ? body.usage : body
  const windows = []
  for (const [key, label] of [['rolling', '5 小时'], ['weekly', '每周'], ['monthly', '每月']]) {
    const row = source?.[key]
    if (!row || typeof row !== 'object') continue
    if (typeof row.percent !== 'number' || !Number.isFinite(row.percent)) continue
    windows.push(windowOf(key, label, {
      usedPercent: row.percent,
      resetAt: timestamp(row.resetsAt),
      note: row.status === 'rate-limited' ? '当前窗口已限流' : undefined,
    }))
  }
  if (windows.length === 0) {
    const seen = body && typeof body === 'object' ? Object.keys(body).join(', ') || '(空对象)' : String(body)
    throw new QuotaError('invalid-response', `OpenCode 响应中缺少 rolling / weekly / monthly 配额窗口（顶层字段：${seen}）。`)
  }
  return { plan: 'OpenCode Go', pools: [poolOf('opencode-go', 'OpenCode Go', windows)], debug: body.__debug }
}

export function parseGlm(body) {
  if (body.success === false || (body.code >= 1000 && body.code <= 1004)) throw new QuotaError('unauthorized', 'GLM API Key 无效或已过期。')
  if (!Array.isArray(body.data?.limits)) throw new QuotaError('invalid-response', 'GLM 响应中缺少 limits。')
  const windows = body.data.limits.map((item, index) => {
    const hours = item.unit === 3 && item.number === 5
    const weekly = item.unit === 6
    const id = hours ? 'session' : weekly ? 'weekly' : `${String(item.type).toLowerCase()}-${index}`
    return windowOf(id, hours ? '5 小时' : weekly ? '每周' : item.type === 'TIME_LIMIT' ? 'MCP / 工具' : '额度窗口', {
      used: item.currentValue, remaining: item.remaining, total: item.usage,
      ...(typeof item.remaining === 'number' ? {} : { usedPercent: item.percentage }), resetAt: timestamp(item.nextResetTime),
      unit: item.type === 'CREDIT_LIMIT' || (hours && item.type === 'TOKENS_LIMIT') ? '积分' : '次',
      note: hours && !item.nextResetTime ? '按各次消耗滚动恢复' : undefined,
    })
  })
  return { plan: body.data.level || 'GLM Coding Plan', pools: [poolOf('coding', 'Coding Plan', windows)], debug: body.__debug }
}

export function parseMinimax(body) {
  if (body.base_resp?.status_code === 1004) throw new QuotaError('unauthorized', 'MiniMax 订阅 Key 无效。')
  if (body.base_resp?.status_code) throw new QuotaError('provider-error', `MiniMax：${body.base_resp.status_msg || body.base_resp.status_code}`)
  if (!Array.isArray(body.model_remains)) throw new QuotaError('invalid-response', 'MiniMax 响应中缺少 model_remains。')
  const active = body.model_remains.filter(item => item.current_interval_status !== 3 && item.current_weekly_status !== 3
    && (item.current_interval_status !== undefined || item.current_weekly_status !== undefined
      || item.current_interval_total_count > 0 || item.current_weekly_total_count > 0))
  const groups = new Map()
  for (const item of active) {
    const key = [item.current_interval_total_count, item.current_interval_usage_count, item.current_interval_remaining_percent,
      item.current_weekly_total_count, item.current_weekly_usage_count, item.current_weekly_remaining_percent,
      item.end_time, item.weekly_end_time].join(':')
    const entry = groups.get(key) ?? { item, models: [] }
    if (item.model_name) entry.models.push(item.model_name)
    groups.set(key, entry)
  }
  const pools = [...groups.values()].map(({ item, models }, index) => {
    const windows = []
    const percent = item.current_interval_remaining_percent
    if (item.current_interval_total_count || percent !== undefined) windows.push(windowOf('session', '5 小时', {
      ...(percent === undefined ? { total: item.current_interval_total_count, remaining: item.current_interval_usage_count, unit: '次（接口 usage_count）' } : { usedPercent: 100 - percent }),
      resetAt: timestamp(item.end_time), note: item.end_time ? undefined : '按各次消耗滚动恢复',
    }))
    if (item.current_weekly_total_count || item.current_weekly_remaining_percent !== undefined) windows.push(windowOf('weekly', '每周', {
      ...(item.current_weekly_remaining_percent === undefined ? { total: item.current_weekly_total_count, remaining: item.current_weekly_usage_count, unit: '次（接口 usage_count）' } : { usedPercent: 100 - item.current_weekly_remaining_percent }),
      resetAt: timestamp(item.weekly_end_time),
    }))
    return poolOf(`pool-${index}`, models.length > 1 ? `共享额度（${models.length} 个模型）` : models[0] || 'Coding Plan', windows, models.join('、'))
  })
  return { plan: 'MiniMax M Plan', pools, debug: body.__debug }
}

export function parseKimi(body) {
  const usages = body.usages && typeof body.usages === 'object' ? body.usages : null
  const windows = []
  if (usages) {
    for (const [field, id] of [['limit_5h', 'session'], ['limit_7d', 'weekly'], ['limit_month_total', 'monthly'], ['limit_month_code', 'monthly-code']]) {
      const item = usages[field]
      if (!item) continue
      windows.push(windowOf(id, labels[id] || 'Coding 月额度', {
        usedPercent: Number(item.used_ratio) <= 1 ? item.used_ratio * 100 : item.used_ratio,
        resetAt: timestamp(item.reset_time),
      }))
    }
  } else {
    if (body.usage) windows.push(windowOf('weekly', '每周', { usedPercent: Number(body.usage.used ?? 0) / Number(body.usage.limit || 100) * 100, resetAt: timestamp(body.usage.resetTime) }))
    for (const [index, item] of (body.limits ?? []).entries()) windows.push(windowOf(`limit-${index}`, item.duration === 300 ? '5 小时' : '额度窗口', { usedPercent: Number(item.used ?? 0) / Number(item.limit || 100) * 100, resetAt: timestamp(item.resetTime) }))
  }
  if (!windows.length) throw new QuotaError('invalid-response', 'Kimi 返回了未识别的额度结构，请更新适配器。')
  return { plan: 'Kimi Code', pools: [poolOf('coding', 'Kimi 会员共享额度', windows)], debug: body.__debug }
}

export const VOLCANO_PRODUCTS = {
  'agent-plan': { label: 'Agent Plan', edition: 'personal', unit: 'AFP' },
  'coding-plan': { label: 'Coding Plan', edition: 'personal' },
  'agent-plan-team': { label: 'Agent Plan 团队版', edition: 'team', unit: 'AFP' },
  'coding-plan-team': { label: 'Coding Plan 团队版', edition: 'team' },
}
const VOLCANO_PERIOD_LABELS = { '5h': '5 小时', session: '会话', daily: '每日', weekly: '每周', monthly: '每月' }

/**
 * Normalise `arkcli usage plan` output.
 *
 * Shape (official ark-cli skill reference): `{ viewer, items[] }` where each item carries
 * `product`, `edition`, `tier`, `subscribed`, `periods[]`, optional `seat_id` / `updated_at` / `error`.
 * `periods[].percent` is the USED percentage (0-100). Agent Plan additionally reports absolute
 * `used` / `total` in AFP; Coding Plan omits them, so only the percentage is trustworthy there.
 */
export function parseVolcano(body, options = {}) {
  const items = Array.isArray(body?.items) ? body.items : body ? [body] : []
  const wanted = options.product && options.product !== 'auto' ? options.product : undefined
  const relevant = wanted ? items.filter(row => row?.product === wanted) : items
  const subscribed = relevant.filter(row => row && row.subscribed !== false && Array.isArray(row.periods))

  // A bucket can be subscribed yet carry a per-bucket `error` with no periods (for example a team
  // plan whose caller has no bound seat). Rendering that as an empty card would look like "no quota",
  // so it is reported as a failure instead.
  const usable = subscribed.filter(row => row.periods.length > 0)
  if (!usable.length) {
    const failure = subscribed.find(row => row.error) || relevant.find(row => row && row.error)
    if (failure) throw new QuotaError('cli-error', `arkcli 查询失败：${failure.error}`)
    const label = wanted ? VOLCANO_PRODUCTS[wanted]?.label || wanted : 'Agent Plan / Coding Plan'
    throw new QuotaError('not-subscribed', `当前身份没有生效的 ${label} 订阅。`)
  }

  const pools = usable.map((row, index) => {
    const meta = VOLCANO_PRODUCTS[row.product] || { label: row.product || '订阅' }
    const windows = row.periods.map((period, position) => {
      const percent = typeof period.percent === 'number' ? period.percent : undefined
      return windowOf(period.label || `period-${position}`, VOLCANO_PERIOD_LABELS[period.label] || period.label || '额度窗口', {
        used: typeof period.used === 'number' ? period.used : undefined,
        total: typeof period.total === 'number' ? period.total : undefined,
        unit: meta.unit,
        ...(percent === undefined ? {} : { usedPercent: percent }),
        resetAt: timestamp(period.reset_at),
      })
    })
    const details = [
      { label: '产品', value: row.product || '未知' },
      row.edition ? { label: '版本', value: row.edition === 'team' ? '团队版' : '个人版' } : null,
      row.tier ? { label: '档位', value: row.tier } : null,
      row.seat_id ? { label: '席位', value: row.seat_id } : null,
      row.updated_at ? { label: '接口更新时间', value: timestamp(row.updated_at) } : null,
      meta.unit ? { label: '计量单位', value: meta.unit } : { label: '计量单位', value: '仅百分比（后端不下发绝对值）' },
      row.error ? { label: '该套餐错误', value: row.error } : null,
    ].filter(Boolean)
    return poolOf(row.product || `volcano-${index}`, `${meta.label}${row.tier ? ` · ${row.tier}` : ''}`, windows, details)
  })

  const plan = pools.length === 1
    ? `火山 ${VOLCANO_PRODUCTS[usable[0].product]?.label || '订阅'}`
    : `火山方舟 · ${pools.length} 个套餐`
  return {
    plan,
    pools,
    debug: { source: 'arkcli usage plan', fetchedAt: new Date().toISOString(), body },
  }
}

function kimiCredentialFiles() {
  if (process.env.KIMI_CODE_CREDENTIALS_PATH) return [process.env.KIMI_CODE_CREDENTIALS_PATH]
  const home = process.env.KIMI_CODE_HOME || join(homedir(), '.kimi-code')
  return [join(home, 'credentials', 'kimi-code.json'), join(homedir(), '.kimi', 'credentials', 'kimi-code.json')]
}

export async function probeKimi() {
  if (process.env.KIMI_TOKEN) return { configured: true, hint: '使用 KIMI_TOKEN' }
  for (const file of kimiCredentialFiles()) {
    let body
    try { body = JSON.parse(await readFile(file, 'utf8')) } catch { continue }
    const value = body.access_token ?? body.accessToken
    if (!value) continue
    if (body.expires_at && Number(body.expires_at) * 1000 < Date.now()) return { configured: false, hint: '登录态已过期，请重新执行 kimi login' }
    return { configured: true, hint: '已检测到 Kimi Code 登录态' }
  }
  return { configured: false, hint: '未找到登录态，请先执行 kimi login' }
}

export async function probeVolcano() {
  try {
    await exec('arkcli', ['--version'], { timeout: 10000, maxBuffer: 65536, env: process.env })
    return { configured: true, hint: '已检测 arkcli' }
  } catch (error) {
    if (error.code === 'ENOENT') return { configured: false, hint: '未安装 arkcli，请先安装并执行 arkcli auth login volc-sso' }
    return { configured: false, hint: 'arkcli 已安装但不可用，请检查登录状态' }
  }
}

async function kimiCredential(explicit) {
  if (explicit?.value) return explicit.value
  if (process.env.KIMI_TOKEN) return process.env.KIMI_TOKEN
  let body
  for (const file of kimiCredentialFiles()) {
    try { body = JSON.parse(await readFile(file, 'utf8')); break } catch { /* try the next supported CLI generation */ }
  }
  if (!body) throw new QuotaError('missing-credential', '未找到 Kimi Code 登录态，请先运行 kimi login 或配置访问令牌。')
  const value = body.access_token ?? body.accessToken
  if (!value) throw new QuotaError('missing-credential', 'Kimi Code 凭据中没有 access token。')
  if (body.expires_at && Number(body.expires_at) * 1000 < Date.now()) throw new QuotaError('unauthorized', 'Kimi Code 登录态已过期，请重新运行 kimi login。插件不会替你刷新令牌。')
  return value
}

/**
 * Volcengine quota lives on the control plane: an Access Key pair plus an HMAC-SHA256 signature.
 * An ARK inference key (`ark-...`, Bearer) is rejected there, which is why this provider asks for
 * AK/SK rather than a token.
 */
const VOLC_ACTIONS = {
  // Agent Plan's action name is documented as GetAFPUsage; the longer alias is tried as a fallback
  // because a couple of community clients use it.
  'coding-plan': [['GetCodingPlanUsage', parseVolcCodingPlan]],
  'agent-plan': [['GetAFPUsage', parseVolcAgentPlan], ['GetAgentPlanAFPUsage', parseVolcAgentPlan]],
}
const VOLC_PRODUCT_LABELS = { 'coding-plan': 'Coding Plan', 'agent-plan': 'Agent Plan' }

/** Credentials are stored as two lines: Access Key ID, then Secret Access Key. */
export function volcKeys(credential) {
  const raw = typeof credential === 'string' ? credential : ''
  const [accessKey = '', secretKey = ''] = raw.split('\n').map(part => part.trim())
  if (!accessKey || !secretKey) {
    throw new QuotaError('unauthorized', '火山方舟需要 Access Key ID 和 Secret Access Key 两项，请在「编辑」里补齐。')
  }
  return { accessKey, secretKey }
}

async function callVolcAction(action, keys) {
  const request = signVolcRequest({ accessKey: keys.accessKey, secretKey: keys.secretKey, action })
  return { body: await fetchJsonPost(request.url, request.headers, request.body), request }
}

async function fetchVolcProduct(product, keys) {
  const attempts = []
  for (const [action, parse] of VOLC_ACTIONS[product] ?? []) {
    const { body } = await callVolcAction(action, keys)
    const error = volcError(body)
    const pools = error ? [] : parse(body)
    attempts.push({ action, error: error?.code, windows: pools.reduce((total, pool) => total + pool.windows.length, 0) })
    // A denied Action may simply not be granted for this key; the next name can still work.
    if (error) continue
    return { pools, action, body, attempts }
  }
  return { pools: [], attempts }
}

const VOLC_UNITS = { 'agent-plan': 'AFP' }

/** Convert a parsed Volcengine pool into the shared window/pool shape. */
function toVolcPool(pool) {
  const unit = VOLC_UNITS[pool.id]
  const windows = pool.windows.map(window => windowOf(window.id, window.label, {
    used: window.used,
    total: window.total,
    usedPercent: window.usedPercent,
    unit,
    resetAt: timestamp(window.resetAt),
  }))
  const details = [
    { label: '产品', value: pool.id },
    unit ? { label: '计量单位', value: unit } : { label: '计量单位', value: '仅百分比（接口不下发绝对值）' },
    { label: '认证方式', value: 'Access Key（HMAC-SHA256 签名）' },
  ]
  return poolOf(pool.id, pool.label, windows, details)
}

export async function fetchVolcanoOpenApi(product, keys) {
  const wanted = product && product !== 'auto' ? [product] : ['coding-plan', 'agent-plan']
  const pools = []
  const debug = []
  let failure
  for (const id of wanted) {
    try {
      const result = await fetchVolcProduct(id, keys)
      pools.push(...result.pools)
      debug.push({ product: id, action: result.action, attempts: result.attempts, body: result.body })
    } catch (error) {
      // An invalid key fails every Action the same way: report it once instead of masking it.
      if (error?.code === 'unauthorized') throw error
      failure ??= error
      debug.push({ product: id, error: safeError(error) })
    }
  }
  if (!pools.length) {
    if (failure) throw failure
    const label = wanted.map(id => VOLC_PRODUCT_LABELS[id] ?? id).join(' / ')
    throw new QuotaError('not-subscribed', `这个 Access Key 名下没有生效的 ${label} 订阅。`)
  }
  const converted = pools.map(toVolcPool)
  const plan = converted.length === 1 ? `火山 ${converted[0].label}` : `火山方舟 · ${converted.length} 个套餐`
  return { plan, pools: converted, debug: { source: 'open.volcengineapi.com', fetchedAt: new Date().toISOString(), requests: debug } }
}

async function volcanoFetch(product) {
  // No --product means the CLI auto-discovers every SKU the caller is subscribed to.
  const args = ['usage', 'plan', '--format', 'json']
  if (product && product !== 'auto') args.push('--product', product)
  try {
    const { stdout } = await exec('arkcli', args, { timeout: 45000, maxBuffer: 4 * 1048576, env: process.env })
    return JSON.parse(stdout)
  } catch (error) {
    if (error.code === 'ENOENT') throw new QuotaError('missing-cli', '需要安装官方 arkcli 并执行 arkcli auth login volc-sso。')
    if (error.killed) throw new QuotaError('timeout', 'arkcli 查询超时。')
    const stderr = String(error.stderr || '').trim().split('\n').pop()
    throw new QuotaError('cli-error', `arkcli 查询失败${stderr ? `：${stderr}` : '，请确认已登录且当前身份拥有对应套餐'}。`)
  }
}

export const providers = {
  glm: {
    name: '智谱 GLM', auth: 'api-key', regions: ['cn', 'global'],
    async fetch(account, credential) {
      if (!credential) throw new QuotaError('missing-credential', '请配置 Coding Plan API Key。')
      const host = account.options?.region === 'global' ? 'https://api.z.ai' : 'https://open.bigmodel.cn'
      return parseGlm(await fetchJson(`${host}/api/monitor/usage/quota/limit`, { authorization: credential, accept: 'application/json' }))
    },
  },
  minimax: {
    name: 'MiniMax', auth: 'api-key', regions: ['cn', 'global'],
    async fetch(account, credential) {
      if (!credential) throw new QuotaError('missing-credential', '请配置 M Plan 订阅 Key，不能使用普通按量 API Key。')
      const host = account.options?.region === 'global' ? 'https://www.minimax.io' : 'https://www.minimax.cn'
      return parseMinimax(await fetchJson(`${host}/v1/token_plan/remains`, { authorization: `Bearer ${credential}`, accept: 'application/json' }))
    },
  },
  kimi: {
    name: 'Kimi Code', auth: 'oauth',
    async fetch(account, credential) {
      const value = await kimiCredential(credential ? { value: credential } : undefined)
      const host = account.options?.region === 'global' ? 'https://api.kimi.ai' : 'https://api.kimi.com'
      return parseKimi(await fetchJson(`${host}/coding/v1/usages`, { authorization: `Bearer ${value}`, accept: 'application/json' }))
    },
  },
  opencode: {
    name: 'OpenCode Go', auth: 'api-key',
    async fetch(account, credential) {
      if (!credential) throw new QuotaError('missing-credential', '请配置 OpenCode Go API Key。')
      return parseOpencode(await fetchJson('https://opencode.ai/inference/go/v1/usage', { authorization: `Bearer ${credential}`, accept: 'application/json' }))
    },
  },
  volcano: {
    name: '火山方舟', auth: 'aksk',
    async fetch(account, credential) {
      const product = account.options?.product || 'auto'
      // Accounts created before the Access Key mode existed have no `auth` and rely on arkcli.
      const mode = account.options?.auth || (account.credentialRef ? 'aksk' : 'cli')
      if (mode === 'cli') return parseVolcano(await volcanoFetch(product), { product })
      return fetchVolcanoOpenApi(product, volcKeys(credential))
    },
  },
}

export async function queryProvider(account, credential) {
  const provider = providers[account.provider]
  if (!provider) throw new QuotaError('unknown-provider', '未注册的额度 Provider。')
  try {
    const data = await provider.fetch(account, credential)
    return { status: 'ok', plan: data.plan, pools: data.pools, debug: data.debug, fetchedAt: new Date().toISOString() }
  } catch (error) {
    return { status: 'error', error: safeError(error), debug: error?.debug, pools: [], fetchedAt: new Date().toISOString() }
  }
}
