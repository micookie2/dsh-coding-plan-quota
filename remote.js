import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const json = () => z.looseObject({})
const account = z.strictObject({
  id: z.string().max(64).optional(),
  provider: z.enum(['glm', 'minimax', 'kimi', 'opencode', 'volcano']),
  title: z.string().trim().min(1).max(80),
  enabled: z.boolean().optional(),
  credentialRef: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
  // The per-account refresh interval the form sends. A strict object that lacked this key rejected
  // every edit once the host ran the strict codec: the field had been added to the form while the
  // host still cached an older, looser manifest, so the mismatch only surfaced after a restart.
  refreshMinutes: z.number().int().min(1).max(1440).optional(),
  // Volcengine accounts also carry the plan family and the auth mode; a strict object that only
  // allowed `region` rejected every one of them.
  options: z.strictObject({
    region: z.enum(['cn', 'global']).optional(),
    product: z.enum(['auto', 'agent-plan', 'coding-plan', 'agent-plan-team', 'coding-plan-team']).optional(),
    auth: z.enum(['aksk', 'cli']).optional(),
  }).optional(),
})
const definition = (name, request, result) => ({
  service: 'codingPlanQuota', invocation: { kind: 'direct' },
  parameters: Object.entries(request).map(([key, schema]) => ({
    name: key, source: 'json',
    codec: { mode: 'strict', typeSymbol: `CodingPlanQuota#${name}:${key}`, create: () => schema, jsonSchema: z.toJSONSchema(schema) },
    strictCodec: { mode: 'strict', typeSymbol: `CodingPlanQuota#${name}:${key}`, create: () => schema, jsonSchema: z.toJSONSchema(schema) },
  })),
  result: { mode: 'strict', typeSymbol: `CodingPlanQuota#${name}:result`, create: () => result, jsonSchema: z.toJSONSchema(result) },
})

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: 'dsh-subscription-quota',
  methods: {
    'codingPlanQuota/list': definition('list', {}, json()),
    'codingPlanQuota/refresh': definition('refresh', { request: z.strictObject({ accountId: z.string().optional() }) }, json()),
    'codingPlanQuota/saveAccount': definition('saveAccount', { request: z.strictObject({ account, secret: z.string().max(8192).optional() }) }, json()),
    'codingPlanQuota/removeAccount': definition('removeAccount', { request: z.strictObject({ id: z.string() }) }, json()),
    'codingPlanQuota/importAccount': definition('importAccount', { request: z.strictObject({ route: z.string().min(1).max(160) }) }, json()),
    'codingPlanQuota/probe': definition('probe', {}, json()),
    // Plugin-wide display preference: lead each card with the consumed share instead of the remaining
    // one. Optional on the wire so a caller can patch one field without restating the others.
    'codingPlanQuota/saveSettings': definition('saveSettings', { request: z.strictObject({ showUsed: z.boolean().optional() }) }, json()),
    // Dry-run the form's current values without saving anything.
    'codingPlanQuota/testAccount': definition('testAccount', { request: z.strictObject({ account, secret: z.string().max(8192).optional() }) }, json()),
  },
}, z)
