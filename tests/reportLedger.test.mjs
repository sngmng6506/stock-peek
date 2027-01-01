// Exercises the actual D1 SQL against SQLite, without network or credentials.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createD1ReportLedger } from '../stockpeek-proxy/lib/reportLedger.js'

function d1() {
  const db = new DatabaseSync(':memory:')
  db.exec(
    readFileSync(
      new URL('../stockpeek-proxy/migrations/0003_report_beta.sql', import.meta.url),
      'utf8'
    )
  )
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    async first() {
      const row = db.prepare(sql).get(...params)
      return row ? { ...row } : null
    },
    async run() {
      return db.prepare(sql).run(...params)
    }
  })
  return { raw: db, prepare: (sql) => statement(sql), close: () => db.close() }
}
const sha = (s) => createHash('sha256').update(s).digest('hex')
const base = { cacheKey: 'a'.repeat(64), maxCallMicroUsd: 100, monthlyMicroUsd: 1000 }
function fixture(overrides = {}) {
  const db = d1()
  let clock = new Date('2026-12-31T12:00:00.000Z')
  const ledger = createD1ReportLedger({ ...base, db, now: () => clock, ...overrides })
  return {
    db,
    ledger,
    advance: (ms) => {
      clock = new Date(clock.getTime() + ms)
    }
  }
}
const request = () => ({ stock: 'US:MSFT', memo: 'private memo' })
const code = (s) => (e) => e.message === s

test('invite binds a device once, is replayable by that device and revocable', async () => {
  const { db, ledger } = fixture()
  const invite = 'i'.repeat(43),
    token = 't'.repeat(43),
    other = 'x'.repeat(43)
  db.raw
    .prepare('INSERT INTO report_beta_invites(invite_hash,expires_at) VALUES (?,?)')
    .run(sha(invite), '2027-01-31T00:00:00.000Z')
  try {
    assert.equal(await ledger.betaSubject(token), null)
    assert.equal(
      (await ledger.redeem(invite, token, '192.0.2.1')).expiresAt,
      '2027-01-31T00:00:00.000Z'
    )
    assert.equal(
      (await ledger.redeem(invite, token, '192.0.2.1')).expiresAt,
      '2027-01-31T00:00:00.000Z'
    )
    await assert.rejects(ledger.redeem(invite, other, '192.0.2.2'), code('ERR_REPORT_INVITE'))
    assert.equal(await ledger.betaSubject(token), 'beta:' + sha(token))
    db.raw.prepare('UPDATE report_beta_invites SET revoked_at = ?').run('2026-12-31T13:00:00.000Z')
    assert.equal(await ledger.betaSubject(token), null)
    const row = db.raw.prepare('SELECT * FROM report_beta_invites').get()
    assert.equal(JSON.stringify(row).includes(invite), false)
    assert.equal(JSON.stringify(row).includes(token), false)
  } finally {
    db.close()
  }
})

test('same ID reserves once; completed result is encrypted and replayed, altered payload conflicts', async () => {
  const { db, ledger, advance } = fixture()
  const id = randomUUID(),
    subject = 'beta:test'
  try {
    const outcomes = await Promise.allSettled([
      ledger.claim(subject, id, request()),
      ledger.claim(subject, id, request())
    ])
    assert.equal(
      outcomes.filter((v) => v.status === 'fulfilled' && v.value.kind === 'new').length,
      1
    )
    assert.equal(
      outcomes.filter((v) => v.status === 'rejected' && v.reason.message === 'ERR_REPORT_RUNNING')
        .length,
      1
    )
    const claim = outcomes.find((v) => v.status === 'fulfilled').value
    await assert.rejects(
      ledger.claim(subject, id, { ...request(), memo: 'different' }),
      code('ERR_REPORT_CONFLICT')
    )
    const result = { status: 'generated_unbilled', private: 'private report text' }
    await ledger.finish(subject, id, claim.payloadHash, {
      state: 'done',
      generated: true,
      costMicroUsd: 33,
      result
    })
    const row = db.raw.prepare('SELECT * FROM report_requests').get()
    assert.equal(JSON.stringify(row).includes('private memo'), false)
    assert.equal(row.response_cipher.includes('private report text'), false)
    assert.deepEqual((await ledger.claim(subject, id, request())).result, result)
    advance(25 * 3600 * 1000)
    await assert.rejects(ledger.claim(subject, id, request()), code('ERR_REPORT_ALREADY_PROCESSED'))
    assert.equal(
      db.raw.prepare('SELECT response_cipher FROM report_requests').get().response_cipher,
      null
    )
  } finally {
    db.close()
  }
})

test('only generated reports use monthly free quota; failed/no-new releases reservation', async () => {
  const { db, ledger } = fixture({ monthlyReports: 2 })
  const subject = 'beta:test'
  try {
    for (const generated of [false, true, true]) {
      const id = randomUUID()
      const claim = await ledger.claim(subject, id, request())
      await ledger.finish(subject, id, claim.payloadHash, {
        state: 'done',
        generated,
        costMicroUsd: 0,
        result: { status: generated ? 'generated_unbilled' : 'no_new_filings' }
      })
    }
    await assert.rejects(ledger.claim(subject, randomUUID(), request()), code('ERR_REPORT_LIMIT'))
    // Another subject is independent of the exhausted free quota.
    const id = randomUUID(),
      claim = await ledger.claim('beta:other', id, request())
    await ledger.finish('beta:other', id, claim.payloadHash, { state: 'failed', costMicroUsd: 4 })
    assert.equal((await ledger.claim('beta:other', randomUUID(), request())).kind, 'new')
  } finally {
    db.close()
  }
})

test('concurrent reservations cannot exceed monthly spend; unknown charges stay reserved', async () => {
  const { db, ledger } = fixture({ monthlyMicroUsd: 400, monthlyReports: 10 })
  try {
    const claims = await Promise.allSettled(
      ['a', 'b', 'c'].map((s) => ledger.claim(s, randomUUID(), request()))
    )
    assert.equal(claims.filter((v) => v.status === 'fulfilled').length, 2)
    assert.equal(
      claims.filter((v) => v.status === 'rejected' && v.reason.message === 'ERR_REPORT_LIMIT')
        .length,
      1
    )
    assert.equal(db.raw.prepare('SELECT SUM(cost_microusd) AS n FROM report_requests').get().n, 400)
  } finally {
    db.close()
  }
})

test('an observed cost overrun trips the monthly circuit breaker', async () => {
  const { db, ledger } = fixture()
  try {
    const id = randomUUID(),
      claim = await ledger.claim('beta:test', id, request())
    await ledger.finish('beta:test', id, claim.payloadHash, { state: 'unknown', costMicroUsd: 201 })
    await assert.rejects(
      ledger.claim('beta:other', randomUUID(), request()),
      code('ERR_REPORT_LIMIT')
    )
  } finally {
    db.close()
  }
})
