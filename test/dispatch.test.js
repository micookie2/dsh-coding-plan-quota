import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { CodingPlanQuotaService } from '../index.js'
import { TYPERT } from '../typert.js'

test('Host gateway dispatch finds the service binding and resolves list()', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  new TypertRegistry(ctx)
  ctx.effect(() => ctx.typert.register(TYPERT))
  ctx.provide('credentials', { describe: async () => ({ configured: false, writable: true }), resolve: async () => undefined, set: async () => {}, unset: async () => {} })
  ctx.provide('configEditor', { configuration: () => [], edit: async () => {} })
  new CodingPlanQuotaService(ctx, { accounts: [], refreshMinutes: 5 })

  const descriptor = ctx.typert.local.get('codingPlanQuota/list')
  assert.ok(descriptor, 'strict descriptor must be registered for the Host endpoint')
  assert.equal(descriptor.service, 'codingPlanQuota')
  assert.equal(descriptor.namespace, 'codingPlanQuota')
  assert.equal(descriptor.method, 'list')

  const receiver = ctx.get('codingPlanQuota')
  assert.ok(receiver, 'service must be reachable by its Cordis key')
  assert.equal(receiver.typertRemote.serviceKey, 'codingPlanQuota')
  assert.equal(receiver.typertRemote.namespace, 'codingPlanQuota')

  const result = await receiver.list()
  assert.deepEqual(result.accounts, [])
  assert.deepEqual(result.discovered, [])
  assert.equal(result.refreshMinutes, 5)
})
