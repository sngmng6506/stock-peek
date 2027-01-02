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
  const q = 'q1'
  const draft = {
    title: 'Revenue review',
    summary: 'Revenue was 120.',
    view: {
      verdict: 'maintain',
      memoMarks: [{ text: 'Revenue was 120.', kind: 'supported', evidence: q }],
      comment: 'Revenue was 120.',
      unverified: '',
      revision: ''
    },
    insight: {
      drivers: [{ headline: 'Revenue', body: 'Revenue was 120.', stance: 'supports', evidence: q }],
      wording: [],
      breakers: []
    },
    citations: { title: q, summary: q, comment: q, revision: q, unverified: q }
  }
  const narrate = createTrialNarrator({
    apiKey: 'offline-test',
    model: 'test/model',
    fetchImpl: async (url, opts) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
      assert.doesNotMatch(opts.body, /quantity|avgPrice|memoMarks|verdict|revision|"memo"|"stance"/)
      const request = JSON.parse(opts.body)
      const { sources } = JSON.parse(request.messages[1].content)
      assert.ok(!Object.hasOwn(sources[0], 'id'))
      assert.equal(sources[0].excerpts[0].id, q)
      assert.ok(
        request.response_format.json_schema.schema.properties.citations.properties.title.enum.includes(
          q
        )
      )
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
    sources: [source],
    facts,
    asOf: '2026-12-31',
    narrate
  })
  assert.equal(facts.length, 2)
  assert.equal(out.attempts.length, 1)
  assert.equal(out.narrative.citations.title.sourceId, source.id)
  // Separate SEC paragraphs are normalized to spaces before excerpt selection.
  assert.equal(out.narrative.citations.title.quote, 'Revenue was 120. Operating income was 20.')
  assert.equal(out.narrative.citations.title.quote, source.text.replace(/\s+/gu, ' ').trim())
  assert.equal(out.attempts[0].usage.costUsd, 0.001)
  assert.match(out.html, /Revenue was 120/)
  assert.doesNotMatch(out.html, /Fits my view|class="mark-supported"|My perspective/)
  assert.equal(out.narrative.view.verdict, 'defer')
  assert.match(out.html, /www.sec.gov/)
})
