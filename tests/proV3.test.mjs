import { createTrialRunner } from '../src/main/trialRun.js'
import { createTrialState } from '../src/shared/trialState.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createD1 } from './helpers/d1.mjs'
import { demoFetch, demoNow, demoOptions } from '../scripts/report-demo.mjs'
import { handlePro } from '../stockpeek-proxy/pro/router.js'
import { buildTrialBody, requestTrial } from '../src/shared/trialClient.js'
import { createProClient } from '../src/shared/proClient.js'
import { trialReportHtml } from '../src/shared/trialLocal.js'

const origin = 'https://offline.example'
const endpoint = origin + '/v1/reports/v3'
async function setup(t, credit = 1) {
  const database = createD1()
  t.after(() => database.raw.close())
  const env = {
    ANALYSIS_DB: database,
    AUTH_PEPPER: 'a'.repeat(40),
    ADMIN_TOKEN: 'b'.repeat(40),
    PRO_ENABLED: '1',
    PRO_REPORTS_ENABLED: '1',
    PRO_REPORTS_V3_ENABLED: '1',
    REPORTS_ENABLED: '1',
    REPORT_CACHE_KEY: '4'.repeat(64),
    REPORT_MAX_CALL_MICROUSD: '500000',
    REPORT_MONTHLY_LIMIT_MICROUSD: '5000000',
    REPORT_MAX_INPUT_USD_PER_MILLION: '1',
    REPORT_MAX_OUTPUT_USD_PER_MILLION: '2',
    OPENROUTER_API_KEY: 'demo',
    DART_API_KEY: 'demo',
    SEC_USER_AGENT: 'Test demo@example.com',
    REPORT_MODEL: 'demo/demo'
  }
  let calls = 0,
    token = null
  const deps = {
    now: +demoNow(),
    fetchImpl: (...args) => {
      calls++
      return demoFetch(...args)
    }
  }
  const fetchImpl = (url, opts) => handlePro(new Request(url, opts), env, deps)
  const client = createProClient({ origin, fetchImpl, getToken: () => token })
  token = (await client.device()).token
  const { id } = await client.me()
  if (credit) {
    const grant = await fetchImpl(origin + '/v1/admin/credits', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + env.ADMIN_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ userId: id, kind: 'grant', amount: credit, ref: 'test-grant' })
    })
    assert.equal(grant.status, 200)
  }
  const request = {
    stock: demoOptions.stock,
    locale: 'ko',
    memo: { text: demoOptions.memo },
    requestId: crypto.randomUUID()
  }
  const post = (input = request, key = input.requestId, body = buildTrialBody(input)) =>
    fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        'idempotency-key': key
      },
      body: JSON.stringify(body)
    })
  const run = () => requestTrial({ fetchImpl, config: { endpoint, token, pro: true }, request })
  const credits = async () => (await client.me()).credits
  return {
    id,
    token,
    fetchImpl,
    env,
    deps,
    client,
    database,
    request,
    post,
    run,
    credits,
    calls: () => calls
  }
}
test('Pro rejects legacy memo payloads before reserving credit or invoking a provider', async (t) => {
  const x = await setup(t)
  const original = await x.credits()
  const calls = x.calls()
  for (const text of ['', 'private note']) {
    const body = { ...buildTrialBody(x.request), memo: { text } }
    const response = await x.post(x.request, x.request.requestId, body)
    assert.equal(response.status, 400)
    assert.doesNotMatch(await response.text(), /private note/)
  }
  assert.deepEqual(await x.credits(), original)
  assert.equal(x.calls(), calls)
  assert.equal(x.database.raw.prepare('select count(*) n from report_requests').get().n, 0)
})

test('Pro device → grant → v3 report → encrypted replay without another debit or upstream call', async (t) => {
  const x = await setup(t)
  assert.equal((await x.client.config()).payments, false)
  assert.equal((await x.client.config()).reports, true)
  const first = await x.run()
  assert.match(trialReportHtml(first), /가상메모리/)
  const n = x.calls()
  assert.ok(n > 0)
  assert.deepEqual(await x.credits(), { available: 0, pending: 0 })
  assert.deepEqual(await x.run(), first)
  assert.equal((await x.post({ ...x.request, memo: { text: 'changed' } })).status, 200)
  assert.equal((await x.post({ ...x.request, locale: 'en' })).status, 409)
  assert.equal(x.calls(), n)
  assert.equal(
    x.database.raw.prepare("select count(*) n from credit_ledger where kind='use'").get().n,
    1
  )
  const stored = x.database.raw
    .prepare('select response_cipher from report_requests')
    .get().response_cipher
  assert.ok(stored && !stored.includes(demoOptions.memo))
})
test('No credit, missing trigger, disabled flag or wrong request key fail before upstream work', async (t) => {
  const x = await setup(t, 0)
  assert.equal((await x.post()).status, 402)
  assert.equal((await x.post(x.request, crypto.randomUUID())).status, 400)
  x.env.PRO_REPORTS_V3_ENABLED = '0'
  assert.equal((await x.post()).status, 503)
  x.env.PRO_REPORTS_V3_ENABLED = '1'
  x.database.raw.exec('DROP TRIGGER pro_report_finish')
  assert.equal((await x.post()).status, 503)
  assert.equal(x.calls(), 0)
  assert.equal(x.database.raw.prepare('select count(*) n from report_requests').get().n, 0)
})
test('No filings, upstream failure and unknown provider cost return the credit', async (t) => {
  const x = await setup(t)
  x.deps.collectorFactory = () => ({
    collect: async () => ({
      sources: [],
      facts: [],
      coverage: { status: 'no_new_filings', issues: [] }
    })
  })
  assert.equal((await x.run()).status, 'no_new_filings')
  assert.deepEqual(await x.credits(), { available: 1, pending: 0 })
  x.request.requestId = crypto.randomUUID()
  x.deps.collectorFactory = () => ({
    collect: async () => {
      throw Error('ERR_REPORT_SOURCE_UNAVAILABLE')
    }
  })
  assert.equal((await x.post()).status, 503)
  assert.deepEqual(await x.credits(), { available: 1, pending: 0 })
  delete x.deps.collectorFactory
  x.request.requestId = crypto.randomUUID()
  x.deps.narratorFactory = () => async () => {
    throw Error('timeout')
  }
  assert.equal((await x.post()).status, 503)
  assert.deepEqual(await x.credits(), { available: 1, pending: 0 })
  assert.equal(
    x.database.raw.prepare("select cost_microusd from report_requests where state='unknown'").get()
      .cost_microusd,
    1000000
  )
})
test('One credit cannot fund concurrent jobs; a stale reservation cannot settle late', async (t) => {
  const x = await setup(t)
  let start, finish
  const started = new Promise((r) => {
    start = r
  })
  const wait = new Promise((r) => {
    finish = r
  })
  const upstream = x.deps.fetchImpl
  x.deps.fetchImpl = async (...args) => {
    start()
    await wait
    return upstream(...args)
  }
  const first = x.post()
  await started
  assert.deepEqual(await x.credits(), { available: 0, pending: 1 })
  assert.equal((await x.post()).status, 409)
  const next = { ...x.request, requestId: crypto.randomUUID() }
  assert.equal((await x.post(next)).status, 402)
  x.deps.now += 16 * 60 * 1000
  assert.deepEqual(await x.credits(), { available: 1, pending: 0 })
  x.deps.fetchImpl = upstream
  assert.equal((await x.post(next)).status, 200)
  finish()
  assert.notEqual((await first).status, 200)
  assert.deepEqual(await x.credits(), { available: 0, pending: 0 })
})

test('Desktop requires account-specific credit consent and retries a lost response with zero balance', async (t) => {
  const x = await setup(t)
  let journal,
    saved,
    attempts = 0
  const now = () => demoNow().toISOString()
  const state = createTrialState({
    read: () => structuredClone(journal),
    write: (v) => {
      journal = structuredClone(v)
    },
    makeId: () => crypto.randomUUID(),
    now
  })
  const runner = createTrialRunner({
    getItems: () => [{ ...demoOptions.stock, quantity: 7654321 }],
    views: {
      get: () => [{ id: 'version', text: demoOptions.memo, editedAt: now() }],
      markUsed: () => {}
    },
    getHistory: () => ({ schemaVersion: 1, events: [] }),
    reports: {
      add: (r) => {
        saved = r
      }
    },
    getState: () => state,
    now,
    getConfig: () => ({ pro: true, endpoint, accountId: x.id }),
    getAccess: () => x.token,
    printPdf: async () => Buffer.from('%PDF-1.7\n/Type /Pages /Count 1\n/Type /Page\n%%EOF'),
    fetchImpl: async (url, init) => {
      assert.equal(url, endpoint)
      assert.doesNotMatch(
        init.body,
        /7654321|creditConsent|accountId|memo|versionId|expectedText|includeNote|HBM/
      )
      const res = await x.fetchImpl(url, init)
      if (++attempts === 1) throw Error('lost response')
      return res
    }
  })
  const input = {
    consent: true,
    accountId: x.id,
    creditConsent: true,
    selections: [
      { key: demoOptions.stock.key, versionId: 'version', expectedText: demoOptions.memo }
    ]
  }
  for (const wrong of [{ creditConsent: false }, { accountId: 'other' }])
    await assert.rejects(runner.run({ ...input, ...wrong }, 'ko'), /ERR_TRIAL_CONSENT/)
  assert.equal(attempts, 0)
  assert.equal((await runner.run(input, 'ko')).items[0].status, 'failed')
  const calls = x.calls()
  assert.deepEqual(await x.credits(), { available: 0, pending: 0 })
  assert.equal(
    (await runner.run({ ...input, includeNote: true }, 'ko')).items[0].status,
    'generated'
  )
  assert.equal(saved.localContext.note.text, demoOptions.memo)
  assert.match(trialReportHtml(saved), /내가 기록한 생각/)
  assert.equal(saved.schemaVersion, 3)
  assert.equal(x.calls(), calls)
  assert.deepEqual(state.get().pending, {})
})
