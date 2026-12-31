import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateTrialNarrative,
  renderTrialReport,
  compareFactValues
} from '../server/p4/reportTrial.js'

const sources = [
  {
    id: 's1',
    title: 'Quarterly filing <test>',
    url: 'https://dart.fss.or.kr/example',
    publishedAt: '2026-12-01',
    text: 'Revenue 120 million. Operating income -5 million.'
  }
]
const facts = [
  { id: 'f1', label: 'Revenue', period: '2026 Q3', value: 120, unit: 'million', sourceId: 's1' },
  {
    id: 'f2',
    label: 'Operating income',
    period: '2026 Q3',
    value: -5,
    unit: 'million',
    sourceId: 's1'
  }
]
const draft = {
  title: 'Revenue review',
  summary: 'Revenue 120 million',
  view: {
    verdict: 'maintain',
    support: [{ sourceId: 's1', quote: 'Revenue 120 million.' }],
    reconsider: [],
    comment: 'Evidence available.',
    revision: ''
  },
  checkpoints: [],
  conclusion: 'Review the filing.',
  citations: Object.fromEntries(
    ['title', 'summary', 'comment', 'conclusion'].map((k) => [
      k,
      { sourceId: 's1', quote: 'Revenue 120 million.' }
    ])
  )
}
const context = { sources, facts, memo: 'Revenue growth' }

test('validates quotations and renders escaped static charts', () => {
  assert.equal(validateTrialNarrative(draft, context).view.verdict, 'maintain')
  const html = renderTrialReport({
    company: '<Company>',
    asOf: '2026-12-31',
    ...context,
    narrative: draft
  })
  assert.match(html, /&lt;Company&gt;/)
  assert.match(html, /Quarterly filing &lt;test&gt;/)
  assert.match(html, /<svg/)
  assert.doesNotMatch(html, /<script/i)
})
test('rejects invented quotations, numbers and advice', () => {
  const change = (patch) => ({ ...draft, ...patch })
  assert.throws(
    () => validateTrialNarrative(change({ summary: 'Revenue 999 million' }), context),
    /NUMBER/
  )
  assert.throws(
    () => validateTrialNarrative(change({ title: 'Buy stock price target' }), context),
    /ADVICE/
  )
  assert.throws(
    () =>
      validateTrialNarrative(
        change({
          view: { ...draft.view, support: [{ sourceId: 's1', quote: 'Revenue doubled' }] }
        }),
        context
      ),
    /QUOTE/
  )
  assert.throws(
    () =>
      validateTrialNarrative(draft, {
        ...context,
        sources: [{ ...sources[0], url: 'javascript:alert(1)' }]
      }),
    /URL/
  )
})
test('does not infer a verdict without a memo or supporting evidence', () => {
  assert.equal(validateTrialNarrative(draft, { ...context, memo: '' }).view.verdict, 'defer')
  const reset = { ...draft, view: { ...draft.view, verdict: 'reset', reconsider: [] } }
  assert.equal(validateTrialNarrative(reset, context).view.verdict, 'defer')
})
test('growth handles negative and zero bases', () => {
  assert.equal(compareFactValues(120, 100), 20)
  assert.equal(compareFactValues(10, 0), null)
  assert.equal(compareFactValues(10, -5), null)
})
test('rejects inconsistent series units and duplicate periods', () => {
  const input = { company: 'Company', asOf: '2026-12-31', ...context, narrative: draft }
  assert.throws(
    () => renderTrialReport({ ...input, facts: [facts[0], { ...facts[0], id: 'f3' }] }),
    /FACT_PERIOD/
  )
  assert.throws(
    () =>
      renderTrialReport({
        ...input,
        facts: [facts[0], { ...facts[0], id: 'f3', period: '2026 Q4', unit: 'USD' }]
      }),
    /FACT_UNIT/
  )
})

test('separates unknowns from evidence and links them to a source', () => {
  const narrative = {
    ...draft,
    view: { ...draft.view, unverified: 'Segment profit is not established here.' },
    citations: { ...draft.citations, unverified: { sourceId: 's1', quote: 'Revenue 120 million.' } }
  }
  const html = renderTrialReport({ company: 'Example', asOf: '2026-12-31', ...context, narrative })
  assert.match(html, /Not established by these sources|이 자료로 확인되지 않은 점/)
  assert.match(html, /판단 이유/)
  assert.match(html, /href="#src-1"/)
  assert.match(html, /id="src-1"/)
  assert.throws(
    () =>
      validateTrialNarrative(
        {
          ...narrative,
          citations: { ...narrative.citations, unverified: { sourceId: 's1', quote: 'Invented' } }
        },
        context
      ),
    /QUOTE/
  )
})

test('only explicitly comparable quarters get growth rates', async () => {
  const { comparableChanges } = await import('../server/p4/reportTrial.js')
  const rows = [
    {
      value: 100,
      unit: 'KRW',
      sourceId: 'a',
      basis: 'quarter',
      start: '2025-07-01',
      end: '2025-09-30'
    },
    {
      value: 110,
      unit: 'KRW',
      sourceId: 'b',
      basis: 'quarter',
      start: '2026-04-01',
      end: '2026-06-30'
    },
    {
      value: 121,
      unit: 'KRW',
      sourceId: 'c',
      basis: 'quarter',
      start: '2026-07-01',
      end: '2026-09-30'
    }
  ]
  const changes = comparableChanges(rows)
  assert.equal(changes.yoy.value, 21)
  assert.equal(changes.qoq.value, 10)
  assert.equal(comparableChanges([{ ...rows[0], basis: 'annual' }, rows[2]]).yoy, null)
  assert.equal(comparableChanges([{ ...rows[0], value: 0 }, rows[2]]).yoy, null)
  assert.equal(comparableChanges([{ ...rows[1], end: '2026-06-31' }, rows[2]]).qoq, null)
})

test('local details and unambiguous memo markings stay in the local report', () => {
  const html = renderTrialReport({
    company: 'Example',
    asOf: '2026-12-31',
    ...context,
    narrative: draft,
    localContext: {
      quantity: 'PRIVATE 42',
      avgPrice: 'PRIVATE 987',
      memoMarks: [{ text: 'Revenue', kind: 'supported' }],
      history: [
        { version: 'v1', date: '2026-01-01', text: 'Private previous memo', reason: 'Local only' }
      ]
    }
  })
  assert.match(html, /mark-supported">Revenue/)
  assert.match(html, /PRIVATE 42/)
  assert.match(html, /Private previous memo/)
  const ambiguous = renderTrialReport({
    company: 'Example',
    asOf: '2026-12-31',
    ...context,
    memo: 'Revenue Revenue',
    narrative: draft,
    localContext: { memoMarks: [{ text: 'Revenue', kind: 'supported' }] }
  })
  assert.doesNotMatch(ambiguous, /class="mark-supported">/)
})
