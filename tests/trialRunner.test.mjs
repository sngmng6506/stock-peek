import test from 'node:test'
import assert from 'node:assert/strict'
import { runTrialReport } from '../server/p4/trialRunner.js'
import { buildTrialPrompt, createTrialNarrator } from '../server/p4/trialNarrator.js'

const source = {
  id: 's1',
  title: 'Synthetic filing',
  url: 'https://www.sec.gov/example',
  publishedAt: '2026-01-01',
  text: 'Revenue increased. Operating income declined.'
}
const draft = {
  title: '실적 변동',
  summary: '매출이 늘었다.',
  view: {
    verdict: 'revise',
    support: [{ sourceId: 's1', quote: 'Revenue increased.' }],
    reconsider: [{ sourceId: 's1', quote: 'Operating income declined.' }],
    supportNote: {
      headline: 'Revenue increased',
      body: 'Revenue increased in the filing.',
      evidence: { sourceId: 's1', quote: 'Revenue increased.' }
    },
    reconsiderNote: {
      headline: 'Income declined',
      body: 'Operating income declined.',
      evidence: { sourceId: 's1', quote: 'Operating income declined.' }
    },
    comment: '이익도 확인할 필요가 있다.',
    revision: '이익 추이를 함께 확인한다.'
  },
  checkpoints: [],
  conclusion: '이익 추이를 확인한다.',
  citations: Object.fromEntries(
    ['title', 'summary', 'comment', 'conclusion', 'revision'].map((k) => [
      k,
      { sourceId: 's1', quote: 'Revenue increased.' }
    ])
  )
}

test('retry only a rejected draft; count both calls', async () => {
  let calls = 0
  const result = await runTrialReport({
    company: 'Example',
    memo: '매출이 늘 것이다.',
    sources: [source],
    asOf: '2026-01-02',
    narrate: async () => ({
      draft: ++calls === 1 ? { ...draft, title: '매수 추천' } : draft,
      usage: { costUsd: 0.01 }
    })
  })
  assert.equal(calls, 2)
  assert.equal(result.attempts.length, 2)
  assert.match(result.html, /<!doctype html>/)
})
test('network failure is not retried', async () => {
  let calls = 0
  await assert.rejects(
    runTrialReport({
      company: 'Example',
      sources: [source],
      asOf: '2026-01-02',
      narrate: async () => {
        calls++
        throw new Error('ERR_MODEL_HTTP')
      }
    })
  )
  assert.equal(calls, 1)
})
test('prompt projects only allowed fields', () => {
  const p = buildTrialPrompt({
    company: 'Example',
    memo: '',
    sources: [{ ...source, secret: 'hidden' }],
    facts: [],
    holdings: { quantity: 42 },
    history: ['secret']
  })
  assert.doesNotMatch(JSON.stringify(p), /hidden|holdings|history|quantity/)
})
test('narrator records provider cost even for invalid JSON', async () => {
  const f = createTrialNarrator({
    apiKey: 'test',
    model: 'test',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        usage: { cost: 0.02 },
        choices: [{ finish_reason: 'stop', message: { content: 'bad' } }]
      })
    })
  })
  await assert.rejects(
    f({ company: 'Example', sources: [source] }),
    (e) => e.usage?.costUsd === 0.02
  )
})

test('model citation IDs resolve only to exact provided source excerpts', async () => {
  const source = {
    id: 's1',
    title: 'Synthetic',
    url: 'https://www.sec.gov/example',
    publishedAt: '2026-01-01',
    text: 'Revenue increased. Operating income declined.'
  }
  const ref = 'not-a-real-id'
  const draft = {
    title: 'Review',
    summary: 'Review results.',
    view: { verdict: 'defer', support: [], reconsider: [], comment: 'Review.', revision: '' },
    checkpoints: [],
    conclusion: 'Review results.',
    citations: { title: ref, summary: ref, comment: ref, conclusion: ref, revision: null }
  }
  const narrate = createTrialNarrator({
    apiKey: 'test-only',
    model: 'test/model',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        usage: { cost: 0.01 },
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(draft) } }]
      })
    })
  })
  await assert.rejects(
    narrate({ company: 'Example', sources: [source] }),
    (e) => e.message === 'ERR_REPORT_CITATION' && e.usage.costUsd === 0.01
  )
})

test('local display context is not sent to the narrator', async () => {
  let input
  await runTrialReport({
    company: 'Example',
    memo: 'Revenue growth',
    sources: [source],
    asOf: '2026-01-02',
    localContext: { quantity: 'PRIVATE-QUANTITY' },
    narrate: async (x) => {
      input = x
      return { draft, usage: { costUsd: 0 } }
    }
  })
  assert.equal(Object.hasOwn(input, 'localContext'), false)
})

test('narrator applies optional price and retention restrictions and records error usage', async () => {
  assert.throws(
    () =>
      createTrialNarrator({
        apiKey: 'test',
        model: 'test',
        fetchImpl: async () => {},
        providerMaxPrice: { prompt: -1, completion: 1, request: 0 }
      }),
    /PRICE/
  )
  let request
  const narrate = createTrialNarrator({
    apiKey: 'test',
    model: 'test',
    providerMaxPrice: { prompt: 0.1, completion: 0.2, request: 0 },
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body)
      return { ok: false, json: async () => ({ usage: { cost: 0.001 } }) }
    }
  })
  await assert.rejects(
    narrate({ company: 'Example', sources: [source] }),
    (e) => e.message === 'ERR_MODEL_HTTP' && e.usage.costUsd === 0.001
  )
  assert.deepEqual(request.provider.max_price, { prompt: 0.1, completion: 0.2, request: 0 })
  assert.equal(request.provider.zdr, true)
  assert.equal(request.usage.include, true)
})

test('prompt keeps literal evidence for each source, a contrary passage and relevant paired changes within one budget', () => {
  const rows = Array.from(
    { length: 60 },
    (_, i) =>
      'Revenue and operating income increased due to higher demand and lower inventory costs in business ' +
      i +
      '.'
  )
  const risk = 'Orion demand could decline if export restrictions tighten.'
  const sources = ['a', 'b', 'c'].map((id) => ({
    ...source,
    id,
    text: [...rows, risk].join(' [...] ')
  }))
  const changes = rows
    .slice(0, 13)
    .map((after, i) => ({ id: 'w' + i, kind: 'new', before: null, after }))
  changes.push({ id: 'w13', kind: 'changed', before: 'Orion orders are stable.', after: risk })
  const p = buildTrialPrompt({
    company: 'Example',
    memo: 'Orion demand',
    sources,
    comparison: { changes }
  })
  assert.equal(p.sources.flatMap((s) => s.excerpts).length, 14)
  assert.equal(new Set(p.sources.flatMap((s) => s.excerpts.map((q) => q.id))).size, 14)
  for (const s of p.sources) {
    assert.ok(s.excerpts.length >= 2)
    assert.ok(s.excerpts.some((q) => q.text === risk))
    for (const q of s.excerpts)
      assert.ok(sources.find((source) => s.id === source.id).text.includes(q.text))
  }
  assert.equal(p.wordingChanges.length, 6)
  assert.ok(p.wordingChanges.some((c) => c.id === 'w13'))
})

test('headline evidence must contain the exact product code even if other filings mention it', async () => {
  const base = { ...source, text: 'HBM demand increased for the company.' }
  const other = { ...source, id: 'other', text: 'An officer disclosed a change in shares owned.' }
  const run = async (title, wrong) => {
    const narrate = createTrialNarrator({
      model: 'google/gemini-3.5-flash-lite',
      apiKey: 'test',
      fetchImpl: async (_url, options) => {
        const request = JSON.parse(options.body)
        assert.equal(request.reasoning.effort, 'minimal')
        const excerpts = JSON.parse(request.messages.at(-1).content).sources.flatMap(
          (s) => s.excerpts
        )
        const q = excerpts.find((e) => e.text.includes('HBM')).id
        const otherId = excerpts.find((e) => !e.text.includes('HBM')).id
        assert.deepEqual(
          new Set(
            request.response_format.json_schema.schema.properties.citations.properties.title.enum
          ),
          new Set([q, otherId])
        )
        const reply = {
          title,
          summary: 'Demand review',
          view: { verdict: 'defer', comment: 'Test', memoMarks: [], unverified: '', revision: '' },
          insight: { drivers: [], breakers: [], wording: [] },
          citations: {
            title: wrong ? otherId : q,
            summary: q,
            comment: q,
            unverified: q,
            revision: q
          }
        }
        return Response.json({
          usage: { cost: 0.001 },
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }]
        })
      }
    })
    return narrate({ company: 'Company', memo: 'HBM', sources: [other, base] })
  }
  await assert.rejects(run('HBM 수요 증가', true), /ERR_REPORT_CITATION/)
  await assert.rejects(run('HBM4 수요 증가', false), /ERR_REPORT_CITATION/)
  const good = await run('HBM 수요 증가', false)
  assert.equal(good.draft.citations.title.sourceId, base.id)
  assert.equal(good.draft.citations.unverified, null)
})
