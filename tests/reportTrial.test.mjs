import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filingDay,
  validateTrialNarrative,
  renderTrialReport,
  compareFactValues,
  comparableMargins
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
    supportNote: {
      headline: 'Revenue report',
      body: 'Revenue is reported in the filing.',
      evidence: { sourceId: 's1', quote: 'Revenue 120 million.' }
    },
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
    narrative: {
      ...draft,
      view: {
        ...draft.view,
        memoMarks: [{ text: 'Revenue', kind: 'supported', evidence: draft.view.support[0] }]
      }
    },
    localContext: {
      quantity: 'PRIVATE 42',
      avgPrice: 'PRIVATE 987',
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

test('explanatory notes link to the correct side; ambiguous or fabricated marks are rejected', () => {
  const support = draft.view.support[0]
  const note = { headline: 'Revenue grew', body: 'The filing reports revenue.', evidence: support }
  const view = {
    ...draft.view,
    supportNote: note,
    memoMarks: [{ text: 'Revenue', kind: 'supported', evidence: support }]
  }
  const html = renderTrialReport({
    company: 'Example',
    asOf: '2026-12-31',
    ...context,
    narrative: { ...draft, view }
  })
  assert.match(html, /<h2><small>부합하는 근거<\/small>Revenue grew<\/h2>/)
  assert.match(html, /The filing reports revenue/)
  assert.match(html, /text-decoration:underline solid/)
  assert.match(html, /text-decoration:underline wavy/)
  assert.throws(
    () =>
      validateTrialNarrative(
        {
          ...draft,
          view: {
            ...view,
            memoMarks: [{ text: 'not in memo', kind: 'supported', evidence: support }]
          }
        },
        context
      ),
    /MARK/
  )
  assert.throws(
    () =>
      validateTrialNarrative(
        {
          ...draft,
          view: {
            ...view,
            supportNote: {
              ...note,
              evidence: { sourceId: 's1', quote: 'Operating income -5 million.' }
            }
          }
        },
        context
      ),
    /NOTE/
  )
})

test('an empty memo presents key changes, not an invented opinion', () => {
  const narrative = {
    ...draft,
    view: {
      ...draft.view,
      verdict: 'defer',
      support: [],
      reconsider: [],
      supportNote: null,
      changes: [
        {
          headline: 'Revenue update',
          body: 'Revenue was reported in the filing.',
          evidence: draft.view.support[0]
        }
      ]
    }
  }
  const html = renderTrialReport({
    company: 'Example',
    asOf: '2026-12-31',
    ...context,
    memo: '',
    narrative
  })
  assert.match(html, /주요 변화/)
  assert.match(html, /Revenue update/)
  assert.doesNotMatch(html, /class="verdict"/)
  assert.doesNotMatch(html, /판단 이유/)
})

test('margin and point changes require the same scope, unit, source and exact quarter', () => {
  const pair = (end, start, rev, op) => [
    {
      metric: 'revenue',
      value: rev,
      unit: 'KRW',
      scope: 'CFS',
      basis: 'quarter',
      start,
      end,
      sourceId: 's1'
    },
    {
      metric: 'operatingIncome',
      value: op,
      unit: 'KRW',
      scope: 'CFS',
      basis: 'quarter',
      start,
      end,
      sourceId: 's1'
    }
  ]
  const rows = [
    ...pair('2025-09-30', '2025-07-01', 100, 15),
    ...pair('2026-06-30', '2026-04-01', 100, 10),
    ...pair('2026-09-30', '2026-07-01', 100, 20)
  ]
  assert.deepEqual(comparableMargins(rows), {
    value: 20,
    sourceId: 's1',
    yoy: { value: 5, sourceId: 's1' },
    qoq: { value: 10, sourceId: 's1' }
  })
  for (const patch of [
    { scope: 'OFS' },
    { unit: 'USD' },
    { sourceId: 's2' },
    { start: '2026-07-02' }
  ]) {
    assert.equal(comparableMargins(rows.map((r, i) => (i === 5 ? { ...r, ...patch } : r))), null)
  }
})

test('financial-only sources and every derived input are linked, not narrative evidence', () => {
  const financialSources = [
    {
      id: 'annual',
      title: 'Annual statement',
      url: 'https://www.sec.gov/annual',
      publishedAt: '2026-03-01'
    },
    {
      id: 'nine',
      title: 'Nine-month statement',
      url: 'https://www.sec.gov/nine',
      publishedAt: '2025-11-01'
    }
  ]
  const f = {
    id: 'revenue:q4',
    metric: 'revenue',
    label: 'Revenue',
    period: '2025-12-31',
    value: 90,
    unit: 'USD',
    basis: 'quarter',
    scope: 'consolidated',
    start: '2025-10-01',
    end: '2025-12-31',
    sourceId: 'annual',
    sourceIds: ['annual', 'nine']
  }
  const html = renderTrialReport({
    company: 'Example',
    asOf: '2026-12-31',
    ...context,
    facts: [f],
    financialSources,
    narrative: draft
  })
  assert.match(html, />4Q25<\/text>/)
  assert.match(html, /href="#src-2">\[2\]<\/a><a href="#src-3">\[3\]<\/a>/)
  assert.match(html, /Nine-month statement/)
  assert.throws(
    () =>
      validateTrialNarrative(
        {
          ...draft,
          citations: {
            ...draft.citations,
            title: { sourceId: 'annual', quote: 'invented' }
          }
        },
        { ...context, facts: [f], financialSources }
      ),
    /QUOTE/
  )
  assert.throws(
    () =>
      validateTrialNarrative(draft, {
        ...context,
        facts: [{ ...f, sourceIds: ['annual', 'missing'] }],
        financialSources
      }),
    /FACT/
  )
  assert.throws(
    () =>
      validateTrialNarrative(draft, {
        ...context,
        financialSources: [{ ...sources[0], title: 'Conflicting title' }]
      }),
    /SOURCE/
  )
})

test('source dates retain the DART filing day without changing SEC dates', () => {
  const publishedAt = '2026-12-30T15:00:00.000Z'
  assert.equal(
    filingDay({ url: 'https://dart.fss.or.kr/dsaf001/main.do', publishedAt }),
    '2026-12-31'
  )
  assert.equal(filingDay({ url: 'https://www.sec.gov/Archives/', publishedAt }), '2026-12-30')
})
