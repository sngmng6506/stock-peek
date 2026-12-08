import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNoProDowngrade } from '../scripts/guard-proxy-deploy.mjs'

test('deployment guard permits a Pro source without probing the remote Worker', async () => {
  await assertNoProDowngrade({
    hasLocalPro: true,
    fetchImpl: () => {
      throw new Error('should not call remote')
    }
  })
})

test('deployment guard permits a legacy source only when the live route is absent', async () => {
  await assertNoProDowngrade({
    hasLocalPro: false,
    fetchImpl: async () => new Response('not found', { status: 404 })
  })
})

test('deployment guard blocks removal of existing Pro beta APIs', async () => {
  await assert.rejects(
    assertNoProDowngrade({
      hasLocalPro: false,
      fetchImpl: async () => Response.json({ ok: true, pro: false }, { status: 200 })
    }),
    /Deployment blocked/
  )
})

test('deployment guard fails closed when current Worker status is uncertain', async () => {
  await assert.rejects(
    assertNoProDowngrade({
      hasLocalPro: false,
      fetchImpl: async () => new Response('server unavailable', { status: 503 })
    }),
    /Deployment blocked/
  )
  await assert.rejects(
    assertNoProDowngrade({
      hasLocalPro: false,
      fetchImpl: async () => {
        throw new Error('DNS unavailable')
      }
    }),
    /Cannot verify/
  )
})
