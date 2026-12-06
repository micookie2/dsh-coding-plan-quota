import { randomUUID } from 'node:crypto'
import s from '@deepseek-ai/schemastery'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { providers, probeKimi, probeVolcano, queryProvider } from './providers/index.js'

export const inject = ['credentials', 'typert', 'configEditor']
export const Config = s.object({
  accounts: s.array(s.object({
    id: s.string(), provider: s.string(), title: s.string(), enabled: s.boolean().default(true),
    credentialRef: s.string(), options: s.dict(s.any()).default({}),
  })).default([]),
  refreshMinutes: s.number().min(1).max(1440).default(5),
  // Whether cards lead with the consumed share instead of the remaining one. Global, not per account:
  // reading a column of cards in one direction is a habit of the reader, not a property of a plan.
  showUsed: s.boolean().default(false),
})

const PACKAGE = 'dsh-subscription-quota'
const secretRef = id => `CODING_PLAN_QUOTA_${id.replace(/[^A-Z0-9]/gi, '_').toUpperCase()}`
const idOf = () => randomUUID().replaceAll('-', '').slice(0, 16)
const validRef = value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)

/**
 * Constrain a requested refresh interval to whole minutes within 1..1440.
 * @param value - raw interval from the form, possibly absent or out of range.
 * @returns a whole number of minutes, or undefined to inherit the plugin default.
 */
function clampMinutes(value) {
  const minutes = Number(value)
  if (!Number.isFinite(minutes)) return undefined
  return Math.min(1440, Math.max(1, Math.round(minutes)))
}

function classify(route, config) {
  const text = `${route} ${config.baseURL ?? ''} ${config.apiKeyEnv ?? ''}`.toLowerCase()
  const base = typeof config.baseURL === 'string' ? config.baseURL : ''
  const knownBase = pattern => {
    try { return pattern.test(new URL(base).hostname) } catch { return false }
  }
  if (/(^|\.)minimax\.(cn|io)$/.test(safeHostname(base)) || /(^|\.)minimaxi\.com$/.test(safeHostname(base))) return { provider: 'minimax', region: /minimax\.io|minimaxi\.com/.test(text) ? 'global' : 'cn' }
  if (knownBase(/(^|\.)kimi\.(com|ai)$/)) return { provider: 'kimi', region: /kimi\.ai/.test(text) ? 'global' : 'cn' }
  if (knownBase(/(^|\.)bigmodel\.cn$/) || knownBase(/^api\.z\.ai$/)) return { provider: 'glm', region: /api\.z\.ai/.test(text) ? 'global' : 'cn' }
  if (knownBase(/(^|\.)volces\.com$/)) {
    // DSH routes an Agent Plan and a Coding Plan entry to distinct data-plane paths; they share the
    // same AK/SK, so without this split both cards would show whichever plan answered first.
    if (/\/api\/coding/.test(text) || /coding/i.test(text)) return { provider: 'volcano', options: { product: 'coding-plan', auth: 'cli' } }
    if (/\/api\/plan/.test(text) || /agent/i.test(text)) return { provider: 'volcano', options: { product: 'agent-plan', auth: 'cli' } }
    return { provider: 'volcano', options: { product: 'auto', auth: 'cli' } }
  }
  if (!base && /^(glm|zai|zhipu|kimi|minimax)$/i.test(route)) return { provider: route === 'zai' || route === 'zhipu' ? 'glm' : route, region: 'cn' }
}

function safeHostname(value) {
  try { return new URL(value).hostname } catch { return '' }
}

export class CodingPlanQuotaService extends TypertRemoteService {
  constructor(ctx, config) {
    super(ctx, 'codingPlanQuota')
    this.config = config
    this.snapshots = new Map()
    this.inflight = new Map()
  }

  accountViews() {
    return this.config.accounts.map(account => ({ id: account.id, provider: account.provider, title: account.title,
      enabled: account.enabled !== false, options: account.options ?? {}, credentialRef: account.credentialRef,
      refreshMinutes: account.refreshMinutes,
      credentialSource: account.credentialRef?.startsWith('CODING_PLAN_QUOTA_') ? 'plugin' : account.credentialRef ? 'dsh' : 'local' }))
  }

  async discover() {
    const rows = []
    let configuration
    try { configuration = this.ctx.configEditor.configuration() } catch (error) {
      this.ctx.logger.warn(`[subscription-quota] discover unavailable: ${error.message}`)
      return rows
    }
    for (const { entry, inherited } of configuration) {
      const configs = entry.name === '@deepseek-ai/dsh-llm-pi-ai/provider' ? [[entry.config?.provider ?? entry.options.id, inherited]]
        : entry.name === '@deepseek-ai/dsh-llm-pi-ai' ? Object.entries(inherited.providers ?? {}) : []
      for (const [route, config] of configs) {
        if (!config || !validRef(config.apiKeyEnv)) continue
        const match = classify(route, config)
        if (!match) continue
        const info = await this.ctx.credentials.describe(config.apiKeyEnv)
        rows.push({ id: `dsh-${route}`, route, title: config.displayName || route, ...match,
          credentialRef: config.apiKeyEnv, configured: info.configured, masked: info.masked,
          imported: this.config.accounts.some(account => account.provider === match.provider && account.credentialRef === config.apiKeyEnv) })
      }
    }
    return rows
  }

  async list() {
    this.ctx.logger.info('[subscription-quota] list:start')
    const discovered = await this.discover()
    const accounts = this.accountViews()
    this.ctx.logger.info(`[subscription-quota] list:done accounts=${accounts.length} discovered=${discovered.length}`)
    return { accounts, discovered, refreshMinutes: this.config.refreshMinutes,
      showUsed: this.config.showUsed === true,
      snapshots: accounts.map(account => this.snapshots.get(account.id) ?? { accountId: account.id, status: 'idle', pools: [] }) }
  }

  async probe() {
    const [kimi, volcano] = await Promise.all([probeKimi(), probeVolcano()])
    return { kimi, volcano }
  }

  async credential(account) {
    // The arkcli mode keeps no secret here; the Access Key mode stores AK/SK in the credential store.
    if (account.provider === 'volcano' && (account.options?.auth || (account.credentialRef ? 'aksk' : 'cli')) === 'cli') return undefined
    if (account.credentialRef) return (await this.ctx.credentials.resolve(account.credentialRef))?.value
  }

  async refresh(request) {
    // `enabled: false` means "do not poll this account on a timer". It must not fence the manual
    // path: the panel's 刷新 button sends an explicit id and expects it to be honoured, and a
    // paused account still needs to be checkable (and is the one most likely to need checking).
    // Only the scheduled sweep, which passes no id, skips disabled accounts.
    const selected = this.config.accounts.filter(account =>
      (request.accountId ? account.id === request.accountId : account.enabled !== false))
    const results = await Promise.all(selected.map(async account => {
      if (this.inflight.has(account.id)) return this.inflight.get(account.id)
      const task = (async () => {
        const previous = this.snapshots.get(account.id)
        const result = await queryProvider(account, await this.credential(account))
        const snapshot = { accountId: account.id, ...result,
          ...(result.status === 'error' && previous?.status === 'ok' ? { pools: previous.pools, plan: previous.plan, lastSuccessAt: previous.fetchedAt, stale: true, debug: result.debug ?? previous.debug } : {}) }
        this.snapshots.set(account.id, snapshot)
        return snapshot
      })().finally(() => this.inflight.delete(account.id))
      this.inflight.set(account.id, task)
      return task
    }))
    return { snapshots: results }
  }

  /**
   * Query one provider with the values currently in the form, writing nothing.
   *
   * This backs the form's 测试 button: it lets an Access Key or API key be checked before it is
   * persisted, instead of saving first and discovering the failure in the card.
   */
  async testAccount(request) {
    const provider = providers[request.account.provider]
    if (!provider) return { ok: false, message: '不支持的 Provider。' }
    const existing = request.account.id ? this.config.accounts.find(item => item.id === request.account.id) : undefined
    // Editing an account without retyping the secret still tests the stored one.
    let secret = request.secret
    if (!secret && existing?.credentialRef) secret = (await this.ctx.credentials.resolve(existing.credentialRef))?.value
    const account = { ...request.account, id: request.account.id ?? 'test',
      options: request.account.options ?? {}, credentialRef: existing?.credentialRef }
    const result = await queryProvider(account, secret)
    // `debug` carries the redacted upstream payload; without it the panel's 原始返回 showed only this
    // envelope, so a provider whose shape differs could not be diagnosed from the UI.
    return { ok: result.status === 'ok', status: result.status, plan: result.plan,
      pools: result.pools, error: result.error, fetchedAt: result.fetchedAt, debug: result.debug }
  }

  /**
   * Persist a plugin-wide display preference.
   *
   * Written through the same config row as the accounts, so it survives a reload and needs no
   * credential handling. Returns the stored value so the caller can read back what was accepted
   * instead of assuming the write matched the request.
   */
  async saveSettings(request) {
    const entry = this.entry()
    if (!entry) return { ok: false, message: '找不到插件配置行，请重启 DSH 后重试。' }
    // Undefined means "leave it alone": a caller that only knows about one field must not reset the
    // others by omission.
    const next = typeof request.showUsed === 'boolean' ? request.showUsed : this.config.showUsed === true
    try {
      await this.ctx.configEditor.edit(entry, current => ({ ...current, showUsed: next }))
      return { ok: true, showUsed: next }
    } catch (error) {
      return { ok: false, message: `设置保存失败：${error.message}` }
    }
  }

  async saveAccount(request) {
    const provider = providers[request.account.provider]
    if (!provider) return { ok: false, message: '不支持的 Provider。' }
    if (!request.account.title?.trim()) return { ok: false, message: '账号名称不能为空。' }
    // Compute the id first: the initializer below must not read `account` while it is still in its TDZ,
    // which previously threw "Cannot access 'account' before initialization" on every create.
    const id = request.account.id || idOf()
    const existing = this.config.accounts.find(item => item.id === id)
    const account = { ...request.account, id, title: request.account.title.trim(),
      credentialRef: validRef(request.account.credentialRef) ? request.account.credentialRef
        : existing?.credentialRef,
      options: request.account.options ?? {}, enabled: request.account.enabled !== false,
      refreshMinutes: clampMinutes(request.account.refreshMinutes) }
    const entry = this.entry()
    if (!entry) return { ok: false, message: '找不到插件配置行，请重启 DSH 后重试。' }
    const ref = secretRef(account.id)
    const previousCredential = await this.ctx.credentials.resolve(ref)
    if (request.secret?.trim()) {
      account.credentialRef = secretRef(account.id)
      await this.ctx.credentials.set(account.credentialRef, request.secret.trim())
    }
    try {
      await this.ctx.configEditor.edit(entry, current => {
 // Never treat the freshly read value as the whole truth: right after a reload the entry's config
        // can still be empty, and writing only the new row would erase every account already stored.
        const persisted = Array.isArray(current.accounts) ? current.accounts : []
        const known = Array.isArray(this.config?.accounts) ? this.config.accounts : []
        const merged = persisted.slice()
        for (const row of known) {
          if (row && row.id && !merged.some(existing => existing.id === row.id)) merged.push(row)
        }
        const index = merged.findIndex(item => item.id === account.id)
        return { ...current, accounts: index < 0 ? [...merged, account] : merged.map((item, i) => i === index ? account : item) }
      })
      return { ok: true, id: account.id }
    } catch (error) {
      if (request.secret?.trim()) {
        if (previousCredential) await this.ctx.credentials.set(ref, previousCredential.value)
        else await this.ctx.credentials.unset(ref)
      }
      return { ok: false, message: `配置保存失败：${error.message}` }
    }
  }

  /**
   * Resolve the Loader entry that owns this plugin's configuration.
   *
   * `this.ctx.fiber.entry` is not dependable here: inside the injected scope it resolved to the
   * enclosing composition row, so writes landed on an unrelated row while this plugin's own row
   * stayed untouched -- which is why deletions appeared to do nothing.
   * @returns the addressable entry for this plugin, or undefined when none matches.
   */
  entry() {
    const entries = this.ctx.configEditor.entries()
    return entries.find(candidate => candidate.options.name === PACKAGE)
      ?? entries.find(candidate => candidate.options.id === 'subscription-quota')
  }

  async removeAccount(request) {
    const account = this.config.accounts.find(item => item.id === request.id)
    if (!account) return { ok: false, message: '账号不存在或配置已更新，请刷新。' }
    const entry = this.entry()
    if (!entry) return { ok: false, message: '找不到插件配置行，请重启 DSH 后重试。' }
    try {
      // Persist the row removal first. If this write is refused, the credential must survive so the
      // account stays usable; the previous order dropped the key and then failed to save the removal.
      await this.ctx.configEditor.edit(entry, current => ({
        ...current,
        accounts: (current.accounts ?? []).filter(item => item.id !== request.id),
      }))
    } catch (error) {
      return { ok: false, message: `删除失败：${error.message}` }
    }
    this.snapshots.delete(request.id)
    if (account.credentialRef?.startsWith('CODING_PLAN_QUOTA_')) {
      try { await this.ctx.credentials.unset(account.credentialRef) } catch (error) {
        this.ctx.logger.warn(`[subscription-quota] credential cleanup failed: ${error.message}`)
      }
    }
    return { ok: true }
  }

  async importAccount(request) {
    const item = (await this.discover()).find(row => row.route === request.route)
    if (!item) return { ok: false, message: 'DSH 模型账号已变化，请重新扫描。' }
    return this.saveAccount({ account: { provider: item.provider, title: item.title, credentialRef: item.credentialRef,
      options: { ...(item.region ? { region: item.region } : {}), ...(item.options ?? {}) } } })
  }
}

export function apply(ctx, config) { return new CodingPlanQuotaService(ctx, config) }
