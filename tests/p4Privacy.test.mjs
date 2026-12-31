import assert from 'node:assert/strict'
import test from 'node:test'
import { createOpenRouterNarrator } from '../server/p4/openrouter.js'

const context = () => ({
  asOf: '2026-11-22T00:00:00.000Z',
  request: {
    locale: 'ko',
    stocks: [
      {
        key: 'US:NVDA',
        market: 'US',
        symbol: 'NVDA',
        holding: { quantity: 1234567, avgPrice: 7654321 },
        extra: 'secret-stock'
      }
    ],
    options: { includeHoldings: true, includeHistory: true, includeThesis: true },
    activity: [
      {
        type: 'watchlist_added',
        occurredAt: '2026-11-01T00:00:00Z',
        stock: { market: 'US', symbol: 'NVDA', holding: 'secret-event-stock' },
        extra: 'secret-event'
      },
      {
        type: 'holding_edited',
        occurredAt: '2026-11-02T00:00:00Z',
        stock: { market: 'US', symbol: 'NVDA' },
        extra: 'secret-holding-event'
      }
    ],
    investmentThesis: {
      text: 'Selected thesis',
      horizon: 'long',
      focus: 'fundamentals',
      history: 'secret-old-version'
    }
  },
  evidence: [
    {
      id: 'sec:1',
      title: 'Annual report',
      publisher: 'U.S. SEC EDGAR',
      publishedAt: '2026-11-01T00:00:00Z',
      precision: 'date',
      stockKeys: ['US:NVDA', 'US:OTHER'],
      extra: 'secret-evidence'
    }
  ],
  coverage: [{ key: 'US:NVDA', status: 'ok', source: 'official_filings', extra: 'secret-coverage' }]
})

async function promptFor(input) {
  let sent
  const generate = createOpenRouterNarrator({
    apiKey: 'test-only',
    fetchImpl: async (_url, opts) => {
      sent = JSON.parse(opts.body)
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify({ schemaVersion: 1, summary: 'ok' }) }
            }
          ]
        })
      }
    }
  })
  await generate(input)
  return JSON.parse(sent.messages[1].content)
}

test('only allowlisted stock fields and non-holding history leave the process', async () => {
  const prompt = await promptFor(context())
  assert.deepEqual(prompt.stocks, [{ key: 'US:NVDA', market: 'US', symbol: 'NVDA' }])
  assert.deepEqual(prompt.activity, [
    {
      type: 'watchlist_added',
      occurredAt: '2026-11-01T00:00:00Z',
      stock: { market: 'US', symbol: 'NVDA' }
    }
  ])
  assert.deepEqual(prompt.investmentThesis, {
    text: 'Selected thesis',
    horizon: 'long',
    focus: 'fundamentals'
  })
  assert.deepEqual(prompt.evidence[0].stockKeys, ['US:NVDA'])
  assert.deepEqual(prompt.coverage, [{ key: 'US:NVDA', status: 'ok', source: 'official_filings' }])
  assert.doesNotMatch(JSON.stringify(prompt), /secret|1234567|7654321|holding_edited|US:OTHER/)
})

test('unselected history and thesis are omitted', async () => {
  const input = context()
  input.request.options.includeHistory = false
  input.request.options.includeThesis = false
  const prompt = await promptFor(input)
  assert.equal('activity' in prompt, false)
  assert.equal('investmentThesis' in prompt, false)
})

test('invalid stock identity fails before any network request', async () => {
  const input = context()
  input.request.stocks[0].symbol = { quantity: 1234567 }
  let calls = 0
  const generate = createOpenRouterNarrator({
    apiKey: 'test-only',
    fetchImpl: async () => {
      calls++
    }
  })
  await assert.rejects(() => generate(input), /ERR_MODEL_INPUT/)
  assert.equal(calls, 0)
})
