import test from 'node:test'
import assert from 'node:assert/strict'
import { createOfficialFilingProvider } from '../server/p4/filings.js'
import { createOfficialContentProvider } from '../server/p4/officialSources.js'
import { createFilingTextProvider } from '../server/p4/filingText.js'
import { createTrialNarrator } from '../server/p4/trialNarrator.js'
import { runTrialReport } from '../server/p4/trialRunner.js'

test('offline SEC metadata → text → financial facts → model → HTML', async () => {
  const accession = '0000320193-26-000001'
  const stock = { market: 'US', symbol: 'TEST', key: 'US:TEST' }
  const fetchJson = async (url) => {
    if (url.includes('company_tickers_exchange'))
      return { fields: ['ticker', 'cik'], data: [['TEST', 320193]] }
    if (url.includes('/submissions/'))
      return {
        cik: '320193',
        filings: {
          recent: {
            accessionNumber: [accession],
            form: ['10-Q'],
            primaryDocument: ['test.htm'],
            filingDate: ['2026-11-01']
          }
        }
      }
    if (url.includes('/companyfacts/'))
      return {
        cik: 320193,
        facts: {
          'us-gaap': {
            Revenues: {
              units: {
                USD: [
                  {
                    start: '2026-07-01',
                    end: '2026-09-30',
                    filed: '2026-11-01',
                    form: '10-Q',
                    accn: accession,
                    val: 120
                  }
                ]
              }
            },
            OperatingIncomeLoss: {
              units: {
                USD: [
                  {
                    start: '2026-07-01',
                    end: '2026-09-30',
                    filed: '2026-11-01',
                    form: '10-Q',
                    accn: accession,
                    val: 20
                  }
                ]
              }
            }
          }
        }
      }
    throw new Error('unexpected URL')
  }
  const filings = createOfficialFilingProvider({ fetchJson, secUserAgent: 'Test test@example.com' })
  const [filing] = await filings.collect(stock, { since: '2026-10-01', asOf: '2026-12-31' })
  const content = createFilingTextProvider({
    secUserAgent: 'Test test@example.com',
    fetchImpl: async () =>
      new Response('<html><p>Revenue was 120.</p><p>Operating income was 20.</p></html>')
  })
  const source = await content.collect(filing)
  const financials = createOfficialContentProvider({
    fetchJson,
    secUserAgent: 'Test test@example.com',
    secCikMap: { TEST: '0000320193' }
  })
  const rows = await financials.collectFinancials(stock, {
    periodStart: '2026-07-01',
    periodEnd: '2026-09-30',
    availableBefore: '2026-12-31',
    currency: 'USD'
  })
  const facts = rows.map((r) => ({
    id: r.metric,
    label: r.metric,
    period: r.periodEnd,
    value: r.value,
    unit: r.currency,
    sourceId: source.id
  }))
  const q = { sourceId: source.id, quoteId: 'q0' }
  const draft = {
    title: 'Revenue review',
    summary: 'Revenue was 120.',
    view: {
      verdict: 'maintain',
      support: [q],
      reconsider: [],
      supportNote: { headline: 'Revenue report', body: 'The filing reports revenue.', evidence: q },
      reconsiderNote: null,
      memoMarks: [{ text: 'Revenue was 120.', kind: 'supported', evidence: q }],
      changes: [],
      comment: 'Revenue was 120.',
      revision: ''
    },
    checkpoints: [],
    conclusion: 'Review revenue.',
    citations: { title: q, summary: q, comment: q, conclusion: q, revision: null }
  }
  const narrate = createTrialNarrator({
    apiKey: 'offline-test',
    model: 'test/model',
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
      assert.doesNotMatch(opts.body, /quantity|avgPrice/)
      return {
        ok: true,
        json: async () => ({
          usage: { cost: 0.001 },
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(draft) } }]
        })
      }
    }
  })
  const out = await runTrialReport({
    company: 'Test',
    locale: 'en',
    memo: 'Revenue was 120.',
    sources: [source],
    facts,
    asOf: '2026-12-31',
    narrate
  })
  assert.equal(facts.length, 2)
  assert.equal(out.attempts[0].usage.costUsd, 0.001)
  assert.match(out.html, /Revenue was 120/)
  assert.match(out.html, /<h2><small>Supporting evidence<\/small>Revenue report<\/h2>/)
  assert.match(out.html, /The filing reports revenue/)
  assert.match(out.html, /class="mark-supported">Revenue was 120\./)
  assert.match(out.html, /www.sec.gov/)
})
