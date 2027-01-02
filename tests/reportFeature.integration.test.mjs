import { preparedReader } from '../stockpeek-proxy/lib/reportPrepared.js'
import { demoFetch } from '../scripts/report-demo.mjs'
// Offline integration tests: no production credentials, external requests, or billing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createD1ReportLedger, sha256 } from '../stockpeek-proxy/lib/reportLedger.js'
import {
  onReportSchedule,
  createReportApi,
  cappedModelFetch
} from '../stockpeek-proxy/functions/api/report.js'
import worker from '../stockpeek-proxy/src/worker.js'
import { countPdfPages } from '../src/shared/trialPdf.js'
import { createTrialRunner } from '../src/main/trialRun.js'
import { buildTrialBody, normalizeTrialResult, requestTrial } from '../src/shared/trialClient.js'
import { buildTrialJobs, trialReportHtml } from '../src/shared/trialLocal.js'
import { createTrialState } from '../src/shared/trialState.js'
import { createReportEvidenceCollector } from '../server/p4/reportEvidence.js'
import { createReportService, validateReportRequest } from '../server/p4/reportService.js'
import { createTrialNarrator, MODEL_MAX_TOKENS } from '../server/p4/trialNarrator.js'

const sqlite = await import('node:sqlite').catch(() => null)
const DatabaseSync = sqlite?.DatabaseSync
const at = '2026-12-31T12:00:00.000Z'
const since = '2026-12-01T00:00:00.000Z'
const requestId = '7fdaf030-1c19-4bce-87a1-888888888888'
const otherId = '7fdaf030-1c19-4bce-87a1-999999999999'
const stock = { market: 'US', symbol: 'TEST', key: 'US:TEST' }
const memo = { text: 'Revenue remains stable' }
const source = {
  id: 'sec:0000320193-26-000001',
  title: 'SEC Form 10-Q',
  url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/test.htm',
  publishedAt: '2026-12-01T00:00:00.000Z',
  text: 'Revenue was 120. Operating income was 20. Costs remain uncertain.'
}
const quote = { sourceId: source.id, quote: 'Revenue was 120.' }
const draft = {
  title: 'Revenue review',
  summary: 'Revenue was 120.',
  view: {
    verdict: 'maintain',
    support: [quote],
    reconsider: [],
    supportNote: {
      headline: 'Revenue evidence',
      body: 'The filing reports revenue.',
      evidence: quote
    },
    reconsiderNote: null,
    comment: 'Revenue is reported.',
    revision: '',
    unverified: ''
  },
  memoMarks: [],
  checkpoints: [],
  conclusion: 'Review the filing.',
  citations: {
    title: quote,
    summary: quote,
    comment: quote,
    conclusion: quote,
    revision: null,
    unverified: null
  }
}
const fact = {
  id: 'revenue:q3',
  label: 'Revenue',
  period: '2026-09-30',
  value: 120,
  unit: 'USD',
  sourceId: source.id,
  basis: 'quarter',
  scope: 'consolidated',
  metric: 'revenue',
  start: '2026-07-01',
  end: '2026-09-30'
}
const result = () => ({
  schemaVersion: 3,
  status: 'generated_unbilled',
  asOf: at,
  periodStart: since,
  company: 'Example',
  narrative: structuredClone(draft),
  facts: [structuredClone(fact)],
  sources: [structuredClone(source)],
  coverage: { status: 'ok', issues: [] }
})
const wire = () => ({ stock, memo, locale: 'en', periodStart: since, requestId })

// D1's prepared-statement interface backed by a real SQLite database. Testing
// the production SQL, rather than a mock of its decisions, catches migrations,
// binding order and transaction/constraint errors.
function d1Fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(
    readFileSync(
      new URL('../stockpeek-proxy/migrations/0003_report_beta.sql', import.meta.url),
      'utf8'
    )
  )
  const adapter = {
    prepare(sql) {
      const stmt = db.prepare(sql)
      return {
        bind(...args) {
          return {
            first: async () => stmt.get(...args) || null,
            run: async () => stmt.run(...args)
          }
        }
      }
    }
  }
  return { db, adapter }
}

test('local report jobs exclude all memo versions; private context stays local', () => {
  const jobs = buildTrialJobs({
    items: [{ market: 'US', symbol: 'TEST', quantity: 918273, avgPrice: 765432 }],
    notes: {
      'US:TEST': [
        { id: 'old', text: 'PRIVATE PREVIOUS VERSION', reason: 'private', editedAt: since },
        { id: 'new', text: memo.text, reason: 'private reason', editedAt: at }
      ]
    },
    history: {
      schemaVersion: 1,
      events: [
        { type: 'watchlist_added', stock: { market: 'US', symbol: 'TEST' }, occurredAt: since }
      ]
    },
    selections: [{ key: 'US:TEST', versionId: 'new', text: 'forged', quantity: 123 }],
    locale: 'en',
    now: at
  })
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].memo, undefined)
  assert.equal(jobs[0].localContext.quantity, '918,273')
  assert.equal(jobs[0].localContext.history, undefined)
  const body = buildTrialBody({ ...jobs[0], requestId, periodStart: since })
  assert.deepEqual(body, {
    schemaVersion: 3,
    stock,
    locale: 'en',
    periodStart: since,
    requestId
  })
  assert.doesNotMatch(
    JSON.stringify(body),
    /918273|765432|PRIVATE|private reason|forged|localContext/
  )
  assert.deepEqual(buildTrialBody({ ...wire(), memo: { text: 'PRIVATE' } }), body)
})

test('report request, validation and local rendering work without revealing local context', async () => {
  let captured
  const request = {
    ...wire(),
    localContext: { quantity: 'secret' },
    stock: { ...stock, quantity: 50 }
  }
  const output = await requestTrial({
    config: { endpoint: 'https://example.invalid/api/report', token: 'T'.repeat(43) },
    request,
    fetchImpl: async (url, init) => {
      captured = { url, init }
      return Response.json({ ok: true, result: result() })
    }
  })
  assert.equal(captured.init.redirect, 'error')
  assert.equal(captured.init.headers.authorization, 'Bearer ' + 'T'.repeat(43))
  assert.deepEqual(JSON.parse(captured.init.body), buildTrialBody(wire()))
  assert.doesNotMatch(captured.init.body, /secret|quantity|avgPrice|localContext/)
  const html = trialReportHtml({
    ...output,
    localContext: {
      quantity: '918,273',
      history: [{ version: 'v1', date: '2026-12-01', text: '<script>private</script>' }]
    }
  })
  assert.match(html, /Revenue review/)
  assert.doesNotMatch(html, /Revenue evidence|Fits my view/)
  assert.match(html, /918,273/)
  assert.doesNotMatch(html, /&lt;script&gt;private&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script[\s>]/i)
  assert.match(html, /www\.sec\.gov/)
})

test('untrusted response cannot forge source, citation, number, or successful empty coverage', () => {
  const body = buildTrialBody(wire())
  const forgedUrl = result()
  forgedUrl.sources[0].url = 'https://www.sec.gov.evil.example/filing'
  assert.throws(() => normalizeTrialResult(forgedUrl, body), /ERR_TRIAL_RESPONSE/)
  const forgedQuote = result()
  forgedQuote.narrative.citations.summary.quote = 'Revenue was 999.'
  assert.throws(() => normalizeTrialResult(forgedQuote, body), /ERR_TRIAL_RESPONSE/)
  const forgedNumber = result()
  forgedNumber.narrative.summary = 'Revenue was 999.'
  assert.throws(() => normalizeTrialResult(forgedNumber, body), /ERR_TRIAL_RESPONSE/)
  assert.throws(
    () =>
      normalizeTrialResult(
        {
          schemaVersion: 3,
          status: 'no_new_filings',
          asOf: at,
          periodStart: since,
          sources: [],
          facts: [],
          coverage: { status: 'partial', issues: ['ERR_REPORT_SOURCE_UNAVAILABLE'] }
        },
        body
      ),
    /ERR_TRIAL_COVERAGE/
  )
  const noNews = normalizeTrialResult(
    {
      schemaVersion: 3,
      status: 'no_new_filings',
      asOf: at,
      periodStart: since,
      sources: [],
      facts: [],
      coverage: { status: 'no_new_filings', issues: [] }
    },
    body
  )
  assert.equal(noNews.status, 'no_new_filings')
})

test('local journal retries the same request, and partial results never advance the filing checkpoint', () => {
  let saved = null,
    nextId = requestId,
    now = at
  const state = createTrialState({
    read: () => structuredClone(saved),
    write: (v) => {
      saved = structuredClone(v)
    },
    makeId: () => nextId,
    now: () => now
  })
  const fp = 'a'.repeat(64)
  assert.equal(state.begin(stock.key, fp), requestId)
  nextId = otherId
  assert.equal(state.begin(stock.key, fp), requestId)
  assert.throws(() => state.begin(stock.key, 'b'.repeat(64)), /ERR_TRIAL_PENDING_OTHER/)
  state.finish(stock.key, requestId, at, false)
  assert.equal(state.get().checked[stock.key], undefined)
  assert.equal(state.begin(stock.key, fp), otherId)
  state.finish(stock.key, otherId, at, true)
  assert.equal(state.get().checked[stock.key], at)
  now = '2026-12-31T13:00:00.000Z'
})

test(
  'D1 invite, encrypted replay, conflict, quota and cost reservation are enforced',
  { skip: !DatabaseSync },
  async () => {
    const { db, adapter } = d1Fixture()
    let now = new Date(at)
    const ledger = createD1ReportLedger({
      db: adapter,
      cacheKey: 'a'.repeat(64),
      maxCallMicroUsd: 100,
      monthlyMicroUsd: 1000,
      monthlyReports: 1,
      dailyRequests: 10,
      now: () => now
    })
    const invite = 'I'.repeat(43),
      token = 'T'.repeat(43)
    try {
      db.prepare('INSERT INTO report_beta_invites (invite_hash, expires_at) VALUES (?, ?)').run(
        await sha256(invite),
        '2027-01-31T00:00:00.000Z'
      )
      assert.equal(await ledger.betaSubject(token), null)
      await ledger.redeem(invite, token, '192.0.2.1')
      const subject = await ledger.betaSubject(token)
      assert.match(subject, /^beta:[a-f0-9]{64}$/)
      await assert.rejects(ledger.redeem(invite, 'U'.repeat(43), '192.0.2.1'), /ERR_REPORT_INVITE/)
      const first = await ledger.claim(subject, requestId, wire())
      assert.equal(first.kind, 'new')
      await assert.rejects(ledger.claim(subject, requestId, wire()), /ERR_REPORT_RUNNING/)
      await assert.rejects(
        ledger.claim(subject, requestId, { ...wire(), memo: { text: 'changed' } }),
        /ERR_REPORT_CONFLICT/
      )
      await assert.rejects(
        ledger.claim(subject, otherId, { ...wire(), requestId: otherId }),
        /ERR_REPORT_LIMIT/
      )
      await ledger.finish(subject, requestId, first.payloadHash, {
        state: 'done',
        generated: true,
        costMicroUsd: 25,
        result: result()
      })
      const replay = await ledger.claim(subject, requestId, wire())
      assert.equal(replay.kind, 'replay')
      assert.equal(replay.result.company, 'Example')
      const raw = JSON.stringify(db.prepare('SELECT * FROM report_requests').all())
      assert.doesNotMatch(raw, /Revenue remains stable|Revenue was 120|TEST|Example/)
      await assert.rejects(
        ledger.claim(subject, otherId, { ...wire(), requestId: otherId }),
        /ERR_REPORT_LIMIT/
      )
      now = new Date('2027-01-02T12:00:00.000Z')
      await assert.rejects(ledger.claim(subject, requestId, wire()), /ERR_REPORT_ALREADY_PROCESSED/)
    } finally {
      db.close()
    }
  }
)

function secFixture({ mode = 'filing' } = {}) {
  const accession = '0000320193-26-000001'
  const calls = { json: [], text: [], model: [] }
  const fetchJson = async (url, opts) => {
    calls.json.push(url)
    assert.equal(opts?.redirect, 'error')
    if (url.includes('company_tickers_exchange')) {
      if (mode === 'unavailable') throw new Error('private upstream error')
      return { fields: ['ticker', 'cik', 'name'], data: [['TEST', 320193, 'Example Corp']] }
    }
    if (url.includes('/submissions/'))
      return {
        cik: '320193',
        name: 'Example Corp',
        filings: {
          recent: {
            accessionNumber: mode === 'no-news' ? [] : [accession],
            form: mode === 'no-news' ? [] : ['10-Q'],
            primaryDocument: mode === 'no-news' ? [] : ['test.htm'],
            filingDate: mode === 'no-news' ? [] : ['2026-12-15']
          }
        }
      }
    if (url.includes('/companyfacts/')) {
      const common = { filed: '2026-12-15', form: '10-Q', accn: accession }
      return {
        cik: 320193,
        facts: {
          'us-gaap': {
            Revenues: {
              units: {
                USD: [
                  { ...common, start: '2025-07-01', end: '2025-09-30', val: 100 },
                  { ...common, start: '2026-07-01', end: '2026-09-30', val: 120 }
                ]
              }
            },
            OperatingIncomeLoss: {
              units: { USD: [{ ...common, start: '2026-07-01', end: '2026-09-30', val: 20 }] }
            }
          }
        }
      }
    }
    throw new Error('Unexpected upstream URL')
  }
  const fetchImpl = async (url, opts) => {
    calls.text.push(url)
    assert.equal(opts.redirect, 'error')
    assert.match(url, /^https:\/\/www\.sec\.gov\/Archives\//)
    return new Response('<html><p>Revenue was 120.</p><p>Operating income was 20.</p></html>')
  }
  const collector = createReportEvidenceCollector({
    fetchJson,
    fetchImpl,
    secUserAgent: 'Offline test test@example.com'
  })
  const narrate = createTrialNarrator({
    apiKey: 'offline-test-key',
    model: 'offline/test',
    fetchImpl: async (url, opts) => {
      calls.model.push(JSON.parse(opts.body))
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
      const prompt = JSON.parse(calls.model.at(-1).messages.at(-1).content)
      const ref = prompt.sources[0].excerpts[0].id
      const proposal = {
        title: 'Revenue review',
        summary: 'Revenue was 120.',
        view: {
          verdict: 'maintain',
          memoMarks: [
            { text: 'Revenue', kind: 'supported', evidence: ref },
            { text: 'not in the memo', kind: 'supported', evidence: ref }
          ],
          comment: 'Revenue is reported.',
          unverified: '',
          revision: ''
        },
        insight: {
          drivers: [
            {
              headline: 'Reported revenue',
              body: 'The filing reports revenue.',
              stance: 'supports',
              evidence: ref
            }
          ],
          wording: [{ changeId: 'w99', meaning: 'Unknown change is dropped.' }],
          breakers: [{ condition: 'Revenue falls', why: 'The view would fail.', evidence: ref }]
        },
        citations: { title: ref, summary: ref, comment: ref, revision: null, unverified: null }
      }
      return Response.json({
        usage: { cost: 0.000025 },
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(proposal) } }]
      })
    }
  })
  return { collector, narrate, calls }
}

test(
  'full offline SEC → source-backed model → ledger → client → local HTML; replay has no extra call',
  { skip: !DatabaseSync },
  async () => {
    const { db, adapter } = d1Fixture()
    const ledger = createD1ReportLedger({
      db: adapter,
      cacheKey: 'b'.repeat(64),
      maxCallMicroUsd: 100,
      monthlyMicroUsd: 2000,
      monthlyReports: 3,
      dailyRequests: 10,
      now: () => new Date(at)
    })
    const { collector, narrate, calls } = secFixture()
    const service = createReportService({ collector, narrate, ledger, now: () => new Date(at) })
    const request = {
      ...wire(),
      localContext: {
        quantity: '918,273',
        history: [{ version: 'v1', date: '2026-11-01', text: 'PRIVATE PREVIOUS VERSION' }]
      }
    }
    const bridge = async (_url, init) => {
      const input = JSON.parse(init.body)
      assert.doesNotMatch(init.body, /918273|PRIVATE|localContext/)
      const answer = await service('test-subject', input)
      return Response.json({ ok: true, result: answer })
    }
    try {
      const output = await requestTrial({
        config: { endpoint: 'https://example.invalid/api/report', token: 'T'.repeat(43) },
        request,
        fetchImpl: bridge
      })
      assert.equal(output.status, 'generated_unbilled')
      assert.equal(output.facts.length, 3)
      assert.equal(output.coverage.status, 'ok')
      assert.equal(calls.model.length, 1)
      assert.doesNotMatch(
        JSON.stringify(calls.model),
        /918,273|PRIVATE PREVIOUS VERSION|avgPrice|quantity/
      )
      const html = trialReportHtml({ ...output, localContext: request.localContext })
      assert.match(html, /Reported revenue/)
      assert.match(html, /918,273/)
      assert.match(html, /www\.sec\.gov/)
      assert.match(html, /\+20\.0%/)
      assert.equal(
        (
          await requestTrial({
            config: { endpoint: 'https://example.invalid/api/report', token: 'T'.repeat(43) },
            request,
            fetchImpl: bridge
          })
        ).status,
        'generated_unbilled'
      )
      assert.equal(calls.model.length, 1, 'replay must not call the model again')
      assert.equal(calls.text.length, 1, 'replay must not refetch source')
      await assert.rejects(
        service('test-subject', buildTrialBody({ ...wire(), locale: 'ko' })),
        /ERR_REPORT_CONFLICT/
      )
      assert.throws(
        () =>
          validateReportRequest(
            { ...buildTrialBody(wire()), holding: { quantity: 3 } },
            new Date(at)
          ),
        /ERR_REPORT_REQUEST/
      )
    } finally {
      db.close()
    }
  }
)

test('only a successful empty official listing is no-news; upstream failures are not empty reports', async () => {
  const book = new Map()
  const ledger = {
    maxCallMicroUsd: 100,
    async claim(subject, id) {
      return { kind: 'new', payloadHash: id }
    },
    async finish(_subject, id, _hash, row) {
      book.set(id, row)
    }
  }
  const empty = secFixture({ mode: 'no-news' })
  const generate = createReportService({ ...empty, ledger, now: () => new Date(at) })
  const answer = await generate('test-subject', buildTrialBody(wire()))
  assert.equal(answer.status, 'no_new_filings')
  assert.equal(book.get(requestId).generated, false)
  assert.equal(empty.calls.model.length, 0)
  const broken = secFixture({ mode: 'unavailable' })
  const fail = createReportService({ ...broken, ledger, now: () => new Date(at) })
  await assert.rejects(
    fail('test-subject', buildTrialBody({ ...wire(), requestId: otherId })),
    /ERR_REPORT_SOURCE_UNAVAILABLE/
  )
  assert.equal(book.get(otherId).state, 'failed')
  assert.equal(broken.calls.model.length, 0)
})

test('uncertain provider charges retain the reservation and never retry the model', async () => {
  const { collector } = secFixture()
  let calls = 0,
    finished
  const ledger = {
    maxCallMicroUsd: 100,
    async claim() {
      return { kind: 'new', payloadHash: 'hash' }
    },
    async finish(_subject, _id, _hash, row) {
      finished = row
    }
  }
  const service = createReportService({
    collector,
    ledger,
    now: () => new Date(at),
    narrate: async () => {
      calls++
      throw new Error('connection reset')
    }
  })
  await assert.rejects(service('test-subject', buildTrialBody(wire())), /ERR_REPORT_COST_UNKNOWN/)
  assert.equal(calls, 1)
  assert.equal(finished.state, 'unknown')
  assert.equal(finished.costMicroUsd, 200)
})

test(
  'Worker API enforces activation, auth, origin, consent and replay without a paid call',
  { skip: !DatabaseSync },
  async () => {
    const { db, adapter } = d1Fixture()
    const invite = 'I'.repeat(43),
      token = 'T'.repeat(43)
    const env = {
      REPORTS_ENABLED: '1',
      REPORT_BETA_ENABLED: '1',
      ANALYSIS_DB: adapter,
      REPORT_CACHE_KEY: 'c'.repeat(64),
      REPORT_MAX_CALL_MICROUSD: '100',
      REPORT_MONTHLY_LIMIT_MICROUSD: '1000',
      REPORT_MONTHLY_REPORTS_PER_TOKEN: '3',
      REPORT_MAX_INPUT_USD_PER_MILLION: '1',
      REPORT_MAX_OUTPUT_USD_PER_MILLION: '2',
      OPENROUTER_API_KEY: 'offline-only',
      DART_API_KEY: 'offline-only',
      SEC_USER_AGENT: 'Offline test test@example.com',
      REPORT_MODEL: 'offline/test'
    }
    let evidenceCalls = 0,
      modelCalls = 0,
      networkCalls = 0
    const api = createReportApi({
      now: () => new Date(at),
      fetchImpl: async () => {
        networkCalls++
        throw Error('No network in tests')
      },
      collectorFactory: () => ({
        collect: async () => {
          evidenceCalls++
          return {
            company: 'Example',
            sources: [source],
            facts: [fact],
            coverage: { status: 'ok', issues: [] }
          }
        }
      }),
      narratorFactory: () => async () => {
        modelCalls++
        return { draft, usage: { costUsd: 0.000025 } }
      }
    })
    const call = (
      body,
      { token: auth = token, origin, ip, session = false, method = 'POST', enabled = env } = {}
    ) => {
      const headers = { 'content-type': 'application/json' }
      if (auth) headers.authorization = 'Bearer ' + auth
      if (origin) headers.origin = origin
      if (ip) headers['cf-connecting-ip'] = ip
      const request = new Request(
        'https://worker.invalid/api/report' + (session ? '/session' : ''),
        {
          method,
          headers,
          ...(method === 'POST' ? { body: JSON.stringify(body) } : {})
        }
      )
      return api({ request, env: enabled }, session)
    }
    try {
      db.prepare('INSERT INTO report_beta_invites (invite_hash, expires_at) VALUES (?, ?)').run(
        await sha256(invite),
        '2027-01-31T00:00:00.000Z'
      )
      assert.equal(
        (await call(buildTrialBody(wire()), { enabled: { ...env, REPORTS_ENABLED: '0' } })).status,
        503
      )
      assert.equal((await call(buildTrialBody(wire()), { method: 'GET' })).status, 405)
      assert.equal(
        (await call(buildTrialBody(wire()), { origin: 'https://attacker.example' })).status,
        403
      )
      assert.equal((await call(buildTrialBody(wire()))).status, 401)
      const activated = await call(
        { schemaVersion: 1, invite, deviceToken: token },
        { session: true, ip: '192.0.2.2' }
      )
      assert.equal(activated.status, 200)
      assert.equal(activated.headers.get('cache-control'), 'no-store')
      assert.equal((await call({ ...buildTrialBody(wire()), quantity: 999 })).status, 400)
      assert.equal((await call({ ...buildTrialBody(wire()), memo })).status, 400)
      assert.equal(evidenceCalls, 0)
      assert.equal(modelCalls, 0)
      const one = await call(buildTrialBody(wire()))
      assert.equal(one.status, 200)
      const oneJson = await one.json()
      assert.equal(oneJson.result.status, 'generated_unbilled')
      assert.equal(normalizeTrialResult(oneJson.result, buildTrialBody(wire())).company, 'Example')
      const replay = await call(buildTrialBody(wire()))
      assert.equal(replay.status, 200)
      assert.deepEqual(await replay.json(), oneJson)
      assert.equal((await call(buildTrialBody({ ...wire(), locale: 'ko' }))).status, 409)
      assert.equal(evidenceCalls, 1)
      assert.equal(modelCalls, 1)
      assert.equal(networkCalls, 0)
    } finally {
      db.close()
    }
  }
)

test('model egress enforces configured model, token/price caps and no redirects', async () => {
  const config = { promptPrice: 1, completionPrice: 2, maxCallMicroUsd: 100000 }
  let count = 0,
    sent
  const fetch = cappedModelFetch(
    async (_url, options) => {
      count++
      sent = options
      return Response.json({ ok: true })
    },
    config,
    'offline/test'
  )
  const url = 'https://openrouter.ai/api/v1/chat/completions'
  const body = {
    model: 'offline/test',
    max_tokens: MODEL_MAX_TOKENS,
    stream: false,
    messages: [{ role: 'user', content: 'test' }]
  }
  await fetch(url, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
  assert.equal(count, 1)
  assert.equal(sent.redirect, 'error')
  assert.deepEqual(JSON.parse(sent.body).provider, {
    require_parameters: true,
    zdr: true,
    max_price: { prompt: 1, completion: 2, request: 0 }
  })
  await assert.rejects(
    fetch('https://attacker.example', { method: 'POST', body: JSON.stringify(body) }),
    /COST_CONFIG/
  )
  await assert.rejects(
    fetch(url, { method: 'POST', body: JSON.stringify({ ...body, model: 'other/model' }) }),
    /COST_CONFIG/
  )
  await assert.rejects(
    fetch(url, {
      method: 'POST',
      body: JSON.stringify({ ...body, messages: [{ content: 'x'.repeat(260001) }] })
    }),
    /COST_CONFIG/
  )
  assert.equal(count, 1)
})

test('concurrent reservations cannot exceed monthly quota', { skip: !DatabaseSync }, async () => {
  const { db, adapter } = d1Fixture()
  const ledger = createD1ReportLedger({
    db: adapter,
    cacheKey: 'd'.repeat(64),
    maxCallMicroUsd: 100,
    monthlyMicroUsd: 2000,
    monthlyReports: 1,
    now: () => new Date(at)
  })
  try {
    const all = await Promise.allSettled([
      ledger.claim('subject', requestId, { requestId }),
      ledger.claim('subject', otherId, { requestId: otherId })
    ])
    assert.equal(all.filter((r) => r.status === 'fulfilled').length, 1)
    assert.match(all.find((r) => r.status === 'rejected').reason.message, /ERR_REPORT_LIMIT/)
    assert.equal(db.prepare('SELECT count(*) AS n FROM report_requests').get().n, 1)
  } finally {
    db.close()
  }
})

test('canonical Worker keeps report routes closed and out of public CORS by default', async () => {
  const env = { REPORTS_ENABLED: '0' }
  for (const path of ['/api/report', '/api/report/session']) {
    const request = (method) => new Request('https://worker.invalid' + path, { method })
    const post = await worker.fetch(request('POST'), env, {})
    assert.equal(post.status, 503)
    assert.equal(post.headers.get('access-control-allow-origin'), null)
    assert.equal(post.headers.get('cache-control'), 'no-store')
    assert.equal((await worker.fetch(request('OPTIONS'), env, {})).status, 405)
    assert.equal((await worker.fetch(request('GET'), env, {})).status, 405)
  }
})

test('server and local renderer are identical and PDF page count fails closed', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const digest = (s) => createHash('sha256').update(s).digest('hex')
  assert.equal(
    digest(read('../server/p4/reportTrial.js')),
    digest(read('../src/shared/trialReport.js'))
  )
  const pdf = (pages, count) =>
    Buffer.from(
      '%PDF-1.7\n' +
        '/Type /Pages /Count ' +
        count +
        '\n' +
        '/Type /Page\n'.repeat(pages) +
        '%%EOF',
      'latin1'
    )
  assert.equal(countPdfPages(pdf(1, 1)), 1)
  assert.equal(countPdfPages(pdf(2, 2)), 2)
  assert.equal(countPdfPages(pdf(2, 1)), null)
  assert.equal(countPdfPages(Buffer.from('not a PDF /Type /Page')), null)
})

test('historical financial references and reporting scope survive server-to-client validation', async () => {
  const historical = {
    id: 'sec:0000320193-25-000001',
    title: 'SEC Form 10-Q (historical)',
    url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019325000001/older.htm',
    publishedAt: '2025-11-01T00:00:00.000Z',
    role: 'financial',
    precision: 'date'
  }
  const server = result()
  server.financialSources = [historical]
  server.facts[0].scope = 'consolidated'
  server.facts[0].sourceIds = [source.id, historical.id]
  const ledger = {
    maxCallMicroUsd: 100,
    async claim() {
      return { kind: 'new', payloadHash: 'hash' }
    },
    async finish() {}
  }
  const service = createReportService({
    collector: { collect: async () => ({ ...server, company: 'Example' }) },
    narrate: async () => ({ draft, usage: { costUsd: 0.000025 } }),
    ledger,
    now: () => new Date(at)
  })
  const raw = await service('subject', buildTrialBody(wire()))
  const checked = normalizeTrialResult(raw, buildTrialBody(wire()))
  assert.equal(checked.facts[0].scope, 'consolidated')
  assert.deepEqual(checked.facts[0].sourceIds, [source.id, historical.id])
  assert.equal(checked.financialSources[0].url, historical.url)
  const html = trialReportHtml(checked)
  assert.match(html, /older\.htm/)
  const forged = structuredClone(raw)
  forged.financialSources[0].url = 'https://www.sec.gov.attacker.example/older.htm'
  assert.throws(() => normalizeTrialResult(forged, buildTrialBody(wire())), /ERR_TRIAL_RESPONSE/)
  const missing = structuredClone(raw)
  missing.facts[0].sourceIds.push('not-a-source')
  assert.throws(() => normalizeTrialResult(missing, buildTrialBody(wire())), /ERR_TRIAL_RESPONSE/)
})

test('desktop retry after a lost response reuses the request and does not regenerate', async () => {
  const cached = new Map()
  let calls = 0,
    attempts = 0,
    renders = 0,
    savedState = null
  const ledger = {
    maxCallMicroUsd: 100,
    async claim(_subject, id) {
      return cached.has(id)
        ? { kind: 'replay', result: cached.get(id) }
        : { kind: 'new', payloadHash: id }
    },
    async finish(_subject, id, _hash, entry) {
      if (entry.state === 'done') cached.set(id, entry.result)
    }
  }
  const service = createReportService({
    collector: {
      collect: async () => ({
        company: 'Example',
        sources: [source],
        facts: [fact],
        coverage: { status: 'ok', issues: [] }
      })
    },
    narrate: async () => {
      calls++
      return { draft, usage: { costUsd: 0.000025 } }
    },
    ledger,
    now: () => new Date(at)
  })
  const state = createTrialState({
    read: () => structuredClone(savedState),
    write: (value) => {
      savedState = structuredClone(value)
    },
    makeId: () => requestId,
    now: () => at
  })
  const savedReports = [],
    used = [],
    notifications = []
  const pdf = (n) =>
    Buffer.from(
      '%PDF-1.7\n/Type /Pages /Count ' + n + '\n' + '/Type /Page\n'.repeat(n) + '%%EOF',
      'latin1'
    )
  const runner = createTrialRunner({
    getItems: () => [{ market: 'US', symbol: 'TEST', quantity: 918273, avgPrice: 765432 }],
    views: {
      get: () => [
        { id: 'old', text: 'PRIVATE PREVIOUS VERSION', editedAt: since },
        { id: 'new', text: memo.text, editedAt: at }
      ],
      markUsed: (...args) => used.push(args)
    },
    getHistory: () => ({ schemaVersion: 1, events: [] }),
    reports: { add: (report) => savedReports.push(report) },
    state,
    getConfig: () => ({ endpoint: 'https://worker.invalid/api/report' }),
    getAccess: () => 'T'.repeat(43),
    now: () => at,
    notify: (value) => notifications.push(value),
    printPdf: async () => pdf(++renders === 1 ? 2 : 1),
    fetchImpl: async (_url, init) => {
      attempts++
      assert.doesNotMatch(init.body, /918273|765432|PRIVATE|localContext/)
      const answer = await service('subject', JSON.parse(init.body))
      if (attempts === 1) throw Error('simulated lost response after completion')
      return Response.json({ ok: true, result: answer })
    }
  })
  const input = {
    consent: true,
    selections: [{ key: stock.key, versionId: 'new', expectedText: memo.text }]
  }
  await assert.rejects(runner.run({ ...input, consent: false }, 'en'), /ERR_TRIAL_CONSENT/)
  assert.equal(attempts, 0)
  const failed = await runner.run(input, 'en')
  assert.equal(failed.items[0].status, 'failed')
  assert.equal(state.get().pending[stock.key].id, requestId)
  assert.equal(savedReports.length, 0)
  assert.equal(calls, 1)
  const recovered = await runner.run(input, 'en')
  assert.equal(recovered.items[0].status, 'generated')
  assert.equal(recovered.unread, true)
  assert.equal(calls, 1)
  assert.equal(attempts, 2)
  assert.equal(savedReports.length, 1)
  assert.equal(savedReports[0].renderLevel, 1)
  assert.equal(savedReports[0].localContext.history, undefined)
  assert.equal(state.get().pending[stock.key], undefined)
  assert.equal(used.length, 0)
  assert.ok(notifications.some((n) => n.running))
  assert.equal(runner.acknowledge().unread, false)
})

test(
  'scheduled preparation never calls a model, expires and skips revoked or unconfigured stock slots',
  { skip: !DatabaseSync },
  async () => {
    const { db, adapter } = d1Fixture()
    try {
      db.exec(
        readFileSync(
          new URL('../stockpeek-proxy/migrations/0004_report_public_evidence.sql', import.meta.url),
          'utf8'
        )
      )
      const env = {
        ANALYSIS_DB: adapter,
        REPORTS_ENABLED: '1',
        REPORT_WARM_STOCKS: 'US:TEST',
        SEC_USER_AGENT: 'Example test@example.com'
      }
      const event = { scheduledTime: Date.parse(at), cron: '*/10 * * * *' }
      const urls = []
      const fetcher = async (url, opts) => {
        urls.push(url)
        assert.ok(!url.includes('openrouter'))
        return demoFetch(url, opts)
      }
      for (const override of [
        { REPORT_WARM_STOCKS: '' },
        { REPORT_WARM_STOCKS: 'KR:005930,not-a-stock' },
        { REPORTS_ENABLED: '0' },
        { REPORT_PUBLIC_CACHE: '0' }
      ]) {
        await onReportSchedule(event, { ...env, ...override }, fetcher)
      }
      await onReportSchedule({ ...event, cron: '* * * * *' }, env, fetcher)
      assert.equal(urls.length, 0)
      await onReportSchedule(event, env, fetcher)
      const row = db.prepare('SELECT * FROM report_public_evidence').get()
      assert.equal(row.stock_key, stock.key)
      assert.doesNotMatch(row.evidence, /memo|narrative|webContext|requestId|deviceToken/)
      const reader = preparedReader(env)
      assert.equal(reader.accepts(stock.key, 'en'), false)
      assert.equal(await reader.read('US:OTHER', row.fingerprint, event.scheduledTime), null)
      assert.equal(await reader.read(stock.key, row.fingerprint, event.scheduledTime - 1), null)
      assert.equal(
        await reader.read(stock.key, row.fingerprint, event.scheduledTime + 3600000),
        null
      )
      assert.equal(
        (await reader.read(stock.key, row.fingerprint, event.scheduledTime)).coverage.status,
        'ok'
      )
      const collect = () =>
        createReportEvidenceCollector({
          prepared: reader,
          fetchImpl: fetcher,
          fetchJson: async (url, opts) => (await fetcher(url, opts)).json(),
          secUserAgent: env.SEC_USER_AGENT
        }).collect(stock, {
          asOf: at,
          since: new Date(event.scheduledTime - 90 * 86400000).toISOString(),
          locale: 'ko'
        })
      urls.length = 0
      assert.deepEqual(await collect(), JSON.parse(row.evidence))
      assert.ok(urls.some((u) => u.includes('submissions')))
      assert.ok(!urls.some((u) => u.includes('Archives') || u.includes('companyfacts')))
      urls.length = 0
      await onReportSchedule(
        { ...event, scheduledTime: event.scheduledTime + 600000 },
        env,
        fetcher
      )
      assert.ok(urls.some((u) => u.includes('submissions')))
      assert.ok(!urls.some((u) => u.includes('Archives') || u.includes('companyfacts')))
      assert.equal(
        db.prepare('SELECT collected_ms FROM report_public_evidence').get().collected_ms,
        event.scheduledTime
      )
      db.exec('DROP TABLE report_public_evidence')
      assert.equal((await collect()).coverage.status, 'ok')
      assert.ok(urls.some((u) => u.includes('Archives')))
    } finally {
      db.close()
    }
  }
)

test('one targeted repair keeps evidence and a neutral result, settles both calls and rejects repeated advice', async () => {
  const { collector } = secFixture()
  for (const invalid of [false, true]) {
    const calls = []
    let finished
    const narrate = createTrialNarrator({
      apiKey: 'test',
      model: 'test/model',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body)
        calls.push(body)
        const send = (reply) =>
          Response.json({
            usage: { cost: 0.000025 },
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }]
          })
        if (calls.length > 1)
          return send({
            r1: 'Revenue was reported.',
            r0: invalid ? '매수' : 'Revenue was reported.',
            verdict: 'reset',
            title: 'Different title'
          })
        const s = JSON.parse(body.messages.at(-1).content).sources[0]
        const q = s.excerpts[0].id
        return send({
          title: 'Revenue',
          summary: 'HBM 판매 비중 확대',
          view: {
            verdict: 'maintain',
            memoMarks: [],
            comment: 'Revenue was reported.',
            revision: '',
            unverified: ''
          },
          insight: {
            drivers: [
              { headline: 'Revenue', body: 'Revenue rose 9999%.', stance: 'supports', evidence: q }
            ],
            wording: [],
            breakers: []
          },
          citations: { title: q, summary: q, comment: q, revision: null, unverified: null }
        })
      }
    })
    const generate = createReportService({
      collector,
      narrate,
      now: () => new Date(at),
      ledger: {
        maxCallMicroUsd: 100,
        claim: async () => ({ kind: 'new', payloadHash: 'x' }),
        finish: async (_s, _i, _h, r) => {
          finished = r
        }
      }
    })
    const result = generate('subject', buildTrialBody(wire()))
    if (invalid) await assert.rejects(result, /ERR_REPORT_GENERATION/)
    else {
      const r = await result
      assert.equal(r.narrative.title, 'Revenue')
      assert.equal(r.narrative.view.verdict, 'defer')
      assert.equal(r.narrative.insight.drivers[0].body, 'Revenue was reported.')
      assert.equal(r.narrative.insight.drivers[0].evidence.sourceId, source.id)
    }
    assert.equal(calls.length, 2)
    assert.equal(calls[1].response_format.json_schema.name, 'stock_peek_repair')
    const repair = JSON.parse(calls[1].messages.at(-1).content)
    assert.deepEqual(Object.keys(repair).sort(), ['fields', 'locale'])
    assert.deepEqual(
      repair.fields.map((f) => f.field),
      ['summary', 'body']
    )
    assert.equal(finished.costMicroUsd, 50)
    assert.equal(finished.state, invalid ? 'failed' : 'done')
  }
})

test('shared public prose refreshes filings, validates cached quotes and keeps separate charges', async () => {
  const fixture = secFixture()
  const rows = [],
    entries = new Map()
  const service = (model) =>
    createReportService({
      ...fixture,
      now: () => new Date(at),
      narrativeModel: model,
      narrativeCache: {
        match: async (k) => entries.get(k)?.clone(),
        put: async (k, v) => entries.set(k, v)
      },
      ledger: {
        maxCallMicroUsd: 100,
        claim: async () => ({ kind: 'new', payloadHash: 'x' }),
        finish: async (subject, _id, _hash, row) =>
          rows.push([subject, row.costMicroUsd, row.generated])
      }
    })
  const run = service('offline/test')
  const first = await run('alice', buildTrialBody(wire()))
  const count = fixture.calls.text.length
  const second = await run('bob', buildTrialBody({ ...wire(), requestId: otherId }))
  assert.deepEqual(first, second)
  assert.ok(fixture.calls.text.length > count)
  assert.deepEqual(rows, [
    ['alice', 25, true],
    ['bob', 0, true]
  ])
  const [[key, entry]] = entries
  const data = await entry.json()
  assert.doesNotMatch(key + JSON.stringify(data), /alice|bob|offline-test-key|not in the memo/)
  data.value.citations.summary.quote = 'forged'
  entries.set(key, Response.json(data))
  await run('third', buildTrialBody(wire()))
  await service('offline/other')('fourth', buildTrialBody(wire()))
  assert.equal(fixture.calls.model.length, 3)
  assert.equal(entries.size, 2)
})
