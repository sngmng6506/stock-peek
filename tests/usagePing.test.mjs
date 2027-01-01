import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PING_ASSETS,
  createUsagePing,
  dueSignals,
  localDateKey,
  localWeekKey,
  tenureOf
} from '../src/shared/usagePing.js'

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min)

function harness({ send = async () => true, enabled = true, firstSeen } = {}) {
  const calls = []
  const sent = {}
  const ctx = { now: at(2026, 12, 28), enabled }
  const ping = createUsagePing({
    isEnabled: () => ctx.enabled,
    getState: () => ({
      sent,
      firstSeen: firstSeen || { date: '2026-12-28', legacy: false },
      platform: 'win',
      lang: 'ko'
    }),
    markSent: (slot, period) => (sent[slot] = period),
    send: async (asset) => {
      calls.push(asset)
      return send(asset)
    },
    now: () => ctx.now
  })
  return { calls, ctx, ping }
}

test('local day: opening before and after 9am on Monday counts once', async () => {
  const { calls, ctx, ping } = harness()
  ctx.now = at(2026, 12, 28, 8, 30)
  await ping()
  ctx.now = at(2026, 12, 28, 9, 30)
  await ping()
  ctx.now = at(2026, 12, 28, 23, 59)
  await ping()
  assert.deepEqual(calls, ['ping-win', 'ping-week-new', 'ping-lang-ko', 'ping-month'])
})

test('next day sends only the daily signal; next week and month send theirs', async () => {
  const { calls, ctx, ping } = harness()
  await ping()
  calls.length = 0
  ctx.now = at(2026, 12, 29)
  await ping()
  assert.deepEqual(calls, ['ping-win'])
  calls.length = 0
  ctx.now = at(2027, 1, 1)
  await ping()
  assert.deepEqual(calls, ['ping-win', 'ping-month'])
  calls.length = 0
  ctx.now = at(2027, 1, 4)
  await ping()
  assert.deepEqual(calls, ['ping-win', 'ping-week-1w', 'ping-lang-ko'])
})

test('concurrent checks do not double count', async () => {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const { calls, ping } = harness({ send: () => gate })
  const first = ping()
  await ping()
  release(true)
  await first
  assert.equal(calls.length, 4)
  assert.equal(new Set(calls).size, 4)
})

test('failed signals are retried, sent ones are not', async () => {
  let ok = false
  const { calls, ping } = harness({ send: async (asset) => ok || asset === 'ping-win' })
  await ping()
  ok = true
  calls.length = 0
  await ping()
  assert.deepEqual(calls, ['ping-week-new', 'ping-lang-ko', 'ping-month'])
})

test('a network error does not throw and is retried', async () => {
  let fail = true
  const { calls, ping } = harness({
    send: async () => {
      if (fail) throw new Error('offline')
      return true
    }
  })
  await ping()
  fail = false
  await ping()
  assert.deepEqual(calls, ['ping-win', 'ping-win', 'ping-week-new', 'ping-lang-ko', 'ping-month'])
})

test('opt-out sends nothing', async () => {
  const { calls, ping } = harness({ enabled: false })
  await ping()
  assert.deepEqual(calls, [])
})

test('week starts on Monday, also across a year boundary', () => {
  assert.equal(localDateKey(at(2027, 1, 3, 23)), '2027-01-03')
  assert.equal(localWeekKey(at(2027, 1, 3)), '2026-12-28')
  assert.equal(localWeekKey(at(2027, 1, 4, 0)), '2027-01-04')
})

test('tenure buckets', () => {
  const fresh = { date: '2026-12-01', legacy: false }
  assert.equal(tenureOf(fresh, '2026-12-07'), 'new')
  assert.equal(tenureOf(fresh, '2026-12-08'), '1w')
  assert.equal(tenureOf(fresh, '2026-12-29'), '4w')
  const legacy = { date: '2026-12-01', legacy: true }
  assert.equal(tenureOf(legacy, '2026-12-08'), 'before')
  assert.equal(tenureOf(legacy, '2026-12-29'), '4w')
})

test('every signal the app can send is a release asset', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/release.yml', import.meta.url),
    'utf8'
  )
  const list = workflow
    .match(/^ {2}PING_ASSETS: (.+)$/m)[1]
    .trim()
    .split(/\s+/)
  assert.deepEqual(list, PING_ASSETS)
  const signals = dueSignals({
    now: at(2026, 12, 28),
    sent: {},
    firstSeen: { date: '2026-12-28', legacy: false },
    platform: 'mac',
    lang: 'ar'
  })
  for (const { asset } of signals) assert.ok(PING_ASSETS.includes(asset), asset)
})
