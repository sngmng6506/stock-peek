import test from 'node:test'
import assert from 'node:assert/strict'
import { chunkSentences, compareWording, GAP, selectPassages } from '../server/p4/filingInsight.js'
import { selectPreviousFiling } from '../server/p4/reportEvidence.js'
import {
  bridgeStatement,
  financialSnapshot,
  normalizeComparison,
  profitBridge,
  validateTrialNarrative
} from '../server/p4/reportTrial.js'
import { selectGlossary } from '../src/shared/glossary.js'

const spans = [
  ['2025-07-01', '2025-09-30'],
  ['2026-04-01', '2026-06-30'],
  ['2026-07-01', '2026-09-30']
]
const facts = (revenue, income, scope = 'consolidated') =>
  spans.flatMap(([start, end], i) =>
    [
      ['revenue', revenue[i]],
      ['operatingIncome', income[i]]
    ]
      .filter(([, value]) => value != null)
      .map(([metric, value]) => ({
        id: metric + end,
        label: metric,
        metric,
        period: end,
        start,
        end,
        value,
        unit: 'USD',
        scope,
        basis: 'quarter',
        sourceId: 's' + i,
        sourceIds: ['s' + i]
      }))
  )

test('profit change splits exactly into revenue and cost, year-on-year first', () => {
  const b = profitBridge(facts([100, 113, 120], [18, 22, 16]))
  assert.equal(b.basis, 'yoy')
  assert.equal(b.before + b.revenueChange - b.costChange, b.after)
  assert.equal(b.pattern, 'costDown')
  assert.match(bridgeStatement(b, 'ko'), /비용이 더 빨리/)
  assert.equal(profitBridge(facts([null, 113, 120], [null, 22, 20])).basis, 'qoq')
  assert.equal(profitBridge(facts([100, 113, 90], [18, 22, 10])).pattern, 'stickyCost')
  // A loss has no meaningful cause sentence, but the arithmetic still holds.
  assert.equal(profitBridge(facts([100, 113, 90], [18, 22, -5])).pattern, null)
  assert.equal(profitBridge(facts([null, null, 120], [null, null, 20])), null)
  assert.equal(financialSnapshot(facts([100, 113, 120], [18, 22, 24])).revenueYoY, 20)
})

test('wording comparison pairs edited sentences and ignores number-only changes', () => {
  const before =
    '수율은 목표 수준에 도달하여 비용 부담이 줄어들 것으로 예상합니다. 당기 매출은 1,200억원이며 수요는 견조할 것으로 예상합니다.'
  const after =
    '수율은 목표 수준에 도달하지 못해 비용 부담이 늘어날 것으로 예상합니다. 당기 매출은 1,500억원이며 수요는 견조할 것으로 예상합니다. 주요 고객에 대한 의존이 커져 공급 위험이 있을 수 있습니다.'
  const changes = compareWording(after, before)
  assert.deepEqual(
    changes.map((c) => c.kind),
    ['changed', 'new']
  )
  assert.match(changes[0].before, /도달하여/)
  assert.ok(after.includes(changes[0].after))
  const english = compareWording(
    'We may not be able to renew our largest supply agreement on similar terms next year.',
    'We expect to renew our largest supply agreement on similar terms next year.'
  )
  assert.equal(english[0].kind, 'changed')
  assert.deepEqual(compareWording(before, before), [])
})

test('long filings contribute explanatory passages from anywhere, verbatim', () => {
  const filler = '회사는 관련 법령에 따라 문서를 작성하였습니다. '.repeat(3000)
  const key = '영업이익 감소는 원가 상승과 판가 하락에 기인합니다.'
  const picked = selectPassages(filler + key + ' ' + filler, 5000)
  assert.ok(picked.length <= 5000)
  assert.ok(picked.includes(key))
  for (const chunk of chunkSentences(picked, 280)) {
    assert.ok(chunk.length <= 280)
    assert.ok(!chunk.includes(GAP.trim()))
    assert.ok(picked.includes(chunk))
  }
})

test('previous filing is the latest earlier one of the same type', () => {
  const filing = (id, form, reportDate, publishedAt) => ({
    id,
    form,
    reportDate,
    publishedAt,
    publisher: 'U.S. SEC EDGAR',
    title: 'SEC Form ' + form
  })
  const list = [
    filing('q3', '10-Q', '2026-09-30', '2026-11-01'),
    filing('k', '10-K', '2026-06-30', '2026-08-20'),
    filing('q1', '10-Q', '2026-03-31', '2026-05-01'),
    filing('oldk', '10-K', '2025-06-30', '2025-08-20')
  ]
  assert.equal(selectPreviousFiling(list[0], list).id, 'q1')
  assert.equal(selectPreviousFiling(list[1], list).id, 'oldk')
  assert.equal(selectPreviousFiling(list[3], list), null)
})

test('insight numbers must be in the exact cited excerpt; unknown changes are rejected', () => {
  const source = {
    id: 's1',
    title: 'SEC Form 10-Q',
    url: 'https://www.sec.gov/a',
    publishedAt: '2026-11-01',
    text: 'Orders rose 12 percent. Costs rose 30 percent because of the new line.'
  }
  const cost = { sourceId: 's1', quote: 'Costs rose 30 percent because of the new line.' }
  const comparison = {
    status: 'ok',
    currentId: 's1',
    previous: {
      id: 's0',
      title: 'SEC Form 10-Q',
      url: source.url + 'b',
      publishedAt: '2026-08-01'
    },
    changes: [{ id: 'w0', kind: 'new', before: null, after: 'A new risk may arise.' }]
  }
  const draft = (body, changeId = 'w0') => ({
    title: 'Costs grew',
    summary: 'The new line raised costs.',
    view: {
      verdict: 'revise',
      support: [],
      reconsider: [cost],
      comment: 'Costs grew.',
      revision: ''
    },
    insight: {
      drivers: [{ headline: 'New line', body, stance: 'challenges', evidence: cost }],
      wording: [{ changeId, meaning: 'A risk was added.' }],
      breakers: []
    },
    checkpoints: [],
    citations: { title: cost, summary: cost, comment: cost }
  })
  const check = (d) =>
    validateTrialNarrative(d, { sources: [source], memo: 'Profit grows', comparison })
  assert.equal(check(draft('Costs rose 30 percent.')).insight.drivers.length, 1)
  assert.throws(() => check(draft('Orders rose 12 percent.')), /ERR_REPORT_NUMBER/)
  assert.throws(() => check(draft('Costs rose.', 'w9')), /ERR_REPORT_INSIGHT/)
  assert.throws(
    () =>
      normalizeComparison({
        ...comparison,
        previous: { ...comparison.previous, url: 'https://evil.example/' }
      }),
    /ERR_REPORT_URL/
  )
})

test('glossary lists only curated terms found in the report, ranked and bounded', () => {
  const text = 'HBM 수율이 낮아 HBM 원가가 올랐다. 영업이익률이 떨어지고 감가상각비가 늘었다.'
  const terms = selectGlossary(text, 'ko', 3).map((g) => g.term)
  assert.deepEqual(terms, ['HBM', '수율', '감가상각비'])
  assert.deepEqual(selectGlossary('평범한 문장입니다.', 'ko'), [])
  // Latin names need word boundaries; a longer name is not counted twice.
  assert.deepEqual(selectGlossary('Hedgehogs are cute.', 'en'), [])
  assert.equal(selectGlossary('Order backlog rose.', 'en')[0].term, 'order backlog')
  for (const locale of ['ko', 'en', 'ja', 'ar'])
    assert.ok(selectGlossary('HBM', locale)[0].definition.length > 5)
})
